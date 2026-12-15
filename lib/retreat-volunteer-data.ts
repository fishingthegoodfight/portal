import type { SupabaseClient } from "@supabase/supabase-js";

/** Server-side loading for the retreat volunteer admin pages (signed-in
 * admin client: RLS lets admins read all of this). */

export type ProfileLite = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  chapter: string | null;
  /** For the "no bio / no photo" flags (participants see both). */
  bio?: string | null;
  photo_path?: string | null;
};

export const personName = (p: ProfileLite | undefined | null): string =>
  [p?.first_name, p?.last_name].filter(Boolean).join(" ").trim() || p?.email || "Unknown";

const IN_CHUNK = 100;

export async function loadProfiles(supabase: SupabaseClient, ids: string[]): Promise<Map<string, ProfileLite>> {
  const unique = [...new Set(ids)];
  const map = new Map<string, ProfileLite>();
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const { data } = await supabase
      .from("profiles")
      .select("id, first_name, last_name, email, chapter, bio, photo_path")
      .in("id", unique.slice(i, i + IN_CHUNK));
    for (const p of (data ?? []) as ProfileLite[]) map.set(p.id, p);
  }
  return map;
}

export type RetreatRole = {
  id: number;
  key: string;
  name: string;
  retreat_leadership: boolean;
  requires_cert: boolean;
  sort_order: number;
};

/** Active retreat roles, in order. */
export async function loadRetreatRoles(supabase: SupabaseClient): Promise<RetreatRole[]> {
  const { data } = await supabase
    .from("volunteer_role_types")
    .select("id, key, name, retreat_leadership, requires_cert, sort_order")
    .eq("for_retreats", true)
    .eq("active", true)
    .order("sort_order");
  return (data ?? []) as RetreatRole[];
}

/** Every active role approval: person → { role type id → approval id }. */
export async function loadApprovals(supabase: SupabaseClient): Promise<Map<string, Map<number, number>>> {
  const { data } = await supabase
    .from("volunteer_role_approvals")
    .select("id, volunteer_id, role_type_id")
    .is("revoked_at", null);
  const map = new Map<string, Map<number, number>>();
  for (const a of (data ?? []) as { id: number; volunteer_id: string; role_type_id: number }[]) {
    const m = map.get(a.volunteer_id) ?? new Map<number, number>();
    m.set(a.role_type_id, a.id);
    map.set(a.volunteer_id, m);
  }
  return map;
}

/** Approved volunteers (status 'approved'), with their profiles. */
export async function loadApprovedVolunteers(
  supabase: SupabaseClient,
): Promise<{ ids: string[]; registered: Map<string, boolean> }> {
  const { data } = await supabase.from("volunteers").select("user_id, registered_at").eq("status", "approved");
  const rows = (data ?? []) as { user_id: string; registered_at: string | null }[];
  return { ids: rows.map((r) => r.user_id), registered: new Map(rows.map((r) => [r.user_id, Boolean(r.registered_at)])) };
}
