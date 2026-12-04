import { loadRegionsAndChapters, type Chapter, type Region } from "@/lib/chapters";
import { buildModel, type DashboardModel, type DashboardRaw } from "@/lib/dashboard/metrics";
import { todayInZone } from "@/lib/format-date";
import { memberSettingsFrom } from "@/lib/members";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The dashboard's data, with the service role (dashboard_data() is granted
 * to nobody else). Callers decide who may see what first: the page sends the
 * browser only totals, never these rows.
 */
export async function loadDashboardModel(): Promise<{ model: DashboardModel; regions: Region[]; chapters: Chapter[] }> {
  const admin = createAdminClient();
  const [{ data, error }, { regions, chapters }, { data: settingsRow }] = await Promise.all([
    admin.rpc("dashboard_data"),
    loadRegionsAndChapters(admin),
    admin.from("app_settings").select("*").maybeSingle(),
  ]);
  if (error) throw new Error(`dashboard_data: ${error.message}`);
  const chapterRegion = new Map(chapters.map((c) => [c.name, c.region_id]));
  const model = buildModel(
    data as DashboardRaw,
    chapterRegion,
    memberSettingsFrom(settingsRow as Record<string, unknown> | null),
    todayInZone("America/Denver"),
  );
  return { model, regions, chapters };
}
