import { dateInZone, daysBetween } from "@/lib/format-date";

/**
 * Retreat volunteers: the yearly regional survey, assignments, and the
 * volunteer's confirmation (see the 2026-12-07 "Retreat volunteers" entry
 * in schema-changes.sql, where the rules live). Plain data and helpers,
 * safe in client components.
 */

/** Retreat roles the survey doesn't offer (assigned directly instead). Retreat
 * Therapist is offered, but only to people approved for it.
 * Keep in step with retreat_survey_role_type_ids(). */
export const SURVEY_EXCLUDED_ROLE_KEYS = ["volunteer_coach"] as const;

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

/** Retreat roles that teach fishing: commitments for "instructors" are
 * asked of people choosing one. Keep in step with
 * submit_retreat_volunteer_survey(). */
export const INSTRUCTOR_ROLE_KEYS = ["fishing_instructor", "lead_fly_fishing_instructor"] as const;

/** The survey's introduction when the admin hasn't written their own
 * (prefilled in the editor; shown to volunteers when it's left blank). */
export const DEFAULT_SURVEY_INTRO = `Thank you for serving with Fishing the Good Fight. We're putting together the volunteer teams for this year's retreats, and we'd like to know where you can help.

Tell us which retreats you're available for, the roles you'd like, and how many retreats you'd like to serve on this year. Then answer yes or no to each commitment.

Once the teams are set, we'll email you your assignments to confirm. Nothing is final until you confirm it. You can change your answers here until the survey closes.`;

/** When a commitment falls, which is how the survey groups them. */
export type CommitmentWhen = "training" | "before" | "during" | "after";

export const COMMITMENT_GROUPS: { when: CommitmentWhen; label: string }[] = [
  { when: "training", label: "Training and certification" },
  { when: "before", label: "Before the retreat" },
  { when: "during", label: "At the retreat" },
  { when: "after", label: "After the retreat" },
];

/**
 * One commitment on a survey (retreat_volunteer_surveys.commitments; see the
 * 2026-12-10 "commitments as a list" entry in schema-changes.sql). `who`:
 * "everyone", "leadership" (a retreat_leadership role), "instructors"
 * (INSTRUCTOR_ROLE_KEYS), or one role's key. Volunteers answer yes or no
 * to each one asked of a role they chose.
 */
export type SurveyCommitment = {
  id: string;
  when: CommitmentWhen;
  who: string;
  /** Short, for admins' "Said no to" lists. */
  label: string;
  text: string;
};

/** The standard list, pre-loaded on new surveys. The SQL entry above seeded
 * existing surveys with the same list: keep the two in step. */
export const DEFAULT_COMMITMENTS: SurveyCommitment[] = [
  {
    id: "leadership_training",
    when: "training",
    who: "leadership",
    label: "Annual leadership team training",
    text: "Complete this year's leadership team training before the retreat.",
  },
  {
    id: "instructor_training",
    when: "training",
    who: "instructors",
    label: "Annual fishing instructor training",
    text: "Complete this year's fishing instructor training before the retreat.",
  },
  {
    id: "cert",
    when: "training",
    who: "leadership",
    label: "First Aid/CPR/AED certification",
    text: "Leadership team members need a current First Aid/CPR/AED certification, valid through the retreat. Upload it on your Volunteer page so we have it on file.",
  },
  {
    id: "participant_communication",
    when: "before",
    who: "retreat_lead",
    label: "Communication before the retreat",
    text: "Send the pre-retreat communication to the participants and the volunteers.",
  },
  {
    id: "equipment_inventory",
    when: "before",
    who: "leadership",
    label: "Equipment inventory and loading",
    text: "The week of the retreat, meet to inventory all the equipment and load it.",
  },
  {
    id: "supplies_and_food",
    when: "before",
    who: "leadership",
    label: "Supplies and food",
    text: "The week of the retreat, buy any missing supplies and all the food.",
  },
  {
    id: "briefing_prep",
    when: "before",
    who: "leadership",
    label: "All-team briefing prep",
    text: "Prepare for the all-team briefing on the Monday before the retreat.",
  },
  {
    id: "river_conditions",
    when: "before",
    who: "lead_fly_fishing_instructor",
    label: "River conditions",
    text: "Check the river conditions before the all-team briefing.",
  },
  {
    id: "instructor_hours",
    when: "during",
    who: "instructors",
    label: "Retreat hours",
    text: "Be at the retreat from 9:00 AM on the first day through 4:30 PM on the last day. The 9:00 AM start is for scouting the river: highly encouraged, but optional. Arriving by 4:30 PM on the first day is firm.",
  },
  {
    id: "leadership_hours",
    when: "during",
    who: "leadership",
    label: "Retreat hours: leadership team",
    text: "Be at the retreat housing by 3:00 PM on the first day, and stay through 4:30 PM on the last day.",
  },
  {
    id: "lead_instructor_scouting",
    when: "during",
    who: "lead_fly_fishing_instructor",
    label: "River scouting",
    text: "Be at the retreat water at 9:00 AM on the first day to run the volunteer river scouting.",
  },
  {
    id: "equipment_storage",
    when: "after",
    who: "everyone",
    label: "Equipment back in storage",
    text: "After the retreat, inventory all the equipment and store it back in the storage locker.",
  },
  {
    id: "fishing_equipment_care",
    when: "after",
    who: "lead_fly_fishing_instructor",
    label: "Fishing equipment cleaned and dried",
    text: "After the retreat, clean and dry all the fishing equipment, and return it clean and dry.",
  },
];

/** Whether a commitment is asked of someone, by the roles they chose. */
export function commitmentAsked(
  c: Pick<SurveyCommitment, "who" | "text">,
  chose: { leader: boolean; roleKeys: string[] },
): boolean {
  if (!c.text.trim()) return false;
  if (c.who === "everyone") return true;
  if (c.who === "leadership") return chose.leader;
  if (c.who === "instructors") return chose.roleKeys.some((k) => (INSTRUCTOR_ROLE_KEYS as readonly string[]).includes(k));
  return chose.roleKeys.includes(c.who);
}

/** "Leadership team", "Fishing instructors", a role's name, ... */
export function commitmentWhoLabel(who: string, roles: { key: string; name: string }[]): string {
  if (who === "everyone") return "Everyone";
  if (who === "leadership") return "Leadership team";
  if (who === "instructors") return "Fishing instructors";
  return roles.find((r) => r.key === who)?.name ?? who;
}

/** The commitments someone said no to, by label. */
export function commitmentsDeclined(items: SurveyCommitment[], answers: Record<string, boolean> | null | undefined): string[] {
  return items.filter((c) => answers?.[c.id] === false).map((c) => c.label);
}

/** The meetings the survey asks about, per retreat: the all-team
 * briefing of everyone, the leadership team briefing of people choosing a
 * leadership role, the post-retreat group of people choosing Retreat
 * Therapist. Standard sessions (lib/retreats.ts STANDARD_SESSIONS), asked
 * only once the retreat has a date for them. Keep in step with
 * submit_retreat_volunteer_survey(). */
export const SURVEY_BRIEFING_KEYS = ["leadership_briefing", "team_briefing", "post_retreat_group"] as const;
export type SurveyBriefingKey = (typeof SURVEY_BRIEFING_KEYS)[number];

export const SURVEY_BRIEFING_LABELS: Record<SurveyBriefingKey, string> = {
  leadership_briefing: "Leadership team briefing",
  team_briefing: "All-team briefing",
  post_retreat_group: "Post-retreat group",
};

/** Whether this meeting is asked of someone, by the roles they chose. */
export function briefingAsked(key: SurveyBriefingKey, chose: { leader: boolean; therapist: boolean }): boolean {
  if (key === "post_retreat_group") return chose.therapist;
  return key === "team_briefing" || chose.leader;
}

/** Briefing answers: event id → briefing → yes/no. */
export type BriefingAnswers = Record<string, Partial<Record<SurveyBriefingKey, boolean>>>;

/** The briefings someone said they can't make at one retreat, by label. */
export function briefingsDeclined(b: BriefingAnswers | null | undefined, eventId: number): string[] {
  const here = b?.[String(eventId)] ?? {};
  return SURVEY_BRIEFING_KEYS.filter((k) => here[k] === false).map((k) => SURVEY_BRIEFING_LABELS[k]);
}

export type SurveyAnswers = {
  available_event_ids: number[];
  role_type_ids: number[];
  retreats_wanted: number;
  /** Commitment id → yes/no, for the ones asked. */
  commitment_answers: Record<string, boolean>;
  briefings: BriefingAnswers;
  notes: string | null;
  /** Retreat therapists: can they make the year's training? Null when it
   * wasn't asked, or the training has moved since they answered. */
  therapist_training_ok?: boolean | null;
  submitted_at: string;
  updated_at: string;
  /** "Not serving on any retreat this year": no retreats, no roles. */
  not_serving?: boolean;
  /** The admin who marked it; null when they said so themselves. */
  not_serving_marked_by?: string | null;
};

export const THERAPIST_ROLE_KEY = "retreat_therapist";
export const THERAPIST_TRAINING_LABEL = "Retreat therapist training";

/** The year's retreat therapist training (retreat_therapist_trainings). */
export type TherapistTraining = { starts_at: string; ends_at: string | null; timezone: string };

/** What someone available as a retreat therapist hasn't said yes or no to:
 * the training, and the post-retreat groups of their retreats. These get
 * their dates (or move) after some have already answered. `retreats`: the
 * survey's retreats whose post-retreat group has a date. */
export function therapistUnconfirmed(
  a: SurveyAnswers,
  asks: { therapistRoleId: number | null; training: boolean; retreats: { id: number; name: string }[] },
): string[] {
  const events = a.available_event_ids.map(Number);
  if (a.not_serving || events.length === 0 || asks.therapistRoleId == null) return [];
  if (!a.role_type_ids.map(Number).includes(asks.therapistRoleId)) return [];
  return [
    ...(asks.training && a.therapist_training_ok == null ? [THERAPIST_TRAINING_LABEL] : []),
    ...asks.retreats
      .filter((r) => events.includes(r.id) && a.briefings?.[String(r.id)]?.post_retreat_group == null)
      .map((r) => `${SURVEY_BRIEFING_LABELS.post_retreat_group} (${r.name})`),
  ];
}

// ---- Reminders to answer the survey ----------------------------------------------------------

/** How often the automatic reminders can go (retreat_volunteer_surveys.remind_every_days). */
export const SURVEY_REMINDER_DAYS = [3, 5, 7, 10, 14] as const;
/** The most automatic reminders one person gets for a survey with no answer-by date. */
export const SURVEY_REMINDER_MAX = 4;
/** On the last day or two before the answer-by date, one more goes to
 * anyone who hasn't had an email for this many days. */
const LAST_CALL_GAP_DAYS = 3;

/** Whether someone who hasn't answered is due an automatic reminder today.
 * They carry on after the answer-by date (worded as overdue) until the
 * person answers, the survey closes, or its last retreat has started.
 * All dates "YYYY-MM-DD", Mountain time. */
export function surveyReminderDue(p: {
  today: string;
  everyDays: number | null;
  answerBy: string | null;
  /** When they were last emailed: the survey itself, or any reminder. */
  lastEmailed: string;
  autoReminders: number;
}): boolean {
  if (p.everyDays == null) return false;
  const since = daysBetween(p.lastEmailed, p.today);
  if (p.answerBy) {
    const left = daysBetween(p.today, p.answerBy);
    if (left >= 0 && left <= 1 && since >= LAST_CALL_GAP_DAYS) return true;
  } else if (p.autoReminders >= SURVEY_REMINDER_MAX) {
    return false;
  }
  return since >= p.everyDays;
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

// ---- About you: the bio and photo participants see ("Meet your team") ----------------------------

/** Longest bio (profiles.bio; the database checks the same). */
export const BIO_MAX_CHARS = 800;
/** Shortest bio that counts as "on file" for the roles that need one.
 * Keep in step with submit_retreat_volunteer_survey(). */
export const BIO_MIN_CHARS = 40;
/** Roles that must have a bio and a photo to answer the survey with them. */
export const BIO_REQUIRED_ROLE_KEYS = ["retreat_lead", "retreat_therapist"] as const;

/** What to write, for most of the team. */
export const BIO_GUIDANCE =
  "A few sentences that the participants will read before the retreat: your connection to Fishing the Good Fight, your time on the water, and why you serve.";
/** What to write, for a retreat therapist. */
export const THERAPIST_BIO_GUIDANCE =
  "A few sentences that the participants will read before the retreat: your professional background (your licensure, areas of focus, years in practice, and experience with groups like this one), and a little about you outside your work.";
/** Who sees it, in words. */
export const BIO_AUDIENCE =
  "Your bio and photo are shown to the participants and the team of each retreat you're confirmed for. Never public.";
