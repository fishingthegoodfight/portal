/**
 * All RSVP email copy — subject lines, body text, and the HTML wrapper —
 * lives in this one file so it's easy to edit by hand without touching
 * send.ts. Plain and mobile-friendly on purpose: single column, inline
 * styles (email clients strip <style> blocks unreliably), no images.
 */

import { CODE_LIFETIME } from "@/lib/one-time-links";

const ORG_NAME = "Fishing the Good Fight";


export type RsvpEmailEventInfo = {
  name: string;
  /** Pre-formatted in the event's own timezone — see lib/format-date.ts. */
  dateRange: string;
  location: string | null;
  leadName: string | null;
  leadPhone: string | null;
  leadEmail: string | null;
  customNote: string | null;
  /** Public per-occurrence note (events.occurrence_note) — distinct from
   * customNote above (email-only). Rendered only by confirmationEmail and
   * reminderEmail. */
  occurrenceNote: string | null;
  eventUrl: string;
  googleCalendarUrl: string;
  /** Only ever set by the caller (lib/email/send.ts) for someone with a
   * confirmed RSVP — never for waitlisted/offered. Rendered only by
   * confirmationEmail and reminderEmail; see the "Include them in" bullet
   * this was built for. */
  virtualLink: string | null;
  virtualAccessNotes: string | null;
};

export type RenderedEmail = {
  subject: string;
  html: string;
  text: string;
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlWithLineBreaks(value: string): string {
  return escapeHtml(value).replace(/\n/g, "<br>");
}

export function wrapHtml(bodyHtml: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f5f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1917;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f4;padding:24px 0;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:8px;">
            <tr>
              <td style="padding:24px;font-size:15px;line-height:1.5;">
                ${bodyHtml}
                <p style="margin:24px 0 0;font-size:12px;color:#78716c;">${ORG_NAME}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/** The event lead's contact details — the "Day-of questions?" block shared by
 * participant and volunteer emails. */
type LeadContact = Pick<RsvpEmailEventInfo, "leadName" | "leadPhone" | "leadEmail">;

function leadSectionHtml(info: LeadContact): string {
  if (!info.leadName && !info.leadPhone && !info.leadEmail) return "";
  const parts = [
    info.leadName ? escapeHtml(info.leadName) : "",
    info.leadPhone ? escapeHtml(info.leadPhone) : "",
    info.leadEmail
      ? `<a href="mailto:${escapeHtml(info.leadEmail)}" style="color:#166534;">${escapeHtml(info.leadEmail)}</a>`
      : "",
  ].filter(Boolean);
  return `<p style="margin:0 0 16px;"><strong>Day-of questions?</strong><br>${parts.join(" · ")}</p>`;
}

function leadSectionText(info: LeadContact): string {
  if (!info.leadName && !info.leadPhone && !info.leadEmail) return "";
  const contact = [info.leadName, info.leadPhone, info.leadEmail].filter(Boolean).join(" · ");
  return `Day-of questions? ${contact}`;
}

function virtualSectionHtml(info: RsvpEmailEventInfo): string {
  if (!info.virtualLink) return "";
  return [
    `<p style="margin:0 0 4px;"><strong>Join online:</strong> <a href="${escapeHtml(info.virtualLink)}" style="color:#166534;">${escapeHtml(info.virtualLink)}</a></p>`,
    info.virtualAccessNotes
      ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.virtualAccessNotes)}</p>`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function virtualSectionText(info: RsvpEmailEventInfo): string {
  if (!info.virtualLink) return "";
  return [`Join online: ${info.virtualLink}`, info.virtualAccessNotes ?? ""]
    .filter(Boolean)
    .join("\n");
}

/** Visually distinct from the plain paragraphs around it (a tinted box),
 * matching how the site shows it apart from the event's standing
 * description — see EventCard/the RSVP page. */
function occurrenceNoteSectionHtml(info: RsvpEmailEventInfo): string {
  if (!info.occurrenceNote) return "";
  return `<p style="margin:0 0 16px;padding:10px 12px;border-left:3px solid #166534;background:#f0fdf4;">${htmlWithLineBreaks(info.occurrenceNote)}</p>`;
}

function occurrenceNoteSectionText(info: RsvpEmailEventInfo): string {
  return info.occurrenceNote ? `Note: ${info.occurrenceNote}` : "";
}

/*
 * Calendar lines. These deliberately promise no automation, because none is
 * reliable: Gmail only offers an "Add to calendar" prompt for the attached
 * .ics; the Google Calendar link creates a separate entry that nothing can
 * change or remove remotely; and most clients ignore a cancellation .ics from
 * a third-party sender (Outlook honors it, so it's still attached — but never
 * mentioned). So: adding says how to add it, and a cancellation just asks
 * them to delete it themselves if they'd added it.
 */

/** "<lead> open the attached event.ics file, or use Add to Google Calendar." */
function calendarAddHtml(lead: string, googleCalendarUrl: string, file: string): string {
  return `<p style="margin:8px 0 16px;font-size:13px;color:#57534e;">${escapeHtml(lead)} open the attached <strong>${escapeHtml(file)}</strong> file, or use <a href="${googleCalendarUrl}" style="color:#166534;">Add to Google Calendar</a>.</p>`;
}

function calendarAddText(lead: string, googleCalendarUrl: string, file: string): string {
  return `${lead} open the attached ${file} file, or use Add to Google Calendar: ${googleCalendarUrl}`;
}

/** "If you added this event to your calendar, please delete it." */
function calendarDeleteHtml(what: string): string {
  return `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">If you added ${escapeHtml(what)} to your calendar, please delete it.</p>`;
}

function calendarDeleteText(what: string): string {
  return `If you added ${what} to your calendar, please delete it.`;
}

export function confirmationEmail(
  info: RsvpEmailEventInfo,
  status: "confirmed" | "waitlisted",
): RenderedEmail {
  const waitlisted = status === "waitlisted";
  const name = escapeHtml(info.name);

  const subject = waitlisted
    ? `You're on the waitlist: ${info.name}`
    : `You're confirmed: ${info.name}`;

  const heading = waitlisted ? "You're on the waitlist" : "You're confirmed!";
  const introHtml = waitlisted
    ? `You're on the waitlist for <strong>${name}</strong>. We'll email you if a spot opens up.`
    : `You're confirmed for <strong>${name}</strong>.`;
  const introText = waitlisted
    ? `You're on the waitlist for ${info.name}. We'll email you if a spot opens up.`
    : `You're confirmed for ${info.name}.`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">${heading}</p>`,
      `<p style="margin:0 0 16px;">${introHtml}</p>`,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      virtualSectionHtml(info),
      occurrenceNoteSectionHtml(info),
      leadSectionHtml(info),
      info.customNote ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.customNote)}</p>` : "",
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      calendarAddHtml("To add it to your calendar,", info.googleCalendarUrl, "event.ics"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Need to cancel? Visit the event page above and click "Cancel RSVP."</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    heading,
    "",
    introText,
    "",
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    virtualSectionText(info),
    occurrenceNoteSectionText(info),
    leadSectionText(info),
    info.customNote ?? "",
    "",
    `Event page: ${info.eventUrl}`,
    calendarAddText("To add it to your calendar,", info.googleCalendarUrl, "event.ics"),
    "",
    `Need to cancel? Visit the event page and click "Cancel RSVP."`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

export function cancellationEmail(info: RsvpEmailEventInfo): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `RSVP cancelled: ${info.name}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Your RSVP has been cancelled</p>`,
      `<p style="margin:0 0 16px;">You're no longer registered for <strong>${name}</strong> (${escapeHtml(info.dateRange)}).</p>`,
      calendarDeleteHtml("this event"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Changed your mind? <a href="${info.eventUrl}" style="color:#166534;">RSVP again</a>.</p>`,
    ].join("\n"),
  );

  const text = [
    "Your RSVP has been cancelled",
    "",
    `You're no longer registered for ${info.name} (${info.dateRange}).`,
    "",
    calendarDeleteText("this event"),
    "",
    `Changed your mind? RSVP again: ${info.eventUrl}`,
  ].join("\n");

  return { subject, html, text };
}

/**
 * The organizer cancelled the whole event (not a member cancelling their own
 * RSVP — see cancellationEmail above for that). `reason` is always shown,
 * never omitted — the admin cancel form requires one precisely so every
 * confirmed attendee gets a real explanation.
 */
export function eventCancellationEmail(
  info: RsvpEmailEventInfo,
  reason: string,
): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `Cancelled: ${info.name}`;
  const whereSuffix = info.location ? ` · ${info.location}` : "";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">This event has been cancelled</p>`,
      `<p style="margin:0 0 16px;"><strong>${name}</strong> (${escapeHtml(info.dateRange)}${escapeHtml(whereSuffix)}) has been cancelled.</p>`,
      `<p style="margin:0 0 16px;"><strong>Reason:</strong> ${htmlWithLineBreaks(reason)}</p>`,
      calendarDeleteHtml("this event"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Sorry for the inconvenience — we hope to see you at a future event.</p>`,
    ].join("\n"),
  );

  const text = [
    "This event has been cancelled",
    "",
    `${info.name} (${info.dateRange}${whereSuffix}) has been cancelled.`,
    "",
    `Reason: ${reason}`,
    "",
    calendarDeleteText("this event"),
    "",
    "Sorry for the inconvenience — we hope to see you at a future event.",
  ].join("\n");

  return { subject, html, text };
}

/**
 * Sent to confirmed attendees when an edit changes the date, time, or
 * location. Carries a revised .ics (same UID, bumped SEQUENCE — see
 * lib/email/ics.ts), which clients that process updates apply in place; the
 * copy doesn't rely on that (see the calendar lines above).
 */
export function eventUpdateEmail(
  info: RsvpEmailEventInfo,
  options: {
    /** Set (e.g. "Georgia") when the update moved the event to a different
     * state's liability waiver and this attendee hasn't signed the new one. */
    newWaiverStateName?: string;
  } = {},
): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `Updated: ${info.name}`;
  const waiverState = options.newWaiverStateName;

  const introHtml = waiverState
    ? `Details changed for <strong>${name}</strong>, including which liability waiver applies. Updated details below — please review.`
    : `The date, time, or location changed for <strong>${name}</strong>. Updated details below — please review.`;
  const introText = waiverState
    ? `Details changed for ${info.name}, including which liability waiver applies. Updated details below — please review.`
    : `The date, time, or location changed for ${info.name}. Updated details below — please review.`;

  const waiverHtml = waiverState
    ? `<p style="margin:0 0 16px;padding:12px;border:1px solid #f59e0b;border-radius:6px;background:#fffbeb;"><strong>Action needed: sign a new waiver.</strong> This event is now under the ${escapeHtml(waiverState)} liability waiver, so you need to sign the ${escapeHtml(waiverState)} waiver before the event. Your spot is still yours — open the event page, read the waiver, and sign it.</p>`
    : "";
  const waiverText = waiverState
    ? `ACTION NEEDED: sign a new waiver. This event is now under the ${waiverState} liability waiver, so you need to sign the ${waiverState} waiver before the event. Your spot is still yours — open the event page, read the waiver, and sign it: ${info.eventUrl}`
    : "";
  const buttonLabel = waiverState ? "Sign the waiver" : "View event";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">This event has been updated</p>`,
      `<p style="margin:0 0 16px;">${introHtml}</p>`,
      waiverHtml,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      leadSectionHtml(info),
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      calendarAddHtml(
        "If it's on your calendar, delete the old entry and add the updated one:",
        info.googleCalendarUrl,
        "event.ics",
      ),
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "This event has been updated",
    "",
    introText,
    "",
    waiverText,
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    leadSectionText(info),
    "",
    `Event page: ${info.eventUrl}`,
    calendarAddText(
      "If it's on your calendar, delete the old entry and add the updated one:",
      info.googleCalendarUrl,
      "event.ics",
    ),
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * Sent to confirmed attendees when a previously-cancelled event is
 * restored. Carries a fresh METHOD:REQUEST .ics at the bumped
 * `ics_sequence`, for adding it back.
 */
export function eventRestoredEmail(info: RsvpEmailEventInfo): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `Back on: ${info.name}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">This event is back on!</p>`,
      `<p style="margin:0 0 16px;">Good news — <strong>${name}</strong> is happening after all. Details below.</p>`,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      leadSectionHtml(info),
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      calendarAddHtml(
        "If you'd removed it from your calendar, add it back:",
        info.googleCalendarUrl,
        "event.ics",
      ),
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "This event is back on!",
    "",
    `Good news — ${info.name} is happening after all. Details below.`,
    "",
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    leadSectionText(info),
    "",
    `Event page: ${info.eventUrl}`,
    calendarAddText(
      "If you'd removed it from your calendar, add it back:",
      info.googleCalendarUrl,
      "event.ics",
    ),
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

export type EventChangeDiffEntry = {
  label: string;
  before: string;
  after: string;
};

export type EventChangeAction = "created" | "edited" | "cancelled" | "restored" | "deleted";

/**
 * Internal notification to ADMIN_NOTIFICATION_EMAILS — every create, edit,
 * or cancellation, regardless of who made it or whether attendees were also
 * notified. Not attendee-facing, so no .ics attached.
 */
export function adminChangeNotificationEmail({
  action,
  actorLabel,
  eventName,
  chapter = null,
  eventAdminUrl,
  diff,
  reason,
}: {
  action: EventChangeAction;
  actorLabel: string;
  eventName: string;
  /** "Denver" → "Denver chapter"; "Virtual" stays "Virtual". */
  chapter?: string | null;
  eventAdminUrl: string;
  diff: EventChangeDiffEntry[];
  reason?: string | null;
}): RenderedEmail {
  const chapterLabel = chapter ? (chapter === "Virtual" ? "Virtual" : `${chapter} chapter`) : null;
  const subject = `Event ${action}: ${eventName}${chapterLabel ? ` (${chapterLabel})` : ""}`;

  const diffRowsHtml = diff
    .map(
      (d) =>
        `<tr><td style="padding:4px 8px 4px 0;font-weight:600;vertical-align:top;white-space:nowrap;">${escapeHtml(d.label)}</td><td style="padding:4px 8px;color:#78716c;vertical-align:top;">${escapeHtml(d.before) || "—"}</td><td style="padding:4px 0;vertical-align:top;">${escapeHtml(d.after) || "—"}</td></tr>`,
    )
    .join("\n");

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Event ${action}</p>`,
      `<p style="margin:0 0 16px;"><strong>${escapeHtml(actorLabel)}</strong> ${action} <strong>${escapeHtml(eventName)}</strong>${chapterLabel ? ` — ${escapeHtml(chapterLabel)}` : ""}.</p>`,
      reason
        ? `<p style="margin:0 0 16px;"><strong>Reason:</strong> ${htmlWithLineBreaks(reason)}</p>`
        : "",
      diff.length > 0
        ? `<table style="border-collapse:collapse;width:100%;font-size:13px;margin:0 0 16px;"><thead><tr><th style="text-align:left;padding:4px 8px 4px 0;">Field</th><th style="text-align:left;padding:4px 8px;">Before</th><th style="text-align:left;padding:4px 0;">After</th></tr></thead><tbody>${diffRowsHtml}</tbody></table>`
        : "",
      `<p style="margin:16px 0 0;font-size:13px;"><a href="${eventAdminUrl}" style="color:#166534;">View event</a></p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    `Event ${action}`,
    "",
    `${actorLabel} ${action} ${eventName}${chapterLabel ? ` — ${chapterLabel}` : ""}.`,
    reason ? `Reason: ${reason}` : "",
    "",
    ...diff.map((d) => `${d.label}: ${d.before || "—"} -> ${d.after || "—"}`),
    "",
    `View event: ${eventAdminUrl}`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * Internal notification to ADMIN_NOTIFICATION_EMAILS the moment a volunteer
 * application is submitted — whoever it is and whatever state it lands in,
 * so an arrival never depends on catching that day's digest.
 */
export function adminNewApplicationEmail({
  applicantName,
  chapterLabel,
  attended,
  target,
  readyToScreen,
  applicationUrl,
}: {
  applicantName: string;
  chapterLabel: string;
  attended: number;
  target: number;
  readyToScreen: boolean;
  applicationUrl: string;
}): RenderedEmail {
  const subject = `New volunteer application: ${applicantName} (${chapterLabel})`;
  const statusLine = readyToScreen
    ? "Ready to screen: they've met the events-attended minimum."
    : "Waiting on attendance: under the events-attended minimum. It moves to Ready to screen by itself once they reach it.";
  const rows: [string, string][] = [
    ["Applicant", applicantName],
    ["Chapter", chapterLabel],
    ["Events attended", `${attended} of ${target}`],
    ["Status", readyToScreen ? "Ready to screen" : "Waiting on attendance"],
  ];

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">New volunteer application</p>`,
      `<table style="border-collapse:collapse;font-size:14px;margin:0 0 16px;"><tbody>${rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:4px 12px 4px 0;font-weight:600;vertical-align:top;white-space:nowrap;">${escapeHtml(label)}</td><td style="padding:4px 0;vertical-align:top;">${escapeHtml(value)}</td></tr>`,
        )
        .join("")}</tbody></table>`,
      `<p style="margin:0 0 16px;">${escapeHtml(statusLine)}</p>`,
      `<p style="margin:16px 0 0;font-size:13px;"><a href="${escapeHtml(applicationUrl)}" style="color:#166534;">View application</a></p>`,
    ].join("\n"),
  );
  const text = [
    "New volunteer application",
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    statusLine,
    "",
    `View application: ${applicationUrl}`,
  ].join("\n");
  return { subject, html, text };
}

export type ReminderKind = "1week" | "1day";

/**
 * How far off the event is, in words, from the calendar days between today
 * and the event in its own timezone. The cron's windows are 6–7 days for
 * "1week" and 0–1 for "1day" (a catch-up: someone who RSVPs after the
 * day-before run still gets one the morning of), so the wording follows the
 * actual day count rather than the kind.
 */
function reminderWhen(kind: ReminderKind, daysOut: number): {
  /** "is ___" / "volunteering ... ___" */
  phrase: string;
  /** Subject prefix, capitalised. */
  label: string;
} {
  if (kind === "1day") {
    return daysOut <= 0
      ? { phrase: "today", label: "Today" }
      : { phrase: "tomorrow", label: "Tomorrow" };
  }
  return daysOut === 7
    ? { phrase: "one week from now", label: "One week away" }
    : { phrase: `in ${daysOut} days`, label: `${daysOut} days away` };
}

/**
 * Pre-event reminder, sent a week out and again the day before. No .ics — the
 * confirmation email already carried it.
 */
export function reminderEmail(
  info: RsvpEmailEventInfo,
  kind: ReminderKind,
  daysOut: number,
): RenderedEmail {
  const name = escapeHtml(info.name);
  const { phrase: when, label } = reminderWhen(kind, daysOut);
  const subject = `${label}: ${info.name}`;
  const heading =
    kind === "1week" ? "See you in a week!" : daysOut <= 0 ? "See you today!" : "See you tomorrow!";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">${heading}</p>`,
      `<p style="margin:0 0 16px;">A reminder that <strong>${name}</strong> is ${when}.</p>`,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      virtualSectionHtml(info),
      occurrenceNoteSectionHtml(info),
      leadSectionHtml(info),
      info.customNote ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.customNote)}</p>` : "",
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Can't make it? Please let us know: visit the event page above and click "Cancel RSVP."</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    heading,
    "",
    `A reminder that ${info.name} is ${when}.`,
    "",
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    virtualSectionText(info),
    occurrenceNoteSectionText(info),
    leadSectionText(info),
    info.customNote ?? "",
    "",
    `Event page: ${info.eventUrl}`,
    "",
    `Can't make it? Please let us know: visit the event page and click "Cancel RSVP."`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * Sent to the next waitlisted person when a spot opens. The button goes to
 * the event page, where a logged-in "Claim your spot" button confirms them —
 * the offer holds the spot until `expiresLabel` (pre-formatted in the
 * event's timezone).
 */
export function waitlistOfferEmail(info: RsvpEmailEventInfo, expiresLabel: string): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `A spot opened up: ${info.name}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">A spot opened up!</p>`,
      `<p style="margin:0 0 16px;">A spot just opened for <strong>${name}</strong>, and you're next on the waitlist. It's being held for you until <strong>${escapeHtml(expiresLabel)}</strong>.</p>`,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">Claim your spot</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Log in, open the event page, and click "Claim your spot" to confirm. If you don't claim it by ${escapeHtml(expiresLabel)}, it goes to the next person on the waitlist. Can't make it? Click "Decline offer" on the same page so someone else can have it.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "A spot opened up!",
    "",
    `A spot just opened for ${info.name}, and you're next on the waitlist. It's being held for you until ${expiresLabel}.`,
    "",
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    "",
    `Claim your spot: ${info.eventUrl}`,
    "",
    `Log in, open the event page, and click "Claim your spot" to confirm. If you don't claim it by ${expiresLabel}, it goes to the next person on the waitlist. Can't make it? Click "Decline offer" on the same page so someone else can have it.`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * Sent when a waitlist offer lapses unclaimed (the hourly cron), or — with
 * `reason: "capacity"` — when an admin lowered the event's capacity and the
 * offered spot no longer exists. The capacity variant doesn't claim the spot
 * went to the next person (it didn't; there is no spot) and tells them
 * they're back on the waitlist in their original place.
 */
export function waitlistOfferExpiredEmail(
  info: RsvpEmailEventInfo,
  options: { reason?: "capacity" } = {},
): RenderedEmail {
  if (options.reason === "capacity") return waitlistSpotRemovedEmail(info);

  const name = escapeHtml(info.name);
  const subject = `Your spot offer lapsed: ${info.name}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Your spot offer has lapsed</p>`,
      `<p style="margin:0 0 16px;">The spot we were holding for you at <strong>${name}</strong> (${escapeHtml(info.dateRange)}) wasn't claimed in time, so it's been offered to the next person on the waitlist. You're no longer on the waitlist.</p>`,
      calendarDeleteHtml("this event"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Still want to come? You can <a href="${info.eventUrl}" style="color:#166534;">join the waitlist again</a> — you'll go to the back of the line.</p>`,
    ].join("\n"),
  );

  const text = [
    "Your spot offer has lapsed",
    "",
    `The spot we were holding for you at ${info.name} (${info.dateRange}) wasn't claimed in time, so it's been offered to the next person on the waitlist. You're no longer on the waitlist.`,
    "",
    calendarDeleteText("this event"),
    "",
    `Still want to come? Join the waitlist again (you'll go to the back of the line): ${info.eventUrl}`,
  ].join("\n");

  return { subject, html, text };
}

function waitlistSpotRemovedEmail(info: RsvpEmailEventInfo): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `Your spot is no longer available: ${info.name}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Your spot is no longer available</p>`,
      `<p style="margin:0 0 16px;">The capacity for <strong>${name}</strong> (${escapeHtml(info.dateRange)}) was reduced, so the spot we were holding for you is no longer available.</p>`,
      `<p style="margin:0 0 16px;">You're back on the waitlist, in your original place, and we'll email you if a spot opens up.</p>`,
      `<p style="margin:0 0 16px;font-size:13px;color:#57534e;">If you added this event to your calendar, you don't have a confirmed spot yet — you may want to delete it until one opens up.</p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Don't want to stay on the waitlist? Open the <a href="${info.eventUrl}" style="color:#166534;">event page</a> and click "Leave waitlist."</p>`,
    ].join("\n"),
  );

  const text = [
    "Your spot is no longer available",
    "",
    `The capacity for ${info.name} (${info.dateRange}) was reduced, so the spot we were holding for you is no longer available.`,
    "",
    "You're back on the waitlist, in your original place, and we'll email you if a spot opens up.",
    "",
    "If you added this event to your calendar, you don't have a confirmed spot yet — you may want to delete it until one opens up.",
    "",
    `Don't want to stay on the waitlist? Open the event page and click "Leave waitlist": ${info.eventUrl}`,
  ].join("\n");

  return { subject, html, text };
}

const BUTTON_STYLE =
  "display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;";

/** Under the button of an invite: how getting in works, with no credential
 * in the email (lib/one-time-links.ts). */
const CODE_ON_REQUEST_NOTE =
  "The button takes you to a page where you can ask for a sign-in code. It's emailed to you right then, while you're there, and you type it in to set your password. This email has nothing in it that expires.";

/**
 * Sent when an admin invites someone to the volunteer registry — including a
 * re-send, which uses the same copy. `actionUrl` is either the code page
 * (/auth/code?mode=setup, their email filled in — they ask for a code there
 * and set a password) or, for someone who already has a working account, a
 * plain link to the registration form. Neither carries a credential.
 */
export function volunteerInviteEmail({
  recipientName,
  actionUrl,
  needsPasswordSetup,
}: {
  recipientName: string | null;
  actionUrl: string;
  /** True for an account that has no working password yet — a brand-new
   * one, or an earlier invite they never completed. False only for someone
   * who already has a working (password-set) account. */
  needsPasswordSetup: boolean;
}): RenderedEmail {
  const subject = "You're invited to volunteer with Fishing the Good Fight";
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const introHtml = needsPasswordSetup
    ? "You've been invited to join the volunteer team. Click below to set up your account and complete your volunteer registration."
    : "You've been invited to join the volunteer team. Click below to complete your volunteer registration.";
  const introText = needsPasswordSetup
    ? "You've been invited to join the volunteer team. Follow the link below to set up your account and complete your volunteer registration."
    : "You've been invited to join the volunteer team. Follow the link below to complete your volunteer registration.";
  const buttonLabel = needsPasswordSetup ? "Set up your account" : "Complete registration";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">You're invited to volunteer</p>`,
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 16px;">${introHtml}</p>`,
      `<p style="margin:24px 0 8px;"><a href="${actionUrl}" style="${BUTTON_STYLE}">${buttonLabel}</a></p>`,
      ...(needsPasswordSetup
        ? [`<p style="margin:0 0 8px;font-size:13px;color:#57534e;">${escapeHtml(CODE_ON_REQUEST_NOTE)}</p>`]
        : []),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email.</p>`,
    ].join("\n"),
  );

  const text = [
    "You're invited to volunteer",
    "",
    greetingText,
    "",
    introText,
    "",
    `${buttonLabel}: ${actionUrl}`,
    ...(needsPasswordSetup ? ["", CODE_ON_REQUEST_NOTE] : []),
    "",
    "Questions? Just reply to this email.",
  ].join("\n");

  return { subject, html, text };
}

/**
 * An invite to the portal itself — staff, board members, anyone who needs an
 * account but isn't joining the volunteer team (that's volunteerInviteEmail).
 * The button goes to the code page, where they ask for a code and set a
 * password, then land on their profile.
 */
export function personInviteEmail({
  recipientName,
  actionUrl,
}: {
  recipientName: string | null;
  actionUrl: string;
}): RenderedEmail {
  const subject = "You're invited to the Fishing the Good Fight portal";
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const intro =
    "You've been given an account on the Fishing the Good Fight portal. Click below to set your password and check your contact details.";
  const photo =
    "While you're there, you can add a photo on your Profile page so your chapter leaders can greet you by name. It's optional, and only leaders see it.";
  const buttonLabel = "Set up your account";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">You're invited to the portal</p>`,
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 16px;">${intro}</p>`,
      `<p style="margin:24px 0 8px;"><a href="${actionUrl}" style="${BUTTON_STYLE}">${buttonLabel}</a></p>`,
      `<p style="margin:0 0 8px;font-size:13px;color:#57534e;">${escapeHtml(CODE_ON_REQUEST_NOTE)}</p>`,
      `<p style="margin:16px 0 0;">${escapeHtml(photo)}</p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email.</p>`,
    ].join("\n"),
  );

  const text = [
    "You're invited to the portal",
    "",
    greetingText,
    "",
    intro,
    "",
    `${buttonLabel}: ${actionUrl}`,
    "",
    CODE_ON_REQUEST_NOTE,
    "",
    photo,
    "",
    "Questions? Just reply to this email.",
  ].join("\n");

  return { subject, html, text };
}

/**
 * The six-digit code someone just asked for on the code page (/auth/code):
 * to set a password for the first time, or to reset one. Only ever sent
 * because they pressed "Send me a code", so they're at the screen. The link
 * is to the page itself and carries nothing secret.
 */
export function accessCodeEmail({
  recipientName,
  code,
  pageUrl,
}: {
  recipientName: string | null;
  code: string;
  pageUrl: string;
}): RenderedEmail {
  const subject = `Your Fishing the Good Fight code: ${code}`;
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const intro = "Here's the code you asked for. Type it on the page you have open to set your password.";
  const lifetime = `It works once and expires in ${CODE_LIFETIME}. You can always ask for a new one on that page.`;
  const lost = "Closed the page?";
  const ignore = "If you didn't ask for this, you can ignore this email. Nothing changes unless the code is used.";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 16px;">${intro}</p>`,
      `<p style="margin:8px 0 16px;font-size:32px;font-weight:700;letter-spacing:6px;font-family:ui-monospace,Menlo,Consolas,monospace;">${escapeHtml(code)}</p>`,
      `<p style="margin:0 0 16px;font-size:13px;color:#57534e;">${escapeHtml(lifetime)}</p>`,
      `<p style="margin:0 0 16px;">${lost} <a href="${pageUrl}" style="color:#166534;">Open it again</a> and enter your email, the code and a new password.</p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">${ignore}</p>`,
    ].join("\n"),
  );

  const text = [
    greetingText,
    "",
    intro,
    "",
    `Your code: ${code}`,
    "",
    lifetime,
    "",
    `${lost} Open it again and enter your email, the code and a new password: ${pageUrl}`,
    "",
    ignore,
  ].join("\n");

  return { subject, html, text };
}

/**
 * The welcome for someone whose account was created at a walk-up
 * (lib/walkup-welcome.ts): a short follow-up from the chapter, sent the
 * morning after the event, saying plainly why they have an account they
 * didn't create. No credential: the button goes to the public events list,
 * and when they want to RSVP, "Forgot password" emails them a code while
 * they're at the screen. Signed by the event's lead when it has one.
 */
export function walkupWelcomeEmail({
  firstName,
  eventName,
  dayPhrase,
  leadName,
  chapterName,
  eventsUrl,
}: {
  firstName: string | null;
  eventName: string;
  /** "on Monday" or "on October 5" (lib/walkup-welcome.ts). */
  dayPhrase: string;
  leadName: string | null;
  chapterName: string | null;
  /** The public upcoming-events list (/events). */
  eventsUrl: string;
}): RenderedEmail {
  const subject = `Good to meet you at ${eventName}`;
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const thanks = `Thanks for coming to ${eventName} ${dayPhrase}. It was good to meet you.`;
  const why = `When you checked in, we set you up with an account on the ${ORG_NAME} portal so your check-in and waiver were on file. That's why you have an account you didn't create.`;
  const buttonLabel = "See what's coming up";
  const rsvp =
    "When you want to RSVP to something, sign in and use Forgot password: we'll email you a code to set your password.";
  const photo =
    "Once you're signed in, you can add a photo on your Profile page so your chapter leaders can greet you by name. It's optional, and only leaders see it.";
  const closing = "Hope to see you at the next one,";
  const signature = [
    leadName?.trim() || null,
    chapterName?.trim() ? `${chapterName.trim()} chapter · ${ORG_NAME}` : ORG_NAME,
  ].filter((line): line is string => Boolean(line));

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(thanks)}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(why)}</p>`,
      `<p style="margin:16px 0 16px;"><a href="${eventsUrl}" style="${BUTTON_STYLE}">${buttonLabel}</a></p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(rsvp)}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(photo)}</p>`,
      `<p style="margin:16px 0 0;">${escapeHtml(closing)}<br>${signature.map(escapeHtml).join("<br>")}</p>`,
    ].join("\n"),
  );

  const text = [
    greeting,
    "",
    thanks,
    "",
    why,
    "",
    `${buttonLabel}: ${eventsUrl}`,
    "",
    rsvp,
    "",
    photo,
    "",
    closing,
    ...signature,
  ].join("\n");

  return { subject, html, text };
}

/**
 * Sent when an admin merges two profiles of the same person
 * (lib/actions/person-merge.ts), to both addresses: the one they sign in
 * with now, and the one that stopped working, since that's the inbox where
 * "don't use this email" matters most. Lists the contact details kept, with
 * the profile page to fix them, or a reply for the sign-in email, which
 * they can't change themselves.
 */
export function mergedAccountsEmail({
  firstName,
  loginEmail,
  otherEmail,
  details,
  profileUrl,
}: {
  firstName: string | null;
  /** The email they sign in with now. */
  loginEmail: string;
  /** The other profile's email, which no longer signs in. */
  otherEmail: string;
  /** What's on their profile now, in order; value null when nothing is on file. */
  details: { label: string; value: string | null }[];
  profileUrl: string;
}): RenderedEmail {
  const subject = `We combined your two ${ORG_NAME} accounts`;
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const intro = `You had two accounts with us, one for ${otherEmail} and one for ${loginEmail}. We've combined them into one, so your RSVPs, volunteer shifts, waivers and history are all in one place.`;
  const signIn = `From now on, sign in with ${loginEmail}, using the password you had for that email. Forgot it? Use "Forgot your password?" on the sign-in page.`;
  const dontUse = `Please don't sign in with ${otherEmail} or make a new account with it. That account is gone, and a new one would split your history again.`;
  const keptIntro = "Here's what's on your profile now:";
  const notOnFile = "Not on file";
  const fix =
    "If any of this is wrong or out of date, you can change it on your profile. Your sign-in email can't be changed there: reply to this email if it's wrong.";
  const buttonLabel = "Review your profile";
  const reply = "Didn't expect this, or think we got it wrong? Just reply to this email.";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Your accounts are combined</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(intro)}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(signIn)}</p>`,
      `<p style="margin:0 0 16px;padding:12px;background:#fef3c7;border-radius:6px;">${escapeHtml(dontUse)}</p>`,
      `<p style="margin:0 0 8px;"><strong>${keptIntro}</strong></p>`,
      `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;font-size:14px;">`,
      ...details.map(
        (d) =>
          `<tr><td style="padding:2px 12px 2px 0;color:#57534e;vertical-align:top;white-space:nowrap;">${escapeHtml(d.label)}</td><td style="padding:2px 0;vertical-align:top;">${
            d.value ? htmlWithLineBreaks(d.value) : `<span style="color:#78716c;">${notOnFile}</span>`
          }</td></tr>`,
      ),
      `</table>`,
      `<p style="margin:0 0 16px;">${escapeHtml(fix)}</p>`,
      `<p style="margin:16px 0 16px;"><a href="${profileUrl}" style="${BUTTON_STYLE}">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">${escapeHtml(reply)}</p>`,
    ].join("\n"),
  );

  const text = [
    "Your accounts are combined",
    "",
    greeting,
    "",
    intro,
    "",
    signIn,
    "",
    dontUse,
    "",
    keptIntro,
    ...details.map((d) => `  ${d.label}: ${(d.value ?? notOnFile).replace(/\n/g, ", ")}`),
    "",
    fix,
    "",
    `${buttonLabel}: ${profileUrl}`,
    "",
    reply,
  ].join("\n");

  return { subject, html, text };
}

/**
 * Internal heads-up to an event's lead (lead_email) when a participant
 * cancels their confirmed RSVP: who cancelled, and whether the freed spot
 * went to someone on the waitlist.
 */
export function leadParticipantCancelledEmail({
  eventName,
  dateRange,
  eventAdminUrl,
  cancelledBy,
  offeredTo,
}: {
  eventName: string;
  dateRange: string;
  eventAdminUrl: string;
  /** "First Last <email>" — see actorLabel in lib/admin/require-admin.ts. */
  cancelledBy: string;
  /** Labels of the people the freed spot was offered to (empty = nobody was
   * waiting, so it's simply open). */
  offeredTo: string[];
}): RenderedEmail {
  const subject = `RSVP cancelled: ${eventName}`;
  const spotHtml =
    offeredTo.length > 0
      ? `The freed spot was <strong>offered to ${offeredTo.map(escapeHtml).join(", ")}</strong> from the waitlist (24 hours to claim).`
      : `The spot was <strong>not offered to anyone</strong> — nobody was waiting, so it's open.`;
  const spotText =
    offeredTo.length > 0
      ? `The freed spot was offered to ${offeredTo.join(", ")} from the waitlist (24 hours to claim).`
      : "The spot was not offered to anyone — nobody was waiting, so it's open.";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">A participant cancelled</p>`,
      `<p style="margin:0 0 16px;"><strong>${escapeHtml(cancelledBy)}</strong> cancelled their RSVP for <strong>${escapeHtml(eventName)}</strong> (${escapeHtml(dateRange)}).</p>`,
      `<p style="margin:0 0 16px;">${spotHtml}</p>`,
      `<p style="margin:16px 0 0;font-size:13px;"><a href="${eventAdminUrl}" style="color:#166534;">View roster and waitlist</a></p>`,
    ].join("\n"),
  );

  const text = [
    "A participant cancelled",
    "",
    `${cancelledBy} cancelled their RSVP for ${eventName} (${dateRange}).`,
    "",
    spotText,
    "",
    `View roster and waitlist: ${eventAdminUrl}`,
  ].join("\n");

  return { subject, html, text };
}

/**
 * What a volunteer shift email (confirmation, cancellation, reminder) needs.
 * Distinct from RsvpEmailEventInfo — this is about the SHIFT, not the whole
 * event: shiftDateRange is the role's own shift_start/shift_end, not the
 * event's start/end, and there's no waitlist concept here (no volunteer
 * waitlist yet). The lead contact is the event's, same as participants get.
 */
export type VolunteerShiftEmailInfo = {
  eventName: string;
  role: string;
  /** Pre-formatted in the event's own timezone — see lib/format-date.ts. */
  shiftDateRange: string;
  description: string | null;
  whatToBring: string | null;
  location: string | null;
  /** Always included when set — unlike the participant confirmation, a
   * confirmed volunteer signup is itself the "eligible to see it" gate, no
   * separate RSVP status to check (see lib/email/send.ts). */
  virtualLink: string | null;
  virtualAccessNotes: string | null;
  eventUrl: string;
  googleCalendarUrl: string;
  /** The event lead, for day-of questions — rendered by the confirmation and
   * reminder emails (see leadSectionHtml). */
  leadName: string | null;
  leadPhone: string | null;
  leadEmail: string | null;
};

function volunteerWhereHtml(info: VolunteerShiftEmailInfo): string {
  return [
    info.location
      ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
      : "",
    info.virtualLink
      ? `<p style="margin:0 0 4px;"><strong>Join online:</strong> <a href="${escapeHtml(info.virtualLink)}" style="color:#166534;">${escapeHtml(info.virtualLink)}</a></p>`
      : "",
    info.virtualLink && info.virtualAccessNotes
      ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.virtualAccessNotes)}</p>`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function volunteerWhereText(info: VolunteerShiftEmailInfo): string {
  return [
    info.location ? `Where: ${info.location}` : "",
    info.virtualLink ? `Join online: ${info.virtualLink}` : "",
    info.virtualLink ? (info.virtualAccessNotes ?? "") : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Sent when someone signs up for a volunteer shift — carries a
 * METHOD:REQUEST .ics for the SHIFT's own times, not the event's. */
export function volunteerSignupConfirmationEmail(info: VolunteerShiftEmailInfo): RenderedEmail {
  const subject = `You're signed up to volunteer: ${info.role} — ${info.eventName}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">You're signed up to volunteer!</p>`,
      `<p style="margin:0 0 16px;"><strong>${escapeHtml(info.role)}</strong> at <strong>${escapeHtml(info.eventName)}</strong>.</p>`,
      `<p style="margin:0 0 4px;"><strong>Shift:</strong> ${escapeHtml(info.shiftDateRange)}</p>`,
      volunteerWhereHtml(info),
      info.whatToBring
        ? `<p style="margin:0 0 16px;"><strong>What to bring or wear:</strong> ${escapeHtml(info.whatToBring)}</p>`
        : "",
      info.description ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.description)}</p>` : "",
      leadSectionHtml(info),
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      calendarAddHtml("To add your shift to your calendar,", info.googleCalendarUrl, "shift.ics"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Can't make it? Visit the event page above and cancel your volunteer signup.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "You're signed up to volunteer!",
    "",
    `${info.role} at ${info.eventName}.`,
    "",
    `Shift: ${info.shiftDateRange}`,
    volunteerWhereText(info),
    info.whatToBring ? `What to bring or wear: ${info.whatToBring}` : "",
    info.description ?? "",
    leadSectionText(info),
    "",
    `Event page: ${info.eventUrl}`,
    calendarAddText("To add your shift to your calendar,", info.googleCalendarUrl, "shift.ics"),
    "",
    "Can't make it? Visit the event page and cancel your volunteer signup.",
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/** Sent when a volunteer cancels their shift signup — carries a
 * METHOD:CANCEL .ics, same UID as the confirmation. */
export function volunteerCancellationEmail(info: VolunteerShiftEmailInfo): RenderedEmail {
  const subject = `Volunteer signup cancelled: ${info.role} — ${info.eventName}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Your volunteer signup has been cancelled</p>`,
      `<p style="margin:0 0 16px;">You're no longer signed up for <strong>${escapeHtml(info.role)}</strong> at <strong>${escapeHtml(info.eventName)}</strong> (${escapeHtml(info.shiftDateRange)}).</p>`,
      calendarDeleteHtml("this shift"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Changed your mind? <a href="${info.eventUrl}" style="color:#166534;">Sign up again</a> if a spot is still open.</p>`,
    ].join("\n"),
  );

  const text = [
    "Your volunteer signup has been cancelled",
    "",
    `You're no longer signed up for ${info.role} at ${info.eventName} (${info.shiftDateRange}).`,
    "",
    calendarDeleteText("this shift"),
    "",
    `Changed your mind? Sign up again if a spot is still open: ${info.eventUrl}`,
  ].join("\n");

  return { subject, html, text };
}

/** Sent when an admin cancels a volunteer role outright (edit form, "Cancel
 * role") — unlike volunteerCancellationEmail, the volunteer didn't choose
 * this, and there's nothing to sign up for again. Carries a METHOD:CANCEL
 * .ics, same UID as the confirmation. */
export function volunteerRoleCancelledEmail(info: VolunteerShiftEmailInfo): RenderedEmail {
  const subject = `Volunteer role cancelled: ${info.role} — ${info.eventName}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">A volunteer role you signed up for was cancelled</p>`,
      `<p style="margin:0 0 16px;">The organizers cancelled <strong>${escapeHtml(info.role)}</strong> at <strong>${escapeHtml(info.eventName)}</strong> (${escapeHtml(info.shiftDateRange)}), so your signup for it has been cancelled. Thank you for offering your time.</p>`,
      calendarDeleteHtml("this shift"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">You can see any other open volunteer roles on the <a href="${info.eventUrl}" style="color:#166534;">event page</a>.</p>`,
    ].join("\n"),
  );

  const text = [
    "A volunteer role you signed up for was cancelled",
    "",
    `The organizers cancelled ${info.role} at ${info.eventName} (${info.shiftDateRange}), so your signup for it has been cancelled. Thank you for offering your time.`,
    "",
    calendarDeleteText("this shift"),
    "",
    `Any other open volunteer roles are on the event page: ${info.eventUrl}`,
  ].join("\n");

  return { subject, html, text };
}

/** Sent when the whole EVENT is cancelled (cancelEventAction) to each
 * volunteer whose confirmed shift was cancelled with it — the admin's reason
 * plus a METHOD:CANCEL .ics for the shift, same UID as the confirmation. */
export function volunteerShiftEventCancelledEmail(
  info: VolunteerShiftEmailInfo,
  reason: string,
): RenderedEmail {
  const subject = `Event cancelled: ${info.eventName} — your ${info.role} shift is cancelled`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">${escapeHtml(info.eventName)} has been cancelled</p>`,
      `<p style="margin:0 0 16px;">Your volunteer shift as <strong>${escapeHtml(info.role)}</strong> (${escapeHtml(info.shiftDateRange)}) is cancelled along with it — please don't come in for it.</p>`,
      `<p style="margin:0 0 16px;"><strong>Reason:</strong> ${htmlWithLineBreaks(reason)}</p>`,
      calendarDeleteHtml("this shift"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Thank you for offering your time.</p>`,
    ].join("\n"),
  );

  const text = [
    `${info.eventName} has been cancelled`,
    "",
    `Your volunteer shift as ${info.role} (${info.shiftDateRange}) is cancelled along with it — please don't come in for it.`,
    "",
    `Reason: ${reason}`,
    "",
    calendarDeleteText("this shift"),
    "",
    "Thank you for offering your time.",
  ].join("\n");

  return { subject, html, text };
}

/** Sent on restoring a cancelled event (restoreEventAction), when the admin
 * chooses to, to the volunteers whose shifts were cancelled with it. Their
 * signups are NOT restored — this tells them it's back on and they can sign
 * up again. No .ics: they aren't signed up for anything yet. */
export function volunteerEventRestoredEmail(info: VolunteerShiftEmailInfo): RenderedEmail {
  const subject = `Back on: ${info.eventName} — sign up again to volunteer`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">${escapeHtml(info.eventName)} is back on</p>`,
      `<p style="margin:0 0 16px;">This event was cancelled earlier, which also cancelled your volunteer shift as <strong>${escapeHtml(info.role)}</strong> (${escapeHtml(info.shiftDateRange)}). The event has been restored, but your shift <strong>was not</strong> — you're not signed up for it right now.</p>`,
      `<p style="margin:0 0 16px;">If you can still make it, <a href="${info.eventUrl}" style="color:#166534;">sign up again on the event page</a> while spots are open.</p>`,
    ].join("\n"),
  );

  const text = [
    `${info.eventName} is back on`,
    "",
    `This event was cancelled earlier, which also cancelled your volunteer shift as ${info.role} (${info.shiftDateRange}). The event has been restored, but your shift was NOT — you're not signed up for it right now.`,
    "",
    `If you can still make it, sign up again on the event page while spots are open: ${info.eventUrl}`,
  ].join("\n");

  return { subject, html, text };
}

/**
 * Pre-shift reminder (1 week / 1 day out — same cron pass and window as the
 * participant reminder, a separate email). No .ics — the confirmation
 * already carried it.
 */
export function volunteerReminderEmail(
  info: VolunteerShiftEmailInfo,
  kind: ReminderKind,
  daysOut: number,
): RenderedEmail {
  const { phrase: when } = reminderWhen(kind, daysOut);
  const subject = `Volunteering ${kind === "1week" && daysOut === 7 ? "in one week" : when}: ${info.role} — ${info.eventName}`;
  const heading =
    kind === "1week" ? "Your volunteer shift is in a week" : `Your volunteer shift is ${when}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">${heading}</p>`,
      `<p style="margin:0 0 16px;">A reminder that you're volunteering as <strong>${escapeHtml(info.role)}</strong> at <strong>${escapeHtml(info.eventName)}</strong> ${when}.</p>`,
      `<p style="margin:0 0 4px;"><strong>Shift:</strong> ${escapeHtml(info.shiftDateRange)}</p>`,
      volunteerWhereHtml(info),
      info.whatToBring
        ? `<p style="margin:0 0 16px;"><strong>What to bring or wear:</strong> ${escapeHtml(info.whatToBring)}</p>`
        : "",
      leadSectionHtml(info),
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Can't make it? Please let us know: visit the event page above and cancel your volunteer signup.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    heading,
    "",
    `A reminder that you're volunteering as ${info.role} at ${info.eventName} ${when}.`,
    "",
    `Shift: ${info.shiftDateRange}`,
    volunteerWhereText(info),
    info.whatToBring ? `What to bring or wear: ${info.whatToBring}` : "",
    leadSectionText(info),
    "",
    `Event page: ${info.eventUrl}`,
    "",
    "Can't make it? Please let us know: visit the event page and cancel your volunteer signup.",
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * "Switch to volunteering": the one email someone gets after trading their
 * RSVP for a volunteer shift at the same event — in place of both the RSVP
 * cancellation and the volunteer confirmation. Carries the shift's
 * METHOD:REQUEST .ics (and a CANCEL for the event's own calendar entry —
 * see lib/email/send.ts).
 */
export function switchedToVolunteeringEmail(
  info: VolunteerShiftEmailInfo,
  /** The RSVP that was cancelled: 'confirmed' freed a spot; a waitlist place
   * or open offer didn't hold one of their own. */
  previousRsvpStatus: string | null,
): RenderedEmail {
  const subject = `You're volunteering instead: ${info.role} — ${info.eventName}`;
  const rsvpNote =
    previousRsvpStatus === "confirmed"
      ? "Your RSVP to attend has been cancelled, so your spot can go to someone else."
      : previousRsvpStatus === "waitlisted"
        ? "You've been taken off the waitlist to attend."
        : previousRsvpStatus === "offered"
          ? "The spot you were offered to attend has been passed to the next person."
          : "";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">You're now volunteering</p>`,
      `<p style="margin:0 0 16px;">You're signed up to volunteer as <strong>${escapeHtml(info.role)}</strong> at <strong>${escapeHtml(info.eventName)}</strong>.${rsvpNote ? ` ${escapeHtml(rsvpNote)}` : ""}</p>`,
      `<p style="margin:0 0 4px;"><strong>Shift:</strong> ${escapeHtml(info.shiftDateRange)}</p>`,
      volunteerWhereHtml(info),
      info.whatToBring
        ? `<p style="margin:0 0 16px;"><strong>What to bring or wear:</strong> ${escapeHtml(info.whatToBring)}</p>`
        : "",
      info.description ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.description)}</p>` : "",
      leadSectionHtml(info),
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      calendarAddHtml("To add your shift to your calendar,", info.googleCalendarUrl, "shift.ics"),
      previousRsvpStatus
        ? `<p style="margin:0 0 16px;font-size:13px;color:#57534e;">If you added the event itself to your calendar when you RSVP'd, please delete that entry — your shift is a separate one.</p>`
        : "",
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Can't make it? Visit the event page above and cancel your volunteer signup.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "You're now volunteering",
    "",
    `You're signed up to volunteer as ${info.role} at ${info.eventName}.${rsvpNote ? ` ${rsvpNote}` : ""}`,
    "",
    `Shift: ${info.shiftDateRange}`,
    volunteerWhereText(info),
    info.whatToBring ? `What to bring or wear: ${info.whatToBring}` : "",
    info.description ?? "",
    leadSectionText(info),
    "",
    `Event page: ${info.eventUrl}`,
    calendarAddText("To add your shift to your calendar,", info.googleCalendarUrl, "shift.ics"),
    previousRsvpStatus
      ? "If you added the event itself to your calendar when you RSVP'd, please delete that entry — your shift is a separate one."
      : "",
    "",
    "Can't make it? Visit the event page and cancel your volunteer signup.",
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/**
 * "Switch to attending": the one email someone gets after trading their
 * volunteer shift(s) for a confirmed RSVP at the same event — in place of
 * both the volunteer cancellation and the RSVP confirmation. Same event
 * details as confirmationEmail. `cancelledShifts` are "Role (shift time)".
 */
export function switchedToAttendingEmail(
  info: RsvpEmailEventInfo,
  cancelledShifts: string[],
): RenderedEmail {
  const name = escapeHtml(info.name);
  const subject = `You're attending instead: ${info.name}`;
  const shiftList = cancelledShifts.join(", ");

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">You're now attending</p>`,
      `<p style="margin:0 0 16px;">You're confirmed to attend <strong>${name}</strong>. Your volunteer signup${cancelledShifts.length === 1 ? "" : "s"} (${escapeHtml(shiftList)}) ${cancelledShifts.length === 1 ? "has" : "have"} been cancelled so someone else can take ${cancelledShifts.length === 1 ? "it" : "them"}.</p>`,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      virtualSectionHtml(info),
      occurrenceNoteSectionHtml(info),
      leadSectionHtml(info),
      info.customNote ? `<p style="margin:0 0 16px;">${htmlWithLineBreaks(info.customNote)}</p>` : "",
      `<p style="margin:24px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">View event</a></p>`,
      calendarAddHtml("To add the event to your calendar,", info.googleCalendarUrl, "event.ics"),
      `<p style="margin:0 0 16px;font-size:13px;color:#57534e;">If you added your volunteer ${cancelledShifts.length === 1 ? "shift" : "shifts"} to your calendar, please delete ${cancelledShifts.length === 1 ? "it" : "them"}.</p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Need to cancel? Visit the event page above and click "Cancel RSVP."</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "You're now attending",
    "",
    `You're confirmed to attend ${info.name}. Your volunteer signup${cancelledShifts.length === 1 ? "" : "s"} (${shiftList}) ${cancelledShifts.length === 1 ? "has" : "have"} been cancelled so someone else can take ${cancelledShifts.length === 1 ? "it" : "them"}.`,
    "",
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    virtualSectionText(info),
    occurrenceNoteSectionText(info),
    leadSectionText(info),
    info.customNote ?? "",
    "",
    `Event page: ${info.eventUrl}`,
    calendarAddText("To add the event to your calendar,", info.googleCalendarUrl, "event.ics"),
    `If you added your volunteer ${cancelledShifts.length === 1 ? "shift" : "shifts"} to your calendar, please delete ${cancelledShifts.length === 1 ? "it" : "them"}.`,
    "",
    `Need to cancel? Visit the event page and click "Cancel RSVP."`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

/** Internal heads-up to an event's lead (lead_email) when someone signs up
 * for or cancels a volunteer shift — mirrors leadParticipantCancelledEmail
 * above. `action` selects the copy; a no-op when the event has no lead
 * email is the caller's job (see lib/email/send.ts). */
export function leadVolunteerSignupChangeEmail({
  action,
  volunteerName,
  role,
  eventName,
  shiftDateRange,
  eventAdminUrl,
}: {
  action: "signed_up" | "cancelled";
  /** "First Last <email>" — see actorLabel-style formatting, or just the email. */
  volunteerName: string;
  role: string;
  eventName: string;
  shiftDateRange: string;
  eventAdminUrl: string;
}): RenderedEmail {
  const verb = action === "signed_up" ? "signed up for" : "cancelled";
  const subject =
    action === "signed_up"
      ? `Volunteer signed up: ${role} — ${eventName}`
      : `Volunteer cancelled: ${role} — ${eventName}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">A volunteer ${verb} a shift</p>`,
      `<p style="margin:0 0 16px;"><strong>${escapeHtml(volunteerName)}</strong> ${verb} <strong>${escapeHtml(role)}</strong> at <strong>${escapeHtml(eventName)}</strong> (${escapeHtml(shiftDateRange)}).</p>`,
      `<p style="margin:16px 0 0;font-size:13px;"><a href="${eventAdminUrl}" style="color:#166534;">View event roster</a></p>`,
    ].join("\n"),
  );

  const text = [
    `A volunteer ${verb} a shift`,
    "",
    `${volunteerName} ${verb} ${role} at ${eventName} (${shiftDateRange}).`,
    "",
    `View event roster: ${eventAdminUrl}`,
  ].join("\n");

  return { subject, html, text };
}

/**
 * To a volunteer applicant: "book a call with us" — the screening call, via
 * the scheduling link from Setup (a Google Calendar appointment schedule).
 */
export function applicationInviteToScheduleEmail({
  recipientName,
  schedulingUrl,
}: {
  recipientName: string | null;
  schedulingUrl: string;
}): RenderedEmail {
  const subject = "Let's talk about volunteering with Fishing the Good Fight";
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const intro =
    "Thanks for applying to volunteer with Fishing the Good Fight. The next step is a short call so we can get to know you, answer your questions, and talk about where you'd fit best.";
  const ask = "Pick a time that works for you:";
  const buttonLabel = "Book a call";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Let's set up a call</p>`,
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 16px;">${intro}</p>`,
      `<p style="margin:0 0 8px;">${ask}</p>`,
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(schedulingUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">If none of the times work, just reply to this email and we'll sort something out.</p>`,
    ].join("\n"),
  );
  const text = [
    "Let's set up a call",
    "",
    greetingText,
    "",
    intro,
    "",
    `${ask} ${schedulingUrl}`,
    "",
    "If none of the times work, just reply to this email and we'll sort something out.",
  ].join("\n");
  return { subject, html, text };
}

/**
 * To a volunteer applicant: we'd like to see you at a few more events before
 * we talk. Warm, and explicitly not a no — the application stays open and
 * picks itself back up once they've been to a few more.
 */
export function applicationAttendMoreEventsEmail({
  recipientName,
  eventsUrl,
}: {
  recipientName: string | null;
  eventsUrl: string;
}): RenderedEmail {
  const subject = "Thanks for applying to volunteer — a quick next step";
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const paragraphs = [
    "Thanks for applying to volunteer with Fishing the Good Fight — we've got your application, and we're really glad you want to be part of this.",
    "Before we sit down and talk, we'd love to see you at a few more of our events. It's how we get to know each other, and it's the best way for you to see what volunteering here actually looks like.",
    "This isn't a no. Your application stays open — you don't need to reapply. Once you've been to a few more events, it comes back to us and we'll reach out about a call.",
  ];
  const buttonLabel = "See upcoming events";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">We've got your application</p>`,
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      ...paragraphs.map((p) => `<p style="margin:0 0 16px;">${escapeHtml(p)}</p>`),
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(eventsUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email.</p>`,
    ].join("\n"),
  );
  const text = [
    "We've got your application",
    "",
    greetingText,
    "",
    ...paragraphs.flatMap((p) => [p, ""]),
    `${buttonLabel}: ${eventsUrl}`,
    "",
    "Questions? Just reply to this email.",
  ].join("\n");
  return { subject, html, text };
}

/**
 * To a volunteer applicant, on approval (phase 4): welcome, the roles
 * they're approved for, and the registration form — prefilled from their
 * application, to check and update.
 */
export function volunteerApprovedEmail({
  recipientName,
  roleNames,
  registerUrl,
}: {
  recipientName: string | null;
  roleNames: string[];
  registerUrl: string;
}): RenderedEmail {
  const subject = "Welcome to the Fishing the Good Fight volunteer team";
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const intro =
    "Thank you for everything you've shared with us through your application, your call and your references. We're glad to say you've been approved to volunteer with Fishing the Good Fight.";
  const rolesIntro = roleNames.length === 1 ? "You're approved as:" : "You're approved for these roles:";
  const next =
    "The last step is your volunteer registration: a few details, the volunteer waiver, and a quick check of your availability and certifications. We've filled in what you told us on your application, so it's mostly confirming what's changed.";
  const buttonLabel = "Complete your registration";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Welcome to the team</p>`,
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(intro)}</p>`,
      `<p style="margin:0 0 8px;">${rolesIntro}</p>`,
      `<ul style="margin:0 0 16px;padding-left:20px;">${roleNames.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>`,
      `<p style="margin:0 0 16px;">${escapeHtml(next)}</p>`,
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(registerUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email.</p>`,
    ].join("\n"),
  );
  const text = [
    "Welcome to the team",
    "",
    greetingText,
    "",
    intro,
    "",
    rolesIntro,
    ...roleNames.map((n) => `- ${n}`),
    "",
    next,
    "",
    `${buttonLabel}: ${registerUrl}`,
    "",
    "Questions? Just reply to this email.",
  ].join("\n");
  return { subject, html, text };
}

/**
 * To a volunteer applicant's reference: the request, or a reminder of it.
 * Names the applicant and says they gave us this person's name; about three
 * minutes; roughly when we need it. The link is theirs alone (a one-use
 * token) — no account needed.
 */
export function referenceRequestEmail({
  referenceName,
  applicantName,
  slot,
  formUrl,
  kind,
  byDate,
}: {
  referenceName: string;
  applicantName: string;
  slot: 1 | 2;
  formUrl: string;
  kind: "request" | "reminder";
  /** "Monday, October 5" — when we'd like it by. */
  byDate: string;
}): RenderedEmail {
  const subject =
    kind === "request"
      ? `${applicantName} listed you as a reference`
      : `Reminder: a reference for ${applicantName}`;
  const heading = kind === "request" ? "Could you be a reference?" : "A quick reminder";
  const paragraphs = [
    kind === "request"
      ? `${applicantName} is applying to volunteer with Fishing the Good Fight and told us you'd be a good reference${slot === 1 ? " — as a fellow FTGF volunteer, you've seen them with us" : ""}.`
      : `A little while ago we asked if you'd be a reference for ${applicantName}, who's applying to volunteer with Fishing the Good Fight. We haven't heard back yet, and it would really help.`,
    "It takes about three minutes: a few short questions, no account or login needed.",
    `We'd be grateful to hear from you by ${byDate}.`,
  ];
  const buttonLabel = "Answer a few questions";
  const privacy = `Your answers go to the FTGF volunteer team, not to ${applicantName}. The link is just for you, and works once.`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">${heading}</p>`,
      `<p style="margin:0 0 16px;">Hi ${escapeHtml(referenceName)},</p>`,
      ...paragraphs.map((p) => `<p style="margin:0 0 16px;">${escapeHtml(p)}</p>`),
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(formUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">${escapeHtml(privacy)} Questions? Just reply to this email.</p>`,
    ].join("\n"),
  );
  const text = [
    heading,
    "",
    `Hi ${referenceName},`,
    "",
    ...paragraphs.flatMap((p) => [p, ""]),
    `${buttonLabel}: ${formUrl}`,
    "",
    `${privacy} Questions? Just reply to this email.`,
  ].join("\n");
  return { subject, html, text };
}

/** One section of the daily admin digest — e.g. "Applications now ready to
 * screen" or "Overdue references". */
export type AdminDigestSection = {
  title: string;
  /** One line under the title, optional. */
  intro?: string;
  items: { label: string; detail?: string; url: string }[];
};

function digestSectionHtml(section: AdminDigestSection): string {
  return [
    `<p style="margin:20px 0 4px;font-weight:600;">${escapeHtml(section.title)} (${section.items.length})</p>`,
    section.intro ? `<p style="margin:0 0 8px;font-size:13px;color:#57534e;">${escapeHtml(section.intro)}</p>` : "",
    `<ul style="margin:0;padding-left:20px;">`,
    ...section.items.map(
      (item) =>
        `<li style="margin:0 0 6px;"><a href="${escapeHtml(item.url)}">${escapeHtml(item.label)}</a>${
          item.detail ? ` <span style="color:#57534e;">— ${escapeHtml(item.detail)}</span>` : ""
        }</li>`,
    ),
    `</ul>`,
  ].join("\n");
}

function digestSectionText(section: AdminDigestSection): string[] {
  return [
    "",
    `${section.title} (${section.items.length})`,
    ...(section.intro ? [section.intro] : []),
    ...section.items.map((item) => `- ${item.label}${item.detail ? ` — ${item.detail}` : ""}: ${item.url}`),
  ];
}

/**
 * The daily thank-you email (lib/retreat-gift-email.ts): people whose
 * retreat payment includes a gift, the new ones first, then whoever is
 * still to thank from before.
 */
export function retreatGiftsEmail({
  recipientName,
  fresh,
  waiting,
  listUrl,
}: {
  recipientName: string | null;
  fresh: AdminDigestSection["items"];
  waiting: AdminDigestSection["items"];
  listUrl: string;
}): RenderedEmail {
  const total = fresh.length + waiting.length;
  const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
  const subject =
    fresh.length > 0
      ? `${fresh.length} new retreat ${fresh.length === 1 ? "gift" : "gifts"} to say thank you for`
      : `${people(total)} still to thank for a retreat gift`;
  const greeting = recipientName ? `Hi ${recipientName},` : "Hi,";
  const intro =
    "These people paid more than the true cost of their retreat, or added a donation. Once you've thanked someone, open the list and tap how, and they'll drop off this email.";
  const sections: AdminDigestSection[] = [
    { title: "New", items: fresh },
    { title: "Still to thank", items: waiting },
  ].filter((s) => s.items.length > 0);
  const buttonLabel = "Open the thank-you list";
  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(intro)}</p>`,
      ...sections.map(digestSectionHtml),
      `<p style="margin:20px 0 8px;"><a href="${escapeHtml(listUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
    ].join("\n"),
  );
  const text = [greeting, "", intro, ...sections.flatMap(digestSectionText), "", `${buttonLabel}: ${listUrl}`].join("\n");
  return { subject, html, text };
}

/**
 * The daily admin digest: everything needing an admin's attention, as
 * sections in priority order, then `notes` — numbers worth seeing that
 * aren't tasks (they're left out of the count in the subject). Only sent
 * when at least one section has items; notes never send it by themselves.
 */
export function adminDigestEmail({
  sections,
  notes = [],
}: {
  sections: AdminDigestSection[];
  notes?: string[];
}): RenderedEmail {
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  const subject = `FTGF portal: ${total} ${total === 1 ? "thing needs" : "things need"} your attention`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Needs your attention</p>`,
      ...sections.map(digestSectionHtml),
      ...(notes.length > 0
        ? [
            `<p style="margin:24px 0 4px;font-weight:600;">For information</p>`,
            ...notes.map((note) => `<p style="margin:0 0 6px;font-size:13px;color:#57534e;">${escapeHtml(note)}</p>`),
          ]
        : []),
    ].join("\n"),
  );
  const text = [
    "Needs your attention",
    ...sections.flatMap(digestSectionText),
    ...(notes.length > 0 ? ["", "For information", ...notes] : []),
  ].join("\n");
  return { subject, html, text };
}

/** One event in the volunteer opportunities email, pre-formatted. */
export type OpportunitiesEmailEvent = {
  name: string;
  /** In the event's own timezone — see lib/format-date.ts. */
  dateRange: string;
  /** "Denver chapter", or "Virtual". */
  chapterLabel: string;
  /** Venue and city, the free-text location, or "Online". */
  venue: string;
  /** The event page, where the Volunteer section's sign-up buttons are. */
  url: string;
  roles: { role: string; shiftRange: string; openSlots: number }[];
};

/** The unsubscribe footer on both opportunities emails. */
function opportunitiesFooterHtml(unsubscribeUrl: string, profileUrl: string): string {
  return `<p style="margin:24px 0 0;font-size:12px;color:#78716c;">You're getting this because you're an approved ${ORG_NAME} volunteer. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#78716c;">Unsubscribe</a> from these emails, or change it any time on <a href="${escapeHtml(profileUrl)}" style="color:#78716c;">your profile</a>.</p>`;
}

function opportunitiesFooterText(unsubscribeUrl: string, profileUrl: string): string {
  return [
    `You're getting this because you're an approved ${ORG_NAME} volunteer.`,
    `Unsubscribe: ${unsubscribeUrl}`,
    `Or change it on your profile: ${profileUrl}`,
  ].join("\n");
}

const slotsLabel = (n: number) => `${n} ${n === 1 ? "spot" : "spots"} open`;

/**
 * Every other week, to an approved, registered volunteer: open roles they're
 * approved for at events in their region over the next six weeks (every
 * region for someone with no local chapter). Only sent when there's at least
 * one — see lib/volunteer-opportunities-email.ts.
 */
export function volunteerOpportunitiesEmail({
  recipientName,
  events,
  weeks,
  unsubscribeUrl,
  profileUrl,
}: {
  recipientName: string | null;
  events: OpportunitiesEmailEvent[];
  weeks: number;
  unsubscribeUrl: string;
  profileUrl: string;
}): RenderedEmail {
  const roleCount = events.reduce((n, e) => n + e.roles.length, 0);
  const subject = `Volunteer opportunities: ${roleCount} open ${roleCount === 1 ? "role" : "roles"} in the next ${weeks} weeks`;
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const intro = `Here's where we could use you over the next ${weeks} weeks — open roles you're approved for. Tap an event to sign up.`;

  const eventHtml = (e: OpportunitiesEmailEvent) =>
    [
      `<div style="margin:0 0 20px;padding:12px 14px;border:1px solid #e7e5e4;border-radius:6px;">`,
      `<p style="margin:0 0 4px;font-weight:600;"><a href="${escapeHtml(e.url)}" style="color:#166534;">${escapeHtml(e.name)}</a></p>`,
      `<p style="margin:0 0 2px;font-size:14px;">${escapeHtml(e.dateRange)}</p>`,
      `<p style="margin:0 0 10px;font-size:14px;color:#57534e;">${escapeHtml(e.chapterLabel)} · ${escapeHtml(e.venue)}</p>`,
      `<ul style="margin:0 0 10px;padding-left:20px;font-size:14px;">${e.roles
        .map(
          (r) =>
            `<li style="margin:0 0 4px;"><strong>${escapeHtml(r.role)}</strong> — ${escapeHtml(r.shiftRange)} · ${slotsLabel(r.openSlots)}</li>`,
        )
        .join("")}</ul>`,
      `<p style="margin:0;"><a href="${escapeHtml(e.url)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:8px 14px;border-radius:6px;font-size:14px;font-weight:600;">Sign up</a></p>`,
      `</div>`,
    ].join("");

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Volunteer opportunities</p>`,
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 20px;">${escapeHtml(intro)}</p>`,
      ...events.map(eventHtml),
      `<p style="margin:0;font-size:13px;color:#57534e;">Questions? Just reply to this email.</p>`,
      opportunitiesFooterHtml(unsubscribeUrl, profileUrl),
    ].join("\n"),
  );

  const text = [
    "Volunteer opportunities",
    "",
    greetingText,
    "",
    intro,
    "",
    ...events.flatMap((e) => [
      e.name,
      e.dateRange,
      `${e.chapterLabel} · ${e.venue}`,
      ...e.roles.map((r) => `- ${r.role} — ${r.shiftRange} · ${slotsLabel(r.openSlots)}`),
      `Sign up: ${e.url}`,
      "",
    ]),
    "Questions? Just reply to this email.",
    "",
    opportunitiesFooterText(unsubscribeUrl, profileUrl),
  ].join("\n");
  return { subject, html, text };
}

/**
 * Same schedule, to an approved volunteer who hasn't completed volunteer
 * registration: a short nudge with the link. They can't take a shift until
 * they do (registration is where this year's volunteer waiver is signed).
 */
export function finishRegistrationEmail({
  recipientName,
  registerUrl,
  unsubscribeUrl,
  profileUrl,
}: {
  recipientName: string | null;
  registerUrl: string;
  unsubscribeUrl: string;
  profileUrl: string;
}): RenderedEmail {
  const subject = "Finish your volunteer registration";
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const body =
    "You're approved to volunteer with Fishing the Good Fight — thank you. There's one step left before you can sign up for shifts: your volunteer registration. It's a few details, this year's volunteer waiver, and a check of your availability and certifications.";
  const buttonLabel = "Complete your registration";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(body)}</p>`,
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(registerUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email.</p>`,
      opportunitiesFooterHtml(unsubscribeUrl, profileUrl),
    ].join("\n"),
  );
  const text = [
    greetingText,
    "",
    body,
    "",
    `${buttonLabel}: ${registerUrl}`,
    "",
    "Questions? Just reply to this email.",
    "",
    opportunitiesFooterText(unsubscribeUrl, profileUrl),
  ].join("\n");
  return { subject, html, text };
}

/** One person in the weekly outreach email, pre-formatted
 * (lib/members-outreach-email.ts). */
export type OutreachEmailPerson = {
  name: string;
  /** Their row on Members. */
  url: string;
  /** Short lines under the name: phone, attendance, last outreach. */
  lines: string[];
};

/** One "Needs outreach" section: New, One visit, Quiet, Dropped, Active. */
export type OutreachEmailSection = {
  title: string;
  hint: string;
  people: OutreachEmailPerson[];
};

function outreachSectionsHtml(sections: OutreachEmailSection[]): string {
  return sections
    .map((section) =>
      [
        `<p style="margin:20px 0 2px;font-weight:600;">${escapeHtml(section.title)} (${section.people.length})</p>`,
        `<p style="margin:0 0 8px;font-size:13px;color:#57534e;">${escapeHtml(section.hint)}</p>`,
        ...section.people.map(
          (person) =>
            `<p style="margin:0 0 10px;"><a href="${escapeHtml(person.url)}" style="font-weight:600;">${escapeHtml(person.name)}</a>${person.lines
              .map((line) => `<br><span style="font-size:13px;color:#57534e;">${escapeHtml(line)}</span>`)
              .join("")}</p>`,
        ),
      ].join("\n"),
    )
    .join("\n");
}

function outreachSectionsText(sections: OutreachEmailSection[]): string[] {
  return sections.flatMap((section) => [
    "",
    `${section.title} (${section.people.length})`,
    section.hint,
    ...section.people.flatMap((person) => [`- ${person.name}: ${person.url}`, ...person.lines.map((line) => `  ${line}`)]),
  ]);
}

const peopleCount = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * The weekly "who to reach out to" email to the person picked for a
 * chapter in Setup → Members: the chapter's "Needs outreach" sections, as on the Members page.
 * Only sent when there's at least one person.
 */
export function memberOutreachEmail({
  firstName,
  chapter,
  sections,
  membersUrl,
}: {
  firstName: string | null;
  chapter: string;
  sections: OutreachEmailSection[];
  /** The chapter's Members page. */
  membersUrl: string;
}): RenderedEmail {
  const total = sections.reduce((n, s) => n + s.people.length, 0);
  const subject = `${chapter}: ${peopleCount(total)} to reach out to this week`;
  const greeting = firstName ? `Hi ${firstName},` : "Hi,";
  const intro = `Here's who in the ${chapter} chapter could use some outreach this week. A call, text, email or a word at the next event all count.`;
  const howTo = "When you reach someone, log it on Members (Log outreach) so the rest of the team knows, and they'll drop off next week's list.";
  const why = `You get this because you're set to receive the ${chapter} chapter's weekly outreach list. An admin can change that in Setup → Members.`;
  const buttonLabel = "Open Members";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>`,
      `<p style="margin:0 0 8px;">${escapeHtml(intro)}</p>`,
      outreachSectionsHtml(sections),
      `<p style="margin:20px 0 16px;"><a href="${escapeHtml(membersUrl)}" style="${BUTTON_STYLE}">${buttonLabel}</a></p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(howTo)}</p>`,
      `<p style="margin:0;font-size:12px;color:#78716c;">${escapeHtml(why)}</p>`,
    ].join("\n"),
  );
  const text = [
    greeting,
    "",
    intro,
    ...outreachSectionsText(sections),
    "",
    `${buttonLabel}: ${membersUrl}`,
    "",
    howTo,
    "",
    why,
  ].join("\n");
  return { subject, html, text };
}

/** One chapter in the admins' weekly outreach summary. */
export type AdminOutreachChapter = {
  chapter: string;
  total: number;
  /** Who this chapter's email went to; null when nobody's picked. */
  sentTo: string | null;
  /** Why it went to nobody, when someone is picked but can't get it. */
  problem: string | null;
  /** The full list, only for a chapter nobody was sent it for. */
  sections: OutreachEmailSection[];
};

/**
 * The admins' one weekly outreach email: each chapter's count and who it
 * went to, and the whole list for any chapter with nobody to send it to,
 * so an admin can fill the role (or do the outreach).
 */
export function adminMemberOutreachEmail({
  chapters,
  noChapterCount,
  membersUrl,
  setupUrl,
}: {
  chapters: AdminOutreachChapter[];
  /** People with no home chapter who need outreach (only admins see them). */
  noChapterCount: number;
  /** Members, all chapters. */
  membersUrl: string;
  /** Setup → Members, where the role is chosen. */
  setupUrl: string;
}): RenderedEmail {
  const total = chapters.reduce((n, c) => n + c.total, 0) + noChapterCount;
  const uncovered = chapters.filter((c) => !c.sentTo && c.total > 0);
  const subject = `Members: ${peopleCount(total)} to reach out to this week${
    uncovered.length > 0 ? ` (${uncovered.length} ${uncovered.length === 1 ? "chapter has" : "chapters have"} no one to send it to)` : ""
  }`;
  const summaryLine = (c: AdminOutreachChapter) =>
    `${c.chapter}: ${peopleCount(c.total)}${
      c.total === 0
        ? ""
        : c.sentTo
          ? ` · sent to ${c.sentTo}`
          : ` · not sent to anyone (${c.problem ?? "nobody is picked to receive it"})`
    }`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">Members outreach this week</p>`,
      `<ul style="margin:0 0 8px;padding-left:20px;">`,
      ...chapters.map((c) => `<li style="margin:0 0 4px;">${escapeHtml(summaryLine(c))}</li>`),
      noChapterCount > 0
        ? `<li style="margin:0 0 4px;">${escapeHtml(`No home chapter: ${peopleCount(noChapterCount)} (only admins see them)`)}</li>`
        : "",
      `</ul>`,
      ...uncovered.map(
        (c) =>
          `<p style="margin:24px 0 0;font-size:16px;font-weight:600;">${escapeHtml(c.chapter)}: nobody was sent this list</p>${outreachSectionsHtml(c.sections)}`,
      ),
      `<p style="margin:20px 0 16px;"><a href="${escapeHtml(membersUrl)}" style="${BUTTON_STYLE}">Open Members</a></p>`,
      `<p style="margin:0;font-size:12px;color:#78716c;">Who gets each chapter's email, and on which day: <a href="${escapeHtml(setupUrl)}">Setup → Members</a>.</p>`,
    ].join("\n"),
  );
  const text = [
    "Members outreach this week",
    "",
    ...chapters.map((c) => `- ${summaryLine(c)}`),
    ...(noChapterCount > 0 ? [`- No home chapter: ${peopleCount(noChapterCount)} (only admins see them)`] : []),
    ...uncovered.flatMap((c) => ["", `${c.chapter}: nobody was sent this list`, ...outreachSectionsText(c.sections)]),
    "",
    `Open Members: ${membersUrl}`,
    `Who gets each chapter's email, and on which day: ${setupUrl}`,
  ].join("\n");
  return { subject, html, text };
}

/** The Monday bulletin email, pre-formatted (lib/bulletin.ts). */
export type BulletinEmailContent = {
  /** "Oct 12 – Oct 25". */
  rangeLabel: string;
  /** The printable page, every region. */
  bulletinUrl: string;
  /** The same page narrowed to each region, for a lead printing just theirs. */
  regionLinks: { name: string; url: string }[];
  eventCount: number;
  openVolunteerSlots: number;
  /** Events in the next two weeks still short of volunteers, soonest first. */
  needs: { name: string; when: string; chapter: string | null; roles: string; url: string }[];
  retreats: { name: string; dates: string; enrolled: number; capacity: number | null }[];
};

/**
 * Every Monday, to the admins: the weekly bulletin to print or pass on to
 * chapter leads — a link to the printable page (whole, or per region), and
 * at a glance what's on it.
 */
export function adminBulletinEmail(content: BulletinEmailContent): RenderedEmail {
  const { rangeLabel, bulletinUrl, regionLinks, eventCount, openVolunteerSlots, needs, retreats } = content;
  const events = `${eventCount} ${eventCount === 1 ? "event" : "events"}`;
  const subject = `Weekly bulletin, ${rangeLabel}: ${events}${
    needs.length > 0 ? `, ${needs.length} short of volunteers` : ""
  }`;
  const glance = [
    `${events} in the next two weeks`,
    `${openVolunteerSlots} volunteer ${openVolunteerSlots === 1 ? "spot" : "spots"} to fill${
      needs.length > 0 ? ` across ${needs.length} ${needs.length === 1 ? "event" : "events"}` : ""
    }`,
    `${retreats.length} ${retreats.length === 1 ? "retreat" : "retreats"} open for enrollment`,
  ];
  const retreatLine = (r: BulletinEmailContent["retreats"][number]) =>
    `${r.name} (${r.dates}): ${r.enrolled}${r.capacity != null ? ` of ${r.capacity}` : ""} enrolled`;
  const needDetail = (n: BulletinEmailContent["needs"][number]) =>
    `${n.when}${n.chapter ? ` · ${n.chapter}` : ""} · needs ${n.roles}`;

  const html = wrapHtml(
    [
      `<p style="margin:0 0 4px;font-size:18px;font-weight:600;">This week's bulletin</p>`,
      `<p style="margin:0 0 16px;color:#57534e;">${escapeHtml(rangeLabel)}</p>`,
      `<ul style="margin:0 0 16px;padding-left:20px;">${glance.map((line) => `<li style="margin:0 0 4px;">${escapeHtml(line)}</li>`).join("")}</ul>`,
      `<p style="margin:0 0 8px;"><a href="${escapeHtml(bulletinUrl)}" style="${BUTTON_STYLE}">Open &amp; print the bulletin</a></p>`,
      regionLinks.length > 1
        ? `<p style="margin:0 0 16px;font-size:13px;color:#57534e;">Just one region: ${regionLinks
            .map((r) => `<a href="${escapeHtml(r.url)}">${escapeHtml(r.name)}</a>`)
            .join(" · ")}</p>`
        : "",
      needs.length > 0
        ? [
            `<p style="margin:20px 0 4px;font-weight:600;">Events still in need of volunteers</p>`,
            `<ul style="margin:0;padding-left:20px;">`,
            ...needs.map(
              (n) =>
                `<li style="margin:0 0 6px;"><a href="${escapeHtml(n.url)}">${escapeHtml(n.name)}</a> <span style="color:#57534e;">— ${escapeHtml(needDetail(n))}</span></li>`,
            ),
            `</ul>`,
          ].join("\n")
        : "",
      retreats.length > 0
        ? [
            `<p style="margin:20px 0 4px;font-weight:600;">Retreats</p>`,
            `<ul style="margin:0;padding-left:20px;">`,
            ...retreats.map((r) => `<li style="margin:0 0 6px;">${escapeHtml(retreatLine(r))}</li>`),
            `</ul>`,
          ].join("\n")
        : "",
      `<p style="margin:20px 0 0;font-size:12px;color:#78716c;">The page is public (no sign-in needed) and always shows the latest numbers, so leads can print it the day of their event.</p>`,
    ].join("\n"),
  );
  const text = [
    `This week's bulletin — ${rangeLabel}`,
    "",
    ...glance.map((line) => `- ${line}`),
    "",
    `Open & print the bulletin: ${bulletinUrl}`,
    ...(regionLinks.length > 1 ? ["Just one region:", ...regionLinks.map((r) => `- ${r.name}: ${r.url}`)] : []),
    ...(needs.length > 0 ? ["", "Events still in need of volunteers", ...needs.map((n) => `- ${n.name} — ${needDetail(n)}: ${n.url}`)] : []),
    ...(retreats.length > 0 ? ["", "Retreats", ...retreats.map((r) => `- ${retreatLine(r)}`)] : []),
    "",
    "The page is public (no sign-in needed) and always shows the latest numbers, so leads can print it the day of their event.",
  ].join("\n");
  return { subject, html, text };
}

/** One copy of a Members or roster email, merge fields already filled. */
export type ChapterMessageContent = {
  subject: string;
  body: string;
  /** signatureLines(): the sender, then the chapter line. */
  signature: [string, string];
  /** The "stop chapter emails" page for this recipient. */
  stopUrl: string;
  /** "Send me a test": marked as a test, to the sender. */
  test?: boolean;
};

/**
 * A message a lead or admin wrote on Members or an event roster
 * (lib/bulk-email.ts). Plain text, sent to each person on their own, from
 * the portal with reply-to the sender. Every copy has the link to stop
 * these emails; event logistics emails aren't affected by it.
 */
export function chapterMessageEmail({ subject, body, signature, stopUrl, test }: ChapterMessageContent): RenderedEmail {
  const footer =
    "You're getting this as a member of Fishing the Good Fight. Emails about events you've signed up for (changes and cancellations) still come either way.";
  const html = wrapHtml(
    [
      test
        ? `<p style="margin:0 0 16px;padding:8px 12px;background:#fef3c7;border-radius:6px;font-size:13px;">Test copy: only you got this. Merge fields are filled from the first person on the list.</p>`
        : "",
      `<div style="margin:0 0 20px;">${htmlWithLineBreaks(body.trim())}</div>`,
      `<p style="margin:0;">${escapeHtml(signature[0])}<br><span style="color:#57534e;">${escapeHtml(signature[1])}</span></p>`,
      `<p style="margin:24px 0 0;font-size:12px;color:#78716c;">${escapeHtml(footer)} <a href="${escapeHtml(stopUrl)}" style="color:#78716c;">Stop chapter emails</a></p>`,
    ].join("\n"),
  );
  const text = [
    ...(test ? ["[Test copy: only you got this. Merge fields are filled from the first person on the list.]", ""] : []),
    body.trim(),
    "",
    signature[0],
    signature[1],
    "",
    "--",
    footer,
    `Stop chapter emails: ${stopUrl}`,
  ].join("\n");
  return { subject: test ? `[Test] ${subject}` : subject, html, text };
}

export type SupportRequestEmailStatus = "submitted" | "approved" | "declined" | "waitlisted" | "complete";

/** The one subject every support-request email uses. */
export const SUPPORT_REQUEST_SUBJECT = "Your FTGF support request";

/**
 * To a participant, on every status change of their support request
 * (Therapy Support). Discreet on purpose: the subject is always the same,
 * and nothing in it (or anywhere in the body, so never in an inbox preview)
 * says what kind of support it is. No program, therapist, amount or
 * session count: the details are on their Support page, behind sign-in.
 */
export function supportRequestStatusEmail({
  recipientName,
  status,
  statusUrl,
}: {
  recipientName: string | null;
  status: SupportRequestEmailStatus;
  statusUrl: string;
}): RenderedEmail {
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const lines: Record<SupportRequestEmailStatus, string[]> = {
    submitted: [
      "Thank you for reaching out. We've received your request and someone from our team will review it soon.",
      "We'll email you again when there's an update.",
    ],
    approved: [
      "Good news: your request has been approved.",
      "You'll find the details, and what happens next, on your Support page.",
    ],
    declined: [
      "Thank you for reaching out. We weren't able to approve your request this time.",
      "If you'd like to talk about it, or about other ways we might help, just reply to this email.",
    ],
    waitlisted: [
      "Thank you for your patience. We can't take your request forward just yet, so we've added it to our waiting list.",
      "We'll email you as soon as there's an update.",
    ],
    complete: [
      "Your request is now complete. Thank you for letting us be part of it.",
      "If you'd like to continue, you can ask for more from your Support page.",
    ],
  };
  const buttonLabel = "See your Support page";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      ...lines[status].map((line) => `<p style="margin:0 0 16px;">${escapeHtml(line)}</p>`),
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(statusUrl)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${buttonLabel}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email. Replies come only to our team.</p>`,
    ].join("\n"),
  );
  const text = [
    greetingText,
    "",
    ...lines[status].flatMap((line) => [line, ""]),
    `${buttonLabel}: ${statusUrl}`,
    "",
    "Questions? Just reply to this email. Replies come only to our team.",
  ].join("\n");
  return { subject: SUPPORT_REQUEST_SUBJECT, html, text };
}

/**
 * A plain notice for the therapy programs: greeting, paragraphs, one
 * button. Members' notices are discreet (no program details in the
 * subject); therapists' say what they're about. See lib/therapy-emails.ts.
 */
export function therapyNoticeEmail({
  recipientName,
  subject,
  paragraphs,
  buttonLabel,
  url,
}: {
  recipientName: string | null;
  subject: string;
  paragraphs: string[];
  buttonLabel: string;
  url: string;
}): RenderedEmail {
  const greeting = recipientName ? `Hi ${escapeHtml(recipientName)},` : "Hi,";
  const greetingText = recipientName ? `Hi ${recipientName},` : "Hi,";
  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;">${greeting}</p>`,
      ...paragraphs.map((line) => `<p style="margin:0 0 16px;">${escapeHtml(line)}</p>`),
      `<p style="margin:16px 0 8px;"><a href="${escapeHtml(url)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">${escapeHtml(buttonLabel)}</a></p>`,
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Questions? Just reply to this email. Replies come only to our team.</p>`,
    ].join("\n"),
  );
  const text = [
    greetingText,
    "",
    ...paragraphs.flatMap((line) => [line, ""]),
    `${buttonLabel}: ${url}`,
    "",
    "Questions? Just reply to this email. Replies come only to our team.",
  ].join("\n");
  return { subject, html, text };
}

/**
 * To a plus-one (no account): who brought them, the event, and the link to
 * sign the waiver (/guest-waiver/<token>). `info.eventUrl` is that link.
 * Sent when they're added, when their email is corrected, and on "Resend".
 */
export function guestWaiverEmail(
  info: RsvpEmailEventInfo,
  params: { guestFirstName: string; hostName: string; reminder: boolean },
): RenderedEmail {
  const name = escapeHtml(info.name);
  const host = escapeHtml(params.hostName);
  const subject = params.reminder
    ? `Please sign your waiver: ${info.name}`
    : `${params.hostName} is bringing you to ${info.name}`;
  const greeting = params.guestFirstName ? `Hi ${params.guestFirstName},` : "Hi,";

  const html = wrapHtml(
    [
      `<p style="margin:0 0 16px;font-size:18px;font-weight:600;">You're coming as a guest</p>`,
      `<p style="margin:0 0 16px;">${escapeHtml(greeting)}</p>`,
      `<p style="margin:0 0 16px;"><strong>${host}</strong> signed you up as their guest for <strong>${name}</strong>.</p>`,
      `<p style="margin:0 0 4px;"><strong>When:</strong> ${escapeHtml(info.dateRange)}</p>`,
      info.location
        ? `<p style="margin:0 0 16px;"><strong>Where:</strong> ${escapeHtml(info.location)}</p>`
        : "",
      virtualSectionHtml(info),
      occurrenceNoteSectionHtml(info),
      leadSectionHtml(info),
      `<p style="margin:16px 0 0;">Everyone at the event signs a liability waiver first. It takes a minute, and you don't need an account:</p>`,
      `<p style="margin:16px 0 8px;"><a href="${info.eventUrl}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;">Sign the waiver</a></p>`,
      calendarAddHtml("To add it to your calendar,", info.googleCalendarUrl, "event.ics"),
      `<p style="margin:16px 0 0;font-size:13px;color:#57534e;">Can't make it? Let ${host} know.</p>`,
    ]
      .filter(Boolean)
      .join("\n"),
  );

  const text = [
    "You're coming as a guest",
    "",
    greeting,
    "",
    `${params.hostName} signed you up as their guest for ${info.name}.`,
    "",
    `When: ${info.dateRange}`,
    info.location ? `Where: ${info.location}` : "",
    virtualSectionText(info),
    occurrenceNoteSectionText(info),
    leadSectionText(info),
    "",
    "Everyone at the event signs a liability waiver first. It takes a minute, and you don't need an account:",
    info.eventUrl,
    "",
    calendarAddText("To add it to your calendar,", info.googleCalendarUrl, "event.ics"),
    "",
    `Can't make it? Let ${params.hostName} know.`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}
