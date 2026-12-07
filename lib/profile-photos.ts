import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Profile photos: optional, private (see the 2026-12-07 "Profile photos"
 * entry in schema-changes.sql). Files live in the private profile-photos
 * bucket under "<person id>/<random>.jpg"; they're shown through
 * short-lived signed links, made with the viewer's own client so the
 * storage policy (can_view_profile_photo) decides who gets one.
 */
export const PROFILE_PHOTOS_BUCKET = "profile-photos";

/** Side of the square JPEG the browser makes before upload. */
export const PROFILE_PHOTO_SIDE = 480;

/** How long a shown photo's link works. */
const SIGNED_SECONDS = 60 * 60;

/** Signed links for these people's photos, as far as the viewer may see
 * them: person id → URL. Anyone without a photo (or out of reach) is absent. */
export async function loadPhotoUrls(supabase: SupabaseClient, userIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const urls = new Map<string, string>();
  if (ids.length === 0) return urls;
  const { data, error } = await supabase.rpc("profile_photo_paths", { p_user_ids: ids });
  if (error) {
    console.error("[profile-photos] profile_photo_paths:", error.message);
    return urls;
  }
  const rows = (data ?? []) as { user_id: string; photo_path: string }[];
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { data: signed, error: signError } = await supabase.storage
      .from(PROFILE_PHOTOS_BUCKET)
      .createSignedUrls(chunk.map((r) => r.photo_path), SIGNED_SECONDS);
    if (signError) {
      console.error("[profile-photos] signing:", signError.message);
      continue;
    }
    const byPath = new Map(chunk.map((r) => [r.photo_path, r.user_id]));
    for (const s of signed ?? []) {
      const userId = s.path ? byPath.get(s.path) : undefined;
      if (userId && s.signedUrl) urls.set(userId, s.signedUrl);
    }
  }
  return urls;
}

/** "Jane Doe" → "JD", for a person with no photo. */
export function initialsOf(first: string | null | undefined, last: string | null | undefined, fallback = ""): string {
  const a = (first ?? "").trim()[0] ?? "";
  const b = (last ?? "").trim()[0] ?? "";
  if (a || b) return (a + b).toUpperCase();
  // From a full name ("Jane Doe") or an email.
  const words = fallback.replace(/@.*/, "").trim().split(/\s+/).filter(Boolean);
  const fromWords = (words[0]?.[0] ?? "") + (words.length > 1 ? (words[words.length - 1][0] ?? "") : "");
  return fromWords.toUpperCase() || "?";
}

/** The wording that asks for a photo, by where it's asked. Never required. */
export const PHOTO_PROMPTS = {
  retreat: {
    title: "Add a photo of yourself (optional)",
    text: "It helps the retreat team recognize you when you arrive, so we can greet you by name from the moment you get there. Only the retreat team and your chapter leaders see it, never the public, and you can remove it any time.",
  },
  precheck: {
    title: "Add a photo so the team can greet you (optional)",
    text: "The retreat team is getting ready for you. A photo helps them put a name to your face before you arrive. Only the team and your chapter leaders see it.",
  },
  volunteer: {
    title: "Add a photo of yourself (optional)",
    text: "Leaders and the people you'll serve alongside need to know who's who. A photo makes check-in quicker and helps the team recognize you. Only leaders and admins see it, never the public.",
  },
  rsvp: {
    title: "Add a photo so your chapter leader can greet you by name?",
    text: "Optional, and only your chapter's leaders see it. It takes a few seconds from your phone.",
  },
} as const;

export type PhotoPromptKey = keyof typeof PHOTO_PROMPTS;
