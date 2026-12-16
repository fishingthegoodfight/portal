"use server";

import { createClient } from "@/lib/supabase/server";
import {
  CALL_NOTE_MAX,
  CALL_OR_TEXT,
  CALL_TIMES,
  type DirectorySettings,
} from "@/lib/member-directory";

type Result = { ok: true } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Saves someone's directory settings: their own, or (admins) anyone's. The
 * profiles policies decide whose row the caller may change.
 */
export async function saveDirectorySettingsAction(userId: string, s: DirectorySettings): Promise<Result> {
  if (!UUID.test(userId)) return { ok: false, error: "Something went wrong. Please reload and try again." };
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims) return { ok: false, error: "Please sign in." };

  const times = CALL_TIMES.map(([k]) => k).filter((k) => s.callTimes.includes(k));
  const note = s.callNote.trim();
  if (note.length > CALL_NOTE_MAX) return { ok: false, error: `Keep your note to ${CALL_NOTE_MAX} characters.` };
  const callOrText = s.callOrText && s.callOrText in CALL_OR_TEXT ? s.callOrText : null;

  const { data, error } = await supabase
    .from("profiles")
    .update({
      directory_opt_in: s.listed,
      open_to_calls: s.openToCalls,
      call_times: times,
      call_or_text: callOrText,
      call_note: note || null,
    })
    .eq("id", userId)
    .select("id");
  if (error) return { ok: false, error: error.message };
  if (!data || data.length === 0) return { ok: false, error: "You can't change these settings." };
  return { ok: true };
}
