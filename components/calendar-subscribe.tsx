"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

export type CalendarFeedLink = { label: string; url: string; googleUrl: string };

/**
 * "Add to your calendar": the events feeds (lib/calendar-feed.ts), each
 * with Google Calendar's add link and the plain address for other apps
 * (Apple Calendar, Outlook: "subscribe" or "add from URL").
 */
export function CalendarSubscribe({ feeds }: { feeds: CalendarFeedLink[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
      setTimeout(() => setCopied((c) => (c === url ? null : c)), 2000);
    } catch {
      // No clipboard (not a secure context): the address is shown to select by hand.
    }
  };
  return (
    <section className="flex flex-col gap-3 border-t pt-6">
      <h2 className="text-lg font-semibold">Add our events to your calendar</h2>
      <p className="text-sm text-muted-foreground">
        Subscribe and new events show up on their own. Google Calendar checks for changes every several hours. For Apple
        Calendar or Outlook, copy the link and add it as a subscribed calendar (&quot;From URL&quot; / &quot;From
        Internet&quot;).
      </p>
      <ul className="flex flex-col gap-2">
        {feeds.map((f) => (
          <li key={f.url} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-40 font-medium">{f.label}</span>
            <Button asChild size="sm" variant="outline">
              <a href={f.googleUrl} target="_blank" rel="noopener noreferrer">
                Add to Google Calendar
              </a>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => copy(f.url)}>
              {copied === f.url ? "Copied" : "Copy link"}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
