"use server";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import type { Role } from "@/lib/roles";
import { isChapterName, loadChapters, VIRTUAL_CHAPTER } from "@/lib/chapters";
import { searchPeople, type FoundPerson } from "@/lib/people-search";

export type SetRoleResult = { ok: true } | { ok: false; error: string };

const ROLES: Role[] = ["participant", "chapter_lead", "admin"];

/**
 * Admin-only: set someone's role, and which chapters a chapter lead covers.
 * admin_set_user_role re-checks that the caller is an admin and refuses to
 * demote the last admin; profiles_role_guard stops anyone else changing a
 * role by any other route.
 */
export async function setUserRoleAction(
  userId: string,
  role: Role,
  ledChapters: string[],
): Promise<SetRoleResult> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };

  if (!ROLES.includes(role)) return { ok: false, error: "Choose a role" };
  const chapters = role === "chapter_lead" ? [...new Set(ledChapters)] : [];
  const known = await loadChapters(supabase);
  if (chapters.some((c) => c !== VIRTUAL_CHAPTER && !isChapterName(known, c))) {
    return { ok: false, error: "Unknown chapter" };
  }
  if (role === "chapter_lead" && chapters.length === 0) {
    return { ok: false, error: "Pick at least one chapter for a chapter lead" };
  }

  const { error } = await supabase.rpc("admin_set_user_role", {
    p_user_id: userId,
    p_role: role,
    p_led_chapters: chapters,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * Admin-only: set someone's sensitive-data flags. Both are sent, so the
 * caller passes the current value of the one it isn't changing.
 * admin_set_data_access re-checks that the caller is an admin, and
 * profiles_role_guard blocks every other route.
 */
export async function setDataAccessAction(
  userId: string,
  flags: { screening: boolean; healthHistory: boolean },
): Promise<SetRoleResult> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };

  const { error } = await supabase.rpc("admin_set_data_access", {
    p_user_id: userId,
    p_can_view_volunteer_screening: flags.screening,
    p_can_view_health_history: flags.healthHistory,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** Admin-only: people matching a name, email or phone, for "Add a lead". */
export async function searchPeopleForLeadAction(
  query: string,
): Promise<{ ok: true; people: FoundPerson[] } | { ok: false; error: string }> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };
  const found = await searchPeople(supabase, query);
  if ("error" in found) return { ok: false, error: found.error };
  return { ok: true, people: found.people };
}

/**
 * Admin-only: make someone a lead of one chapter, or stop them leading it,
 * leaving any other chapters they lead alone. Adding a participant makes
 * them a chapter lead; removing someone's last chapter makes them a
 * participant again, which is when their access to Members, the chapter's
 * events and the event-management area ends. Admins already reach every
 * chapter, so they're refused rather than demoted. Read fresh here, not
 * trusted from the page, and saved through admin_set_user_role like
 * Change role.
 */
export async function setChapterLeadAction(userId: string, chapter: string, lead: boolean): Promise<SetRoleResult> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { ok: false, error: adminCheck.error };

  const known = await loadChapters(supabase);
  if (chapter !== VIRTUAL_CHAPTER && !isChapterName(known, chapter)) return { ok: false, error: "Unknown chapter" };

  const { data: person, error: readError } = await supabase
    .from("profiles")
    .select("role, led_chapters, access_removed_at")
    .eq("id", userId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!person) return { ok: false, error: "Couldn't find that person" };
  if (person.role === "admin") return { ok: false, error: "Admins already see every chapter" };
  if (lead && person.access_removed_at) return { ok: false, error: "Their access is removed: restore it first" };

  const current = person.role === "chapter_lead" ? ((person.led_chapters as string[] | null) ?? []) : [];
  const chapters = lead ? [...new Set([...current, chapter])] : current.filter((c) => c !== chapter);
  const role: Role = chapters.length > 0 ? "chapter_lead" : "participant";

  const { error } = await supabase.rpc("admin_set_user_role", {
    p_user_id: userId,
    p_role: role,
    p_led_chapters: chapters,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
