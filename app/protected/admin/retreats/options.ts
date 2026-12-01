import type { SupabaseClient } from "@supabase/supabase-js";

import { loadRegionsAndChapters } from "@/lib/chapters";
import { regionTimezones, SAVED_LOCATION_COLUMNS, type SavedLocation } from "@/lib/retreat-builder";

/** What the retreat builder needs besides the retreat itself: the regions
 * and their time zones, the saved locations, which waivers exist, and the
 * other retreats to copy a price list from. */
export async function loadRetreatBuilderOptions(
  supabase: SupabaseClient,
  keep: { regionId?: number; eventId?: number } = {},
) {
  const [{ regions, chapters }, { data: locations }, { data: waivers }, { data: others }] = await Promise.all([
    loadRegionsAndChapters(supabase),
    supabase.from("retreat_locations").select(SAVED_LOCATION_COLUMNS).eq("active", true).order("name"),
    // The participant audience: the retreat waiver (and from 2027 the combined one).
    supabase.from("waivers").select("state, year").eq("audience", "participant").eq("is_active", true),
    supabase
      .from("events")
      .select("id, name, starts_at, timezone")
      .eq("kind", "retreat")
      .neq("id", keep.eventId ?? -1)
      .order("starts_at", { ascending: false })
      .limit(50),
  ]);
  return {
    regions: regions
      .filter((r) => r.active || r.id === keep.regionId)
      .map((r) => ({ value: String(r.id), label: r.name })),
    regionZones: regionTimezones(chapters),
    savedLocations: (locations ?? []) as SavedLocation[],
    activeWaivers: ((waivers ?? []) as { state: string; year: number }[]).map((w) => `${w.state}:${w.year}`),
    otherRetreats: ((others ?? []) as { id: number; name: string; starts_at: string; timezone: string }[]).map((o) => ({
      value: String(o.id),
      label: `${o.name} (${new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: o.timezone }).format(new Date(o.starts_at))})`,
    })),
  };
}
