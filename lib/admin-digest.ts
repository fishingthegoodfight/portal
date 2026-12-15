import type { createAdminClient } from "@/lib/supabase/admin";
import type { AdminDigestSection } from "@/lib/email/templates";
import { getSiteUrl } from "@/lib/site-url";
import { formatDateInZone } from "@/lib/format-date";
import { formatCheckDate } from "@/lib/practical-checks";
import { denverDaysBetween, REFERENCE_MAX_REMINDERS, REFERENCE_RESPONSE_DAYS } from "@/lib/volunteer-references";
import { retreatRegistrationsYesterday, retreatWelcomeCallsDue } from "@/lib/retreat-call-digest";
import { loadChapters } from "@/lib/chapters";
import { eventYear, waiverStateForEvent } from "@/lib/waivers";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * The daily admin digest (app/api/cron/admin-digest): one email listing
 * everything that needs an admin's attention, section by section. Each
 * source returns its section plus how to mark its items as sent, so nothing
 * is listed twice and nothing is marked unless the email actually went out.
 *
 * To add a section, write another DigestSource and add it to DIGEST_SOURCES in the order it should appear.
 * Every section is a standing reminder: listed every day until it's dealt
 * with, with markSent left empty. Don't make one "list once" — a missed
 * digest would then lose it for good. Things that need noticing the moment
 * they happen (a new application) get their own immediate email instead.
 * markSent stays as the hook for a source that ever needs it.
 */
export type DigestSource = (admin: AdminClient) => Promise<{
  section: AdminDigestSection;
  markSent: () => Promise<void>;
}>;

/** Every application at Ready to screen, however it got there (arrived
 * ready, or reached the attendance minimum later). Listed every day until
 * it's actioned, like every other section. The moment one arrives is covered
 * separately by the new-application email (sendAdminNewApplicationEmail). */
const readyApplications: DigestSource = async (admin) => {
  const { data, error } = await admin.rpc("digest_ready_applications");
  if (error) throw new Error(`digest_ready_applications: ${error.message}`);
  const rows = (data ?? []) as {
    id: number;
    full_name: string;
    chapters: string[];
    ready_since: string;
    attended: number;
  }[];
  return {
    section: {
      title: "Ready to screen",
      intro: "They've reached the events-attended minimum. Invite them to schedule a call, or ask them to attend a few more events.",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · ${row.attended} events attended · ready ${daysSince(row.ready_since)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

/** Days an application can sit at Waiting on attendance before it's named
 * in the digest. */
const WAITING_ON_ATTENDANCE_DAYS = 30;

/** Waiting on attendance for more than WAITING_ON_ATTENDANCE_DAYS, so none
 * sit there unnoticed. For information only: they move on by themselves as
 * they attend. Counted from when they entered that status (on applying, or
 * when asked to attend more). */
const longWaitingOnAttendance: DigestSource = async (admin) => {
  const cutoff = new Date(Date.now() - WAITING_ON_ATTENDANCE_DAYS * 86_400_000).toISOString();
  const { data, error } = await admin
    .from("volunteer_applications")
    .select("id, full_name, chapters, status_changed_at")
    .eq("status", "waiting_on_attendance")
    .lt("status_changed_at", cutoff)
    .order("status_changed_at");
  if (error) throw new Error(`loading applications waiting on attendance: ${error.message}`);
  const rows = (data ?? []) as { id: number; full_name: string; chapters: string[]; status_changed_at: string }[];
  return {
    section: {
      title: `Waiting on attendance for over ${WAITING_ON_ATTENDANCE_DAYS} days (${rows.length})`,
      intro: "Nothing to do. They move to Ready to screen by themselves once they reach the minimum.",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · waiting ${daysSince(row.status_changed_at)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

type ScreenedRow = {
  id: number;
  full_name: string;
  chapters: string[];
  screened_since: string;
  decline_recommended: boolean;
  /** The latest call's "Pause, revisit later" date; null if it wasn't a pause. */
  revisit_on: string | null;
  /** revisit_on has arrived (Denver date). */
  revisit_due: boolean;
};

async function loadScreened(admin: AdminClient): Promise<ScreenedRow[]> {
  const { data, error } = await admin.rpc("digest_screened_applications");
  if (error) throw new Error(`digest_screened_applications: ${error.message}`);
  return (data ?? []) as ScreenedRow[];
}

function daysSince(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "since today" : `for ${days} ${days === 1 ? "day" : "days"}`;
}

/** Screened applications whose latest call recommends declining — only an
 * admin can decline. Listed every day until actioned. Never says what the
 * outcome was: recipients may not have the screening flag. */
const screeningDecisions: DigestSource = async (admin) => {
  const rows = (await loadScreened(admin)).filter((r) => r.decline_recommended);
  return {
    section: {
      title: "Screening calls needing an admin decision",
      intro: "Open each one to see the screening call (needs volunteer-screening access).",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · screened ${daysSince(row.screened_since)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

/** Paused on the call ("Pause, revisit later") and the revisit date has
 * come. Listed every day from that date until someone acts — a new call,
 * references sent, or a decline. Before the date, a paused application is
 * in no section at all. */
const pausedToRevisit: DigestSource = async (admin) => {
  const rows = (await loadScreened(admin)).filter((r) => r.revisit_on != null && r.revisit_due);
  return {
    section: {
      title: "Paused applications to revisit",
      intro: "Paused after the screening call until now. Record another call, send references, or decline.",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · revisit from ${formatCheckDate(row.revisit_on as string)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

/** Screened and waiting on references to be sent — so nothing stalls after
 * the call. Listed every day while it applies. Paused ones aren't waiting
 * on references. */
const screenedAwaitingReferences: DigestSource = async (admin) => {
  const rows = (await loadScreened(admin)).filter((r) => !r.decline_recommended && r.revisit_on == null);
  return {
    section: {
      title: "Screened, references not sent yet",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · screened ${daysSince(row.screened_since)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

type OutstandingReferenceRow = {
  application_id: number;
  slot: number;
  name: string;
  requested_at: string;
  reminders_sent: number;
  manual_reminders_sent: number;
  gave_up_at: string | null;
  volunteer_applications: { full_name: string; chapters: string[] } | null;
};

/** Live, unanswered reference requests on applications still waiting on
 * references, oldest first. */
async function loadOutstandingReferences(admin: AdminClient): Promise<OutstandingReferenceRow[]> {
  const { data, error } = await admin
    .from("volunteer_reference_requests")
    .select(
      "application_id, slot, name, requested_at, reminders_sent, manual_reminders_sent, gave_up_at, volunteer_applications!inner(full_name, chapters, status)",
    )
    .is("replaced_at", null)
    .is("submitted_at", null)
    .eq("volunteer_applications.status", "references_out")
    .order("requested_at");
  if (error) throw new Error(`loading outstanding references: ${error.message}`);
  return (data ?? []) as unknown as OutstandingReferenceRow[];
}

function referenceItem(row: OutstandingReferenceRow, extra: string) {
  const waiting = denverDaysBetween(new Date(row.requested_at), new Date());
  const manual = row.manual_reminders_sent > 0 ? ` (+${row.manual_reminders_sent} by hand)` : "";
  return {
    label: `${row.volunteer_applications?.full_name ?? "An applicant"} — reference ${row.slot} (${row.name})`,
    detail: `waiting ${waiting} ${waiting === 1 ? "day" : "days"} · ${row.reminders_sent} of ${REFERENCE_MAX_REMINDERS} reminders${manual}${extra}`,
    url: `${getSiteUrl()}/protected/admin/applications/${row.application_id}`,
  };
}

/** Reference requests past the date the reference was asked to answer by
 * (REFERENCE_RESPONSE_DAYS after the request), reminders still going.
 * Before that a request isn't listed at all: it's just waiting, and the
 * weekly reminders take care of it. Listed every day once overdue, until
 * answered, replaced, or given up (then it moves to "needs a replacement"). */
const overdueReferences: DigestSource = async (admin) => {
  const now = new Date();
  const rows = (await loadOutstandingReferences(admin)).filter(
    (r) => r.gave_up_at == null && denverDaysBetween(new Date(r.requested_at), now) > REFERENCE_RESPONSE_DAYS,
  );
  return {
    section: {
      title: "Overdue references",
      intro: `Not answered within ${REFERENCE_RESPONSE_DAYS} days. Reminders go out weekly, up to ${REFERENCE_MAX_REMINDERS}; nudge them yourself if you'd like.`,
      items: rows.map((row) => referenceItem(row, "")),
    },
    markSent: async () => {},
  };
};

/** Gone quiet a week after the third reminder: needs a replacement from the
 * applicant. Listed every day until replaced (or answered after all). */
const referencesNeedingReplacement: DigestSource = async (admin) => {
  const rows = (await loadOutstandingReferences(admin)).filter((r) => r.gave_up_at != null);
  return {
    section: {
      title: "References that need a replacement",
      intro: `No answer after ${REFERENCE_MAX_REMINDERS} reminders, and no more are going out. Ask the applicant for someone else, then use "Replace this reference".`,
      items: rows.map((row) => referenceItem(row, ` · stopped ${formatDateInZone(row.gave_up_at as string, "America/Denver")}`)),
    },
    markSent: async () => {},
  };
};

/** Both references in, not yet marked reviewed. Listed every day until an
 * admin does. */
const referencesToReview: DigestSource = async (admin) => {
  const { data, error } = await admin
    .from("volunteer_applications")
    .select("id, full_name, chapters, status_changed_at")
    .eq("status", "references_in")
    .is("references_reviewed_at", null)
    .order("status_changed_at");
  if (error) throw new Error(`loading references to review: ${error.message}`);
  const rows = (data ?? []) as { id: number; full_name: string; chapters: string[]; status_changed_at: string }[];
  return {
    section: {
      title: "References in, ready to review",
      intro: "Both references have answered. Read them and mark them reviewed — the step before approval.",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · in ${daysSince(row.status_changed_at)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

/** References reviewed, waiting on an admin's approval (phase 4). Listed
 * every day until approved or declined. Once references are marked reviewed
 * an application leaves "References in, ready to review", so it's never in
 * both. */
const awaitingApproval: DigestSource = async (admin) => {
  const { data, error } = await admin
    .from("volunteer_applications")
    .select("id, full_name, chapters, references_reviewed_at")
    .eq("status", "references_in")
    .not("references_reviewed_at", "is", null)
    .order("references_reviewed_at");
  if (error) throw new Error(`loading applications awaiting approval: ${error.message}`);
  const rows = (data ?? []) as { id: number; full_name: string; chapters: string[]; references_reviewed_at: string }[];
  return {
    section: {
      title: "Waiting on your approval",
      intro: "References are reviewed. Choose their roles and approve, or decline.",
      items: rows.map((row) => ({
        label: row.full_name,
        detail: `${row.chapters.join(", ")} · waiting ${daysSince(row.references_reviewed_at)}`,
        url: `${getSiteUrl()}/protected/admin/applications/${row.id}`,
      })),
    },
    markSent: async () => {},
  };
};

/**
 * A number worth seeing that isn't a task: one line under "For information"
 * at the end of the digest, not counted in the subject. Null when there's
 * nothing to say. A note never causes a send — it's only included when a
 * section has items and the digest is going anyway — so it should look back
 * over a window long enough not to be missed on a quiet day.
 */
export type DigestNote = (admin: AdminClient) => Promise<string | null>;

/** The window the paper-waiver count looks back over, in days. */
const PAPER_WAIVER_WINDOW_DAYS = 30;

/** How many paper waivers leads recorded (event_paper_waivers) — a rare
 * fallback for when signing on the lead's phone fails. Ones an admin has
 * since removed as a mistake aren't counted. Just the number: if
 * it climbs, something is wrong with how check-in is being run. A failure
 * here (e.g. the table isn't there yet) is logged and leaves the line out
 * rather than stopping the digest. */
const paperWaivers: DigestNote = async (admin) => {
  const countSince = async (days: number) => {
    const { count, error } = await admin
      .from("event_paper_waivers")
      .select("*", { count: "exact", head: true })
      .gte("recorded_at", new Date(Date.now() - days * 86_400_000).toISOString());
    if (error) throw new Error(error.message);
    return count ?? 0;
  };
  try {
    const [lastDay, inWindow] = await Promise.all([countSince(1), countSince(PAPER_WAIVER_WINDOW_DAYS)]);
    if (inWindow === 0) return null;
    return `Paper waivers: ${lastDay} recorded in the last day, ${inWindow} in the last ${PAPER_WAIVER_WINDOW_DAYS} days. Each covers one event only; they sign in the portal at their next one.`;
  } catch (err) {
    console.error("[admin-digest] counting paper waivers failed:", err);
    return null;
  }
};

/** The window the automatic lead assignments are listed over, in days. */
const LEAD_ASSIGNMENT_WINDOW_DAYS = 7;

/** Leads assigned automatically (event_lead_auto_assignments): someone named
 * as an event's lead by email before they had an account, assigned when the
 * account arrived. Named one by one — it grants manage rights on an event,
 * so it should be seen to have happened. A failure here is logged and
 * leaves the line out rather than stopping the digest. */
const autoAssignedLeads: DigestNote = async (admin) => {
  try {
    const { data, error } = await admin
      .from("event_lead_auto_assignments")
      .select("person_name, assigned_at, events(name, starts_at, timezone)")
      .gte("assigned_at", new Date(Date.now() - LEAD_ASSIGNMENT_WINDOW_DAYS * 86_400_000).toISOString())
      .order("assigned_at");
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as {
      person_name: string;
      events: { name: string; starts_at: string; timezone: string } | null;
    }[];
    if (rows.length === 0) return null;
    const list = rows
      .map((row) =>
        row.events
          ? `${row.person_name} → ${row.events.name} (${formatDateInZone(row.events.starts_at, row.events.timezone)})`
          : row.person_name,
      )
      .join("; ");
    return `Event leads assigned automatically in the last ${LEAD_ASSIGNMENT_WINDOW_DAYS} days, because their new account's email matched the event's lead email: ${list}.`;
  } catch (err) {
    console.error("[admin-digest] listing automatic lead assignments failed:", err);
    return null;
  }
};

export const DIGEST_NOTES: DigestNote[] = [paperWaivers, autoAssignedLeads];

/** In the order the sections appear — most pressing first. */
/** How far back attendance with no waiver on file is listed, in days. */
const NO_WAIVER_WINDOW_DAYS = 30;

/** Attendance a lead recorded after an event with no waiver at all
 * (event_no_waiver_records, "No waiver on file" on the walk-up form): the
 * liability already happened, so each is named for follow-up, every day for
 * NO_WAIVER_WINDOW_DAYS after it was recorded — until the person signs that
 * event's waiver (its state and year, any version) at a later RSVP, which
 * covers them for the year and settles it. A failure (e.g. the table
 * isn't there yet) is logged and leaves the section empty rather than
 * stopping the digest. */
const attendedWithoutWaiver: DigestSource = async (admin) => {
  const title = (count: number) => `Attended with no waiver on file (${count})`;
  try {
    const { data, error } = await admin
      .from("event_no_waiver_records")
      .select(
        "event_id, recorded_by_name, recorded_at, rsvp:rsvps(user_id), event:events(name, chapter, waiver_state, starts_at, timezone)",
      )
      .gte("recorded_at", new Date(Date.now() - NO_WAIVER_WINDOW_DAYS * 86_400_000).toISOString())
      .order("recorded_at");
    if (error) throw new Error(error.message);
    const recorded = (data ?? []) as unknown as {
      event_id: number;
      recorded_by_name: string;
      rsvp: { user_id: string } | null;
      event: { name: string; chapter: string | null; waiver_state: string | null; starts_at: string; timezone: string } | null;
    }[];
    // Participant waivers each person has signed since, as "user|state|year".
    const recordedUserIds = [...new Set(recorded.map((row) => row.rsvp?.user_id).filter((id): id is string => Boolean(id)))];
    const signed = new Set<string>();
    if (recordedUserIds.length) {
      const { data: signatures, error: sigError } = await admin
        .from("waiver_signatures")
        .select("user_id, waiver:waivers!inner(state, year, audience)")
        .in("user_id", recordedUserIds)
        .eq("waiver.audience", "participant");
      if (sigError) throw new Error(sigError.message);
      for (const sig of (signatures ?? []) as unknown as { user_id: string; waiver: { state: string; year: number } }[]) {
        signed.add(`${sig.user_id}|${sig.waiver.state}|${sig.waiver.year}`);
      }
    }
    const chapters = signed.size ? await loadChapters(admin) : [];
    const rows = recorded.filter((row) => {
      if (!row.rsvp || !row.event) return true;
      const state = waiverStateForEvent(row.event, chapters);
      return !state || !signed.has(`${row.rsvp.user_id}|${state}|${eventYear(row.event.starts_at, row.event.timezone)}`);
    });
    const userIds = [...new Set(rows.map((row) => row.rsvp?.user_id).filter((id): id is string => Boolean(id)))];
    const { data: profiles } = userIds.length
      ? await admin.from("profiles").select("id, first_name, last_name, email").in("id", userIds)
      : { data: [] };
    const nameById = new Map(
      ((profiles ?? []) as { id: string; first_name: string | null; last_name: string | null; email: string | null }[]).map(
        (p) => [p.id, [p.first_name, p.last_name].filter(Boolean).join(" ") || p.email || "Someone"],
      ),
    );
    return {
      section: {
        title: title(rows.length),
        intro: `Recorded after the event in the last ${NO_WAIVER_WINDOW_DAYS} days with no waiver signed or on paper, and not signed since. Follow up with the lead who recorded it.`,
        items: rows.map((row) => ({
          label: nameById.get(row.rsvp?.user_id ?? "") ?? "Someone",
          detail: `${row.event ? `${row.event.name} (${formatDateInZone(row.event.starts_at, row.event.timezone)})` : "An event"} · recorded by ${row.recorded_by_name}`,
          url: `${getSiteUrl()}/protected/admin/events/${row.event_id}`,
        })),
      },
      markSent: async () => {},
    };
  } catch (err) {
    console.error("[admin-digest] listing attendance with no waiver on file failed:", err);
    return { section: { title: title(0), items: [] }, markSent: async () => {} };
  }
};

export const DIGEST_SOURCES: DigestSource[] = [
  retreatRegistrationsYesterday,
  retreatWelcomeCallsDue,
  attendedWithoutWaiver,
  readyApplications,
  screeningDecisions,
  referencesNeedingReplacement,
  referencesToReview,
  awaitingApproval,
  pausedToRevisit,
  screenedAwaitingReferences,
  overdueReferences,
  longWaitingOnAttendance,
];
