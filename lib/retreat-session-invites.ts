import type { SupabaseClient } from "@supabase/supabase-js";

import { buildEventIcs, buildGoogleCalendarLink, icsUidForRetreatSession, type IcsEventInput } from "@/lib/email/ics";
import { sendRetreatSessionInviteEmail } from "@/lib/email/send";
import { escapeHtml, wrapHtml } from "@/lib/email/templates";
import { formatEventDateRange, formatEventInstant } from "@/lib/format-date";
import type { RetreatAudience } from "@/lib/retreats";
import { getSiteUrl } from "@/lib/site-url";

/**
 * Calendar invites for retreat sessions (the leadership team briefing, the
 * all-team briefing, the post-retreat group, and any other session). Run
 * from the 5-minute retreat-comms cron with the service role, and only
 * while automatic sending is on (retreat_settings.comm_sending_from).
 *
 * It keeps everyone's calendar in step with the builder, for sessions still
 * to come: each person a session is for gets an invite; an update when its
 * title, date, time or link changes; a cancellation when the session is
 * removed (or its date cleared), when they're no longer on the retreat, or
 * when the retreat is cancelled. What each person was last sent is a row in
 * retreat_session_invites (the 2026-12-04 entry in schema-changes.sql).
 *
 * Who a session is for:
 *   participants: confirmed participants, and for the post-retreat group the
 *     retreat therapist too (they run it);
 *   volunteers: every confirmed volunteer, and the retreat's lead;
 *   leadership: the lead and volunteers in a leadership role.
 */

const MAX_ATTEMPTS = 3;

type SessionRow = {
  id: number;
  event_id: number;
  title: string;
  starts_at: string;
  ends_at: string | null;
  meeting_url: string | null;
  audience: RetreatAudience;
  standard_key: string | null;
};

type InviteRow = {
  id: number;
  event_id: number;
  session_id: number;
  user_id: string;
  status: "sent" | "cancelled" | "failed";
  title: string;
  starts_at: string;
  ends_at: string | null;
  meeting_url: string | null;
  attempts: number;
  failed_version: string | null;
};

type Retreat = { id: number; name: string; timezone: string; status: string; lead_user_id: string | null };

type Person = {
  participant: boolean;
  volunteer: boolean;
  leadership: boolean;
  therapist: boolean;
};

type Snapshot = Pick<SessionRow, "title" | "starts_at" | "ends_at" | "meeting_url">;

export type SessionInviteSummary = { sent: number; updated: number; cancelled: number; failed: number; stoppedEarly: boolean; errors: string[] };

const snap = (s: Snapshot): Snapshot => ({ title: s.title, starts_at: s.starts_at, ends_at: s.ends_at, meeting_url: s.meeting_url });

/** Compares instants, not their text (the database may format them differently). */
function version(s: Snapshot): string {
  const ms = (v: string | null) => (v ? new Date(v).getTime() : null);
  return JSON.stringify([s.title, ms(s.starts_at), ms(s.ends_at), s.meeting_url ?? null]);
}

function isFor(session: SessionRow, p: Person): boolean {
  if (session.audience === "participants") return p.participant || (session.standard_key === "post_retreat_group" && p.therapist);
  if (session.audience === "volunteers") return p.volunteer || p.leadership;
  return p.leadership;
}

/** Each person on the retreat and what they are there. */
async function loadPeople(admin: SupabaseClient, retreat: Retreat): Promise<Map<string, Person>> {
  const people = new Map<string, Person>();
  if (retreat.status === "cancelled") return people;
  const get = (id: string) => {
    let p = people.get(id);
    if (!p) people.set(id, (p = { participant: false, volunteer: false, leadership: false, therapist: false }));
    return p;
  };
  const [{ data: regs, error: regError }, { data: signups, error: signupError }] = await Promise.all([
    admin.from("retreat_registrations").select("user_id").eq("event_id", retreat.id).eq("status", "confirmed").not("user_id", "is", null),
    admin
      .from("volunteer_signups")
      .select("user_id, opportunity:volunteer_opportunities!inner(event_id, role_type:volunteer_role_types(key, retreat_leadership))")
      .eq("status", "confirmed")
      .eq("opportunity.event_id", retreat.id),
  ]);
  if (regError) throw new Error(`registrations: ${regError.message}`);
  if (signupError) throw new Error(`volunteers: ${signupError.message}`);
  for (const r of (regs ?? []) as { user_id: string }[]) get(r.user_id).participant = true;
  type Signup = { user_id: string; opportunity: { role_type: { key: string; retreat_leadership: boolean } | null } | null };
  for (const s of (signups ?? []) as unknown as Signup[]) {
    const p = get(s.user_id);
    const role = s.opportunity?.role_type;
    p.volunteer = true;
    if (role?.retreat_leadership) p.leadership = true;
    if (role?.key === "retreat_therapist") p.therapist = true;
  }
  if (retreat.lead_user_id) get(retreat.lead_user_id).leadership = true;
  return people;
}

function icsFor(retreat: Retreat, sessionId: number, s: Snapshot, method: "REQUEST" | "CANCEL"): { ics: string; input: IcsEventInput } {
  const input: IcsEventInput = {
    id: sessionId,
    name: `${s.title} – ${retreat.name}`,
    startsAt: s.starts_at,
    endsAt: s.ends_at,
    timezone: retreat.timezone,
    location: null,
    virtualLink: s.meeting_url,
    virtualAccessNotes: s.meeting_url ? `The retreat's page: ${getSiteUrl()}/protected/retreats/${retreat.id}` : null,
  };
  const ics = buildEventIcs({
    event: input,
    method,
    // No stored counter: from the clock, so every later send for this UID
    // is newer (as for volunteer shifts in lib/email/send.ts).
    sequence: Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 1000),
    uid: icsUidForRetreatSession(sessionId),
  });
  return { ics, input };
}

function inviteEmail(
  kind: "new" | "update" | "cancel",
  retreat: Retreat,
  s: Snapshot,
  firstName: string,
  googleUrl: string | null,
): { subject: string; html: string; text: string } {
  const when = s.ends_at ? formatEventDateRange(s.starts_at, s.ends_at, retreat.timezone) : formatEventInstant(s.starts_at, retreat.timezone);
  const pageUrl = `${getSiteUrl()}/protected/retreats/${retreat.id}`;
  const what = `the ${s.title} for ${retreat.name}`;
  const subject =
    kind === "cancel" ? `Cancelled: ${s.title} – ${retreat.name}` : kind === "update" ? `Updated: ${s.title} – ${retreat.name}` : `Calendar invite: ${s.title} – ${retreat.name}`;
  const lead =
    kind === "cancel"
      ? `The ${s.title} for ${retreat.name} on ${when} is no longer on your schedule: it was cancelled, or you're no longer on this retreat. The attached cancellation removes it from most calendars.`
      : kind === "update"
        ? `The details of ${what} have changed. The attached invite updates the entry already on your calendar.`
        : `You're invited to ${what}. Open the attached invite to add it to your calendar.`;
  const link =
    kind === "cancel"
      ? null
      : s.meeting_url
        ? `Meeting link: ${s.meeting_url}`
        : "The meeting link isn't set yet. You'll get an updated invite when it is.";
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";

  const p = (inner: string) => `<p style="margin:0 0 16px;">${inner}</p>`;
  const html = wrapHtml(
    [
      p(escapeHtml(greeting)),
      p(escapeHtml(lead)),
      kind === "cancel" ? "" : p(`<strong>${escapeHtml(s.title)}</strong><br>${escapeHtml(when)}`),
      link
        ? p(
            s.meeting_url
              ? `Meeting link: <a href="${escapeHtml(s.meeting_url)}" style="color:#166534;">${escapeHtml(s.meeting_url)}</a>`
              : escapeHtml(link),
          )
        : "",
      googleUrl ? p(`<a href="${escapeHtml(googleUrl)}" style="color:#166534;">Add to Google Calendar</a>`) : "",
      p(`<a href="${escapeHtml(pageUrl)}" style="color:#166534;">The retreat's page</a>`),
    ].join("\n"),
  );
  const text = [
    greeting,
    "",
    lead,
    ...(kind === "cancel" ? [] : ["", s.title, when]),
    ...(link ? ["", link] : []),
    ...(googleUrl ? ["", `Add to Google Calendar: ${googleUrl}`] : []),
    "",
    `The retreat's page: ${pageUrl}`,
  ].join("\n");
  return { subject, html, text };
}

export async function runRetreatSessionInvites(
  admin: SupabaseClient,
  { now, deadline }: { now: Date; deadline: number },
): Promise<SessionInviteSummary & { off?: true }> {
  const summary: SessionInviteSummary = { sent: 0, updated: 0, cancelled: 0, failed: 0, stoppedEarly: false, errors: [] };
  const { data: settings } = await admin.from("retreat_settings").select("comm_sending_from").maybeSingle();
  if (!settings?.comm_sending_from) return { ...summary, off: true };
  const nowIso = now.toISOString();

  const [{ data: sessionRows, error: sError }, { data: inviteRows, error: iError }] = await Promise.all([
    admin
      .from("retreat_sessions")
      .select("id, event_id, title, starts_at, ends_at, meeting_url, audience, standard_key")
      .gt("starts_at", nowIso),
    admin
      .from("retreat_session_invites")
      .select("id, event_id, session_id, user_id, status, title, starts_at, ends_at, meeting_url, attempts, failed_version")
      .in("status", ["sent", "failed"])
      .gt("starts_at", nowIso),
  ]);
  if (sError) throw new Error(`loading sessions: ${sError.message}`);
  if (iError) throw new Error(`loading invites: ${iError.message}`);
  const sessions = (sessionRows ?? []) as SessionRow[];
  const openInvites = (inviteRows ?? []) as InviteRow[];
  const eventIds = [...new Set([...sessions.map((s) => s.event_id), ...openInvites.map((i) => i.event_id)])];
  if (eventIds.length === 0) return summary;

  const { data: events, error: eError } = await admin
    .from("events")
    .select("id, name, timezone, status, lead_user_id")
    .in("id", eventIds)
    .eq("kind", "retreat");
  if (eError) throw new Error(`loading retreats: ${eError.message}`);

  for (const retreat of (events ?? []) as Retreat[]) {
    if (Date.now() > deadline) {
      summary.stoppedEarly = true;
      break;
    }
    try {
      await syncRetreat(admin, retreat, sessions.filter((s) => s.event_id === retreat.id), summary, deadline);
    } catch (err) {
      summary.errors.push(`retreat ${retreat.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return summary;
}

async function syncRetreat(
  admin: SupabaseClient,
  retreat: Retreat,
  sessions: SessionRow[],
  summary: SessionInviteSummary,
  deadline: number,
): Promise<void> {
  const people = await loadPeople(admin, retreat);
  // Every row for this retreat, for "was this ever sent" (cancelled rows too).
  const { data: rows, error } = await admin
    .from("retreat_session_invites")
    .select("id, event_id, session_id, user_id, status, title, starts_at, ends_at, meeting_url, attempts, failed_version")
    .eq("event_id", retreat.id);
  if (error) throw new Error(`invites: ${error.message}`);
  const invites = (rows ?? []) as InviteRow[];
  const byKey = new Map(invites.map((i) => [`${i.session_id}|${i.user_id}`, i]));

  const wanted = new Set<string>();
  for (const s of sessions) for (const [userId, p] of people) if (isFor(s, p)) wanted.add(`${s.id}|${userId}`);
  const nowMs = Date.now();
  const toCancel = invites.filter(
    (i) => i.status !== "cancelled" && !wanted.has(`${i.session_id}|${i.user_id}`) && new Date(i.starts_at).getTime() > nowMs,
  );

  const userIds = [...new Set([...[...wanted].map((k) => k.split("|")[1]), ...toCancel.map((i) => i.user_id)])];
  if (userIds.length === 0) return;
  const { data: profiles, error: pError } = await admin
    .from("profiles")
    .select("id, first_name, email, access_removed_at")
    .in("id", userIds);
  if (pError) throw new Error(`profiles: ${pError.message}`);
  const profileById = new Map(
    ((profiles ?? []) as { id: string; first_name: string | null; email: string | null; access_removed_at: string | null }[]).map((p) => [p.id, p]),
  );
  const contact = (userId: string) => {
    const p = profileById.get(userId);
    const email = p?.email?.trim();
    return p && email && !p.access_removed_at ? { email, firstName: p.first_name?.trim() ?? "" } : null;
  };

  const record = async (existing: InviteRow | undefined, patch: Record<string, unknown>, sessionId: number, userId: string) => {
    const row = { ...patch, updated_at: new Date().toISOString() };
    const { error: wError } = existing
      ? await admin.from("retreat_session_invites").update(row).eq("id", existing.id)
      : await admin.from("retreat_session_invites").insert({ ...row, event_id: retreat.id, session_id: sessionId, user_id: userId });
    if (wError) summary.errors.push(`retreat ${retreat.id} session ${sessionId} → ${userId}: recording it: ${wError.message}`);
  };

  // Invites and updates.
  for (const s of sessions) {
    const current = snap(s);
    const v = version(current);
    for (const [userId, p] of people) {
      if (!isFor(s, p)) continue;
      if (Date.now() > deadline) {
        summary.stoppedEarly = true;
        return;
      }
      const existing = byKey.get(`${s.id}|${userId}`);
      if (existing?.status === "sent" && version(existing) === v) continue;
      if (existing?.failed_version === v && existing.attempts >= MAX_ATTEMPTS) continue;
      const who = contact(userId);
      if (!who) continue;
      const kind = existing?.status === "sent" ? "update" : "new";
      const { ics, input } = icsFor(retreat, s.id, current, "REQUEST");
      try {
        await sendRetreatSessionInviteEmail({
          to: who.email,
          ...inviteEmail(kind, retreat, current, who.firstName, buildGoogleCalendarLink(input)),
          ics,
          method: "REQUEST",
        });
        await record(existing, { status: "sent", ...current, attempts: 0, failed_version: null, last_error: null, sent_at: new Date().toISOString() }, s.id, userId);
        if (kind === "update") summary.updated++;
        else summary.sent++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const attempts = existing?.failed_version === v ? existing.attempts + 1 : 1;
        // A row that was sent keeps what was sent; a first invite records what it tried.
        const patch = existing?.status === "sent" ? {} : { status: "failed", ...current };
        await record(existing, { ...patch, attempts, failed_version: v, last_error: message.slice(0, 500) }, s.id, userId);
        summary.failed++;
        summary.errors.push(`retreat ${retreat.id} session ${s.id} → ${userId}: ${message}`);
      }
    }
  }

  // Cancellations: sent invites nobody should have any more. A first invite
  // that never went just goes.
  for (const inv of toCancel) {
    if (Date.now() > deadline) {
      summary.stoppedEarly = true;
      return;
    }
    if (inv.status === "failed") {
      await admin.from("retreat_session_invites").delete().eq("id", inv.id);
      continue;
    }
    const cancelVersion = `cancel:${version(inv)}`;
    if (inv.failed_version === cancelVersion && inv.attempts >= MAX_ATTEMPTS) continue;
    const who = contact(inv.user_id);
    if (!who) {
      // Nowhere to send it: stop tracking it.
      await record(inv, { status: "cancelled" }, inv.session_id, inv.user_id);
      continue;
    }
    const sent = snap(inv);
    try {
      await sendRetreatSessionInviteEmail({
        to: who.email,
        ...inviteEmail("cancel", retreat, sent, who.firstName, null),
        ics: icsFor(retreat, inv.session_id, sent, "CANCEL").ics,
        method: "CANCEL",
      });
      await record(inv, { status: "cancelled", attempts: 0, failed_version: null, last_error: null, sent_at: new Date().toISOString() }, inv.session_id, inv.user_id);
      summary.cancelled++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = inv.failed_version === cancelVersion ? inv.attempts + 1 : 1;
      await record(inv, { attempts, failed_version: cancelVersion, last_error: message.slice(0, 500) }, inv.session_id, inv.user_id);
      summary.failed++;
      summary.errors.push(`retreat ${retreat.id} cancelling session ${inv.session_id} → ${inv.user_id}: ${message}`);
    }
  }
}
