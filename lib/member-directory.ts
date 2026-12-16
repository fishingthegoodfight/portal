/**
 * The member directory (/protected/directory): signed-in members only.
 * Everyone who chose to be in it (profiles.directory_opt_in), plus, for
 * each retreat the viewer attended, the others from it who are in the
 * directory or shared their contact with that retreat. The database decides
 * who's in it (member_directory()); this is the shape and the wording.
 */

export const DIRECTORY_PATH = "/protected/directory";

export const CALL_TIMES = [
  ["weekday_mornings", "Weekday mornings"],
  ["weekday_daytime", "Weekdays during the day"],
  ["weekday_evenings", "Weekday evenings"],
  ["weekends", "Weekends"],
] as const;
export type CallTime = (typeof CALL_TIMES)[number][0];

export const CALL_OR_TEXT = {
  call: "Call",
  text: "Text first",
  either: "Either",
} as const;
export type CallOrText = keyof typeof CALL_OR_TEXT;

export const CALL_NOTE_MAX = 200;

/** The consent, as the sign-up form, Profile and the directory put it. */
export const DIRECTORY_CONSENT_LABEL = "Include me in the FTGF member directory";
export const DIRECTORY_CONSENT_HELP =
  "Other signed-in FTGF members can see your name, chapter, phone, email and photo (if you've added one), so guys can stay in touch. It's never public. You can change this any time.";

export const OPEN_TO_CALLS_LABEL = "I'm glad to hear from other FTGF guys";
export const OPEN_TO_CALLS_HELP =
  "Sometimes guys don't reach out because they're afraid of bothering someone. This puts a \"Glad to hear from you\" note on your listing so they know it's welcome.";

export type DirectoryPerson =
  | {
      id: string;
      listed: true;
      first_name: string | null;
      last_name: string | null;
      chapter: string | null;
      region: string | null;
      phone: string | null;
      email: string | null;
      has_photo: boolean;
      open_to_calls: boolean;
      call_times: CallTime[];
      call_or_text: CallOrText | null;
      call_note: string | null;
      chapter_lead: boolean;
      volunteer: boolean;
      retreat_team: boolean;
    }
  | {
      /** Only on a retreat roster the viewer was part of. */
      id: string;
      listed: false;
      first_name: string | null;
      last_name: string | null;
      phone: string | null;
      email: string | null;
    };

export type DirectoryRetreat = {
  id: number;
  name: string;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  people: { id: string; team_role: string | null }[];
};

export type MemberDirectory = {
  me: { listed: boolean; chapter: string | null; region: string | null } | null;
  people: DirectoryPerson[];
  retreats: DirectoryRetreat[];
};

/** The viewer's own directory settings, for the form. */
export type DirectorySettings = {
  listed: boolean;
  openToCalls: boolean;
  callTimes: CallTime[];
  callOrText: CallOrText | "";
  callNote: string;
};

export function personName(p: { first_name: string | null; last_name: string | null }): string {
  return [p.first_name, p.last_name].filter(Boolean).join(" ") || "FTGF member";
}

/** "Weekday evenings and weekends" */
export function callTimesText(times: CallTime[]): string {
  const labels = CALL_TIMES.filter(([k]) => times.includes(k)).map(([, label], i) => (i === 0 ? label : label.toLowerCase()));
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** A profiles row → the directory settings form's values. */
export function directorySettingsFrom(profile: Record<string, unknown> | null | undefined): DirectorySettings {
  const times = Array.isArray(profile?.call_times) ? (profile.call_times as string[]) : [];
  const callOrText = profile?.call_or_text as string | null | undefined;
  return {
    listed: profile?.directory_opt_in === true,
    openToCalls: profile?.open_to_calls === true,
    callTimes: CALL_TIMES.map(([k]) => k).filter((k) => times.includes(k)),
    callOrText: callOrText && callOrText in CALL_OR_TEXT ? (callOrText as CallOrText) : "",
    callNote: (profile?.call_note as string | null | undefined) ?? "",
  };
}
