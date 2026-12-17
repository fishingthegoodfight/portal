import { redirect } from "next/navigation";
import { Suspense } from "react";
import Link from "next/link";
import { CheckCircle2, XCircle } from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import { Button } from "@/components/ui/button";
import { EventCard } from "@/components/event-card";
import { calendarMonth, calendarRange, EventCalendar, EventsViewToggle } from "@/components/event-calendar";
import { EVENTS_PAGE_SIZE, groupByMonth, MonthHeading, ShowMoreEvents, showLimit } from "@/components/event-months";
import { formatEventDateRange, todayInZone } from "@/lib/format-date";
import {
  chapterFilterOptions,
  chapterSelectionLabel,
  chapterSelectionParam,
  loadRegionsAndChapters,
  matchesChapterSelection,
  memberDefaultChapterSelection,
  parseChapterSelection,
  type ChapterFilterOption,
  type ChapterSelection,
} from "@/lib/chapters";
import { ChapterFilterPills, FilterPill, filterHref } from "@/components/filter-pills";
import { loadOpenShiftsForVolunteer, volunteerStanding } from "@/lib/volunteer-signups";
import { loadManagedEventIds } from "@/lib/admin/require-admin";
import { spotsLeft as computeSpotsLeft } from "@/lib/event-capacity";
import { eventsNeedingHealthForm } from "@/lib/health-requirements";
import { HealthFormPrompt } from "@/components/health-form-prompt";
import { eventFilterChapters, regionName } from "@/lib/retreats";

/** Upcoming events of theirs that need a health form they don't have yet —
 * where an RSVP lands them, so the prompt follows straight on from it. */
async function HealthFormPromptLoader() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims) return null;
  const events = await eventsNeedingHealthForm(supabase, data.claims.sub as string);
  return <HealthFormPrompt events={events} next="/protected/events" />;
}

async function ConfirmationBannerLoader({
  searchParams,
}: {
  searchParams: Promise<{ rsvp?: string; event?: string }>;
}) {
  const { rsvp, event } = await searchParams;
  if (!rsvp) return null;

  const cancelled = rsvp === "cancelled";
  const message = cancelled
    ? `RSVP cancelled${event ? ` for ${event}` : ""}.`
    : rsvp === "waitlisted"
      ? `You're waitlisted${event ? ` for ${event}` : ""}.`
      : `You're RSVP'd${event ? ` for ${event}` : ""}.`;

  return (
    <div className="bg-accent text-sm p-3 px-5 rounded-md text-foreground flex gap-3 items-center">
      {cancelled ? <XCircle size={16} strokeWidth={2} /> : <CheckCircle2 size={16} strokeWidth={2} />}
      {message}
    </div>
  );
}

/** List | Calendar, then chapter pills, plus — for approved, registered
 * volunteers only — a "Needs volunteers" toggle that combines with whichever
 * chapters are selected. Each keeps the others. */
function EventsFilterBar({
  selection,
  options,
  showVolunteerFilter,
  needsVolunteers,
  calendar,
}: {
  selection: ChapterSelection;
  options: ChapterFilterOption[];
  showVolunteerFilter: boolean;
  needsVolunteers: boolean;
  calendar: boolean;
}) {
  const kept = {
    chapter: chapterSelectionParam(selection),
    volunteers: needsVolunteers ? "1" : undefined,
  };
  return (
    <div className="flex flex-col gap-2">
      <EventsViewToggle
        view={calendar ? "calendar" : "list"}
        listHref={filterHref("/protected/events", kept)}
        calendarHref={filterHref("/protected/events", { ...kept, view: "calendar" })}
      />
      <ChapterFilterPills
        selection={selection}
        options={options}
        basePath="/protected/events"
        otherParams={{ volunteers: needsVolunteers ? "1" : undefined, view: calendar ? "calendar" : undefined }}
      />
      {showVolunteerFilter && (
        <div>
          <FilterPill
            href={filterHref("/protected/events", {
              chapter: chapterSelectionParam(selection),
              volunteers: needsVolunteers ? undefined : "1",
              view: calendar ? "calendar" : undefined,
            })}
            active={needsVolunteers}
          >
            Needs volunteers
          </FilterPill>
        </div>
      )}
    </div>
  );
}

async function EventsListLoader({
  searchParams,
}: {
  searchParams: Promise<{ chapter?: string; volunteers?: string; show?: string; view?: string; month?: string }>;
}) {
  const { chapter: chapterParam, volunteers: volunteersParam, show, view, month: monthParam } = await searchParams;
  const calendar = view === "calendar";
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();

  if (error || !data?.claims) {
    redirect("/auth/login");
  }

  const userId = data.claims.sub as string;

  const [{ data: profile }, { regions, chapters }] = await Promise.all([
    supabase.from("profiles").select("chapter").eq("id", userId).maybeSingle(),
    loadRegionsAndChapters(supabase),
  ]);
  const filterOptions = chapterFilterOptions(chapters);
  // "Manage" shows on exactly the events this person can manage
  // (can_manage_event) — every event for an admin, their chapters' for a
  // chapter lead, the ones they lead for an event lead.
  const managedEventIds = await loadManagedEventIds(supabase);

  // An explicit `?chapter=` wins; otherwise the member's own chapter plus
  // Virtual (or All if they have no local chapter).
  const selection = parseChapterSelection(
    chapterParam,
    memberDefaultChapterSelection(profile?.chapter, filterOptions),
    filterOptions,
  );

  const { data: events, error: eventsError } = await supabase
    .from("events")
    .select(
      "id, name, chapter, co_chapters, kind, region_id, event_type, starts_at, ends_at, timezone, location, description, occurrence_note, capacity, spots_taken",
    )
    .eq("is_published", true)
    .eq("status", "scheduled")
    .gte("starts_at", new Date().toISOString())
    .order("starts_at", { ascending: true });

  if (eventsError) {
    return <p className="text-sm text-red-500">Couldn&apos;t load events: {eventsError.message}</p>;
  }

  if (!events || events.length === 0) {
    return <p className="text-sm text-muted-foreground">No upcoming events right now — check back soon.</p>;
  }

  const chapterEvents = events.filter((event) =>
    // A retreat shows under every chapter in its region.
    matchesChapterSelection(selection, eventFilterChapters(event, chapters), filterOptions),
  );
  const retreatRegion = (event: (typeof events)[number]) =>
    event.kind === "retreat" ? { region: regionName(event.region_id, regions) } : undefined;

  // Approved, registered volunteers only: events with an open shift in a
  // role they're approved for — the "Needs volunteers" badge and filter.
  const standing = await volunteerStanding(supabase, userId);
  const isVolunteer = standing.approved && standing.registered;
  const openShifts = isVolunteer
    ? await loadOpenShiftsForVolunteer(supabase, userId, {
        eventIds: chapterEvents.map((event) => event.id),
      })
    : [];
  const needsVolunteerIds = new Set(openShifts.map((shift) => shift.event.id));
  const needsVolunteersFilter = isVolunteer && volunteersParam === "1";
  const matchingEvents = needsVolunteersFilter
    ? chapterEvents.filter((event) => needsVolunteerIds.has(event.id))
    : chapterEvents;
  const limit = showLimit(show);
  // The calendar shows every matching event; the list a page at a time.
  const shownEvents = calendar ? matchingEvents : matchingEvents.slice(0, limit);

  // Filter by user_id explicitly: RLS alone isn't enough, because admins have
  // a policy (admin_select_all_rsvps) that lets them read EVERYONE's rows —
  // without this an admin sees other people's RSVPs as their own.
  const { data: rsvps } = await supabase
    .from("rsvps")
    .select("event_id, status")
    .eq("user_id", userId)
    .in(
      "event_id",
      shownEvents.map((event) => event.id),
    );
  // A lapsed offer ('expired') is no longer an active RSVP — treat it as none.
  const rsvpStatusByEvent = new Map(
    (rsvps ?? []).filter((rsvp) => rsvp.status !== "expired").map((rsvp) => [rsvp.event_id, rsvp.status]),
  );

  // Open offers hold a spot but aren't in events.spots_taken, so fold them
  // in — otherwise an event whose last spot is on offer would look open.
  const { data: offeredCounts } = await supabase.rpc("event_offered_counts", {
    p_event_ids: shownEvents.map((event) => event.id),
  });
  const offeredByEvent = new Map(
    ((offeredCounts ?? []) as { event_id: number; offered_count: number }[]).map((row) => [
      row.event_id,
      row.offered_count,
    ]),
  );

  const today = todayInZone("America/Denver");
  const range = calendarRange(shownEvents, today);

  return (
    <div className="flex flex-col gap-4">
      <EventsFilterBar
        selection={selection}
        options={filterOptions}
        showVolunteerFilter={isVolunteer}
        needsVolunteers={needsVolunteersFilter}
        calendar={calendar}
      />

      {calendar ? (
        <EventCalendar
          events={shownEvents.map((event) => {
            const status = rsvpStatusByEvent.get(event.id);
            return {
              id: event.id,
              name: event.name,
              href: event.kind === "retreat" ? `/protected/retreats/${event.id}` : `/protected/events/${event.id}/rsvp`,
              chapter: event.kind === "retreat" ? `${regionName(event.region_id, regions) ?? "Region"} retreat` : event.chapter,
              starts_at: event.starts_at,
              ends_at: event.ends_at,
              timezone: event.timezone,
              going: status === "confirmed",
            };
          })}
          month={calendarMonth(monthParam, range.firstMonth, range.lastMonth)}
          today={today}
          {...range}
          chapterOrder={chapters.map((c) => c.name)}
          monthHref={(month) =>
            filterHref("/protected/events", {
              chapter: chapterSelectionParam(selection),
              volunteers: needsVolunteersFilter ? "1" : undefined,
              view: "calendar",
              month,
            })
          }
        />
      ) : shownEvents.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {needsVolunteersFilter
            ? `No upcoming events for ${chapterSelectionLabel(selection, filterOptions)} need volunteers in your roles right now.`
            : `No upcoming events for ${chapterSelectionLabel(selection, filterOptions)}.`}
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {groupByMonth(shownEvents).map((month) => (
            <section key={month.label} className="flex flex-col gap-4">
              <MonthHeading label={month.label} />
              {month.events.map((event) => {
                const rsvpStatus = rsvpStatusByEvent.get(event.id) ?? null;
                const hasActiveRsvp = rsvpStatus != null && rsvpStatus !== "cancelled";
                const spotsTaken = (event.spots_taken ?? 0) + (offeredByEvent.get(event.id) ?? 0);
                const spotsLeft = computeSpotsLeft(event.capacity, spotsTaken);
                const isFull = spotsLeft != null && spotsLeft <= 0 && !hasActiveRsvp;

                return (
                  <EventCard
                    key={event.id}
                    event={{
                      id: event.id,
                      name: event.name,
                      chapter: event.chapter,
                      co_chapters: event.co_chapters,
                      retreat: retreatRegion(event),
                      location: event.location,
                      description: event.description,
                      occurrenceNote: event.occurrence_note,
                      dateRange: formatEventDateRange(event.starts_at, event.ends_at, event.timezone),
                      capacity: event.capacity,
                      spots_taken: spotsTaken,
                      needsVolunteers: needsVolunteerIds.has(event.id),
                    }}
                    rsvpStatus={rsvpStatus}
                    action={
                      <div className="flex gap-2">
                        {event.kind === "retreat" ? (
                          <Button asChild variant={managedEventIds.has(event.id) ? "outline" : "default"}>
                            <Link href={`/protected/retreats/${event.id}`}>View retreat</Link>
                          </Button>
                        ) : null}
                        {managedEventIds.has(event.id) && (
                          <Button asChild variant="outline">
                            <Link href={`/protected/admin/events/${event.id}`}>Manage</Link>
                          </Button>
                        )}
                        {event.kind === "retreat" ? null : rsvpStatus === "offered" ? (
                          <Button asChild>
                            <Link href={`/protected/events/${event.id}/rsvp`}>Claim your spot</Link>
                          </Button>
                        ) : hasActiveRsvp ? (
                          <Button asChild variant="outline">
                            <Link href={`/protected/events/${event.id}/rsvp`}>View / Change RSVP</Link>
                          </Button>
                        ) : (
                          <Button asChild>
                            <Link href={`/protected/events/${event.id}/rsvp`}>{isFull ? "Join waitlist" : "RSVP"}</Link>
                          </Button>
                        )}
                      </div>
                    }
                  />
                );
              })}
            </section>
          ))}
          <ShowMoreEvents
            href={filterHref("/protected/events", {
              chapter: chapterSelectionParam(selection),
              volunteers: needsVolunteersFilter ? "1" : undefined,
              show: String(limit + EVENTS_PAGE_SIZE),
            })}
            shown={shownEvents.length}
            total={matchingEvents.length}
          />
        </div>
      )}
    </div>
  );
}

export default function EventsPage({
  searchParams,
}: {
  searchParams: Promise<{ rsvp?: string; event?: string; chapter?: string; volunteers?: string; show?: string }>;
}) {
  return (
    <div className="flex-1 w-full flex flex-col gap-8 max-w-2xl">
      <Suspense fallback={null}>
        <ConfirmationBannerLoader searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={null}>
        <HealthFormPromptLoader />
      </Suspense>
      <div>
        <h1 className="font-bold text-2xl mb-1">Upcoming events</h1>
        <p className="text-sm text-muted-foreground">
          Published, upcoming events. RSVP below for the ones you can make.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <EventsListLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
