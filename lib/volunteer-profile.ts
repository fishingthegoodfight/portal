import { missingDetailsFields } from "@/lib/core-profile";
import {
  firstIncompleteSection,
  incompleteSectionMessage,
  profileValueFromColumn,
  REGISTRATION_SECTIONS,
  type RegistrationSection,
} from "@/lib/registration-sections";

/**
 * What a volunteer's profile needs before they can say they're available
 * for a retreat (the retreat volunteer survey): what a participant gives at
 * registration. Their name, phone and home chapter; the profile sections
 * (emergency contact, dietary, fishing experience and gear sizes); and a
 * health form signed in the last 12 months (it also takes the emergency
 * contacts). The survey form asks for what's missing, and
 * submitSurveyAction checks it again. No server imports: both use it.
 */
export const VOLUNTEER_PROFILE_SECTION_IDS = ["emergency_contact", "dietary", "fly_fishing_sizing"] as const;

export const VOLUNTEER_PROFILE_SECTIONS: RegistrationSection[] = REGISTRATION_SECTIONS.filter((s) =>
  (VOLUNTEER_PROFILE_SECTION_IDS as readonly string[]).includes(s.id),
);

/** A profile row's section answers, as the section fields hold them. */
export function volunteerProfileFields(profile: Record<string, unknown> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const section of VOLUNTEER_PROFILE_SECTIONS) {
    for (const field of section.fields) out[field.key] = profileValueFromColumn(field, profile?.[field.key]);
  }
  return out;
}

/** What's still missing, in words; empty when they're all set. */
export function volunteerProfileProblems(
  core: Record<string, unknown> | null | undefined,
  fields: Record<string, string>,
  healthCurrent: boolean,
): string[] {
  const problems: string[] = [];
  if (missingDetailsFields(core).length > 0) problems.push("Add your name, phone and home chapter.");
  const incomplete = firstIncompleteSection(VOLUNTEER_PROFILE_SECTIONS, fields);
  if (incomplete) problems.push(incompleteSectionMessage(incomplete, fields, "."));
  if (!healthCurrent) problems.push("Complete your health form.");
  return problems;
}
