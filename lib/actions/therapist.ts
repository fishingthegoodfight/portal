"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { W9_BUCKET } from "@/lib/therapist-w9";
import { formatPhoneNumber } from "@/lib/phone";
import { parseDollarsToCents } from "@/lib/therapy-support";
import type { TherapistProfileInput } from "@/lib/therapist-directory";
import {
  notifyAdvanced,
  notifyManagersSubmitted,
  notifyMemberStatus,
  notifyMemberTherapistDeclined,
  notifyTherapistReceived,
  notifyVerifiersSubmitted,
} from "@/lib/therapy-emails";

export type TherapistActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function signedIn(): Promise<{ supabase: Supabase } | { error: string }> {
  const supabase = await createClient();
  const { data: claims, error } = await supabase.auth.getClaims();
  if (error || !claims?.claims) return { error: "Please sign in again" };
  return { supabase };
}

const dollars = (value: string): number | null | "bad" => {
  if (!value.trim()) return null;
  const cents = parseDollarsToCents(value);
  return cents === null ? "bad" : cents;
};

const cleanUrl = (value: string): string => {
  const v = value.trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
};

export type SaveProfileResult = TherapistActionResult<{ status: string; needsVerifying: boolean }>;

/** Deletes a replaced W-9 (no one has a delete policy on the bucket). */
async function removeOldW9(path: string | null | undefined): Promise<void> {
  if (!path) return;
  try {
    const { error } = await createAdminClient().storage.from(W9_BUCKET).remove([path]);
    if (error) console.error(`[therapist] removing old W-9: ${error.message}`);
  } catch (err) {
    console.error("[therapist] removing old W-9:", err);
  }
}

/**
 * The onboarding form (new or edit). therapist_save_profile() holds the
 * rules; a new or re-submitted profile goes to the verifiers, and anyone
 * waiting on an already-verified therapist moves on.
 */
export async function saveTherapistProfileAction(
  input: TherapistProfileInput,
  inviteToken: string | null,
): Promise<SaveProfileResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };

  const rateMin = dollars(input.rate_min);
  const rateMax = dollars(input.rate_max);
  if (rateMin === "bad" || rateMax === "bad") return { ok: false, error: "Enter your rates as dollar amounts, like 120" };
  if (rateMin !== null && rateMax !== null && rateMax < rateMin) {
    return { ok: false, error: "Your highest rate is lower than your lowest" };
  }

  const p = {
    ...input,
    phone: input.phone.trim() ? formatPhoneNumber(input.phone) : "",
    website: cleanUrl(input.website),
    booking_url: cleanUrl(input.booking_url),
    licenses: input.licenses
      .filter((l) => l.state || l.type.trim() || l.number.trim())
      .map((l) => ({ ...l, state: l.state.toUpperCase() })),
    offices: input.in_person ? input.offices.filter((o) => o.city.trim() || o.state) : [],
    rate_min_cents: rateMin,
    rate_max_cents: rateMax,
  };

  const { data, error } = await s.supabase.rpc("therapist_save_profile", {
    p,
    p_invite_token: inviteToken && /^[0-9a-f]{64}$/.test(inviteToken) ? inviteToken : null,
  });
  if (error) return { ok: false, error: error.message };
  const result = data as { id: number; status: string; needs_verifying: boolean; old_w9_path: string | null; advanced: number[] };

  await removeOldW9(result.old_w9_path);
  if (result.needs_verifying) {
    await notifyVerifiersSubmitted(result.id);
    await notifyTherapistReceived(result.id);
  }
  await notifyAdvanced(result.advanced);
  return { ok: true, data: { status: result.status, needsVerifying: result.needs_verifying } };
}

/** A new W-9 from the therapist page (already uploaded to their folder). */
export async function setMyW9Action(path: string): Promise<TherapistActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { data, error } = await s.supabase.rpc("therapist_set_w9", { p_path: path });
  if (error) return { ok: false, error: error.message };
  const result = data as { old_path: string | null; advanced: number[] };
  await removeOldW9(result.old_path);
  await notifyAdvanced(result.advanced);
  return { ok: true, data: null };
}

/** A one-minute link to their own W-9 (their folder's storage policy). */
export async function myW9LinkAction(): Promise<TherapistActionResult<{ url: string }>> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { data: profile } = await s.supabase.rpc("my_therapist_profile");
  const path = (profile as { w9_path?: string | null } | null)?.w9_path;
  if (!path) return { ok: false, error: "No W-9 uploaded yet." };
  const { data, error } = await s.supabase.storage.from(W9_BUCKET).createSignedUrl(path, 60);
  if (error || !data) return { ok: false, error: error?.message ?? "Couldn't open it." };
  return { ok: true, data: { url: data.signedUrl } };
}

/** An invite to someone who already has a therapist profile. */
export async function claimInviteAction(token: string): Promise<TherapistActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { data, error } = await s.supabase.rpc("therapist_claim_invite", { p_token: token });
  if (error) return { ok: false, error: error.message };
  await notifyAdvanced((data as { advanced: number[] }).advanced);
  return { ok: true, data: null };
}

export type ConfirmCurrentInput = {
  licenseOk: boolean;
  /** Scholarship therapists: when their liability policy ends. */
  liabilityExpiresOn: string;
  /** Pre-licensed: same supervisor. */
  supervisorOk: boolean;
};

/** The 6-month check: still accurate, license still in good standing,
 * liability insurance (scholarship) and supervisor (pre-licensed) still
 * in place. Keeps a listing up, and scholarship clients coming, for
 * another 6 months. */
export async function confirmCurrentAction(input: ConfirmCurrentInput): Promise<TherapistActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  if (input.liabilityExpiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(input.liabilityExpiresOn)) {
    return { ok: false, error: "That liability insurance end date isn't a date" };
  }
  const { error } = await s.supabase.rpc("therapist_confirm_current", {
    p_license_ok: input.licenseOk,
    p_liability_expires_on: input.liabilityExpiresOn || null,
    p_supervisor_ok: input.supervisorOk,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: null };
}

/** Confirm him as a client (on to FTGF's review), or say you can't. */
export async function respondToClientAction(requestId: number, accept: boolean): Promise<TherapistActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { error } = await s.supabase.rpc("therapist_respond_to_client", { p_request_id: requestId, p_accept: accept });
  if (error) return { ok: false, error: error.message };
  if (accept) await notifyManagersSubmitted(requestId);
  else await notifyMemberTherapistDeclined(requestId);
  return { ok: true, data: null };
}

export type LogSessionInput = {
  requestId: number;
  date: string;
  kind: "attended" | "no_show";
  payType: "self_pay" | "insurance" | "";
  /** Insurance: what he owed. Self-pay: blank for the $100 fee. */
  cost: string;
};

/** One session (or no-show). The last of his approved sessions completes
 * the approval, and he's emailed about it. */
export async function logSessionAction(input: LogSessionInput): Promise<TherapistActionResult<{ ftgfCents: number; completed: boolean }>> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return { ok: false, error: "Add the session date" };
  let cost: number | null = null;
  if (input.kind === "attended") {
    if (!input.payType) return { ok: false, error: "Choose self-pay or insurance" };
    const c = dollars(input.cost);
    if (c === "bad") return { ok: false, error: "Enter the amount in dollars, like 35" };
    if (input.payType === "insurance" && c === null) return { ok: false, error: "Add what he owed for the session" };
    cost = c;
  }
  const { data, error } = await s.supabase.rpc("therapist_log_session", {
    p_request_id: input.requestId,
    p_date: input.date,
    p_kind: input.kind,
    p_pay_type: input.kind === "attended" ? input.payType : null,
    p_cost_cents: cost,
  });
  if (error) return { ok: false, error: error.message };
  const result = data as { ftgf_cents: number; completed: boolean };
  if (result.completed) await notifyMemberStatus(input.requestId, "complete");
  return { ok: true, data: { ftgfCents: result.ftgf_cents, completed: result.completed } };
}

/** An unpaid session logged by mistake. */
export async function deleteTherapistSessionAction(sessionId: number): Promise<TherapistActionResult> {
  const s = await signedIn();
  if ("error" in s) return { ok: false, error: s.error };
  const { error } = await s.supabase.rpc("therapist_delete_session", { p_session_id: sessionId });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: null };
}
