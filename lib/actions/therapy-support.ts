"use server";

import { createClient } from "@/lib/supabase/server";
import { sendSupportRequestStatusEmail } from "@/lib/email/send";
import { parseDollarsToCents, shortName, type PartnerRequestInput, type ScholarshipDetailsInput } from "@/lib/therapy-support";
import {
  emailTherapistInvite,
  notifyAdvanced,
  notifyReleaseResigned,
  notifyReleaseWithdrawn,
  notifyTherapistToConfirm,
} from "@/lib/therapy-emails";

export type SupportActionResult = { ok: true } | { ok: false; error: string };

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function signedIn(): Promise<{ supabase: Supabase; userId: string } | { error: string }> {
  const supabase = await createClient();
  const { data: claims, error } = await supabase.auth.getClaims();
  if (error || !claims?.claims) return { error: "Please sign in again" };
  return { supabase, userId: claims.claims.sub as string };
}

/** The "we've received it" email to the signed-in participant. Never fails
 * the request: it's already saved. */
async function emailSubmitted(supabase: Supabase, userId: string) {
  try {
    const { data: profile } = await supabase.from("profiles").select("email, first_name").eq("id", userId).maybeSingle();
    if (!profile?.email) return;
    await sendSupportRequestStatusEmail({
      toEmail: profile.email as string,
      recipientName: (profile.first_name as string | null)?.trim() || null,
      status: "submitted",
    });
  } catch (err) {
    console.error("[support] submitted email:", err instanceof Error ? err.message : err);
  }
}

/**
 * Intern sessions with the Colorado partner. submit_support_request()
 * checks Colorado (the profile's mailing address), one open request at a
 * time, and the contact preference.
 */
export async function submitPartnerRequestAction(input: PartnerRequestInput): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  if (!input.contactPreference) return { ok: false, error: "Choose how you'd like to be contacted" };

  const { error } = await s.supabase.rpc("submit_support_request", {
    p_program: "partner",
    p_contact_preference: input.contactPreference,
    p_availability: input.availability,
    p_note: input.note,
  });
  if (error) return { ok: false, error: error.message };

  await emailSubmitted(s.supabase, s.userId);
  return { ok: true };
}

/** Scholarship step 1, option A: a listed therapist who takes FTGF
 * clients. They're verified already, so his part comes next. */
export async function chooseTherapistAction(therapistId: number): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { error } = await s.supabase.rpc("support_choose_therapist", { p_therapist_id: therapistId });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * Scholarship step 1, option B: invite his own therapist (or, with
 * requestId, the therapist his renewal is waiting on). If that email is
 * already an onboarded therapist's, they're linked and no invite goes out.
 */
export async function inviteTherapistAction(input: {
  name: string;
  email: string;
  requestId?: number;
}): Promise<SupportActionResult & { linked?: boolean }> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { data, error } = await s.supabase.rpc("support_invite_therapist", {
    p_name: input.name,
    p_email: input.email,
    p_request_id: input.requestId ?? null,
  });
  if (error) return { ok: false, error: error.message };
  const result = data as
    | { linked: true; advanced: number[] }
    | { linked: false; token: string; email: string; therapist_name: string };

  if (result.linked) {
    await notifyAdvanced(result.advanced);
    return { ok: true, linked: true };
  }
  const sent = await emailTherapistInvite({
    to: result.email,
    therapistName: result.therapist_name,
    fromName: await myShortName(s.supabase, s.userId),
    token: result.token,
  });
  if (!sent) {
    return { ok: false, error: "Your request is saved, but the invite email didn't send. Try \"Send it again\" tomorrow, or reply to us." };
  }
  return { ok: true, linked: false };
}

async function myShortName(supabase: Supabase, userId: string): Promise<string | null> {
  const { data } = await supabase.from("profiles").select("first_name, last_name").eq("id", userId).maybeSingle();
  const full = [data?.first_name, data?.last_name].filter(Boolean).join(" ").trim();
  return full ? shortName(full) : null;
}

/** His invite again (a day apart, 5 at most: the database decides). */
export async function resendInviteAction(requestId: number): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { data, error } = await s.supabase.rpc("support_resend_invite", { p_request_id: requestId });
  if (error) return { ok: false, error: error.message };
  const inv = data as { token: string; email: string; therapist_name: string };
  const sent = await emailTherapistInvite({
    to: inv.email,
    therapistName: inv.therapist_name,
    fromName: await myShortName(s.supabase, s.userId),
    token: inv.token,
  });
  return sent ? { ok: true } : { ok: false, error: "The invite email didn't send. Please try again tomorrow." };
}

/** Step 2: his part. Then his therapist is asked to confirm. */
export async function submitDetailsAction(requestId: number, input: ScholarshipDetailsInput): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const cents = parseDollarsToCents(input.contribution);
  if (cents === null || cents <= 0) return { ok: false, error: "Enter what you can pay per session, in dollars" };
  if (!input.hasInsurance) return { ok: false, error: "Let us know whether you have insurance that could help" };
  if (!input.releaseName.trim()) return { ok: false, error: "Type your full name to sign the release" };

  const { error } = await s.supabase.rpc("support_submit_details", {
    p_request_id: requestId,
    p_contribution_cents: cents,
    p_contribution_note: input.contributionNote,
    p_has_insurance: input.hasInsurance,
    p_release_name: input.releaseName,
    p_note: input.note,
  });
  if (error) return { ok: false, error: error.message };
  await notifyTherapistToConfirm(requestId);
  return { ok: true };
}

/** He cancels a request that isn't approved yet. */
export async function withdrawRequestAction(requestId: number): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { error } = await s.supabase.rpc("support_withdraw_request", { p_request_id: requestId });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** He signs the current release again (it's ending, ended, or he had
 * withdrawn it). His therapist hears they can log sessions again. */
export async function resignReleaseAction(requestId: number, releaseName: string): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { error } = await s.supabase.rpc("support_resign_release", { p_request_id: requestId, p_release_name: releaseName });
  if (error) return { ok: false, error: error.message };
  await notifyReleaseResigned(requestId);
  return { ok: true };
}

/** He withdraws his release: no more sessions shared with FTGF until he
 * signs it again. His therapist and the managers are told. */
export async function withdrawReleaseAction(requestId: number): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { error } = await s.supabase.rpc("support_withdraw_release", { p_request_id: requestId });
  if (error) return { ok: false, error: error.message };
  await notifyReleaseWithdrawn(requestId);
  return { ok: true };
}

/** A renewal of an approval whose sessions are all used: linked to it.
 * Scholarship: he gives his contribution and signs the current release
 * again, then his therapist confirms (or, if they never onboarded, he
 * invites them first). */
export async function requestSupportRenewalAction(previousId: number, note: string): Promise<SupportActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };

  const { data, error } = await s.supabase.rpc("request_support_renewal", { p_previous_id: previousId, p_note: note });
  if (error) return { ok: false, error: error.message };

  // Intern sessions go straight to review. A scholarship renewal waits for
  // his details first, so this sends nothing for it (the email checks).
  await notifyTherapistToConfirm(data as number);
  await emailSubmitted(s.supabase, s.userId);
  return { ok: true };
}
