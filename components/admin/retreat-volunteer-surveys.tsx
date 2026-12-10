"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import {
  createSurveyAction,
  deleteSurveyAction,
  saveSurveyAction,
  saveVolunteerGapDaysAction,
  sendAssignmentEmailsAction,
  sendSurveyAction,
  setSurveyClosedAction,
  setSurveyPersonAction,
  type Result,
  type SurveyFields,
} from "@/lib/actions/retreat-volunteers";
import { approveRoleAction } from "@/lib/actions/volunteer-admin";
import { COMMITMENTS } from "@/lib/retreat-volunteers";
import { RetreatSurveyForm, type MySurvey } from "@/components/retreat-volunteer-forms";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const run = async <T,>(action: () => Promise<Result<T>>, onOk?: (data: T) => void) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await action();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (result.notice) setNotice(result.notice);
    onOk?.(result.data);
    router.refresh();
  };
  return { busy, error, notice, run };
}

export function Feedback({ error, notice }: { error: string | null; notice: string | null }) {
  return (
    <>
      {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
      {error && <p className="text-sm text-red-500">{error}</p>}
    </>
  );
}

export function CreateSurveyForm({ regions, defaultYear }: { regions: { id: number; name: string }[]; defaultYear: number }) {
  const router = useRouter();
  const { busy, error, notice, run } = useRun();
  const [regionId, setRegionId] = useState(String(regions[0]?.id ?? ""));
  const [year, setYear] = useState(String(defaultYear));
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => createSurveyAction(Number(regionId), Number(year)),
          (data) => router.push(`/protected/admin/retreats/volunteers/${data.id}`),
        );
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="survey_region">Region</Label>
        <Select id="survey_region" className="w-48" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
          {regions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </Select>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="survey_year">Year</Label>
        <Input id="survey_year" inputMode="numeric" className="w-24" value={year} onChange={(e) => setYear(e.target.value)} />
      </div>
      <Button type="submit" disabled={busy || !regionId}>
        {busy ? "Creating..." : "New survey"}
      </Button>
      <Feedback error={error} notice={notice} />
    </form>
  );
}

export function GapDaysForm({ days }: { days: number }) {
  const { busy, error, notice, run } = useRun();
  const [value, setValue] = useState(String(days));
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          const r = await saveVolunteerGapDaysAction(value);
          return r.ok ? { ...r, notice: "Saved." } : r;
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="gap_days">Flag as back to back within (days)</Label>
        <Input id="gap_days" inputMode="numeric" className="w-28" value={value} onChange={(e) => setValue(e.target.value)} />
      </div>
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Saving..." : "Save"}
      </Button>
      <Feedback error={error} notice={notice} />
    </form>
  );
}

/** Emails everyone with assignments in a year that haven't gone out. */
export function SendAssignmentsButton({ year, people }: { year: number; people: number }) {
  const { busy, error, notice, run } = useRun();
  const [asking, setAsking] = useState(false);
  if (people === 0 && !notice) {
    return <p className="text-sm text-muted-foreground">Every {year} assignment has been emailed.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      {people > 0 &&
        (asking ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>
              Email {people} {people === 1 ? "person" : "people"} their {year} assignments now?
            </span>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run(() => sendAssignmentEmailsAction(year), () => setAsking(false))}
            >
              {busy ? "Sending..." : "Send"}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(false)}>
              Not yet
            </Button>
          </div>
        ) : (
          <Button className="w-fit" onClick={() => setAsking(true)}>
            Email {year} assignments ({people} {people === 1 ? "person" : "people"})
          </Button>
        ))}
      <Feedback error={error} notice={notice} />
    </div>
  );
}

/** What the preview needs besides the wording: the survey as a volunteer gets it. */
export type SurveyPreviewBase = Pick<MySurvey, "id" | "year" | "region" | "retreats" | "roles">;

export function SurveyEditor({
  surveyId,
  initial,
  previewBase,
}: {
  surveyId: number;
  initial: SurveyFields;
  previewBase: SurveyPreviewBase;
}) {
  const { busy, error, notice, run } = useRun();
  const [fields, setFields] = useState<SurveyFields>(initial);
  const [previewing, setPreviewing] = useState(false);
  // Remount the preview when the wording changes, so it starts fresh.
  const previewKey = JSON.stringify(fields);
  const previewSurvey: MySurvey = {
    ...previewBase,
    intro: fields.intro,
    training_text: fields.training_text,
    cert_text: fields.cert_text,
    leadership_training_text: fields.leadership_training_text,
    prep_text: fields.prep_text,
    post_text: fields.post_text,
    answer_by: fields.answerBy || null,
    response: null,
  };
  const set = (key: keyof SurveyFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setFields((f) => ({ ...f, [key]: e.target.value }));
  const help: Record<string, string> = {
    leadership_training_text: "Asked only of people who choose a leadership role. Include the dates.",
    training_text: "Asked only of people who choose Fishing Instructor or Lead Fly Fishing Instructor. Include the dates.",
    cert_text: "Asked only of people who choose a leadership role.",
    prep_text: "Asked only of people who choose a leadership role.",
    post_text: "Asked only of people who choose a leadership role.",
  };
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const r = await saveSurveyAction(surveyId, fields);
            return r.ok ? { ...r, notice: "Saved." } : r;
          });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="intro">Introduction</Label>
          <Textarea id="intro" rows={6} value={fields.intro} onChange={set("intro")} />
          <p className="text-xs text-muted-foreground">Shown at the top of the survey. Leave it blank for the standard introduction.</p>
        </div>
        <p className="text-sm text-muted-foreground">
          Each commitment below is asked as a yes or no. Leave one blank and it isn&apos;t asked.
        </p>
        {COMMITMENTS.map((c) => (
          <div key={c.key} className="grid gap-1.5">
            <Label htmlFor={c.text}>{c.label}</Label>
            <Textarea id={c.text} rows={3} value={fields[c.text]} onChange={set(c.text)} />
            <p className="text-xs text-muted-foreground">{help[c.text]}</p>
          </div>
        ))}
        <div className="grid gap-1.5">
          <Label htmlFor="answer_by">Please answer by (optional)</Label>
          <Input id="answer_by" type="date" className="w-44" value={fields.answerBy} onChange={set("answerBy")} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? "Saving..." : "Save"}
          </Button>
          <Button type="button" variant="outline" onClick={() => setPreviewing((v) => !v)}>
            {previewing ? "Hide preview" : "Preview"}
          </Button>
          <Feedback error={error} notice={notice} />
        </div>
      </form>
      {previewing && (
        <div className="flex flex-col gap-4 rounded-md border-2 border-dashed p-4">
          <p className="text-xs text-muted-foreground">
            Preview: what volunteers see on their Retreat volunteering page, with the wording above (saved or not). Tick a
            retreat to see its briefings, and a leadership or instructor role to see the questions for those roles. Nothing you answer here is
            saved.
          </p>
          <h3 className="text-lg font-semibold">
            {previewBase.year} {previewBase.region} retreats: your availability
          </h3>
          <RetreatSurveyForm key={previewKey} survey={previewSurvey} preview />
        </div>
      )}
    </div>
  );
}

export function SurveySendControls({
  surveyId,
  opened,
  closed,
  unsent,
}: {
  surveyId: number;
  opened: boolean;
  closed: boolean;
  unsent: number;
}) {
  const router = useRouter();
  const { busy, error, notice, run } = useRun();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {!closed && unsent > 0 && (
          <Button disabled={busy} onClick={() => run(() => sendSurveyAction(surveyId))}>
            {busy ? "Sending..." : opened ? `Send to the ${unsent} not sent yet` : `Open and send to ${unsent}`}
          </Button>
        )}
        {opened && (
          <Button variant="outline" disabled={busy} onClick={() => run(() => setSurveyClosedAction(surveyId, !closed))}>
            {closed ? "Reopen" : "Close the survey"}
          </Button>
        )}
        {!opened && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run(() => deleteSurveyAction(surveyId), () => router.push("/protected/admin/retreats/volunteers"))}
          >
            Delete draft
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {closed
          ? "Closed: volunteers can't answer or change their answers."
          : opened
            ? "Open: everyone on the list sees it on their Volunteer page and can change their answers until you close it."
            : "Draft: nobody sees it until you send it. Save your wording first."}
      </p>
      <Feedback error={error} notice={notice} />
    </div>
  );
}

export type SurveyPerson = {
  id: string;
  name: string;
  chapter: string | null;
  /** In this survey's region by their home chapter. */
  inRegion: boolean;
  source: "auto" | "added";
  invitedAt: string | null;
  answered: boolean;
};

export type VolunteerOption = {
  id: string;
  name: string;
  chapter: string | null;
  email: string | null;
  /** Approved for at least one retreat role. */
  retreatApproved: boolean;
};

/** The survey's list: who's on it, and adding or taking people off. Adding
 * someone not approved for any retreat role offers approving them as a
 * Fishing Instructor (or another retreat role) in the same step. */
export function SurveyPeopleList({
  surveyId,
  people,
  options,
  retreatRoles,
}: {
  surveyId: number;
  people: SurveyPerson[];
  options: VolunteerOption[];
  retreatRoles: { id: number; name: string }[];
}) {
  const { busy, error, notice, run } = useRun();
  const [query, setQuery] = useState("");
  const [approveRole, setApproveRole] = useState(String(retreatRoles.find((r) => r.name === "Fishing Instructor")?.id ?? retreatRoles[0]?.id ?? ""));
  const onList = useMemo(() => new Set(people.map((p) => p.id)), [people]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return options
      .filter((o) => !onList.has(o.id) && (o.name.toLowerCase().includes(q) || (o.email ?? "").toLowerCase().includes(q)))
      .slice(0, 8);
  }, [query, options, onList]);

  const add = (o: VolunteerOption, approve: boolean) =>
    run(async () => {
      if (approve) {
        const r = await approveRoleAction(o.id, Number(approveRole), false);
        if (!r.ok) return r;
      }
      const r = await setSurveyPersonAction(surveyId, o.id, true);
      return r.ok ? { ...r, notice: `Added ${o.name}.` } : r;
    }, () => setQuery(""));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 rounded-md border p-3">
        <Label htmlFor="survey_add">Add someone (another region, or no chapter)</Label>
        <Input
          id="survey_add"
          placeholder="Name or email"
          className="max-w-sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {matches.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm">
            {matches.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{o.name}</span>
                {o.chapter && <span className="text-muted-foreground">{o.chapter}</span>}
                {o.retreatApproved ? (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => add(o, false)}>
                    Add
                  </Button>
                ) : (
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">No retreat role yet</Badge>
                    <Select className="h-8 w-48" value={approveRole} onChange={(e) => setApproveRole(e.target.value)}>
                      {retreatRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </Select>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => add(o, true)}>
                      Approve and add
                    </Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {query.trim().length >= 2 && matches.length === 0 && (
          <p className="text-sm text-muted-foreground">No approved volunteer by that name who isn&apos;t already on the list.</p>
        )}
        <Feedback error={error} notice={notice} />
      </div>

      {people.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody yet: no approved retreat volunteers have a home chapter in this region.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-md border text-sm">
          {people.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-2">
              <span className="flex flex-wrap items-center gap-2">
                <a href={`/protected/admin/people/${p.id}`} className="font-medium underline-offset-4 hover:underline">
                  {p.name}
                </a>
                <span className="text-muted-foreground">{p.chapter ?? "No chapter"}</span>
                {!p.inRegion && <Badge variant="outline">Added</Badge>}
                {p.answered ? (
                  <Badge variant="secondary">Answered</Badge>
                ) : p.invitedAt ? (
                  <Badge variant="outline">Sent, no answer</Badge>
                ) : (
                  <Badge variant="outline">Not sent yet</Badge>
                )}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => run(() => setSurveyPersonAction(surveyId, p.id, false))}
              >
                Take off the list
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** People taken off the list, to put back. */
export function RemovedPeople({ surveyId, people }: { surveyId: number; people: { id: string; name: string }[] }) {
  const { busy, error, run } = useRun();
  if (people.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="text-muted-foreground">Taken off the list:</p>
      <ul className="flex flex-wrap gap-2">
        {people.map((p) => (
          <li key={p.id}>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => setSurveyPersonAction(surveyId, p.id, true))}>
              Put back {p.name}
            </Button>
          </li>
        ))}
      </ul>
      {error && <p className="text-red-500">{error}</p>}
    </div>
  );
}
