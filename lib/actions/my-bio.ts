"use server";

import { createClient } from "@/lib/supabase/server";
import { BIO_MAX_CHARS } from "@/lib/retreat-volunteers";

/** Saves the signed-in person's own bio (profiles.bio). Empty clears it. */
export async function saveMyBioAction(bio: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub as string | undefined;
  if (!userId) return { ok: false, error: "Not signed in" };
  const text = bio.trim();
  if (text.length > BIO_MAX_CHARS) return { ok: false, error: `Keep it to ${BIO_MAX_CHARS} characters.` };
  const { error } = await supabase.from("profiles").update({ bio: text || null }).eq("id", userId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
