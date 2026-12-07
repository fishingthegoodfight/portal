"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PROFILE_PHOTOS_BUCKET } from "@/lib/profile-photos";

export type ProfilePhotoResult = { ok: true } | { ok: false; error: string };

/**
 * Sets someone's photo to a file already uploaded to their folder, or
 * removes it (path null). The database checks who may (set_profile_photo:
 * the person, or a leader who looks after them); the old file is then
 * deleted with the service role, since only the path was checked.
 */
export async function setProfilePhotoAction(userId: string, path: string | null): Promise<ProfilePhotoResult> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims) return { ok: false, error: "Not signed in" };
  const { data: oldPath, error } = await supabase.rpc("set_profile_photo", { p_user_id: userId, p_path: path });
  if (error) return { ok: false, error: error.message };
  const old = oldPath as string | null;
  if (old && old !== path && old.startsWith(`${userId}/`)) {
    try {
      await createAdminClient().storage.from(PROFILE_PHOTOS_BUCKET).remove([old]);
    } catch (err) {
      console.error(`[profile-photos] removing ${old} failed:`, err);
    }
  }
  return { ok: true };
}

/** "No thanks" on a photo prompt: it isn't shown again (their own row). */
export async function dismissPhotoPromptAction(): Promise<ProfilePhotoResult> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub as string | undefined;
  if (!userId) return { ok: false, error: "Not signed in" };
  const { error } = await supabase
    .from("profiles")
    .update({ photo_prompt_dismissed_at: new Date().toISOString() })
    .eq("id", userId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
