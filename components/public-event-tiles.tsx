import Image from "next/image";
import Link from "next/link";

import { ChapterTag } from "@/components/chapter-tag";
import { RegionTag } from "@/components/region-tag";
import { eventPhotoUrl } from "@/lib/event-photos";
import { publicEventPath } from "@/lib/event-slug";
import { formatEventDateRange } from "@/lib/format-date";
import { publicLocationSummary, type PublicEvent } from "@/lib/public-events";
import { loadRetreatPublicInfo, publicPlaceLine, regionName } from "@/lib/retreats";
import { createAnonClient } from "@/lib/supabase/anon";
import type { Region } from "@/lib/chapters";

/** "NOV" / "30" in the event's own time zone, for a tile with no photo. */
function dateBadge(event: PublicEvent): { month: string; day: string } {
  const date = new Date(event.starts_at);
  return {
    month: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: event.timezone }).format(date).toUpperCase(),
    day: new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: event.timezone }).format(date),
  };
}

/**
 * Upcoming public events as photo tiles: the event's photo (or, when it
 * has none, the FTGF emblem and its date) over its name, date and place.
 * Used by the public list (/events) and its embeddable copy (/embed/events),
 * where `siteUrl` makes the links absolute and opens them in a new tab, out
 * of the host page.
 */
export async function PublicEventTiles({
  events,
  regions,
  siteUrl,
}: {
  events: PublicEvent[];
  regions: Region[];
  /** Set for the embed: absolute links that open in a new tab. */
  siteUrl?: string;
}) {
  // A retreat's place: its lodging, by name and town (as its public page shows).
  const anon = createAnonClient();
  const retreatPlaces = new Map(
    await Promise.all(
      events
        .filter((e) => e.kind === "retreat")
        .map(async (e) => {
          const info = await loadRetreatPublicInfo(anon, e.id);
          return [e.id, info ? publicPlaceLine(info.lodging_name, info.lodging_city, info.lodging_state) : null] as const;
        }),
    ),
  );
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {events.map((event) => {
        const photo = eventPhotoUrl(event.photo_path);
        const badge = dateBadge(event);
        const where = event.kind === "retreat" ? (retreatPlaces.get(event.id) ?? null) : publicLocationSummary(event);
        const href = `${siteUrl ?? ""}${publicEventPath(event.slug)}`;
        return (
          <li key={event.id} className="flex">
            <Link
              href={href}
              target={siteUrl ? "_blank" : undefined}
              rel={siteUrl ? "noopener" : undefined}
              className="group flex w-full flex-col overflow-hidden rounded-lg border bg-card text-card-foreground shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="relative aspect-[16/9] w-full overflow-hidden bg-muted">
                {photo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a Supabase public URL, already sized on upload
                  <img
                    src={photo}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                ) : (
                  // No photo yet: the gold emblem on brand green, with the date.
                  <div className="flex h-full w-full items-center justify-center gap-4 bg-[#3a5241] text-white">
                    <Image
                      src="/brand/FTGF_Emblem_Gold.png"
                      alt=""
                      width={750}
                      height={750}
                      className="h-3/4 w-auto transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <span className="flex flex-col items-center pr-2">
                      <span className="text-sm font-semibold tracking-widest text-[#c4a52f]">{badge.month}</span>
                      <span className="text-4xl font-bold leading-none">{badge.day}</span>
                    </span>
                  </div>
                )}
              </div>
              <div className="flex flex-1 flex-col gap-1 p-4">
                <span className="font-semibold leading-snug group-hover:underline">{event.name}</span>
                <span className="text-sm text-muted-foreground">
                  {formatEventDateRange(event.starts_at, event.ends_at, event.timezone)}
                </span>
                <span className="mt-auto flex flex-wrap items-center gap-2 pt-1 text-sm text-muted-foreground">
                  {event.kind === "retreat" ? (
                    <RegionTag region={regionName(event.region_id, regions)} />
                  ) : (
                    event.chapter && <ChapterTag chapter={event.chapter} coChapters={event.co_chapters} />
                  )}
                  {where}
                </span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
