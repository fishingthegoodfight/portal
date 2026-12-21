"use server";

import { createClient } from "@/lib/supabase/server";
import { canVerifyTherapists } from "@/lib/therapist-access";
import { emailTherapistInvite, notifyAdvanced, notifyTherapistDecision } from "@/lib/therapy-emails";

export type VerifyActionResult = { ok: true } | { ok: false; error: string };

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Every verifier action checks the flag here first, and the database
 * function checks it again. */
async function gate(): Promise<{ supabase: Supabase } | { error: string }> {
  const supabase = await createClient();
  if (!(await canVerifyTherapists(supabase))) return { error: "Not allowed" };
  return { supabase };
}

/** Verify, send back with a note, or make inactive. Verifying moves on
 * the members waiting on them. */
export async function verifyDecideAction(
  therapistId: number,
  decision: "verify" | "needs_changes" | "inactive",
  note: string,
): Promise<VerifyActionResult> {
  const g = await gate();
  if ("error" in g) return { ok: false, error: g.error };
  const { data, error } = await g.supabase.rpc("therapist_verify_decide", {
    p_id: therapistId,
    p_decision: decision,
    p_note: note,
  });
  if (error) return { ok: false, error: error.message };
  if (decision !== "inactive") await notifyTherapistDecision(therapistId);
  await notifyAdvanced((data as { advanced: number[] }).advanced);
  return { ok: true };
}

/** A license check on the state's lookup: each license's expiry date as
 * it shows there. For a verified therapist this is the yearly check. */
export async function setLicenseExpiriesAction(therapistId: number, expiries: string[]): Promise<VerifyActionResult> {
  const g = await gate();
  if ("error" in g) return { ok: false, error: g.error };
  if (expiries.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) return { ok: false, error: "Add an expiry date for each license" };
  const { error } = await g.supabase.rpc("therapist_verify_set_licenses", { p_id: therapistId, p_expiries: expiries });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** FTGF's own invite (a retreat therapist, or anyone we'd like listed). */
export async function adminInviteTherapistAction(name: string, email: string): Promise<VerifyActionResult> {
  const g = await gate();
  if ("error" in g) return { ok: false, error: g.error };
  const { data, error } = await g.supabase.rpc("therapist_admin_invite", { p_name: name, p_email: email });
  if (error) return { ok: false, error: error.message };
  const inv = data as { token: string; email: string };
  const sent = await emailTherapistInvite({ to: inv.email, therapistName: name.trim(), fromName: null, token: inv.token });
  return sent ? { ok: true } : { ok: false, error: "The invite is saved, but its email didn't send. Try again." };
}

export async function cancelInviteAction(inviteId: number): Promise<VerifyActionResult> {
  const g = await gate();
  if ("error" in g) return { ok: false, error: g.error };
  const { error } = await g.supabase.rpc("therapist_admin_cancel_invite", { p_id: inviteId });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
