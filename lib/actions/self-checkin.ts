"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { findProfileByEmail } from "@/lib/profile-lookup";
import { isEmailAddress } from "@/lib/profile-email";
import { emailDomainProblem } from "@/lib/email-domain";
import { CORE_PROFILE_FIELDS, missingCoreFields, type CoreProfileKey } from "@/lib/core-profile";
import { waiverInfoForUser, type WaiverInfo } from "@/lib/waivers";
import {
  isSectionComplete,
  profileValueFromColumn,
  REGISTRATION_SECTIONS,
  sectionsForEvent,
} from "@/lib/registration-sections";
import { loadSelfCheckin } from "@/lib/self-checkin";
import { recordWalkup } from "@/lib/walkup-core";

/** Whoever is at the event with the QR code. See lib/self-checkin.ts. */
const SEE_THE_TABLE = "Please see the check-in table and they'll sort it out.";

export type SelfCheckinLookupResult =
  | {
      ok: true;
      /** They're already confirmed and checked in: nothing to do. */
      alreadyCheckedIn: boolean;
      /** An account already has this email: the form says "Welcome back"
       * and asks only for what's blank on it. Nothing on file is sent. */
      known: boolean;
      /** The core fields to ask for: all of them for someone new. */
      askCore: CoreProfileKey[];
      /** The event's section ids to ask (not complete on file). */
      askSections: string[];
      /** Their waiver situation. A "signed" label is replaced with a
       * generic one, so the page doesn't reveal when they signed. */
      waiver: WaiverInfo;
    }
  | { ok: false; error: string };

/**
 * Step one of a self check-in: what to ask this email for. Reveals only
 * whether an account has it and which blanks to fill, and only to someone
 * holding the event's QR code during its check-in window.
 */
export async function selfCheckinLookupAction(token: string, email: string): Promise<SelfCheckinLookupResult> {
  const state = await loadSelfCheckin(token);
  if (state.kind === "invalid") return { ok: false, error: "This check-in link isn't valid." };
  if (state.kind === "unavailable") return { ok: false, error: state.message };
  const { event } = state;

  const trimmed = email.trim().toLowerCase();
  if (!isEmailAddress(trimmed)) return { ok: false, error: "Enter your email address." };

  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Check-in is unavailable" };
  }
  const profile = await findProfileByEmail(admin, trimmed);
  if (!profile) {
    const domainProblem = await emailDomainProblem(trimmed);
    if (domainProblem) return { ok: false, error: domainProblem };
  }

  let alreadyCheckedIn = false;
  if (profile) {
    const { data: rsvp } = await admin
      .from("rsvps")
      .select("status, checked_in_at")
      .eq("event_id", event.id)
      .eq("user_id", profile.id as string)
      .maybeSingle();
    alreadyCheckedIn = rsvp?.status === "confirmed" && rsvp.checked_in_at != null;
  }

  const onFile: Record<string, string> = {};
  for (const section of REGISTRATION_SECTIONS) {
    for (const field of section.fields) {
      onFile[field.key] = profileValueFromColumn(field, profile?.[field.key]);
    }
  }
  const askSections = sectionsForEvent(event.registrationSections)
    .filter((section) => !section.alwaysRequired && section.kind !== "waiver")
    .filter((section) => !profile || !isSectionComplete(section, onFile))
    .map((section) => section.id);

  const info = await waiverInfoForUser(
    admin,
    {
      chapter: event.chapter,
      waiver_state: event.waiverState,
      starts_at: event.timing.startsAt,
      timezone: event.timing.timeZone,
    },
    (profile?.id as string | undefined) ?? null,
  );

  return {
    ok: true,
    alreadyCheckedIn,
    known: Boolean(profile),
    askCore: profile ? missingCoreFields(profile) : CORE_PROFILE_FIELDS.map((f) => f.key),
    askSections,
    waiver: info.status === "signed" ? { status: "signed", label: "Your waiver is already on file" } : info,
  };
}

export type SelfCheckinInput = {
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelationship: string;
  emergencyContact2Name: string;
  emergencyContact2Phone: string;
  emergencyContact2Relationship: string;
  chapter: string;
  sections: Record<string, string>;
  waiverName: string;
  waiverAgreed: boolean;
};

export type SelfCheckinResult = { ok: true } | { ok: false; error: string };

/**
 * Step two: check them in. The same rules as the lead's Add walk-up
 * (lib/walkup-core.ts), except that anything needing a lead's judgement —
 * a full event, or someone signed up to volunteer here — sends them to the
 * check-in table instead of asking "add anyway?".
 */
export async function selfCheckinAction(token: string, input: SelfCheckinInput): Promise<SelfCheckinResult> {
  const state = await loadSelfCheckin(token);
  if (state.kind === "invalid") return { ok: false, error: "This check-in link isn't valid." };
  if (state.kind === "unavailable") return { ok: false, error: state.message };
  if (!isEmailAddress(input.email.trim())) return { ok: false, error: "Enter your email address." };

  const result = await recordWalkup(
    {
      eventId: state.event.id,
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone,
      emergencyContactName: input.emergencyContactName,
      emergencyContactPhone: input.emergencyContactPhone,
      emergencyContactRelationship: input.emergencyContactRelationship,
      emergencyContact2Name: input.emergencyContact2Name,
      emergencyContact2Phone: input.emergencyContact2Phone,
      emergencyContact2Relationship: input.emergencyContact2Relationship,
      chapter: input.chapter,
      sections: input.sections,
      waiverName: input.waiverName,
      waiverAgreed: input.waiverAgreed,
      force: false,
    },
    { kind: "self" },
  );
  if (!result.ok) return result;
  if (result.status === "capacity_exceeded") {
    return { ok: false, error: `This event is full. ${SEE_THE_TABLE}` };
  }
  if (result.status === "volunteer_conflict") {
    return { ok: false, error: `You're signed up to volunteer at this event. ${SEE_THE_TABLE}` };
  }
  return { ok: true };
}
