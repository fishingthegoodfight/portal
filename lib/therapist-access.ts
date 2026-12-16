import type { createClient } from "@/lib/supabase/server";
import type {
  DirectoryEntry,
  InvitePreview,
  MyTherapistProfile,
  TherapistClient,
  VerifyList,
  VerifyTherapist,
} from "@/lib/therapist-directory";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Reads for the therapist directory, therapists' own pages, and verifying.
 * Every one is a database function that checks who's asking (the
 * 2026-12-16 "Therapist directory and onboarding" entry in
 * schema-changes.sql):
 *   - the directory: any signed-in person, listed therapists only, no
 *     license numbers;
 *   - a therapist's profile and clients: their own only;
 *   - verifying: an admin with profiles.can_verify_therapists. Verifiers
 *     see therapists, never clients.
 */

function logError(what: string, error: { message: string } | null) {
  if (error) console.error(`[therapist access] ${what}: ${error.message}`);
}

export async function loadDirectory(supabase: SupabaseServerClient): Promise<DirectoryEntry[]> {
  const { data, error } = await supabase.rpc("therapist_directory");
  logError("directory", error);
  return (data ?? []) as DirectoryEntry[];
}

export type SupportContext = { state: string | null; colorado: boolean; isTherapist: boolean };

/** Where the signed-in person lives (Colorado gets intern sessions) and
 * whether they have a therapist profile. */
export async function loadSupportContext(supabase: SupabaseServerClient): Promise<SupportContext> {
  const { data, error } = await supabase.rpc("my_support_context");
  logError("support context", error);
  const row = (data ?? null) as { state: string | null; colorado: boolean; is_therapist: boolean } | null;
  return { state: row?.state ?? null, colorado: row?.colorado ?? false, isTherapist: row?.is_therapist ?? false };
}

export async function loadMyTherapistProfile(supabase: SupabaseServerClient): Promise<MyTherapistProfile | null> {
  const { data, error } = await supabase.rpc("my_therapist_profile");
  logError("own profile", error);
  return (data ?? null) as MyTherapistProfile | null;
}

export async function loadMyTherapistClients(supabase: SupabaseServerClient): Promise<TherapistClient[]> {
  const { data, error } = await supabase.rpc("my_therapist_clients");
  logError("own clients", error);
  return (data ?? []) as TherapistClient[];
}

export async function loadInvitePreview(supabase: SupabaseServerClient, token: string): Promise<InvitePreview | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const { data, error } = await supabase.rpc("therapist_invite_preview", { p_token: token });
  logError("invite preview", error);
  return (data ?? null) as InvitePreview | null;
}

export async function canVerifyTherapists(supabase: SupabaseServerClient): Promise<boolean> {
  const { data, error } = await supabase.rpc("can_verify_therapists");
  return !error && data === true;
}

export async function loadVerifyList(supabase: SupabaseServerClient): Promise<VerifyList | null> {
  const { data, error } = await supabase.rpc("therapist_verify_list");
  logError("verify list", error);
  return (data ?? null) as VerifyList | null;
}

export async function loadVerifyTherapist(supabase: SupabaseServerClient, id: number): Promise<VerifyTherapist | null> {
  const { data, error } = await supabase.rpc("therapist_verify_get", { p_id: id });
  logError(`verify ${id}`, error);
  return (data ?? null) as VerifyTherapist | null;
}
