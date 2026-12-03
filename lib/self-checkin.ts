import { createAdminClient } from "@/lib/supabase/admin";
import { eventIdFromSelfCheckInToken } from "@/lib/self-checkin-token";
import {
  CHECK_IN_GRACE_HOURS,
  CHECK_IN_OPENS_HOURS_BEFORE,
  isCheckInClosed,
  isCheckInOpen,
  type EventTiming,
} from "@/lib/event-timing";
import { formatEventDateRange, formatEventInstant } from "@/lib/format-date";

/**
 * Self check-in: the event's QR code (shown from the roster) opens
 * /check-in/<token> on the walk-up's own phone. They type their email, fill
 * in only what isn't on file, sign the waiver, and land on the roster
 * checked in — the same path as the lead's Add walk-up
 * (lib/walkup-core.ts), without the lead typing anything.
 *
 * Nobody is signed in there, so everything is read with the service-role
 * client, gated on the token (lib/self-checkin-token.ts) and the event's
 * check-in window (lib/event-timing.ts): from CHECK_IN_OPENS_HOURS_BEFORE
 * its start until CHECK_IN_GRACE_HOURS after its end. Nothing on file is
 * ever shown back: only which fields to ask for. Server-only.
 */
export type SelfCheckinEvent = {
  id: number;
  name: string;
  chapter: string | null;
  dateRange: string;
  timing: EventTiming;
  registrationSections: string[];
  waiverState: string | null;
};

export type SelfCheckinState =
  | { kind: "invalid" }
  /** Real event, but not checking anyone in now — `message` says why. */
  | { kind: "unavailable"; event: SelfCheckinEvent; message: string }
  | { kind: "open"; event: SelfCheckinEvent };

export async function loadSelfCheckin(token: string): Promise<SelfCheckinState> {
  const eventId = eventIdFromSelfCheckInToken(token);
  if (eventId == null) return { kind: "invalid" };

  const { data } = await createAdminClient()
    .from("events")
    .select("id, name, chapter, kind, status, starts_at, ends_at, timezone, registration_sections, waiver_state")
    .eq("id", eventId)
    .maybeSingle();
  if (!data) return { kind: "invalid" };

  const timing: EventTiming = {
    startsAt: data.starts_at as string,
    endsAt: (data.ends_at as string | null) ?? null,
    timeZone: data.timezone as string,
  };
  const event: SelfCheckinEvent = {
    id: data.id as number,
    name: data.name as string,
    chapter: (data.chapter as string | null) ?? null,
    dateRange: formatEventDateRange(timing.startsAt, timing.endsAt, timing.timeZone),
    timing,
    registrationSections: (data.registration_sections as string[] | null) ?? [],
    waiverState: (data.waiver_state as string | null) ?? null,
  };

  if (data.status !== "scheduled") {
    return { kind: "unavailable", event, message: "This event was cancelled, so there's no check-in." };
  }
  // Retreats are registered and paid for ahead: no walk-ups.
  if (data.kind === "retreat") {
    return { kind: "unavailable", event, message: "Please check in with the retreat's organizers." };
  }
  const now = new Date().toISOString();
  if (!isCheckInOpen(now, timing)) {
    if (isCheckInClosed(now, timing)) {
      return {
        kind: "unavailable",
        event,
        message: "Check-in for this event has closed. Please see the event lead.",
      };
    }
    const opensAt = new Date(
      new Date(timing.startsAt).getTime() - CHECK_IN_OPENS_HOURS_BEFORE * 3_600_000,
    ).toISOString();
    return {
      kind: "unavailable",
      event,
      message: `Check-in opens ${formatEventInstant(opensAt, timing.timeZone)}.`,
    };
  }
  return { kind: "open", event };
}

/** For the roster's QR panel: when the code works, in the event's zone. */
export function selfCheckinWindowLabel(timing: EventTiming): string {
  const opensAt = new Date(new Date(timing.startsAt).getTime() - CHECK_IN_OPENS_HOURS_BEFORE * 3_600_000);
  const opens = formatEventInstant(opensAt.toISOString(), timing.timeZone);
  const start = new Date(timing.startsAt).getTime();
  const end = timing.endsAt ? new Date(timing.endsAt).getTime() : start;
  if (end > start) {
    const closes = formatEventInstant(new Date(end + CHECK_IN_GRACE_HOURS * 3_600_000).toISOString(), timing.timeZone);
    return `Works from ${opens} until ${closes} (${CHECK_IN_GRACE_HOURS} hours after the event ends).`;
  }
  return `Works from ${opens} until the end of the event's day.`;
}
