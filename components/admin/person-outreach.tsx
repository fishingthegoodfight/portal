"use client";

import { useState } from "react";

import { agoLabel, outcomeLabel, TOUCH_TYPE_LABELS, type TouchType } from "@/lib/members";
import { formatCertDate } from "@/lib/certifications";
import { LogOutreachForm } from "@/components/log-outreach-form";
import { Button } from "@/components/ui/button";
import { ShowMoreList } from "@/components/person/show-more";

export type OutreachEntry = {
  id: number;
  on: string;
  type: string;
  by: string;
  note: string | null;
  outcome: string | null;
};

/** A member's outreach: Log outreach, then the latest few logged, newest
 * first, with the rest behind "Show all". Logged outreach can't be edited
 * or deleted. Admins and chapter leads alike. */
export function PersonOutreach({
  memberId,
  today,
  entries,
}: {
  memberId: string;
  today: string;
  entries: OutreachEntry[];
}) {
  const [logging, setLogging] = useState(false);
  return (
    <div className="flex flex-col gap-3 text-sm">
      {logging ? (
        <LogOutreachForm memberId={memberId} today={today} onDone={() => setLogging(false)} />
      ) : (
        <Button size="sm" variant="outline" className="w-fit" onClick={() => setLogging(true)}>
          Log outreach
        </Button>
      )}
      {entries.length === 0 ? (
        <p className="text-muted-foreground">No outreach logged yet.</p>
      ) : (
        <ShowMoreList
          initial={3}
          className="flex flex-col divide-y"
          items={entries.map((e) => (
            <li key={e.id} className="py-2">
              <span className="font-medium">{formatCertDate(e.on)}</span>
              <span className="text-muted-foreground">
                {" "}
                ({agoLabel(e.on, today)}) · {TOUCH_TYPE_LABELS[e.type as TouchType] ?? e.type}
                {outcomeLabel(e.type, e.outcome) ? `, ${outcomeLabel(e.type, e.outcome)}` : ""} · {e.by}
              </span>
              {e.note && <span className="block whitespace-pre-line">{e.note}</span>}
            </li>
          ))}
        />
      )}
    </div>
  );
}
