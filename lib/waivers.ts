import type { SupabaseClient } from "@supabase/supabase-js";

import {
  chapterByName,
  loadChapters,
  NOT_LOCAL_CHAPTER,
  VIRTUAL_CHAPTER,
  type Chapter,
} from "@/lib/chapters";
import { formatDateInZone } from "@/lib/format-date";
import { usStateName } from "@/lib/us-states";

/**
 * Liability waivers (tables `waivers` / `waiver_signatures`, see the
 * 2026-09-21 entry in schema-changes.sql).
 *
 * A participant needs a signature on the *active* waiver for the event's
 * waiver state and the event's calendar year. "Active" = the highest-version
 * row with is_active = true for that (state, year). Each state is a
 * separate signature; a new version or a new year means signing again.
 * A chapter's waiver state is its own state (chapters.state), so a chapter
 * in a new state needs that state's waiver published before its events can
 * take registrations.
 */

/** A USPS state code, e.g. "CO". */
export type WaiverState = string;

export function isWaiverState(value: unknown): value is WaiverState {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value);
}

/** "Colorado" for "CO". */
export function waiverStateName(state: WaiverState): string {
  return usStateName(state);
}

/** The states a waiver can be written for: every chapter's state (inactive
 * chapters too — their past events still need theirs), in chapter order. */
export function waiverStatesForChapters(chapters: Chapter[]): WaiverState[] {
  return Array.from(new Set(chapters.map((c) => c.state)));
}

/** waivers.audience — participant waivers (RSVP/walk-up) are entirely
 * separate from volunteer waivers (volunteer registration): different text,
 * independent version sequences per state (see the 2026-09-22
 * schema-changes.sql entry). */
export type WaiverAudience = "participant" | "volunteer";

/** From this calendar year on there's one waiver per state for participants
 * and volunteers alike: the 'participant' audience row. Signing it once
 * covers every role at that state's events that year (the database's
 * has_signed_active_waiver follows the same rule). */
export const COMBINED_WAIVER_FROM_YEAR = 2027;

/** The audience whose row holds the waiver for this year. */
export function waiverAudienceForYear(year: number, audience: WaiverAudience): WaiverAudience {
  return year >= COMBINED_WAIVER_FROM_YEAR ? "participant" : audience;
}

/** The waiver state a chapter maps to (its own state), or null for an
 * unknown chapter.
 *
 * DELIBERATE DEFAULT: a virtual event (events.chapter = VIRTUAL_CHAPTER) and
 * a volunteer with no local chapter (profiles.chapter = NOT_LOCAL_CHAPTER)
 * both resolve to Colorado, because FTGF is a Colorado nonprofit — every
 * event and every volunteer needs *some* waiver on file, and CO is the one
 * jurisdiction that always applies to the org itself. To change this
 * default, edit the case below, the matching one in
 * lib/chapters.ts#timezoneForChapter (the waiver's year is computed in that
 * timezone), and event_waiver_state / default_event_waiver_state in the
 * database. "Colorado Springs" is an older spelling of CO Springs still on
 * some rows. */
export function waiverStateForChapter(
  chapter: string | null | undefined,
  chapters: Chapter[],
): WaiverState | null {
  if (chapter === VIRTUAL_CHAPTER || chapter === NOT_LOCAL_CHAPTER || chapter === "Colorado Springs") {
    return "CO";
  }
  const state = chapterByName(chapters, chapter)?.state;
  return isWaiverState(state) ? state : null;
}

export type ActiveWaiver = {
  id: number;
  state: WaiverState;
  year: number;
  version: number;
  title: string;
  body_markdown: string;
};

/** The event's calendar year in its own timezone, or — for flows with no
 * event (volunteer registration) — the current calendar year in a given
 * timezone. Same Intl-based logic as eventYear below. */
function yearInZone(instant: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone }).format(instant));
}

/** The current calendar year in a timezone — used by the volunteer waiver
 * (signed once per calendar year, not tied to any event). */
export function currentYearInZone(timeZone: string): number {
  return yearInZone(new Date(), timeZone);
}

/** The subset of an event the waiver logic needs. */
export type WaiverEvent = {
  chapter: string | null;
  waiver_state: string | null;
  starts_at: string;
  timezone: string;
};

/** The event's calendar year in its own timezone — an event at 11pm on Dec 31
 * local time is still that year, whatever UTC says. */
export function eventYear(startsAt: string, timeZone: string): number {
  return yearInZone(new Date(startsAt), timeZone);
}

/** events.waiver_state, falling back to the chapter's state for a row that
 * predates the column. Null when neither is known. */
export function waiverStateForEvent(event: WaiverEvent, chapters: Chapter[]): WaiverState | null {
  return isWaiverState(event.waiver_state)
    ? event.waiver_state
    : waiverStateForChapter(event.chapter, chapters);
}

/** waiverStateForEvent, loading the chapters only when the event has no
 * waiver_state of its own. */
async function resolveEventWaiverState(
  supabase: SupabaseClient,
  event: WaiverEvent,
): Promise<WaiverState | null> {
  if (isWaiverState(event.waiver_state)) return event.waiver_state;
  return waiverStateForChapter(event.chapter, await loadChapters(supabase));
}

/** Highest-version active waiver for a state + year + audience (defaults to
 * 'participant', the only audience that existed before the 2026-09-22
 * volunteer waiver), or null if none exists. */
async function loadActiveWaiver(
  supabase: SupabaseClient,
  state: WaiverState,
  year: number,
  audience: WaiverAudience = "participant",
): Promise<ActiveWaiver | null> {
  const { data } = await supabase
    .from("waivers")
    .select("id, state, year, version, title, body_markdown")
    .eq("state", state)
    .eq("year", year)
    .eq("audience", waiverAudienceForYear(year, audience))
    .eq("is_active", true)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as ActiveWaiver | null) ?? null;
}

export type WaiverRequirement =
  | { kind: "no_state" }
  | { kind: "no_waiver"; state: WaiverState; year: number }
  | { kind: "ok"; state: WaiverState; year: number; waiver: ActiveWaiver };

/** Which waiver an event calls for (independent of who is signing it).
 * Always the 'participant' audience — an event's registration waiver is
 * never the volunteer one. */
export async function resolveEventWaiver(
  supabase: SupabaseClient,
  event: WaiverEvent,
): Promise<WaiverRequirement> {
  const state = await resolveEventWaiverState(supabase, event);
  if (!state) return { kind: "no_state" };
  const year = eventYear(event.starts_at, event.timezone);
  const waiver = await loadActiveWaiver(supabase, state, year, "participant");
  return waiver ? { kind: "ok", state, year, waiver } : { kind: "no_waiver", state, year };
}

/** Which waiver a volunteer registration calls for: the active 'volunteer'
 * waiver for their home chapter's state, for the current calendar year (in
 * that state's timezone) — signed once per calendar year, not tied to any
 * event. */
export async function resolveVolunteerWaiver(
  supabase: SupabaseClient,
  homeChapter: string | null | undefined,
  timeZone: string,
): Promise<WaiverRequirement> {
  const state = waiverStateForChapter(homeChapter, await loadChapters(supabase));
  if (!state) return { kind: "no_state" };
  const year = currentYearInZone(timeZone);
  const waiver = await loadActiveWaiver(supabase, state, year, "volunteer");
  return waiver ? { kind: "ok", state, year, waiver } : { kind: "no_waiver", state, year };
}

/** Which waiver a volunteer SHIFT SIGNUP calls for: the active 'volunteer'
 * waiver for the EVENT's own state and calendar year — not the volunteer's
 * home chapter (that's resolveVolunteerWaiver, used at registration time).
 * Someone with no local chapter volunteering at a Denver event still needs
 * the Colorado volunteer waiver, same reasoning as the participant waiver
 * following the event rather than the attendee. */
export async function resolveVolunteerWaiverForEvent(
  supabase: SupabaseClient,
  event: WaiverEvent,
): Promise<WaiverRequirement> {
  const state = await resolveEventWaiverState(supabase, event);
  if (!state) return { kind: "no_state" };
  const year = eventYear(event.starts_at, event.timezone);
  const waiver = await loadActiveWaiver(supabase, state, year, "volunteer");
  return waiver ? { kind: "ok", state, year, waiver } : { kind: "no_waiver", state, year };
}

/** One user's signature on one waiver, if any. Always filtered by user_id —
 * admins can read everyone's signatures, so RLS alone isn't enough. */
async function loadSignature(
  supabase: SupabaseClient,
  userId: string,
  waiverId: number,
): Promise<{ signed_name: string; signed_at: string } | null> {
  const { data } = await supabase
    .from("waiver_signatures")
    .select("signed_name, signed_at")
    .eq("user_id", userId)
    .eq("waiver_id", waiverId)
    .maybeSingle();
  return (data as { signed_name: string; signed_at: string } | null) ?? null;
}

/** "Signed for 2026 (Colorado) on Sep 21, 2026" */
function signedLabel(
  waiver: Pick<ActiveWaiver, "state" | "year">,
  signedAt: string,
  timeZone: string,
): string {
  return `Signed for ${waiver.year} (${waiverStateName(waiver.state)}) on ${formatDateInZone(signedAt, timeZone)}`;
}

/** What an RSVP form needs to know about the event's waiver for this person. */
export type WaiverInfo =
  | { status: "signed"; label: string }
  | {
      status: "unsigned";
      waiverId: number;
      title: string;
      bodyMarkdown: string;
      heading: string;
    }
  | { status: "unavailable"; message: string };

export function waiverHeading(state: WaiverState, year: number): string {
  return `${year} ${waiverStateName(state)} waiver`;
}

/** Shared by waiverInfoForUser and waiverInfoForVolunteer: turns a resolved
 * requirement plus a signature lookup into what the signing UI needs. */
async function waiverInfoFromRequirement(
  supabase: SupabaseClient,
  requirement: WaiverRequirement,
  userId: string | null,
  timeZone: string,
  noStateMessage: string,
): Promise<WaiverInfo> {
  if (requirement.kind === "no_state") {
    return { status: "unavailable", message: noStateMessage };
  }
  if (requirement.kind === "no_waiver") {
    return {
      status: "unavailable",
      message: `This requires a waiver, but no ${requirement.year} ${waiverStateName(requirement.state)} waiver has been published yet. Please contact an organizer.`,
    };
  }

  const signature = userId ? await loadSignature(supabase, userId, requirement.waiver.id) : null;
  if (signature) {
    return {
      status: "signed",
      label: signedLabel(requirement.waiver, signature.signed_at, timeZone),
    };
  }
  return {
    status: "unsigned",
    waiverId: requirement.waiver.id,
    title: requirement.waiver.title,
    bodyMarkdown: requirement.waiver.body_markdown,
    heading: waiverHeading(requirement.state, requirement.year),
  };
}

export async function waiverInfoForUser(
  supabase: SupabaseClient,
  event: WaiverEvent,
  /** Null when the signer has no account yet (a brand-new walk-up). */
  userId: string | null,
): Promise<WaiverInfo> {
  const requirement = await resolveEventWaiver(supabase, event);
  return waiverInfoFromRequirement(
    supabase,
    requirement,
    userId,
    event.timezone,
    "This event requires a waiver but no waiver state is set for it. Please contact an organizer.",
  );
}

/** What the volunteer registration form needs to know about the volunteer
 * liability waiver for this person's chosen home chapter. `timeZone` is the
 * chapter's own zone (lib/chapters.ts timezoneForChapter) — the volunteer
 * waiver year is the current calendar year there, like the participant
 * waiver's year is the event's own calendar year in its zone. */
export async function waiverInfoForVolunteer(
  supabase: SupabaseClient,
  homeChapter: string | null | undefined,
  timeZone: string,
  userId: string,
): Promise<WaiverInfo> {
  const requirement = await resolveVolunteerWaiver(supabase, homeChapter, timeZone);
  return waiverInfoFromRequirement(
    supabase,
    requirement,
    userId,
    timeZone,
    "Volunteer registration requires a waiver, but your home chapter isn't set to one we recognize. Please contact an organizer.",
  );
}

/** What a volunteer SHIFT SIGNUP needs to know about the volunteer waiver
 * for the event they're signing up at (see resolveVolunteerWaiverForEvent). */
export async function waiverInfoForVolunteerAtEvent(
  supabase: SupabaseClient,
  event: WaiverEvent,
  userId: string,
): Promise<WaiverInfo> {
  const requirement = await resolveVolunteerWaiverForEvent(supabase, event);
  return waiverInfoFromRequirement(
    supabase,
    requirement,
    userId,
    event.timezone,
    "Volunteering here requires a waiver but no waiver state is set for this event. Please contact an organizer.",
  );
}
