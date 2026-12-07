import { connection } from "next/server";

import { ALL_FEED, buildCalendarFeed, eventsForFeed, regionFeedSlug } from "@/lib/calendar-feed";
import { loadPublicFeedEvents, loadPublicRegionsAndChapters } from "@/lib/public-events";
import { loadRetreatPublicInfo, type RetreatPublicInfo } from "@/lib/retreats";
import { createAnonClient } from "@/lib/supabase/anon";
import { getSiteUrl } from "@/lib/site-url";

/** How far back a feed reaches, so recent events stay on the calendar. */
const PAST_DAYS = 90;

/**
 * A subscribable calendar: /calendar/all.ics, or /calendar/<region>.ics
 * (lib/calendar-feed.ts). Public, like the event pages: published events
 * only, read as anon. Calendar apps poll it; Google every several hours.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ feed: string }> }) {
  await connection(); // the events are as of now, never build time
  const { feed: raw } = await params;
  const slug = raw.replace(/\.ics$/i, "").toLowerCase();

  const { regions, chapters } = await loadPublicRegionsAndChapters();
  const region = slug === ALL_FEED ? null : (regions.find((r) => r.active && regionFeedSlug(r.name) === slug) ?? null);
  if (slug !== ALL_FEED && !region) return new Response("No such calendar", { status: 404 });

  let events;
  try {
    events = eventsForFeed(await loadPublicFeedEvents(new Date(Date.now() - PAST_DAYS * 86_400_000)), region, chapters);
  } catch (err) {
    console.error(`[calendar-feed] ${slug}:`, err);
    return new Response("Couldn't load events", { status: 503 });
  }

  const anon = createAnonClient();
  const retreatInfo = new Map<number, RetreatPublicInfo>();
  await Promise.all(
    events
      .filter((e) => e.kind === "retreat")
      .map(async (e) => {
        const info = await loadRetreatPublicInfo(anon, e.id);
        if (info) retreatInfo.set(e.id, info);
      }),
  );

  const body = buildCalendarFeed({
    name: region ? `Fishing the Good Fight: ${region.name}` : "Fishing the Good Fight",
    events,
    retreatInfo,
    siteUrl: getSiteUrl(),
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `inline; filename="ftgf-${slug}.ics"`,
      "Cache-Control": "public, max-age=900, s-maxage=900",
    },
  });
}
