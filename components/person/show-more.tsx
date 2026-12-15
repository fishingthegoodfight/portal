"use client";

import { useState, type ReactNode } from "react";

/** A list that shows its first few items, with "Show all N" for the rest. */
export function ShowMoreList({
  items,
  initial = 5,
  className,
}: {
  items: ReactNode[];
  initial?: number;
  className?: string;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, initial);
  return (
    <div className="flex flex-col gap-1">
      <ul className={className}>{shown}</ul>
      {items.length > initial && (
        <button
          type="button"
          onClick={() => setAll((a) => !a)}
          className="w-fit text-sm font-medium underline-offset-4 hover:underline"
        >
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
}
