"use client";

import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * One block of a member's details (contact, emergency contacts, …): what's
 * on file, and for an admin an Edit button that swaps in its form. Done
 * puts the view back (the form's own Save refreshes it).
 */
export function DetailBlock({
  title,
  children,
  editor,
}: {
  title: string;
  /** What's on file. */
  children: ReactNode;
  /** Its form; omitted where they can only look (chapter leads). */
  editor?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <section className="flex flex-col gap-2 border-t pt-4 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">{title}</h3>
        {editor && (
          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setEditing((e) => !e)}>
            {editing ? "Done" : "Edit"}
          </Button>
        )}
      </div>
      {editing ? editor : children}
    </section>
  );
}
