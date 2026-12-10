"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { volunteerSetCheckedInAction } from "@/lib/actions/volunteer-checkin";
import { SelfCheckinForm } from "@/components/self-checkin-form";
import { RevealPanel } from "@/components/reveal-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatPhoneNumber } from "@/lib/phone";
import type { Chapter } from "@/lib/chapters";

export type CheckinGuest = {
  rsvpId: number;
  firstName: string;
  lastName: string;
  phone: string;
  checkedInAt: string | null;
  waiverOnFile: boolean;
};

/**
 * A volunteer's guest check-in for their event: search the guest list,
 * check people in (or undo), and add walk-ups through the same form as the
 * event's QR code. No walk-ups at a retreat (walkup is null): those are
 * registered and paid for ahead.
 */
export function VolunteerCheckin({
  guests: initialGuests,
  timeZone,
  walkup,
}: {
  guests: CheckinGuest[];
  timeZone: string;
  walkup: {
    token: string;
    eventName: string;
    eventChapter: string | null;
    registrationSectionIds: string[];
    chapters: Chapter[];
  } | null;
}) {
  const router = useRouter();
  const [guests, setGuests] = useState(initialGuests);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addingWalkup, setAddingWalkup] = useState(false);

  // A refresh after a walk-up brings a new list from the server.
  const [lastInitial, setLastInitial] = useState(initialGuests);
  if (lastInitial !== initialGuests) {
    setLastInitial(initialGuests);
    setGuests(initialGuests);
  }

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return guests;
    return guests.filter((g) => [g.firstName, g.lastName, g.phone].join(" ").toLowerCase().includes(q));
  }, [guests, query]);
  const checkedIn = guests.filter((g) => g.checkedInAt).length;

  const toggle = async (guest: CheckinGuest) => {
    setError(null);
    setBusyId(guest.rsvpId);
    const result = await volunteerSetCheckedInAction(guest.rsvpId, !guest.checkedInAt);
    setBusyId(null);
    if (!result.ok) {
      setError(`Couldn't update ${nameOf(guest)}: ${result.error}`);
      return;
    }
    setGuests((prev) => prev.map((g) => (g.rsvpId === guest.rsvpId ? { ...g, checkedInAt: result.checkedInAt } : g)));
  };

  const timeLabel = (iso: string) =>
    new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(iso));

  return (
    <div className="flex flex-col gap-4">
      {walkup && (
        <div className="flex flex-col gap-3 rounded-md border p-3">
          {addingWalkup ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium">Add a walk-up</p>
                <Button type="button" variant="outline" size="sm" onClick={() => setAddingWalkup(false)}>
                  Done
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                Hand them your phone to fill in and sign the waiver, or have them scan the event&apos;s QR code with
                their own.
              </p>
              <SelfCheckinForm
                token={walkup.token}
                eventName={walkup.eventName}
                eventChapter={walkup.eventChapter}
                registrationSectionIds={walkup.registrationSectionIds}
                chapters={walkup.chapters}
                onCheckedIn={() => router.refresh()}
              />
            </>
          ) : (
            <Button type="button" className="h-11" onClick={() => setAddingWalkup(true)}>
              Add a walk-up
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Guests</h2>
          <span className="text-sm text-muted-foreground">
            {checkedIn} of {guests.length} checked in
          </span>
        </div>
        <Input
          type="search"
          placeholder="Search by name or phone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-11"
        />
        {walkup && guests.some((g) => !g.waiverOnFile) && (
          <p className="text-sm text-muted-foreground">
            Waiver not signed? Use Add a walk-up with their email: they sign there and it checks them in.
          </p>
        )}
        {error && (
          <RevealPanel role="alert" revealKey={error} className="text-sm text-red-500">
            {error}
          </RevealPanel>
        )}
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {guests.length === 0 ? "No one is on the guest list yet." : "No guest matches that search."}
          </p>
        ) : (
          <ul>
            {shown.map((g) => (
              <li
                key={g.rsvpId}
                className="flex items-center justify-between gap-3 border-b py-3 last:border-b-0"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="font-medium">{nameOf(g)}</span>
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    {g.phone && (
                      <a href={`tel:${g.phone}`} className="underline-offset-4 hover:underline">
                        {formatPhoneNumber(g.phone)}
                      </a>
                    )}
                    {g.waiverOnFile ? (
                      <Badge variant="outline">Waiver signed</Badge>
                    ) : (
                      <Badge variant="destructive">Waiver not signed</Badge>
                    )}
                  </div>
                </div>
                <Button
                  type="button"
                  variant={g.checkedInAt ? "outline" : "default"}
                  className="h-11 shrink-0"
                  disabled={busyId === g.rsvpId}
                  onClick={() => toggle(g)}
                >
                  {busyId === g.rsvpId
                    ? "Saving..."
                    : g.checkedInAt
                      ? `✓ ${timeLabel(g.checkedInAt)} · Undo`
                      : "Check in"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function nameOf(g: CheckinGuest): string {
  return `${g.firstName} ${g.lastName}`.trim() || "(no name)";
}
