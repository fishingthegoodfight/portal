import { escapeHtml, wrapHtml, type RenderedEmail } from "@/lib/email/templates";

/**
 * Retreat volunteer emails (lib/retreat-volunteer-emails.ts sends them):
 * the yearly survey, the assignments to confirm, a removal, and the admin's
 * notice of a decline.
 */

const BUTTON_STYLE =
  "display:inline-block;background:#166534;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px;font-weight:600;";

function para(text: string, style = "margin:0 0 16px;"): string {
  return `<p style="${style}">${escapeHtml(text).replace(/\n/g, "<br>")}</p>`;
}

function button(label: string, url: string): string {
  return `<p style="margin:16px 0 8px;"><a href="${escapeHtml(url)}" style="${BUTTON_STYLE}">${escapeHtml(label)}</a></p>`;
}

function greeting(name: string | null): string {
  return name ? `Hi ${name},` : "Hi,";
}

function signOff(senderName: string): { html: string; text: string } {
  return {
    html: `<p style="margin:16px 0 0;">Thank you,<br>${escapeHtml(senderName)}</p>`,
    text: `Thank you,\n${senderName}`,
  };
}

export function retreatSurveyEmail(p: {
  recipientName: string | null;
  region: string;
  year: number;
  /** "Mar 4", or null. */
  answerBy: string | null;
  retreats: string[];
  url: string;
  senderName: string;
}): RenderedEmail {
  const subject = `${p.year} ${p.region} retreats: when can you serve?`;
  const lines = [
    `It's time to plan the volunteer teams for our ${p.year} ${p.region} retreats. Please tell us which retreats you're available for, the roles you'd like, and how many retreats you'd like to serve on this year.`,
    p.answerBy ? `Please answer by ${p.answerBy}.` : null,
  ].filter((l): l is string => Boolean(l));
  const sign = signOff(p.senderName);
  const html = wrapHtml(
    [
      para(greeting(p.recipientName)),
      ...lines.map((l) => para(l)),
      p.retreats.length
        ? `<ul style="margin:0 0 16px;padding-left:20px;">${p.retreats.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
        : "",
      button("Answer the survey", p.url),
      sign.html,
    ].join("\n"),
  );
  const text = [
    greeting(p.recipientName),
    "",
    ...lines.flatMap((l) => [l, ""]),
    ...p.retreats.map((r) => `- ${r}`),
    "",
    `Answer the survey: ${p.url}`,
    "",
    sign.text,
  ].join("\n");
  return { subject, html, text };
}

/** To someone the survey went to who hasn't answered it ("no_answer"), or a
 * retreat therapist who has, but not to the dates set since ("new_dates"). */
export function retreatSurveyReminderEmail(p: {
  kind: "no_answer" | "new_dates";
  recipientName: string | null;
  region: string;
  year: number;
  /** "Mar 4, 2027", or null. */
  answerBy: string | null;
  /** The answer-by date has passed. */
  overdue: boolean;
  /** Retreats still to come ("no_answer" only). */
  retreats: string[];
  url: string;
  senderName: string;
}): RenderedEmail {
  const newDates = p.kind === "new_dates";
  const overdue = p.overdue && p.answerBy != null;
  const subject = newDates
    ? `Please confirm your retreat therapist dates: ${p.year} ${p.region} retreats`
    : `Reminder: ${p.year} ${p.region} retreats: when can you serve?`;
  const lines = (
    newDates
      ? [
          `Thank you for answering our ${p.year} ${p.region} retreat survey. There are dates for retreat therapists that you haven't confirmed yet: the annual therapist training, the post-retreat group for your retreats, or both.`,
          "Please open the survey, say whether you can make each one, and send your answers again. Everything you've already told us is still there.",
        ]
      : [
          overdue
            ? `We haven't heard from you yet about our ${p.year} ${p.region} retreats. Answers were due ${p.answerBy}, but there's still time.`
            : `We haven't heard from you yet about volunteering at our ${p.year} ${p.region} retreats. Please tell us when you can serve.`,
          p.answerBy && !overdue ? `Please answer by ${p.answerBy}.` : null,
          "Can't serve this year? Just click the button at the top of the survey.",
        ]
  ).filter((l): l is string => Boolean(l));
  const label = newDates ? "Confirm your dates" : "Answer the survey";
  const sign = signOff(p.senderName);
  const html = wrapHtml(
    [
      para(greeting(p.recipientName)),
      ...lines.map((l) => para(l)),
      p.retreats.length
        ? `<ul style="margin:0 0 16px;padding-left:20px;">${p.retreats.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
        : "",
      button(label, p.url),
      sign.html,
    ].join("\n"),
  );
  const text = [
    greeting(p.recipientName),
    "",
    ...lines.flatMap((l) => [l, ""]),
    ...(p.retreats.length ? [...p.retreats.map((r) => `- ${r}`), ""] : []),
    `${label}: ${p.url}`,
    "",
    sign.text,
  ].join("\n");
  return { subject, html, text };
}

export type AssignmentLine = {
  retreat: string;
  dates: string;
  role: string;
  /** Waiting for their answer (sent with this email), or already confirmed. */
  state: "to_confirm" | "confirmed";
};

export function retreatAssignmentsEmail(p: {
  recipientName: string | null;
  year: number;
  lines: AssignmentLine[];
  firmText: string;
  url: string;
  senderName: string;
  reminder: boolean;
}): RenderedEmail {
  const toConfirm = p.lines.filter((l) => l.state === "to_confirm");
  const confirmed = p.lines.filter((l) => l.state === "confirmed");
  const plural = toConfirm.length === 1 ? "this assignment" : "each assignment";
  const subject = p.reminder
    ? `Reminder: please confirm your ${p.year} retreat ${toConfirm.length === 1 ? "assignment" : "assignments"}`
    : `Your ${p.year} retreat volunteer ${toConfirm.length === 1 ? "assignment" : "assignments"}`;
  const intro = p.reminder
    ? `We're still waiting to hear from you about ${plural} below.`
    : `Thank you for offering to serve. Here's where we'd like you on the team in ${p.year}.`;
  const ask = `Please open your retreat volunteer page and confirm or decline ${plural}.`;
  const sign = signOff(p.senderName);
  const item = (l: AssignmentLine) => `${l.retreat} (${l.dates}): ${l.role}`;
  const listHtml = (items: AssignmentLine[]) =>
    `<ul style="margin:0 0 16px;padding-left:20px;">${items.map((l) => `<li><strong>${escapeHtml(l.retreat)}</strong>, ${escapeHtml(l.dates)}<br>${escapeHtml(l.role)}</li>`).join("")}</ul>`;
  const html = wrapHtml(
    [
      para(greeting(p.recipientName)),
      para(intro),
      `<p style="margin:0 0 8px;"><strong>To confirm</strong></p>`,
      listHtml(toConfirm),
      confirmed.length ? `<p style="margin:0 0 8px;"><strong>Already confirmed</strong></p>${listHtml(confirmed)}` : "",
      para(ask),
      `<p style="margin:0 0 16px;padding:10px 12px;border-left:3px solid #b45309;background:#fffbeb;">${escapeHtml(p.firmText)}</p>`,
      button("Confirm or decline", p.url),
      sign.html,
    ].join("\n"),
  );
  const text = [
    greeting(p.recipientName),
    "",
    intro,
    "",
    "To confirm:",
    ...toConfirm.map((l) => `- ${item(l)}`),
    ...(confirmed.length ? ["", "Already confirmed:", ...confirmed.map((l) => `- ${item(l)}`)] : []),
    "",
    ask,
    "",
    p.firmText,
    "",
    `Confirm or decline: ${p.url}`,
    "",
    sign.text,
  ].join("\n");
  return { subject, html, text };
}

export function retreatAssignmentRemovedEmail(p: {
  recipientName: string | null;
  retreat: string;
  dates: string;
  role: string;
  senderName: string;
}): RenderedEmail {
  const subject = `Change to your retreat assignment: ${p.retreat}`;
  const line = `We've taken you off ${p.retreat} (${p.dates}) as ${p.role}. You don't need to do anything. If this is a surprise, just reply to this email.`;
  const sign = signOff(p.senderName);
  return {
    subject,
    html: wrapHtml([para(greeting(p.recipientName)), para(line), sign.html].join("\n")),
    text: [greeting(p.recipientName), "", line, "", sign.text].join("\n"),
  };
}

export function retreatAssignmentDeclinedNotice(p: {
  person: string;
  retreat: string;
  dates: string;
  role: string;
  reason: string | null;
  url: string;
}): RenderedEmail {
  const subject = `Declined: ${p.person}, ${p.role} at ${p.retreat}`;
  const line = `${p.person} can't commit to ${p.retreat} (${p.dates}) as ${p.role}.`;
  return {
    subject,
    html: wrapHtml(
      [
        para(line),
        p.reason ? para(`Their reason: ${p.reason}`) : "",
        button("Reassign", p.url),
      ].join("\n"),
    ),
    text: [line, ...(p.reason ? ["", `Their reason: ${p.reason}`] : []), "", `Reassign: ${p.url}`].join("\n"),
  };
}
