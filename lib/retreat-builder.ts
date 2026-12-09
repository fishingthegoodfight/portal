import type { Chapter } from "@/lib/chapters";
import {
  STANDARD_SESSIONS,
  standardSession,
  standardSessionDate,
  type RetreatAudience,
  type StandardSessionKey,
} from "@/lib/retreats";

/**
 * The retreat builder: everything about a retreat on one page, saved with
 * one button (saveRetreatBuilderAction). Shared between the client form and
 * the server action, so neither imports the other.
 */

export type BuilderAddress = {
  name: string;
  street: string;
  city: string;
  /** USPS code. The lodging's state picks the waiver. */
  state: string;
  postalCode: string;
};

export type BuilderSession = {
  /** retreat_sessions.id, or null for a new one. */
  id: number | null;
  title: string;
  /** "YYYY-MM-DD" + "HH:MM", in the retreat's time zone. */
  date: string;
  startTime: string;
  /** "HH:MM" or "": open-ended. */
  endTime: string;
  meetingUrl: string;
  audience: RetreatAudience | "";
  /** Title, date and time on the public page (never the link). */
  showPublicly: boolean;
  /** One of the meetings every retreat has: always listed, audience fixed,
   * saved once it has a date. */
  standardKey: StandardSessionKey | null;
};

/** The sessions as the builder shows them: the standard meetings first (an
 * unsaved one as a blank row waiting for its date), then the rest. */
export function withStandardSessions(sessions: BuilderSession[]): BuilderSession[] {
  const standard = STANDARD_SESSIONS.map(
    (std): BuilderSession =>
      sessions.find((s) => s.standardKey === std.key) ?? {
        id: null,
        title: std.title,
        date: "",
        startTime: "",
        endTime: "",
        meetingUrl: "",
        audience: std.audience,
        showPublicly: std.showPublicly,
        standardKey: std.key,
      },
  );
  return [...standard, ...sessions.filter((s) => !s.standardKey)];
}

/** The usual meeting link for each standard meeting (retreat_settings). */
export type StandardLinks = Partial<Record<StandardSessionKey, string>>;

/**
 * The standard meetings filled in from the retreat's dates, their usual
 * times and the usual links: a blank date gets the usual one, and so does a
 * date still on the usual one for the retreat's previous dates (so moving
 * the retreat moves it); blank times and a blank link get the usual ones.
 * Anything set by hand is left alone.
 */
export function fillStandardSessions<T extends BuilderSession>(
  sessions: T[],
  dates: { startDate: string; endDate: string },
  links: StandardLinks,
  previous?: { startDate: string; endDate: string },
): T[] {
  return sessions.map((s) => {
    const std = standardSession(s.standardKey);
    if (!std) return s;
    const usual = standardSessionDate(std.when, dates.startDate, dates.endDate);
    const before = previous ? standardSessionDate(std.when, previous.startDate, previous.endDate) : null;
    const moveDate = usual && (!s.date || (before != null && s.date === before));
    return {
      ...s,
      date: moveDate ? usual : s.date,
      startTime: s.startTime || (s.date || moveDate ? std.startTime : ""),
      endTime: s.endTime || (s.date || moveDate ? std.endTime : ""),
      meetingUrl: s.meetingUrl || links[std.key] || "",
    };
  });
}

export type BuilderPrice = {
  /** retreat_price_options.id, or null for a new one. */
  id: number | null;
  label: string;
  /** Raw dollars. */
  amount: string;
  description: string;
  isTrueCost: boolean;
};

export type RetreatBuilderInput = {
  name: string;
  regionId: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  /** Set from the region (see regionTimezones); chosen only when the region
   * spans more than one. */
  timezone: string;
  /** Raw text; blank = no limit. */
  capacity: string;
  /** One public line (up to 160 characters) for the tiles and the page top. */
  summary: string;
  description: string;
  lodging: BuilderAddress;
  saveLodging: boolean;
  fishing: BuilderAddress;
  /** Raw text; both or neither. A pin for the exact spot on the water. */
  fishingLatitude: string;
  fishingLongitude: string;
  saveFishing: boolean;
  photosUrl: string;
  sessions: BuilderSession[];
  prices: BuilderPrice[];
  /** Raw dollars; blank = no deposit option. */
  deposit: string;
  /** "YYYY-MM-DD", or "" for 60 days before the start. */
  balanceDueDate: string;
  refundPolicy: string;
};

/** A saved lodging or fishing location (retreat_locations). */
export type SavedLocation = {
  id: number;
  kind: "lodging" | "fishing";
  name: string;
  street_address: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  latitude: number | null;
  longitude: number | null;
};

export const SAVED_LOCATION_COLUMNS = "id, kind, name, street_address, city, state, postal_code, latitude, longitude";

/** A new retreat's price options to start from (the public wording in
 * components/retreats/price-options-intro.tsx refers to them by number). */
export const DEFAULT_PRICE_OPTIONS: BuilderPrice[] = [
  { label: "Option 1", amount: "250", description: "", isTrueCost: false },
  { label: "Option 2", amount: "500", description: "", isTrueCost: false },
  { label: "Option 3", amount: "750", description: "", isTrueCost: false },
  { label: "Option 4", amount: "950", description: "", isTrueCost: false },
  { label: "Option 5", amount: "1250", description: "This option is the closest to the \"true cost\" of a retreat", isTrueCost: true },
  { label: "Option 6", amount: "1450", description: "This option will help cover the cost of another participant's retreat - thank you!", isTrueCost: false },
  { label: "Option 7", amount: "1750", description: "This option will help cover the cost of another participant's retreat - thank you!", isTrueCost: false },
].map((o) => ({ id: null, ...o }));

export const EMPTY_ADDRESS: BuilderAddress = { name: "", street: "", city: "", state: "", postalCode: "" };

/** US time zones, for a region whose chapters don't settle it. */
export const US_TIMEZONES: { value: string; label: string }[] = [
  { value: "America/New_York", label: "Eastern" },
  { value: "America/Chicago", label: "Central" },
  { value: "America/Denver", label: "Mountain" },
  { value: "America/Phoenix", label: "Arizona (no daylight saving)" },
  { value: "America/Los_Angeles", label: "Pacific" },
  { value: "America/Anchorage", label: "Alaska" },
  { value: "Pacific/Honolulu", label: "Hawaii" },
];

export function timezoneLabel(zone: string): string {
  return US_TIMEZONES.find((z) => z.value === zone)?.label ?? zone.replace(/^[^/]+\//, "").replace(/_/g, " ");
}

/** Each region's time zones: those of its active chapters, most chapters
 * first. One zone settles it; none or several, and the builder asks. */
export function regionTimezones(chapters: Chapter[]): Record<string, string[]> {
  const counts: Record<string, Map<string, number>> = {};
  for (const c of chapters) {
    if (!c.active) continue;
    const m = (counts[String(c.region_id)] ??= new Map());
    m.set(c.timezone, (m.get(c.timezone) ?? 0) + 1);
  }
  return Object.fromEntries(
    Object.entries(counts).map(([region, m]) => [region, [...m.entries()].sort((a, b) => b[1] - a[1]).map(([z]) => z)]),
  );
}
