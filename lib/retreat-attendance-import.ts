import { normalizeName, parseCsv, parsePastDate } from "@/lib/csv";
import { isEmailAddress, normalizeEmail } from "@/lib/profile-email";

/**
 * Retreats → Import past retreats: past retreat participants from the
 * retreat spreadsheet, so they have the retreat in their history and show
 * in Members with a status. This file needs nothing from the database (the
 * columns, reading the file, per-row checks) and is safe in client
 * components. Matching and writing is lib/actions/retreat-attendance-import.ts,
 * which re-checks every row itself.
 */

/** The spreadsheet's columns, as it names them. Only the required ones must
 * be in the header; any other column is ignored. */
export const RETREAT_IMPORT_COLUMNS = {
  retreatDate: "Retreat Date",
  region: "Region",
  location: "Retreat Location",
  water: "Water",
  role: "Role",
  firstName: "First Name",
  lastName: "Last Name",
  email: "Email",
  phone: "Phone",
  street: "Street",
  street2: "Street 2",
  city: "City",
  state: "State",
  zip: "ZIP",
  country: "Country",
  chapter: "Chapter Preference",
} as const;

export type RetreatImportField = keyof typeof RETREAT_IMPORT_COLUMNS;

const REQUIRED: RetreatImportField[] = ["retreatDate", "region", "role", "email"];

/** Rows per write request, so a long file never hits a request time limit. */
export const RETREAT_IMPORT_CHUNK_SIZE = 25;
/** More rows than this in one file is refused: split the file. */
export const RETREAT_IMPORT_MAX_ROWS = 3000;

/** One row as read: each column's raw text. Row numbers are the
 * spreadsheet's (the header is row 1). */
export type RetreatImportRowInput = { rowNumber: number } & Record<RetreatImportField, string>;

export type RetreatImportAddress = { line1: string; line2: string; city: string; state: string; postalCode: string };

export type CheckedRetreatImportRow = {
  rowNumber: number;
  email: string;
  firstName: string;
  lastName: string;
  /** "(303) 555-0100", or "" */
  phone: string;
  /** null: none given, or left out (see warnings). */
  address: RetreatImportAddress | null;
  /** A chapter's name, or "" */
  chapter: string;
  /** YYYY-MM-DD */
  retreatDate: string;
  /** regions.id, or null when it's a problem. */
  regionId: number | null;
  regionName: string;
  location: string;
  water: string;
  /** Any of these and the row isn't imported. */
  problems: string[];
  /** Imported anyway; something was left out. */
  warnings: string[];
};

const headerKey = (h: string) => h.trim().toLowerCase().replace(/\s+/g, " ");

/** Reads the file: CSV or tab-separated, with a header row. */
export function readRetreatImportFile(
  text: string,
): { ok: true; rows: RetreatImportRowInput[]; ignoredColumns: string[] } | { ok: false; error: string } {
  const table = parseCsv(text);
  if (table.length < 2) return { ok: false, error: "That file has no data rows under the header row." };
  const headers = table[0].map(headerKey);
  const fields = Object.keys(RETREAT_IMPORT_COLUMNS) as RetreatImportField[];
  const index = Object.fromEntries(fields.map((f) => [f, headers.indexOf(headerKey(RETREAT_IMPORT_COLUMNS[f]))])) as Record<
    RetreatImportField,
    number
  >;
  const missing = REQUIRED.filter((f) => index[f] < 0).map((f) => RETREAT_IMPORT_COLUMNS[f]);
  if (missing.length > 0) return { ok: false, error: `The header row is missing: ${missing.join(", ")}.` };
  const data = table.slice(1);
  if (data.length > RETREAT_IMPORT_MAX_ROWS) {
    return { ok: false, error: `That's ${data.length} rows; the most one file can have is ${RETREAT_IMPORT_MAX_ROWS}. Split it into smaller files.` };
  }
  const rows = data.map((cells, i) => {
    const row = { rowNumber: i + 2 } as RetreatImportRowInput;
    for (const f of fields) row[f] = index[f] < 0 ? "" : (cells[index[f]] ?? "").trim();
    return row;
  });
  const known = new Set(fields.map((f) => headerKey(RETREAT_IMPORT_COLUMNS[f])));
  const ignoredColumns = table[0].filter((h, i) => h.trim() && !known.has(headers[i]));
  return { ok: true, rows, ignoredColumns };
}

/** Is this row a participant? Everyone else (staff, volunteers) is skipped. */
export function isParticipantRole(role: string): boolean {
  return normalizeName(role) === "participant";
}

/** "CO" from "Lake George, CO", or "". */
export function stateFromLocation(location: string): string {
  const m = /,\s*([A-Za-z]{2})\s*$/.exec(location);
  return m ? m[1].toUpperCase() : "";
}

/** Validates and normalizes one row. Never guesses: an unreadable email,
 * date or region, or a role other than Participant, is a problem and the
 * row is skipped; a phone, address or chapter that doesn't read is left
 * out with a warning. */
export function checkRetreatImportRow(
  row: RetreatImportRowInput,
  regions: { id: number; name: string }[],
  chapters: { name: string; display_name: string | null }[],
): CheckedRetreatImportRow {
  const problems: string[] = [];
  const warnings: string[] = [];

  if (!isParticipantRole(row.role)) problems.push(row.role ? `Role is ${row.role}: only participants are imported` : "Role is blank");

  const email = normalizeEmail(row.email);
  if (!email) problems.push("Email is missing");
  else if (!isEmailAddress(email)) problems.push(`"${row.email}" isn't a valid email`);

  const retreatDate = row.retreatDate ? parsePastDate(row.retreatDate) : null;
  if (!row.retreatDate) problems.push("Retreat Date is missing");
  else if (!retreatDate) problems.push(`Retreat Date "${row.retreatDate}" isn't a past date (use YYYY-MM-DD or M/D/YYYY)`);

  const region = row.region ? regions.find((r) => normalizeName(r.name) === normalizeName(row.region)) : null;
  if (!row.region) problems.push("Region is missing");
  else if (!region) problems.push(`Region "${row.region}" isn't a region in the portal`);

  let phone = "";
  if (row.phone) {
    let digits = row.phone.replace(/\D/g, "");
    if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
    if (digits.length === 10) phone = `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
    else warnings.push(`Phone "${row.phone}" isn't a 10-digit US number, so it's left out`);
  }

  let address: RetreatImportAddress | null = null;
  if (row.street || row.city || row.state || row.zip) {
    const country = normalizeName(row.country);
    const state = row.state.trim().toUpperCase();
    // Excel drops a ZIP's leading zero (02134 → 2134).
    let zip = row.zip.replace(/\s+/g, "");
    if (/^\d{4}$/.test(zip)) zip = `0${zip}`;
    if (country && !["us", "usa", "united states", "united states of america"].includes(country)) {
      warnings.push(`The address is outside the US (${row.country}), so it's left out`);
    } else if (!row.street || !row.city || !/^[A-Z]{2}$/.test(state)) {
      warnings.push("The address is incomplete (it needs a street, city and 2-letter state), so it's left out");
    } else if (zip && !/^\d{5}(-?\d{4})?$/.test(zip)) {
      warnings.push(`ZIP "${row.zip}" isn't a ZIP code, so the address is left out`);
    } else {
      address = { line1: row.street, line2: row.street2, city: row.city, state, postalCode: zip };
    }
  }

  let chapter = "";
  if (row.chapter) {
    const match = chapters.find(
      (c) => normalizeName(c.name) === normalizeName(row.chapter) || (c.display_name && normalizeName(c.display_name) === normalizeName(row.chapter)),
    );
    if (match) chapter = match.name;
    else warnings.push(`Chapter Preference "${row.chapter}" isn't a chapter, so it's left out`);
  }

  return {
    rowNumber: row.rowNumber,
    email,
    firstName: row.firstName,
    lastName: row.lastName,
    phone,
    address,
    chapter,
    retreatDate: retreatDate ?? "",
    regionId: region?.id ?? null,
    regionName: region?.name ?? row.region,
    location: row.location,
    water: row.water,
    problems,
    warnings,
  };
}

/** The key a retreat is matched on: its region and date. */
export function retreatKey(regionId: number, date: string): string {
  return `${regionId}|${date}`;
}

/** A new retreat's name: "Lake George, CO Retreat". */
export function importedRetreatName(row: Pick<CheckedRetreatImportRow, "location" | "water" | "regionName">): string {
  return `${row.location || row.water || row.regionName} Retreat`;
}
