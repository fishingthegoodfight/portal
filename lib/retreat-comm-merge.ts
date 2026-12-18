/**
 * Merge fields for retreat communications: the catalog, filling them in,
 * and turning a message into a plain, personal-looking email.
 *
 *   {first_name}                 the value
 *   {if lodging_address} … {/if} only when it has a value
 *   {if not own_room} … {/if}    only when it doesn't
 *   [the photos](https://…)      a link with its own words
 *   **bold**  *italic*  __underline__
 *   - item / 1. item / # Heading at the start of a line
 *
 * A field that ends up in the message with no value is a problem: the
 * message is held rather than sent with a gap. A field inside an {if} for
 * another field that's empty is dropped with it, so it isn't one.
 *
 * No server imports: the editor previews with this as you type.
 */

import { STANDARD_SESSIONS } from "@/lib/retreats";

export type MergeField = { key: string; label: string; example: string };
export type MergeGroup = { label: string; fields: MergeField[] };

const LEADERSHIP_FIELD_ROLES = [
  { prefix: "lead", label: "Retreat Lead", first: "Dana" },
  { prefix: "therapist", label: "Retreat Therapist", first: "Morgan" },
  { prefix: "logistics", label: "Logistics Coordinator", first: "Chris" },
  { prefix: "lead_instructor", label: "Lead Fishing Instructor", first: "Sam" },
  { prefix: "coach", label: "Volunteer Coach", first: "Jordan" },
];

export const MERGE_GROUPS: MergeGroup[] = [
  {
    label: "The person it's to",
    fields: [
      { key: "first_name", label: "First name", example: "Alex" },
      { key: "last_name", label: "Last name", example: "Rivera" },
      { key: "full_name", label: "Full name", example: "Alex Rivera" },
      { key: "my_role", label: "Their role(s) at the retreat", example: "Participant" },
      { key: "balance_owed", label: "Balance still owed (empty when paid)", example: "$450" },
      { key: "room_requested", label: "Asked for their own room, not yet decided (\"yes\", or empty)", example: "" },
      { key: "own_room", label: "Own room approved (\"yes\", or empty)", example: "yes" },
      { key: "precheck_done", label: "Pre-retreat check-in done (\"yes\", or empty)", example: "" },
    ],
  },
  {
    label: "The retreat",
    fields: [
      { key: "retreat_name", label: "Retreat name", example: "Colorado Spring Retreat" },
      { key: "retreat_dates", label: "Dates", example: "May 14 – 17, 2027" },
      { key: "start_day", label: "Start day", example: "Friday, May 14" },
      { key: "start_time", label: "Start time", example: "3:00 PM" },
      { key: "end_day", label: "End day", example: "Monday, May 17" },
      { key: "end_time", label: "End time", example: "11:00 AM" },
      { key: "region", label: "Region", example: "Rocky Mountain" },
      { key: "retreat_link", label: "Their retreat page (link)", example: "https://…/retreats/12" },
      { key: "team_link", label: "Meet your team (link: photos and bios on their retreat page)", example: "https://…/retreats/12#team" },
      { key: "lodging_name", label: "Lodging name", example: "Riverbend Lodge" },
      { key: "lodging_address", label: "Lodging address", example: "123 River Rd, Salida, CO 81201" },
      { key: "lodging_map", label: "Lodging map link", example: "https://www.google.com/maps/…" },
      { key: "fishing_name", label: "Fishing location", example: "Arkansas River" },
      { key: "fishing_address", label: "Fishing address", example: "County Rd 45, Salida, CO" },
      { key: "fishing_map", label: "Fishing map link", example: "https://www.google.com/maps/…" },
      { key: "photos_link", label: "Shared photos link", example: "https://photos.app.goo.gl/…" },
      { key: "balance_due_date", label: "Balance due date", example: "Monday, March 15" },
      { key: "precheck_opens", label: "Pre-retreat check-in opens", example: "Friday, April 23" },
      { key: "precheck_due", label: "Pre-retreat check-in due", example: "Friday, April 30" },
    ],
  },
  {
    label: "Online meetings (each only for the people it's for)",
    fields: [
      ...STANDARD_SESSIONS.map((s) => ({
        key: s.key,
        label: `${s.title}: day, time and link`,
        example: `${s.key === "post_retreat_group" ? "Tuesday, May 18, 7:00 – 8:00" : s.startTime === "17:00" ? "Monday, May 10, 5:00 – 5:30" : "Monday, May 10, 5:30 – 6:30"} PM MDT – [join online](https://meet.google.com/abc-defg-hij)`,
      })),
      { key: "sessions", label: "All their online meetings (list, with links)", example: "Mon, May 10, 5:30 PM MDT: All-team briefing – https://meet.google.com/…" },
    ],
  },
  {
    label: "Leadership team",
    fields: LEADERSHIP_FIELD_ROLES.flatMap((r) => [
      { key: `${r.prefix}_name`, label: `${r.label}: name`, example: `${r.first} Lee` },
      { key: `${r.prefix}_first_name`, label: `${r.label}: first name`, example: r.first },
      { key: `${r.prefix}_phone`, label: `${r.label}: phone`, example: "(720) 555-0142" },
      { key: `${r.prefix}_email`, label: `${r.label}: email`, example: `${r.first.toLowerCase()}@example.com` },
    ]),
  },
  {
    label: "Who it's from",
    fields: [
      { key: "sender_name", label: "Sender's name", example: "Pat Murphy" },
      { key: "sender_first_name", label: "Sender's first name", example: "Pat" },
      { key: "sender_phone", label: "Sender's phone", example: "(303) 555-0199" },
      { key: "sender_email", label: "Sender's email", example: "pat@fishingthegoodfight.org" },
      { key: "signature", label: "Signature (name, Fishing the Good Fight, phone)", example: "Pat Murphy\nFishing the Good Fight\n(303) 555-0199" },
    ],
  },
  {
    label: "Lists",
    fields: [
      {
        key: "team_list",
        label: "Leadership and volunteers, with roles and phones",
        example: "Dana Lee, Retreat Lead, (720) 555-0142\nMorgan Lee, Retreat Therapist, (720) 555-0143",
      },
      {
        key: "participant_roster",
        label: "Participants and team who chose to share their contact info (anyone may get this)",
        example: "Alex Rivera, (303) 555-0101, alex@example.com\nDana Lee (Retreat Lead), (720) 555-0142, dana@example.com",
      },
      {
        key: "participant_list",
        label: "Participants, with phones and emails (leadership only)",
        example: "Alex Rivera, (303) 555-0101, alex@example.com\nJamie Fox, (303) 555-0102, jamie@example.com",
      },
    ],
  },
];

export const MERGE_FIELDS: MergeField[] = MERGE_GROUPS.flatMap((g) => g.fields);
const KNOWN = new Set(MERGE_FIELDS.map((f) => f.key));

/** Fields that only the leadership team may be sent. */
export const PARTICIPANT_ONLY_FOR_LEADERSHIP = ["participant_list"];

export const EXAMPLE_VALUES: Record<string, string> = Object.fromEntries(MERGE_FIELDS.map((f) => [f.key, f.example]));

export type MergeValues = Record<string, string | null | undefined>;

const FIELD = /\{([a-z_]+)\}/g;
const IF_INNER = /\{if (not )?([a-z_]+)\}((?:(?!\{if )[\s\S])*?)\{\/if\}/;

/** What's wrong with how the merge fields are written, or null. */
export function checkMergeText(text: string): string | null {
  const opens = (text.match(/\{if (not )?[a-z_]+\}/g) ?? []).length;
  const closes = (text.match(/\{\/if\}/g) ?? []).length;
  if (opens !== closes) return opens > closes ? "An {if …} is missing its {/if}" : "There's an {/if} without its {if …}";
  for (const m of text.matchAll(/\{if (?:not )?([a-z_]+)\}/g)) {
    if (!KNOWN.has(m[1])) return `{if ${m[1]}} isn't a merge field`;
  }
  for (const m of text.matchAll(FIELD)) {
    if (!KNOWN.has(m[1])) return `{${m[1]}} isn't a merge field`;
  }
  return null;
}

/** The fields a text uses anywhere (including inside {if}s). */
export function fieldsUsed(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\{(?:if (?:not )?)?([a-z_]+)\}/g)) if (KNOWN.has(m[1])) out.add(m[1]);
  return [...out];
}

const filled = (v: string | null | undefined) => (v ?? "").trim() !== "";

/** The text with every {if} decided and every field filled in, and the
 * fields that came out empty (the message shouldn't go). */
export function applyMerge(text: string, values: MergeValues): { text: string; missing: string[] } {
  let out = text;
  for (let guard = 0; guard < 200; guard++) {
    const m = IF_INNER.exec(out);
    if (!m) break;
    const [whole, not, key, inner] = m;
    const keep = not ? !filled(values[key]) : filled(values[key]);
    out = out.slice(0, m.index) + (keep ? inner : "") + out.slice(m.index + whole.length);
  }
  const missing = new Set<string>();
  out = out.replace(FIELD, (match, key: string) => {
    if (!KNOWN.has(key)) return match;
    const v = values[key];
    if (!filled(v)) {
      missing.add(key);
      return "";
    }
    return (v as string).trim();
  });
  // An {if} that took a line with it leaves a run of blank lines behind.
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  return { text: out, missing: [...missing] };
}

export const fieldLabel = (key: string) => MERGE_FIELDS.find((f) => f.key === key)?.label ?? key;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// [words](https://… or mailto:…), or a bare https:// address.
const URL_OR_LINK = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"*])/g;

// Inline formatting, written the way the toolbar writes it.
const BOLD = /\*\*(?=\S)([^\n]*?\S)\*\*/g;
const UNDERLINE = /__(?=\S)([^\n]*?\S)__/g;
const ITALIC = /(?<![*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g;

// Line starts: "- " or "* " or "• " a bullet, "1. " a numbered item, "# " a heading.
const BULLET_LINE = /^\s*[-*•]\s+(.*)$/;
const NUMBER_LINE = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const HEADING_LINE = /^#{1,3}\s+(.*)$/;

/** Bold, italic and underline as HTML, on text that's already escaped. */
function formatHtml(escaped: string): string {
  return escaped
    .replace(BOLD, "<b>$1</b>")
    .replace(UNDERLINE, "<u>$1</u>")
    .replace(ITALIC, "<i>$1</i>");
}

/** One line's text as HTML: escaped, links made clickable, bold, italic
 * and underline applied. Links are set aside first, so an address with
 * a * or __ in it is never mistaken for formatting. */
function inlineHtml(text: string): string {
  const links: string[] = [];
  const marked = text.replace(URL_OR_LINK, (whole, label: string | undefined, href: string | undefined, bare: string | undefined) => {
    const url = href ?? bare ?? whole;
    const shown = label != null ? formatHtml(escapeHtml(label)) : escapeHtml(url);
    links.push(`<a href="${escapeHtml(url)}">${shown}</a>`);
    return `\u0000${links.length - 1}\u0000`;
  });
  return formatHtml(escapeHtml(marked)).replace(/\u0000(\d+)\u0000/g, (_, i: string) => links[Number(i)]);
}

/** One paragraph as HTML: plain lines joined with line breaks, runs of
 * bullet or numbered lines as lists, "# " lines as headings. */
function paragraphHtml(paragraph: string): string {
  let html = "";
  let lines: string[] = [];
  type ListBlock = { tag: "ul" | "ol"; start: number; items: string[] };
  let list = null as ListBlock | null;
  const flushLines = () => {
    if (lines.length) html += `<div>${lines.map(inlineHtml).join("<br>")}</div>`;
    lines = [];
  };
  const flushList = () => {
    if (!list) return;
    const start = list.tag === "ol" && list.start !== 1 ? ` start="${list.start}"` : "";
    html += `<${list.tag}${start} style="margin:0;padding-left:30px;">${list.items
      .map((i) => `<li>${inlineHtml(i)}</li>`)
      .join("")}</${list.tag}>`;
    list = null;
  };
  for (const line of paragraph.split("\n")) {
    const bullet = BULLET_LINE.exec(line);
    const numbered = bullet ? null : NUMBER_LINE.exec(line);
    const heading = bullet || numbered ? null : HEADING_LINE.exec(line);
    if (bullet || numbered) {
      flushLines();
      const tag = bullet ? "ul" : "ol";
      if (list?.tag !== tag) {
        flushList();
        list = { tag, start: numbered ? Number(numbered[1]) : 1, items: [] };
      }
      list!.items.push(bullet ? bullet[1] : numbered![2]);
    } else if (heading) {
      flushLines();
      flushList();
      html += `<div style="font-size:large;"><b>${inlineHtml(heading[1])}</b></div>`;
    } else {
      flushList();
      lines.push(line);
    }
  }
  flushLines();
  flushList();
  return html;
}

/** The plain-text version, for texts and for an email's text part:
 * [words](link) becomes "words (link)", formatting marks come off, and
 * bullets become "•". */
export function plainText(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => {
      const bullet = BULLET_LINE.exec(line);
      if (bullet) return `• ${bullet[1]}`;
      const heading = NUMBER_LINE.test(line) ? null : HEADING_LINE.exec(line);
      return heading ? heading[1] : line;
    })
    .join("\n");
  // Addresses are set aside so a * or __ in one isn't taken off.
  const kept: string[] = [];
  const keep = (s: string) => `\u0000${kept.push(s) - 1}\u0000`;
  const marked = lines.replace(URL_OR_LINK, (whole, label: string | undefined, href: string | undefined) =>
    label != null && href != null ? `${label} (${keep(href.replace(/^mailto:/, ""))})` : keep(whole),
  );
  return unformat(marked).replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]);
}

function unformat(text: string): string {
  return text.replace(BOLD, "$1").replace(UNDERLINE, "$1").replace(ITALIC, "$1");
}

/** A filled-in message as an email that looks typed, not generated: no
 * banner, box or footer, Gmail's own default font and size, and the
 * same markup Gmail uses for bold, lists and links. */
export function personalEmailHtml(text: string): string {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^\n+|\s+$/g, ""))
    .filter((p) => p.trim())
    .map((p) => `${paragraphHtml(p)}<div><br></div>`)
    .join("");
  return `<!doctype html><html><body><div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small;color:#222222;">${paragraphs}</div></body></html>`;
}

/** The sign-off every text ends with: "– Pat, FTGF". */
export function textSignOff(senderFirstName: string | null | undefined): string {
  const name = senderFirstName?.trim();
  return name ? `– ${name}, FTGF` : "– FTGF";
}
