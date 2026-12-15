"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { searchPeopleForLeadAction, setChapterLeadAction } from "@/lib/actions/roles";
import type { FoundPerson } from "@/lib/people-search";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

export type ChapterLead = { id: string; name: string; email: string; ledChapters: string[] };

/**
 * Members → Team & access: each chapter's leads, for the yearly change of
 * leadership. Add a lead finds anyone by name, email or phone and makes them
 * a lead of that chapter; Remove takes that one chapter off them (their
 * last one makes them a participant again, ending their access). Other
 * chapters they lead are left alone.
 */
export function ChapterLeads({ chapters, leads }: { chapters: string[]; leads: ChapterLead[] }) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle>Chapter leads</CardTitle>
        <p className="text-sm text-muted-foreground">
          Each chapter&apos;s leadership team. A lead sees the chapter on Members (with each member&apos;s page),
          manages its events, and can be sent its weekly outreach email. When the team changes, add the new people
          and remove the ones stepping down: access starts and ends right away.
        </p>
      </CardHeader>
      <CardContent className="flex flex-col divide-y">
        {chapters.map((chapter) => (
          <ChapterRow key={chapter} chapter={chapter} leads={leads.filter((l) => l.ledChapters.includes(chapter))} />
        ))}
      </CardContent>
    </Card>
  );
}

function ChapterRow({ chapter, leads }: { chapter: string; leads: ChapterLead[] }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (userId: string, lead: boolean) => {
    setBusy(true);
    setError(null);
    const result = await setChapterLeadAction(userId, chapter, lead);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setConfirming(null);
    setAdding(false);
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2 py-3 text-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{chapter}</span>
        {!adding && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            Add a lead
          </Button>
        )}
      </div>
      {leads.length === 0 ? (
        <p className="text-muted-foreground">No leads yet.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {leads.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={`/protected/admin/people/${l.id}`} className="hover:underline">
                {l.name || l.email}
              </Link>
              {l.ledChapters.length > 1 && (
                <span className="text-muted-foreground">
                  also {l.ledChapters.filter((c) => c !== chapter).join(", ")}
                </span>
              )}
              {confirming === l.id ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {l.ledChapters.length > 1
                      ? `Stop them leading ${chapter}?`
                      : "Remove them as a lead? They go back to a participant and lose leader access."}
                  </span>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => change(l.id, false)}>
                    {busy ? "Removing..." : "Remove"}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>
                    Cancel
                  </Button>
                </span>
              ) : (
                <button
                  type="button"
                  className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  onClick={() => setConfirming(l.id)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <AddLead
          chapter={chapter}
          busy={busy}
          onPick={(id) => change(id, true)}
          onCancel={() => {
            setAdding(false);
            setError(null);
          }}
        />
      )}
      {error && <p className="text-red-500">{error}</p>}
    </div>
  );
}

function AddLead({
  chapter,
  busy,
  onPick,
  onCancel,
}: {
  chapter: string;
  busy: boolean;
  onPick: (userId: string) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ query: string; people: FoundPerson[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trimmed = query.trim();

  useEffect(() => {
    if (trimmed.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await searchPeopleForLeadAction(trimmed);
      if (cancelled) return;
      setError(result.ok ? null : result.error);
      setResults({ query: trimmed, people: result.ok ? result.people : [] });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed]);

  const shown = trimmed.length >= 2 && results?.query === trimmed ? results.people : null;
  const why = (p: FoundPerson) =>
    p.role === "admin"
      ? "Admin: already sees every chapter"
      : p.accessRemoved
        ? "Access removed"
        : p.role === "chapter_lead" && p.ledChapters.includes(chapter)
          ? "Already a lead here"
          : null;

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          autoComplete="off"
          aria-label={`Find someone to lead ${chapter}`}
          placeholder="Name, email or phone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {error && <p className="text-red-500">{error}</p>}
      {shown &&
        (shown.length === 0 ? (
          <p className="text-muted-foreground">
            No matching people. They need an account first: use Add a person at the top of Members.
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {shown.map((p) => {
              const blocked = why(p);
              return (
                <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
                    <span className="font-medium">{p.name}</span>
                    <span className="text-muted-foreground">
                      {[p.email, p.chapter && `Home chapter: ${p.chapter}`].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {blocked ? (
                    <span className="shrink-0 text-muted-foreground">{blocked}</span>
                  ) : (
                    <Button size="sm" disabled={busy} onClick={() => onPick(p.id)} className="shrink-0">
                      Make lead
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ))}
    </div>
  );
}
