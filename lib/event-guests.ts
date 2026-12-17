import { formatPhoneNumber } from "@/lib/phone";
import {
  firstIncompleteSection,
  incompleteSectionMessage,
  sectionsForEvent,
  withHiddenFieldsCleared,
  type RegistrationSection,
} from "@/lib/registration-sections";

/**
 * Plus-ones (table event_guests; see the 2026-12-17 "Joint-hosted events
 * and plus-ones" schema-changes.sql entry). A member with a confirmed RSVP
 * at an event with allow_plus_one brings one guest. The guest has no
 * account: the member gives the same details the member gives for
 * themselves (name, email, phone, emergency contact, and the event's
 * registration answers), and the guest signs the waiver from an emailed
 * link. Plain data and rules, safe for client components.
 */

export type GuestInput = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  /** Registration answers keyed by field (profile column) name, as the
   * form's strings — emergency contact included. */
  answers: Record<string, string>;
};

export const EMPTY_GUEST: GuestInput = { firstName: "", lastName: "", email: "", phone: "", answers: {} };

/** The sections a plus-one answers for this event: the same as the member
 * (emergency contact plus the event's own), minus the waiver, which the
 * guest signs themselves. */
export function guestSections(registrationSections: string[] | null | undefined): RegistrationSection[] {
  return sectionsForEvent(registrationSections).filter((s) => s.kind !== "waiver");
}

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function phoneDigits(value: string): number {
  return value.replace(/\D/g, "").length;
}

/** Only these sections' fields, trimmed, hidden conditional ones blanked. */
export function cleanGuestAnswers(
  sections: RegistrationSection[],
  answers: Record<string, string>,
): Record<string, string> {
  const cleared = withHiddenFieldsCleared(answers);
  const out: Record<string, string> = {};
  for (const section of sections) {
    for (const field of section.fields) {
      const value = (cleared[field.key] ?? "").trim();
      if (value) out[field.key] = field.format ? field.format(value) : value.slice(0, 1000);
    }
  }
  return out;
}

/** What's wrong with a plus-one's details, or null. `hostEmail` is the
 * member's own: the guest needs their own address (it's where the waiver
 * link goes). */
export function guestInputProblem(
  input: GuestInput,
  sections: RegistrationSection[],
  hostEmail?: string | null,
): string | null {
  if (!input.firstName.trim() || !input.lastName.trim()) return "Add your guest's first and last name";
  if (input.firstName.trim().length > 100 || input.lastName.trim().length > 100) return "That name is too long";
  const email = input.email.trim();
  if (!EMAIL_PATTERN.test(email) || email.length > 254) return "Add your guest's email address — the waiver link goes there";
  if (hostEmail && email.toLowerCase() === hostEmail.trim().toLowerCase()) {
    return "Use your guest's own email address — they sign their own waiver from it";
  }
  if (phoneDigits(input.phone) < 10) return "Add your guest's phone number";
  const answers = withHiddenFieldsCleared(input.answers);
  const incomplete = firstIncompleteSection(sections, answers);
  if (incomplete) return incompleteSectionMessage(incomplete, answers, " for your guest");
  const emergencyPhone = answers.emergency_phone ?? "";
  if (sections.some((s) => s.id === "emergency_contact") && phoneDigits(emergencyPhone) < 10) {
    return "Add your guest's emergency contact phone number";
  }
  return null;
}

/** The jsonb add_event_guest / update_event_guest take. */
export function guestPayload(input: GuestInput, sections: RegistrationSection[]) {
  const answers = cleanGuestAnswers(sections, input.answers);
  return {
    first_name: input.firstName.trim(),
    last_name: input.lastName.trim(),
    email: input.email.trim().toLowerCase(),
    phone: formatPhoneNumber(input.phone.trim()),
    emergency_contact: answers.emergency_contact ?? "",
    emergency_phone: answers.emergency_phone ?? "",
    dietary_notes: answers.dietary_notes ?? "",
    answers,
  };
}

/** A plus-one as the member, the roster and the print sheet see them. */
export type EventGuest = {
  id: number;
  eventId: number;
  hostUserId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  emergencyContact: string;
  emergencyPhone: string;
  answers: Record<string, string>;
  dietaryNotes: string | null;
  /** They signed the event's CURRENT waiver (a newer version or a changed
   * waiver state means signing again). */
  waiverSigned: boolean;
  /** Pre-formatted, in the event's zone, when signed. */
  waiverSignedOn: string | null;
  waiverLinkSentAt: string | null;
  checkedInAt: string | null;
};

/** Columns the member and managers may read (never the token hash). */
export const EVENT_GUEST_COLUMNS =
  "id, event_id, host_user_id, first_name, last_name, email, phone, emergency_contact, emergency_phone, answers, dietary_notes, waiver_id, waiver_signed_at, waiver_link_sent_at, checked_in_at";

export type EventGuestRow = {
  id: number;
  event_id: number;
  host_user_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  emergency_contact: string;
  emergency_phone: string;
  answers: Record<string, string> | null;
  dietary_notes: string | null;
  waiver_id: number | null;
  waiver_signed_at: string | null;
  waiver_link_sent_at: string | null;
  checked_in_at: string | null;
};

/** The form's starting values for editing an existing guest. */
export function guestInputFromRow(row: Pick<EventGuest, "firstName" | "lastName" | "email" | "phone" | "answers">): GuestInput {
  return {
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone: row.phone,
    answers: { ...row.answers },
  };
}
