import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AssignmentCard,
  RetreatSurveyForm,
  type MyAssignment,
  type MySurvey,
  type SurveyAbout,
  type SurveyProfile,
} from "@/components/retreat-volunteer-forms";
import { homeChapterOption, loadChapters } from "@/lib/chapters";
import { loadMyHealthHistoryList } from "@/lib/health-access";
import { formatHealthDate, healthFormCoversUntil } from "@/lib/health-requirements";
import { volunteerProfileFields } from "@/lib/volunteer-profile";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { retreatDateLabel } from "@/lib/retreat-volunteers";

/** A volunteer's retreats: the open surveys for them, and their assignments
 * to confirm or decline. */
async function MyRetreatsLoader() {
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  if (authError || !claims?.claims) redirect("/auth/login?next=/protected/volunteer/retreats");

  const userId = claims.claims.sub as string;
  const [
    { data: surveys, error: surveysError },
    { data: assignments, error: assignmentsError },
    { data: me },
    photos,
    { data: therapistRetreats },
    { data: sharingData },
    chapters,
    forms,
  ] = await Promise.all([
    supabase.rpc("my_retreat_volunteer_surveys"),
    supabase.rpc("my_retreat_assignments"),
    supabase.from("profiles").select("*").eq("id", userId).maybeSingle(),
    loadPhotoUrls(supabase, [userId]),
    // Retreats they're the confirmed therapist for: the check-ins to review.
    supabase.rpc("my_therapist_retreats"),
    // Their retreat-roster answers: per survey, and per assignment.
    supabase.rpc("my_contact_sharing"),
    loadChapters(supabase),
    // Their health forms (dates only): the survey needs one from the last 12 months.
    loadMyHealthHistoryList(supabase),
  ]);
  const sharing = (sharingData ?? { surveys: {}, assignments: {} }) as {
    surveys: Record<string, boolean | null>;
    assignments: Record<string, boolean>;
  };
  const reviews = (therapistRetreats ?? []) as {
    event_id: number;
    name: string;
    starts_at: string;
    ends_at: string | null;
    timezone: string;
  }[];
  const name = [me?.first_name, me?.last_name].filter(Boolean).join(" ");
  const about: SurveyAbout = {
    userId,
    name,
    initials: initialsOf(me?.first_name ?? null, me?.last_name ?? null, name || (me?.email ?? "")),
    photoUrl: photos.get(userId) ?? null,
    bio: (me?.bio as string | null) ?? "",
  };
  const latestForm = forms[0] ?? null;
  // eslint-disable-next-line react-hooks/purity -- Server Component: renders once per request.
  const healthCurrent = latestForm != null && healthFormCoversUntil(latestForm.signedAt).getTime() > Date.now();
  const profile: SurveyProfile = {
    core: {
      first_name: (me?.first_name as string | null) ?? "",
      last_name: (me?.last_name as string | null) ?? "",
      phone: (me?.phone as string | null) ?? "",
      chapter: homeChapterOption(me?.chapter as string | null, chapters),
    },
    fields: volunteerProfileFields(me),
    chapters,
    health: {
      current: healthCurrent,
      signedLabel: latestForm ? formatHealthDate(latestForm.signedAt) : null,
      href: `/protected/profile/medical/new?next=${encodeURIComponent("/protected/volunteer/retreats")}`,
    },
  };
  if (surveysError || assignmentsError) {
    return <p className="text-sm text-red-500">Couldn&apos;t load your retreats: {(surveysError ?? assignmentsError)!.message}</p>;
  }
  const surveyList = (surveys ?? []) as MySurvey[];
  const assignmentList = ((assignments ?? []) as MyAssignment[]).map((a) => ({
    ...a,
    share_contact: sharing.assignments[String(a.id)] ?? false,
  }));
  const waiting = assignmentList.filter((a) => a.status === "sent" && !a.event_cancelled);

  return (
    <div className="flex flex-col gap-6">
      {reviews.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Pre-retreat check-ins to review</CardTitle>
            <CardDescription>As the retreat therapist, you review each participant&apos;s check-in and health form.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-2 text-sm">
              {reviews.map((r) => (
                <li key={r.event_id}>
                  <Link
                    href={`/protected/volunteer/retreats/${r.event_id}/checkins`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {r.name}
                  </Link>{" "}
                  <span className="text-muted-foreground">{retreatDateLabel(r.starts_at, r.ends_at, r.timezone)}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {assignmentList.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Your assignments</CardTitle>
            <CardDescription>
              {waiting.length > 0
                ? `Please confirm or decline ${waiting.length === 1 ? "this one" : `each of these ${waiting.length}`}.`
                : "Thank you. Nothing is waiting for an answer."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-3">
              {assignmentList.map((a) => (
                <AssignmentCard key={a.id} a={a} />
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {surveyList.map((s) => (
        <Card key={s.id}>
          <CardHeader>
            <CardTitle>
              {s.year} {s.region} retreats: your availability
            </CardTitle>
            {s.response && !s.response.not_serving && (
              <CardDescription>You&apos;ve answered. You can change your answers until the survey closes.</CardDescription>
            )}
          </CardHeader>
          <CardContent>
            <RetreatSurveyForm
              survey={s}
              about={about}
              profile={profile}
              shareContact={sharing.surveys[String(s.id)] ?? null}
            />
          </CardContent>
        </Card>
      ))}

      {assignmentList.length === 0 && surveyList.length === 0 && reviews.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nothing here right now. When it&apos;s time to plan the retreat teams, you&apos;ll get a survey by email, and your
          assignments will show up here.
        </p>
      )}
    </div>
  );
}

export default function MyRetreatsPage() {
  return (
    <div className="flex w-full max-w-2xl flex-1 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/protected/volunteer" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← Volunteer
        </Link>
        <h1 className="text-2xl font-bold">Retreat volunteering</h1>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <MyRetreatsLoader />
      </Suspense>
    </div>
  );
}
