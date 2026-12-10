"use server";

import { createClient } from "@/lib/supabase/server";

/**
 * A volunteer checking a guest in (or undoing it) from their event's
 * check-in page. volunteer_set_checked_in checks they're confirmed at the
 * event and that check-in is open, and returns the time the database
 * stamped, or null once undone.
 */
export async function volunteerSetCheckedInAction(
  rsvpId: number,
  checkedIn: boolean,
): Promise<{ ok: true; checkedInAt: string | null } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("volunteer_set_checked_in", {
    p_rsvp_id: rsvpId,
    p_checked_in: checkedIn,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, checkedInAt: (data as string | null) ?? null };
}
