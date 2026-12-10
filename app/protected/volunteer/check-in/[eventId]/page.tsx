import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadChapters } from "@/lib/chapters";
import { formatEventDateRange } from "@/lib/format-date";
import { isCheckInOpen } from "@/lib/event-timing";
import { selfCheckInToken } from "@/lib/self-checkin-token";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { VolunteerCheckin, type CheckinGuest } from "@/components/volunteer-checkin";

type Params = Promise<{ eventId: string }>;

const BACK = (
  <Link href="/protected/volunteer" className="w-fit text-sm underline underline-offset-4">
    Back to volunteering
  </Link>
);

async function CheckinLoader({ params }: { params: Params }) {
  const { eventId: raw } = await params;
  const eventId = Number(raw);
  if (!Number.isInteger(eventId)) notFound();
  await connection(); // whether check-in is open is about now, not build time

  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  if (authError || !claims?.claims) redirect(`/auth/login?next=/protected/volunteer/check-in/${eventId}`);

  // The gate: a confirmed volunteer here during the check-in window (or
  // whoever manages the event). Nothing about the event is read before it.
  const { data: allowed } = await supabase.rpc("can_volunteer_check_in", { p_event_id: eventId });
  if (!allowed) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-base">
          Guest check-in opens on event day, for the event&apos;s confirmed volunteers: from 3 hours before it starts
          until 3 hours after it ends.
        </p>
        {BACK}
      </div>
    );
  }

  // Past the gate, so the event's own details are read with the service
  // role (a volunteer can't read an unpublished event's row).
  const admin = createAdminClient();
  const [{ data: event }, { data: rows, error }] = await Promise.all([
    admin
      .from("events")
      .select("id, name, chapter, kind, status, starts_at, ends_at, timezone, registration_sections")
      .eq("id", eventId)
      .maybeSingle(),
    supabase.rpc("volunteer_checkin_roster", { p_event_id: eventId }),
  ]);
  if (!event) notFound();
  if (error) return <p className="text-sm text-red-500">Couldn&apos;t load the guest list: {error.message}</p>;

  const timing = {
    startsAt: event.starts_at as string,
    endsAt: (event.ends_at as string | null) ?? null,
    timeZone: event.timezone as string,
  };
  const guests: CheckinGuest[] = (
    (rows ?? []) as {
      rsvp_id: number;
      first_name: string | null;
      last_name: string | null;
      phone: string | null;
      checked_in_at: string | null;
      waiver_on_file: boolean;
    }[]
  ).map((r) => ({
    rsvpId: r.rsvp_id,
    firstName: r.first_name ?? "",
    lastName: r.last_name ?? "",
    phone: r.phone ?? "",
    checkedInAt: r.checked_in_at,
    waiverOnFile: r.waiver_on_file,
  }));

  // Walk-ups go through the QR code's own form, so only when it works:
  // not at a retreat, and only in the check-in window (a lead looking
  // outside it sees the list alone).
  const walkupOpen =
    event.kind !== "retreat" && event.status === "scheduled" && isCheckInOpen(new Date().toISOString(), timing);

  return (
    <div className="flex flex-col gap-4">
      <CardHeader className="p-0">
        <CardTitle className="text-2xl">Guest check-in</CardTitle>
        <CardDescription>
          {event.name as string} · {formatEventDateRange(timing.startsAt, timing.endsAt, timing.timeZone)}
        </CardDescription>
      </CardHeader>
      <VolunteerCheckin
        guests={guests}
        timeZone={timing.timeZone}
        walkup={
          walkupOpen
            ? {
                token: selfCheckInToken(eventId),
                eventName: event.name as string,
                eventChapter: (event.chapter as string | null) ?? null,
                registrationSectionIds: (event.registration_sections as string[] | null) ?? [],
                chapters: await loadChapters(admin),
              }
            : null
        }
      />
      {BACK}
    </div>
  );
}

/**
 * Guest check-in for an event's volunteers, on event day: the guest list
 * (name, phone, waiver), check in or undo, and walk-ups. The gate and the
 * list are database functions (can_volunteer_check_in,
 * volunteer_checkin_roster, volunteer_set_checked_in).
 */
export default function VolunteerCheckinPage({ params }: { params: Params }) {
  return (
    <div className="flex w-full max-w-2xl flex-col gap-6">
      <Card>
        <CardContent className="pt-6">
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
            <CheckinLoader params={params} />
          </Suspense>
        </CardContent>
      </Card>
    </div>
  );
}
