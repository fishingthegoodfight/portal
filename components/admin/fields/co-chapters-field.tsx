"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { isVirtualChapter, type Chapter } from "@/lib/chapters";

/**
 * Joint-hosted: the other chapters hosting this event with its own chapter
 * (events.co_chapters). The event shows on each of their events lists and
 * their leads can manage it too. The home chapter (the dropdown above)
 * still decides the time zone and the waiver. Any active chapter can be
 * picked — a lead can invite a chapter they don't lead. Hidden for a
 * virtual event (it's already on every list).
 */
export function CoChaptersField({
  idPrefix,
  home,
  value,
  onChange,
  chapters,
}: {
  idPrefix: string;
  /** The home chapter (events.chapter). */
  home: string;
  value: string[];
  onChange: (value: string[]) => void;
  /** Every chapter (loadChapters): active ones are offered, plus any
   * inactive one already on the event. */
  chapters: Chapter[];
}) {
  if (!home || isVirtualChapter(home)) return null;
  const options = chapters.filter((c) => c.name !== home && (c.active || value.includes(c.name)));
  if (options.length === 0) return null;
  const toggle = (name: string, checked: boolean) =>
    onChange(checked ? [...value.filter((v) => v !== name), name] : value.filter((v) => v !== name));
  return (
    <fieldset className="grid gap-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">
        Joint-hosted with <span className="font-normal text-muted-foreground">(optional)</span>
      </legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((c) => {
          const id = `${idPrefix}_co_chapter_${c.id}`;
          return (
            <label key={c.name} htmlFor={id} className="flex items-center gap-2 text-sm">
              <Checkbox
                id={id}
                checked={value.includes(c.name)}
                onCheckedChange={(checked) => toggle(c.name, checked === true)}
              />
              {c.name}
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        The event shows on each of these chapters&apos; events lists too, and their chapter leads
        can manage it. {home} stays the home chapter (time zone and waiver).
      </p>
    </fieldset>
  );
}
