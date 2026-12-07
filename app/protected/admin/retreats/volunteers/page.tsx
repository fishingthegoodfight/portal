import Link from "next/link";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { AdminOnlyGate } from "@/components/admin/admin-only-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RegionTag } from "@/components/region-tag";
import { loadRegionsAndChapters } from "@/lib/chapters";
import { regionName } from "@/lib/retreats";
import { retreatDateLabel, retreatYear } from "@/lib/retreat-volunteers";
import { todayInZone } from "@/lib/format-date";
import { CreateSurveyForm, GapDaysForm, SendAssignmentsButton } from "@/components/admin/retreat-volunteer-surveys";

const BASE = "/protected/admin/retreats/volunteers";

type Survey = { id: number; region_id: number; year: number; opened_at: string | null; closed_at: string | null };
type Retreat = { id: number; name: string; region_id: number; starts_at: string; ends_at: string | null; timezone: string; status: string };
type Assignment = { event_id: number; user_id: string; status: string };

/** Retreat volunteers: the regional surveys, and each retreat's team, by year. */
async function VolunteersHub() {
  const supabase = await createClient();
  const today = todayInZone("America/Denver");
  const thisYear = Number(today.slice(0, 4));
  const [{ regions }, { data: surveys, error }, { data: retreats }, { data: assignments }, { data: settings }, { data: responses }] =
    await Promise.all([
      loadRegionsAndChapters(supabase),
      supabase.from("retreat_volunteer_surveys").select("id, region_id, year, opened_at, closed_at").order("year", { ascending: false }),
      supabase
        .from("events")
        .select("id, name, region_id, starts_at, ends_at, timezone, status")
        .eq("kind", "retreat")
        .gte("starts_at", `${thisYear - 1}-12-01`)
        .order("starts_at"),
      supabase.from("retreat_volunteer_assignments").select("event_id, user_id, status").in("status", ["proposed", "sent", "confirmed", "declined"]),
      supabase.from("retreat_settings").select("volunteer_gap_days").maybeSingle(),
      supabase.from("retreat_volunteer_survey_responses").select("survey_id"),
    ]);
  if (error) {
    return (
      <p className="text-sm text-red-500">
        Couldn&apos;t load the surveys: {error.message}. (Has the 2026-12-07 SQL been run?)
      </p>
    );
  }

  const answered = new Map<number, number>();
  for (const r of (responses ?? []) as { survey_id: number }[]) answered.set(r.survey_id, (answered.get(r.survey_id) ?? 0) + 1);
  const rows = (assignments ?? []) as Assignment[];
  const retreatList = ((retreats ?? []) as Retreat[]).filter((r) => r.status !== "cancelled");
  const years = [...new Set(retreatList.map((r) => retreatYear(r.starts_at, r.timezone)))].filter((y) => y >= thisYear).sort();
  const surveyList = (surveys ?? []) as Survey[];
  // From September on, next year's survey is the likely one.
  const defaultYear = Number(today.slice(5, 7)) >= 9 ? thisYear + 1 : thisYear;

  const surveyStatus = (s: Survey) =>
    s.closed_at ? <Badge variant="outline">Closed</Badge> : s.opened_at ? <Badge>Open</Badge> : <Badge variant="outline">Draft</Badge>;

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Surveys</h2>
        <p className="text-sm text-muted-foreground">
          One per region per year. It goes to approved volunteers with a retreat role whose home chapter is in the region,
          plus anyone you add.
        </p>
        {surveyList.length === 0 ? (
          <p className="text-sm text-muted-foreground">No surveys yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {surveyList.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
                <span className="flex flex-wrap items-center gap-2">
                  <Link href={`${BASE}/${s.id}`} className="font-medium underline-offset-4 hover:underline">
                    {s.year} {regionName(s.region_id, regions)}
                  </Link>
                  {surveyStatus(s)}
                  <span className="text-sm text-muted-foreground">{answered.get(s.id) ?? 0} answered</span>
                </span>
                <Button asChild size="sm" variant="outline">
                  <Link href={`${BASE}/${s.id}`}>Open</Link>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <CreateSurveyForm regions={regions.filter((r) => r.active).map((r) => ({ id: r.id, name: r.name }))} defaultYear={defaultYear} />
      </section>

      {years.map((year) => {
        const yearRetreats = retreatList.filter((r) => retreatYear(r.starts_at, r.timezone) === year);
        const ids = new Set(yearRetreats.map((r) => r.id));
        const yearRows = rows.filter((a) => ids.has(a.event_id));
        const toEmail = new Set(yearRows.filter((a) => a.status === "proposed").map((a) => a.user_id)).size;
        return (
          <section key={year} className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">{year} teams</h2>
            <ul className="flex flex-col gap-2">
              {yearRetreats.map((r) => {
                const mine = yearRows.filter((a) => a.event_id === r.id);
                const count = (status: string) => mine.filter((a) => a.status === status).length;
                return (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
                    <span className="flex min-w-0 flex-col gap-1">
                      <Link href={`/protected/admin/retreats/${r.id}/volunteers`} className="font-medium underline-offset-4 hover:underline">
                        {r.name}
                      </Link>
                      <span className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                        <RegionTag region={regionName(r.region_id, regions)} />
                        <span>{retreatDateLabel(r.starts_at, r.ends_at, r.timezone)}</span>
                        <span>
                          · {count("confirmed")} confirmed · {count("sent")} waiting · {count("proposed")} not emailed
                          {count("declined") ? ` · ${count("declined")} declined` : ""}
                        </span>
                      </span>
                    </span>
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/protected/admin/retreats/${r.id}/volunteers`}>Assign</Link>
                    </Button>
                  </li>
                );
              })}
            </ul>
            <SendAssignmentsButton year={year} people={toEmail} />
          </section>
        );
      })}

      <section className="flex flex-col gap-2 border-t pt-4">
        <h2 className="text-lg font-semibold">Back to back</h2>
        <p className="text-sm text-muted-foreground">
          When someone&apos;s assigned to two retreats starting within this many days of each other (any region), both are
          flagged.
        </p>
        <GapDaysForm days={(settings?.volunteer_gap_days as number | undefined) ?? 21} />
      </section>
    </div>
  );
}

export default function RetreatVolunteersPage() {
  return (
    <AdminOnlyGate>
      <div className="flex w-full max-w-3xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          <Link href="/protected/admin/retreats" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
            ← Retreats
          </Link>
          <h1 className="text-2xl font-bold">Retreat volunteers</h1>
        </div>
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
          <VolunteersHub />
        </Suspense>
      </div>
    </AdminOnlyGate>
  );
}
