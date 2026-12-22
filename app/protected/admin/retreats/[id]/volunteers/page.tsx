import Link from "next/link";
import { loadPhotoUrls } from "@/lib/profile-photos";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { formatEventDateRange } from "@/lib/format-date";
import { loadRegionsAndChapters } from "@/lib/chapters";
import { regionName } from "@/lib/retreats";
import { certIsCurrent } from "@/lib/volunteers";
import {
  briefingsDeclined,
  commitmentsDeclined,
  daysApart,
  LIVE_ASSIGNMENT_STATUSES,
  retreatDateLabel,
  retreatYear,
  SURVEY_EXCLUDED_ROLE_KEYS,
  THERAPIST_ROLE_KEY,
  THERAPIST_TRAINING_LABEL,
  therapistUnconfirmed,
  type AssignmentStatus,
  type SurveyAnswers,
  type SurveyCommitment,
} from "@/lib/retreat-volunteers";
import { loadApprovals, loadApprovedVolunteers, loadProfiles, loadRetreatRoles, personName } from "@/lib/retreat-volunteer-data";
import { RetreatAdminNav } from "@/components/admin/retreat-admin-nav";
import { RegionTag } from "@/components/region-tag";
import { Badge } from "@/components/ui/badge";
import { AssignmentBoard, type BoardPerson } from "@/components/admin/retreat-volunteer-assign";
import { SendAssignmentsButton } from "@/components/admin/retreat-volunteer-surveys";

type Retreat = {
  id: number;
  name: string;
  region_id: number;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  status: string;
  is_published: boolean;
};

type AssignmentRow = {
  id: number;
  event_id: number;
  user_id: string;
  role_type_id: number;
  status: AssignmentStatus;
  roster_problem: string | null;
  decline_reason: string | null;
};

/** One retreat's volunteer team: who's available, what they want, what
 * they're approved for, how many retreats they have, and assigning. */
async function AssignLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const { data: event } = await supabase
    .from("events")
    .select("id, name, region_id, starts_at, ends_at, timezone, status, is_published")
    .eq("id", eventId)
    .eq("kind", "retreat")
    .maybeSingle();
  if (!event) notFound();
  const r = event as Retreat;
  const year = retreatYear(r.starts_at, r.timezone);

  const [{ regions, chapters }, { data: retreatRows }, { data: settings }, { data: surveys }, roles, approvals, approved] =
    await Promise.all([
      loadRegionsAndChapters(supabase),
      // Wide enough for back-to-back checks across the new year.
      supabase
        .from("events")
        .select("id, name, region_id, starts_at, ends_at, timezone, status, is_published")
        .eq("kind", "retreat")
        .gte("starts_at", `${year - 1}-09-01`)
        .lt("starts_at", `${year + 1}-05-01`),
      supabase.from("retreat_settings").select("volunteer_gap_days").maybeSingle(),
      supabase.from("retreat_volunteer_surveys").select("id, region_id, commitments").eq("year", year),
      loadRetreatRoles(supabase),
      loadApprovals(supabase),
      loadApprovedVolunteers(supabase),
    ]);
  const gapDays = (settings?.volunteer_gap_days as number | undefined) ?? 21;
  const retreats = new Map(((retreatRows ?? []) as Retreat[]).map((e) => [e.id, e]));
  const surveyList = (surveys ?? []) as { id: number; region_id: number; commitments: SurveyCommitment[] }[];
  const surveyItems = new Map(surveyList.map((s) => [s.id, s.commitments ?? []]));

  const [{ data: assignmentRows }, { data: responseRows }, { data: signupRows }, { data: trainingRow }, { data: groupRows }] = await Promise.all([
    supabase
      .from("retreat_volunteer_assignments")
      .select("id, event_id, user_id, role_type_id, status, roster_problem, decline_reason")
      .in("event_id", [...retreats.keys()])
      .in("status", ["proposed", "sent", "confirmed", "declined"]),
    surveyList.length
      ? supabase.from("retreat_volunteer_survey_responses").select("*").in("survey_id", surveyList.map((s) => s.id))
      : Promise.resolve({ data: [] }),
    supabase
      .from("volunteer_signups")
      .select("user_id, opportunity:volunteer_opportunities!inner(event_id)")
      .eq("status", "confirmed")
      .eq("opportunity.event_id", eventId),
    supabase.from("retreat_therapist_trainings").select("year").eq("year", year).maybeSingle(),
    supabase.from("retreat_sessions").select("id").eq("event_id", eventId).eq("standard_key", "post_retreat_group").limit(1),
  ]);
  // What therapists are asked to confirm, as far as this retreat goes.
  const therapistAsks = {
    therapistRoleId: roles.find((x) => x.key === THERAPIST_ROLE_KEY)?.id ?? null,
    training: trainingRow != null,
    retreats: groupRows?.length ? [{ id: eventId, name: r.name }] : [],
  };
  const assignments = (assignmentRows ?? []) as AssignmentRow[];
  const responses = (responseRows ?? []) as (SurveyAnswers & { survey_id: number; user_id: string })[];
  const onRoster = new Set(((signupRows ?? []) as { user_id: string }[]).map((s) => s.user_id));

  const ids = [
    ...new Set([...approved.ids, ...responses.map((x) => x.user_id), ...assignments.filter((a) => a.event_id === eventId).map((a) => a.user_id)]),
  ];
  const [profiles, { data: certRows }, photos] = await Promise.all([
    loadProfiles(supabase, ids),
    supabase.from("volunteer_certifications").select("volunteer_id, expires_on").eq("kind", "first_aid_cpr_aed"),
    loadPhotoUrls(supabase, ids),
  ]);
  const certCurrent = new Set(
    ((certRows ?? []) as { volunteer_id: string; expires_on: string | null }[]).filter((c) => certIsCurrent(c)).map((c) => c.volunteer_id),
  );

  const chapterRegion = new Map(chapters.map((c) => [c.name, c.region_id]));
  const surveyRegion = new Map(surveyList.map((s) => [s.id, s.region_id]));
  const retreatRoleIds = new Set(roles.map((x) => x.id));
  const roleName = new Map(roles.map((x) => [x.id, x.name]));
  const liveStatuses = LIVE_ASSIGNMENT_STATUSES as string[];

  const people: BoardPerson[] = ids
    .map((userId) => {
      const prof = profiles.get(userId);
      const homeRegion = prof?.chapter ? chapterRegion.get(prof.chapter) : undefined;
      const mine = responses.filter((x) => x.user_id === userId);
      // Their answer: the survey covering this retreat, else their home region's, else any.
      const response =
        mine.find((x) => surveyRegion.get(x.survey_id) === r.region_id) ??
        mine.find((x) => surveyRegion.get(x.survey_id) === homeRegion) ??
        mine[0] ??
        null;
      const theirs = assignments.filter((a) => a.user_id === userId);
      const liveThisYear = theirs.filter((a) => {
        const e = retreats.get(a.event_id);
        return e && liveStatuses.includes(a.status) && e.status !== "cancelled" && retreatYear(e.starts_at, e.timezone) === year;
      });
      const here = theirs.find((a) => a.event_id === eventId && liveStatuses.includes(a.status)) ?? theirs.find((a) => a.event_id === eventId) ?? null;
      const others = theirs
        .filter((a) => a.event_id !== eventId && liveStatuses.includes(a.status))
        .flatMap((a) => {
          const e = retreats.get(a.event_id);
          if (!e || e.status === "cancelled") return [];
          const apart = daysApart(e, r);
          return [
            {
              eventName: e.name,
              dates: retreatDateLabel(e.starts_at, e.ends_at, e.timezone),
              role: roleName.get(a.role_type_id) ?? "?",
              status: a.status,
              daysApart: apart,
              backToBack: apart <= gapDays,
              startsAt: e.starts_at,
            },
          ];
        })
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .map((o) => ({
          eventName: o.eventName,
          dates: o.dates,
          role: o.role,
          status: o.status,
          daysApart: o.daysApart,
          backToBack: o.backToBack,
        }));
      const approvalMap = approvals.get(userId) ?? new Map<number, number>();
      return {
        id: userId,
        name: personName(prof),
        email: prof?.email ?? null,
        chapter: prof?.chapter ?? null,
        otherRegion: homeRegion != null && homeRegion !== r.region_id ? regionName(homeRegion, regions) : null,
        response: response
          ? {
              surveyRegion: regionName(surveyRegion.get(response.survey_id), regions) ?? "",
              availableHere: response.available_event_ids.map(Number).includes(eventId),
              rolesWanted: response.role_type_ids.map(Number),
              wanted: response.retreats_wanted,
              saidNoTo: [
                ...commitmentsDeclined(surveyItems.get(response.survey_id) ?? [], response.commitment_answers),
                ...(response.therapist_training_ok === false ? [THERAPIST_TRAINING_LABEL] : []),
                ...briefingsDeclined(response.briefings, eventId),
              ],
              notConfirmed: therapistUnconfirmed(response, therapistAsks),
              notes: response.notes,
              notServing: Boolean(response.not_serving),
            }
          : null,
        approvals: Object.fromEntries([...approvalMap.entries()].filter(([rid]) => retreatRoleIds.has(rid))),
        assignedThisYear: liveThisYear.length,
        others,
        here: here
          ? {
              id: here.id,
              status: here.status,
              roleId: here.role_type_id,
              onRoster: onRoster.has(userId),
              rosterProblem: here.roster_problem,
              declineReason: here.decline_reason,
            }
          : null,
        registered: approved.registered.get(userId) ?? false,
        certCurrent: certCurrent.has(userId),
        photoUrl: photos.get(userId) ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const yearIds = new Set([...retreats.values()].filter((e) => retreatYear(e.starts_at, e.timezone) === year).map((e) => e.id));
  const toEmail = new Set(assignments.filter((a) => a.status === "proposed" && yearIds.has(a.event_id)).map((a) => a.user_id)).size;
  const hasSurvey = surveyList.some((s) => s.region_id === r.region_id);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">{r.name}: volunteers</h1>
          {r.status === "cancelled" && <Badge variant="destructive">Cancelled</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <RegionTag region={regionName(r.region_id, regions)} />
          <span>{formatEventDateRange(r.starts_at, r.ends_at, r.timezone)}</span>
        </div>
        <RetreatAdminNav eventId={r.id} current="volunteers" />
      </div>

      <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
        <p className="text-muted-foreground">
          Assign people here, then email everyone their {year} assignments in one go: each person gets one email listing
          theirs, to confirm or decline each. Confirmed volunteers go on the roster. Back to back means another assignment
          starting within {gapDays} days (change that on{" "}
          <Link href="/protected/admin/retreats/volunteers" className="underline underline-offset-4">
            Retreat volunteers
          </Link>
          ).
          {!hasSurvey && (
            <>
              {" "}
              There&apos;s no {year} survey for this region yet:{" "}
              <Link href="/protected/admin/retreats/volunteers" className="underline underline-offset-4">
                create one
              </Link>
              .
            </>
          )}
        </p>
        <SendAssignmentsButton year={year} people={toEmail} />
      </div>

      <AssignmentBoard
        eventId={r.id}
        year={year}
        roles={roles.map((x) => ({
          id: x.id,
          name: x.name,
          leadership: x.retreat_leadership,
          requiresCert: x.requires_cert,
          inSurvey: !(SURVEY_EXCLUDED_ROLE_KEYS as readonly string[]).includes(x.key),
        }))}
        people={people}
      />
    </div>
  );
}

export default function RetreatVolunteersAssignPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <AssignLoader params={params} />
      </Suspense>
    </div>
  );
}
