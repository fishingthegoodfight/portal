import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The token in a self check-in QR code (/check-in/<token>): the event id
 * and an HMAC of it, so nobody can make one for an event by guessing ids.
 * Keyed off the service-role key (server-only), so there's no extra secret
 * to set up; rotating that key retires every printed code, which only
 * matters on the day. The token never expires on its own: when it works is
 * the event's check-in window (isCheckInOpen), checked on every use.
 * Server-only.
 */
const LABEL = "ftgf-self-checkin:v1:";

function signature(eventId: number): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createHmac("sha256", key).update(`${LABEL}${eventId}`).digest("base64url").slice(0, 22);
}

export function selfCheckInToken(eventId: number): string {
  return `${eventId}-${signature(eventId)}`;
}

/** The event id a token is for, or null when it isn't a genuine one. */
export function eventIdFromSelfCheckInToken(token: string): number | null {
  const match = /^(\d{1,12})-([A-Za-z0-9_-]{22})$/.exec(token.trim());
  if (!match) return null;
  const eventId = Number(match[1]);
  const expected = Buffer.from(signature(eventId));
  const given = Buffer.from(match[2]);
  return expected.length === given.length && timingSafeEqual(expected, given) ? eventId : null;
}

/** The path the QR code opens. */
export function selfCheckInPath(eventId: number): string {
  return `/check-in/${selfCheckInToken(eventId)}`;
}
