"use server";

import { requireEventAdminAccess } from "@/lib/admin/require-admin";
import { isVirtualChapter, loadChapters, type Chapter } from "@/lib/chapters";
import { formatEventDateRange } from "@/lib/format-date";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { zonedDateTimeToUtc } from "@/lib/timezone";

/**
 * The "you're scheduling over another event" warning on the create wizard
 * and the edit form. A warning only: nothing is blocked.
 *
 * Another scheduled event counts when it's
 *  - in the same region (any hosting chapter's region; a retreat's own), or
 *    online (online events are for everyone), or the new event is itself
 *    online; and
 *  - overlapping, or within CLOSE_HOURS of it. An event with no end time is
 *    taken to last ASSUMED_HOURS.
 */
const CLOSE_HOURS = 2;
const ASSUMED_HOURS = 2;
const HOUR = 60 * 60 * 1000;
const MAX_DATES = 120;
const MAX_RESULTS = 8;

export type ScheduleConflictInput = {
  chapter: string;
  coChapters: string[];
  /** "YYYY-MM-DD" — every occurrence for a repeating event. */
  dates: string[];
  /** "HH:MM" */
  time: string;
  /** "HH:MM", or "" for open-ended. */
  endTime: string;
  timezone: string;
  /** The event being edited, left out of its own check. */
  excludeEventId?: number | null;
};

export type ScheduleConflict = {
  id: number;
  name: string;
  /** "Denver", "Online", "Colorado retreat" … */
  where: string;
  when: string;
  /** true: the times overlap; false: within CLOSE_HOURS. */
  overlaps: boolean;
  /** Same region, or online. */
  reason: "region" | "online";
};

type Row = {
  id: number;
  name: string;
  chapter: string | null;
  co_chapters: string[] | null;
  kind: string;
  region_id: number | null;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
};

function regionsOf(names: (string | null)[], chapters: Chapter[]): Set<number> {
  const ids = new Set<number>();
  for (const name of names) {
    const regionId = chapters.find((c) => c.name === name)?.region_id;
    if (regionId != null) ids.add(regionId);
  }
  return ids;
}

export async function findScheduleConflictsAction(
  input: ScheduleConflictInput,
): Promise<{ ok: true; conflicts: ScheduleConflict[] } | { ok: false; error: string }> {
  const supabase = await createClient();
  const gate = await requireEventAdminAccess(supabase);
  if ("error" in gate) return { ok: false, error: gate.error };
  if (!input.chapter || !input.time || !input.timezone || input.dates.length === 0) {
    return { ok: true, conflicts: [] };
  }

  const windows = input.dates.slice(0, MAX_DATES).flatMap((date) => {
    try {
      const start = zonedDateTimeToUtc(date, input.time, input.timezone).getTime();
      const end = input.endTime ? zonedDateTimeToUtc(date, input.endTime, input.timezone).getTime() : start + ASSUMED_HOURS * HOUR;
      return Number.isFinite(start) && Number.isFinite(end) ? [{ start, end: Math.max(end, start) }] : [];
    } catch {
      return [];
    }
  });
  if (windows.length === 0) return { ok: true, conflicts: [] };

  const earliest = Math.min(...windows.map((w) => w.start));
  const latest = Math.max(...windows.map((w) => w.end));

  // Every scheduled event, whoever can see it — a chapter lead needs to
  // know about another chapter's event too. Only names and times go back.
  // Retreats run for days, so look back a couple of weeks for their start.
  const admin = createAdminClient();
  const [{ data, error }, chapters] = await Promise.all([
    admin
      .from("events")
      .select("id, name, chapter, co_chapters, kind, region_id, starts_at, ends_at, timezone")
      .eq("status", "scheduled")
      .eq("is_published", true)
      .gte("starts_at", new Date(earliest - 14 * 24 * HOUR).toISOString())
      .lte("starts_at", new Date(latest + CLOSE_HOURS * HOUR).toISOString())
      .order("starts_at", { ascending: true })
      .limit(500),
    loadChapters(admin),
  ]);
  if (error) return { ok: false, error: "Couldn't check for other events at this time" };

  const newOnline = isVirtualChapter(input.chapter);
  const newRegions = regionsOf([input.chapter, ...input.coChapters], chapters);
  const regionNames = new Map<number, string>();

  const conflicts: ScheduleConflict[] = [];
  for (const other of (data ?? []) as Row[]) {
    if (other.id === input.excludeEventId) continue;
    const otherOnline = other.kind !== "retreat" && isVirtualChapter(other.chapter);
    const otherRegions =
      other.kind === "retreat"
        ? new Set(other.region_id != null ? [other.region_id] : [])
        : regionsOf([other.chapter, ...(other.co_chapters ?? [])], chapters);
    const sameRegion = [...otherRegions].some((r) => newRegions.has(r));
    if (!newOnline && !otherOnline && !sameRegion) continue;

    const start = new Date(other.starts_at).getTime();
    const end = other.ends_at ? new Date(other.ends_at).getTime() : start + ASSUMED_HOURS * HOUR;
    const hit = windows.find((w) => start < w.end + CLOSE_HOURS * HOUR && end + CLOSE_HOURS * HOUR > w.start);
    if (!hit) continue;

    if (other.kind === "retreat" && other.region_id != null && !regionNames.has(other.region_id)) {
      const { data: region } = await admin.from("regions").select("name").eq("id", other.region_id).maybeSingle();
      regionNames.set(other.region_id, (region?.name as string | undefined) ?? "Region");
    }
    conflicts.push({
      id: other.id,
      name: other.name,
      where:
        other.kind === "retreat"
          ? `${regionNames.get(other.region_id ?? -1) ?? "Region"} retreat`
          : otherOnline
            ? "Online"
            : [other.chapter, ...(other.co_chapters ?? [])].filter(Boolean).join(" & "),
      when: formatEventDateRange(other.starts_at, other.ends_at, other.timezone),
      overlaps: start < hit.end && end > hit.start,
      reason: otherOnline || newOnline ? "online" : "region",
    });
    if (conflicts.length >= MAX_RESULTS) break;
  }
  return { ok: true, conflicts };
}
