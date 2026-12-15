"use server";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";

/** Admins: mark a registration's welcome call done (or not done) by hand,
 * for a call that wasn't logged as outreach. Logging a call (talked or
 * left a message) on the person's page marks it done by itself. */
export async function setWelcomeCallAction(
  registrationId: number,
  done: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };
  const { error } = await supabase.rpc("admin_set_welcome_call", { p_registration_id: registrationId, p_done: done });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
