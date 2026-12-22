import { NextResponse, type NextRequest } from "next/server";

import { isCronAuthorized } from "@/lib/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIGEST_NOTES, DIGEST_SOURCES } from "@/lib/admin-digest";
import { sendAdminDigestEmail } from "@/lib/email/send";
import type { AdminDigestSection } from "@/lib/email/templates";
import { getSiteUrl } from "@/lib/site-url";
import { runReferenceReminders, type ReferenceReminderSummary } from "@/lib/reference-reminders";
import { runBulletinEmail } from "@/lib/bulletin-email";
import { runRetreatGiftsEmail } from "@/lib/retreat-gift-email";
import { THANK_YOUS_PATH } from "@/lib/retreat-gifts";

/**
 * The daily admin digest (Vercel Cron, see vercel.json — daily is Vercel
 * Hobby's limit). First runs the weekly reference reminders
 * (lib/reference-reminders.ts), so a reference that gives up today is in
 * today's digest. A failure there doesn't stop the digest: it goes at the
 * top of it ("Reference reminders failed"), and is enough on its own to
 * send one, so a broken job can't hide behind a clean digest. A clean run
 * logs what it checked, so a quiet day can be told from one that never ran.
 * Next, the event-lead sweep (assign_lead_events_sweep): links a lead's
 * account to every unassigned event in the last 14 days or upcoming whose
 * lead email is theirs, so the digest's "Event leads assigned
 * automatically" line includes today's. A failure there heads the digest
 * the same way.
 * Then builds every section (lib/admin-digest.ts), sends one email if any
 * has items, and only then marks those items as sent — so a failed send
 * lists them again tomorrow instead of losing them. The "For information"
 * notes (DIGEST_NOTES) go at the end of that email, and never cause one.
 * Before the digest, on Mondays, the weekly bulletin email
 * (lib/bulletin-email.ts): its own email, and its own try, so a failure is
 * logged and in the response without stopping the digest (and the other
 * way round). Dev only: ?bulletin=1 sends just the bulletin, any day.
 * Then the executive director's thank-you email for retreat gifts
 * (lib/retreat-gift-email.ts), also its own email and its own try; a
 * failure heads the digest. Dev only: ?gifts=1 sends just that one.
 */
/** The reference reminder job's failures as a digest section: the whole
 * run failing, or single reminders that did. Empty (so left out of the
 * email) when there were none. */
function referenceFailureSection(references: ReferenceReminderSummary | { error: string }): AdminDigestSection {
  const url = `${getSiteUrl()}/protected/admin/applications`;
  const items =
    "error" in references
      ? [{ label: "The reminder job didn't run", detail: references.error, url }]
      : references.failed.map((failure) => ({ label: "A reminder wasn't sent", detail: failure, url }));
  return {
    title: `Reference reminders failed (${items.length})`,
    intro:
      "Automatic reminders to volunteer references failed today. Nothing else in this digest is affected. A failed reminder is tried again tomorrow.",
    items,
  };
}

/** The event-lead sweep failing, as a digest section; empty when it ran. */
function leadSweepFailureSection(leadSweep: { linked: number } | { error: string }): AdminDigestSection {
  return {
    title: "Event lead auto-link failed (1)",
    intro: "Leads typed on events weren't linked to their accounts today. It runs again tomorrow.",
    items:
      "error" in leadSweep
        ? [{ label: "The lead sweep didn't run", detail: leadSweep.error, url: `${getSiteUrl()}/protected/admin` }]
        : [],
  };
}

/** The thank-you email failing, as a digest section; empty when it ran. */
function giftsFailureSection(gifts: { sent: boolean } | { error: string }): AdminDigestSection {
  return {
    title: "Thank-you email failed",
    intro: "The daily email of retreat gifts to say thank you for had a problem today. It's tried again tomorrow.",
    items:
      "error" in gifts
        ? [{ label: "Retreat gifts email", detail: gifts.error, url: `${getSiteUrl()}${THANK_YOUS_PATH}` }]
        : [],
  };
}

export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Dev only: ?bulletin=1 sends just the bulletin email, whatever the day,
  // and nothing else — no reminders to references, no digest.
  if (process.env.NODE_ENV === "development" && new URL(request.url).searchParams.get("bulletin") === "1") {
    return NextResponse.json({ bulletin: await runBulletinEmail(new Date(), { force: true }) });
  }

  const admin = createAdminClient();
  if (process.env.NODE_ENV === "development" && new URL(request.url).searchParams.get("gifts") === "1") {
    return NextResponse.json({ gifts: await runRetreatGiftsEmail(admin) });
  }
  let references: ReferenceReminderSummary | { error: string };
  try {
    references = await runReferenceReminders(admin, { now: new Date() });
    for (const failure of references.failed) console.error("[reference-reminders]", failure);
    console.log("[reference-reminders] done", {
      checked: references.checked,
      reminded: references.reminded.length,
      gaveUp: references.gaveUp.length,
      failed: references.failed.length,
    });
  } catch (err) {
    console.error("[reference-reminders] failed:", err);
    references = { error: err instanceof Error ? err.message : String(err) };
  }
  let leadSweep: { linked: number } | { error: string };
  try {
    const { data, error } = await admin.rpc("assign_lead_events_sweep");
    if (error) throw new Error(error.message);
    leadSweep = { linked: (data as number | null) ?? 0 };
    console.log("[lead-assign] sweep done", leadSweep);
  } catch (err) {
    console.error("[lead-assign] sweep failed:", err);
    leadSweep = { error: err instanceof Error ? err.message : String(err) };
  }
  let bulletin: { sent: boolean; why: string } | { error: string };
  try {
    bulletin = await runBulletinEmail(new Date());
    console.log("[bulletin-email] done", bulletin);
  } catch (err) {
    console.error("[bulletin-email] failed:", err);
    bulletin = { error: err instanceof Error ? err.message : String(err) };
  }
  let gifts: Awaited<ReturnType<typeof runRetreatGiftsEmail>> | { error: string };
  try {
    gifts = await runRetreatGiftsEmail(admin);
    console.log("[retreat-gifts-email] done", gifts);
  } catch (err) {
    console.error("[retreat-gifts-email] failed:", err);
    gifts = { error: err instanceof Error ? err.message : String(err) };
  }
  try {
    const built = await Promise.all(DIGEST_SOURCES.map((source) => source(admin)));
    const notes = (await Promise.all(DIGEST_NOTES.map((note) => note(admin)))).filter((note) => note != null);
    const sent = await sendAdminDigestEmail(
      [referenceFailureSection(references), leadSweepFailureSection(leadSweep), giftsFailureSection(gifts), ...built.map((b) => b.section)],
      notes,
    );
    if (sent) {
      for (const b of built) await b.markSent();
    }
    return NextResponse.json({
      bulletin,
      references,
      leadSweep,
      gifts,
      sent,
      items: Object.fromEntries(built.map((b) => [b.section.title, b.section.items.length])),
      notes,
    });
  } catch (err) {
    console.error("[admin-digest] failed:", err);
    return NextResponse.json({ bulletin, gifts, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
