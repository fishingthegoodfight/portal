"use server";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin, requireEventManager } from "@/lib/admin/require-admin";
import { recordWalkup, type WalkupInput, type WalkupResult } from "@/lib/walkup-core";

/**
 * The roster's Add walk-up: adds a confirmed, checked-in RSVP for someone
 * at the check-in table, entered by whoever manages the event. The work is
 * lib/walkup-core.ts, shared with the walk-up's own QR check-in.
 */
export async function addWalkupRsvpAction(input: WalkupInput): Promise<WalkupResult> {
  const supabase = await createClient();
  const adminCheck = await requireEventManager(supabase, input.eventId);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };
  return recordWalkup(input, { kind: "lead", supabase });
}

/**
 * Removes a paper waiver record entered by mistake, so the person shows as
 * "waiver not signed" again. Admins only — a chapter lead can record one
 * but not remove it (admin_remove_paper_waiver re-checks). The removal is
 * kept in event_paper_waiver_removals: what the record said, who removed
 * it and when. Their RSVP and check-in are left as they are.
 */
export async function removePaperWaiverAction(
  rsvpId: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };

  const { data: removed, error } = await supabase.rpc("admin_remove_paper_waiver", {
    p_rsvp_id: rsvpId,
  });
  if (error) {
    console.error(`[paper-waiver] rsvp ${rsvpId}: admin_remove_paper_waiver failed:`, error);
    return { ok: false, error: error.message };
  }
  if (!removed) return { ok: false, error: "That paper waiver record was already removed." };
  return { ok: true };
}
