import type { createClient } from "@/lib/supabase/server";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/** One row of member_attendance(): a checked-in RSVP or shift, a confirmed
 * retreat registration or retreat volunteer assignment, or a confirmed
 * upcoming one. No-shows, cancellations and waitlist outcomes never come
 * back from the database. */
type AttendanceRow = {
  kind: "rsvp" | "shift" | "retreat" | "retreat_staff";
  event_id: number;
  event_name: string;
  starts_at: string;
  timezone: string;
  chapter: string | null;
  volunteer_role: string | null;
  imported: boolean;
  upcoming: boolean;
};

/** One event on someone's attendance: their RSVP and any shifts, together. */
export type AttendedEvent = {
  eventId: number;
  name: string;
  startsAt: string;
  timezone: string;
  chapter: string | null;
  upcoming: boolean;
  /** A retreat they registered for or staffed (not an imported one, which
   * is an RSVP). */
  retreat: boolean;
  /** As a participant (an RSVP), not only as a volunteer. */
  participant: boolean;
  volunteerRoles: string[];
  imported: boolean;
};

/** Their actual attendance (member_attendance), one entry per event, newest
 * first. The same for admins and chapter leads, from every chapter. */
export async function loadAttendance(supabase: SupabaseServerClient, userId: string): Promise<AttendedEvent[]> {
  const { data, error } = await supabase.rpc("member_attendance", { p_user_id: userId });
  if (error) throw new Error(`member_attendance: ${error.message}`);
  const byEvent = new Map<number, AttendedEvent>();
  for (const row of (data ?? []) as AttendanceRow[]) {
    const id = Number(row.event_id);
    const entry =
      byEvent.get(id) ??
      byEvent
        .set(id, {
          eventId: id,
          name: row.event_name,
          startsAt: row.starts_at,
          timezone: row.timezone,
          chapter: row.chapter,
          upcoming: row.upcoming,
          retreat: false,
          participant: false,
          volunteerRoles: [],
          imported: false,
        })
        .get(id)!;
    if (row.kind === "retreat" || row.kind === "retreat_staff") entry.retreat = true;
    if (row.kind === "rsvp" || row.kind === "retreat") entry.participant = true;
    else if (row.volunteer_role && !entry.volunteerRoles.includes(row.volunteer_role)) {
      entry.volunteerRoles.push(row.volunteer_role);
    }
    entry.imported ||= row.imported;
  }
  return [...byEvent.values()].sort((a, b) => b.startsAt.localeCompare(a.startsAt) || a.eventId - b.eventId);
}

/** "Attended", "Volunteered: Guide", "RSVP'd", "Registered", … */
export function attendanceLine(e: AttendedEvent): string {
  const roles = e.volunteerRoles.join(", ");
  const signedUp = e.retreat ? "Registered" : "RSVP'd";
  if (e.upcoming) {
    if (roles) return e.participant ? `${signedUp} · volunteering: ${roles}` : `Volunteering: ${roles}`;
    return signedUp;
  }
  if (roles) return e.participant ? `Attended · volunteered: ${roles}` : `Volunteered: ${roles}`;
  return "Attended";
}
