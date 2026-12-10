import { dateInZone, daysBetween } from "@/lib/format-date";

/**
 * Retreat volunteers: the yearly regional survey, assignments, and the
 * volunteer's confirmation (see the 2026-12-07 "Retreat volunteers" entry
 * in schema-changes.sql, where the rules live). Plain data and helpers,
 * safe in client components.
 */

/** Retreat roles the survey doesn't offer (assigned directly instead).
 * Keep in step with retreat_survey_role_type_ids(). */
export const SURVEY_EXCLUDED_ROLE_KEYS = ["volunteer_coach", "retreat_therapist"] as const;

export type AssignmentStatus = "proposed" | "sent" | "confirmed" | "declined" | "removed";

/** The statuses that hold a place: one of these per person per retreat. */
export const LIVE_ASSIGNMENT_STATUSES: AssignmentStatus[] = ["proposed", "sent", "confirmed"];

export const ASSIGNMENT_STATUS_LABELS: Record<AssignmentStatus, string> = {
  proposed: "Not emailed yet",
  sent: "Waiting for them",
  confirmed: "Confirmed",
  declined: "Declined",
  removed: "Removed",
};

/** Retreat roles that teach fishing: the instructor training question is
 * asked of people choosing one. Keep in step with
 * submit_retreat_volunteer_survey(). */
export const INSTRUCTOR_ROLE_KEYS = ["fishing_instructor", "lead_fly_fishing_instructor"] as const;

/** The survey's commitments, in the order they're asked. `askedOf`: who's
 * asked, by the roles they choose (a lead instructor can be both). The
 * column names are older than the labels: training_text is the fishing
 * instructor training. */
export const COMMITMENTS = [
  {
    key: "leadership_training",
    text: "leadership_training_text",
    answer: "leadership_training_ok",
    label: "Annual leadership team training",
    askedOf: "leadership",
  },
  { key: "training", text: "training_text", answer: "training_ok", label: "Annual fishing instructor training", askedOf: "instructor" },
  { key: "cert", text: "cert_text", answer: "cert_ok", label: "Required certifications", askedOf: "leadership" },
  { key: "prep", text: "prep_text", answer: "prep_ok", label: "Pre-retreat prep", askedOf: "leadership" },
  { key: "post", text: "post_text", answer: "post_ok", label: "Post-retreat tasks", askedOf: "leadership" },
] as const satisfies readonly { key: string; text: string; answer: string; label: string; askedOf: "leadership" | "instructor" }[];

/** Whether a commitment is asked of someone, by the roles they chose. */
export function commitmentAsked(c: (typeof COMMITMENTS)[number], chose: { leader: boolean; instructor: boolean }): boolean {
  return c.askedOf === "leadership" ? chose.leader : chose.instructor;
}

/** The certifications question's wording until the admin writes their own. */
export const DEFAULT_CERT_TEXT =
  "Leadership team members need a current First Aid/CPR/AED certification, valid through the retreat. Upload it on your Volunteer page so we have it on file.";

/** The survey's introduction when the admin hasn't written their own
 * (prefilled in the editor; shown to volunteers when it's left blank). */
export const DEFAULT_SURVEY_INTRO = `Thank you for serving with Fishing the Good Fight. We're putting together the volunteer teams for this year's retreats, and we'd like to know where you can help.

Tell us which retreats you're available for, the roles you'd like, and how many retreats you'd like to serve on this year. Then answer yes or no to each commitment.

Once the teams are set, we'll email you your assignments to confirm. Nothing is final until you confirm it. You can change your answers here until the survey closes.`;

export type CommitmentText = (typeof COMMITMENTS)[number]["text"];
export type CommitmentAnswer = (typeof COMMITMENTS)[number]["answer"];

export type SurveyTexts = Record<CommitmentText, string | null> & { intro: string | null; answer_by: string | null };

/** The briefings the survey asks about, per retreat: the all-team
 * briefing of everyone, the leadership team briefing of people choosing a
 * leadership role. Standard sessions (lib/retreats.ts STANDARD_SESSIONS),
 * asked only once the retreat has a date for them. */
export type SurveyBriefingKey = "leadership_briefing" | "team_briefing";

export const SURVEY_BRIEFING_LABELS: Record<SurveyBriefingKey, string> = {
  leadership_briefing: "Leadership team briefing",
  team_briefing: "All-team briefing",
};

/** Whether this briefing is asked of someone, by whether they chose a leadership role. */
export function briefingAsked(key: SurveyBriefingKey, leader: boolean): boolean {
  return key === "team_briefing" || leader;
}

/** Briefing answers: event id → briefing → yes/no. */
export type BriefingAnswers = Record<string, Partial<Record<SurveyBriefingKey, boolean>>>;

/** The briefings someone said they can't make at one retreat, by label. */
export function briefingsDeclined(b: BriefingAnswers | null | undefined, eventId: number): string[] {
  const here = b?.[String(eventId)] ?? {};
  return (["leadership_briefing", "team_briefing"] as const).filter((k) => here[k] === false).map((k) => SURVEY_BRIEFING_LABELS[k]);
}

export type SurveyAnswers = Record<CommitmentAnswer, boolean | null> & {
  briefings: BriefingAnswers;
  available_event_ids: number[];
  role_type_ids: number[];
  retreats_wanted: number;
  notes: string | null;
  submitted_at: string;
  updated_at: string;
};

/** The commitments someone said no to, by label. */
export function commitmentsDeclined(a: Partial<Record<CommitmentAnswer, boolean | null>>): string[] {
  return COMMITMENTS.filter((c) => a[c.answer] === false).map((c) => c.label);
}

/** A retreat's year, in its own time zone. */
export function retreatYear(startsAt: string, timeZone: string): number {
  return Number(dateInZone(new Date(startsAt), timeZone).slice(0, 4));
}

/** Whole days between two retreats' start dates (each in its own zone). */
export function daysApart(a: { starts_at: string; timezone: string }, b: { starts_at: string; timezone: string }): number {
  return Math.abs(daysBetween(dateInZone(new Date(a.starts_at), a.timezone), dateInZone(new Date(b.starts_at), b.timezone)));
}

/** Why a confirmed assignment isn't on the roster yet, in words. `who` is
 * whose eyes: the volunteer's own page, or an admin's. */
export function rosterProblemText(problem: string | null, who: "volunteer" | "admin"): string | null {
  if (!problem) return null;
  if (problem === "registration_required") {
    return who === "volunteer"
      ? "Before you're on the retreat's roster, complete your volunteer registration (it's where this year's volunteer waiver is signed)."
      : "Not on the roster yet: they haven't completed volunteer registration (where the year's volunteer waiver is signed).";
  }
  if (problem === "practical_check_required") {
    return who === "volunteer"
      ? "Before you're on the retreat's roster as an instructor, you need a practical instruction check (45 minutes on the water with an experienced instructor). Contact your chapter lead to set one up."
      : "Not on the roster yet: fishing instruction at a retreat needs a passed practical instruction check.";
  }
  return who === "volunteer" ? `You're confirmed, but we couldn't add you to the roster yet: ${problem}` : `Not on the roster yet: ${problem}`;
}

/** What a confirmation means, shown beside every Confirm button and in the email. */
export const FIRM_COMMITMENT_TEXT =
  "Confirming makes this assignment 100% firm. The retreat team and the participants are counting on every confirmed volunteer, so please confirm only if you are fully committed. If you can't commit, choose \"I can't commit\" instead.";

/** "May 14–17, 2027", or "May 30 – Jun 2, 2027": a retreat's days, in its zone. */
export function retreatDateLabel(startsAt: string, endsAt: string | null, timeZone: string): string {
  const md = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone });
  const d = new Intl.DateTimeFormat("en-US", { day: "numeric", timeZone });
  const m = new Intl.DateTimeFormat("en-US", { month: "short", timeZone });
  const start = new Date(startsAt);
  const year = dateInZone(start, timeZone).slice(0, 4);
  if (!endsAt) return `${md.format(start)}, ${year}`;
  const end = new Date(endsAt);
  if (dateInZone(start, timeZone) === dateInZone(end, timeZone)) return `${md.format(start)}, ${year}`;
  if (m.format(start) === m.format(end)) return `${md.format(start)}–${d.format(end)}, ${year}`;
  return `${md.format(start)} – ${md.format(end)}, ${year}`;
}
