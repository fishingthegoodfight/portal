import { activeChapters, isChapterName, isVirtualChapter, type Chapter } from "@/lib/chapters";

/**
 * Joint-hosted events: events.chapter is the home chapter (time zone,
 * waiver state, marketing month); events.co_chapters are the chapters
 * hosting it with them. The event shows on every hosting chapter's list and
 * every hosting chapter's leads can manage it (can_manage_event_row in the
 * database; see the 2026-12-17 "Joint-hosted events" schema-changes.sql
 * entry). Virtual events have no co-hosts. Plain data, safe for client
 * components.
 */

/** The co-hosts as saved: trimmed, de-duplicated, never the home chapter,
 * never Virtual, and none at all for a virtual event. */
export function normalizeCoChapters(home: string, coChapters: string[] | null | undefined): string[] {
  if (!home || isVirtualChapter(home)) return [];
  const seen = new Set<string>();
  for (const raw of coChapters ?? []) {
    const name = raw.trim();
    if (name && name !== home && !isVirtualChapter(name)) seen.add(name);
  }
  return [...seen];
}

/** Why these co-hosts can't be saved, or null. A new co-host must be an
 * active chapter; one already on the event (`existing`) may since have gone
 * inactive and stays allowed. */
export function coChaptersProblem(
  coChapters: string[],
  chapters: Chapter[],
  existing: string[] = [],
): string | null {
  const active = activeChapters(chapters);
  for (const name of coChapters) {
    const ok = existing.includes(name) ? isChapterName(chapters, name) : isChapterName(active, name);
    if (!ok) return `"${name}" isn't a chapter that can co-host`;
  }
  return null;
}

/** A plus-one is never offered where everyone needs a health form (health
 * forms belong to accounts, and a guest has none). */
export const PLUS_ONE_HEALTH_CONFLICT =
  "A plus-one can't be offered on an event that requires a health form — turn one of them off";
