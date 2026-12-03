"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireEventManager } from "@/lib/admin/require-admin";
import { findProfileByEmail } from "@/lib/profile-lookup";
import { isEmailAddress } from "@/lib/profile-email";
import { emailDomainProblem } from "@/lib/email-domain";
import { walkupEmailFixable } from "@/lib/walkup-email-fix";

export type FixWalkupEmailResult = { ok: true; note: string } | { ok: false; error: string };

/**
 * The roster's "Fix email": corrects the login email of an account made at
 * a walk-up (walkup_welcome_emails) that has never been signed in to — the
 * typo'd-at-the-table case. Safe because nobody has used that login, so
 * changing it can't lock anyone out. Anyone who manages the event can do
 * it, for someone on its roster. Their welcome email is queued again for
 * the new address.
 *
 * The login email lives in auth.users and is copied on profiles.email
 * (protected: only the service role may change it, profiles_protect_login_
 * email), so both are written here with the service-role client.
 */
export async function fixWalkupEmailAction(
  eventId: number,
  userId: string,
  newEmail: string,
): Promise<FixWalkupEmailResult> {
  const supabase = await createClient();
  const gate = await requireEventManager(supabase, eventId);
  if ("error" in gate) return { ok: false, error: gate.error };

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Admin client unavailable" };
  }

  const { data: rsvp } = await admin
    .from("rsvps")
    .select("id")
    .eq("event_id", eventId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!rsvp) return { ok: false, error: "They're not on this event's roster." };

  const fixable = await walkupEmailFixable(admin, [userId]);
  if (!fixable.has(userId)) {
    return {
      ok: false,
      error: "Only the email of an account made at a walk-up, and never signed in to, can be fixed here.",
    };
  }

  const email = newEmail.trim().toLowerCase();
  if (!isEmailAddress(email)) return { ok: false, error: "Enter a valid email address." };
  const domainProblem = await emailDomainProblem(email);
  if (domainProblem) return { ok: false, error: domainProblem };

  const { data: current } = await admin.from("profiles").select("email").eq("id", userId).maybeSingle();
  if ((current?.email as string | null)?.trim().toLowerCase() === email) {
    return { ok: false, error: "That's the email they already have." };
  }
  const owner = await findProfileByEmail(admin, email);
  if (owner && owner.id !== userId) {
    return {
      ok: false,
      error: `${email} already has an account. If that's them, remove this walk-up from the roster and add them again with that email.`,
    };
  }

  const { error: authError } = await admin.auth.admin.updateUserById(userId, { email, email_confirm: true });
  if (authError) {
    console.error(`[fix-email] ${userId}: updating the login email failed:`, authError);
    return { ok: false, error: authError.message };
  }
  const { error: profileError } = await admin.from("profiles").update({ email }).eq("id", userId);
  if (profileError) {
    console.error(`[fix-email] ${userId}: updating profiles.email failed:`, profileError);
    return { ok: false, error: `The login email changed, but their profile didn't: ${profileError.message}` };
  }

  // Their welcome went (or would go) to the wrong address: queue it again.
  const { data: welcome } = await admin
    .from("walkup_welcome_emails")
    .update({ sent_at: null, attempts: 0, last_error: null })
    .eq("user_id", userId)
    .select("source, event:events(ends_at, starts_at, timezone)")
    .maybeSingle();
  const event = (Array.isArray(welcome?.event) ? welcome.event[0] : welcome?.event) as
    | { ends_at: string | null; starts_at: string; timezone: string }
    | null
    | undefined;
  const lastDay = event ? new Date(event.ends_at ?? event.starts_at).getTime() : 0;
  const withinWeek = Date.now() - lastDay < 6 * 86_400_000;
  console.info(`[fix-email] event ${eventId}: walk-up ${userId}'s email corrected by ${gate.actor.userId}`);
  return {
    ok: true,
    note:
      welcome?.source === "walkup" && withinWeek
        ? "Fixed. Their welcome email will go to the new address the next morning."
        : "Fixed. An admin can send their welcome email from Setup → Walk-up welcome emails.",
  };
}
