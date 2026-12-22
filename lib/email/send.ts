import nodemailer from "nodemailer";
import { Resend } from "resend";

import { formatEventDateRange, formatEventInstant } from "@/lib/format-date";
import { getSiteUrl } from "@/lib/site-url";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildEventIcs, buildGoogleCalendarLink, icsUidForVolunteerShift } from "@/lib/email/ics";
import {
  adminChangeNotificationEmail,
  adminNewApplicationEmail,
  cancellationEmail,
  confirmationEmail,
  eventCancellationEmail,
  eventRestoredEmail,
  eventUpdateEmail,
  leadParticipantCancelledEmail,
  leadVolunteerSignupChangeEmail,
  reminderEmail,
  switchedToAttendingEmail,
  switchedToVolunteeringEmail,
  volunteerCancellationEmail,
  volunteerRoleCancelledEmail,
  volunteerShiftEventCancelledEmail,
  volunteerEventRestoredEmail,
  personInviteEmail,
  accessCodeEmail,
  walkupWelcomeEmail,
  mergedAccountsEmail,
  adminBulletinEmail,
  adminDigestEmail,
  retreatGiftsEmail,
  adminMemberOutreachEmail,
  memberOutreachEmail,
  applicationAttendMoreEventsEmail,
  volunteerApprovedEmail,
  volunteerOpportunitiesEmail,
  finishRegistrationEmail,
  type OpportunitiesEmailEvent,
  applicationInviteToScheduleEmail,
  type AdminDigestSection,
  volunteerInviteEmail,
  volunteerReminderEmail,
  volunteerSignupConfirmationEmail,
  referenceRequestEmail,
  waitlistOfferEmail,
  waitlistOfferExpiredEmail,
  type ReminderKind,
  type EventChangeDiffEntry,
  type EventChangeAction,
  type RsvpEmailEventInfo,
  type VolunteerShiftEmailInfo,
  type BulletinEmailContent,
  chapterMessageEmail,
  type ChapterMessageContent,
  supportRequestStatusEmail,
  therapyNoticeEmail,
  type SupportRequestEmailStatus,
  guestWaiverEmail,
} from "@/lib/email/templates";
import { CONTACT_EMAIL } from "@/lib/contact";

type EmailProvider = "resend" | "smtp";

// Defaults to a resend.dev test sender so this works before the org's
// domain is verified with Resend. The SMTP path uses EMAIL_FROM instead.
const RESEND_FROM_ADDRESS =
  process.env.RESEND_FROM || "Fishing the Good Fight <onboarding@resend.dev>";
const REPLY_TO = CONTACT_EMAIL;

type OutgoingEmail = {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  /** `content` is base64-encoded. */
  attachments?: { filename: string; content: string; contentType: string }[];
  /** Extra headers, e.g. List-Unsubscribe. */
  headers?: Record<string, string>;
  /** Who replies go to, when not the default (REPLY_TO): a Members or
   * roster email's sender. */
  replyTo?: string;
  /** For email_send_log: "bulk" for Members/roster emails. */
  logKind?: "bulk" | "other";
};

function getEmailProvider(): EmailProvider {
  const provider = (process.env.EMAIL_PROVIDER || "resend").trim().toLowerCase();
  if (provider !== "resend" && provider !== "smtp") {
    throw new Error(`EMAIL_PROVIDER must be "resend" or "smtp" (got "${provider}")`);
  }
  return provider;
}

function getResendClient(): Resend {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new Error("RESEND_API_KEY is not set");
  }
  return new Resend(apiKey);
}

// One pooled connection per server instance, reused across sends — a bulk
// run (the volunteer opportunities email) would otherwise open a new TLS
// connection and log in to Google for every message, which Gmail throttles
// as too many logins.
let smtpTransport: ReturnType<typeof nodemailer.createTransport> | null = null;

function getSmtpTransport() {
  if (smtpTransport) return smtpTransport;
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  if (!host) {
    throw new Error("SMTP_HOST is not set");
  }
  if (!process.env.EMAIL_FROM) {
    throw new Error("EMAIL_FROM is not set");
  }
  const user = process.env.SMTP_USER;
  smtpTransport = nodemailer.createTransport({
    host,
    port,
    // Implicit TLS on 465; other ports upgrade via STARTTLS when offered.
    secure: port === 465,
    auth: user ? { user, pass: process.env.SMTP_PASS ?? "" } : undefined,
    pool: true,
    maxConnections: 1,
  });
  return smtpTransport;
}

/**
 * The pause between emails in a bulk run, for the configured provider.
 * Resend: its documented default limit is 2 requests a second, so 600ms.
 * Google Workspace SMTP (smtp.gmail.com): Google publishes a daily cap
 * (2,000 messages per rolling 24 hours per account) but no per-second
 * rate; one a second is a conservative pace that doesn't look like a burst.
 */
export function bulkSendGapMs(): number {
  return getEmailProvider() === "smtp" ? 1000 : 600;
}

/** Single send path for every email — picks the transport from
 * EMAIL_PROVIDER. Throws on failure on either transport. Each email sent
 * is counted in email_send_log, which the shared daily limit reads
 * (email_headroom). */
async function deliverEmail(email: OutgoingEmail): Promise<void> {
  await transmitEmail(email);
  await logSentEmail(email.logKind ?? "other", Array.isArray(email.to) ? email.to.length : 1);
}

/** One row in email_send_log per email sent (a send to several addresses
 * counts once each). Never fails the send: a missed row only makes the
 * daily limit a little generous. */
async function logSentEmail(kind: "bulk" | "other", count = 1): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from("email_send_log")
      .insert(Array.from({ length: count }, () => ({ kind })));
    if (error) console.error("[email-log] couldn't record a send:", error.message);
  } catch (err) {
    console.error("[email-log] couldn't record a send:", err instanceof Error ? err.message : err);
  }
}

async function transmitEmail(email: OutgoingEmail): Promise<void> {
  if (getEmailProvider() === "smtp") {
    await getSmtpTransport().sendMail({
      from: process.env.EMAIL_FROM,
      to: email.to,
      replyTo: email.replyTo ?? REPLY_TO,
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: email.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        encoding: "base64",
        contentType: a.contentType,
      })),
      headers: email.headers,
    });
    return;
  }

  const { error } = await getResendClient().emails.send({
    from: RESEND_FROM_ADDRESS,
    to: email.to,
    replyTo: email.replyTo ?? REPLY_TO,
    subject: email.subject,
    html: email.html,
    text: email.text,
    attachments: email.attachments,
    headers: email.headers,
  });
  if (error) {
    throw new Error(error.message);
  }
}

/** The event columns every RSVP/event email needs — see the
 * 2026-09-18 schema-changes.sql entries for lead_name/lead_phone/
 * custom_email_note and (later) ics_sequence. */
export type RsvpEmailEvent = {
  id: number;
  name: string;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  location: string | null;
  lead_name: string | null;
  lead_phone: string | null;
  lead_email: string | null;
  custom_email_note: string | null;
  /** Public, shown site-wide (events list, event page) as well as in the
   * confirmation and both reminder emails — distinct from custom_email_note
   * above (email-only). No confirmed-RSVP gate, unlike virtual_link below:
   * it's already public everywhere else this event appears. */
  occurrence_note: string | null;
  /** Zoom/meeting link + access notes (passcode, dial-in, etc.) — shown only
   * to someone with a confirmed RSVP, never publicly, and never to a
   * waitlisted or offered person. Every send function below decides whether
   * to surface these via the `includeVirtual` argument to buildEventInfo /
   * buildIcsAttachment; the raw column values are otherwise unused. */
  virtual_link: string | null;
  virtual_access_notes: string | null;
  /** events.ics_sequence as of the write that triggered this send — the
   * caller is responsible for bumping and persisting it first when the
   * calendar entry actually changed (date/time/location edit, or a
   * cancellation); a plain new RSVP confirmation just reads it as-is. */
  ics_sequence: number;
};

function buildEventInfo(event: RsvpEmailEvent, includeVirtual: boolean): RsvpEmailEventInfo {
  const virtualLink = includeVirtual ? event.virtual_link : null;
  const virtualAccessNotes = includeVirtual ? event.virtual_access_notes : null;
  const icsEvent = {
    id: event.id,
    name: event.name,
    startsAt: event.starts_at,
    endsAt: event.ends_at,
    timezone: event.timezone,
    location: event.location,
    virtualLink,
    virtualAccessNotes,
  };

  return {
    name: event.name,
    dateRange: formatEventDateRange(event.starts_at, event.ends_at, event.timezone),
    location: event.location,
    leadName: event.lead_name,
    leadPhone: event.lead_phone,
    leadEmail: event.lead_email,
    customNote: event.custom_email_note,
    occurrenceNote: event.occurrence_note,
    eventUrl: `${getSiteUrl()}/protected/events/${event.id}/rsvp`,
    googleCalendarUrl: buildGoogleCalendarLink(icsEvent),
    virtualLink,
    virtualAccessNotes,
  };
}

function buildIcsAttachment(
  event: RsvpEmailEvent,
  method: "REQUEST" | "CANCEL",
  includeVirtual: boolean,
): { filename: string; content: string; contentType: string } {
  const ics = buildEventIcs({
    method,
    sequence: event.ics_sequence,
    event: {
      id: event.id,
      name: event.name,
      startsAt: event.starts_at,
      endsAt: event.ends_at,
      timezone: event.timezone,
      location: event.location,
      virtualLink: includeVirtual ? event.virtual_link : null,
      virtualAccessNotes: includeVirtual ? event.virtual_access_notes : null,
    },
  });
  return {
    // A status, not an instruction: the email never asks anyone to do
    // anything with a cancellation .ics (see the calendar lines in
    // lib/email/templates.ts) — Outlook applies it; most others ignore it.
    filename: method === "CANCEL" ? "cancelled-event.ics" : "event.ics",
    content: Buffer.from(ics, "utf-8").toString("base64"),
    contentType: `text/calendar; method=${method}; charset=UTF-8`,
  };
}

/**
 * Sends the RSVP confirmation email with a METHOD:REQUEST .ics attached.
 * Throws on failure — callers (the confirm/cancel RSVP server actions) are
 * responsible for catching, logging, and not failing the RSVP over it.
 */
export async function sendRsvpConfirmationEmail({
  event,
  toEmail,
  status,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  status: "confirmed" | "waitlisted";
}): Promise<void> {
  // Virtual details are for a confirmed RSVP only — never for waitlisted.
  const includeVirtual = status === "confirmed";
  const info = buildEventInfo(event, includeVirtual);
  const { subject, html, text } = confirmationEmail(info, status);

  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildIcsAttachment(event, "REQUEST", includeVirtual)],
  });
}

/**
 * To a plus-one: the event and their waiver link (see guestWaiverEmail),
 * with the calendar invite. They're confirmed, so an online event's link is
 * included. Throws on failure — the caller logs it.
 */
export async function sendGuestWaiverEmail({
  event,
  toEmail,
  signUrl,
  guestFirstName,
  hostName,
  reminder,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  signUrl: string;
  guestFirstName: string;
  hostName: string;
  reminder: boolean;
}): Promise<void> {
  const info = { ...buildEventInfo(event, true), eventUrl: signUrl };
  const { subject, html, text } = guestWaiverEmail(info, { guestFirstName, hostName, reminder });
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildIcsAttachment(event, "REQUEST", true)],
  });
}

/**
 * Sends the RSVP cancellation email with a METHOD:CANCEL .ics attached,
 * reusing the same UID as the confirmation so calendars update the existing
 * entry instead of adding a duplicate. Throws on failure — see above.
 */
export async function sendRsvpCancellationEmail({
  event,
  toEmail,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
}): Promise<void> {
  const info = buildEventInfo(event, false);
  const { subject, html, text } = cancellationEmail(info);

  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildIcsAttachment(event, "CANCEL", false)],
  });
}

/**
 * Renders (without sending) the event cancellation email so the admin
 * cancel flow can show an exact preview before requiring confirmation.
 */
export function previewEventCancellationEmail(event: RsvpEmailEvent, reason: string) {
  return eventCancellationEmail(buildEventInfo(event, false), reason);
}

/**
 * The organizer-initiated event cancellation email (distinct from a
 * member's own RSVP cancellation above) — always carries a reason, and a
 * METHOD:CANCEL .ics at `event.ics_sequence`, which the caller must have
 * already bumped past whatever sequence attendees last saw.
 */
export async function sendEventCancellationEmail({
  event,
  toEmail,
  reason,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  reason: string;
}): Promise<void> {
  const info = buildEventInfo(event, false);
  const { subject, html, text } = eventCancellationEmail(info, reason);

  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildIcsAttachment(event, "CANCEL", false)],
  });
}

/**
 * Sent to confirmed attendees when an admin edit changes the date, time, or
 * location and the admin opts to notify them. Carries a revised
 * METHOD:REQUEST .ics at the bumped `event.ics_sequence` — including an
 * updated meeting link if that's what changed (every recipient here already
 * holds a confirmed RSVP, per confirmedAttendees in lib/actions/admin-event.ts).
 */
export async function sendEventUpdateEmail({
  event,
  toEmail,
  newWaiverStateName,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  /** Set when the update switched the event to another state's waiver and
   * this attendee still has to sign it — the email then says so. */
  newWaiverStateName?: string;
}): Promise<void> {
  const info = buildEventInfo(event, false);
  const { subject, html, text } = eventUpdateEmail(info, { newWaiverStateName });

  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildIcsAttachment(event, "REQUEST", true)],
  });
}

/**
 * Sent to confirmed attendees when a previously-cancelled event is
 * restored, opted into by the admin. Carries a fresh METHOD:REQUEST .ics at
 * the bumped `event.ics_sequence` (every recipient here holds a confirmed
 * RSVP, per confirmedRsvpEmails in lib/actions/admin-event.ts).
 */
export async function sendEventRestoredEmail({
  event,
  toEmail,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
}): Promise<void> {
  const info = buildEventInfo(event, false);
  const { subject, html, text } = eventRestoredEmail(info);

  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildIcsAttachment(event, "REQUEST", true)],
  });
}

/**
 * Internal notification fanned out to every address in
 * ADMIN_NOTIFICATION_EMAILS (comma-separated) on every event create, edit,
 * or cancellation — including changes made by someone on that list, and
 * regardless of whether attendees were separately notified. A no-op (not an
 * error) when the env var isn't set.
 *
 * Logs the parsed recipient list and the provider used either way —
 * Resend's test sender (the resend.dev default FROM address, before a
 * domain is verified) silently only delivers to the account owner's own
 * address, so without this a "successful" send to anyone else looks
 * identical to one that actually landed. Look for these two lines in the
 * dev server output when a notification doesn't arrive.
 */
export async function sendAdminChangeNotificationEmail(params: {
  action: EventChangeAction;
  actorLabel: string;
  eventName: string;
  eventId: number;
  /** The event's chapter, named in the subject and body. */
  chapter?: string | null;
  diff: EventChangeDiffEntry[];
  reason?: string | null;
  /** Where "View event" links, when the event itself is gone (a deleted
   * series occurrence) — a path under the site URL. */
  adminPath?: string;
}): Promise<void> {
  const recipients = (process.env.ADMIN_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  console.log(
    `[admin-notify] event ${params.eventId} (${params.action}): ADMIN_NOTIFICATION_EMAILS parsed to`,
    recipients.length > 0 ? recipients : "(empty — not set, skipping send)",
  );
  if (recipients.length === 0) return;

  const { subject, html, text } = adminChangeNotificationEmail({
    action: params.action,
    actorLabel: params.actorLabel,
    eventName: params.eventName,
    chapter: params.chapter ?? null,
    eventAdminUrl: `${getSiteUrl()}${params.adminPath ?? `/protected/admin/events/${params.eventId}`}`,
    diff: params.diff,
    reason: params.reason,
  });

  await deliverEmail({
    to: recipients,
    subject,
    html,
    text,
  });
  console.log(
    `[admin-notify] event ${params.eventId} (${params.action}): sent via ${getEmailProvider()}`,
  );
}

/**
 * To ADMIN_NOTIFICATION_EMAILS as soon as a volunteer application is
 * submitted. Same recipients, logging and skip-when-unset as
 * sendAdminChangeNotificationEmail. Throws on a failed send; the caller
 * catches it, since the application is already saved.
 */
export async function sendAdminNewApplicationEmail(params: {
  applicationId: number;
  applicantName: string;
  chapterLabel: string;
  attended: number;
  target: number;
  readyToScreen: boolean;
}): Promise<void> {
  const recipients = (process.env.ADMIN_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  console.log(
    `[admin-notify] application ${params.applicationId} submitted: ADMIN_NOTIFICATION_EMAILS parsed to`,
    recipients.length > 0 ? recipients : "(empty — not set, skipping send)",
  );
  if (recipients.length === 0) return;

  const { subject, html, text } = adminNewApplicationEmail({
    applicantName: params.applicantName,
    chapterLabel: params.chapterLabel,
    attended: params.attended,
    target: params.target,
    readyToScreen: params.readyToScreen,
    applicationUrl: `${getSiteUrl()}/protected/admin/applications/${params.applicationId}`,
  });
  await deliverEmail({ to: recipients, subject, html, text });
  console.log(`[admin-notify] application ${params.applicationId} submitted: sent via ${getEmailProvider()}`);
}

/** Pre-event reminder (no .ics). Throws on failure — the cron caller catches
 * per participant so one bad send doesn't stop the batch. Always confirmed
 * RSVPs only (see app/api/cron/reminders/route.ts), so virtual details are
 * always included. */
export async function sendReminderEmail({
  event,
  toEmail,
  kind,
  daysOut,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  kind: ReminderKind;
  /** Calendar days from today to the event, in the event's timezone. */
  daysOut: number;
}): Promise<void> {
  const { subject, html, text } = reminderEmail(buildEventInfo(event, true), kind, daysOut);

  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
  });
}

/**
 * A spot opened up for a waitlisted person. `expiresAt` is the ISO timestamp
 * stored on their rsvp; it's rendered in the event's own timezone. Throws on
 * failure — callers log per recipient so one bad send doesn't stop the rest.
 */
export async function sendWaitlistOfferEmail({
  event,
  toEmail,
  expiresAt,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  expiresAt: string;
}): Promise<void> {
  const { subject, html, text } = waitlistOfferEmail(
    buildEventInfo(event, false),
    formatEventInstant(expiresAt, event.timezone),
  );
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** A waitlist offer lapsed unclaimed (sent by /api/cron/waitlist). */
export async function sendWaitlistOfferExpiredEmail({
  event,
  toEmail,
  reason,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  /** "capacity" when the offer went away because an admin lowered capacity
   * (default: it simply lapsed, as the cron reports). */
  reason?: "capacity";
}): Promise<void> {
  const { subject, html, text } = waitlistOfferExpiredEmail(buildEventInfo(event, false), { reason });
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    // A lapsed offer takes them off the waitlist, whose confirmation carried
    // a REQUEST for this UID — so a CANCEL for clients that honor one. Not
    // for "capacity": they're still on the waitlist.
    attachments: reason === "capacity" ? undefined : [buildIcsAttachment(event, "CANCEL", false)],
  });
}

/**
 * Sent by the "Invite volunteer" admin action — and its re-send, with the
 * same copy either way. Throws on failure; the caller decides how to
 * surface that (the invite still succeeded in creating the row/account).
 */
export async function sendVolunteerInviteEmail({
  toEmail,
  recipientName,
  actionUrl,
  needsPasswordSetup,
}: {
  toEmail: string;
  recipientName: string | null;
  actionUrl: string;
  needsPasswordSetup: boolean;
}): Promise<void> {
  const { subject, html, text } = volunteerInviteEmail({ recipientName, actionUrl, needsPasswordSetup });
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** A six-digit code someone just asked for on the code page
 * (accessCodeEmail). */
export async function sendAccessCodeEmail({
  toEmail,
  ...content
}: { toEmail: string } & Parameters<typeof accessCodeEmail>[0]): Promise<void> {
  const { subject, html, text } = accessCodeEmail(content);
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** The welcome for an account created at a walk-up (walkupWelcomeEmail). */
export async function sendWalkupWelcomeEmail({
  toEmail,
  ...content
}: { toEmail: string } & Parameters<typeof walkupWelcomeEmail>[0]): Promise<void> {
  const { subject, html, text } = walkupWelcomeEmail(content);
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** "We combined your two accounts" (mergedAccountsEmail), to both of
 * their addresses. Throws on failure. */
export async function sendMergedAccountsEmail({
  toEmails,
  ...content
}: { toEmails: string[] } & Parameters<typeof mergedAccountsEmail>[0]): Promise<void> {
  const { subject, html, text } = mergedAccountsEmail(content);
  await deliverEmail({ to: toEmails, subject, html, text });
}

/** A portal invite for someone who isn't a volunteer (personInviteEmail). */
export async function sendPersonInviteEmail({
  toEmail,
  recipientName,
  actionUrl,
}: {
  toEmail: string;
  recipientName: string | null;
  actionUrl: string;
}): Promise<void> {
  const { subject, html, text } = personInviteEmail({ recipientName, actionUrl });
  await deliverEmail({ to: toEmail, subject, html, text });
}

/**
 * Tells the event lead (events.lead_email) a participant cancelled and
 * whether the spot went to someone on the waitlist. A no-op (not an error)
 * when the event has no lead email.
 */
export async function sendLeadParticipantCancelledEmail({
  event,
  cancelledBy,
  offeredTo,
}: {
  event: RsvpEmailEvent;
  cancelledBy: string;
  offeredTo: string[];
}): Promise<void> {
  if (!event.lead_email) return;
  const { subject, html, text } = leadParticipantCancelledEmail({
    eventName: event.name,
    dateRange: formatEventDateRange(event.starts_at, event.ends_at, event.timezone),
    eventAdminUrl: `${getSiteUrl()}/protected/admin/events/${event.id}`,
    cancelledBy,
    offeredTo,
  });
  await deliverEmail({ to: event.lead_email, subject, html, text });
}

/**
 * Everything a volunteer shift email (confirmation, cancellation, reminder,
 * lead notification) needs — the shift's own times, not the event's, and
 * the virtual link/notes always included (a confirmed volunteer signup is
 * itself the "eligible to see it" gate — see checkVolunteerSignupEligibility
 * in lib/volunteer-signups.ts for why there's no separate RSVP check here).
 */
export type VolunteerShiftEmailContext = {
  opportunityId: number;
  role: string;
  description: string | null;
  whatToBring: string | null;
  /** ISO instants. */
  shiftStart: string;
  shiftEnd: string;
  eventId: number;
  eventName: string;
  timezone: string;
  location: string | null;
  virtualLink: string | null;
  virtualAccessNotes: string | null;
  /** events.lead_name / lead_phone / lead_email — the day-of contact block in
   * the confirmation and reminders, and lead_email alone for the lead's own
   * heads-up (sendLeadVolunteerSignupChangeEmail). */
  leadName: string | null;
  leadPhone: string | null;
  leadEmail: string | null;
};

function buildVolunteerShiftInfo(ctx: VolunteerShiftEmailContext): VolunteerShiftEmailInfo {
  const icsEvent = {
    id: ctx.opportunityId,
    name: `${ctx.role} — ${ctx.eventName}`,
    startsAt: ctx.shiftStart,
    endsAt: ctx.shiftEnd,
    timezone: ctx.timezone,
    location: ctx.location,
    virtualLink: ctx.virtualLink,
    virtualAccessNotes: ctx.virtualAccessNotes,
  };

  return {
    eventName: ctx.eventName,
    role: ctx.role,
    shiftDateRange: formatEventDateRange(ctx.shiftStart, ctx.shiftEnd, ctx.timezone),
    description: ctx.description,
    whatToBring: ctx.whatToBring,
    location: ctx.location,
    virtualLink: ctx.virtualLink,
    virtualAccessNotes: ctx.virtualAccessNotes,
    eventUrl: `${getSiteUrl()}/protected/events/${ctx.eventId}/rsvp`,
    googleCalendarUrl: buildGoogleCalendarLink(icsEvent),
    leadName: ctx.leadName,
    leadPhone: ctx.leadPhone,
    leadEmail: ctx.leadEmail,
  };
}

function buildVolunteerShiftIcsAttachment(
  ctx: VolunteerShiftEmailContext,
  method: "REQUEST" | "CANCEL",
): { filename: string; content: string; contentType: string } {
  const ics = buildEventIcs({
    method,
    // No persisted sequence counter for a shift, so it's derived from the
    // clock: every later send for this UID carries a higher SEQUENCE. (A
    // fixed 0/1 made a re-signup's REQUEST older than the earlier CANCEL, so
    // strict clients like Outlook ignored it.) Seconds since 2026 fit an
    // iCalendar integer for decades.
    sequence: Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 1000),
    uid: icsUidForVolunteerShift(ctx.opportunityId),
    event: {
      id: ctx.opportunityId,
      name: `${ctx.role} — ${ctx.eventName}`,
      startsAt: ctx.shiftStart,
      endsAt: ctx.shiftEnd,
      timezone: ctx.timezone,
      location: ctx.location,
      virtualLink: ctx.virtualLink,
      virtualAccessNotes: ctx.virtualAccessNotes,
    },
  });
  return {
    filename: method === "CANCEL" ? "cancelled-shift.ics" : "shift.ics",
    content: Buffer.from(ics, "utf-8").toString("base64"),
    contentType: `text/calendar; method=${method}; charset=UTF-8`,
  };
}

/** Sent on a successful volunteer shift signup — a METHOD:REQUEST .ics for
 * the shift's own times. Throws on failure — the caller (the signup action)
 * decides how to surface that, same as the RSVP confirmation. */
export async function sendVolunteerSignupConfirmationEmail({
  ctx,
  toEmail,
}: {
  ctx: VolunteerShiftEmailContext;
  toEmail: string;
}): Promise<void> {
  const info = buildVolunteerShiftInfo(ctx);
  const { subject, html, text } = volunteerSignupConfirmationEmail(info);
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildVolunteerShiftIcsAttachment(ctx, "REQUEST")],
  });
}

/** Sent when a volunteer cancels their shift signup — a METHOD:CANCEL .ics,
 * same UID as the confirmation. */
export async function sendVolunteerCancellationEmail({
  ctx,
  toEmail,
}: {
  ctx: VolunteerShiftEmailContext;
  toEmail: string;
}): Promise<void> {
  const info = buildVolunteerShiftInfo(ctx);
  const { subject, html, text } = volunteerCancellationEmail(info);
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildVolunteerShiftIcsAttachment(ctx, "CANCEL")],
  });
}

/** Admin cancelled the role itself (lib/admin/event-roles.ts) — METHOD:CANCEL
 * .ics, same as the volunteer's own cancel. */
export async function sendVolunteerRoleCancelledEmail({
  ctx,
  toEmail,
}: {
  ctx: VolunteerShiftEmailContext;
  toEmail: string;
}): Promise<void> {
  const info = buildVolunteerShiftInfo(ctx);
  const { subject, html, text } = volunteerRoleCancelledEmail(info);
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildVolunteerShiftIcsAttachment(ctx, "CANCEL")],
  });
}

/** The whole event was cancelled (cancelEventAction) — the reason plus a
 * METHOD:CANCEL .ics for the volunteer's shift. */
export async function sendVolunteerShiftEventCancelledEmail({
  ctx,
  toEmail,
  reason,
}: {
  ctx: VolunteerShiftEmailContext;
  toEmail: string;
  reason: string;
}): Promise<void> {
  const info = buildVolunteerShiftInfo(ctx);
  const { subject, html, text } = volunteerShiftEventCancelledEmail(info, reason);
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [buildVolunteerShiftIcsAttachment(ctx, "CANCEL")],
  });
}

/** The event was restored; this volunteer's shift wasn't (restoreEventAction)
 * — no .ics, they have to sign up again. */
export async function sendVolunteerEventRestoredEmail({
  ctx,
  toEmail,
}: {
  ctx: VolunteerShiftEmailContext;
  toEmail: string;
}): Promise<void> {
  const info = buildVolunteerShiftInfo(ctx);
  const { subject, html, text } = volunteerEventRestoredEmail(info);
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** Pre-shift reminder (no .ics — the confirmation already carried it). Sent
 * by /api/cron/reminders as a separate email from the participant reminder. */
export async function sendVolunteerReminderEmail({
  ctx,
  toEmail,
  kind,
  daysOut,
}: {
  ctx: VolunteerShiftEmailContext;
  toEmail: string;
  kind: ReminderKind;
  /** Calendar days from today to the event, in the event's timezone. */
  daysOut: number;
}): Promise<void> {
  const info = buildVolunteerShiftInfo(ctx);
  const { subject, html, text } = volunteerReminderEmail(info, kind, daysOut);
  await deliverEmail({ to: toEmail, subject, html, text });
}

/**
 * "Switch to volunteering" — the single email replacing both the RSVP
 * cancellation and the volunteer confirmation. Two .ics parts: a REQUEST
 * for the shift (same UID as a normal volunteer confirmation) and a CANCEL
 * for the event entry their RSVP confirmation added (same UID as that).
 */
export async function sendSwitchedToVolunteeringEmail({
  ctx,
  event,
  toEmail,
  previousRsvpStatus,
}: {
  ctx: VolunteerShiftEmailContext;
  event: RsvpEmailEvent;
  toEmail: string;
  previousRsvpStatus: string | null;
}): Promise<void> {
  const { subject, html, text } = switchedToVolunteeringEmail(
    buildVolunteerShiftInfo(ctx),
    previousRsvpStatus,
  );
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [
      buildVolunteerShiftIcsAttachment(ctx, "REQUEST"),
      buildIcsAttachment(event, "CANCEL", false),
    ],
  });
}

/**
 * "Switch to attending" — the single email replacing both the volunteer
 * cancellation(s) and the RSVP confirmation. Always a confirmed RSVP (the
 * switch never waitlists — see switch_volunteer_to_rsvp), so virtual details
 * are included. A REQUEST .ics for the event plus a CANCEL for each shift.
 */
export async function sendSwitchedToAttendingEmail({
  event,
  toEmail,
  cancelledShifts,
}: {
  event: RsvpEmailEvent;
  toEmail: string;
  cancelledShifts: VolunteerShiftEmailContext[];
}): Promise<void> {
  const { subject, html, text } = switchedToAttendingEmail(
    buildEventInfo(event, true),
    cancelledShifts.map(
      (ctx) => `${ctx.role}, ${formatEventDateRange(ctx.shiftStart, ctx.shiftEnd, ctx.timezone)}`,
    ),
  );
  await deliverEmail({
    to: toEmail,
    subject,
    html,
    text,
    attachments: [
      buildIcsAttachment(event, "REQUEST", true),
      ...cancelledShifts.map((ctx) => buildVolunteerShiftIcsAttachment(ctx, "CANCEL")),
    ],
  });
}

/** Internal heads-up to the event's lead (lead_email) when a volunteer signs
 * up or cancels — a no-op when the event has no lead email, same as
 * sendLeadParticipantCancelledEmail. */
export async function sendLeadVolunteerSignupChangeEmail({
  ctx,
  volunteerName,
  action,
}: {
  ctx: VolunteerShiftEmailContext;
  /** "First Last <email>" or just the email. */
  volunteerName: string;
  action: "signed_up" | "cancelled";
}): Promise<void> {
  if (!ctx.leadEmail) return;
  const { subject, html, text } = leadVolunteerSignupChangeEmail({
    action,
    volunteerName,
    role: ctx.role,
    eventName: ctx.eventName,
    shiftDateRange: formatEventDateRange(ctx.shiftStart, ctx.shiftEnd, ctx.timezone),
    eventAdminUrl: `${getSiteUrl()}/protected/admin/events/${ctx.eventId}`,
  });
  await deliverEmail({ to: ctx.leadEmail, subject, html, text });
}

/** Volunteer applicant: book a screening call (scheduling link from Setup). */
export async function sendApplicationInviteToScheduleEmail(params: {
  toEmail: string;
  recipientName: string | null;
  schedulingUrl: string;
}): Promise<void> {
  const { subject, html, text } = applicationInviteToScheduleEmail(params);
  await deliverEmail({ to: params.toEmail, subject, html, text });
}

/** Volunteer applicant: come to a few more events first (not a no). */
export async function sendApplicationAttendMoreEventsEmail(params: {
  toEmail: string;
  recipientName: string | null;
}): Promise<void> {
  const { subject, html, text } = applicationAttendMoreEventsEmail({
    recipientName: params.recipientName,
    eventsUrl: `${getSiteUrl()}/protected/events`,
  });
  await deliverEmail({ to: params.toEmail, subject, html, text });
}

/** Volunteer applicant, on approval: welcome, their roles, and the
 * registration form (they already have an account — they applied with it). */
export async function sendVolunteerApprovedEmail(params: {
  toEmail: string;
  recipientName: string | null;
  roleNames: string[];
}): Promise<void> {
  const { subject, html, text } = volunteerApprovedEmail({
    recipientName: params.recipientName,
    roleNames: params.roleNames,
    registerUrl: `${getSiteUrl()}/protected/volunteer/register`,
  });
  await deliverEmail({ to: params.toEmail, subject, html, text });
}

/** A participant's support request changed status (Therapy Support).
 * Discreet: see supportRequestStatusEmail. */
export async function sendSupportRequestStatusEmail(params: {
  toEmail: string;
  recipientName: string | null;
  status: SupportRequestEmailStatus;
}): Promise<void> {
  const { subject, html, text } = supportRequestStatusEmail({
    recipientName: params.recipientName,
    status: params.status,
    statusUrl: `${getSiteUrl()}/protected/support`,
  });
  await deliverEmail({ to: params.toEmail, subject, html, text });
}

/** A therapy-program notice (lib/therapy-emails.ts builds them). */
export async function sendTherapyNoticeEmail(params: {
  to: string | string[];
  recipientName: string | null;
  subject: string;
  paragraphs: string[];
  buttonLabel: string;
  path: string;
}): Promise<void> {
  const { subject, html, text } = therapyNoticeEmail({
    recipientName: params.recipientName,
    subject: params.subject,
    paragraphs: params.paragraphs,
    buttonLabel: params.buttonLabel,
    url: `${getSiteUrl()}${params.path}`,
  });
  await deliverEmail({ to: params.to, subject, html, text });
}

/** A volunteer applicant's reference: the request, or a reminder. */
export async function sendReferenceRequestEmail(params: {
  toEmail: string;
  referenceName: string;
  applicantName: string;
  slot: 1 | 2;
  token: string;
  kind: "request" | "reminder";
  byDate: string;
}): Promise<void> {
  const { subject, html, text } = referenceRequestEmail({
    ...params,
    formUrl: `${getSiteUrl()}/reference/${params.token}`,
  });
  await deliverEmail({ to: params.toEmail, subject, html, text });
}

/**
 * The daily admin digest, to ADMIN_NOTIFICATION_EMAILS (the same list as
 * event-change notifications). Returns false — sends nothing — when there's
 * nothing in any section or nobody to send it to.
 */
export async function sendAdminDigestEmail(
  sections: AdminDigestSection[],
  /** Numbers that aren't tasks (lib/admin-digest.ts DIGEST_NOTES). They
   * only ride along on a digest that's going anyway — a note never causes
   * a send. */
  notes: string[] = [],
): Promise<boolean> {
  const nonEmpty = sections.filter((s) => s.items.length > 0);
  const recipients = (process.env.ADMIN_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  console.log(
    `[admin-digest] ${nonEmpty.reduce((n, s) => n + s.items.length, 0)} item(s); ADMIN_NOTIFICATION_EMAILS parsed to`,
    recipients.length > 0 ? recipients : "(empty — not set, skipping send)",
  );
  if (nonEmpty.length === 0 || recipients.length === 0) return false;
  const { subject, html, text } = adminDigestEmail({ sections: nonEmpty, notes });
  await deliverEmail({ to: recipients, subject, html, text });
  return true;
}

/** The daily thank-you email for retreat gifts (lib/retreat-gift-email.ts
 * decides who gets it and what's in it). */
export async function sendRetreatGiftsEmail({
  toEmail,
  ...content
}: { toEmail: string } & Parameters<typeof retreatGiftsEmail>[0]): Promise<void> {
  const { subject, html, text } = retreatGiftsEmail(content);
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** The one-click unsubscribe headers (RFC 8058) — Gmail and Yahoo show an
 * "Unsubscribe" link beside the sender, which POSTs to `oneClickUrl`. */
function unsubscribeHeaders(oneClickUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${oneClickUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** Links carried by both opportunities emails. `token` is the person's
 * email_preference_tokens row. */
function opportunitiesEmailLinks(token: string) {
  const site = getSiteUrl();
  return {
    unsubscribeUrl: `${site}/unsubscribe/${token}`,
    oneClickUrl: `${site}/api/unsubscribe/${token}`,
    profileUrl: `${site}/protected/profile#volunteer`,
    registerUrl: `${site}/protected/volunteer/register`,
  };
}

/** Every other week: open roles for an approved, registered volunteer
 * (lib/volunteer-opportunities-email.ts decides what's in it). */
export function renderVolunteerOpportunitiesEmail(params: {
  recipientName: string | null;
  events: OpportunitiesEmailEvent[];
  weeks: number;
  token: string;
}) {
  const links = opportunitiesEmailLinks(params.token);
  return volunteerOpportunitiesEmail({ ...params, ...links });
}

/** Same schedule: the finish-registration nudge for an approved volunteer
 * who hasn't registered. */
export function renderFinishRegistrationEmail(params: { recipientName: string | null; token: string }) {
  const links = opportunitiesEmailLinks(params.token);
  return finishRegistrationEmail({ recipientName: params.recipientName, ...links });
}

/** Sends one of the two above, with the one-click unsubscribe headers. */
export async function sendOpportunitiesEmail(params: {
  toEmail: string;
  token: string;
  rendered: { subject: string; html: string; text: string };
}): Promise<void> {
  await deliverEmail({
    to: params.toEmail,
    ...params.rendered,
    headers: unsubscribeHeaders(opportunitiesEmailLinks(params.token).oneClickUrl),
  });
}

/** The weekly outreach email to one chapter's member engagement lead
 * (memberOutreachEmail, lib/members-outreach-email.ts). */
export async function sendMemberOutreachEmail({
  toEmail,
  ...content
}: { toEmail: string } & Parameters<typeof memberOutreachEmail>[0]): Promise<void> {
  const { subject, html, text } = memberOutreachEmail(content);
  await deliverEmail({ to: toEmail, subject, html, text });
}

/** The admins' weekly outreach summary, to ADMIN_NOTIFICATION_EMAILS (the
 * same list as the daily digest). Returns false, sending nothing, when that
 * list is empty. */
export async function sendAdminMemberOutreachEmail(
  content: Parameters<typeof adminMemberOutreachEmail>[0],
): Promise<boolean> {
  const recipients = (process.env.ADMIN_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (recipients.length === 0) return false;
  const { subject, html, text } = adminMemberOutreachEmail(content);
  await deliverEmail({ to: recipients, subject, html, text });
  return true;
}

/** The Monday bulletin email (adminBulletinEmail) to ADMIN_NOTIFICATION_EMAILS.
 * False when that's not set (nothing sent); throws on a failed send. */
export async function sendAdminBulletinEmail(content: BulletinEmailContent): Promise<boolean> {
  const recipients = (process.env.ADMIN_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (recipients.length === 0) return false;
  const { subject, html, text } = adminBulletinEmail(content);
  await deliverEmail({ to: recipients, subject, html, text });
  return true;
}

/** One copy of a Members or roster email (chapterMessageEmail) to one
 * person, reply-to the sender, with the one-click "stop chapter emails"
 * header (lib/bulk-email.ts sends them). */
export async function sendChapterMessageEmail(params: {
  toEmail: string;
  replyTo: string;
  content: ChapterMessageContent;
  /** POST target for mail clients' own unsubscribe button. */
  oneClickUrl: string;
}): Promise<void> {
  const { subject, html, text } = chapterMessageEmail(params.content);
  await deliverEmail({
    to: params.toEmail,
    subject,
    html,
    text,
    replyTo: params.replyTo,
    headers: unsubscribeHeaders(params.oneClickUrl),
    logKind: "bulk",
  });
}

/** A retreat registration email (lib/email/retreat-templates.ts, built by
 * lib/retreat-emails.ts). Throws on failure. */
export async function sendRetreatEmail(to: string | string[], email: { subject: string; html: string; text: string }): Promise<void> {
  await deliverEmail({ to, subject: email.subject, html: email.html, text: email.text });
}

/** Who hears about admin-side retreat events: ADMIN_NOTIFICATION_EMAILS. */
export function adminNotificationRecipients(): string[] {
  return (process.env.ADMIN_NOTIFICATION_EMAILS ?? "")
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
}

// ---- Retreat communications: sent through the Workspace Gmail account ----------------------
// RETREAT_SMTP_USER (the Gmail account, e.g. the default sender's own
// address) and RETREAT_SMTP_PASS (an app password for it) turn this on;
// RETREAT_ALIAS_EMAIL is the shared address (retreats@…) that messages
// from anyone else go out from, set up under "Send mail as" on that
// account. Only retreat communications use it: every other email keeps
// going through EMAIL_PROVIDER.

let retreatTransport: ReturnType<typeof nodemailer.createTransport> | null = null;

function retreatGmail(): { transport: ReturnType<typeof nodemailer.createTransport>; user: string; alias: string } | null {
  const user = process.env.RETREAT_SMTP_USER?.trim();
  const pass = process.env.RETREAT_SMTP_PASS;
  if (!user || !pass) return null;
  if (!retreatTransport) {
    retreatTransport = nodemailer.createTransport({
      host: process.env.RETREAT_SMTP_HOST?.trim() || "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user, pass },
      pool: true,
      maxConnections: 1,
    });
  }
  return { transport: retreatTransport, user, alias: process.env.RETREAT_ALIAS_EMAIL?.trim() || user };
}

/** Is the Gmail connection for retreat communications set up? */
export function retreatGmailConfigured(): boolean {
  return Boolean(process.env.RETREAT_SMTP_USER?.trim() && process.env.RETREAT_SMTP_PASS);
}

/**
 * One retreat communication to one person. From the sender by name: their
 * own address when they're the Gmail account itself, else the shared alias
 * with replies going to them. Until Gmail is set up it goes the ordinary
 * way (EMAIL_PROVIDER), replies still to the sender. Throws on failure.
 */
export async function sendRetreatCommEmail(email: {
  to: string;
  senderName: string;
  senderEmail: string | null;
  subject: string;
  html: string;
  text: string;
}): Promise<{ via: "gmail" | "app" }> {
  const gmail = retreatGmail();
  const replyTo = email.senderEmail ?? undefined;
  if (!gmail) {
    await deliverEmail({ to: email.to, subject: email.subject, html: email.html, text: email.text, replyTo });
    return { via: "app" };
  }
  const own = email.senderEmail?.toLowerCase() === gmail.user.toLowerCase();
  const name = email.senderName.replace(/["\\\r\n]/g, "").trim();
  await gmail.transport.sendMail({
    from: { name, address: own ? gmail.user : gmail.alias },
    to: email.to,
    replyTo: own ? undefined : replyTo,
    subject: email.subject,
    html: email.html,
    text: email.text,
  });
  return { via: "gmail" };
}

/** A retreat session's calendar invite, update or cancellation
 * (lib/retreat-session-invites.ts): the email with its .ics attached. Goes
 * the ordinary way (EMAIL_PROVIDER), like the RSVP invites. Throws on failure. */
export async function sendRetreatSessionInviteEmail(email: {
  to: string;
  subject: string;
  html: string;
  text: string;
  ics: string;
  method: "REQUEST" | "CANCEL";
}): Promise<void> {
  await deliverEmail({
    to: email.to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    attachments: [
      {
        filename: email.method === "CANCEL" ? "cancelled-meeting.ics" : "meeting.ics",
        content: Buffer.from(email.ics, "utf-8").toString("base64"),
        contentType: `text/calendar; method=${email.method}; charset=UTF-8`,
      },
    ],
  });
}
