import Link from "next/link";

import { cn } from "@/lib/utils";

/** How many events an events list shows at first, and how many more each
 * "Show more" adds (the public /events page and the signed-in Events page). */
export const EVENTS_PAGE_SIZE = 10;

/** The `?show=` count from the URL, never less than one page. */
export function showLimit(show: string | undefined, pageSize = EVENTS_PAGE_SIZE): number {
  return Math.max(pageSize, Number.parseInt(show ?? "", 10) || pageSize);
}

/** Consecutive events grouped under "November 2026"-style headings, each
 * month in the event's own time zone. Expects events in date order. */
export function groupByMonth<T extends { starts_at: string; timezone: string }>(
  events: T[],
): { label: string; events: T[] }[] {
  const months: { label: string; events: T[] }[] = [];
  for (const event of events) {
    const label = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: event.timezone }).format(
      new Date(event.starts_at),
    );
    const last = months.at(-1);
    if (last?.label === label) last.events.push(event);
    else months.push({ label, events: [event] });
  }
  return months;
}

export function MonthHeading({ label, className }: { label: string; className?: string }) {
  return (
    <h2 className={cn("text-sm font-semibold uppercase tracking-wide text-muted-foreground", className)}>{label}</h2>
  );
}

/** "Show 10 more" under a list cut to `shown` of `total`; nothing once
 * everything is showing. `href` is the same list with a larger `show`. */
export function ShowMoreEvents({
  href,
  shown,
  total,
  pageSize = EVENTS_PAGE_SIZE,
  noun = "events",
}: {
  href: string;
  shown: number;
  total: number;
  pageSize?: number;
  noun?: string;
}) {
  if (shown >= total) return null;
  return (
    <div className="flex flex-col items-center gap-1">
      <Link href={href} scroll={false} className="rounded-md border px-4 py-2 text-sm font-medium hover:bg-accent">
        Show {Math.min(pageSize, total - shown)} more
      </Link>
      <span className="text-xs text-muted-foreground">
        Showing {shown} of {total} upcoming {noun}
      </span>
    </div>
  );
}
