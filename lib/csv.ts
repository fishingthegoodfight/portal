/**
 * Reading and writing spreadsheet files. Plain functions, safe in client
 * components.
 */

/**
 * RFC 4180 CSV, or tab-separated text (a header line with tabs and no
 * commas, as Excel's "Text (Tab delimited)" or a paste writes it): quoted
 * fields (with "" escapes and line breaks inside), CRLF or LF, a leading
 * UTF-8 byte-order mark (Excel's "CSV UTF-8") ignored. Fully blank lines
 * are dropped.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === "") inQuotes = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

export function toCsv(rows: string[][]): string {
  const cell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
  // The BOM makes Excel read the file as UTF-8 (apostrophes, accents);
  // Google Sheets ignores it.
  return "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** Case, spacing and curly apostrophes (Word/Excel autocorrect) don't count
 * as a difference; anything else does. */
export function normalizeName(value: string): string {
  return value.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

/** YYYY-MM-DD or M/D/YYYY (M/D/YY read as 20YY), the two shapes Excel and
 * Google Sheets write, to YYYY-MM-DD; null for anything else, an
 * impossible date, or one in the future. */
export function parsePastDate(value: string): string | null {
  let y: number, m: number, d: number;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (us) [m, d, y] = [Number(us[1]), Number(us[2]), Number(us[3].length === 2 ? `20${us[3]}` : us[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  if (y < 1990 || date.getTime() > Date.now()) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
