"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import {
  createSurveyAction,
  deleteSurveyAction,
  remindSurveyAction,
  saveSurveyAction,
  saveSurveyRemindersAction,
  saveTherapistTrainingAction,
  saveVolunteerGapDaysAction,
  sendAssignmentEmailsAction,
  sendSurveyAction,
  setSurveyClosedAction,
  setSurveyNotServingAction,
  setSurveyPersonAction,
  type Result,
  type SurveyFields,
  type TherapistTrainingFields,
} from "@/lib/actions/retreat-volunteers";
import { approveRoleAction } from "@/lib/actions/volunteer-admin";
import {
  COMMITMENT_GROUPS,
  DEFAULT_COMMITMENTS,
  SURVEY_REMINDER_DAYS,
  SURVEY_REMINDER_MAX,
  type CommitmentWhen,
  type SurveyCommitment,
} from "@/lib/retreat-volunteers";
import { US_TIMEZONES } from "@/lib/retreat-builder";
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
export type SurveyPreviewBase = Pick<MySurvey, "id" | "year" | "region" | "retreats" | "roles" | "therapist_training">;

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
  const [savedAs, setSavedAs] = useState(() => JSON.stringify(initial));
  const [previewing, setPreviewing] = useState(false);
  const unsaved = JSON.stringify(fields) !== savedAs;
  // Remount the preview when the wording changes, so it starts fresh.
  const previewKey = JSON.stringify(fields);
  const previewSurvey: MySurvey = {
    ...previewBase,
    intro: fields.intro,
    commitments: fields.commitments,
    answer_by: fields.answerBy || null,
    response: null,
  };
  const set = (key: "intro" | "answerBy") => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setFields((f) => ({ ...f, [key]: e.target.value }));
  const setItem = (id: string, patch: Partial<SurveyCommitment>) =>
    setFields((f) => ({ ...f, commitments: f.commitments.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  const removeItem = (id: string) => setFields((f) => ({ ...f, commitments: f.commitments.filter((c) => c.id !== id) }));
  const addItem = (when: CommitmentWhen) =>
    setFields((f) => ({
      ...f,
      commitments: [
        ...f.commitments,
        { id: `custom_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, when, who: "everyone", label: "", text: "" },
      ],
    }));
  const missingStandard = DEFAULT_COMMITMENTS.filter((d) => !fields.commitments.some((c) => c.id === d.id));
  const whoOptions = [
    { value: "everyone", label: "Everyone" },
    { value: "leadership", label: "Leadership team" },
    { value: "instructors", label: "Fishing instructors (both instructor roles)" },
    ...previewBase.roles.map((r) => ({ value: r.key, label: `${r.name} only` })),
  ];
  return (
    <div className="flex flex-col gap-4">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const r = await saveSurveyAction(surveyId, fields);
            if (r.ok) setSavedAs(JSON.stringify(fields));
            return r.ok ? { ...r, notice: "Saved." } : r;
          });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="intro">Introduction</Label>
          <Textarea id="intro" rows={6} value={fields.intro} onChange={set("intro")} />
          <p className="text-xs text-muted-foreground">Shown at the top of the survey. Leave it blank for the standard introduction.</p>
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">Commitments</p>
          <p className="text-sm text-muted-foreground">
            Each is asked as a yes or no, only of the people it&apos;s for, by the roles they choose. Edit the wording, remove
            what doesn&apos;t apply, or add your own.
          </p>
        </div>
        {COMMITMENT_GROUPS.map((g) => {
          const items = fields.commitments.filter((c) => c.when === g.when);
          return (
            <div key={g.when} className="flex flex-col gap-3">
              <p className="text-sm font-semibold">{g.label}</p>
              {items.length === 0 && <p className="text-sm text-muted-foreground">Nothing here.</p>}
              {items.map((c) => (
                <div key={c.id} className="flex flex-col gap-2 rounded-md border p-3">
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="grid min-w-48 flex-1 gap-1">
                      <Label htmlFor={`label_${c.id}`} className="text-xs">
                        Name
                      </Label>
                      <Input
                        id={`label_${c.id}`}
                        value={c.label}
                        maxLength={120}
                        placeholder="e.g. Trailer pickup"
                        onChange={(e) => setItem(c.id, { label: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor={`who_${c.id}`} className="text-xs">
                        Asked of
                      </Label>
                      <Select id={`who_${c.id}`} className="w-64" value={c.who} onChange={(e) => setItem(c.id, { who: e.target.value })}>
                        {whoOptions.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                        {!whoOptions.some((o) => o.value === c.who) && <option value={c.who}>{c.who}</option>}
                      </Select>
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => removeItem(c.id)}>
                      Remove
                    </Button>
                  </div>
                  <Textarea
                    aria-label={`${c.label || "Commitment"}: wording`}
                    rows={2}
                    maxLength={2000}
                    value={c.text}
                    placeholder="What you're asking them to commit to"
                    onChange={(e) => setItem(c.id, { text: e.target.value })}
                  />
                  {c.when === "training" && <p className="text-xs text-muted-foreground">Include the dates.</p>}
                </div>
              ))}
              <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => addItem(g.when)}>
                + Add to {g.label.toLowerCase()}
              </Button>
            </div>
          );
        })}
        {missingStandard.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>Removed from the standard list: {missingStandard.map((d) => d.label).join(", ")}.</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setFields((f) => ({ ...f, commitments: [...f.commitments, ...missingStandard] }))}
            >
              Put them back
            </Button>
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor="answer_by">Please answer by (optional)</Label>
          <Input id="answer_by" type="date" className="w-44" value={fields.answerBy} onChange={set("answerBy")} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant={unsaved ? "default" : "outline"} disabled={busy}>
            {busy ? "Saving..." : "Save"}
          </Button>
          <Button type="button" variant="outline" onClick={() => setPreviewing((v) => !v)}>
            {previewing ? "Hide preview" : "Preview"}
          </Button>
          {unsaved && !busy && <span className="text-sm text-amber-700 dark:text-amber-400">Unsaved changes</span>}
          <Feedback error={error} notice={notice} />
        </div>
      </form>
      {previewing && (
        <div className="flex flex-col gap-4 rounded-md border-2 border-dashed p-4">
          <p className="text-xs text-muted-foreground">
            Preview: what volunteers see on their Retreat volunteering page, with the wording above (saved or not). Tick a
            retreat to see its briefings, and roles to see the commitments for them. Nothing you answer here is saved.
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

/** Automatic reminders on or off, and one to everyone now. */
export function SurveyReminders({
  surveyId,
  everyDays,
  open,
  waiting,
  answerBy,
  answerByPassed,
}: {
  surveyId: number;
  everyDays: number | null;
  open: boolean;
  /** Sent the survey, no answer yet. */
  waiting: number;
  answerBy: string | null;
  answerByPassed: boolean;
}) {
  const { busy, error, notice, run } = useRun();
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="grid gap-1.5">
        <Label htmlFor="remind_every">Automatic reminder emails</Label>
        <Select
          id="remind_every"
          className="w-56"
          disabled={busy}
          value={everyDays == null ? "" : String(everyDays)}
          onChange={(e) => {
            const value = e.target.value;
            run(() => saveSurveyRemindersAction(surveyId, value === "" ? null : Number(value)));
          }}
        >
          <option value="">Off</option>
          {SURVEY_REMINDER_DAYS.map((d) => (
            <option key={d} value={d}>
              Every {d} days
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted-foreground">
          {everyDays == null
            ? "Nobody is reminded unless you do it here."
            : `Sent in the morning, ${everyDays} days after someone's last email about this survey, until they answer or you close it. ${
                  answerByPassed
                    ? `The answer-by date (${answerBy}) has passed, so they now say, gently, that the answer is overdue.`
                    : answerBy
                    ? `One more goes just before ${answerBy}. After that they carry on, with a gentle note that the answer is overdue.`
                    : `With no answer-by date, each person gets ${SURVEY_REMINDER_MAX} at most.`
                }`}
        </p>
      </div>
      {open && (
        <div>
          {waiting > 0 ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Email a reminder now to the ${waiting} ${waiting === 1 ? "person" : "people"} who ${waiting === 1 ? "hasn't" : "haven't"} answered?`)) return;
                run(() => remindSurveyAction(surveyId));
              }}
            >
              {busy ? "Working..." : `Remind everyone who hasn't answered (${waiting})`}
            </Button>
          ) : (
            <p className="text-muted-foreground">Everyone it&apos;s gone to has answered.</p>
          )}
        </div>
      )}
      <Feedback error={error} notice={notice} />
    </div>
  );
}

/** The year's retreat therapist training: one date for every region's survey. */
export function TherapistTrainingForm({ year, initial }: { year: number; initial: TherapistTrainingFields }) {
  const { busy, error, notice, run } = useRun();
  const [f, setF] = useState(initial);
  const set = (key: keyof TherapistTrainingFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((all) => ({ ...all, [key]: e.target.value }));
  const unsaved = JSON.stringify(f) !== JSON.stringify(initial);
  return (
    <form
      className="flex flex-col gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveTherapistTrainingAction(year, f));
      }}
    >
      <p className="font-medium">{year} retreat therapist training</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor="training_date">Date</Label>
          <Input id="training_date" type="date" className="w-44" value={f.date} onChange={set("date")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="training_start">Starts</Label>
          <Input id="training_start" type="time" className="w-32" value={f.startTime} onChange={set("startTime")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="training_end">Ends (optional)</Label>
          <Input id="training_end" type="time" className="w-32" value={f.endTime} onChange={set("endTime")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="training_zone">Time zone</Label>
          <Select id="training_zone" className="w-48" value={f.timezone} onChange={set("timezone")}>
            {US_TIMEZONES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant={unsaved ? "default" : "outline"} disabled={busy || !unsaved}>
          {busy ? "Saving..." : "Save"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        The same training shows on every region&apos;s {year} survey. If you move it, therapists who&apos;ve answered have to
        confirm the new time. Clear the date to stop asking.
      </p>
      <Feedback error={error} notice={notice} />
    </form>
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
  /** Not serving on any retreat this year: "self" (they said so), "admin"
   * (marked by hand), or null. */
  notServing: "self" | "admin" | null;
  /** When they last got a reminder ("Dec 22, 2026"). */
  lastReminded: string | null;
  /** A retreat therapist's dates they've answered the survey without. */
  unconfirmed: string[];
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
  open,
  people,
  options,
  retreatRoles,
}: {
  surveyId: number;
  /** Sent and not closed: people can be reminded. */
  open: boolean;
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
                {p.notServing ? (
                  <Badge variant="outline">
                    Not serving this year{p.notServing === "admin" ? " (marked by an admin)" : ""}
                  </Badge>
                ) : p.answered ? (
                  <Badge variant="secondary">Answered</Badge>
                ) : p.invitedAt ? (
                  <Badge variant="outline">Sent, no answer</Badge>
                ) : (
                  <Badge variant="outline">Not sent yet</Badge>
                )}
                {p.lastReminded && (!p.answered || p.unconfirmed.length > 0) && (
                  <span className="text-xs text-muted-foreground">Reminded {p.lastReminded}</span>
                )}
                {p.unconfirmed.length > 0 && (
                  <span className="text-xs text-amber-700 dark:text-amber-400">Therapist dates not confirmed</span>
                )}
              </span>
              <span className="flex flex-wrap gap-1">
                {open && p.invitedAt && (!p.answered || p.unconfirmed.length > 0) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const r = await remindSurveyAction(surveyId, p.id, p.answered ? "new_dates" : "no_answer");
                        return r.ok && r.notice?.startsWith("Sent 1 ") ? { ...r, notice: `Reminder sent to ${p.name}.` } : r;
                      })
                    }
                  >
                    {p.answered ? "Ask to confirm" : "Remind"}
                  </Button>
                )}
                {p.notServing ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        const r = await setSurveyNotServingAction(surveyId, false, p.id);
                        return r.ok ? { ...r, notice: `${p.name} is back in the running.` } : r;
                      })
                    }
                  >
                    Undo not serving
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      const replaces = p.answered ? " This replaces the answers they gave." : "";
                      if (!window.confirm(`Mark ${p.name} as not serving on any retreats this year?${replaces}`)) return;
                      run(async () => {
                        const r = await setSurveyNotServingAction(surveyId, true, p.id);
                        return r.ok ? { ...r, notice: `${p.name}: not serving this year.` } : r;
                      });
                    }}
                  >
                    Not serving this year
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run(() => setSurveyPersonAction(surveyId, p.id, false))}
                >
                  Take off the list
                </Button>
              </span>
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
