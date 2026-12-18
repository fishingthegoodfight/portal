import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { FilterPill, filterHref } from "@/components/filter-pills";
import { PublicRetreatTiles } from "@/components/public-retreat-tiles";
import { loadPublicRegionsAndChapters, loadUpcomingPublicEvents } from "@/lib/public-events";

export const metadata: Metadata = {
  title: "Retreats · Fishing the Good Fight",
  description: "Upcoming Fishing the Good Fight retreats.",
};

const BASE_PATH = "/retreats";

/** Upcoming retreats, filterable by region. The same anon reads as the
 * public events list, so it shows nothing those pages don't. */
async function RetreatList({ searchParams }: { searchParams: Promise<{ region?: string }> }) {
  await connection(); // "upcoming" is about now
  const { region: regionParam } = await searchParams;
  let events;
  try {
    events = (await loadUpcomingPublicEvents(new Date())).filter((e) => e.kind === "retreat");
  } catch {
    return <p className="text-sm text-red-500">Couldn&apos;t load retreats. Please try again in a moment.</p>;
  }
  const { regions } = await loadPublicRegionsAndChapters();
  const used = regions.filter((r) => events.some((e) => e.region_id === r.id));
  const selected = used.find((r) => String(r.id) === regionParam) ?? null;
  const shown = selected ? events.filter((e) => e.region_id === selected.id) : events;
  return (
    <div className="flex flex-col gap-4">
      {used.length > 1 && (
        <div role="group" aria-label="Region" className="flex flex-wrap gap-2">
          <FilterPill href={BASE_PATH} active={!selected}>
            All regions
          </FilterPill>
          {used.map((r) => (
            <FilterPill key={r.id} href={filterHref(BASE_PATH, { region: String(r.id) })} active={selected?.id === r.id}>
              {r.name}
            </FilterPill>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No upcoming retreats right now. Check back soon.</p>
      ) : (
        <PublicRetreatTiles events={shown} regions={regions} />
      )}
    </div>
  );
}

export default function RetreatsPage({ searchParams }: { searchParams: Promise<{ region?: string }> }) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-6 md:p-10">
      <div>
        <h1 className="text-2xl font-bold">Retreats</h1>
        <p className="text-sm text-muted-foreground">Upcoming Fishing the Good Fight retreats. Choose one for the details and to register.</p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RetreatList searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
