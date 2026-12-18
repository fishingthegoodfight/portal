import type { SupabaseClient } from "@supabase/supabase-js";

import { loadRegionsAndChapters } from "@/lib/chapters";
import { formatPhoneNumber } from "@/lib/phone";
import { formatPrice, balanceDueDate, fishingAddress, fishingMapUrl, lodgingAddress, lodgingMapUrl, regionName, RETREAT_DETAILS_COLUMNS, RETREAT_SESSION_COLUMNS, STANDARD_SESSIONS, type RetreatAudience, type RetreatDetails, type RetreatSession } from "@/lib/retreats";
import { getSiteUrl } from "@/lib/site-url";
import {
  ANCHOR_LABELS,
  isInstantAnchor,
  isLeadershipRoleKey,
  isMeetingAnchor,
  LEADERSHIP_ROLES,
  retreatAnchors,
  sendTimes,
  type CommContent,
  type RetreatAnchors,
} from "@/lib/retreat-comms";
import { applyMerge, fieldLabel, personalEmailHtml, plainText, textSignOff, type MergeValues } from "@/lib/retreat-comm-merge";

/**
 * Everything a retreat's communications are filled in from, loaded once per
 * retreat: the retreat and its details, its people (confirmed participants,
 * confirmed volunteers by role, the leadership team), each participant's
 * pre-check and balance, and the default sender. Then, per communication:
 * who it goes to, who it's from, and each person's merge values.
 *
 * Takes the caller's client: the admin pages pass the signed-in admin's
 * (RLS lets admins read all of this). Nothing here reads health data: the
 * pre-check is only its state ("done" or not).
 */

export type CommPerson = {
  userId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  smsConsent: boolean;
  participant: boolean;
  volunteer: boolean;
  leadership: boolean;
  /** Retreat role keys they hold here (volunteer_role_types.key). */
  roleKeys: string[];
  roleNames: string[];
  /** Participants: "done", "needs_confirm", "missing"; else null. */
  precheck: string | null;
  /** Participants: what's still owed; else null. */
  balanceCents: number | null;
  ownRoom: boolean;
  /** Asked for their own room and it hasn't been decided yet. */
  roomRequested: boolean;
  /** Participants: the local date they registered. */
  registeredOn: string | null;
  /** When they joined this retreat (confirmed, or signed up to volunteer);
   * null when unknown (the retreat's own lead). Late joiners are caught up. */
  joinedAt: string | null;
  /** Said yes to sharing their contact info with the others: participants
   * on their registration, the team on their assignment. */
  shareContact: boolean;
};

export type CommSenderInfo = { userId: string; name: string; firstName: string; email: string | null; phone: string | null };

export type RetreatCommContext = {
  retreat: { id: number; name: string; starts_at: string; ends_at: string | null; timezone: string; status: string };
  anchors: RetreatAnchors;
  people: CommPerson[];
  /** Who holds each leadership role here (the first, if several). */
  leaders: Partial<Record<string, CommPerson>>;
  defaultSender: CommSenderInfo | null;
  roleNames: Map<string, string>;
  /** Merge values that are the same for everyone. */
  shared: MergeValues;
  sessions: RetreatSession[];
};

const fullName = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`.trim();

function dayLabel(date: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${date}T12:00:00Z`),
  );
}

function rangeLabel(start: string, end: string): string {
  const d = (s: string) => new Date(`${s}T12:00:00Z`);
  const md = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const year = start.slice(0, 4);
  if (start === end) return `${md.format(d(start))}, ${year}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${md.format(d(start))} – ${Number(end.slice(8, 10))}, ${year}`;
  return `${md.format(d(start))} – ${md.format(d(end))}, ${end.slice(0, 4)}`;
}

function timeLabel(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(instant));
}

/** One standard meeting as one merge value ({team_briefing}): "Monday,
 * May 10, 5:30 – 6:30 PM MDT – join online", the last part a link. Empty
 * when it isn't set up yet, or isn't for this person. */
function sessionValue(s: RetreatSession | undefined, timeZone: string): string {
  if (!s) return "";
  const start = new Date(s.starts_at);
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone }).format(start);
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short" });
  const when = `${day}, ${s.ends_at ? time.formatRange(start, new Date(s.ends_at)) : time.format(start)}`;
  const raw = s.meeting_url?.trim().replace(/[()\s]/g, encodeURIComponent);
  if (!raw) return when;
  return `${when} – [join online](${/^https?:\/\//i.test(raw) ? raw : `https://${raw}`})`;
}

function sessionLine(s: RetreatSession, timeZone: string): string {
  const when = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short",
  }).format(new Date(s.starts_at));
  return `${when}: ${s.title}${s.meeting_url ? ` – ${s.meeting_url}` : ""}`;
}

export async function loadRetreatCommContext(supabase: SupabaseClient, eventId: number): Promise<RetreatCommContext | null> {
  const [{ data: retreat }, { data: details }, { data: sessions }, { data: settings }, { data: roleTypes }, { regions }] =
    await Promise.all([
      supabase
        .from("events")
        .select("id, name, starts_at, ends_at, timezone, status, region_id, lead_user_id, balance_due_date")
        .eq("id", eventId)
        .eq("kind", "retreat")
        .maybeSingle(),
      supabase.from("retreat_details").select(RETREAT_DETAILS_COLUMNS).eq("event_id", eventId).maybeSingle(),
      supabase.from("retreat_sessions").select(RETREAT_SESSION_COLUMNS).eq("event_id", eventId).order("starts_at"),
      supabase.from("retreat_settings").select("comm_default_sender_id").maybeSingle(),
      supabase.from("volunteer_role_types").select("key, name").eq("for_retreats", true),
      loadRegionsAndChapters(supabase),
    ]);
  if (!retreat) return null;
  const r = retreat as {
    id: number;
    name: string;
    starts_at: string;
    ends_at: string | null;
    timezone: string;
    status: string;
    region_id: number;
    lead_user_id: string | null;
    balance_due_date: string | null;
  };
  const roleNames = new Map(((roleTypes ?? []) as { key: string; name: string }[]).map((t) => [t.key, t.name]));

  const [{ data: regs }, { data: signups }, { data: dates }, { data: health }, { data: teamSharing }] = await Promise.all([
    supabase
      .from("retreat_registrations")
      .select("id, user_id, price_cents, donation_cents, payment_round, room_request_status, registered_at, confirmed_at, share_contact")
      .eq("event_id", eventId)
      .eq("status", "confirmed")
      .not("user_id", "is", null),
    supabase
      .from("volunteer_signups")
      .select("user_id, signed_up_at, opportunity:volunteer_opportunities!inner(event_id, role_type:volunteer_role_types(key, name, retreat_leadership))")
      .eq("status", "confirmed")
      .eq("opportunity.event_id", eventId),
    supabase.rpc("retreat_precheck_dates", { p_event_id: eventId }),
    supabase.rpc("retreat_registration_health", { p_event_id: eventId }),
    // The team members who agreed to be on the retreat roster.
    supabase
      .from("retreat_volunteer_assignments")
      .select("user_id")
      .eq("event_id", eventId)
      .eq("status", "confirmed")
      .eq("share_contact", true),
  ]);
  const teamSharers = new Set(((teamSharing ?? []) as { user_id: string }[]).map((t) => t.user_id));

  type Reg = {
    id: number;
    user_id: string;
    price_cents: number;
    donation_cents: number;
    payment_round: number;
    room_request_status: string | null;
    registered_at: string;
    confirmed_at: string | null;
    share_contact: boolean;
  };
  const registrations = (regs ?? []) as Reg[];
  type Signup = {
    user_id: string;
    signed_up_at: string;
    opportunity: { role_type: { key: string; name: string; retreat_leadership: boolean } | null } | null;
  };
  const shifts = (signups ?? []) as unknown as Signup[];

  // Payments, for what each participant still owes (this round only).
  const { data: payments } = registrations.length
    ? await supabase
        .from("retreat_payments")
        .select("registration_id, amount_cents, status, payment_round")
        .in("registration_id", registrations.map((g) => g.id))
    : { data: [] };
  const paidByReg = new Map<number, number>();
  for (const p of (payments ?? []) as { registration_id: number; amount_cents: number; status: string; payment_round: number }[]) {
    const reg = registrations.find((g) => g.id === p.registration_id);
    if (!reg || p.payment_round !== reg.payment_round) continue;
    if (p.status === "succeeded" || p.status === "processing") {
      paidByReg.set(p.registration_id, (paidByReg.get(p.registration_id) ?? 0) + p.amount_cents);
    }
  }

  const precheckByUser = new Map(
    ((health ?? []) as { user_id: string; precheck: string }[]).map((h) => [h.user_id, h.precheck]),
  );
  // The service role (the scheduler) isn't a manager of the retreat, so
  // retreat_registration_health refuses it: ask person by person instead.
  if (!health && registrations.length) {
    const states = await Promise.all(
      registrations.map((g) => supabase.rpc("retreat_precheck_state", { p_user_id: g.user_id, p_event_id: eventId })),
    );
    registrations.forEach((g, i) => {
      if (typeof states[i].data === "string") precheckByUser.set(g.user_id, states[i].data as string);
    });
  }

  const userIds = new Set<string>([
    ...registrations.map((g) => g.user_id),
    ...shifts.map((s) => s.user_id),
    ...(r.lead_user_id ? [r.lead_user_id] : []),
    ...(settings?.comm_default_sender_id ? [settings.comm_default_sender_id as string] : []),
  ]);
  const { data: profiles } = userIds.size
    ? await supabase
        .from("profiles")
        .select("id, first_name, last_name, email, phone, sms_consent, access_removed_at")
        .in("id", [...userIds])
    : { data: [] };
  type Profile = {
    id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    sms_consent: boolean | null;
    access_removed_at: string | null;
  };
  const profileById = new Map(((profiles ?? []) as Profile[]).map((p) => [p.id, p]));

  const people = new Map<string, CommPerson>();
  const person = (userId: string): CommPerson | null => {
    const existing = people.get(userId);
    if (existing) return existing;
    const p = profileById.get(userId);
    if (!p || p.access_removed_at) return null;
    const created: CommPerson = {
      userId,
      firstName: p.first_name?.trim() ?? "",
      lastName: p.last_name?.trim() ?? "",
      email: p.email?.trim() || null,
      phone: p.phone?.trim() ? formatPhoneNumber(p.phone) : null,
      smsConsent: Boolean(p.sms_consent),
      participant: false,
      volunteer: false,
      leadership: false,
      roleKeys: [],
      roleNames: [],
      precheck: null,
      balanceCents: null,
      ownRoom: false,
      roomRequested: false,
      registeredOn: null,
      joinedAt: null,
      shareContact: false,
    };
    people.set(userId, created);
    return created;
  };

  for (const g of registrations) {
    const p = person(g.user_id);
    if (!p) continue;
    p.participant = true;
    p.precheck = precheckByUser.get(g.user_id) ?? null;
    p.balanceCents = Math.max(0, g.price_cents + g.donation_cents - (paidByReg.get(g.id) ?? 0));
    p.ownRoom = g.room_request_status === "approved";
    p.roomRequested = g.room_request_status === "pending";
    p.registeredOn = new Intl.DateTimeFormat("en-CA", { timeZone: r.timezone }).format(new Date(g.confirmed_at ?? g.registered_at));
    p.joinedAt = g.confirmed_at ?? g.registered_at;
    p.shareContact = g.share_contact;
  }
  for (const s of shifts) {
    const p = person(s.user_id);
    const role = s.opportunity?.role_type;
    if (!p) continue;
    p.volunteer = true;
    if (teamSharers.has(s.user_id)) p.shareContact = true;
    if (!p.joinedAt || s.signed_up_at < p.joinedAt) p.joinedAt = s.signed_up_at;
    if (role && !p.roleKeys.includes(role.key)) {
      p.roleKeys.push(role.key);
      p.roleNames.push(role.name);
    }
    if (role?.retreat_leadership) p.leadership = true;
  }

  const leaders: Partial<Record<string, CommPerson>> = {};
  for (const role of LEADERSHIP_ROLES) {
    const holder = [...people.values()].find((p) => p.roleKeys.includes(role.key));
    if (holder) leaders[role.key] = holder;
  }
  // The retreat's lead counts as its Retreat Lead when no one signed up as
  // one, and as a volunteer like every other leader ("All volunteers"
  // reaches them whether or not they signed up for a role).
  if (r.lead_user_id) {
    const lead = person(r.lead_user_id);
    if (lead) {
      lead.leadership = true;
      lead.volunteer = true;
      if (!leaders.retreat_lead) {
        leaders.retreat_lead = lead;
        if (!lead.roleKeys.includes("retreat_lead")) {
          lead.roleKeys.push("retreat_lead");
          lead.roleNames.push(roleNames.get("retreat_lead") ?? "Retreat Lead");
        }
      }
    }
  }

  const defaultProfile = settings?.comm_default_sender_id ? profileById.get(settings.comm_default_sender_id as string) : null;
  const defaultSender: CommSenderInfo | null = defaultProfile
    ? {
        userId: defaultProfile.id,
        name: `${defaultProfile.first_name ?? ""} ${defaultProfile.last_name ?? ""}`.trim(),
        firstName: defaultProfile.first_name?.trim() ?? "",
        email: defaultProfile.email?.trim() || null,
        phone: defaultProfile.phone?.trim() ? formatPhoneNumber(defaultProfile.phone) : null,
      }
    : null;

  // Only real recipients: someone who's only the default sender isn't one.
  const recipients = [...people.values()].filter((p) => p.participant || p.volunteer || p.leadership);

  const d = (details as RetreatDetails | null) ?? null;
  const check = ((dates ?? []) as { opens_on: string; due_on: string }[])[0] ?? null;
  const due = balanceDueDate(r);
  const anchors = retreatAnchors(r, due, (sessions ?? []) as RetreatSession[]);

  const shared: MergeValues = {
    retreat_name: r.name,
    retreat_dates: rangeLabel(anchors.start, anchors.end),
    start_day: dayLabel(anchors.start),
    start_time: timeLabel(r.starts_at, r.timezone),
    end_day: dayLabel(anchors.end),
    end_time: r.ends_at ? timeLabel(r.ends_at, r.timezone) : "",
    region: regionName(r.region_id, regions) ?? "",
    retreat_link: `${getSiteUrl()}/protected/retreats/${r.id}`,
    team_link: `${getSiteUrl()}/protected/retreats/${r.id}#team`,
    lodging_name: d?.lodging_name ?? "",
    lodging_address: d ? (lodgingAddress(d) ?? "") : "",
    lodging_map: d ? (lodgingMapUrl(d) ?? "") : "",
    fishing_name: d?.fishing_name ?? "",
    fishing_address: d ? (fishingAddress(d) ?? "") : "",
    fishing_map: d ? (fishingMapUrl(d) ?? "") : "",
    photos_link: d?.photos_url ?? "",
    balance_due_date: dayLabel(due),
    precheck_opens: check ? dayLabel(check.opens_on) : "",
    precheck_due: check ? dayLabel(check.due_on) : "",
  };
  for (const role of LEADERSHIP_ROLES) {
    const p = leaders[role.key];
    shared[`${role.prefix}_name`] = p ? fullName(p) : "";
    shared[`${role.prefix}_first_name`] = p?.firstName ?? "";
    shared[`${role.prefix}_phone`] = p?.phone ?? "";
    shared[`${role.prefix}_email`] = p?.email ?? "";
  }
  const byName = (a: CommPerson, b: CommPerson) => fullName(a).localeCompare(fullName(b));
  const leadershipOrder = (p: CommPerson) => {
    const i = LEADERSHIP_ROLES.findIndex((role) => p.roleKeys.includes(role.key));
    return i < 0 ? LEADERSHIP_ROLES.length : i;
  };
  shared.team_list = recipients
    .filter((p) => p.volunteer || p.leadership)
    .sort((a, b) => leadershipOrder(a) - leadershipOrder(b) || byName(a, b))
    .map((p) => [fullName(p), p.roleNames.join(" & "), p.phone].filter(Boolean).join(", "))
    .join("\n");
  shared.participant_list = recipients
    .filter((p) => p.participant)
    .sort(byName)
    .map((p) => [fullName(p), p.phone, p.email].filter(Boolean).join(", "))
    .join("\n");
  // Participants who said yes, then the team members who said yes (with
  // their roles).
  shared.participant_roster = [
    ...recipients.filter((p) => p.participant && p.shareContact).sort(byName),
    ...recipients
      .filter((p) => !p.participant && (p.volunteer || p.leadership) && p.shareContact)
      .sort((a, b) => leadershipOrder(a) - leadershipOrder(b) || byName(a, b)),
  ]
    .map((p) =>
      [p.participant ? fullName(p) : `${fullName(p)} (${p.roleNames.join(" & ") || "Retreat team"})`, p.phone, p.email]
        .filter(Boolean)
        .join(", "),
    )
    .join("\n");

  return {
    retreat: { id: r.id, name: r.name, starts_at: r.starts_at, ends_at: r.ends_at, timezone: r.timezone, status: r.status },
    anchors,
    people: recipients.sort(byName),
    leaders,
    defaultSender,
    roleNames,
    shared,
    sessions: (sessions ?? []) as RetreatSession[],
  };
}

/** Who a communication goes to at this retreat (each person once). */
export function recipientsFor(c: CommContent, ctx: RetreatCommContext): CommPerson[] {
  // Sent one at a time as people join the waitlist (who aren't loaded here).
  if (c.anchor === "waitlisted") return [];
  return ctx.people.filter((p) => {
    const inGroup =
      (c.audiences.includes("participants") && p.participant) ||
      (c.audiences.includes("volunteers") && p.volunteer) ||
      (c.audiences.includes("leadership") && p.leadership) ||
      c.role_keys.some((k) => p.roleKeys.includes(k));
    if (!inGroup) return false;
    if (c.condition === "precheck_not_done") return p.participant && p.precheck !== "done";
    if (c.condition === "balance_owed") return p.participant && (p.balanceCents ?? 0) > 0;
    return true;
  });
}

/** Who it's from at this retreat, or null when that role isn't filled (or
 * no default sender is set). */
export function senderFor(c: CommContent, ctx: RetreatCommContext): CommSenderInfo | null {
  if (c.sender === "default") return ctx.defaultSender;
  if (!isLeadershipRoleKey(c.sender)) return null;
  const p = ctx.leaders[c.sender];
  return p ? { userId: p.userId, name: fullName(p), firstName: p.firstName, email: p.email, phone: p.phone } : null;
}

/** Every merge value for one person (or, with null, the shared ones only). */
export function valuesFor(ctx: RetreatCommContext, person: CommPerson | null, sender: CommSenderInfo | null): MergeValues {
  const audiences = new Set<RetreatAudience>();
  if (person?.participant) audiences.add("participants");
  if (person?.volunteer) audiences.add("volunteers");
  if (person?.leadership) {
    audiences.add("leadership");
    audiences.add("volunteers");
  }
  // Each person's own meetings, as the calendar invites go
  // (lib/retreat-session-invites.ts): the therapist is at the post-retreat group too.
  const mine = ctx.sessions.filter(
    (s) => audiences.has(s.audience) || (s.standard_key === "post_retreat_group" && !!person?.roleKeys.includes("retreat_therapist")),
  );
  const roles = person ? [...(person.participant ? ["Participant"] : []), ...person.roleNames] : [];
  return {
    ...ctx.shared,
    first_name: person?.firstName ?? "",
    last_name: person?.lastName ?? "",
    full_name: person ? fullName(person) : "",
    my_role: roles.join(" & "),
    balance_owed: person?.balanceCents ? formatPrice(person.balanceCents) : "",
    own_room: person?.ownRoom ? "yes" : "",
    room_requested: person?.roomRequested ? "yes" : "",
    precheck_done: person?.precheck === "done" ? "yes" : "",
    ...Object.fromEntries(
      STANDARD_SESSIONS.map((std) => [std.key, sessionValue(mine.find((s) => s.standard_key === std.key), ctx.retreat.timezone)]),
    ),
    sessions: mine
      .map((s) => sessionLine(s, ctx.retreat.timezone))
      .join("\n"),
    ...senderFieldValues(sender),
  };
}

export type RenderedComm = {
  subject: string;
  /** The text, links as "words (link)". For a text message, with its sign-off. */
  text: string;
  /** Email only. */
  html: string | null;
  /** Merge fields that came out empty. */
  missing: string[];
};

export function renderComm(c: CommContent, values: MergeValues): RenderedComm {
  const body = applyMerge(c.body, values);
  if (c.channel === "text") {
    const text = `${plainText(body.text)}\n${textSignOff(values.sender_first_name)}`;
    return { subject: "", text, html: null, missing: body.missing };
  }
  const subject = applyMerge(c.subject, values);
  return {
    subject: subject.text.replace(/\s+/g, " "),
    text: plainText(body.text),
    html: personalEmailHtml(body.text),
    missing: [...new Set([...subject.missing, ...body.missing])],
  };
}

export type CommIssue = { level: "hold" | "warn"; message: string };

/** What would stop (or is worth knowing about) this communication at this
 * retreat, looking at every recipient. */
export function commIssues(c: CommContent, ctx: RetreatCommContext): { issues: CommIssue[]; recipients: CommPerson[] } {
  const issues: CommIssue[] = [];
  const sender = senderFor(c, ctx);
  if (!sender) {
    issues.push({
      level: "hold",
      message:
        c.sender === "default"
          ? "No default sender is set (Retreats → Communications)."
          : `Nobody is the ${LEADERSHIP_ROLES.find((r) => r.key === c.sender)?.label ?? c.sender} for this retreat, and it's from them.`,
    });
  } else if (!sender.email && c.channel === "email") {
    issues.push({ level: "hold", message: `${sender.name} (the sender) has no email address.` });
  }
  const recipients = recipientsFor(c, ctx);
  const instant = isInstantAnchor(c.anchor);
  if (recipients.length === 0 && !instant) issues.push({ level: "warn", message: "Nobody to send it to yet." });
  if (c.anchor !== "registration" && !instant && (sendTimes(c, ctx.anchors, ctx.retreat.timezone) ?? []).length === 0) {
    issues.push({
      level: "hold",
      message: isMeetingAnchor(c.anchor)
        ? `${ANCHOR_LABELS[c.anchor].replace(/^the /, "The ")} isn't scheduled for this retreat yet. It goes out once it is (if that's still before the meeting).`
        : "The date it's counted from isn't set.",
    });
  }

  const missingCount = new Map<string, number>();
  const noEmail: string[] = [];
  for (const p of recipients) {
    const out = renderComm(c, valuesFor(ctx, p, sender));
    for (const f of out.missing) missingCount.set(f, (missingCount.get(f) ?? 0) + 1);
    const canText = c.channel === "text" && p.smsConsent && Boolean(p.phone);
    if (!p.email && !canText) noEmail.push(fullName(p) || "Someone");
  }
  if (recipients.length === 0) {
    for (const f of renderComm(c, valuesFor(ctx, null, sender)).missing) {
      if (f in ctx.shared) missingCount.set(f, 0);
    }
  }
  for (const [field, n] of missingCount) {
    const shared = field in ctx.shared;
    issues.push({
      level: "hold",
      message: shared || n === 0
        ? `“${fieldLabel(field)}” is empty for this retreat.`
        : `“${fieldLabel(field)}” is empty for ${n} of ${recipients.length} ${recipients.length === 1 ? "person" : "people"} (theirs will be held).`,
    });
  }
  if (noEmail.length) {
    issues.push({ level: "hold", message: `No email address for ${noEmail.join(", ")} (theirs will be held).` });
  }
  return { issues, recipients };
}

/** The sender's merge fields alone. */
export function senderFieldValues(sender: CommSenderInfo | null): MergeValues {
  return {
    sender_name: sender?.name ?? "",
    sender_first_name: sender?.firstName ?? "",
    sender_phone: sender?.phone ?? "",
    sender_email: sender?.email ?? "",
    signature: sender ? [sender.name, "Fishing the Good Fight", sender.phone].filter(Boolean).join("\n") : "",
  };
}

/** The sender fields for each "From" choice at this retreat, for the editor's preview. */
export function senderChoices(ctx: RetreatCommContext): Record<string, MergeValues> {
  const out: Record<string, MergeValues> = { default: senderFieldValues(ctx.defaultSender) };
  for (const role of LEADERSHIP_ROLES) {
    out[role.key] = senderFieldValues(senderFor({ sender: role.key } as CommContent, ctx));
  }
  return out;
}

/** The default sender, loaded on its own (the library pages). */
export async function loadDefaultSender(supabase: SupabaseClient): Promise<CommSenderInfo | null> {
  const { data: settings } = await supabase.from("retreat_settings").select("comm_default_sender_id").maybeSingle();
  const id = settings?.comm_default_sender_id as string | null | undefined;
  if (!id) return null;
  const { data: p } = await supabase.from("profiles").select("id, first_name, last_name, email, phone").eq("id", id).maybeSingle();
  if (!p) return null;
  return {
    userId: p.id as string,
    name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(),
    firstName: (p.first_name as string | null)?.trim() ?? "",
    email: (p.email as string | null)?.trim() || null,
    phone: p.phone ? formatPhoneNumber(p.phone as string) : null,
  };
}
