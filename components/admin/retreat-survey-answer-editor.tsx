"use client";

import { useState } from "react";

import { useRun, Feedback, type SurveyPreviewBase } from "@/components/admin/retreat-volunteer-surveys";
import { updateSurveyAnswersAction, type AdminSurveyAnswers } from "@/lib/actions/retreat-volunteers";
import {
  briefingAsked,
  commitmentAsked,
  retreatDateLabel,
  THERAPIST_ROLE_KEY,
  THERAPIST_TRAINING_LABEL,
  type SurveyAnswers,
  type SurveyCommitment,
} from "@/lib/retreat-volunteers";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

function YesNoSelect({ label, value, onChange }: { label: string; value: boolean | null | undefined; onChange: (v: boolean | null) => void }) {
  return (
    <label className="flex flex-wrap items-center justify-between gap-2">
      <span>{label}</span>
      <Select
        className="h-8 w-36"
        value={value == null ? "" : value ? "yes" : "no"}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "yes")}
      >
        <option value="">Not answered</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </Select>
    </label>
  );
}

const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** A table row under someone's survey answers: an Edit button, and the form
 * it opens. Unlike the volunteer's own form, questions can be left
 * unanswered. Give it a key that changes with the answers' updated_at. */
export function SurveyAnswerEditRow({
  survey,
  commitments,
  userId,
  name,
  answers,
  columns,
}: {
  /** `roles`: only the ones this person can have. */
  survey: SurveyPreviewBase;
  commitments: SurveyCommitment[];
  userId: string;
  name: string;
  answers: SurveyAnswers;
  columns: number;
}) {
  const { busy, error, notice, run } = useRun();
  const [open, setOpen] = useState(false);
  const initial = (): AdminSurveyAnswers => ({
    eventIds: answers.available_event_ids.map(Number),
    roleTypeIds: answers.role_type_ids.map(Number),
    retreatsWanted: String(answers.retreats_wanted),
    commitments: answers.commitment_answers ?? {},
    briefings: answers.briefings ?? {},
    therapistTraining: answers.therapist_training_ok ?? null,
    notes: answers.notes ?? "",
  });
  const [f, setF] = useState(initial);
  const patch = (p: Partial<AdminSurveyAnswers>) => setF((all) => ({ ...all, ...p }));

  const chosen = survey.roles.filter((r) => f.roleTypeIds.includes(r.id));
  const roleKeys = chosen.map((r) => r.key);
  const leader = chosen.some((r) => r.leadership);
  const therapist = roleKeys.includes(THERAPIST_ROLE_KEY);
  const asked = commitments.filter((c) => commitmentAsked(c, { leader, roleKeys }));
  const meetings = survey.retreats
    .filter((r) => f.eventIds.includes(r.id))
    .flatMap((r) => r.briefings.filter((b) => briefingAsked(b.key, { leader, therapist })).map((b) => ({ retreat: r, ...b })));
  const trainingAsked = therapist && f.eventIds.length > 0 && Boolean(survey.therapist_training);

  return (
    <tr>
      <td colSpan={columns} className="pb-3">
        {!open ? (
          <Button size="sm" variant="outline" aria-label={`Edit ${name}'s answers`} onClick={() => setOpen(true)}>
            Edit answers
          </Button>
        ) : (
          <form
            className="flex max-w-2xl flex-col gap-4 rounded-md border p-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => updateSurveyAnswersAction(survey.id, userId, answers.updated_at, f), () => setOpen(false));
            }}
          >
            <p className="font-medium">Editing {name}&apos;s answers</p>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 font-medium">Available for</legend>
              {survey.retreats.map((r) => (
                <label key={r.id} className="flex items-center gap-2">
                  <Checkbox checked={f.eventIds.includes(r.id)} onCheckedChange={() => patch({ eventIds: toggle(f.eventIds, r.id) })} />
                  <span>
                    {r.name} <span className="text-muted-foreground">{retreatDateLabel(r.starts_at, r.ends_at, r.timezone)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 font-medium">Roles wanted</legend>
              {survey.roles.map((r) => (
                <label key={r.id} className="flex items-center gap-2">
                  <Checkbox
                    checked={f.roleTypeIds.includes(r.id)}
                    onCheckedChange={() => patch({ roleTypeIds: toggle(f.roleTypeIds, r.id) })}
                  />
                  {r.name}
                </label>
              ))}
            </fieldset>
            <div className="grid gap-1.5">
              <Label htmlFor={`edit_wanted_${userId}`}>Retreats wanted this year</Label>
              <Input
                id={`edit_wanted_${userId}`}
                inputMode="numeric"
                className="w-24"
                value={f.retreatsWanted}
                onChange={(e) => patch({ retreatsWanted: e.target.value })}
              />
            </div>
            {(meetings.length > 0 || trainingAsked) && (
              <div className="flex flex-col gap-2">
                <p className="font-medium">Can they make it?</p>
                {trainingAsked && (
                  <YesNoSelect
                    label={THERAPIST_TRAINING_LABEL}
                    value={f.therapistTraining}
                    onChange={(v) => patch({ therapistTraining: v })}
                  />
                )}
                {meetings.map((m) => (
                  <YesNoSelect
                    key={`${m.retreat.id}_${m.key}`}
                    label={`${m.title} (${m.retreat.name})`}
                    value={f.briefings[String(m.retreat.id)]?.[m.key]}
                    onChange={(v) =>
                      patch({
                        briefings: {
                          ...f.briefings,
                          [String(m.retreat.id)]: { ...f.briefings[String(m.retreat.id)], [m.key]: v ?? undefined },
                        },
                      })
                    }
                  />
                ))}
              </div>
            )}
            {asked.length > 0 && (
              <div className="flex flex-col gap-2">
                <p className="font-medium">Commitments</p>
                {asked.map((c) => (
                  <YesNoSelect
                    key={c.id}
                    label={c.label}
                    value={f.commitments[c.id]}
                    onChange={(v) => patch({ commitments: { ...f.commitments, [c.id]: v } })}
                  />
                ))}
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor={`edit_notes_${userId}`}>Their note</Label>
              <Textarea
                id={`edit_notes_${userId}`}
                rows={2}
                maxLength={2000}
                value={f.notes}
                onChange={(e) => patch({ notes: e.target.value })}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              They aren&apos;t emailed about the change, but they&apos;ll see it on their survey. Retreats they&apos;re already
              assigned to don&apos;t change.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={busy}>
                {busy ? "Saving..." : "Save"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setF(initial());
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
            </div>
            <Feedback error={error} notice={notice} />
          </form>
        )}
      </td>
    </tr>
  );
}
