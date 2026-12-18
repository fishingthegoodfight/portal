import { addDays, dateInZone } from "@/lib/format-date";
import { zonedDateTimeToUtc } from "@/lib/timezone";
import { RETREAT_AUDIENCES, type RetreatAudience } from "@/lib/retreats";
import { checkMergeText, PARTICIPANT_ONLY_FOR_LEADERSHIP } from "@/lib/retreat-comm-merge";

/**
 * Retreat communications (2026-12-02 "Retreat communications, part 1" entry
 * in schema-changes.sql): the emails and texts that go out before and after
 * a retreat. A template in the library (retreat_comm_templates) applies to
 * every retreat; one retreat can switch it off, replace it with its own
 * copy, or add one-offs (retreat_comms).
 *
 * Shared by the admin pages and (part 2) the scheduler. No server imports:
 * the editor runs the validation and timing here too.
 */

export const COMM_CHANNELS = ["email", "text"] as const;
export type CommChannel = (typeof COMM_CHANNELS)[number];

export const COMM_ANCHORS = [
  "start",
  "end",
  "balance_due",
  "registration",
  "leadership_briefing",
  "team_briefing",
  "post_retreat_group",
  "confirmed",
  "waitlisted",
] as const;
export type CommAnchor = (typeof COMM_ANCHORS)[number];
export const ANCHOR_LABELS: Record<CommAnchor, string> = {
  start: "the retreat starts",
  end: "the retreat ends",
  balance_due: "the balance due date",
  registration: "each person registers",
  leadership_briefing: "the leadership team briefing",
  team_briefing: "the all-team briefing",
  post_retreat_group: "the post-retreat group",
  confirmed: "someone's registration is confirmed",
  waitlisted: "someone joins the waitlist",
};

/** The anchors that send the moment something happens to one person's
 * registration (lib/retreat-registration-comms.ts), not on a schedule: to
 * that person only, straight away. The scheduler leaves them alone. */
export const INSTANT_ANCHORS = ["confirmed", "waitlisted"] as const;
export type InstantAnchor = (typeof INSTANT_ANCHORS)[number];
export const isInstantAnchor = (a: string): a is InstantAnchor => (INSTANT_ANCHORS as readonly string[]).includes(a);

/** What an instant communication always is, whatever the editor sent:
 * to the person it's about, straight away, once. */
export function fixInstant(c: CommContent): CommContent {
  if (!isInstantAnchor(c.anchor)) return c;
  return {
    ...c,
    audiences: ["participants"],
    role_keys: [],
    condition: null,
    direction: "after",
    offset_days: 0,
    offset_minutes: null,
    repeat_every_days: null,
    repeat_until_days: null,
    catch_up: false,
  };
}

/** The anchors that are one of a retreat's standard online meetings
 * (STANDARD_SESSIONS keys). A message counted from one can also be timed
 * in hours and minutes from when it starts (offset_minutes). */
export const MEETING_ANCHORS = ["leadership_briefing", "team_briefing", "post_retreat_group"] as const;
export type MeetingAnchor = (typeof MEETING_ANCHORS)[number];
export const isMeetingAnchor = (a: string): a is MeetingAnchor => (MEETING_ANCHORS as readonly string[]).includes(a);

/** The longest "hours and minutes" timing: a week. */
export const OFFSET_MINUTES_MAX = 7 * 24 * 60;

export const COMM_CONDITIONS = ["precheck_not_done", "balance_owed"] as const;
export type CommCondition = (typeof COMM_CONDITIONS)[number];
export const CONDITION_LABELS: Record<CommCondition, string> = {
  precheck_not_done: "Only participants whose pre-retreat check-in isn't done",
  balance_owed: "Only participants who still owe a balance",
};

/** The leadership roles, in the order they're listed, with the merge field
 * prefix each one's details use ({therapist_name}, {coach_phone}, …). */
export const LEADERSHIP_ROLES = [
  { key: "retreat_lead", prefix: "lead", label: "Retreat Lead" },
  { key: "retreat_therapist", prefix: "therapist", label: "Retreat Therapist" },
  { key: "logistics_coordinator", prefix: "logistics", label: "Logistics Coordinator" },
  { key: "lead_fly_fishing_instructor", prefix: "lead_instructor", label: "Lead Fishing Instructor" },
  { key: "volunteer_coach", prefix: "coach", label: "Volunteer Coach" },
] as const;
export type LeadershipRoleKey = (typeof LEADERSHIP_ROLES)[number]["key"];
export const isLeadershipRoleKey = (v: string): v is LeadershipRoleKey => LEADERSHIP_ROLES.some((r) => r.key === v);

/** "default" is the person set as the default sender (retreat_settings). */
export type CommSender = "default" | LeadershipRoleKey;
export const senderLabel = (sender: string, defaultName: string | null): string =>
  sender === "default"
    ? defaultName
      ? `${defaultName} (default sender)`
      : "The default sender"
    : (LEADERSHIP_ROLES.find((r) => r.key === sender)?.label ?? sender);

export type CommContent = {
  name: string;
  channel: CommChannel;
  audiences: RetreatAudience[];
  role_keys: string[];
  condition: CommCondition | null;
  anchor: CommAnchor;
  direction: "before" | "after";
  offset_days: number;
  /** "09:00" (the database's "09:00:00" is trimmed). */
  send_time: string;
  /** Counted from a meeting only: this many minutes before or after it
   * starts, instead of offset_days at send_time. Null for days. */
  offset_minutes: number | null;
  repeat_every_days: number | null;
  repeat_until_days: number | null;
  catch_up: boolean;
  sender: string;
  subject: string;
  body: string;
};

export const COMM_CONTENT_COLUMNS =
  "name, channel, audiences, role_keys, condition, anchor, direction, offset_days, send_time, offset_minutes, repeat_every_days, repeat_until_days, catch_up, sender, subject, body";

export type CommTemplateRow = CommContent & { id: number; active: boolean; updated_at: string };
export const COMM_TEMPLATE_COLUMNS = `id, active, updated_at, ${COMM_CONTENT_COLUMNS}`;

/** A retreat_comms row: the content columns are null unless customized. */
export type RetreatCommRow = { [K in keyof CommContent]: CommContent[K] | null } & {
  id: number;
  event_id: number;
  template_id: number | null;
  disabled: boolean;
  customized: boolean;
  updated_at: string;
};
export const RETREAT_COMM_COLUMNS = `id, event_id, template_id, disabled, customized, updated_at, ${COMM_CONTENT_COLUMNS}`;

export const BLANK_CONTENT: CommContent = {
  name: "",
  channel: "email",
  audiences: ["participants"],
  role_keys: [],
  condition: null,
  anchor: "start",
  direction: "before",
  offset_days: 7,
  send_time: "09:00",
  offset_minutes: null,
  repeat_every_days: null,
  repeat_until_days: null,
  catch_up: true,
  sender: "default",
  subject: "",
  body: "",
};

/** A row's content, tidied: the time without seconds, arrays never null. */
export function normalizeContent(row: { [K in keyof CommContent]: CommContent[K] | null }): CommContent {
  return {
    name: row.name ?? "",
    channel: row.channel ?? "email",
    audiences: (row.audiences ?? []).filter((a): a is RetreatAudience => (RETREAT_AUDIENCES as readonly string[]).includes(a)),
    role_keys: row.role_keys ?? [],
    condition: row.condition ?? null,
    anchor: row.anchor ?? "start",
    direction: row.direction ?? "before",
    offset_days: row.offset_days ?? 0,
    send_time: (row.send_time ?? "09:00").slice(0, 5),
    offset_minutes: row.offset_minutes ?? null,
    repeat_every_days: row.repeat_every_days ?? null,
    repeat_until_days: row.repeat_until_days ?? null,
    catch_up: row.catch_up ?? true,
    sender: row.sender ?? "default",
    subject: row.subject ?? "",
    body: row.body ?? "",
  };
}

/** One communication as a retreat will send it. `key` is "t{templateId}"
 * for one from the library (customized or not), "c{commId}" for a one-off. */
export type ResolvedComm = {
  key: string;
  templateId: number | null;
  commId: number | null;
  source: "template" | "customized" | "one-off";
  disabled: boolean;
  content: CommContent;
};

/** The library's active templates plus this retreat's rows, as it will
 * send them, in send order. An archived template is left out unless this
 * retreat has its own customized copy. */
export function resolveRetreatComms(templates: CommTemplateRow[], rows: RetreatCommRow[]): ResolvedComm[] {
  const byTemplate = new Map(rows.filter((r) => r.template_id != null).map((r) => [r.template_id as number, r]));
  const out: ResolvedComm[] = [];
  for (const t of templates) {
    const own = byTemplate.get(t.id);
    if (own?.customized) {
      out.push({ key: `t${t.id}`, templateId: t.id, commId: own.id, source: "customized", disabled: own.disabled, content: normalizeContent(own) });
    } else if (t.active) {
      out.push({ key: `t${t.id}`, templateId: t.id, commId: own?.id ?? null, source: "template", disabled: own?.disabled ?? false, content: normalizeContent(t) });
    }
  }
  for (const r of rows) {
    if (r.template_id == null) {
      out.push({ key: `c${r.id}`, templateId: null, commId: r.id, source: "one-off", disabled: r.disabled, content: normalizeContent(r) });
    }
  }
  return sortByTiming(out, (c) => c.content);
}

/** Where on the retreat's timeline a communication falls, for sorting:
 * balance due and registration first, then before the start, then after
 * the end; within each, earliest first. */
function timelineRank(c: Pick<CommContent, "anchor" | "direction" | "offset_days" | "send_time" | "offset_minutes">): number {
  // The meetings, roughly where they fall: the briefings the Monday before
  // the start, the group the Tuesday after the end.
  const base = {
    confirmed: -2_000,
    waitlisted: -1_000,
    registration: 0,
    balance_due: 1_000_000,
    leadership_briefing: 2_000_000 - 4 * 1440,
    team_briefing: 2_000_000 - 4 * 1440 + 30,
    start: 2_000_000,
    end: 3_000_000,
    post_retreat_group: 3_000_000 + 2 * 1440,
  }[c.anchor];
  if (c.offset_minutes != null && isMeetingAnchor(c.anchor)) {
    return base + 17 * 60 + (c.direction === "before" ? -c.offset_minutes : c.offset_minutes);
  }
  const signed = c.direction === "before" ? -c.offset_days : c.offset_days;
  const minutes = Number(c.send_time.slice(0, 2)) * 60 + Number(c.send_time.slice(3, 5));
  return base + signed * 1440 + minutes;
}

export function sortByTiming<T>(items: T[], content: (item: T) => CommContent): T[] {
  return [...items].sort((a, b) => timelineRank(content(a)) - timelineRank(content(b)));
}

/** "9:00 AM" from "09:00". */
export function clockLabel(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function daysLabel(days: number, direction: "before" | "after", anchor: CommAnchor): string {
  if (days === 0) return `the day ${isMeetingAnchor(anchor) ? "of " : ""}${ANCHOR_LABELS[anchor]}`;
  return `${days} day${days === 1 ? "" : "s"} ${direction} ${ANCHOR_LABELS[anchor]}`;
}

/** "1 hour 30 minutes", "45 minutes", "2 days". */
export function minutesLabel(total: number): string {
  if (total === 0) return "0 minutes";
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  const part = (n: number, unit: string) => (n ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : []);
  return [...part(d, "day"), ...part(h, "hour"), ...part(m, "minute")].join(" ");
}

/** "21 days before the retreat starts, at 9:00 AM; again every 2 days
 * until 16 days before". */
export function describeTiming(c: CommContent): string {
  if (isInstantAnchor(c.anchor)) return `right away, when ${ANCHOR_LABELS[c.anchor]}`;
  if (c.offset_minutes != null && isMeetingAnchor(c.anchor)) {
    return c.offset_minutes === 0
      ? `when ${ANCHOR_LABELS[c.anchor]} starts`
      : `${minutesLabel(c.offset_minutes)} ${c.direction} ${ANCHOR_LABELS[c.anchor]} starts`;
  }
  const first = `${daysLabel(c.offset_days, c.direction, c.anchor)}, at ${clockLabel(c.send_time)}`;
  if (c.repeat_every_days == null || c.repeat_until_days == null) return first;
  const until = c.repeat_until_days === 0 ? `the day ${ANCHOR_LABELS[c.anchor]}` : `${c.repeat_until_days} days ${c.direction}`;
  return `${first}; again every ${c.repeat_every_days === 1 ? "day" : `${c.repeat_every_days} days`} until ${until}`;
}

/** The day offsets it goes out on (the first, then each repeat), counted
 * the way the timing reads: days before or after the anchor. */
export function sendOffsets(c: Pick<CommContent, "direction" | "offset_days" | "repeat_every_days" | "repeat_until_days">): number[] {
  const out = [c.offset_days];
  if (c.repeat_every_days == null || c.repeat_until_days == null) return out;
  const step = c.repeat_every_days;
  if (c.direction === "before") {
    for (let d = c.offset_days - step; d >= c.repeat_until_days; d -= step) out.push(d);
  } else {
    for (let d = c.offset_days + step; d <= c.repeat_until_days; d += step) out.push(d);
  }
  return out.slice(0, 60);
}

/** The local dates a retreat's anchors fall on ("2027-05-14"), and when
 * each standard meeting starts (an instant), if it's scheduled. */
export type RetreatAnchors = {
  start: string;
  end: string;
  balance_due: string | null;
  meetings: Partial<Record<MeetingAnchor, string>>;
};

export function retreatAnchors(
  retreat: { starts_at: string; ends_at: string | null; timezone: string },
  balanceDue: string | null,
  sessions: { standard_key: string | null; starts_at: string }[] = [],
): RetreatAnchors {
  const meetings: Partial<Record<MeetingAnchor, string>> = {};
  for (const s of sessions) if (s.standard_key && isMeetingAnchor(s.standard_key)) meetings[s.standard_key] = s.starts_at;
  return {
    start: dateInZone(new Date(retreat.starts_at), retreat.timezone),
    end: dateInZone(new Date(retreat.ends_at ?? retreat.starts_at), retreat.timezone),
    balance_due: balanceDue,
    meetings,
  };
}

/** When the meeting it's counted from starts, for one counted from a
 * meeting; null otherwise, or when that meeting isn't scheduled. */
export function meetingStart(c: Pick<CommContent, "anchor">, anchors: RetreatAnchors): Date | null {
  if (!isMeetingAnchor(c.anchor)) return null;
  const at = anchors.meetings[c.anchor];
  return at ? new Date(at) : null;
}

/** When it goes out at this retreat: one instant per send (the first, then
 * each repeat). Null for a registration-anchored one (that's per person:
 * see sendTimesFrom). */
export function sendTimes(c: CommContent, anchors: RetreatAnchors, timeZone: string): Date[] | null {
  if (c.anchor === "registration" || isInstantAnchor(c.anchor)) return null;
  if (isMeetingAnchor(c.anchor)) {
    const at = meetingStart(c, anchors);
    if (!at) return [];
    if (c.offset_minutes != null) {
      return [new Date(at.getTime() + (c.direction === "before" ? -1 : 1) * c.offset_minutes * 60_000)];
    }
    return sendTimesFrom(c, dateInZone(at, timeZone), timeZone);
  }
  const anchor = anchors[c.anchor];
  if (!anchor) return [];
  return sendTimesFrom(c, anchor, timeZone);
}

/** Same, counted from a given local date (a person's registration date). */
export function sendTimesFrom(c: CommContent, anchorDate: string, timeZone: string): Date[] {
  return sendOffsets(c).map((d) =>
    zonedDateTimeToUtc(addDays(anchorDate, c.direction === "before" ? -d : d), c.send_time, timeZone),
  );
}

/** Its recipients in words: "Participants, Retreat Therapist". */
export function describeRecipients(
  c: Pick<CommContent, "audiences" | "role_keys" | "condition" | "anchor">,
  roleNames: Map<string, string>,
): string {
  if (c.anchor === "confirmed") return "The person whose registration was confirmed";
  if (c.anchor === "waitlisted") return "The person who joined the waitlist";
  const groups = { participants: "Participants", volunteers: "All volunteers", leadership: "Leadership team" } as const;
  const parts = [...c.audiences.map((a) => groups[a]), ...c.role_keys.map((k) => roleNames.get(k) ?? k)];
  return parts.join(", ") + (c.condition ? ` (${c.condition === "precheck_not_done" ? "check-in not done" : "balance owed"})` : "");
}

/** A text's longest body (Twilio sends up to 1,600 characters). */
export const TEXT_MAX = 1400;

/** Why this content can't be saved, or null. `roleKeys` are the retreat
 * role keys that exist. */
export function validateCommContent(c: CommContent, roleKeys: Set<string>): string | null {
  if (!c.name.trim()) return "Give it a name";
  if (c.name.trim().length > 120) return "The name is too long";
  if (!COMM_CHANNELS.includes(c.channel)) return "Choose email or text";
  if (c.audiences.length + c.role_keys.length === 0) return "Choose who it goes to";
  if (c.role_keys.some((k) => !roleKeys.has(k))) return "One of the roles doesn't exist";
  if (!COMM_ANCHORS.includes(c.anchor)) return "Choose when it's counted from";
  if (c.anchor === "registration" && c.direction !== "after") return "Counted from registration, it can only go after";
  if (isInstantAnchor(c.anchor)) {
    const fixed = fixInstant(c);
    const same = (Object.keys(fixed) as (keyof CommContent)[]).every((k) => JSON.stringify(fixed[k]) === JSON.stringify(c[k]));
    if (!same) return "A message sent as someone registers goes to that person only, straight away";
  }
  if (!Number.isInteger(c.offset_days) || c.offset_days < 0 || c.offset_days > 365) return "Days has to be a whole number from 0 to 365";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.send_time)) return "Choose a time of day";
  if (c.offset_minutes != null) {
    if (!isMeetingAnchor(c.anchor)) return "Hours and minutes are only for messages counted from a meeting";
    if (!Number.isInteger(c.offset_minutes) || c.offset_minutes < 0 || c.offset_minutes > OFFSET_MINUTES_MAX) {
      return "The time from the meeting has to be from 0 minutes to 7 days";
    }
    if (c.repeat_every_days != null) return "A message timed in hours and minutes can't repeat";
  }
  if ((c.repeat_every_days == null) !== (c.repeat_until_days == null)) return "A repeat needs both how often and until when";
  if (c.repeat_every_days != null && c.repeat_until_days != null) {
    if (!Number.isInteger(c.repeat_every_days) || c.repeat_every_days < 1 || c.repeat_every_days > 60) return "Repeat every 1 to 60 days";
    if (!Number.isInteger(c.repeat_until_days) || c.repeat_until_days < 0 || c.repeat_until_days > 365) return "The repeat's end has to be 0 to 365 days";
    if (c.direction === "before" ? c.repeat_until_days >= c.offset_days : c.repeat_until_days <= c.offset_days) {
      return c.direction === "before"
        ? "The repeat has to stop fewer days before than the first send"
        : "The repeat has to stop more days after than the first send";
    }
  }
  if (c.condition && !COMM_CONDITIONS.includes(c.condition)) return "That condition doesn't exist";
  if (c.condition && (c.audiences.length !== 1 || c.audiences[0] !== "participants" || c.role_keys.length > 0)) {
    return "That condition is only for messages to participants alone";
  }
  if (c.sender !== "default" && !isLeadershipRoleKey(c.sender)) return "Choose who it's from";
  if (c.channel === "email") {
    if (!c.subject.trim()) return "Give it a subject";
    if (c.subject.length > 200) return "The subject is too long";
  }
  if (!c.body.trim()) return "Write the message";
  if (c.body.length > (c.channel === "text" ? TEXT_MAX : 20000)) {
    return c.channel === "text" ? `A text can be at most ${TEXT_MAX} characters` : "The message is too long";
  }
  for (const text of c.channel === "email" ? [c.subject, c.body] : [c.body]) {
    const problem = checkMergeText(text);
    if (problem) return problem;
  }
  const usesParticipantList = PARTICIPANT_ONLY_FOR_LEADERSHIP.some((f) => `${c.subject}\n${c.body}`.includes(`{${f}}`));
  if (usesParticipantList && !leadershipOnly(c)) {
    return "The participant list can only go to the leadership team (tick only Leadership team or leadership roles)";
  }
  return null;
}

/** Goes only to leadership: the leadership group and/or leadership roles. */
export function leadershipOnly(c: Pick<CommContent, "audiences" | "role_keys">): boolean {
  return c.audiences.every((a) => a === "leadership") && c.role_keys.every(isLeadershipRoleKey);
}
