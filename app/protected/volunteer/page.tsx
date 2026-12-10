import { redirect } from "next/navigation";
import { Suspense } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { certIsCurrent, VOLUNTEER_STATUS_LABELS, type VolunteerStatus } from "@/lib/volunteers";
import { certState, formatCertDate, latestCert } from "@/lib/certifications";
import { OwnCertificationUpload } from "@/components/own-certification-upload";
import { formatDateInZone, formatEventDateRange } from "@/lib/format-date";
import { VolunteerShiftsList, type VolunteerShift } from "@/components/volunteer-shifts-list";
import { loadOpenShiftsForVolunteer } from "@/lib/volunteer-signups";
import { isCheckInOpen } from "@/lib/event-timing";
import { eventsNeedingHealthForm } from "@/lib/health-requirements";
import {
  APPLICATION_STATUS_FOR_APPLICANT,
  CLOSED_STATUSES,
  type ApplicationStatus,
} from "@/lib/volunteer-applications";
import { WithdrawApplicationButton } from "@/components/withdraw-application-button";
import { ChapterTag } from "@/components/chapter-tag";
import { ChapterFilterPills } from "@/components/filter-pills";
import {
  chapterFilterOptions,
  chapterSelectionLabel,
  loadChapters,
  matchesChapterSelection,
  memberDefaultChapterSelection,
  parseChapterSelection,
} from "@/lib/chapters";
import { CONTACT_EMAIL } from "@/lib/contact";

async function VolunteerHomeLoader({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; applied?: string; chapter?: string }>;
}) {
  const { saved, applied, chapter: chapterParam } = await searchParams;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) {
    redirect("/auth/login");
  }
  const userId = data.claims.sub as string;

  const [{ data: volunteer }, { data: profile }] = await Promise.all([
    supabase.from("volunteers").select("*").eq("user_id", userId).maybeSingle(),
    supabase.from("profiles").select("program_interests, chapter").eq("id", userId).maybeSingle(),
  ]);

  // Not on the team yet: their application's status, or a way to apply.
  // (Admin invites still create a volunteers row directly, as before.)
  if (!volunteer) {
    const { data: applications } = await supabase.rpc("my_volunteer_applications");
    const latest = ((applications ?? []) as {
      id: number;
      status: ApplicationStatus;
      submitted_at: string;
      reapplication_allowed: boolean;
    }[])[0];
    const open = latest && !CLOSED_STATUSES.includes(latest.status) ? latest : null;
    // After a decline: no Apply button and nothing about applying again,
    // until an admin chooses "Allow re-application".
    const declinedHold = latest?.status === "declined" && !latest.reapplication_allowed;
    // Nothing to show but a way to apply: go straight to the form.
    if (!open && !declinedHold) redirect("/protected/volunteer/apply");
    return (
      <div className="flex max-w-md flex-col gap-3">
        <h1 className="text-2xl font-bold">Volunteer</h1>
        {applied && open && (
          <p className="rounded-md bg-accent p-3 text-sm">Thanks — your application is in.</p>
        )}
        {declinedHold ? (
          <>
            <p className="text-sm text-muted-foreground">{APPLICATION_STATUS_FOR_APPLICANT.declined}</p>
            <ViewApplicationLink id={latest.id} />
          </>
        ) : (
          open && (
            <>
              <p className="text-sm">
                <span className="font-medium">Your application</span> (sent{" "}
                {formatDateInZone(open.submitted_at, "America/Denver")}):{" "}
                {APPLICATION_STATUS_FOR_APPLICANT[open.status]}
              </p>
              <ViewApplicationLink id={open.id} />
              <WithdrawApplicationButton applicationId={open.id} />
            </>
          )
        )}
      </div>
    );
  }

  const [{ data: approvals }, { data: certs }] = await Promise.all([
    supabase
      .from("volunteer_role_approvals")
      .select("id, role_type:volunteer_role_types(name, requires_cert)")
      .eq("volunteer_id", userId)
      .is("revoked_at", null),
    supabase
      .from("volunteer_certifications")
      .select("id, kind, file_path, issued_on, expires_on")
      .eq("volunteer_id", userId)
      .order("created_at", { ascending: false }),
  ]);

  const approvalRows = (approvals ?? []) as unknown as {
    id: number;
    role_type: { name: string; requires_cert: boolean } | null;
  }[];
  const approvedRoles = approvalRows.map((a) => a.role_type?.name).filter((name): name is string => Boolean(name));

  const wantsRetreats = (profile?.program_interests as string[] | null)?.includes("Retreats") ?? false;
  const certList = (certs ?? []) as {
    id: number;
    kind: string;
    file_path: string | null;
    issued_on: string | null;
    expires_on: string | null;
  }[];
  const hasCurrentCert = certList.some((c) => certIsCurrent(c));
  // Asked of anyone approved for a role that needs one (the role type's
  // "Requires First Aid/CPR/AED"), and of anyone interested in Retreats.
  const certNeeded = wantsRetreats || approvalRows.some((a) => a.role_type?.requires_cert);
  const latest = latestCert(certList);
  const certExpiringSoon = latest != null && certState(latest.expires_on) === "expiring";

  const outstanding: string[] = [];
  // Only for shifts at events that require one (the same rule as for
  // participants) — not for volunteering as such.
  const healthNeeded = (await eventsNeedingHealthForm(supabase, userId)).filter((e) => !e.opensOn);
  if (healthNeeded.length > 0) {
    outstanding.push(
      `Health form — needed for ${healthNeeded.map((e) => e.name).join(", ")}`,
    );
  }
  if (certNeeded && !hasCurrentCert) {
    outstanding.push(
      certList.length > 0
        ? "Certification renewal (First Aid/CPR/AED expired)"
        : "First Aid/CPR/AED certification",
    );
  }
  if (certNeeded && hasCurrentCert && certExpiringSoon && latest?.expires_on) {
    outstanding.push(`First Aid/CPR/AED renewal — yours expires ${formatCertDate(latest.expires_on)}`);
  }

  const status = volunteer.status as VolunteerStatus;

  const { data: signupRows } = await supabase
    .from("volunteer_signups")
    .select(
      "id, opportunity_id, opportunity:volunteer_opportunities(id, role, shift_start, shift_end, event:events(id, name, timezone, starts_at, ends_at, status))",
    )
    .eq("user_id", userId)
    .eq("status", "confirmed");

  // eslint-disable-next-line react-hooks/purity -- Server Component: renders once per request on the server (after awaiting request data), so there's no re-render or hydration to disagree with this timestamp.
  const now = Date.now();
  const shiftsWithStart: (VolunteerShift & { shiftStart: string })[] = [];
  for (const row of (signupRows ?? []) as unknown as {
    opportunity: {
      id: number;
      role: string;
      shift_start: string;
      shift_end: string;
      event: {
        id: number;
        name: string;
        timezone: string;
        starts_at: string;
        ends_at: string | null;
        status: string;
      } | null;
    } | null;
  }[]) {
    const opportunity = row.opportunity;
    if (!opportunity?.event) continue;
    shiftsWithStart.push({
      opportunityId: opportunity.id,
      eventId: opportunity.event.id,
      eventName: opportunity.event.name,
      role: opportunity.role,
      shiftLabel: formatEventDateRange(
        opportunity.shift_start,
        opportunity.shift_end,
        opportunity.event.timezone,
      ),
      shiftStart: opportunity.shift_start,
      // Guest check-in is open to the event's volunteers on event day.
      checkInOpen:
        opportunity.event.status === "scheduled" &&
        isCheckInOpen(new Date(now).toISOString(), {
          startsAt: opportunity.event.starts_at,
          endsAt: opportunity.event.ends_at,
          timeZone: opportunity.event.timezone,
        }),
    });
  }

  // Every open shift across upcoming events in a role they're approved for —
  // empty for anyone not approved (loadOpenShiftsForVolunteer checks).
  // And their retreat volunteering: open surveys, assignments to answer.
  const [allOpenShifts, chapters, { data: retreatSurveys }, { data: retreatAssignments }] = await Promise.all([
    status === "approved" ? loadOpenShiftsForVolunteer(supabase, userId) : [],
    loadChapters(supabase),
    supabase.rpc("my_retreat_volunteer_surveys"),
    supabase.rpc("my_retreat_assignments"),
  ]);
  const surveysToAnswer = ((retreatSurveys ?? []) as { response: unknown }[]).filter((s) => !s.response).length;
  const openSurveys = ((retreatSurveys ?? []) as unknown[]).length;
  const assignmentsList = (retreatAssignments ?? []) as { status: string; event_cancelled: boolean }[];
  const assignmentsToAnswer = assignmentsList.filter((a) => a.status === "sent" && !a.event_cancelled).length;
  // The same chapter pills as the events list: an explicit `?chapter=` wins,
  // otherwise their own chapter plus Virtual (or All with no local chapter).
  const filterOptions = chapterFilterOptions(chapters);
  const selection = parseChapterSelection(
    chapterParam,
    memberDefaultChapterSelection(profile?.chapter, filterOptions),
    filterOptions,
  );
  const openShifts = allOpenShifts.filter((shift) =>
    matchesChapterSelection(selection, shift.event.chapter, filterOptions),
  );

  const upcomingShifts = shiftsWithStart
    .filter((s) => new Date(s.shiftStart).getTime() >= now)
    .sort((a, b) => a.shiftStart.localeCompare(b.shiftStart));
  const pastShifts = shiftsWithStart
    .filter((s) => new Date(s.shiftStart).getTime() < now)
    .sort((a, b) => b.shiftStart.localeCompare(a.shiftStart));

  return (
    <div className="flex flex-col gap-6">
      {saved === "1" && (
        <div className="flex items-center gap-3 rounded-md bg-accent p-3 px-5 text-sm text-foreground">
          <CheckCircle2 size={16} strokeWidth={2} />
          Registration saved — thank you!
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Volunteer</h1>
          <p className="text-sm text-muted-foreground">Your volunteer status with Fishing the Good Fight.</p>
        </div>
        <Badge variant="secondary">{VOLUNTEER_STATUS_LABELS[status] ?? status}</Badge>
      </div>

      {/* Approved from an application (or imported) but never through the
        * registration form yet. */}
      {!volunteer.registered_at && (
        <div className="flex flex-col gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-4 text-sm">
          <p>
            {status === "approved"
              ? "You've been approved — welcome to the volunteer team. The last step is your volunteer registration: a few details, a waiver to sign, and a check of your availability and certifications."
              : "Please complete your volunteer registration."}
          </p>
          <div>
            <Button asChild size="sm">
              <Link href="/protected/volunteer/register">Complete your registration</Link>
            </Button>
          </div>
        </div>
      )}

      {(openSurveys > 0 || assignmentsList.length > 0) && (
        <div
          className={
            surveysToAnswer + assignmentsToAnswer > 0
              ? "flex flex-col gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 p-4 text-sm"
              : "flex flex-col gap-3 rounded-md border p-4 text-sm"
          }
        >
          <p>
            {assignmentsToAnswer > 0
              ? `You have ${assignmentsToAnswer} retreat ${assignmentsToAnswer === 1 ? "assignment" : "assignments"} to confirm or decline.`
              : surveysToAnswer > 0
                ? "Tell us which retreats you can serve on this year."
                : "Your retreat volunteering: your survey answers and assignments."}
          </p>
          <div>
            <Button asChild size="sm" variant={surveysToAnswer + assignmentsToAnswer > 0 ? "default" : "outline"}>
              <Link href="/protected/volunteer/retreats">Retreat volunteering</Link>
            </Button>
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Your shifts</CardTitle>
        </CardHeader>
        <CardContent>
          <VolunteerShiftsList upcoming={upcomingShifts} past={pastShifts} />
        </CardContent>
      </Card>

      {status === "approved" && (
        <Card>
          <CardHeader>
            <CardTitle>Open shifts you can fill</CardTitle>
          </CardHeader>
          <CardContent>
            {!volunteer.registered_at ? (
              <p className="text-sm text-muted-foreground">
                Open shifts in your roles show here once you&apos;ve completed your registration.
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <ChapterFilterPills selection={selection} options={filterOptions} basePath="/protected/volunteer" />
                {openShifts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {allOpenShifts.length === 0
                      ? "No open shifts in your roles right now — check back soon."
                      : `No open shifts in your roles for ${chapterSelectionLabel(selection, filterOptions)} right now.`}
                  </p>
                ) : (
                  <ul>
                    {openShifts.map((shift) => (
                      <li
                        key={shift.opportunityId}
                        className="flex flex-col gap-1 border-b py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex flex-col gap-0.5">
                          <Link
                            href={`/protected/events/${shift.event.id}/rsvp`}
                            className="font-medium underline-offset-4 hover:underline"
                          >
                            {shift.event.name}
                          </Link>
                          <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                            {shift.event.chapter && <ChapterTag chapter={shift.event.chapter} />}
                            <span>
                              {shift.role} ·{" "}
                              {formatEventDateRange(shift.shiftStart, shift.shiftEnd, shift.event.timezone)}
                            </span>
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <span className="text-sm text-muted-foreground">
                            {shift.spotsRemaining} spot{shift.spotsRemaining === 1 ? "" : "s"} left
                          </span>
                          <Button asChild size="sm" variant="outline">
                            <Link href={`/protected/events/${shift.event.id}/rsvp`}>Sign up</Link>
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Approved roles</CardTitle>
        </CardHeader>
        <CardContent>
          {approvedRoles.length === 0 ? (
            <p className="text-sm text-muted-foreground">No roles approved yet.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {/* A role approval only lets someone sign up once their
                * registration itself is approved (lib/volunteer-signups.ts). */}
              {status !== "approved" && (
                <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400">
                  {status === "invited" || status === "registered" ? (
                    <>
                      Your volunteer registration is still under review. You&apos;ll be able to
                      sign up for shifts in these roles once it&apos;s approved.
                    </>
                  ) : (
                    <>
                      Your volunteer status is {VOLUNTEER_STATUS_LABELS[status] ?? status}, so you
                      can&apos;t sign up for shifts right now. Contact{" "}
                      <a
                        href={`mailto:${CONTACT_EMAIL}`}
                        className="underline underline-offset-4"
                      >
                        {CONTACT_EMAIL}
                      </a>{" "}
                      with any questions.
                    </>
                  )}
                </p>
              )}
              <ul className="flex flex-col gap-1 text-sm">
                {approvedRoles.map((name) => (
                  <li key={name}>{name}</li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Outstanding</CardTitle>
        </CardHeader>
        <CardContent>
          {outstanding.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing outstanding.</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm text-amber-600">
              {outstanding.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
          {healthNeeded.length > 0 && (
            <Button asChild size="sm" className="mt-3">
              <Link href="/protected/profile/medical/new?next=/protected/volunteer">
                Complete your health form
              </Link>
            </Button>
          )}
          {certList.length > 0 && (
            <div className="mt-3 flex flex-col gap-1 text-sm text-muted-foreground">
              {certList.map((c) => (
                <p key={c.id}>
                  First Aid/CPR/AED — issued {formatCertDate(c.issued_on)}, expires {formatCertDate(c.expires_on)}
                  {" · "}
                  {certState(c.expires_on) === "expired"
                    ? "expired"
                    : certState(c.expires_on) === "expiring"
                      ? "expiring soon"
                      : "current"}
                  {c.file_path && (
                    <>
                      {" · "}
                      <a
                        href={`/protected/certifications/${c.id}/file`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-4"
                      >
                        View
                      </a>
                    </>
                  )}
                </p>
              ))}
            </div>
          )}
          {(certNeeded || certList.length > 0) && (
            <div className="mt-3">
              <OwnCertificationUpload
                userId={userId}
                label={certList.length > 0 ? "Upload a new certification" : "Upload your First Aid/CPR/AED certification"}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <div>
        <Button asChild variant="outline">
          <Link href="/protected/volunteer/register">Edit your registration</Link>
        </Button>
      </div>
    </div>
  );
}

export default function VolunteerHomePage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; applied?: string; chapter?: string }>;
}) {
  return (
    <div className="flex-1 w-full flex flex-col gap-8 max-w-2xl">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <VolunteerHomeLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

/** To the applicant's own read-only application. */
function ViewApplicationLink({ id }: { id: number }) {
  return (
    <Link href={`/protected/volunteer/application/${id}`} className="w-fit text-sm underline underline-offset-4">
      View your application
    </Link>
  );
}
