"use server";

import { createClient } from "@/lib/supabase/server";
import { loadMyHealthHistoryList } from "@/lib/health-access";
import { healthFormCoversUntil } from "@/lib/health-requirements";
import { volunteerProfileFields, volunteerProfileProblems } from "@/lib/volunteer-profile";
import { createAdminClient } from "@/lib/supabase/admin";
import { US_TIMEZONES } from "@/lib/retreat-builder";
import { zonedDateTimeToUtc } from "@/lib/timezone";
import { requireAdmin } from "@/lib/admin/require-admin";
import {
  sendAssignmentEmails,
  sendAssignmentRemovedEmail,
  sendDeclineNotice,
  sendSurveyEmails,
  sendSurveyReminders,
  type SendSummary,
} from "@/lib/retreat-volunteer-emails";
import {
  COMMITMENT_GROUPS,
  DEFAULT_COMMITMENTS,
  DEFAULT_SURVEY_INTRO,
  SURVEY_REMINDER_DAYS,
  type BriefingAnswers,
  type SurveyCommitment,
} from "@/lib/retreat-volunteers";

/**
 * Retreat volunteer surveys and assignments (see lib/retreat-volunteers.ts
 * and the 2026-12-07 "Retreat volunteers" entry in schema-changes.sql).
 * Everything here but the last two actions is admins only; the database
 * says so too (RLS, and the functions' own checks).
 */

export type Result<T = null> = { ok: true; data: T; notice?: string } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

type AdminGate =
  | { error: string }
  | { supabase: Awaited<ReturnType<typeof createClient>>; actor: { userId: string } };

async function admin(): Promise<AdminGate> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return { error: gate.error };
  return { supabase, actor: gate.actor };
}

function summaryNotice(s: SendSummary, what: string): string {
  const parts = [`Sent ${s.sent} ${what}${s.sent === 1 ? "" : "s"}.`];
  if (s.skipped.length) parts.push(`No email address for ${s.skipped.join(", ")}.`);
  if (s.failed.length) parts.push(`Couldn't send to ${s.failed.join(", ")}; try again.`);
  return parts.join(" ");
}

// ---- Settings ---------------------------------------------------------------------------------

export async function saveVolunteerGapDaysAction(days: string): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const n = Number(days.trim());
  if (!Number.isInteger(n) || n < 0 || n > 180) return fail("Days is a whole number from 0 to 180");
  const { error } = await g.supabase
    .from("retreat_settings")
    .update({ volunteer_gap_days: n, updated_by: g.actor.userId, updated_at: new Date().toISOString() })
    .eq("id", true);
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

// ---- Surveys ----------------------------------------------------------------------------------

export async function createSurveyAction(regionId: number, year: number): Promise<Result<{ id: number }>> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return fail("Choose a year");
  // Start from the latest survey's wording, if there is one, else the standard wording.
  const { data: previous } = await g.supabase
    .from("retreat_volunteer_surveys")
    .select("intro, commitments")
    .order("year", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  const previousItems = (previous?.commitments ?? []) as SurveyCommitment[];
  const { data, error } = await g.supabase
    .from("retreat_volunteer_surveys")
    .insert({
      region_id: regionId,
      year,
      intro: previous?.intro ?? DEFAULT_SURVEY_INTRO,
      commitments: previousItems.length > 0 ? previousItems : DEFAULT_COMMITMENTS,
      updated_by: g.actor.userId,
    })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") return fail("That region already has a survey for that year");
    return fail(error.message);
  }
  return { ok: true, data: { id: data.id as number } };
}

export type SurveyFields = { intro: string; answerBy: string; commitments: SurveyCommitment[] };

const COMMITMENT_WHENS = new Set(COMMITMENT_GROUPS.map((g) => g.when));

export async function saveSurveyAction(surveyId: number, fields: SurveyFields): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  if (fields.answerBy && !/^\d{4}-\d{2}-\d{2}$/.test(fields.answerBy)) return fail("Choose an answer-by date");
  if (fields.commitments.length > 60) return fail("That's too many commitments (60 at most)");
  const ids = new Set<string>();
  const commitments: SurveyCommitment[] = [];
  for (const c of fields.commitments) {
    const label = c.label.trim();
    const text = c.text.trim();
    if (!label || !text) return fail("Each commitment needs a name and its wording (or remove it)");
    if (label.length > 120) return fail(`"${label.slice(0, 40)}...": keep the name under 120 characters`);
    if (text.length > 2000) return fail(`"${label}": keep the wording under 2,000 characters`);
    if (!/^[a-z0-9_]{1,60}$/.test(c.id) || ids.has(c.id)) return fail("Something's wrong with the list: reload the page and try again");
    if (!COMMITMENT_WHENS.has(c.when) || !/^[a-z_]{1,60}$/.test(c.who)) return fail(`"${label}": choose when it is and who it's for`);
    ids.add(c.id);
    commitments.push({ id: c.id, when: c.when, who: c.who, label, text });
  }
  const { error } = await g.supabase
    .from("retreat_volunteer_surveys")
    .update({
      intro: fields.intro.trim() || null,
      answer_by: fields.answerBy || null,
      commitments,
      updated_by: g.actor.userId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", surveyId);
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

/** Opens the survey (if it isn't) and emails everyone on its list who
 * hasn't had it yet. */
export async function sendSurveyAction(surveyId: number): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { data: survey } = await g.supabase
    .from("retreat_volunteer_surveys")
    .select("opened_at, closed_at")
    .eq("id", surveyId)
    .maybeSingle();
  if (!survey) return fail("Survey not found");
  if (survey.closed_at) return fail("This survey is closed. Reopen it first.");
  if (!survey.opened_at) {
    const { error } = await g.supabase
      .from("retreat_volunteer_surveys")
      .update({ opened_at: new Date().toISOString(), updated_by: g.actor.userId, updated_at: new Date().toISOString() })
      .eq("id", surveyId);
    if (error) return fail(error.message);
  }
  try {
    const summary = await sendSurveyEmails(createAdminClient(), surveyId);
    return { ok: true, data: null, notice: summaryNotice(summary, "survey email") };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Sending failed");
  }
}

/** How often people who haven't answered are reminded automatically (null = off). */
export async function saveSurveyRemindersAction(surveyId: number, everyDays: number | null): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  if (everyDays != null && !(SURVEY_REMINDER_DAYS as readonly number[]).includes(everyDays)) return fail("Choose how often");
  const { error } = await g.supabase
    .from("retreat_volunteer_surveys")
    .update({ remind_every_days: everyDays, updated_by: g.actor.userId, updated_at: new Date().toISOString() })
    .eq("id", surveyId);
  if (error) return fail(error.message);
  return { ok: true, data: null, notice: everyDays == null ? "Automatic reminders are off." : "Saved." };
}

/** A reminder now: to everyone the survey went to who hasn't answered, or
 * to one person ("new_dates": a therapist with dates still to confirm). */
export async function remindSurveyAction(
  surveyId: number,
  userId?: string,
  kind: "no_answer" | "new_dates" = "no_answer",
): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  if (kind === "new_dates" && !userId) return fail("Choose who to remind");
  try {
    const summary = await sendSurveyReminders(
      createAdminClient(),
      surveyId,
      kind === "new_dates" ? { kind, userIds: [userId!] } : { kind: "no_answer", userIds: userId ? [userId] : undefined },
    );
    if (summary.sent + summary.failed.length + summary.skipped.length === 0) {
      return { ok: true, data: null, notice: "Nobody to remind: the list has changed since you opened this page." };
    }
    return { ok: true, data: null, notice: summaryNotice(summary, "reminder") };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Sending failed");
  }
}

export type TherapistTrainingFields = { date: string; startTime: string; endTime: string; timezone: string };

/** The year's retreat therapist training, shared by every region's survey.
 * No date clears it. Moving it asks therapists who've answered again (the
 * database clears their answers). */
export async function saveTherapistTrainingAction(year: number, f: TherapistTrainingFields): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  if (!f.date) {
    const { error } = await g.supabase.from("retreat_therapist_trainings").delete().eq("year", year);
    if (error) return fail(error.message);
    return { ok: true, data: null, notice: "No training date: the surveys won't ask about it." };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return fail("Choose the training's date");
  if (!/^\d{2}:\d{2}$/.test(f.startTime)) return fail("Add the time it starts");
  if (f.endTime && !/^\d{2}:\d{2}$/.test(f.endTime)) return fail("Check the time it ends");
  if (f.endTime && f.endTime <= f.startTime) return fail("It has to end after it starts");
  if (!US_TIMEZONES.some((z) => z.value === f.timezone)) return fail("Choose a time zone");
  const { error } = await g.supabase.from("retreat_therapist_trainings").upsert({
    year,
    starts_at: zonedDateTimeToUtc(f.date, f.startTime, f.timezone).toISOString(),
    ends_at: f.endTime ? zonedDateTimeToUtc(f.date, f.endTime, f.timezone).toISOString() : null,
    timezone: f.timezone,
    updated_by: g.actor.userId,
    updated_at: new Date().toISOString(),
  });
  if (error) return fail(error.message);
  return { ok: true, data: null, notice: "Saved." };
}

export async function setSurveyClosedAction(surveyId: number, closed: boolean): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { error } = await g.supabase
    .from("retreat_volunteer_surveys")
    .update({ closed_at: closed ? new Date().toISOString() : null, updated_by: g.actor.userId, updated_at: new Date().toISOString() })
    .eq("id", surveyId);
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

/** A draft survey (never sent) can be deleted. */
export async function deleteSurveyAction(surveyId: number): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { data, error } = await g.supabase
    .from("retreat_volunteer_surveys")
    .delete()
    .eq("id", surveyId)
    .is("opened_at", null)
    .select("id");
  if (error) return fail(error.message);
  if (!data?.length) return fail("Only a survey that hasn't been sent can be deleted");
  return { ok: true, data: null };
}

/** Puts someone on a survey's list (added by hand) or takes them off. */
export async function setSurveyPersonAction(surveyId: number, userId: string, onList: boolean): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { data: existing } = await g.supabase
    .from("retreat_volunteer_survey_people")
    .select("source, invited_at")
    .eq("survey_id", surveyId)
    .eq("user_id", userId)
    .maybeSingle();
  const now = new Date().toISOString();
  const { error } = await g.supabase.from("retreat_volunteer_survey_people").upsert(
    {
      survey_id: surveyId,
      user_id: userId,
      source: onList ? (existing?.invited_at ? "auto" : "added") : "removed",
      invited_at: existing?.invited_at ?? null,
      updated_at: now,
    },
    { onConflict: "survey_id,user_id" },
  );
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

// ---- Assignments ------------------------------------------------------------------------------

/** Assigns someone to a retreat in a role, or changes the role of their
 * assignment there. A changed role on an emailed assignment goes back to
 * "not emailed yet", to be confirmed again. */
export async function assignAction(eventId: number, userId: string, roleTypeId: number): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { data: live } = await g.supabase
    .from("retreat_volunteer_assignments")
    .select("id, status, role_type_id")
    .eq("event_id", eventId)
    .eq("user_id", userId)
    .in("status", ["proposed", "sent", "confirmed"])
    .maybeSingle();
  const now = new Date().toISOString();
  if (live) {
    if (live.role_type_id === roleTypeId) return { ok: true, data: null };
    if (live.status === "confirmed") {
      return fail("They've confirmed this one. Remove it first, then assign the new role (they'll be asked to confirm again).");
    }
    const { error } = await g.supabase
      .from("retreat_volunteer_assignments")
      .update({ role_type_id: roleTypeId, status: "proposed", sent_at: null, assigned_by: g.actor.userId, assigned_at: now, updated_at: now })
      .eq("id", live.id);
    if (error) return fail(error.message);
    return { ok: true, data: null };
  }
  const { error } = await g.supabase.from("retreat_volunteer_assignments").insert({
    event_id: eventId,
    user_id: userId,
    role_type_id: roleTypeId,
    assigned_by: g.actor.userId,
  });
  if (error) return fail(error.code === "23505" ? "They're already assigned to this retreat" : error.message);
  return { ok: true, data: null };
}

/** Takes someone off a retreat. Not emailed yet: just deleted. Emailed or
 * confirmed: marked removed (and off the roster), and they're told. */
export async function removeAssignmentAction(assignmentId: number): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { data: a } = await g.supabase
    .from("retreat_volunteer_assignments")
    .select("status")
    .eq("id", assignmentId)
    .maybeSingle();
  if (!a) return fail("Assignment not found");
  if (a.status === "proposed" || a.status === "declined" || a.status === "removed") {
    const { error } = await g.supabase.from("retreat_volunteer_assignments").delete().eq("id", assignmentId);
    if (error) return fail(error.message);
    return { ok: true, data: null };
  }
  const { error } = await g.supabase.rpc("admin_remove_retreat_assignment", { p_assignment_id: assignmentId });
  if (error) return fail(error.message);
  try {
    await sendAssignmentRemovedEmail(createAdminClient(), assignmentId);
  } catch (err) {
    console.error(`[retreat-volunteers] assignment ${assignmentId}: removal email failed:`, err);
    return { ok: true, data: null, notice: "Removed, but the email telling them didn't send." };
  }
  return { ok: true, data: null, notice: "Removed, and they've been emailed." };
}

/** Emails everyone with assignments in `year` not emailed yet. */
export async function sendAssignmentEmailsAction(year: number): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  try {
    const summary = await sendAssignmentEmails(createAdminClient(), year, "new");
    return { ok: true, data: null, notice: summaryNotice(summary, "assignment email") };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Sending failed");
  }
}

/** A reminder to one person about their assignments still waiting. */
export async function remindAssignmentsAction(year: number, userId: string): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  try {
    const summary = await sendAssignmentEmails(createAdminClient(), year, "reminder", [userId]);
    return { ok: true, data: null, notice: summary.sent ? "Reminder sent." : summaryNotice(summary, "reminder") };
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Sending failed");
  }
}

/** Tries again to put a confirmed assignment on the roster, optionally past
 * the registration and/or practical-check gates with a reason. */
export async function assignmentToRosterAction(
  assignmentId: number,
  reasons: { registration?: string; practicalCheck?: string } = {},
): Promise<Result> {
  const g = await admin();
  if ("error" in g) return fail(g.error);
  const { data, error } = await g.supabase.rpc("admin_retreat_assignment_to_roster", {
    p_assignment_id: assignmentId,
    p_registration_reason: reasons.registration?.trim() || null,
    p_practical_check_reason: reasons.practicalCheck?.trim() || null,
  });
  if (error) return fail(error.message);
  if (data) return { ok: true, data: null, notice: "Still not on the roster (see the note)." };
  return { ok: true, data: null, notice: "On the roster." };
}

// ---- The volunteer's own --------------------------------------------------------------------

export type SurveyAnswerInput = {
  surveyId: number;
  eventIds: number[];
  roleTypeIds: number[];
  retreatsWanted: number;
  /** Commitment id → yes/no, for the ones asked. */
  commitments: Record<string, boolean>;
  notes: string;
  /** Can they make each briefing asked: event id → briefing → yes/no. */
  briefings: BriefingAnswers;
  /** Retreat therapists: can they make the year's training? Null when not asked. */
  therapistTraining: boolean | null;
}

export async function submitSurveyAction(input: SurveyAnswerInput): Promise<Result> {
  const supabase = await createClient();
  // Available for a retreat: their profile and health form have to be
  // complete first (the form asks for what's missing and saves it before this).
  if (input.eventIds.length > 0) {
    const { data: auth } = await supabase.auth.getClaims();
    if (!auth?.claims) return fail("Please sign in again");
    const [{ data: profile }, forms] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", auth.claims.sub as string).maybeSingle(),
      loadMyHealthHistoryList(supabase),
    ]);
    const latest = forms[0] ?? null;
    const current = latest != null && healthFormCoversUntil(latest.signedAt).getTime() > Date.now();
    const problems = volunteerProfileProblems(profile, volunteerProfileFields(profile), current);
    if (problems.length > 0) return fail(problems.join(" "));
  }
  const { error } = await supabase.rpc("submit_retreat_volunteer_survey", {
    p_survey_id: input.surveyId,
    p_event_ids: input.eventIds,
    p_role_type_ids: input.roleTypeIds,
    p_retreats_wanted: input.retreatsWanted,
    p_commitments: input.commitments,
    p_briefings: input.briefings,
    p_notes: input.notes.slice(0, 2000),
    p_therapist_training: input.therapistTraining,
  });
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

export async function respondToAssignmentAction(
  assignmentId: number,
  confirm: boolean,
  reason: string,
): Promise<Result<{ status: string; rosterProblem: string | null }>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("respond_to_retreat_assignment", {
    p_assignment_id: assignmentId,
    p_confirm: confirm,
    p_reason: reason.slice(0, 1000),
  });
  if (error) return fail(error.message);
  const result = data as { status: string; roster_problem: string | null };
  if (!confirm) {
    try {
      await sendDeclineNotice(createAdminClient(), assignmentId);
    } catch (err) {
      console.error(`[retreat-volunteers] assignment ${assignmentId}: decline notice failed:`, err);
    }
  }
  return { ok: true, data: { status: result.status, rosterProblem: result.roster_problem } };
}

/** "Not serving on any retreat this year" (or, false, take it back), on
 * this survey and the year's others they're on. For themselves (no
 * `userId`), or an admin for someone else. */
export async function setSurveyNotServingAction(surveyId: number, notServing: boolean, userId?: string): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_retreat_survey_not_serving", {
    p_survey_id: surveyId,
    p_not_serving: notServing,
    p_user_id: userId ?? null,
  });
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

/** Their answer to the survey's roster question: applies to their
 * assignments to that survey's retreats, now and later. */
export async function setSurveyContactSharingAction(surveyId: number, share: boolean): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_survey_contact_sharing", { p_survey_id: surveyId, p_share: share });
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

/** One assignment's roster sharing. */
export async function setAssignmentContactSharingAction(assignmentId: number, share: boolean): Promise<Result> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("retreat_set_team_contact_sharing", {
    p_assignment_id: assignmentId,
    p_share: share,
  });
  if (error) return fail(error.message);
  return { ok: true, data: null };
}
