"use server";

import { emailGuestWaiverLink, newGuestToken, signGuestWaiver } from "@/lib/event-guests-server";
import { guestInputProblem, guestPayload, guestSections, type GuestInput } from "@/lib/event-guests";
import { createClient } from "@/lib/supabase/server";
import { emailWaitlistOffers, type OfferedSpot } from "@/lib/waitlist";

/**
 * Plus-ones (lib/event-guests.ts). Every write goes through a database
 * function (add_event_guest, update_event_guest, cancel_event_guest,
 * set_event_guest_token) that re-checks who may do it; signing is done
 * from the guest's link with the service role (signGuestWaiver).
 */

export type GuestActionResult = { ok: true; emailed?: boolean } | { ok: false; error: string };

const ADD_REFUSALS: Record<string, string> = {
  not_allowed: "This event doesn't take plus-ones.",
  unavailable: "This event isn't open for RSVPs any more.",
  no_rsvp: "You need a confirmed RSVP to bring a plus-one.",
  already: "You already have a plus-one for this event.",
  full: "Sorry, there's no spot left for a plus-one.",
};

async function signedIn() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) return null;
  return { supabase, userId: data.claims.sub as string };
}

async function loadSectionsAndHostEmail(
  supabase: Awaited<ReturnType<typeof createClient>>,
  eventId: number,
  userId: string,
) {
  const [{ data: event }, { data: profile }] = await Promise.all([
    supabase.from("events").select("registration_sections").eq("id", eventId).maybeSingle(),
    supabase.from("profiles").select("email").eq("id", userId).maybeSingle(),
  ]);
  return {
    found: Boolean(event),
    sections: guestSections((event?.registration_sections as string[] | null) ?? []),
    hostEmail: (profile?.email as string | null) ?? null,
  };
}

/** The member adds their plus-one; the guest is emailed the waiver link. */
export async function addGuestAction(eventId: number, input: GuestInput): Promise<GuestActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "Not authenticated" };
  const { supabase, userId } = session;

  const { found, sections, hostEmail } = await loadSectionsAndHostEmail(supabase, eventId, userId);
  if (!found) return { ok: false, error: "Event not found" };
  const problem = guestInputProblem(input, sections, hostEmail);
  if (problem) return { ok: false, error: problem };

  const { token, hash } = newGuestToken();
  const { data, error } = await supabase.rpc("add_event_guest", {
    p_event_id: eventId,
    p_guest: guestPayload(input, sections),
    p_token_hash: hash,
  });
  if (error) {
    console.error(`[guests] event ${eventId}: add_event_guest failed:`, error.message);
    return { ok: false, error: "Couldn't add your plus-one. Check the details and try again." };
  }
  if (data !== "confirmed") return { ok: false, error: ADD_REFUSALS[data as string] ?? "Couldn't add your plus-one." };

  const { data: guest } = await supabase
    .from("event_guests")
    .select("id")
    .eq("event_id", eventId)
    .eq("host_user_id", userId)
    .eq("status", "confirmed")
    .maybeSingle();
  const emailed = guest ? await emailGuestWaiverLink({ guestId: guest.id as number, token, reminder: false }) : false;
  return { ok: true, emailed };
}

/** The member corrects their plus-one's details. A changed email gets a
 * fresh waiver link (the old one stops working). */
export async function updateGuestAction(guestId: number, eventId: number, input: GuestInput): Promise<GuestActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "Not authenticated" };
  const { supabase, userId } = session;

  const { found, sections, hostEmail } = await loadSectionsAndHostEmail(supabase, eventId, userId);
  if (!found) return { ok: false, error: "Event not found" };
  const problem = guestInputProblem(input, sections, hostEmail);
  if (problem) return { ok: false, error: problem };

  const payload = guestPayload(input, sections);
  const { data: oldEmail, error } = await supabase.rpc("update_event_guest", {
    p_guest_id: guestId,
    p_guest: payload,
  });
  if (error) {
    console.error(`[guests] guest ${guestId}: update_event_guest failed:`, error.message);
    return { ok: false, error: "Couldn't save your plus-one's details. Try again." };
  }
  if (typeof oldEmail !== "string") return { ok: false, error: "That plus-one isn't on this event any more." };

  let emailed: boolean | undefined;
  if (oldEmail !== payload.email) emailed = await resendLink(supabase, guestId, false);
  return { ok: true, emailed };
}

async function resendLink(
  supabase: Awaited<ReturnType<typeof createClient>>,
  guestId: number,
  reminder: boolean,
): Promise<boolean> {
  const { token, hash } = newGuestToken();
  const { data: replaced, error } = await supabase.rpc("set_event_guest_token", {
    p_guest_id: guestId,
    p_token_hash: hash,
  });
  if (error || !replaced) {
    if (error) console.error(`[guests] guest ${guestId}: set_event_guest_token failed:`, error.message);
    return false;
  }
  return emailGuestWaiverLink({ guestId, token, reminder });
}

/** "Resend waiver link" — the member or a manager of the event. */
export async function resendGuestWaiverAction(guestId: number): Promise<GuestActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "Not authenticated" };
  const sent = await resendLink(session.supabase, guestId, true);
  return sent ? { ok: true, emailed: true } : { ok: false, error: "Couldn't send the link. Try again in a moment." };
}

/** Removes a plus-one (the member, or a manager from the roster); the spot
 * goes to the waitlist if anyone's waiting. */
export async function cancelGuestAction(guestId: number): Promise<GuestActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "Not authenticated" };
  const { data, error } = await session.supabase.rpc("cancel_event_guest", { p_guest_id: guestId });
  if (error) {
    console.error(`[guests] guest ${guestId}: cancel_event_guest failed:`, error.message);
    return { ok: false, error: "Couldn't remove the plus-one. Try again." };
  }
  const result = data as { cancelled: boolean; event_id: number | null; offered: OfferedSpot[] } | null;
  if (!result?.cancelled) return { ok: false, error: "That plus-one isn't on this event any more." };
  if (result.event_id) {
    await emailWaitlistOffers(result.event_id, result.offered ?? []);
  }
  return { ok: true };
}

/** Roster check-in for a plus-one (managers; RLS and a column grant). */
export async function setGuestCheckedInAction(guestId: number, checkedIn: boolean): Promise<GuestActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "Not authenticated" };
  const now = new Date().toISOString();
  const { data, error } = await session.supabase
    .from("event_guests")
    .update({ checked_in_at: checkedIn ? now : null, updated_at: now })
    .eq("id", guestId)
    .select("id");
  if (error || !data || data.length === 0) {
    if (error) console.error(`[guests] guest ${guestId}: check-in failed:`, error.message);
    return { ok: false, error: "Couldn't update check-in." };
  }
  return { ok: true };
}

/** The guest signs from their emailed link (no sign-in). */
export async function signGuestWaiverAction(
  token: string,
  signedName: string,
  agreed: boolean,
): Promise<GuestActionResult> {
  const name = signedName.trim();
  if (!agreed) return { ok: false, error: "You must agree to the waiver to sign it." };
  if (!name) return { ok: false, error: "Type your full name to sign the waiver." };
  if (name.length > 200) return { ok: false, error: "That name is too long." };
  return signGuestWaiver(token, name);
}
