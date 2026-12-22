import Image from "next/image";
import Link from "next/link";
import { Fish, House } from "lucide-react";

import { RegionTag } from "@/components/region-tag";
import { retreatSpotsLabel } from "@/components/retreats/retreat-page";
import { eventPhotoUrl } from "@/lib/event-photos";
import { spotsLeft as computeSpotsLeft } from "@/lib/event-capacity";
import { publicEventPath } from "@/lib/event-slug";
import { formatEventDateRange } from "@/lib/format-date";
import type { PublicEvent } from "@/lib/public-events";
import { loadRetreatPublicInfo, publicPlaceLine, regionName } from "@/lib/retreats";
import { createAnonClient } from "@/lib/supabase/anon";
import { cn } from "@/lib/utils";
import type { Region } from "@/lib/chapters";

/** "NOV" / "30" in the retreat's own time zone, for a tile with no photo. */
function dateBadge(event: PublicEvent): { month: string; day: string } {
  const date = new Date(event.starts_at);
  return {
    month: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: event.timezone }).format(date).toUpperCase(),
    day: new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone: event.timezone }).format(date),
  };
}

/**
 * Upcoming retreats as photo tiles, up to 3 across, in the same style as
 * the events tiles (components/public-event-tiles.tsx): the photo (or the
 * FTGF emblem and its date) over its region, name, dates, summary, water,
 * lodging and places left. Used by the public list (/retreats) and its
 * embeddable copy (/embed/retreats), where `siteUrl` makes the links
 * absolute and opens them in a new tab, out of the host page. Read as anon:
 * nothing the public pages don't show.
 */
export async function PublicRetreatTiles({
  events,
  regions,
  siteUrl,
}: {
  events: PublicEvent[];
  regions: Region[];
  /** Set for the embed: absolute links that open in a new tab. */
  siteUrl?: string;
}) {
  const anon = createAnonClient();
  const infos = await Promise.all(events.map((e) => loadRetreatPublicInfo(anon, e.id)));
  return (
    // The embed sits in the website's narrower column, so it goes three across sooner.
    <ul className={cn("grid grid-cols-1 gap-4 sm:grid-cols-2", siteUrl ? "md:grid-cols-3" : "lg:grid-cols-3")}>
      {events.map((event, i) => {
        const info = infos[i];
        const spotsLeft = event.capacity == null ? null : (computeSpotsLeft(event.capacity, event.spots_taken) ?? 0);
        const water = info ? publicPlaceLine(info.fishing_name, info.fishing_city, info.fishing_state) : null;
        const lodging = info ? publicPlaceLine(info.lodging_name, info.lodging_city, info.lodging_state) : null;
        const photo = eventPhotoUrl(event.photo_path);
        const badge = dateBadge(event);
        const href = `${siteUrl ?? ""}${publicEventPath(event.slug)}`;
        return (
          <li key={event.id} className="flex">
            <Link
              href={href}
              target={siteUrl ? "_blank" : undefined}
              rel={siteUrl ? "noopener" : undefined}
              className="group flex w-full flex-col overflow-hidden rounded-lg border bg-card text-card-foreground shadow-sm transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              <div className="flex flex-1 flex-col gap-1.5 p-4">
                <RegionTag region={regionName(event.region_id, regions)} className="w-fit" />
                <span className="font-semibold leading-snug group-hover:underline">{event.name}</span>
                <span className="text-sm text-muted-foreground">
                  {formatEventDateRange(event.starts_at, event.ends_at, event.timezone)}
                </span>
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
  );
}
