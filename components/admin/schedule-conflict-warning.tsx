"use client";

import { useEffect, useState } from "react";

import {
  findScheduleConflictsAction,
  type ScheduleConflict,
  type ScheduleConflictInput,
} from "@/lib/actions/schedule-conflicts";

/**
 * "Heads up: this is close to another event" — same region or online,
 * overlapping or within two hours (lib/actions/schedule-conflicts.ts).
 * Checks again shortly after the date, time or chapters change. A warning
 * only; saving is never blocked.
 */
export function ScheduleConflictWarning(props: ScheduleConflictInput) {
  const { chapter, timezone, time, endTime, excludeEventId } = props;
  // Stable keys for the arrays, so a re-render with equal values doesn't re-check.
  const coKey = props.coChapters.join("|");
  const datesKey = props.dates.join("|");
  const queryKey = JSON.stringify([chapter, coKey, datesKey, time, endTime, timezone, excludeEventId ?? null]);
  const complete = Boolean(chapter && time && timezone && datesKey);
  // The last answer, with the question it answers: anything shown always
  // matches the form as it is now.
  const [result, setResult] = useState<{ key: string; conflicts: ScheduleConflict[] }>({ key: "", conflicts: [] });

  useEffect(() => {
    if (!complete) return;
    let stale = false;
    const timer = setTimeout(async () => {
      let conflicts: ScheduleConflict[] = [];
      try {
        const answer = await findScheduleConflictsAction({
          chapter,
          coChapters: coKey ? coKey.split("|") : [],
          dates: datesKey.split("|"),
          time,
          endTime,
          timezone,
          excludeEventId,
        });
        if (answer.ok) conflicts = answer.conflicts;
      } catch {
        // A failed check shows nothing — it's only a warning.
      }
      if (!stale) setResult({ key: queryKey, conflicts });
    }, 500);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [complete, queryKey, chapter, coKey, datesKey, time, endTime, timezone, excludeEventId]);

  const conflicts = complete && result.key === queryKey ? result.conflicts : [];
  if (conflicts.length === 0) return null;
  return (
    <div
      role="status"
      className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
    >
      <p className="font-medium">Heads up: {conflicts.length === 1 ? "another event is" : "other events are"} close to this time</p>
      <ul className="mt-1 list-disc pl-5">
        {conflicts.map((c) => (
          <li key={c.id}>
            <span className="font-medium">{c.name}</span>{" "}
            ({c.where}) · {c.when}
            {c.overlaps ? " · overlaps" : " · within 2 hours"}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-xs">
        Same region or online. You can still save — this is only a warning.
      </p>
    </div>
  );
}
