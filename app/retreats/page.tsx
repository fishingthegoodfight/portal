import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { Fish, House } from "lucide-react";
import { FilterPill, filterHref } from "@/components/filter-pills";
import { RegionTag } from "@/components/region-tag";
import { retreatSpotsLabel } from "@/components/retreats/retreat-page";
import { eventPhotoUrl } from "@/lib/event-photos";
import { createAnonClient } from "@/lib/supabase/anon";
import { spotsLeft as computeSpotsLeft } from "@/lib/event-capacity";
import { publicEventPath } from "@/lib/event-slug";
import { formatEventDateRange } from "@/lib/format-date";
import { loadPublicRegionsAndChapters, loadUpcomingPublicEvents } from "@/lib/public-events";
import { loadRetreatPublicInfo, publicPlaceLine, regionName } from "@/lib/retreats";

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
  // The summary, the water and the lodging for each tile.
  const anon = createAnonClient();
  const infos = await Promise.all(shown.map((e) => loadRetreatPublicInfo(anon, e.id)));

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
        <ul className="grid gap-4 sm:grid-cols-2">
          {shown.map((event, i) => {
            const spotsLeft = event.capacity == null ? null : (computeSpotsLeft(event.capacity, event.spots_taken) ?? 0);
            const info = infos[i];
            const water = info ? publicPlaceLine(info.fishing_name, info.fishing_city, info.fishing_state) : null;
            const lodging = info ? publicPlaceLine(info.lodging_name, info.lodging_city, info.lodging_state) : null;
            const photo = eventPhotoUrl(event.photo_path);
            return (
              <li key={event.id}>
                <Link
                  href={publicEventPath(event.slug)}
                  className="group flex h-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm transition hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {photo ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a Supabase public URL, already sized on upload
                    <img src={photo} alt="" className="aspect-[16/9] w-full object-cover" />
                  ) : (
                    <div className="flex aspect-[16/9] w-full items-center justify-center bg-gradient-to-br from-green-700/20 to-sky-600/20">
                      <Fish className="size-10 text-green-800/50 dark:text-green-400/50" aria-hidden />
                    </div>
                  )}
                  <div className="flex flex-1 flex-col gap-2 p-4">
                    <RegionTag region={regionName(event.region_id, regions)} className="w-fit" />
                    <h2 className="text-lg font-semibold leading-snug group-hover:underline group-hover:underline-offset-4">
                      {event.name}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {formatEventDateRange(event.starts_at, event.ends_at, event.timezone)}
                    </p>
                    {info?.summary && <p className="text-sm leading-relaxed">{info.summary}</p>}
                    {(water || lodging) && (
                      <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
                        {water && (
                          <li className="flex items-start gap-2">
                            <Fish className="mt-0.5 size-4 shrink-0" aria-hidden />
                            <span>{water}</span>
                          </li>
                        )}
                        {lodging && (
                          <li className="flex items-start gap-2">
                            <House className="mt-0.5 size-4 shrink-0" aria-hidden />
                            <span>{lodging}</span>
                          </li>
                        )}
                      </ul>
                    )}
                    {spotsLeft != null && (
                      <p
                        className={`mt-auto pt-1 text-sm font-medium ${spotsLeft <= 0 ? "text-amber-700 dark:text-amber-400" : "text-green-800 dark:text-green-400"}`}
                      >
                        {spotsLeft <= 0 ? "Full: waitlist open" : retreatSpotsLabel(spotsLeft)}
                      </p>
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function RetreatsPage({ searchParams }: { searchParams: Promise<{ region?: string }> }) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6 md:p-10">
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
