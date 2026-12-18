"use client";

import { useState } from "react";

import { eventsEmbedCode, eventsEmbedUrl, retreatsEmbedUrl } from "@/lib/events-embed";
import { Button } from "@/components/ui/button";

/**
 * Marketing → "Embed the events list": the code for a WordPress Custom
 * HTML block that shows the public events list (with photos) on the
 * website, kept up to date by itself. Optionally one chapter only, and with
 * or without the chapter buttons.
 */
export function EventsEmbedCode({ siteUrl, chapters }: { siteUrl: string; chapters: string[] }) {
  const [chapter, setChapter] = useState("");
  const [filters, setFilters] = useState(true);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const url = eventsEmbedUrl(siteUrl, { chapter: chapter || null, filters: chapter ? false : filters });
  const code = eventsEmbedCode(siteUrl, url);

  const copy = async (what: "code" | "link") => {
    await navigator.clipboard.writeText(what === "code" ? code : url);
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  };

  return (
    <details className="rounded-lg border p-4 [&_summary]:cursor-pointer">
      <summary className="font-semibold">Embed the events list on the website</summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">
          In WordPress, add a <strong>Custom HTML</strong> block where the list should go and paste this code. It
          shows the upcoming public events as photo tiles, updates by itself, and opens an event&apos;s page in a new
          tab. Add photos from each event&apos;s roster page (Event photo).
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            Show
            <select
              value={chapter}
              onChange={(e) => setChapter(e.target.value)}
              className="rounded-md border bg-background px-2 py-1"
            >
              <option value="">All chapters</option>
              {chapters.map((c) => (
                <option key={c} value={c}>
                  {c} only
                </option>
              ))}
            </select>
          </label>
          {!chapter && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={filters} onChange={(e) => setFilters(e.target.checked)} />
              Chapter buttons above the list
            </label>
          )}
        </div>
        <textarea
          readOnly
          value={code}
          rows={8}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full rounded-md border bg-muted/40 p-2 font-mono text-xs"
          aria-label="Embed code"
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => copy("code")}>
            {copied === "code" ? "Copied" : "Copy embed code"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => copy("link")}>
            {copied === "link" ? "Copied" : "Copy link only"}
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <a href={url} target="_blank" rel="noopener">
              Preview
            </a>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          &ldquo;Copy link only&rdquo; is for page builders with their own embed/iframe block: paste the link there and
          give it a tall height. The code above sizes itself to fit.
        </p>
      </div>
    </details>
  );
}

/**
 * Marketing → "Embed the retreats list": the same for the upcoming retreats
 * (app/embed/retreats), optionally one region only, with or without the
 * region buttons.
 */
export function RetreatsEmbedCode({ siteUrl, regions }: { siteUrl: string; regions: { id: number; name: string }[] }) {
  const [region, setRegion] = useState("");
  const [filters, setFilters] = useState(true);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const url = retreatsEmbedUrl(siteUrl, { region: region || null, filters: region ? false : filters });
  const code = eventsEmbedCode(siteUrl, url, "Upcoming Fishing the Good Fight retreats");

  const copy = async (what: "code" | "link") => {
    await navigator.clipboard.writeText(what === "code" ? code : url);
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  };

  return (
    <details className="rounded-lg border p-4 [&_summary]:cursor-pointer">
      <summary className="font-semibold">Embed the retreats list on the website</summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">
          In WordPress, add a <strong>Custom HTML</strong> block where the list should go and paste this code. It
          shows the upcoming published retreats as photo tiles, three across, in the same style as the events list. It
          updates by itself and opens a retreat&apos;s page (details and registration) in a new tab.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2">
            Show
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="rounded-md border bg-background px-2 py-1"
            >
              <option value="">All regions</option>
              {regions.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.name} only
                </option>
              ))}
            </select>
          </label>
          {!region && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={filters} onChange={(e) => setFilters(e.target.checked)} />
              Region buttons above the list
            </label>
          )}
        </div>
        <textarea
          readOnly
          value={code}
          rows={8}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full rounded-md border bg-muted/40 p-2 font-mono text-xs"
          aria-label="Retreats embed code"
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => copy("code")}>
            {copied === "code" ? "Copied" : "Copy embed code"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => copy("link")}>
            {copied === "link" ? "Copied" : "Copy link only"}
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <a href={url} target="_blank" rel="noopener">
              Preview
            </a>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          The tiles go three across when the space on the page is about 1,000 pixels wide or more (two on a narrower
          column, one on a phone), the same as the events list. Region buttons only show when there are retreats in
          more than one region.
        </p>
      </div>
    </details>
  );
}
