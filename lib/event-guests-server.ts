import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendGuestWaiverEmail, type RsvpEmailEvent } from "@/lib/email/send";
import { formatDateInZone, formatEventDateRange } from "@/lib/format-date";
import { EVENT_GUEST_COLUMNS, type EventGuest, type EventGuestRow } from "@/lib/event-guests";
import { getSiteUrl } from "@/lib/site-url";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveEventWaiver, waiverHeading, type WaiverInfo } from "@/lib/waivers";

/**
 * Plus-ones, server side (see lib/event-guests.ts). The waiver link is
 * /guest-waiver/<token>: 32 random bytes, of which only the SHA-256 is
 * stored (event_guests.waiver_token_hash). Opening the link only shows the
 * waiver; signing it is a form post, so a mail scanner opening it does no
 * harm. "Resend" makes a new token, which retires the old link.
 */

export function newGuestToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashGuestToken(token) };
}

export function hashGuestToken(token: string): string {
  return createHash("sha256").update(token.trim()).digest("hex");
}

export function guestWaiverUrl(token: string): string {
  return `${getSiteUrl()}/guest-waiver/${token}`;
}

/** A row as the member/roster see it. `currentWaiverId` is the event's
 * active waiver (null when none is published). */
export function toEventGuest(row: EventGuestRow, currentWaiverId: number | null, timeZone: string): EventGuest {
  const signed = row.waiver_signed_at != null && currentWaiverId != null && row.waiver_id === currentWaiverId;
  return {
    id: row.id,
    eventId: row.event_id,
    hostUserId: row.host_user_id,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    emergencyContact: row.emergency_contact,
    emergencyPhone: row.emergency_phone,
    answers: (row.answers ?? {}) as Record<string, string>,
    dietaryNotes: row.dietary_notes,
    waiverSigned: signed,
    waiverSignedOn: signed && row.waiver_signed_at ? formatDateInZone(row.waiver_signed_at, timeZone) : null,
    waiverLinkSentAt: row.waiver_link_sent_at,
    checkedInAt: row.checked_in_at,
  };
}

type GuestEvent = { id: number; chapter: string | null; waiver_state: string | null; starts_at: string; timezone: string };

/** The event's active waiver id, or null. */
async function currentWaiverId(supabase: SupabaseClient, event: GuestEvent): Promise<number | null> {
  const requirement = await resolveEventWaiver(supabase, event);
  return requirement.kind === "ok" ? requirement.waiver.id : null;
}

/** Confirmed plus-ones at an event (RLS: the caller's own, or all of them
 * for a manager), with their waiver status. */
export async function loadEventGuests(
  supabase: SupabaseClient,
  event: GuestEvent,
  options: { hostUserId?: string } = {},
): Promise<EventGuest[]> {
  let query = supabase
    .from("event_guests")
    .select(EVENT_GUEST_COLUMNS)
    .eq("event_id", event.id)
    .eq("status", "confirmed")
    .order("created_at", { ascending: true });
  if (options.hostUserId) query = query.eq("host_user_id", options.hostUserId);
  const { data, error } = await query;
  if (error) {
    console.error(`[guests] event ${event.id}: loading guests failed:`, error.message);
    return [];
  }
  if (!data || data.length === 0) return [];
  const waiverId = await currentWaiverId(supabase, event);
  return (data as unknown as EventGuestRow[]).map((row) => toEventGuest(row, waiverId, event.timezone));
}

const EMAIL_EVENT_COLUMNS =
  "id, name, starts_at, ends_at, timezone, location, lead_name, lead_phone, lead_email, custom_email_note, occurrence_note, virtual_link, virtual_access_notes, ics_sequence";

/** Emails the guest their waiver link (read with the service role: the
 * caller has just added or reset this guest). Never throws: a failed email
 * is logged, and "Resend" is there to try again. Returns whether it went. */
export async function emailGuestWaiverLink(params: {
  guestId: number;
  token: string;
  reminder: boolean;
}): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { data: guest } = await admin
      .from("event_guests")
      .select("id, event_id, host_user_id, first_name, email")
      .eq("id", params.guestId)
      .maybeSingle();
    if (!guest) return false;
    const [{ data: event }, { data: host }] = await Promise.all([
      admin.from("events").select(EMAIL_EVENT_COLUMNS).eq("id", guest.event_id).maybeSingle(),
      admin.from("profiles").select("first_name, last_name, email").eq("id", guest.host_user_id).maybeSingle(),
    ]);
    if (!event) return false;
    const hostName = [host?.first_name, host?.last_name].filter(Boolean).join(" ") || "A friend";
    await sendGuestWaiverEmail({
      event: event as RsvpEmailEvent,
      toEmail: guest.email as string,
      signUrl: guestWaiverUrl(params.token),
      guestFirstName: (guest.first_name as string) ?? "",
      hostName,
      reminder: params.reminder,
    });
    await admin
      .from("event_guests")
      .update({ waiver_link_sent_at: new Date().toISOString() })
      .eq("id", params.guestId);
    return true;
  } catch (err) {
    console.error(`[guests] guest ${params.guestId}: waiver link email failed:`, err);
    return false;
  }
}

/** What the /guest-waiver/<token> page shows. */
export type GuestWaiverPage =
  | { kind: "invalid" }
  | {
      kind: "ok";
      guestName: string;
      hostName: string;
      event: { name: string; dateRange: string; location: string | null; cancelled: boolean; over: boolean };
      waiver: WaiverInfo;
    };

type GuestByToken = {
  id: number;
  event_id: number;
  host_user_id: string;
  first_name: string;
  last_name: string;
  status: string;
  waiver_id: number | null;
  waiver_signed_at: string | null;
};

async function guestByToken(token: string): Promise<GuestByToken | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const { data } = await createAdminClient()
    .from("event_guests")
    .select("id, event_id, host_user_id, first_name, last_name, status, waiver_id, waiver_signed_at")
    .eq("waiver_token_hash", hashGuestToken(token))
    .maybeSingle();
  return (data as GuestByToken | null) ?? null;
}

export async function loadGuestWaiverPage(token: string): Promise<GuestWaiverPage> {
  const guest = await guestByToken(token);
  if (!guest || guest.status !== "confirmed") return { kind: "invalid" };
  const admin = createAdminClient();
  const [{ data: event }, { data: host }] = await Promise.all([
    admin
      .from("events")
      .select("id, name, chapter, waiver_state, starts_at, ends_at, timezone, location, status")
      .eq("id", guest.event_id)
      .maybeSingle(),
    admin.from("profiles").select("first_name, last_name").eq("id", guest.host_user_id).maybeSingle(),
  ]);
  if (!event) return { kind: "invalid" };
  const requirement = await resolveEventWaiver(admin, event);
  const guestName = `${guest.first_name} ${guest.last_name}`.trim();
  let waiver: WaiverInfo;
  if (requirement.kind !== "ok") {
    waiver = { status: "unavailable", message: "The waiver for this event isn't ready yet. Please check back soon." };
  } else if (guest.waiver_id === requirement.waiver.id && guest.waiver_signed_at) {
    waiver = {
      status: "signed",
      label: `Signed on ${formatDateInZone(guest.waiver_signed_at, event.timezone as string)}`,
    };
  } else {
    waiver = {
      status: "unsigned",
      waiverId: requirement.waiver.id,
      title: requirement.waiver.title,
      bodyMarkdown: requirement.waiver.body_markdown,
      heading: waiverHeading(requirement.state, requirement.year),
    };
  }
  return {
    kind: "ok",
    guestName,
    hostName: [host?.first_name, host?.last_name].filter(Boolean).join(" ") || "your host",
    event: {
      name: event.name as string,
      dateRange: formatEventDateRange(event.starts_at as string, event.ends_at as string | null, event.timezone as string),
      location: (event.location as string | null) ?? null,
      cancelled: event.status === "cancelled",
      over: new Date((event.ends_at as string | null) ?? (event.starts_at as string)).getTime() < Date.now(),
    },
    waiver,
  };
}

/** Signs the guest's waiver from their link (service role — the token is
 * the only key). Only the waiver the event calls for right now, and only
 * for a confirmed guest. */
export async function signGuestWaiver(
  token: string,
  signedName: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const guest = await guestByToken(token);
  if (!guest || guest.status !== "confirmed") {
    return { ok: false, error: "This link isn't valid any more. Ask the person who invited you to resend it." };
  }
  const admin = createAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id, chapter, waiver_state, starts_at, timezone, status")
    .eq("id", guest.event_id)
    .maybeSingle();
  if (!event || event.status === "cancelled") return { ok: false, error: "This event isn't taking signatures." };
  const requirement = await resolveEventWaiver(admin, event);
  if (requirement.kind !== "ok") return { ok: false, error: "The waiver for this event isn't ready yet." };
  if (guest.waiver_id === requirement.waiver.id && guest.waiver_signed_at) return { ok: true };
  const { error } = await admin
    .from("event_guests")
    .update({
      waiver_id: requirement.waiver.id,
      waiver_signed_name: signedName,
      waiver_signed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", guest.id)
    .eq("status", "confirmed");
  if (error) {
    console.error(`[guests] guest ${guest.id}: signing failed:`, error.message);
    return { ok: false, error: "Couldn't save your signature. Please try again." };
  }
  return { ok: true };
}
