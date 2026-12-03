/**
 * "Did you mean …?" for email addresses typed at a walk-up: a misspelled
 * common domain (gmial.com, gmail.con, yaho.com) gets the likely one
 * suggested, with a tap to use it. Only a suggestion — nothing is blocked,
 * so a correct but unusual address costs nothing. Plain function, safe in
 * client components; no outside service.
 */
const COMMON_DOMAINS = [
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "icloud.com",
  "aol.com",
  "comcast.net",
  "msn.com",
  "live.com",
  "me.com",
  "mac.com",
  "att.net",
  "sbcglobal.net",
  "verizon.net",
  "ymail.com",
  "rocketmail.com",
  "protonmail.com",
  "proton.me",
  "charter.net",
  "cox.net",
  "bellsouth.net",
  "earthlink.net",
  "centurylink.net",
  "mail.com",
  "gmx.com",
  "va.gov",
  "us.af.mil",
  "army.mil",
  "navy.mil",
  "usmc.mil",
  "fishingthegoodfight.org",
];
const KNOWN = new Set(COMMON_DOMAINS);

/** Mistyped endings of .com / .net / .org, fixed whatever the domain. */
const TLD_FIXES: Record<string, string> = {
  con: "com",
  cmo: "com",
  ocm: "com",
  comm: "com",
  cm: "com",
  om: "com",
  vom: "com",
  xom: "com",
  coom: "com",
  "c0m": "com",
  ent: "net",
  nte: "net",
  ner: "net",
  nett: "net",
  orh: "org",
  ogr: "org",
  prg: "org",
};

/** Edit distance with swaps of neighbours counting as one edit. */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/** The corrected address when the domain looks like a typo of a common
 * one, otherwise null. */
export function suggestEmailFix(email: string): string | null {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at < 1) return null;
  const local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  if (KNOWN.has(domain)) return null;

  // A stray trailing dot or a missing dot before the ending (gmailcom).
  domain = domain.replace(/\.+$/, "");
  const noDot = COMMON_DOMAINS.find((d) => d.replace(".", "") === domain);
  if (noDot) return `${local}@${noDot}`;
  if (!domain.includes(".")) return null;

  const lastDot = domain.lastIndexOf(".");
  const tld = domain.slice(lastDot + 1);
  if (TLD_FIXES[tld]) domain = `${domain.slice(0, lastDot)}.${TLD_FIXES[tld]}`;
  if (KNOWN.has(domain)) return `${local}@${domain}`;

  // Close to a common domain: one edit away, or two for a longer one.
  let best: { domain: string; d: number } | null = null;
  for (const candidate of COMMON_DOMAINS) {
    const d = distance(domain, candidate);
    const allowed = candidate.length >= 9 ? 2 : 1;
    if (d <= allowed && (!best || d < best.d)) best = { domain: candidate, d };
  }
  if (best) return `${local}@${best.domain}`;

  // Only the ending was wrong (name@company.con).
  return domain !== trimmed.slice(at + 1) ? `${local}@${domain}` : null;
}
