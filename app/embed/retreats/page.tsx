import type { Metadata } from "next";
import Link from "next/link";
import { Barlow_Condensed } from "next/font/google";
import { connection } from "next/server";
import { Suspense } from "react";

import { EmbedHeightReporter } from "@/components/embed-height-reporter";
import { EVENTS_PAGE_SIZE, groupByMonth, MonthHeading, ShowMoreEvents, showLimit } from "@/components/event-months";
import { PublicRetreatTiles } from "@/components/public-retreat-tiles";
import { loadPublicRegionsAndChapters, loadUpcomingPublicEvents } from "@/lib/public-events";
import { getSiteUrl } from "@/lib/site-url";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Upcoming retreats · Fishing the Good Fight",
  robots: { index: false }, // the real list is /retreats
};

/** The month headings, as the events embed has them (app/embed/events). */
const headingFont = Barlow_Condensed({ weight: "800", subsets: ["latin"], display: "swap" });

type EmbedSearchParams = { region?: string; filters?: string; show?: string };

function embedHref(region: string | null, filtersOff: boolean, show?: number): string {
  const params = new URLSearchParams();
  if (region) params.set("region", region);
  if (filtersOff) params.set("filters", "off");
  if (show) params.set("show", String(show));
  const query = params.toString();
  return `/embed/retreats${query ? `?${query}` : ""}`;
}

async function EmbedList({ searchParams }: { searchParams: Promise<EmbedSearchParams> }) {
  await connection();
  const { region, filters, show } = await searchParams;
  const filtersOff = filters === "off";
  const siteUrl = getSiteUrl();
  let events;
  try {
    events = (await loadUpcomingPublicEvents(new Date())).filter((e) => e.kind === "retreat");
  } catch {
    return <p className="text-sm text-red-500">Couldn&apos;t load retreats. Please try again in a moment.</p>;
  }
  const { regions } = await loadPublicRegionsAndChapters();
  const used = regions.filter((r) => events.some((e) => e.region_id === r.id));
  // A region set in the embed code stays set even while it has nothing
  // coming up (an empty list, not every region's retreats).
  const selected = region?.trim() || null;
  const matching = selected ? events.filter((e) => String(e.region_id) === selected) : events;
  const limit = showLimit(show);
  const shown = matching.slice(0, limit);

  return (
    <div className="flex flex-col gap-4">
      {!filtersOff && used.length > 1 && (
        <nav aria-label="Regions" className="flex flex-wrap gap-2">
          {[null, ...used].map((r) => {
            const id = r ? String(r.id) : null;
            return (
              <Link
                key={id ?? "all"}
                href={embedHref(id, false)}
                scroll={false}
                aria-current={id === selected ? "page" : undefined}
                className={cn(
                  "rounded-full border px-3 py-1 text-sm",
                  // Selected: the logo's dark green.
                  id === selected ? "border-[#39523f] bg-[#39523f] text-white" : "bg-background hover:bg-accent",
                )}
              >
                {r?.name ?? "All"}
              </Link>
            );
          })}
        </nav>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No upcoming retreats right now. Check back soon.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {groupByMonth(shown).map((month) => (
            <section key={month.label} className="flex flex-col gap-3">
              <MonthHeading
                label={month.label}
                className={cn(headingFont.className, "text-3xl font-extrabold tracking-wide text-[#39523f]")}
              />
              <PublicRetreatTiles events={month.events} regions={regions} siteUrl={siteUrl} />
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
        href={`${siteUrl}/retreats`}
        target="_blank"
        rel="noopener"
        className="self-center text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
      >
        See all retreats
      </a>
    </div>
  );
}

/**
 * The public retreats list without the site around it, for an iframe on the
 * WordPress site (Marketing → Embed the retreats list gives the code). The
 * same reads as /retreats; links open the retreat's page in a new tab.
 * Always light, on the website's #ebe5d9, no header (app/globals.css).
 */
export default function EmbedRetreatsPage({ searchParams }: { searchParams: Promise<EmbedSearchParams> }) {
  return (
    <main data-embed className="w-full p-4 text-foreground sm:p-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading retreats...</p>}>
        <EmbedList searchParams={searchParams} />
      </Suspense>
      <EmbedHeightReporter />
    </main>
  );
}
