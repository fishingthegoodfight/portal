/**
 * The therapist directory and onboarding: option lists, the form's shape,
 * and the directory entry. Plain data, safe in client components. The
 * rules live in the database (the 2026-12-16 "Therapist directory and
 * onboarding" entry in schema-changes.sql); every read goes through
 * lib/therapist-access.ts.
 */
import type { InsuranceAnswer, PayType, SessionKind, SupportStatus, TherapistOnboardingStatus } from "@/lib/therapy-support";
import { SCHOLARSHIP_TERMS_VERSION } from "@/lib/therapy-terms";

export const FOCUS_AREAS = [
  ["anxiety", "Anxiety"],
  ["depression", "Depression"],
  ["trauma", "Trauma / PTSD"],
  ["grief", "Grief and loss"],
  ["relationships", "Marriage and relationships"],
  ["substance_use", "Substance use"],
  ["anger", "Anger"],
  ["life_transitions", "Life transitions"],
  ["work_stress", "Work stress and burnout"],
  ["fatherhood", "Fatherhood and parenting"],
  ["veterans", "Veterans and first responders"],
  ["faith", "Faith-integrated counseling"],
  ["other", "Other"],
] as const;
export const MAX_FOCUS_AREAS = 5;

export const APPROACHES = [
  ["cbt", "CBT"],
  ["dbt", "DBT"],
  ["emdr", "EMDR"],
  ["ifs", "IFS"],
  ["act", "ACT"],
  ["psychodynamic", "Psychodynamic"],
  ["solution_focused", "Solution-focused"],
  ["somatic", "Somatic"],
  ["motivational", "Motivational interviewing"],
  ["gottman", "Gottman (couples)"],
  ["outdoor", "Outdoor or walk-and-talk"],
] as const;

export const SEES = [
  ["individuals", "Individuals"],
  ["couples", "Couples"],
  ["families", "Families"],
] as const;

export const ACCEPTING_LABELS = {
  yes: "Accepting new clients",
  waitlist: "Waitlist",
  no: "Not taking new clients",
} as const;
export type Accepting = keyof typeof ACCEPTING_LABELS;

export const CONTACT_FIRST_LABELS = { email: "Email", phone: "Phone", booking: "Booking link" } as const;
export type ContactFirst = keyof typeof CONTACT_FIRST_LABELS;

export const PAYMENT_METHOD_CHOICES = { ach: "Bank transfer (ACH)", check: "Check" } as const;

/** Label for a stored key, or the key itself. */
export function optionLabel(list: readonly (readonly [string, string])[], key: string): string {
  return list.find(([k]) => k === key)?.[1] ?? key;
}

export type License = { state: string; type: string; number: string; expires_on: string };
export type Office = { city: string; state: string; zip: string };

/** The onboarding form, as the browser holds it (dollar amounts as text). */
export type TherapistProfileInput = {
  name: string;
  credentials: string;
  practice: string;
  website: string;
  email: string;
  phone: string;
  booking_url: string;
  contact_first: ContactFirst | "";
  licenses: License[];
  pre_licensed: boolean;
  supervisor_name: string;
  supervisor_license: string;
  in_person: boolean;
  offices: Office[];
  telehealth: boolean;
  compact_states: string[];
  sees: string[];
  languages: string;
  accepting: Accepting | "";
  free_consult: boolean | null;
  rate_min: string;
  rate_max: string;
  sliding_scale: boolean | null;
  insurance_plans: string;
  superbills: boolean | null;
  focus_areas: string[];
  approaches: string[];
  about: string;
  first_session: string;
  show_photo: boolean;
  listed: boolean;
  directory_agreed: boolean;
  license_attested: boolean;
  accepts_scholarship: boolean;
  scholarship_agreed: boolean;
  /** The version of the terms on their screen when they agreed
   * (lib/therapy-terms.ts); the database requires the current one. */
  scholarship_terms_version: string;
  payment_email: string;
  payment_method: "ach" | "check" | "";
  liability_insurance: boolean | null;
  /** When their liability policy ends ("YYYY-MM-DD"; "" = not given).
   * Required to see scholarship clients. */
  liability_expires_on: string;
  /** A W-9 just uploaded to their folder ("" = none new): the form
   * uploads it on save (lib/therapist-w9.ts). */
  w9_path: string;
};

/** my_therapist_profile(): the caller's own record. */
export type MyTherapistProfile = {
  id: number;
  name: string;
  credentials: string | null;
  practice: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  booking_url: string | null;
  contact_first: ContactFirst | null;
  licenses: { state: string; type: string; number: string; expires_on: string | null }[];
  pre_licensed: boolean;
  supervisor_name: string | null;
  supervisor_license: string | null;
  in_person: boolean;
  offices: { city: string; state: string; zip: string | null }[];
  telehealth: boolean;
  compact_states: string[];
  sees: string[];
  languages: string | null;
  accepting: Accepting | null;
  free_consult: boolean | null;
  rate_min_cents: number | null;
  rate_max_cents: number | null;
  sliding_scale: boolean | null;
  insurance_plans: string | null;
  superbills: boolean | null;
  focus_areas: string[];
  approaches: string[];
  about: string | null;
  first_session: string | null;
  show_photo: boolean;
  listed: boolean;
  directory_agreed_at: string | null;
  license_attested_at: string | null;
  accepts_scholarship: boolean;
  scholarship_agreed_at: string | null;
  /** The version of the terms they agreed to (lib/therapy-terms.ts). */
  scholarship_terms_version: string | null;
  payment_email: string | null;
  payment_method: "ach" | "check" | null;
  liability_insurance: boolean | null;
  liability_expires_on: string | null;
  w9_requested_at: string | null;
  w9_received: boolean;
  w9_path: string | null;
  w9_uploaded_at: string | null;
  onboarding_status: TherapistOnboardingStatus;
  submitted_at: string | null;
  verified_at: string | null;
  verification_note: string | null;
  confirmed_current_at: string | null;
  /** FTGF's last license check (verifying, or the yearly check). */
  license_checked_at: string | null;
  /** Set when a license expired: sessions after it can't be logged until
   * they're verified again. */
  license_lapsed_on: string | null;
  /** Made inactive automatically (12 months with no clients and no check). */
  auto_inactive_at: string | null;
  /** In the directory right now. */
  listed_now: boolean;
  /** Verified and taking scholarship clients. */
  ready: boolean;
  /** Confirmed (the 6-month check) or verified within 6 months. */
  check_current: boolean;
  /** The soonest license expiry ("YYYY-MM-DD"), or null if none dated. */
  license_expires_on: string | null;
};

const centsToDollars = (cents: number | null) =>
  cents === null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, "");

export const EMPTY_PROFILE: TherapistProfileInput = {
  name: "",
  credentials: "",
  practice: "",
  website: "",
  email: "",
  phone: "",
  booking_url: "",
  contact_first: "",
  licenses: [{ state: "", type: "", number: "", expires_on: "" }],
  pre_licensed: false,
  supervisor_name: "",
  supervisor_license: "",
  in_person: false,
  offices: [{ city: "", state: "", zip: "" }],
  telehealth: false,
  compact_states: [],
  sees: ["individuals"],
  languages: "",
  accepting: "",
  free_consult: null,
  rate_min: "",
  rate_max: "",
  sliding_scale: null,
  insurance_plans: "",
  superbills: null,
  focus_areas: [],
  approaches: [],
  about: "",
  first_session: "",
  show_photo: true,
  listed: true,
  directory_agreed: false,
  license_attested: false,
  accepts_scholarship: false,
  scholarship_agreed: false,
  scholarship_terms_version: "",
  payment_email: "",
  payment_method: "",
  liability_insurance: null,
  liability_expires_on: "",
  w9_path: "",
};

/** The form, filled in from a saved profile. Agreements already given stay
 * checked, except scholarship terms that have changed since: those they
 * read and agree to again. */
export function profileToInput(p: MyTherapistProfile): TherapistProfileInput {
  return {
    name: p.name,
    credentials: p.credentials ?? "",
    practice: p.practice ?? "",
    website: p.website ?? "",
    email: p.email ?? "",
    phone: p.phone ?? "",
    booking_url: p.booking_url ?? "",
    contact_first: p.contact_first ?? "",
    licenses: p.licenses.length
      ? p.licenses.map((l) => ({ state: l.state, type: l.type, number: l.number, expires_on: l.expires_on ?? "" }))
      : EMPTY_PROFILE.licenses,
    pre_licensed: p.pre_licensed,
    supervisor_name: p.supervisor_name ?? "",
    supervisor_license: p.supervisor_license ?? "",
    in_person: p.in_person,
    offices: p.offices.length
      ? p.offices.map((o) => ({ city: o.city, state: o.state, zip: o.zip ?? "" }))
      : EMPTY_PROFILE.offices,
    telehealth: p.telehealth,
    compact_states: p.compact_states,
    sees: p.sees,
    languages: p.languages ?? "",
    accepting: p.accepting ?? "",
    free_consult: p.free_consult,
    rate_min: centsToDollars(p.rate_min_cents),
    rate_max: centsToDollars(p.rate_max_cents),
    sliding_scale: p.sliding_scale,
    insurance_plans: p.insurance_plans ?? "",
    superbills: p.superbills,
    focus_areas: p.focus_areas,
    approaches: p.approaches,
    about: p.about ?? "",
    first_session: p.first_session ?? "",
    show_photo: p.show_photo,
    listed: p.listed,
    directory_agreed: p.directory_agreed_at !== null,
    license_attested: false,
    accepts_scholarship: p.accepts_scholarship,
    scholarship_agreed: p.scholarship_agreed_at !== null && p.scholarship_terms_version === SCHOLARSHIP_TERMS_VERSION,
    scholarship_terms_version: p.scholarship_terms_version ?? "",
    payment_email: p.payment_email ?? "",
    payment_method: p.payment_method ?? "",
    liability_insurance: p.liability_insurance,
    liability_expires_on: p.liability_expires_on ?? "",
    w9_path: "",
  };
}

/** therapist_directory(): one listed therapist. No license numbers. */
export type DirectoryEntry = {
  id: number;
  /** Set only when they show their photo. */
  user_id: string | null;
  name: string;
  credentials: string | null;
  practice: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  booking_url: string | null;
  contact_first: ContactFirst | null;
  license_types: string[];
  /** Licensed in, or by a compact. */
  states: string[];
  pre_licensed: boolean;
  in_person: boolean;
  offices: { city: string; state: string; zip: string | null }[];
  telehealth: boolean;
  sees: string[];
  languages: string | null;
  accepting: Accepting | null;
  free_consult: boolean | null;
  rate_min_cents: number | null;
  rate_max_cents: number | null;
  sliding_scale: boolean | null;
  insurance_plans: string | null;
  superbills: boolean | null;
  focus_areas: string[];
  approaches: string[];
  about: string | null;
  first_session: string | null;
  /** Verified and taking FTGF scholarship clients. */
  accepts_scholarship: boolean;
};

/** my_therapist_clients(): one of the therapist's FTGF clients. */
export type TherapistClient = {
  request_id: number;
  name: string;
  status: SupportStatus;
  is_renewal: boolean;
  has_insurance: InsuranceAnswer | null;
  contribution_cents: number | null;
  ftgf_cents: number | null;
  sessions_approved: number | null;
  sessions_used: number;
  approved_at: string | null;
  /** When his release ends ("YYYY-MM-DD"); null for the earlier release. */
  release_ends_on: string | null;
  release_withdrawn: boolean;
  /** Signed, not withdrawn, not ended: sessions can be logged. */
  release_usable: boolean;
  sessions: {
    id: number;
    session_date: string;
    kind: SessionKind;
    pay_type: PayType | null;
    client_cost_cents: number | null;
    ftgf_cents: number;
    paid_on: string | null;
    batch: number | null;
    due: boolean | null;
  }[];
};

/** therapist_verify_list(). */
export type VerifyList = {
  therapists: {
    id: number;
    name: string;
    credentials: string | null;
    practice: string | null;
    status: TherapistOnboardingStatus;
    submitted_at: string | null;
    verified_at: string | null;
    licenses: { state: string; type: string; number: string; expires_on: string | null }[];
    listed: boolean;
    listed_now: boolean;
    accepts_scholarship: boolean;
    w9_received: boolean;
    w9_requested_at: string | null;
    confirmed_current_at: string | null;
    license_expires_on: string | null;
    license_checked_at: string | null;
    license_lapsed_on: string | null;
    /** FTGF's yearly license check is due (or no expiry date yet). */
    check_due: boolean;
    liability_expires_on: string | null;
  }[];
  invites: {
    id: number;
    kind: "member" | "admin";
    therapist_name: string;
    email: string;
    created_at: string;
    last_sent_at: string;
    send_count: number;
  }[];
  retreat_therapists: { user_id: string; name: string; email: string; invited_at: string | null }[];
};

/** therapist_verify_get(): everything, for checking the license. */
export type VerifyTherapist = MyTherapistProfile & {
  user_id: string;
  login_email: string | null;
  verified_by_name: string | null;
};

/** therapist_invite_preview(). */
export type InvitePreview = {
  kind: "member" | "admin";
  therapist_name: string;
  /** "Mike M." for a member's invite. */
  from: string | null;
  open: boolean;
  claimed_by_me: boolean;
};

/** Where an onboarding invite sends the therapist. */
export const THERAPIST_HOME = "/protected/therapist";
export const THERAPIST_JOIN = "/therapists/join";

/** State license lookups we know the address of; others get a search hint. */
export const LICENSE_LOOKUP_URLS: Record<string, string> = {
  CO: "https://apps2.colorado.gov/dora/licensing/Lookup/LicenseLookup.aspx",
};

/** "$120–$150", "$120", or null. */
export function rateRange(min: number | null, max: number | null): string | null {
  const f = (c: number) => `$${Math.round(c / 100)}`;
  if (min !== null && max !== null && max !== min) return `${f(min)}–${f(max)}`;
  if (min !== null) return f(min);
  if (max !== null) return f(max);
  return null;
}
