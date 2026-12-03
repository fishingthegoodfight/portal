import { formatDateInZone } from "@/lib/format-date";

/** When an event ran — what "after the event" is measured against. */
export type EventTiming = { startsAt: string; endsAt: string | null; timeZone: string };

/**
 * Whether the instant `at` (ISO) is after the event: past its end, or, for
 * an event with no end time, on a later day (its time zone) than it
 * started. The same line as event_has_ended in the database, which decides
 * when a walk-up can no longer sign in the portal. Plain function, safe in
 * client components.
 */
export function isAfterEvent(at: string, timing: EventTiming): boolean {
  const instant = new Date(at).getTime();
  const start = new Date(timing.startsAt).getTime();
  const end = timing.endsAt ? new Date(timing.endsAt).getTime() : start;
  return end > start
    ? instant > end
    : instant > start && formatDateInZone(at, timing.timeZone) !== formatDateInZone(timing.startsAt, timing.timeZone);
}

/** Hours before the event starts that the walk-up check-in QR code opens. */
export const CHECK_IN_OPENS_HOURS_BEFORE = 3;
/** Hours after the event's end that check-in stays open: events run over,
 * and people arrive late. Signing the waiver at the check-in table (the
 * lead's Add walk-up, or the QR code) works until then. */
export const CHECK_IN_GRACE_HOURS = 3;

const HOUR_MS = 3_600_000;

/**
 * Whether check-in has closed at `at`: past the event's end plus
 * CHECK_IN_GRACE_HOURS. An event with no end time closes on a later day
 * than it started (its time zone), as isAfterEvent. From then on a walk-up
 * can't sign the waiver in the portal (they're usually not there, and a
 * signature typed later would count for the whole year): only a paper
 * waiver the lead holds, or "No waiver on file". Plain function, safe in
 * client components.
 */
export function isCheckInClosed(at: string, timing: EventTiming): boolean {
  const start = new Date(timing.startsAt).getTime();
  const end = timing.endsAt ? new Date(timing.endsAt).getTime() : start;
  if (end > start) return new Date(at).getTime() > end + CHECK_IN_GRACE_HOURS * HOUR_MS;
  return isAfterEvent(at, timing);
}

/** Whether the self check-in QR code works at `at`: from
 * CHECK_IN_OPENS_HOURS_BEFORE the start until check-in closes. */
export function isCheckInOpen(at: string, timing: EventTiming): boolean {
  const opensAt = new Date(timing.startsAt).getTime() - CHECK_IN_OPENS_HOURS_BEFORE * HOUR_MS;
  return new Date(at).getTime() >= opensAt && !isCheckInClosed(at, timing);
}
