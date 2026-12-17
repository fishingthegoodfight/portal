import { isVirtualChapter, type Chapter, type Region } from "@/lib/chapters";
import {
  buildVTimezone,
  escapeIcsText,
  foldIcsLine,
  formatIcsDateTimeInZone,
  formatIcsDateTimeUTC,
} from "@/lib/email/ics";
import { publicEventPath } from "@/lib/event-slug";
import { publicLocationLines, type PublicEvent } from "@/lib/public-events";
import { publicPlaceLine, type RetreatPublicInfo } from "@/lib/retreats";

/**
 * Subscribable calendar feeds (iCalendar), served at /calendar/<feed>.ics:
 * every published event ("all"), or one region's (its chapters' events, its
 * retreats, and the virtual events, which are for everyone). Public: they
 * carry only what the public event pages show. Plain functions; the route
 * (app/calendar/[feed]/route.ts) does the loading.
 */

export const ALL_FEED = "all";

/** "Rocky Mountain" → "rocky-mountain": a region's feed name. */
export function regionFeedSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function feedPath(slug: string): string {
  return `/calendar/${slug}.ics`;
}

/** The link that opens Google Calendar's "add this calendar" for a feed. */
export function googleSubscribeUrl(feedUrl: string): string {
  return `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(feedUrl.replace(/^https?:\/\//, "webcal://"))}`;
}

/** The region an event belongs to: a retreat's own, else its chapter's.
 * Null for virtual events and chapters outside any region. */
export function eventRegionId(event: PublicEvent, chapters: Chapter[]): number | null {
  if (event.kind === "retreat") return event.region_id;
  if (!event.chapter || isVirtualChapter(event.chapter)) return null;
  return chapters.find((c) => c.name === event.chapter)?.region_id ?? null;
}

/** The regions of a joint-hosted event's co-hosting chapters. */
function coHostRegionIds(event: PublicEvent, chapters: Chapter[]): (number | null)[] {
  return (event.co_chapters ?? []).map((name) => chapters.find((c) => c.name === name)?.region_id ?? null);
}

/** The events in a feed: all of them, or a region's (a joint-hosted event
 * is in each hosting chapter's region) plus the virtual ones. */
export function eventsForFeed(events: PublicEvent[], region: Region | null, chapters: Chapter[]): PublicEvent[] {
  if (!region) return events;
  return events.filter(
    (e) =>
      isVirtualChapter(e.chapter) ||
      eventRegionId(e, chapters) === region.id ||
      coHostRegionIds(e, chapters).includes(region.id),
  );
}

export function buildCalendarFeed(params: {
  name: string;
  events: PublicEvent[];
  /** Retreat id → its public info (lodging and water by name and town). */
  retreatInfo: Map<number, RetreatPublicInfo>;
  siteUrl: string;
}): string {
  const now = formatIcsDateTimeUTC(new Date());
  const zones = [...new Set(params.events.map((e) => e.timezone))];
  const year = new Date().getUTCFullYear();

  const vevents = params.events.map((e) => {
    const start = new Date(e.starts_at);
    const end = e.ends_at && new Date(e.ends_at) > start ? new Date(e.ends_at) : new Date(start.getTime() + 60 * 60 * 1000);
    const url = `${params.siteUrl}${publicEventPath(e.slug)}`;
    let location: string | null;
    if (isVirtualChapter(e.chapter)) location = "Online";
    else if (e.kind === "retreat") {
      const info = params.retreatInfo.get(e.id);
      location = info ? publicPlaceLine(info.lodging_name, info.lodging_city, info.lodging_state) : null;
    } else {
      location = publicLocationLines(e).join(", ") || null;
    }
    const description = [
      e.occurrence_note?.trim(),
      e.description ? (e.description.length > 1500 ? `${e.description.slice(0, 1500)}…` : e.description) : null,
      `Details and registration: ${url}`,
    ]
      .filter(Boolean)
      .join("\n\n");
    return [
      "BEGIN:VEVENT",
      // Not the RSVP invite's UID: a feed entry is its own calendar entry.
      `UID:feed-event-${e.id}@fishingthegoodfight.org`,
      `DTSTAMP:${now}`,
      `DTSTART;TZID=${e.timezone}:${formatIcsDateTimeInZone(start, e.timezone)}`,
      `DTEND;TZID=${e.timezone}:${formatIcsDateTimeInZone(end, e.timezone)}`,
      `SUMMARY:${escapeIcsText(e.name)}`,
      ...(location ? [`LOCATION:${escapeIcsText(location)}`] : []),
      `DESCRIPTION:${escapeIcsText(description)}`,
      `URL:${url}`,
      "STATUS:CONFIRMED",
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    ]
      .map(foldIcsLine)
      .join("\r\n");
  });

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Fishing the Good Fight//Events feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    foldIcsLine(`X-WR-CALNAME:${escapeIcsText(params.name)}`),
    "X-WR-CALDESC:Fishing the Good Fight events",
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...zones.map((z) => buildVTimezone(z, year)),
    ...vevents,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
