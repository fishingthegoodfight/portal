import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadRegionsAndChapters } from "@/lib/chapters";
import { formatCertDate } from "@/lib/certifications";
import { formatDateInZone, formatEventDateRange, todayInZone } from "@/lib/format-date";
import { toZonedDateTimeInputs } from "@/lib/timezone";
import {
  briefingsDeclined,
  commitmentsDeclined,
  DEFAULT_SURVEY_INTRO,
  retreatDateLabel,
  retreatYear,
  SURVEY_EXCLUDED_ROLE_KEYS,
  type SurveyAnswers,
  SURVEY_BRIEFING_KEYS,
  THERAPIST_ROLE_KEY,
  THERAPIST_TRAINING_LABEL,
  therapistUnconfirmed,
  type SurveyBriefingKey,
  type SurveyCommitment,
  type TherapistTraining,
} from "@/lib/retreat-volunteers";
import {
  loadApprovals,
  loadApprovedVolunteers,
  loadProfiles,
  loadRetreatRoles,
  personName,
} from "@/lib/retreat-volunteer-data";
import {
  RemovedPeople,
  SurveyEditor,
  SurveyPeopleList,
  SurveyReminders,
  SurveySendControls,
  TherapistTrainingForm,
  type SurveyPerson,
  type SurveyPreviewBase,
  type VolunteerOption,
} from "@/components/admin/retreat-volunteer-surveys";
import { SurveyAnswerEditRow } from "@/components/admin/retreat-survey-answer-editor";

type SurveyRow = {
  id: number;
  region_id: number;
  year: number;
  intro: string | null;
  commitments: SurveyCommitment[];
  answer_by: string | null;
  opened_at: string | null;
  closed_at: string | null;
  remind_every_days: number | null;
};

async function SurveyLoader({ params }: { params: Promise<{ surveyId: string }> }) {
  const { surveyId: raw } = await params;
  const surveyId = Number(raw);
  if (!Number.isInteger(surveyId)) notFound();
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const { data: survey } = await supabase.from("retreat_volunteer_surveys").select("*").eq("id", surveyId).maybeSingle();
  if (!survey) notFound();
  const s = survey as SurveyRow;

  const [{ regions, chapters }, { data: events }, { data: peopleRows }, { data: listRows }, { data: responses }, roles, approvals, approved, { data: trainingRow }] =
    await Promise.all([
      loadRegionsAndChapters(supabase),
      supabase
        .from("events")
        .select("id, name, starts_at, ends_at, timezone, status")
        .eq("kind", "retreat")
        .eq("region_id", s.region_id)
        .gte("starts_at", `${s.year - 1}-12-01`)
        .lt("starts_at", `${s.year + 1}-02-01`)
        .order("starts_at"),
      supabase.rpc("retreat_survey_people", { p_survey_id: surveyId }),
      supabase.from("retreat_volunteer_survey_people").select("user_id, source, last_reminded_at").eq("survey_id", surveyId),
      supabase.from("retreat_volunteer_survey_responses").select("*").eq("survey_id", surveyId),
      loadRetreatRoles(supabase),
      loadApprovals(supabase),
      loadApprovedVolunteers(supabase),
      supabase.from("retreat_therapist_trainings").select("starts_at, ends_at, timezone").eq("year", s.year).maybeSingle(),
    ]);
  const training = (trainingRow as TherapistTraining | null) ?? null;

  const region = regions.find((r) => r.id === s.region_id)?.name ?? "";
  const regionChapters = new Set(chapters.filter((c) => c.region_id === s.region_id).map((c) => c.name));
  const retreats = ((events ?? []) as { id: number; name: string; starts_at: string; ends_at: string | null; timezone: string; status: string }[]).filter(
    (e) => e.status !== "cancelled" && retreatYear(e.starts_at, e.timezone) === s.year,
  );
  // The retreats' briefings and post-retreat groups, for the preview.
  const { data: sessionRows } = retreats.length
    ? await supabase
        .from("retreat_sessions")
        .select("event_id, standard_key, title, starts_at, ends_at")
        .in("event_id", retreats.map((r) => r.id))
        .in("standard_key", [...SURVEY_BRIEFING_KEYS])
        .order("starts_at")
    : { data: [] };
  const briefingsFor = (eventId: number) =>
    ((sessionRows ?? []) as { event_id: number; standard_key: SurveyBriefingKey; title: string; starts_at: string; ends_at: string | null }[])
      .filter((b) => b.event_id === eventId)
      .map((b) => ({ key: b.standard_key, title: b.title, starts_at: b.starts_at, ends_at: b.ends_at }));
  const people = (peopleRows ?? []) as { user_id: string; source: "auto" | "added"; invited_at: string | null; answered: boolean }[];
  const answers = (responses ?? []) as (SurveyAnswers & { user_id: string })[];
  const listRowsTyped = (listRows ?? []) as { user_id: string; source: string; last_reminded_at: string | null }[];
  const removedIds = listRowsTyped.filter((r) => r.source === "removed").map((r) => r.user_id);
  const remindedAt = new Map(listRowsTyped.map((r) => [r.user_id, r.last_reminded_at]));
  const profiles = await loadProfiles(supabase, [...people.map((p) => p.user_id), ...removedIds, ...approved.ids, ...answers.map((a) => a.user_id)]);
  const retreatRoleIds = new Set(roles.map((r) => r.id));
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const surveyRoles = roles.filter((r) => !(SURVEY_EXCLUDED_ROLE_KEYS as readonly string[]).includes(r.key));

  // Therapists' dates: what each one available as a therapist hasn't answered.
  const therapistAsks = {
    therapistRoleId: roles.find((r) => r.key === THERAPIST_ROLE_KEY)?.id ?? null,
    training: training != null,
    retreats: retreats.filter((r) => briefingsFor(r.id).some((b) => b.key === "post_retreat_group")),
  };
  const noGroupDate = retreats.filter((r) => !therapistAsks.retreats.includes(r));
  const unconfirmed = new Map(answers.map((a) => [a.user_id, therapistUnconfirmed(a, therapistAsks)]));

  // Not serving this year: they said so, or an admin marked it.
  const notServingBy = new Map<string, "self" | "admin">(
    answers.filter((a) => a.not_serving).map((a) => [a.user_id, a.not_serving_marked_by ? "admin" : "self"]),
  );
  const listed: SurveyPerson[] = people
    .map((p) => {
      const prof = profiles.get(p.user_id);
      return {
        id: p.user_id,
        name: personName(prof),
        chapter: prof?.chapter ?? null,
        inRegion: Boolean(prof?.chapter && regionChapters.has(prof.chapter)),
        source: p.source,
        invitedAt: p.invited_at,
        answered: p.answered,
        notServing: notServingBy.get(p.user_id) ?? null,
        lastReminded: remindedAt.get(p.user_id) ? formatDateInZone(remindedAt.get(p.user_id)!, "America/Denver") : null,
        unconfirmed: unconfirmed.get(p.user_id) ?? [],
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const options: VolunteerOption[] = approved.ids
    .map((id) => {
      const prof = profiles.get(id);
      return {
        id,
        name: personName(prof),
        chapter: prof?.chapter ?? null,
        email: prof?.email ?? null,
        retreatApproved: [...(approvals.get(id)?.keys() ?? [])].some((rid) => retreatRoleIds.has(rid)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const waiting = people.filter((p) => p.invited_at && !p.answered).length;
  const unsent = people.filter((p) => !p.invited_at).length;

  const notServingNames = answers
    .filter((a) => a.not_serving)
    .map((a) => personName(profiles.get(a.user_id)))
    .sort((a, b) => a.localeCompare(b));
  const sortedAnswers = [...answers].filter((a) => !a.not_serving).sort((a, b) => personName(profiles.get(a.user_id)).localeCompare(personName(profiles.get(b.user_id))));

  // The survey as a volunteer gets it: for the preview, and for editing answers.
  const surveyBase: SurveyPreviewBase = {
    id: s.id,
    year: s.year,
    region,
    retreats: retreats.map((r) => ({
      id: r.id,
      name: r.name,
      starts_at: r.starts_at,
      ends_at: r.ends_at,
      timezone: r.timezone,
      briefings: briefingsFor(r.id),
    })),
    therapist_training: training,
    roles: surveyRoles.map((r) => ({ id: r.id, key: r.key, name: r.name, leadership: r.retreat_leadership })),
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/protected/admin/retreats/volunteers" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← Retreat volunteers
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">
            {s.year} {region} volunteer survey
          </h1>
          {s.closed_at ? <Badge variant="outline">Closed</Badge> : s.opened_at ? <Badge>Open</Badge> : <Badge variant="outline">Draft</Badge>}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Sending</CardTitle>
          <CardDescription>
            {people.length} on the list · {people.length - unsent} sent · {answers.length} answered
            {notServingNames.length > 0 ? ` (${notServingNames.length} not serving this year)` : ""}
            {s.answer_by ? ` · answer by ${formatCertDate(s.answer_by)}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SurveySendControls surveyId={s.id} opened={Boolean(s.opened_at)} closed={Boolean(s.closed_at)} unsent={unsent} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reminders</CardTitle>
          <CardDescription>
            Only people the survey has gone to who haven&apos;t answered. &ldquo;Not serving this year&rdquo; counts as an answer.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SurveyReminders
            surveyId={s.id}
            everyDays={s.remind_every_days}
            open={Boolean(s.opened_at) && !s.closed_at}
            waiting={waiting}
            answerBy={s.answer_by ? formatCertDate(s.answer_by) : null}
            answerByPassed={s.answer_by != null && s.answer_by < todayInZone("America/Denver")}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Retreat therapist dates</CardTitle>
          <CardDescription>
            Only approved retreat therapists see these. Anyone who chooses Retreat Therapist has to say yes or no to the{" "}
            {s.year} training, and to the post-retreat group of each retreat they&apos;re available for.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <TherapistTrainingForm
            key={training ? `${training.starts_at}|${training.ends_at}|${training.timezone}` : "none"}
            year={s.year}
            initial={(() => {
              const zone = training?.timezone ?? retreats[0]?.timezone ?? "America/Denver";
              const start = training ? toZonedDateTimeInputs(new Date(training.starts_at), zone) : null;
              return {
                date: start?.date ?? "",
                startTime: start?.time ?? "",
                endTime: training?.ends_at ? toZonedDateTimeInputs(new Date(training.ends_at), zone).time : "",
                timezone: zone,
              };
            })()}
          />
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-medium">Post-retreat groups</p>
            <ul className="flex flex-col gap-0.5">
              {therapistAsks.retreats.map((r) => {
                const g = briefingsFor(r.id).find((b) => b.key === "post_retreat_group")!;
                return (
                  <li key={r.id}>
                    {r.name}: <span className="text-muted-foreground">{formatEventDateRange(g.starts_at, g.ends_at, r.timezone)}</span>
                  </li>
                );
              })}
            </ul>
            {noGroupDate.length > 0 && (
              <p className="text-amber-700 dark:text-amber-400">
                No date yet, so therapists aren&apos;t asked: {noGroupDate.map((r) => r.name).join(", ")}. Set it on the
                retreat&apos;s page.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What it asks</CardTitle>
          <CardDescription>
            Which of these retreats they can do:{" "}
            {retreats.length === 0
              ? "none yet. Create the region's retreats for this year first."
              : retreats.map((r) => `${r.name} (${retreatDateLabel(r.starts_at, r.ends_at, r.timezone)})`).join("; ")}
            . The roles they&apos;d like: {surveyRoles.map((r) => r.name).join(", ")}. How many retreats they&apos;d like to
            serve on this year. For each retreat they can do, whether they can make its all-team briefing (and, if they
            choose a leadership role, its leadership team briefing), once the retreat has a date for it. Retreat therapists
            also get the dates above. Then the commitments below, each asked of the
            roles it&apos;s for.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SurveyEditor
            surveyId={s.id}
            initial={{
              intro: s.intro ?? DEFAULT_SURVEY_INTRO,
              commitments: s.commitments ?? [],
              answerBy: s.answer_by ?? "",
            }}
            previewBase={surveyBase}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Who gets it ({people.length})</CardTitle>
          <CardDescription>
            Approved volunteers with a retreat role whose home chapter is in {region}, plus anyone you add. Approve people for
            retreat roles on their page, or when adding them here. &ldquo;Not serving this year&rdquo; counts as their answer
            for every {s.year} survey they&apos;re on and keeps them out of the running, but still listed: next year&apos;s
            survey asks them again. &ldquo;Take off the list&rdquo; stops this survey reaching them at all.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <SurveyPeopleList
            surveyId={s.id}
            open={Boolean(s.opened_at) && !s.closed_at}
            people={listed}
            options={options}
            retreatRoles={roles.map((r) => ({ id: r.id, name: r.name }))}
          />
          <RemovedPeople surveyId={s.id} people={removedIds.map((id) => ({ id, name: personName(profiles.get(id)) }))} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Answers ({answers.length})</CardTitle>
          <CardDescription>
            Assign from each retreat&apos;s page:{" "}
            {retreats.map((r, i) => (
              <span key={r.id}>
                {i > 0 && " · "}
                <Link href={`/protected/admin/retreats/${r.id}/volunteers`} className="underline underline-offset-4">
                  {r.name}
                </Link>
              </span>
            ))}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {notServingNames.length > 0 && (
            <p className="mb-3 text-sm">
              <span className="font-medium">Not serving this year ({notServingNames.length}):</span> {notServingNames.join(", ")}
            </p>
          )}
          {sortedAnswers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{answers.length === 0 ? "No answers yet." : "No other answers yet."}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3 font-medium">Name</th>
                    <th className="py-1 pr-3 font-medium">Available</th>
                    <th className="py-1 pr-3 font-medium">Roles wanted</th>
                    <th className="py-1 pr-3 font-medium">Wants</th>
                    <th className="py-1 font-medium">Said no to</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedAnswers.map((a) => {
                    const no = [
                      ...commitmentsDeclined(s.commitments ?? [], a.commitment_answers),
                      ...(a.therapist_training_ok === false ? [THERAPIST_TRAINING_LABEL] : []),
                      ...retreats.flatMap((r) => briefingsDeclined(a.briefings, r.id).map((b) => `${b} (${r.name})`)),
                    ];
                    return (
                      <Fragment key={a.user_id}>
                      <tr className="border-t align-top">
                        <td className="py-2 pr-3">
                          <Link href={`/protected/admin/people/${a.user_id}`} className="font-medium underline-offset-4 hover:underline">
                            {personName(profiles.get(a.user_id))}
                          </Link>
                          {(() => {
                            const prof = profiles.get(a.user_id);
                            const missing = [!prof?.bio?.trim() && "no bio", !prof?.photo_path && "no photo"].filter(Boolean);
                            return missing.length > 0 ? (
                              <p className="text-xs text-amber-700 dark:text-amber-400">{missing.join(" · ")}</p>
                            ) : null;
                          })()}
                          {a.notes && <p className="mt-1 text-xs text-muted-foreground">“{a.notes}”</p>}
                        </td>
                        <td className="py-2 pr-3">
                          {a.available_event_ids.length === 0
                            ? "None"
                            : retreats
                                .filter((r) => a.available_event_ids.includes(r.id))
                                .map((r) => retreatDateLabel(r.starts_at, r.ends_at, r.timezone))
                                .join("; ")}
                        </td>
                        <td className="py-2 pr-3">{a.role_type_ids.map((id) => roleName.get(id) ?? "?").join(", ") || "—"}</td>
                        <td className="py-2 pr-3">{a.retreats_wanted}</td>
                        <td className="py-2">
                          {no.length === 0 ? (
                            <span className="text-muted-foreground">—</span>
                          ) : (
                            <span className="text-amber-700 dark:text-amber-400">{no.join(", ")}</span>
                          )}
                          {(unconfirmed.get(a.user_id) ?? []).length > 0 && (
                            <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
                              Not confirmed yet: {unconfirmed.get(a.user_id)!.join(", ")}
                            </p>
                          )}
                        </td>
                      </tr>
                      <SurveyAnswerEditRow
                        key={a.updated_at}
                        survey={{
                          ...surveyBase,
                          // Retreat Therapist only for people approved for it.
                          roles: surveyBase.roles.filter(
                            (r) =>
                              r.key !== THERAPIST_ROLE_KEY ||
                              approvals.get(a.user_id)?.has(r.id) ||
                              a.role_type_ids.map(Number).includes(r.id),
                          ),
                        }}
                        commitments={s.commitments ?? []}
                        userId={a.user_id}
                        name={personName(profiles.get(a.user_id))}
                        answers={a}
                        columns={5}
                      />
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function RetreatVolunteerSurveyPage({ params }: { params: Promise<{ surveyId: string }> }) {
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <SurveyLoader params={params} />
      </Suspense>
    </div>
  );
}
