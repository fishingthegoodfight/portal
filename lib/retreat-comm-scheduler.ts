import type { SupabaseClient } from "@supabase/supabase-js";

import { adminNotificationRecipients, sendRetreatCommEmail, sendRetreatEmail } from "@/lib/email/send";
import { escapeHtml, wrapHtml } from "@/lib/email/templates";
import { getSiteUrl } from "@/lib/site-url";
import {
  COMM_TEMPLATE_COLUMNS,
  RETREAT_COMM_COLUMNS,
  isInstantAnchor,
  meetingStart,
  resolveRetreatComms,
  sendTimes,
  sendTimesFrom,
  type CommContent,
  type CommTemplateRow,
  type ResolvedComm,
  type RetreatCommRow,
} from "@/lib/retreat-comms";
import {
  loadRetreatCommContext,
  recipientsFor,
  renderComm,
  senderFor,
  valuesFor,
  type CommPerson,
  type CommSenderInfo,
  type RetreatCommContext,
} from "@/lib/retreat-comm-data";
import { fieldLabel, personalEmailHtml } from "@/lib/retreat-comm-merge";
import { toE164 } from "@/lib/phone";
import { sendSms } from "@/lib/twilio";

/**
 * Sends retreat communications as they come due: every 5 minutes, from
 * /api/cron/retreat-comms, with the service role. Nothing goes out until
 * automatic sending is switched on (retreat_settings.comm_sending_from),
 * and nothing scheduled before that moment ever goes.
 *
 * For each communication, only its latest scheduled send that has come due
 * counts (an earlier repeat that was missed isn't sent late):
 *   - someone who was there by then gets it, for up to GRACE after (so a
 *     message held for an empty field still goes once it's filled in);
 *   - someone who joined after it (a late registration, a volunteer added
 *     later) gets it as a catch-up, if the communication says so and they
 *     haven't had any send of it.
 * Every send is a row in retreat_comm_sends, claimed before it goes (the
 * unique key stops a second copy). A problem (no sender, an empty field,
 * no email) holds that person's copy and emails the admins once.
 *
 * A text communication goes by text to anyone who has agreed to texts,
 * and by email to everyone else; a reply is forwarded to the sender
 * (forwardRetreatTextReply).
 *
 * Once a communication's scheduled send has gone, the admins (and the
 * default sender) get one copy of it, as the first person got it, saying
 * how many it went to: confirmation it went out, not a copy per person.
 * Not for catch-ups of a late joiner, or the rest of a send a run before
 * already started. (The ones sent as someone registers don't come through
 * here: lib/retreat-registration-comms.ts.)
 */

const GRACE_MS = 48 * 3_600_000;
const MAX_ATTEMPTS = 3;
const MEETING_LEEWAY_MS = 10 * 60_000;

type SendRow = {
  id: number;
  comm_key: string;
  occurrence_at: string;
  user_id: string | null;
  status: "sending" | "sent" | "failed" | "held";
  attempts: number;
};

export type CommRunSummary = {
  off?: true;
  retreats: number;
  sent: number;
  held: number;
  failed: number;
  stoppedEarly: boolean;
  errors: string[];
};

type HeldNotice = { retreat: string; eventId: number; comm: string; person: string; reason: string };

const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim() || "Someone";

/** How a text communication reaches them: by text with consent and a US
 * mobile number, else by email. An email communication is always email. */
function deliveryFor(c: CommContent, person: CommPerson): "text" | "email" {
  return c.channel === "text" && person.smsConsent && toE164(person.phone) ? "text" : "email";
}

/** Why this person's copy can't go, or null. */
function holdReason(c: CommContent, sender: CommSenderInfo | null, person: CommPerson, missing: string[]): string | null {
  if (!sender) return c.sender === "default" ? "No default sender is set" : "Nobody has the sender's role at this retreat";
  if (deliveryFor(c, person) === "email" && !person.email) {
    return c.channel === "text" ? "They can't be texted (no consent or mobile number) and have no email address" : "They have no email address";
  }
  if (missing.length) return `Empty: ${missing.map(fieldLabel).join(", ")}`;
  return null;
}

/**
 * Sends one communication to one person now, logging it under
 * (comm, occurrence). Claims the row first: returns "skipped" when another
 * run has it or it's already gone. Also used for an admin's "send now".
 */
export async function sendCommToPerson(
  admin: SupabaseClient,
  ctx: RetreatCommContext,
  comm: ResolvedComm,
  person: CommPerson,
  occurrenceAt: string,
  kind: "scheduled" | "catch_up" | "manual",
  existing: SendRow | null,
): Promise<{ result: "sent" | "held" | "failed" | "skipped"; reason?: string; newHold?: boolean }> {
  const c = comm.content;
  const sender = senderFor(c, ctx);
  const out = renderComm(c, valuesFor(ctx, person, sender));
  const via = deliveryFor(c, person);
  const base = {
    event_id: ctx.retreat.id,
    comm_key: comm.key,
    comm_name: c.name,
    channel: c.channel,
    occurrence_at: occurrenceAt,
    kind,
    user_id: person.userId,
    to_address: via === "text" ? person.phone : person.email,
    via,
    sender_user_id: sender?.userId ?? null,
    sender_name: sender?.name ?? null,
    subject: out.subject || null,
    body: out.text,
    updated_at: new Date().toISOString(),
  };

  const reason = holdReason(c, sender, person, out.missing);
  if (reason) {
    if (existing) {
      if (existing.status !== "held") return { result: "skipped" };
      await admin.from("retreat_comm_sends").update({ ...base, reason }).eq("id", existing.id).eq("status", "held");
      return { result: "held", reason, newHold: false };
    }
    const { error } = await admin.from("retreat_comm_sends").insert({ ...base, status: "held", reason });
    // A conflict: another run logged it first.
    if (error) return { result: "skipped" };
    return { result: "held", reason, newHold: true };
  }

  // Claim it.
  let id: number;
  if (existing) {
    const { data } = await admin
      .from("retreat_comm_sends")
      .update({ ...base, status: "sending", reason: null })
      .eq("id", existing.id)
      .in("status", ["held", "failed"])
      .lt("attempts", MAX_ATTEMPTS)
      .select("id, attempts")
      .maybeSingle();
    if (!data) return { result: "skipped" };
    id = data.id as number;
  } else {
    const { data, error } = await admin
      .from("retreat_comm_sends")
      .insert({ ...base, status: "sending" })
      .select("id")
      .maybeSingle();
    if (error || !data) return { result: "skipped" };
    id = data.id as number;
  }

  const from = sender as CommSenderInfo;
  try {
    let twilioSid: string | null = null;
    if (via === "text") {
      const sms = await sendSms({ userId: person.userId, body: out.text, senderId: null });
      if (!sms.ok) throw new Error(sms.error);
      twilioSid = sms.sid;
    } else {
      // A text communication to someone who can't be texted: the same words by email.
      const subject = c.channel === "text" ? `${ctx.retreat.name}: a note from ${from.firstName || from.name || "FTGF"}` : out.subject;
      await sendRetreatCommEmail({
        to: person.email as string,
        senderName: from.name || "Fishing the Good Fight",
        senderEmail: from.email,
        subject,
        html: out.html ?? personalEmailHtml(out.text),
        text: out.text,
      });
    }
    const now = new Date().toISOString();
    await admin
      .from("retreat_comm_sends")
      .update({
        status: "sent",
        sent_at: now,
        updated_at: now,
        attempts: (existing?.attempts ?? 0) + 1,
        twilio_sid: twilioSid,
        reason: c.channel === "text" && via === "email" ? "By email: they haven't agreed to texts" : null,
      })
      .eq("id", id);
    return { result: "sent" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin
      .from("retreat_comm_sends")
      .update({ status: "failed", reason: message.slice(0, 500), attempts: (existing?.attempts ?? 0) + 1, updated_at: new Date().toISOString() })
      .eq("id", id);
    return { result: "failed", reason: message };
  }
}

/** The scheduled sends of one communication for one person (a
 * registration-anchored one counts from their own registration). */
function occurrencesFor(c: CommContent, ctx: RetreatCommContext, person: CommPerson, retreatTimes: Date[] | null): Date[] {
  if (c.anchor !== "registration") return retreatTimes ?? [];
  return person.registeredOn ? sendTimesFrom(c, person.registeredOn, ctx.retreat.timezone) : [];
}

export async function runRetreatComms(
  admin: SupabaseClient,
  { now, deadline }: { now: Date; deadline: number },
): Promise<CommRunSummary> {
  const summary: CommRunSummary = { retreats: 0, sent: 0, held: 0, failed: 0, stoppedEarly: false, errors: [] };
  const { data: settings } = await admin.from("retreat_settings").select("comm_sending_from").maybeSingle();
  const fromIso = settings?.comm_sending_from as string | null | undefined;
  if (!fromIso) return { ...summary, off: true };
  const sendingFrom = new Date(fromIso).getTime();
  const nowMs = now.getTime();

  // Anything that could have a send due: up to a year either side.
  const yearMs = 370 * 86_400_000;
  const { data: retreats, error } = await admin
    .from("events")
    .select("id, starts_at, ends_at")
    .eq("kind", "retreat")
    .neq("status", "cancelled")
    .lt("starts_at", new Date(nowMs + yearMs).toISOString())
    .gt("starts_at", new Date(nowMs - yearMs - 30 * 86_400_000).toISOString());
  if (error) throw new Error(`loading retreats: ${error.message}`);
  const { data: templates, error: tError } = await admin.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS);
  if (tError) throw new Error(`loading templates: ${tError.message}`);

  const held: HeldNotice[] = [];

  for (const { id: eventId } of (retreats ?? []) as { id: number }[]) {
    if (Date.now() > deadline) {
      summary.stoppedEarly = true;
      break;
    }
    const [{ data: rows }, ctx] = await Promise.all([
      admin.from("retreat_comms").select(RETREAT_COMM_COLUMNS).eq("event_id", eventId),
      loadRetreatCommContext(admin, eventId),
    ]);
    if (!ctx) continue;
    // The ones sent as someone registers go from lib/retreat-registration-comms.ts.
    const comms = resolveRetreatComms((templates ?? []) as CommTemplateRow[], (rows ?? []) as RetreatCommRow[]).filter(
      (c) => !c.disabled && !isInstantAnchor(c.content.anchor),
    );
    if (comms.length === 0) continue;

    // Is anything due at all? Skip the log read when not.
    const anyDue = comms.some((comm) => {
      if (comm.content.anchor === "registration") return true;
      return (sendTimes(comm.content, ctx.anchors, ctx.retreat.timezone) ?? []).some((t) => t.getTime() <= nowMs);
    });
    if (!anyDue) continue;
    summary.retreats++;

    const { data: logRows, error: logError } = await admin
      .from("retreat_comm_sends")
      .select("id, comm_key, occurrence_at, user_id, status, attempts")
      .eq("event_id", eventId)
      .neq("kind", "manual");
    if (logError) {
      summary.errors.push(`retreat ${eventId}: ${logError.message}`);
      continue;
    }
    const log = (logRows ?? []) as SendRow[];
    const byKey = new Map(log.map((r) => [`${r.comm_key}|${new Date(r.occurrence_at).getTime()}|${r.user_id}`, r]));
    const hadAny = new Set(log.map((r) => `${r.comm_key}|${r.user_id}`));

    for (const comm of comms) {
      const c = comm.content;
      const retreatTimes = sendTimes(c, ctx.anchors, ctx.retreat.timezone);
      // A reminder counted from a meeting never goes once the meeting is
      // under way (held and fixed late, or a late joiner's catch-up). The
      // few minutes' leeway lets a "when it starts" one go: this job runs
      // every 5 minutes.
      const meetingAt = meetingStart(c, ctx.anchors);
      if (meetingAt && c.direction === "before" && nowMs > meetingAt.getTime() + MEETING_LEEWAY_MS) continue;
      // Sent now on schedule, for the one copy to the admins.
      const sentNow: { person: CommPerson; occurrenceMs: number }[] = [];
      for (const person of recipientsFor(c, ctx)) {
        if (Date.now() > deadline) {
          summary.stoppedEarly = true;
          break;
        }
        const due = occurrencesFor(c, ctx, person, retreatTimes).filter((t) => t.getTime() <= nowMs);
        if (due.length === 0) continue;
        const latest = due[due.length - 1];
        const latestMs = latest.getTime();
        const existing = byKey.get(`${comm.key}|${latestMs}|${person.userId}`) ?? null;
        if (existing && (existing.status === "sent" || existing.status === "sending")) continue;
        if (existing && existing.status === "failed" && existing.attempts >= MAX_ATTEMPTS) continue;

        const joinedMs = person.joinedAt ? new Date(person.joinedAt).getTime() : null;
        const lateJoiner = joinedMs != null && joinedMs > latestMs && c.anchor !== "registration";
        let kind: "scheduled" | "catch_up";
        if (!lateJoiner) {
          if (latestMs < sendingFrom || nowMs - latestMs > GRACE_MS) continue;
          kind = "scheduled";
        } else {
          if (!c.catch_up || (joinedMs as number) < sendingFrom) continue;
          if (!existing && hadAny.has(`${comm.key}|${person.userId}`)) continue;
          if (nowMs - (joinedMs as number) > GRACE_MS) continue;
          kind = "catch_up";
        }

        const r = await sendCommToPerson(admin, ctx, comm, person, latest.toISOString(), kind, existing);
        if (r.result === "sent") summary.sent++;
        if (r.result === "sent" && kind === "scheduled") sentNow.push({ person, occurrenceMs: latestMs });
        if (r.result === "failed") {
          summary.failed++;
          summary.errors.push(`retreat ${eventId} ${comm.key} → ${person.userId}: ${r.reason}`);
        }
        if (r.result === "held") {
          summary.held++;
          if (r.newHold) {
            held.push({ retreat: ctx.retreat.name, eventId, comm: c.name, person: fullName(person), reason: r.reason ?? "" });
          }
        }
      }
      // A send already under way before this run (some went last time) had its copy then.
      const fresh = sentNow.filter(
        (x) => !log.some((row) => row.comm_key === comm.key && row.status === "sent" && new Date(row.occurrence_at).getTime() === x.occurrenceMs),
      );
      if (fresh.length > 0) await emailSentCopy(admin, ctx, comm, fresh.map((x) => x.person));
    }
  }

  if (held.length) await emailHeldNotice(admin, held);
  return summary;
}

/** The admins and the default sender: who hears about retreat sends. */
async function noticeRecipients(admin: SupabaseClient): Promise<string[]> {
  const { data: settings } = await admin.from("retreat_settings").select("comm_default_sender_id").maybeSingle();
  let senderEmail: string | null = null;
  if (settings?.comm_default_sender_id) {
    const { data } = await admin.from("profiles").select("email").eq("id", settings.comm_default_sender_id).maybeSingle();
    senderEmail = (data?.email as string | null) ?? null;
  }
  return [...new Set([...adminNotificationRecipients(), ...(senderEmail ? [senderEmail] : [])].map((e) => e.toLowerCase()))];
}

/** One copy of a communication that just went out, as the first person got
 * it, with who else it went to on top. Never throws. */
async function emailSentCopy(admin: SupabaseClient, ctx: RetreatCommContext, comm: ResolvedComm, people: CommPerson[]): Promise<void> {
  try {
    const to = await noticeRecipients(admin);
    if (to.length === 0 || people.length === 0) return;
    const c = comm.content;
    const first = people[0];
    const sender = senderFor(c, ctx);
    const out = renderComm(c, valuesFor(ctx, first, sender));
    const count = `${people.length} ${people.length === 1 ? "person" : "people"}`;
    const names = people.map(fullName).join(", ");
    const what = c.channel === "text" ? `Text “${c.name}”` : `“${out.subject}”`;
    const subject = `Sent to ${count}: ${c.channel === "text" ? `text “${c.name}”` : out.subject} (${ctx.retreat.name})`;
    const link = `${getSiteUrl()}/protected/admin/retreats/${ctx.retreat.id}/communications`;
    const intro =
      `${what} went out for ${ctx.retreat.name} to ${count}${sender ? `, from ${sender.name}` : ""}: ${names}. ` +
      `Below is the copy ${first.firstName || fullName(first)} got.` +
      (c.channel === "text" ? " (A text; anyone who hasn't agreed to texts got it by email.)" : "");
    const banner =
      `<div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#44403c;background:#f5f5f4;border:1px solid #e7e5e4;border-radius:6px;padding:10px 12px;margin:0 0 16px;">` +
      `${escapeHtml(intro)}<br><a href="${escapeHtml(link)}" style="color:#166534;">See the send history</a></div>`;
    const body = out.html ?? personalEmailHtml(out.text);
    const html = body.replace("<body>", `<body>${banner}`);
    const text = [intro, link, "", "----", "", out.text].join("\n");
    await sendRetreatEmail(to, { subject, html, text });
  } catch (err) {
    console.error("[retreat-comms] sent copy failed:", err instanceof Error ? err.message : err);
  }
}

/** Tells the admins (and the default sender) what's being held, once per held copy. */
async function emailHeldNotice(admin: SupabaseClient, held: HeldNotice[]): Promise<void> {
  const to = await noticeRecipients(admin);
  if (to.length === 0) return;

  // Grouped: one line per retreat + communication + reason.
  const groups = new Map<string, { eventId: number; retreat: string; comm: string; reason: string; people: string[] }>();
  for (const h of held) {
    const key = `${h.eventId}|${h.comm}|${h.reason}`;
    const g = groups.get(key) ?? { eventId: h.eventId, retreat: h.retreat, comm: h.comm, reason: h.reason, people: [] };
    g.people.push(h.person);
    groups.set(key, g);
  }
  const lines = [...groups.values()].map((g) => ({
    text: `${g.retreat}: “${g.comm}” for ${g.people.join(", ")}. ${g.reason}.`,
    url: `${getSiteUrl()}/protected/admin/retreats/${g.eventId}/communications`,
  }));
  const subject = `Held: ${held.length} retreat ${held.length === 1 ? "message" : "messages"} couldn't go out`;
  const intro = "These retreat messages are being held instead of sent. Once the problem's fixed they go out on their own, for up to 2 days after they were due.";
  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${escapeHtml(intro)}</p>`,
      ...lines.map(
        (l) => `<p style="margin:0 0 12px;">${escapeHtml(l.text)}<br><a href="${escapeHtml(l.url)}" style="color:#166534;">Open the retreat's communications</a></p>`,
      ),
    ].join("\n"),
  );
  const text = [intro, "", ...lines.flatMap((l) => [l.text, l.url, ""])].join("\n");
  try {
    await sendRetreatEmail(to, { subject, html, text });
  } catch (err) {
    console.error("[retreat-comms] held notice failed:", err instanceof Error ? err.message : err);
  }
}
