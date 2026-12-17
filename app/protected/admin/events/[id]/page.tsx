import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadEventAdminAccess } from "@/lib/admin/require-admin";
import { loadEventRoster } from "@/lib/admin/roster";
import { countSignupsCancelledWithEvent } from "@/lib/admin/event-roles";
import { formatDateInZone, formatEventDateRange } from "@/lib/format-date";
import { EventRoster } from "@/components/admin/event-roster";
import { RetreatAdminNav } from "@/components/admin/retreat-admin-nav";
import { DeleteEventSection } from "@/components/admin/delete-event-section";
import { eventsWithRegistrations } from "@/lib/admin/event-delete";
import { publicEventPath } from "@/lib/event-slug";
import { getSiteUrl } from "@/lib/site-url";
import { selfCheckInPath } from "@/lib/self-checkin-token";
import { selfCheckinWindowLabel } from "@/lib/self-checkin";
import { walkupEmailFixable } from "@/lib/walkup-email-fix";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadHealthMarkers, loadHealthStatus } from "@/lib/health-access";
import { loadLatestPracticalChecks } from "@/lib/admin/practical-checks";
import { loadChapters } from "@/lib/chapters";
import { EventPhotoPanel } from "@/components/admin/event-photo-panel";
import { EventGuestsRoster } from "@/components/admin/event-guests-roster";
import { eventPhotoUrl } from "@/lib/event-photos";

// Room for an email sent from the roster to go out in the background of
// the request that queued it (lib/actions/bulk-email.ts).
export const maxDuration = 300;
import { loadLeadAccount } from "@/lib/admin/lead-account";

async function AdminEventLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const eventId = Number(id);
  if (!Number.isFinite(eventId)) {
    notFound();
  }

  const supabase = await createClient();
  // Health: status (outstanding / answered at check-in) for every manager;
  // markers only for someone who passes the health check, and loading them
  // writes one roster_view entry to the health access log.
  const [data, access, registered, healthStatus, healthMarkers, chapters, unregistered] = await Promise.all([
    loadEventRoster(supabase, eventId),
    loadEventAdminAccess(supabase),
    eventsWithRegistrations(supabase, [eventId]),
    loadHealthStatus(supabase, eventId),
    loadHealthMarkers(supabase, eventId),
    loadChapters(supabase),
    // Confirmed volunteers here who haven't completed volunteer registration.
    supabase.rpc("event_unregistered_volunteer_ids", { p_event_id: eventId }),
  ]);
  if (!data) {
    notFound();
  }
  const { event, roster, waitlist, waiver, dietary, volunteerRoles, volunteerRoster, guests } = data;
  // Practical instruction checks for instructor shifts at an event that
  // requires health history — shown to admins and chapter leads (the people
  // who can record one; RLS returns only what they may see).
  const showPracticalChecks =
    event.requires_health_history && (access?.role === "admin" || access?.role === "chapter_lead");
  const practicalChecks = showPracticalChecks
    ? await loadLatestPracticalChecks(
        supabase,
        volunteerRoster.filter((v) => v.instructorShift).map((v) => v.userId),
      )
    : null;
  // Cancelling and restoring are for admins and this chapter's own lead(s),
  // not for someone who only leads this event (events_cancel_guard enforces it).
  // The assigned lead is read by id with the service role — the layout has
  // already checked can_manage_event, and a chapter or event lead can't
  // otherwise read the profile of someone who isn't on the roster.
  const [{ data: canCancel }, leadAccount, { data: autoAssigned }, { data: kindRow }] = await Promise.all([
    supabase.rpc("can_manage_any_chapter", {
      p_chapters: [event.chapter, ...(event.co_chapters ?? [])].filter(Boolean),
    }),
    loadLeadAccount(event.lead_user_id).catch(() => null),
    // Whether the current lead got here through assign_lead_events (their
    // account arrived after the event named their email).
    supabase
      .from("event_lead_auto_assignments")
      .select("user_id, assigned_at")
      .eq("event_id", eventId)
      .order("assigned_at", { ascending: false })
      .limit(1),
    supabase.from("events").select("kind, photo_path").eq("id", eventId).maybeSingle(),
  ]);
  // Walk-up accounts never signed in to: "Edit details" can fix their email.
  // Read with the service role (auth.users); the layout has already checked
  // can_manage_event.
  const emailFixable = await (async () => walkupEmailFixable(createAdminClient(), roster.map((p) => p.userId)))().catch(
    (err) => {
      console.error(`[fix-email] event ${eventId}: loading fixable emails failed:`, err);
      return new Set<string>();
    },
  );
  const autoAssignment = (autoAssigned ?? []).find((a) => a.user_id === event.lead_user_id);
  const offeredCount = waitlist.filter((w) => w.status === "offered").length;
  // Only needed for the restore dialog — shifts don't come back on restore.
  const volunteersCancelledWithEvent =
    event.status === "cancelled"
      ? await countSignupsCancelledWithEvent(supabase, event.id, event.cancelled_at)
      : 0;

  return (
    <>
      {kindRow?.kind === "retreat" && (
        <div className="mb-4">
          <RetreatAdminNav eventId={event.id} current="roster" />
        </div>
      )}
      <EventRoster
        eventId={event.id}
        eventCard={{
          id: event.id,
          name: event.name,
          chapter: event.chapter,
          location: event.location,
          description: event.description,
          occurrenceNote: event.occurrence_note,
          dateRange: formatEventDateRange(event.starts_at, event.ends_at, event.timezone),
          capacity: event.capacity,
          // Open offers hold a spot, so count them as taken on the card.
          spots_taken: (event.spots_taken ?? 0) + offeredCount,
        }}
        timing={{ startsAt: event.starts_at, endsAt: event.ends_at, timeZone: event.timezone }}
        virtualLink={event.virtual_link}
        virtualAccessNotes={event.virtual_access_notes}
        status={event.status}
        cancellationReason={event.cancellation_reason}
        initialRoster={roster}
        initialWaitlist={waitlist}
        waiver={waiver}
        dietary={dietary}
        registrationSectionIds={event.registration_sections ?? []}
        volunteerRoles={volunteerRoles}
        initialVolunteerRoster={volunteerRoster}
        seriesId={event.series_id}
        volunteersCancelledWithEvent={volunteersCancelledWithEvent}
        canSaveAsTemplate={access?.isAdmin ?? false}
        canRemovePaperWaiver={access?.isAdmin ?? false}
        canCancel={Boolean(canCancel)}
        lead={{
          assignedName: event.lead_user_id ? (leadAccount?.name ?? "An account") : null,
          contactName: (event.lead_name ?? "").trim() || (event.lead_email ?? "").trim(),
          autoAssignedOn:
            event.lead_user_id && autoAssignment
              ? formatDateInZone(autoAssignment.assigned_at as string, event.timezone)
              : null,
        }}
        chapters={chapters}
        unregisteredVolunteerIds={(unregistered.data ?? []) as string[]}
        practicalChecks={
          practicalChecks
            ? Object.fromEntries(
                Object.entries(practicalChecks).map(([userId, c]) => [
                  userId,
                  { outcome: c.outcome, checked_on: c.checked_on, assessor_name: c.assessor_name },
                ]),
              )
            : null
        }
        health={{
          status: Object.fromEntries(healthStatus),
          markers: healthMarkers ? Object.fromEntries(healthMarkers) : null,
        }}
        emailFixableUserIds={[...emailFixable]}
        selfCheckIn={
          kindRow?.kind === "retreat"
            ? null
            : {
                url: `${getSiteUrl()}${selfCheckInPath(event.id)}`,
                windowLabel: selfCheckinWindowLabel({
                  startsAt: event.starts_at,
                  endsAt: event.ends_at,
                  timeZone: event.timezone,
                }),
              }
        }
        share={{
          url: `${getSiteUrl()}${publicEventPath(event.slug)}`,
          slug: event.slug,
          published: Boolean(event.is_published),
        }}
      />
      {kindRow?.kind !== "retreat" && (
        <EventGuestsRoster
          guests={guests}
          registrationSectionIds={event.registration_sections ?? []}
          allowPlusOne={event.allow_plus_one}
        />
      )}
      {/* A retreat's photo is on its details page, with the rest of its public page. */}
      {kindRow?.kind !== "retreat" && (
        <EventPhotoPanel
          eventId={event.id}
          photoUrl={eventPhotoUrl(kindRow?.photo_path as string | null | undefined)}
          inSeries={Boolean(event.series_id)}
        />
      )}
      {/* Set apart below everything else, so it can't be hit by accident. */}
      <DeleteEventSection
        eventId={event.id}
        eventName={event.name}
        seriesId={event.series_id}
        canDelete={!registered.has(event.id)}
        canCancel={Boolean(canCancel)}
        isCancelled={event.status === "cancelled"}
      />
    </>
  );
}

export default function AdminEventPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <div className="flex-1 w-full flex flex-col gap-8 max-w-2xl">
      <div>
        <h1 className="font-bold text-2xl mb-1">Event roster</h1>
        <p className="text-sm text-muted-foreground">
          Check people in, add walk-ups, manage the waitlist, and print a roster.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <AdminEventLoader params={params} />
      </Suspense>
    </div>
  );
}
