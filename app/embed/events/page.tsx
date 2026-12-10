import type { Metadata } from "next";
import Link from "next/link";
import { Barlow_Condensed } from "next/font/google";
import { connection } from "next/server";
import { Suspense } from "react";

import { EmbedHeightReporter } from "@/components/embed-height-reporter";
import { EVENTS_PAGE_SIZE, groupByMonth, MonthHeading, ShowMoreEvents, showLimit } from "@/components/event-months";
import { PublicEventTiles } from "@/components/public-event-tiles";
import { isVirtualChapter } from "@/lib/chapters";
import { loadPublicRegionsAndChapters, loadUpcomingPublicEvents } from "@/lib/public-events";
import { eventFilterChapters } from "@/lib/retreats";
import { getSiteUrl } from "@/lib/site-url";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Upcoming events · Fishing the Good Fight",
  robots: { index: false }, // the real list is /events
};

/** The month headings: heavy and condensed, a free stand-in for the
 * website's Amsi Pro Condensed Ultra (no web licence for that one here). */
const headingFont = Barlow_Condensed({ weight: "800", subsets: ["latin"], display: "swap" });

type EmbedSearchParams = { chapter?: string; filters?: string; show?: string };

const pillLabel = (chapter: string) => (isVirtualChapter(chapter) ? "Virtual" : chapter);

function embedHref(chapter: string | null, filtersOff: boolean, show?: number): string {
  const params = new URLSearchParams();
  if (chapter) params.set("chapter", chapter);
  if (filtersOff) params.set("filters", "off");
  if (show) params.set("show", String(show));
  const query = params.toString();
  return `/embed/events${query ? `?${query}` : ""}`;
}

async function EmbedList({ searchParams }: { searchParams: Promise<EmbedSearchParams> }) {
  await connection();
  const { chapter, filters, show } = await searchParams;
  const filtersOff = filters === "off";
  const siteUrl = getSiteUrl();
  let events;
  try {
    events = await loadUpcomingPublicEvents(new Date());
  } catch {
    return <p className="text-sm text-red-500">Couldn&apos;t load events. Please try again in a moment.</p>;
  }
  const places = await loadPublicRegionsAndChapters();
  const pillsOf = (e: (typeof events)[number]) => eventFilterChapters(e, places.chapters).map(pillLabel);
  const chapters = [...new Set(events.filter((e) => e.kind !== "retreat").flatMap(pillsOf))];
  // A chapter set in the embed code stays set even while it has nothing
  // coming up (an empty list, not every chapter's events).
  const selected = chapter?.trim() || null;
  const matching = selected ? events.filter((e) => pillsOf(e).includes(selected)) : events;
  const limit = showLimit(show);
  const shown = matching.slice(0, limit);

  return (
    <div className="flex flex-col gap-4">
      {!filtersOff && chapters.length > 1 && (
        <nav aria-label="Chapters" className="flex flex-wrap gap-2">
          {[null, ...chapters].map((name) => (
            <Link
              key={name ?? "all"}
              href={embedHref(name, false)}
              scroll={false}
              aria-current={name === selected ? "page" : undefined}
              className={cn(
                "rounded-full border px-3 py-1 text-sm",
                // Selected: the logo's dark green.
                name === selected
                  ? "border-[#39523f] bg-[#39523f] text-white"
                  : "bg-background hover:bg-accent",
              )}
            >
              {name ?? "All"}
            </Link>
          ))}
        </nav>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No upcoming events right now. Check back soon.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {groupByMonth(shown).map((month) => (
            <section key={month.label} className="flex flex-col gap-3">
              <MonthHeading
                label={month.label}
                className={cn(headingFont.className, "text-3xl font-extrabold tracking-wide text-[#39523f]")}
              />
              <PublicEventTiles events={month.events} regions={places.regions} siteUrl={siteUrl} />
            </section>
          ))}
          <ShowMoreEvents
            href={embedHref(selected, filtersOff, limit + EVENTS_PAGE_SIZE)}
            shown={shown.length}
            total={matching.length}
          />
        </div>
      )}
      <a
        href={`${siteUrl}/events?view=calendar`}
        target="_blank"
        rel="noopener"
        className="self-center text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
      >
        See the full calendar
      </a>
    </div>
  );
}

/**
 * The public events list without the site around it, for an iframe on the
 * WordPress site (Marketing → Embed the events list gives the code). The
 * same reads as /events; links open the event's page in a new tab. Always
 * light, on the website's #ebe5d9, no header (app/globals.css).
 */
export default function EmbedEventsPage({ searchParams }: { searchParams: Promise<EmbedSearchParams> }) {
  return (
    <main data-embed className="w-full p-4 text-foreground sm:p-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading events...</p>}>
        <EmbedList searchParams={searchParams} />
      </Suspense>
      <EmbedHeightReporter />
    </main>
  );
}
