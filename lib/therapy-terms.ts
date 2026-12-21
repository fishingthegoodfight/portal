/**
 * The FTGF scholarship terms therapists agree to, and the release members
 * sign, word for word, by version. The database records which version each
 * therapist agreed to (therapy_therapists.scholarship_terms_version) and
 * which release each member signed (therapy_requests.release_version); the
 * wording of every version stays here so what someone agreed to can always
 * be shown exactly.
 *
 * Changing the wording: add a new version (keep the old ones), make it
 * current, and change therapy_scholarship_terms_version() or
 * therapy_release_version() in the database to match. A new terms version
 * asks every scholarship therapist to agree again before taking new
 * clients; a new release applies to new requests and renewals.
 *
 * Wording reviewed by legal on 2026-12-21 (the Medicare/Medicaid sentence
 * in term 3 was added by FTGF after that review).
 */

import { dateInZone } from "@/lib/format-date";
import {
  formatCents,
  FTGF_MAX_CENTS,
  PARTICIPANT_SHARE_DOLLARS,
  PAYMENTS_PER_APPROVAL,
  SESSION_FEE_CENTS,
  SESSIONS_PER_APPROVAL,
  SESSIONS_PER_PAYMENT,
} from "@/lib/therapy-support";

export const SCHOLARSHIP_TERMS_VERSION = "2026-12-21";
export const RELEASE_VERSION = "2026-12-21";

/** How long a release lasts after he signs it, unless he renews it. */
export const RELEASE_MONTHS = 12;

const fee = formatCents(SESSION_FEE_CENTS);
const max = formatCents(FTGF_MAX_CENTS);
const share = `$${PARTICIPANT_SHARE_DOLLARS}`;

/** Each version of the scholarship terms, as numbered terms. */
export const SCHOLARSHIP_TERMS: Record<string, string[]> = {
  "2026-12-21": [
    `The session fee is ${fee}, and you accept it as payment in full. You don't bill the client for anything beyond it. For sessions billed to his insurance, you bill the insurer as usual and accept its payment plus what he owes under his plan (his share and FTGF's) as payment in full.`,
    `The client pays you his share directly each session: at least ${share}, unless FTGF approves less. You'll see his amount and FTGF's before you confirm him as your client.`,
    `FTGF pays you the rest, up to ${max} a session. If he uses insurance, FTGF helps with what he owes for the session (copay or deductible) the same way: what he owed minus his share, up to ${max}. FTGF doesn't help with what he owes for sessions billed to Medicare or Medicaid. You're responsible for confirming your insurance contracts allow this; you may not waive or reduce what he owes.`,
    `Each approval covers up to ${SESSIONS_PER_APPROVAL} sessions, and he can apply to renew. Sessions before his approval date, or beyond the approved number, aren't covered.`,
    `FTGF pays only for sessions that happen. You may charge him a no-show or late-cancel fee of no more than his own share.`,
    `You log each session in this portal (date, and for insurance sessions what he owed), by the 5th of the next month. No diagnosis or notes. FTGF pays you once every ${SESSIONS_PER_PAYMENT} sessions: at most ${PAYMENTS_PER_APPROVAL} payments for an approval, and a last one for any left when it ends.`,
    `Before you share anything with FTGF, he signs FTGF's release (when he applies) allowing you to confirm he's your client and his session dates. You may also use your own release form.`,
  ],
  // Before legal review. Agreements to this version are asked again.
  "2026-12-16": [
    `The session fee is ${fee}, and you accept it as payment in full. You don't bill the client for anything beyond it.`,
    `The client pays you his share directly each session: at least ${share}, unless FTGF approves less. You'll see his amount and FTGF's before you confirm him as your client.`,
    `FTGF pays you the rest, up to ${max} a session. If he uses insurance, FTGF helps with what he owes for the session (copay or deductible) the same way: what he owed minus his share, up to ${max}.`,
    `Each approval covers up to ${SESSIONS_PER_APPROVAL} sessions, and he can apply to renew. Sessions before his approval date, or beyond the approved number, aren't covered.`,
    `FTGF pays only for sessions that happen. You may charge him a no-show or late-cancel fee of no more than his own share.`,
    `You log each session in this portal (date, and for insurance sessions what he owed), by the 5th of the next month. No diagnosis or notes. FTGF pays you once every ${SESSIONS_PER_PAYMENT} sessions: at most ${PAYMENTS_PER_APPROVAL} payments for an approval, and a last one for any left when it ends.`,
    `Before you share anything with FTGF, he signs FTGF's release (when he applies) allowing you to confirm he's your client and his session dates. You may also use your own release form.`,
  ],
};

export const currentScholarshipTerms = () => SCHOLARSHIP_TERMS[SCHOLARSHIP_TERMS_VERSION];

/** Each version of the member's release, for his therapist's name. */
export const RELEASES: Record<string, (therapistName: string) => string> = {
  "2026-12-21": (t) =>
    `I allow ${t} to confirm to Fishing the Good Fight that I'm their client, and the dates of my sessions (and anything I owed for them), so FTGF can pay them. Nothing about what we talk about is shared. This lasts while FTGF is helping with my sessions, and ends ${RELEASE_MONTHS} months after I sign unless I renew it. I can withdraw it by writing to FTGF, but not for anything already shared. Signing is my choice: my therapist won't refuse to treat me if I don't sign, though FTGF can't help pay without it. Once shared, this information may no longer be protected by federal privacy law.`,
  // Before legal review: no end date. Approvals signed with it carry on
  // until they renew, when he signs the current one.
  "": (t) =>
    `I allow ${t} to confirm to Fishing the Good Fight that I'm their client, and the dates of my sessions (and anything I owed for them), so FTGF can pay them. Nothing about what we talk about is shared. This lasts while FTGF is helping with my sessions, and I can withdraw it by writing to FTGF.`,
};

export const currentRelease = (therapistName: string) => RELEASES[RELEASE_VERSION](therapistName);

/** When a release ends: 12 months after the Denver date he signed it, or
 * null for the old release (no end date) or none signed. "YYYY-MM-DD", the
 * same as therapy_release_ends_on() in the database. */
export function releaseEndsOn(signedAt: string | null, version: string | null): string | null {
  if (!signedAt || !version) return null;
  const [y, m, d] = dateInZone(new Date(signedAt), "America/Denver").split("-").map(Number);
  // Postgres clamps to the month's last day (Feb 29 + 1 year = Feb 28).
  const last = new Date(Date.UTC(y, m - 1 + RELEASE_MONTHS + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + RELEASE_MONTHS, Math.min(d, last))).toISOString().slice(0, 10);
}
