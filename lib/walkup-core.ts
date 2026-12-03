import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { findProfileByEmail } from "@/lib/profile-lookup";
import { emailDomainProblem } from "@/lib/email-domain";
import { isCheckInClosed } from "@/lib/event-timing";
import { missingCoreFields } from "@/lib/core-profile";
import { assignLeadEventsToNewAccount } from "@/lib/admin/lead-account";
import { activeChapters, isChapterName, loadChapters, NOT_LOCAL_CHAPTER } from "@/lib/chapters";
import { waiverInfoForUser } from "@/lib/waivers";
import { formatEventDateRange } from "@/lib/format-date";
import { confirmedShiftsAtEvent } from "@/lib/volunteer-signups";
import {
  collectSectionUpdates,
  columnValuesFromProfile,
  dietaryNoteForRsvp,
  firstIncompleteSection,
  incompleteSectionMessage,
  secondContactProblem,
  isSectionComplete,
  profileValueFromColumn,
  REGISTRATION_SECTIONS,
  sectionsForEvent,
} from "@/lib/registration-sections";

/**
 * Adding a walk-up: the one path behind both ways in.
 *
 *  - lead: the roster's Add walk-up (addWalkupRsvpAction), gated on
 *    can_manage_event by the caller. The RSVP goes through
 *    admin_upsert_walkup_rsvp as the lead, which re-checks that.
 *  - self: the walk-up's own phone, from the check-in QR code
 *    (lib/actions/self-checkin.ts), gated on the QR's token and the
 *    check-in window by the caller. No paper waiver or "no waiver on file"
 *    there: they sign in the portal or see the check-in table. The RSVP
 *    goes through self_checkin_rsvp with the service role.
 *
 * If the email matches an existing profile it links to it, filling only
 * blanks; otherwise it creates the account (a real auth user first, which
 * plain SQL can't do: the Supabase Admin API), and queues their welcome
 * email (lib/walkup-welcome.ts).
 *
 * force=false against a full event returns "capacity_exceeded" without
 * writing the RSVP (a profile just created stays, and a second call with
 * the same email finds it and links to it instead of duplicating it).
 */
export type WalkupInput = {
  eventId: number;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  emergencyContactName: string;
  emergencyContactPhone: string;
  /** Optional, as on the RSVP form — as is the whole second contact. */
  emergencyContactRelationship?: string;
  emergencyContact2Name?: string;
  emergencyContact2Phone?: string;
  emergencyContact2Relationship?: string;
  /** Only used for a new account. Neither form asks any more (it can be
   * turned on from their profile), so it's false unless sent. */
  directoryOptIn?: boolean;
  /** Their home chapter, or "" if not given — only ever filled in when the
   * profile doesn't already have one on file, never overwritten. */
  chapter?: string;
  /** Typed when the event's waiver isn't signed yet; ignored when they
   * already have a valid signature. */
  waiverName?: string;
  waiverAgreed?: boolean;
  /** Lead only. The lead holds this person's signed PAPER waiver: recorded
   * for this event only (event_paper_waivers), no signature created. */
  paperWaiverHeld?: boolean;
  /** Lead only, once check-in has closed: record attendance with no waiver
   * at all (event_no_waiver_records). Not a signature. */
  noWaiverOnFile?: boolean;
  /** Answers to the event's registration sections (dietary, sizing, …),
   * keyed by profile column — the same values the RSVP form collects. */
  sections?: Record<string, string>;
  /** Set once the lead has seen the volunteer_conflict warning. */
  allowVolunteerConflict?: boolean;
  force: boolean;
};

export type WalkupResult =
  | { ok: true; status: "confirmed"; wasExistingProfile: boolean }
  | { ok: true; status: "capacity_exceeded" }
  /** They're signed up to volunteer at this event ("Role, time" per shift).
   * Someone can't normally be both — adding them anyway is the lead's call
   * (allowVolunteerConflict), and leaves the shifts in place. */
  | { ok: true; status: "volunteer_conflict"; shifts: string[] }
  | { ok: false; error: string };

export type WalkupMode =
  | { kind: "lead"; supabase: Awaited<ReturnType<typeof createClient>> }
  | { kind: "self" };

/** Callers have already authorized `mode` for input.eventId. */
export async function recordWalkup(input: WalkupInput, mode: WalkupMode): Promise<WalkupResult> {
  return addWalkup(input, mode, false);
}

/** isRetry: this is the one re-run after createUser found the email already
 * taken (see below), so it can't loop. */
async function addWalkup(input: WalkupInput, mode: WalkupMode, isRetry: boolean): Promise<WalkupResult> {
  const isSelf = mode.kind === "self";
  // Everything about the walk-up PERSON (do they have a profile, have they
  // signed this waiver, are they volunteering here) is read and written with
  // the service-role client: a chapter lead can only read the profiles of
  // people already on their events, and a walk-up usually isn't yet; at a
  // self check-in nobody is signed in. The callers' gates are what
  // authorize this.
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Admin client unavailable" };
  }
  const paperWaiverHeld = !isSelf && Boolean(input.paperWaiverHeld);
  const noWaiverOnFile = !isSelf && Boolean(input.noWaiverOnFile);

  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim().toLowerCase();
  const phone = input.phone.trim();
  const emergencyContactName = input.emergencyContactName.trim();
  const emergencyContactPhone = input.emergencyContactPhone.trim();
  const emergencyContactRelationship = input.emergencyContactRelationship?.trim() ?? "";
  const secondContact = {
    name: input.emergencyContact2Name?.trim() ?? "",
    phone: input.emergencyContact2Phone?.trim() ?? "",
    relationship: input.emergencyContact2Relationship?.trim() ?? "",
  };
  // Optional and picked from a closed dropdown — a value outside that set
  // (a hand-rolled request) is silently dropped rather than rejected, same
  // as leaving the field blank.
  const chapter =
    input.chapter &&
    (isChapterName(activeChapters(await loadChapters(admin)), input.chapter) ||
      input.chapter === NOT_LOCAL_CHAPTER)
      ? input.chapter
      : null;

  if (!email) return { ok: false, error: "Email is required" };
  const secondContactError = secondContactProblem(secondContact.name, secondContact.phone);
  if (secondContactError) return { ok: false, error: secondContactError };

  const existingProfile = await findProfileByEmail(admin, email);

  // The core profile (lib/core-profile.ts) is required, but only what isn't
  // on file: someone already in the system is asked for nothing they've
  // given before (the form hides those fields), and someone new for all of
  // it. What's typed only ever fills blanks (below).
  const missingCore = new Set(missingCoreFields(existingProfile));
  if ((missingCore.has("first_name") && !firstName) || (missingCore.has("last_name") && !lastName)) {
    return { ok: false, error: "Name is required" };
  }
  if (missingCore.has("phone") && !phone) return { ok: false, error: "Phone is required" };
  if (
    (missingCore.has("emergency_contact") || missingCore.has("emergency_phone")) &&
    (!emergencyContactName || !emergencyContactPhone)
  ) {
    return { ok: false, error: "Emergency contact name and phone are required" };
  }
  if (missingCore.has("chapter") && !chapter) return { ok: false, error: "Choose a home chapter" };

  // What the profile already has for every catalog field (empty for someone
  // with no profile yet) — sections complete here are skipped, exactly as on
  // the RSVP form.
  const onFile: Record<string, string> = {};
  for (const section of REGISTRATION_SECTIONS) {
    for (const field of section.fields) {
      onFile[field.key] = profileValueFromColumn(field, existingProfile?.[field.key]);
    }
  }

  // Walk-ups must sign the event's waiver too. Decided before anything is
  // created, so a missing signature can't leave a half-added profile behind.
  let waiverIdToSign: number | null = null;
  let paperWaiver = false;
  let noWaiver = false;
  const { data: waiverEvent } = await admin
    .from("events")
    .select("id, chapter, waiver_state, starts_at, ends_at, timezone, registration_sections")
    .eq("id", input.eventId)
    .maybeSingle();
  if (!waiverEvent) return { ok: false, error: "Event not found" };
  {
    const info = await waiverInfoForUser(
      admin,
      waiverEvent,
      (existingProfile?.id as string | undefined) ?? null,
    );
    if (info.status === "unavailable") {
      return { ok: false, error: info.message };
    }
    // Once check-in has closed (the event's end plus its grace window) the
    // person usually isn't there, and a signature typed then would count as
    // their waiver for the whole year: no signing here. A paper waiver the
    // lead holds, or "No waiver on file" (admin_upsert_walkup_rsvp re-checks
    // that the event has ended).
    const closed = isCheckInClosed(new Date().toISOString(), {
      startsAt: waiverEvent.starts_at as string,
      endsAt: (waiverEvent.ends_at as string | null) ?? null,
      timeZone: waiverEvent.timezone as string,
    });
    if (info.status === "unsigned" && paperWaiverHeld) {
      paperWaiver = true;
    } else if (info.status === "unsigned" && closed) {
      if (isSelf) return { ok: false, error: "Check-in for this event has closed." };
      if (!noWaiverOnFile) {
        return {
          ok: false,
          error:
            "Check-in for this event has closed, so they can't sign in the portal for it now. Record the paper waiver you hold, or No waiver on file.",
        };
      }
      noWaiver = true;
    } else if (info.status === "unsigned") {
      if (!input.waiverAgreed || !(input.waiverName ?? "").trim()) {
        return {
          ok: false,
          error: "The waiver must be agreed to and signed with a typed full name.",
        };
      }
      waiverIdToSign = info.waiverId;
    }
  }

  // Attend or volunteer, not both — but at the check-in table that's the
  // lead's call, so it's a warning to confirm, not a block. Checked before
  // anything is written, like the waiver above.
  if (existingProfile && !input.allowVolunteerConflict) {
    const shifts = await confirmedShiftsAtEvent(admin, existingProfile.id as string, input.eventId);
    if (shifts.length > 0) {
      return {
        ok: true,
        status: "volunteer_conflict",
        shifts: shifts.map(
          (s) => `${s.role}, ${formatEventDateRange(s.shiftStart, s.shiftEnd, waiverEvent.timezone as string)}`,
        ),
      };
    }
  }

  // The event's own registration sections (dietary, sizing, …) — the
  // emergency contact is collected above, and the waiver is handled
  // separately. Validated and saved with the same shared helpers as the
  // RSVP form. Server-side, so only the event's own sections' columns can
  // ever be written, whatever the client sends.
  const eventSections = sectionsForEvent(waiverEvent.registration_sections).filter(
    (section) => !section.alwaysRequired && section.kind !== "waiver",
  );
  const sectionValues: Record<string, string> = { ...onFile };
  for (const section of eventSections) {
    if (!section.alwaysEditable && isSectionComplete(section, onFile)) continue;
    for (const field of section.fields) {
      sectionValues[field.key] = input.sections?.[field.key] ?? onFile[field.key] ?? "";
    }
  }
  const incompleteSection = firstIncompleteSection(eventSections, sectionValues);
  if (incompleteSection) {
    return {
      ok: false,
      error: incompleteSectionMessage(incompleteSection, sectionValues, isSelf ? "." : " for the walk-up."),
    };
  }
  const sectionUpdates = collectSectionUpdates(eventSections, onFile, sectionValues);

  let profileId: string;
  let wasExistingProfile: boolean;

  if (existingProfile) {
    profileId = existingProfile.id as string;
    wasExistingProfile = true;

    // Same rule the RSVP form follows: an already-complete field is left
    // alone rather than overwritten with what was typed at the walk-up.
    // Each contact is filled as a whole or not at all, so a relationship
    // typed here never gets attached to a different person on file.
    const onFileText = (column: string) => ((existingProfile[column] as string | null) ?? "").trim();
    const hasEmergencyContactOnFile = Boolean(onFileText("emergency_contact") && onFileText("emergency_phone"));
    const hasSecondContactOnFile = Boolean(onFileText("emergency_contact_2") || onFileText("emergency_phone_2"));
    const fillIn: Record<string, string | null> = {};
    // Name and phone too: an account made at sign-up before those were
    // asked has neither, and would otherwise stay an email on the roster.
    if (!onFileText("first_name") && firstName) fillIn.first_name = firstName;
    if (!onFileText("last_name") && lastName) fillIn.last_name = lastName;
    if (!onFileText("phone") && phone) fillIn.phone = phone;
    if (!hasEmergencyContactOnFile && emergencyContactName && emergencyContactPhone) {
      fillIn.emergency_contact = emergencyContactName;
      fillIn.emergency_phone = emergencyContactPhone;
      fillIn.emergency_contact_relationship = emergencyContactRelationship || null;
    }
    if (!hasSecondContactOnFile && secondContact.name) {
      fillIn.emergency_contact_2 = secondContact.name;
      fillIn.emergency_phone_2 = secondContact.phone;
      fillIn.emergency_contact_2_relationship = secondContact.relationship || null;
    }
    if (!onFileText("chapter") && chapter) fillIn.chapter = chapter;
    const updates = { ...fillIn, ...columnValuesFromProfile(sectionUpdates) };

    if (Object.keys(updates).length > 0) {
      const { error: updateError } = await admin.from("profiles").update(updates).eq("id", profileId);
      if (updateError) {
        console.error(`[walkup] event ${input.eventId}: filling in their profile failed:`, updateError);
        return { ok: false, error: updateError.message };
      }
    }
  } else {
    // The forms check this at lookup; checked again before an account is
    // made at an address that can't take mail.
    const domainProblem = await emailDomainProblem(email);
    if (domainProblem) return { ok: false, error: domainProblem };
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { first_name: firstName, last_name: lastName },
    });
    if (createError?.code === "email_exists" && !isRetry) {
      // The account appeared after the lookup above (someone adding the
      // same person at the same moment). Run once more: the lookup finds
      // it now and links the walk-up to it.
      return addWalkup(input, mode, true);
    }
    if (createError || !created?.user) {
      return { ok: false, error: createError?.message ?? "Failed to create profile" };
    }
    profileId = created.user.id;
    wasExistingProfile = false;
    await assignLeadEventsToNewAccount(admin, profileId);
    // Queue their welcome email (lib/walkup-welcome.ts), sent the morning
    // after the event. Never blocks the walk-up: a failure is logged.
    const { error: welcomeError } = await admin
      .from("walkup_welcome_emails")
      .upsert(
        { user_id: profileId, event_id: input.eventId, source: "walkup" },
        { onConflict: "user_id", ignoreDuplicates: true },
      );
    if (welcomeError) {
      console.error(`[walkup] event ${input.eventId}: queueing the welcome email failed:`, welcomeError);
    }

    // The signup trigger inserts the profiles row as part of creating the
    // auth user above; fill in what the walk-up form collected, so it's on
    // file next time.
    const { error: updateError } = await admin
      .from("profiles")
      .update({
        first_name: firstName,
        last_name: lastName,
        email,
        phone,
        emergency_contact: emergencyContactName,
        emergency_phone: emergencyContactPhone,
        emergency_contact_relationship: emergencyContactRelationship || null,
        emergency_contact_2: secondContact.name || null,
        emergency_phone_2: secondContact.phone || null,
        emergency_contact_2_relationship: (secondContact.name && secondContact.relationship) || null,
        chapter,
        directory_opt_in: Boolean(input.directoryOptIn),
        ...columnValuesFromProfile(sectionUpdates),
      })
      .eq("id", profileId);
    if (updateError) {
      return { ok: false, error: updateError.message };
    }
  }

  if (waiverIdToSign != null) {
    // Recorded for the walk-up themselves — RLS only lets people sign for
    // themselves, so it goes through the service-role client. The unique
    // (user, waiver) key makes a retry after "capacity exceeded" a no-op
    // instead of a duplicate.
    const { error: signError } = await admin.from("waiver_signatures").upsert(
      {
        user_id: profileId,
        waiver_id: waiverIdToSign,
        signed_name: (input.waiverName ?? "").trim(),
      },
      { onConflict: "user_id,waiver_id", ignoreDuplicates: true },
    );
    if (signError) {
      console.error(`[walkup] event ${input.eventId}: recording waiver signature failed:`, signError);
      return { ok: false, error: `Couldn't record the waiver signature: ${signError.message}` };
    }
  }

  const { data: status, error: rpcError } =
    mode.kind === "lead"
      ? await mode.supabase.rpc("admin_upsert_walkup_rsvp", {
          p_event_id: input.eventId,
          p_profile_id: profileId,
          p_force: input.force,
          // Who recorded it and when are stamped by the function, not sent.
          ...(paperWaiver ? { p_paper_waiver: true } : {}),
          ...(noWaiver ? { p_no_waiver: true } : {}),
        })
      : await admin.rpc("self_checkin_rsvp", {
          p_event_id: input.eventId,
          p_profile_id: profileId,
        });
  if (rpcError) {
    console.error(`[walkup] event ${input.eventId}: ${mode.kind} check-in failed:`, rpcError);
    return { ok: false, error: rpcError.message };
  }

  if (status === "capacity_exceeded") {
    return { ok: true, status: "capacity_exceeded" };
  }
  // Both functions re-check the waiver and sections themselves; this
  // records both first, so these only show if that somehow failed.
  if (status === "waiver_unsigned") {
    return { ok: false, error: "The waiver signature wasn't recorded — please sign again." };
  }
  if (status === "registration_incomplete") {
    return { ok: false, error: "Some registration answers are missing — check every section." };
  }
  if (status === "not_open") {
    return { ok: false, error: "This event isn't open for check-in." };
  }

  // The RSVP row carries the free-text dietary note organizers see on the
  // roster — same rule as the RSVP form: an explicit "No" is just no note.
  if (eventSections.some((section) => section.id === "dietary")) {
    const dietary = dietaryNoteForRsvp(eventSections, onFile, sectionUpdates);
    const { error: dietaryError } = await admin
      .from("rsvps")
      .update({ dietary_notes: dietary })
      .eq("event_id", input.eventId)
      .eq("user_id", profileId);
    if (dietaryError) {
      console.error(`[walkup] event ${input.eventId}: saving dietary note failed:`, dietaryError);
      return {
        ok: false,
        error: "Added, but couldn't save the dietary note — please re-check it.",
      };
    }
  }

  return { ok: true, status: "confirmed", wasExistingProfile };
}
