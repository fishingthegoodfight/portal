/**
 * Merge fields for retreat communications: the catalog, filling them in,
 * and turning a message into a plain, personal-looking email.
 *
 *   {first_name}                 the value
 *   {if lodging_address} … {/if} only when it has a value
 *   {if not own_room} … {/if}    only when it doesn't
 *   [the photos](https://…)      a link with its own words
 *
 * A field that ends up in the message with no value is a problem: the
 * message is held rather than sent with a gap. A field inside an {if} for
 * another field that's empty is dropped with it, so it isn't one.
 *
 * No server imports: the editor previews with this as you type.
 */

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
      { key: "own_room", label: "Own room approved (\"yes\", or empty)", example: "yes" },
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
      { key: "lodging_name", label: "Lodging name", example: "Riverbend Lodge" },
      { key: "lodging_address", label: "Lodging address", example: "123 River Rd, Salida, CO 81201" },
      { key: "lodging_map", label: "Lodging map link", example: "https://www.google.com/maps/…" },
      { key: "fishing_name", label: "Fishing location", example: "Arkansas River" },
      { key: "fishing_address", label: "Fishing address", example: "County Rd 45, Salida, CO" },
      { key: "fishing_map", label: "Fishing map link", example: "https://www.google.com/maps/…" },
      { key: "photos_link", label: "Shared photos link", example: "https://photos.app.goo.gl/…" },
      { key: "sessions", label: "Their virtual sessions (list, with links)", example: "Tue, May 4, 7:00 PM MDT: Meet your group – https://zoom.us/…" },
      { key: "balance_due_date", label: "Balance due date", example: "Monday, March 15" },
      { key: "precheck_opens", label: "Pre-check opens", example: "Friday, April 23" },
      { key: "precheck_due", label: "Pre-check due", example: "Friday, April 30" },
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
        label: "Participants who chose to share their contact info (anyone may get this)",
        example: "Alex Rivera, (303) 555-0101, alex@example.com",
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

const URL_OR_LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g;

/** One paragraph's text as HTML: escaped, links made clickable, line
 * breaks kept. */
function inlineHtml(text: string): string {
  let html = "";
  let last = 0;
  for (const m of text.matchAll(URL_OR_LINK)) {
    html += escapeHtml(text.slice(last, m.index));
    const [whole, label, href, bare] = m;
    const url = href ?? bare;
    html += `<a href="${escapeHtml(url)}">${escapeHtml(label ?? bare)}</a>`;
    last = (m.index ?? 0) + whole.length;
  }
  html += escapeHtml(text.slice(last));
  return html.replace(/\n/g, "<br>");
}

/** The plain-text version: [words](link) becomes "words (link)". */
export function plainText(text: string): string {
  return text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)");
}

/** A filled-in message as an email that looks typed, not generated: no
 * banner, box or footer, Gmail's own default font and size. */
export function personalEmailHtml(text: string): string {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<div>${inlineHtml(p)}</div><div><br></div>`)
    .join("");
  return `<!doctype html><html><body><div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small;color:#222222;">${paragraphs}</div></body></html>`;
}

/** The sign-off every text ends with: "– Pat, FTGF". */
export function textSignOff(senderFirstName: string | null | undefined): string {
  const name = senderFirstName?.trim();
  return name ? `– ${name}, FTGF` : "– FTGF";
}
