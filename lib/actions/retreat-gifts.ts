"use server";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { THANKS_METHODS, type ThanksMethod } from "@/lib/retreat-gifts";

type Result = { ok: true } | { ok: false; error: string };
const fail = (error: string): Result => ({ ok: false, error });

/** Admins: record how someone was thanked for a retreat gift, or undo it
 * (method null). */
export async function setGiftThanksAction(
  registrationId: number,
  paymentRound: number,
  method: ThanksMethod | null,
  note = "",
): Promise<Result> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return fail(gate.error);
  if (method !== null && !THANKS_METHODS.includes(method)) return fail("Choose how you thanked them");
  if (note.trim().length > 1000) return fail("The note is at most 1,000 characters");
  const { error } = await supabase.rpc("admin_set_gift_thanks", {
    p_registration_id: registrationId,
    p_payment_round: paymentRound,
    p_method: method,
    p_note: note,
  });
  return error ? fail(error.message) : { ok: true };
}

/** Admins: who gets the daily thank-you email. Blank = nobody. */
export async function saveGiftRecipientAction(userId: string): Promise<Result> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return fail(gate.error);
  if (userId) {
    const { data } = await supabase.from("profiles").select("role").eq("id", userId).maybeSingle();
    if (data?.role !== "admin") return fail("Choose an admin: the email has donors' contact details");
  }
  const { error } = await supabase
    .from("retreat_settings")
    .update({ gift_thanks_recipient_id: userId || null, updated_by: gate.actor.userId, updated_at: new Date().toISOString() })
    .eq("id", true);
  return error ? fail(error.message) : { ok: true };
}
