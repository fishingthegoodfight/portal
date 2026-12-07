import type { SupabaseClient } from "@supabase/supabase-js";

import { adminNotificationRecipients, sendRetreatCommEmail } from "@/lib/email/send";
import {
  retreatAssignmentDeclinedNotice,
  retreatAssignmentRemovedEmail,
  retreatAssignmentsEmail,
  retreatSurveyEmail,
  type AssignmentLine,
} from "@/lib/email/retreat-volunteer-templates";
import { formatCertDate } from "@/lib/certifications";
import { getSiteUrl } from "@/lib/site-url";
import { FIRM_COMMITMENT_TEXT, retreatDateLabel, retreatYear } from "@/lib/retreat-volunteers";

/**
 * Sending the retreat volunteer emails. They go out like the retreat
 * communications: from the default sender (Retreats → Communications), so
 * replies reach a person. Called only from admin-gated actions, or (the
 * decline notice) right after the volunteer's own answer; reads with the
 * service role passed in.
 */

export const VOLUNTEER_RETREATS_PATH = "/protected/volunteer/retreats";

type Sender = { name: string; email: string | null };

async function defaultSender(admin: SupabaseClient): Promise<Sender> {
  const { data: settings } = await admin.from("retreat_settings").select("comm_default_sender_id").maybeSingle();
  const id = settings?.comm_default_sender_id as string | null | undefined;
  if (id) {
    const { data } = await admin.from("profiles").select("first_name, last_name, email").eq("id", id).maybeSingle();
    if (data) {
      const name = [data.first_name, data.last_name].filter(Boolean).join(" ").trim();
      return { name: name || "Fishing the Good Fight", email: (data.email as string | null) ?? null };
    }
  }
  return { name: "Fishing the Good Fight", email: null };
}

type Person = { id: string; first_name: string | null; last_name: string | null; email: string | null };

async function loadPeople(admin: SupabaseClient, ids: string[]): Promise<Map<string, Person>> {
  if (ids.length === 0) return new Map();
  const { data } = await admin.from("profiles").select("id, first_name, last_name, email").in("id", ids);
  return new Map(((data ?? []) as Person[]).map((p) => [p.id, p]));
}

export type SendSummary = { sent: number; failed: string[]; skipped: string[] };

/** The survey to everyone on its list it hasn't gone to yet. Stamps
 * invited_at on each one sent. */
export async function sendSurveyEmails(admin: SupabaseClient, surveyId: number): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, failed: [], skipped: [] };
  const { data: survey } = await admin
    .from("retreat_volunteer_surveys")
    .select("id, year, answer_by, region:regions(name)")
    .eq("id", surveyId)
    .maybeSingle();
  if (!survey) throw new Error("Survey not found");
  const region = (survey.region as unknown as { name: string } | null)?.name ?? "";

  const [{ data: recipientRows, error: recipientsError }, { data: peopleRows }, { data: eventIds }] = await Promise.all([
    admin.rpc("retreat_survey_recipient_ids", { p_survey_id: surveyId }),
    admin.from("retreat_volunteer_survey_people").select("user_id, invited_at").eq("survey_id", surveyId),
    admin.rpc("retreat_survey_event_ids", { p_survey_id: surveyId }),
  ]);
  if (recipientsError) throw new Error(recipientsError.message);
  const invited = new Set(
    ((peopleRows ?? []) as { user_id: string; invited_at: string | null }[]).filter((r) => r.invited_at).map((r) => r.user_id),
  );
  const toSend = ((recipientRows ?? []) as unknown[])
    .map((r) => (typeof r === "string" ? r : (Object.values(r as object)[0] as string)))
    .filter((id) => !invited.has(id));

  const ids = ((eventIds ?? []) as unknown[]).map((r) => Number(typeof r === "object" ? Object.values(r as object)[0] : r));
  const { data: events } = ids.length
    ? await admin.from("events").select("name, starts_at, ends_at, timezone").in("id", ids).order("starts_at")
    : { data: [] };
  const retreats = ((events ?? []) as { name: string; starts_at: string; ends_at: string | null; timezone: string }[]).map(
    (e) => `${e.name}, ${retreatDateLabel(e.starts_at, e.ends_at, e.timezone)}`,
  );

  const sender = await defaultSender(admin);
  const people = await loadPeople(admin, toSend);
  const url = `${getSiteUrl()}${VOLUNTEER_RETREATS_PATH}`;
  for (const id of toSend) {
    const p = people.get(id);
    if (!p?.email) {
      summary.skipped.push([p?.first_name, p?.last_name].filter(Boolean).join(" ") || id);
      continue;
    }
    const email = retreatSurveyEmail({
      recipientName: p.first_name,
      region,
      year: survey.year as number,
      answerBy: survey.answer_by ? formatCertDate(survey.answer_by as string) : null,
      retreats,
      url,
      senderName: sender.name,
    });
    try {
      await sendRetreatCommEmail({ to: p.email, senderName: sender.name, senderEmail: sender.email, ...email });
      await admin
        .from("retreat_volunteer_survey_people")
        .upsert(
          { survey_id: surveyId, user_id: id, source: "auto", invited_at: new Date().toISOString(), updated_at: new Date().toISOString() },
          { onConflict: "survey_id,user_id", ignoreDuplicates: true },
        );
      // A row that already existed ('added') keeps its source.
      await admin
        .from("retreat_volunteer_survey_people")
        .update({ invited_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("survey_id", surveyId)
        .eq("user_id", id)
        .is("invited_at", null);
      summary.sent += 1;
    } catch (err) {
      console.error(`[retreat-volunteers] survey ${surveyId}: email to ${id} failed:`, err);
      summary.failed.push(p.email);
    }
  }
  return summary;
}

type AssignmentRow = {
  id: number;
  user_id: string;
  status: string;
  event: { name: string; starts_at: string; ends_at: string | null; timezone: string } | null;
  role_type: { name: string } | null;
};

/**
 * One email per person listing their assignments for a year: the ones to
 * confirm, and any already confirmed. `mode` 'new' emails everyone with
 * assignments not emailed yet (and marks those sent); 'reminder' emails the
 * given people about the ones still waiting for them.
 */
export async function sendAssignmentEmails(
  admin: SupabaseClient,
  year: number,
  mode: "new" | "reminder",
  onlyUserIds?: string[],
): Promise<SendSummary> {
  const summary: SendSummary = { sent: 0, failed: [], skipped: [] };
  // Retreats starting from Dec of the year before to Jan after: the year
  // itself is judged in each retreat's zone below.
  const { data, error } = await admin
    .from("retreat_volunteer_assignments")
    .select("id, user_id, status, event:events!inner(name, starts_at, ends_at, timezone), role_type:volunteer_role_types(name)")
    .in("status", ["proposed", "sent", "confirmed"])
    .gte("event.starts_at", `${year - 1}-12-01`)
    .lt("event.starts_at", `${year + 1}-02-01`);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as unknown as AssignmentRow[]).filter(
    (r) => r.event && retreatYear(r.event.starts_at, r.event.timezone) === year,
  );

  const byPerson = new Map<string, AssignmentRow[]>();
  for (const r of rows) byPerson.set(r.user_id, [...(byPerson.get(r.user_id) ?? []), r]);
  const wanted = [...byPerson.entries()].filter(([userId, list]) => {
    if (onlyUserIds && !onlyUserIds.includes(userId)) return false;
    return list.some((r) => r.status === (mode === "new" ? "proposed" : "sent"));
  });

  const sender = await defaultSender(admin);
  const people = await loadPeople(admin, wanted.map(([id]) => id));
  const url = `${getSiteUrl()}${VOLUNTEER_RETREATS_PATH}`;
  for (const [userId, list] of wanted) {
    const p = people.get(userId);
    if (!p?.email) {
      summary.skipped.push([p?.first_name, p?.last_name].filter(Boolean).join(" ") || userId);
      continue;
    }
    const sorted = [...list].sort((a, b) => a.event!.starts_at.localeCompare(b.event!.starts_at));
    const lines: AssignmentLine[] = sorted.map((r) => ({
      retreat: r.event!.name,
      dates: retreatDateLabel(r.event!.starts_at, r.event!.ends_at, r.event!.timezone),
      role: r.role_type?.name ?? "Volunteer",
      state: r.status === "confirmed" ? "confirmed" : "to_confirm",
    }));
    const email = retreatAssignmentsEmail({
      recipientName: p.first_name,
      year,
      lines,
      firmText: FIRM_COMMITMENT_TEXT,
      url,
      senderName: sender.name,
      reminder: mode === "reminder",
    });
    try {
      await sendRetreatCommEmail({ to: p.email, senderName: sender.name, senderEmail: sender.email, ...email });
      const now = new Date().toISOString();
      const ids = list.filter((r) => r.status === "proposed" || r.status === "sent").map((r) => r.id);
      if (ids.length) {
        await admin
          .from("retreat_volunteer_assignments")
          .update({ status: "sent", sent_at: now, updated_at: now })
          .in("id", ids);
      }
      summary.sent += 1;
    } catch (err) {
      console.error(`[retreat-volunteers] assignments ${year}: email to ${userId} failed:`, err);
      summary.failed.push(p.email);
    }
  }
  return summary;
}

/** Tells someone they're no longer on a retreat they'd been sent. */
export async function sendAssignmentRemovedEmail(admin: SupabaseClient, assignmentId: number): Promise<void> {
  const { data } = await admin
    .from("retreat_volunteer_assignments")
    .select("user_id, event:events(name, starts_at, ends_at, timezone), role_type:volunteer_role_types(name)")
    .eq("id", assignmentId)
    .maybeSingle();
  const row = data as unknown as AssignmentRow | null;
  if (!row?.event) return;
  const p = (await loadPeople(admin, [row.user_id])).get(row.user_id);
  if (!p?.email) return;
  const sender = await defaultSender(admin);
  const email = retreatAssignmentRemovedEmail({
    recipientName: p.first_name,
    retreat: row.event.name,
    dates: retreatDateLabel(row.event.starts_at, row.event.ends_at, row.event.timezone),
    role: row.role_type?.name ?? "Volunteer",
    senderName: sender.name,
  });
  await sendRetreatCommEmail({ to: p.email, senderName: sender.name, senderEmail: sender.email, ...email });
}

/** Tells the default sender and the admin notification list about a decline. */
export async function sendDeclineNotice(admin: SupabaseClient, assignmentId: number): Promise<void> {
  const { data } = await admin
    .from("retreat_volunteer_assignments")
    .select("user_id, event_id, decline_reason, event:events(name, starts_at, ends_at, timezone), role_type:volunteer_role_types(name)")
    .eq("id", assignmentId)
    .maybeSingle();
  const row = data as unknown as (AssignmentRow & { event_id: number; decline_reason: string | null }) | null;
  if (!row?.event) return;
  const sender = await defaultSender(admin);
  const to = [...new Set([...adminNotificationRecipients(), ...(sender.email ? [sender.email] : [])].map((e) => e.toLowerCase()))];
  if (to.length === 0) return;
  const p = (await loadPeople(admin, [row.user_id])).get(row.user_id);
  const name = [p?.first_name, p?.last_name].filter(Boolean).join(" ") || p?.email || "A volunteer";
  const email = retreatAssignmentDeclinedNotice({
    person: name,
    retreat: row.event.name,
    dates: retreatDateLabel(row.event.starts_at, row.event.ends_at, row.event.timezone),
    role: row.role_type?.name ?? "Volunteer",
    reason: row.decline_reason,
    url: `${getSiteUrl()}/protected/admin/retreats/${row.event_id}/volunteers`,
  });
  for (const address of to) {
    await sendRetreatCommEmail({ to: address, senderName: "Retreat volunteers", senderEmail: null, ...email });
  }
}
