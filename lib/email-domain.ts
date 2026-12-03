import { promises as dns } from "node:dns";

/**
 * Whether an email's domain can receive mail at all: a quick DNS check
 * when a walk-up's email is looked up, so a misspelled or made-up domain
 * (gmail.co, comcast.nte) is caught while they're still at the table,
 * instead of making an account nobody can reach. It can't tell a wrong
 * name before the @; that's what the read-back and Fix email are for.
 *
 * Only a definite "this domain doesn't exist / takes no mail" counts. A
 * slow or failing DNS lookup lets the address through: a check-in must
 * never be blocked by our own hiccup. Server-only.
 */
const TIMEOUT_MS = 2500;
const DEFINITELY_NOT = new Set(["ENOTFOUND", "ENODATA"]);

type Answer = "yes" | "no" | "unknown";

async function hasRecords(lookup: () => Promise<unknown[]>): Promise<Answer> {
  try {
    const records = await lookup();
    return records.length > 0 ? "yes" : "no";
  } catch (err) {
    const code = (err as { code?: string }).code;
    return code && DEFINITELY_NOT.has(code) ? "no" : "unknown";
  }
}

async function domainTakesMail(domain: string): Promise<Answer> {
  const mx = await hasRecords(() => dns.resolveMx(domain));
  if (mx !== "no") return mx;
  // No MX: mail falls back to the domain's own address (RFC 5321).
  const a = await hasRecords(() => dns.resolve4(domain));
  if (a !== "no") return a;
  return hasRecords(() => dns.resolve6(domain));
}

/** What's wrong with the email's domain, or null when it looks fine (or
 * the check couldn't tell). */
export async function emailDomainProblem(email: string): Promise<string | null> {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return null;
  const answer = await Promise.race<Answer>([
    domainTakesMail(domain),
    new Promise<Answer>((resolve) => setTimeout(() => resolve("unknown"), TIMEOUT_MS)),
  ]);
  return answer === "no"
    ? `Email can't be delivered to “@${domain}”. Check the spelling of the part after the @.`
    : null;
}
