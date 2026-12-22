"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  respondToAssignmentAction,
  setAssignmentContactSharingAction,
  setSurveyNotServingAction,
  setSurveyContactSharingAction,
  submitSurveyAction,
} from "@/lib/actions/retreat-volunteers";
import { saveMyBioAction } from "@/lib/actions/my-bio";
import { BioField } from "@/components/bio-editor";
import { YourDetails } from "@/components/rsvp-form";
import { RegistrationSectionField } from "@/components/registration-section-field";
import { createClient } from "@/lib/supabase/client";
import { missingDetailsFields, type DetailsCardKey } from "@/lib/core-profile";
import {
  collectSectionUpdates,
  columnValuesFromProfile,
  firstIncompleteSection,
  incompleteSectionMessage,
} from "@/lib/registration-sections";
import { SMS_CONSENT_TEXT } from "@/lib/sms-consent";
import { VOLUNTEER_PROFILE_SECTIONS } from "@/lib/volunteer-profile";
import type { Chapter } from "@/lib/chapters";
import { ProfilePhotoEditor } from "@/components/profile-photo-editor";
import {
  BIO_MIN_CHARS,
  BIO_REQUIRED_ROLE_KEYS,
  briefingAsked,
  commitmentAsked,
  COMMITMENT_GROUPS,
  DEFAULT_SURVEY_INTRO,
  FIRM_COMMITMENT_TEXT,
  retreatDateLabel,
  rosterProblemText,
  THERAPIST_ROLE_KEY,
  THERAPIST_TRAINING_LABEL,
  therapistUnconfirmed,
  type BriefingAnswers,
  type SurveyAnswers,
  type SurveyBriefingKey,
  type SurveyCommitment,
  type TherapistTraining,
} from "@/lib/retreat-volunteers";
import { formatEventDateRange } from "@/lib/format-date";
import { formatCertDate } from "@/lib/certifications";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type MySurvey = {
  id: number;
  year: number;
  region: string;
  intro: string | null;
  commitments: SurveyCommitment[];
  answer_by: string | null;
  retreats: {
    id: number;
    name: string;
    starts_at: string;
    ends_at: string | null;
    timezone: string;
    /** The retreat's briefings that have a date (and, for approved retreat
     * therapists only, its post-retreat group). */
    briefings: { key: SurveyBriefingKey; title: string; starts_at: string; ends_at: string | null }[];
  }[];
  roles: { id: number; key: string; name: string; leadership: boolean }[];
  /** The year's therapist training: approved retreat therapists only, once it has a date. */
  therapist_training?: TherapistTraining | null;
  response: SurveyAnswers | null;
};

type YesNo = boolean | null;

function CanMakeIt({ name, value, onChange }: { name: string; value: YesNo | undefined; onChange: (v: boolean) => void }) {
  return (
    <div className="flex gap-4">
      {[
        { v: true, label: "Yes, I can be there" },
        { v: false, label: "No" },
      ].map((o) => (
        <label key={String(o.v)} className="flex items-center gap-2">
          <input type="radio" name={name} checked={value === o.v} onChange={() => onChange(o.v)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

/** The person answering, for "About you": their photo and saved bio. */
export type SurveyAbout = { userId: string; name: string; initials: string; photoUrl: string | null; bio: string };

/** Their profile, for "Your profile": what's on file, and their health form. */
export type SurveyProfile = {
  core: Record<DetailsCardKey, string>;
  /** The profile sections' answers (lib/volunteer-profile.ts). */
  fields: Record<string, string>;
  chapters: Chapter[];
  /** `current`: a form signed in the last 12 months. `href` starts a new one
   * that comes back here. */
  health: { current: boolean; signedLabel: string | null; href: string };
};

/** The yearly regional survey: retreats, roles, how many, commitments,
 * "About you" (bio and photo, required for Retreat Lead and Retreat
 * Therapist), and, when they're available for a retreat, whatever their
 * profile is still missing plus a current health form
 * (lib/volunteer-profile.ts). `preview` (admins): checks the answers the
 * same way, but saves nothing (and there's no photo or profile). The
 * answers are kept in this browser until they're sent, so the trip to the
 * health form loses nothing. */
export function RetreatSurveyForm({
  survey,
  about = null,
  profile = null,
  preview = false,
  shareContact = null,
}: {
  survey: MySurvey;
  about?: SurveyAbout | null;
  profile?: SurveyProfile | null;
  preview?: boolean;
  /** Their answer to the roster question so far (null = not answered). */
  shareContact?: boolean | null;
}) {
  const router = useRouter();
  const r = survey.response;
  const [eventIds, setEventIds] = useState<number[]>(r?.available_event_ids.map(Number) ?? []);
  const [roleIds, setRoleIds] = useState<number[]>(r?.role_type_ids.map(Number) ?? []);
  const [wanted, setWanted] = useState(r && !r.not_serving ? String(r.retreats_wanted) : "");
  // They said they're not serving this year: that, until they choose to answer.
  const [answering, setAnswering] = useState(!r?.not_serving);
  const [answers, setAnswers] = useState<Record<string, YesNo>>(r?.commitment_answers ?? {});
  const [briefings, setBriefings] = useState<BriefingAnswers>(r?.briefings ?? {});
  const [training, setTraining] = useState<YesNo>(r?.therapist_training_ok ?? null);
  const [notes, setNotes] = useState(r?.notes ?? "");
  const [share, setShare] = useState<YesNo>(shareContact);
  const [bio, setBio] = useState(about?.bio ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // ---- Their profile: only what's missing, asked once ----
  const [missingCore] = useState(() => (profile ? missingDetailsFields(profile.core) : []));
  const [details, setDetails] = useState<Record<DetailsCardKey, string>>(
    () => profile?.core ?? { first_name: "", last_name: "", phone: "", chapter: "" },
  );
  const [smsConsent, setSmsConsent] = useState(false);
  const [savedFields, setSavedFields] = useState<Record<string, string>>(profile?.fields ?? {});
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(profile?.fields ?? {});
  // The sections incomplete on arrival (the emergency contact only once the
  // health form is done: it asks for the contacts itself).
  const [askSections] = useState(() =>
    profile
      ? VOLUNTEER_PROFILE_SECTIONS.filter(
          (sec) => firstIncompleteSection([sec], profile.fields) && (sec.id !== "emergency_contact" || profile.health.current),
        )
      : [],
  );
  const healthMissing = profile != null && !profile.health.current;

  // The answers so far, kept in this browser until they're sent.
  const draftKey = `retreat-survey-draft-${survey.id}`;
  useEffect(() => {
    if (preview) return;
    try {
      const d = JSON.parse(window.localStorage.getItem(draftKey) ?? "null") as {
        eventIds?: number[];
        roleIds?: number[];
        wanted?: string;
        answers?: Record<string, YesNo>;
        briefings?: BriefingAnswers;
        training?: YesNo;
        notes?: string;
        share?: YesNo;
      } | null;
      if (!d) return;
      /* eslint-disable react-hooks/set-state-in-effect -- restoring a saved draft once, after hydration */
      if (Array.isArray(d.eventIds)) setEventIds(d.eventIds.filter((id) => survey.retreats.some((x) => x.id === id)));
      if (Array.isArray(d.roleIds)) setRoleIds(d.roleIds.filter((id) => survey.roles.some((x) => x.id === id)));
      if (typeof d.wanted === "string") setWanted(d.wanted);
      if (d.answers) setAnswers(d.answers);
      if (d.briefings) setBriefings(d.briefings);
      if (d.training !== undefined) setTraining(d.training);
      if (typeof d.notes === "string") setNotes(d.notes);
      if (d.share !== undefined) setShare(d.share);
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {
      // Nothing saved, or unreadable: start from what's on file.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (preview || !touched) return;
    try {
      window.localStorage.setItem(draftKey, JSON.stringify({ eventIds, roleIds, wanted, answers, briefings, training, notes, share }));
    } catch {
      // Storage off (private browsing): nothing kept.
    }
  }, [preview, touched, draftKey, eventIds, roleIds, wanted, answers, briefings, training, notes, share]);

  const leader = survey.roles.some((x) => x.leadership && roleIds.includes(x.id));
  const roleKeys = survey.roles.filter((x) => roleIds.includes(x.id)).map((x) => x.key);
  const asked = survey.commitments.filter((c) => commitmentAsked(c, { leader, roleKeys }));
  const therapist = roleKeys.includes(THERAPIST_ROLE_KEY);
  // Retreat Lead and Retreat Therapist introduce themselves to the participants.
  const aboutRequired =
    eventIds.length > 0 && roleKeys.some((k) => (BIO_REQUIRED_ROLE_KEYS as readonly string[]).includes(k));
  // For each retreat they're available for, the briefings they're asked about
  // (and, as its therapist, the post-retreat group, asked in its own section).
  const askedBriefings = survey.retreats
    .filter((x) => eventIds.includes(x.id))
    .map((x) => ({ retreat: x, briefings: x.briefings.filter((b) => briefingAsked(b.key, { leader, therapist })) }))
    .filter((x) => x.briefings.length > 0);
  const teamBriefings = askedBriefings
    .map((x) => ({ ...x, briefings: x.briefings.filter((b) => b.key !== "post_retreat_group") }))
    .filter((x) => x.briefings.length > 0);
  const asTherapist = therapist && eventIds.length > 0;
  const trainingAsked = asTherapist && survey.therapist_training ? survey.therapist_training : null;
  // They've answered, and these therapist dates were set (or moved) since.
  const newDates = r
    ? therapistUnconfirmed(r, {
        therapistRoleId: survey.roles.find((x) => x.key === THERAPIST_ROLE_KEY)?.id ?? null,
        training: Boolean(survey.therapist_training),
        retreats: survey.retreats.filter((x) => x.briefings.some((b) => b.key === "post_retreat_group")),
      })
    : [];
  const briefingAnswer = (eventId: number, key: SurveyBriefingKey) => briefings[String(eventId)]?.[key];
  const setBriefing = (eventId: number, key: SurveyBriefingKey, v: boolean) =>
    setBriefings((all) => ({ ...all, [String(eventId)]: { ...all[String(eventId)], [key]: v } }));
  const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const n = Number(wanted);
    if (wanted.trim() === "" || !Number.isInteger(n) || n < 0 || n > 20) {
      setError("Say how many retreats you'd like to serve on this year (0 is fine).");
      return;
    }
    if (eventIds.length > 0 && roleIds.length === 0) {
      setError("Choose at least one role you'd like.");
      return;
    }
    if (askedBriefings.some((x) => x.briefings.some((b) => briefingAnswer(x.retreat.id, b.key) == null))) {
      setError(`Say whether you can make each briefing${asTherapist ? " and post-retreat group" : ""}.`);
      return;
    }
    if (trainingAsked && training == null) {
      setError("Say whether you can make the retreat therapist training.");
      return;
    }
    if (asked.some((c) => answers[c.id] == null)) {
      setError("Answer yes or no to each commitment.");
      return;
    }
    if (eventIds.length > 0 && share == null) {
      setError("Say whether to share your contact info with the people at your retreats.");
      return;
    }
    if (aboutRequired && bio.trim().length < BIO_MIN_CHARS) {
      setError("Retreat Lead and Retreat Therapist need a short bio: a few sentences under About you.");
      return;
    }
    if (aboutRequired && !preview && !about?.photoUrl) {
      setError("Retreat Lead and Retreat Therapist need a photo: add one under About you.");
      return;
    }
    const profileNeeded = !preview && profile != null && eventIds.length > 0;
    if (profileNeeded) {
      if (missingCore.some((key) => !details[key].trim())) {
        setError("Add your name, phone and home chapter under Your profile.");
        return;
      }
      if (missingCore.includes("phone") && details.phone.replace(/\D/g, "").length !== 10) {
        setError("Enter a 10-digit phone number under Your profile.");
        return;
      }
      const incomplete = firstIncompleteSection(askSections, fieldValues);
      if (incomplete) {
        setError(incompleteSectionMessage(incomplete, fieldValues, " under Your profile."));
        return;
      }
      if (healthMissing) {
        setError("Complete your health form first (the button at the top). Your answers here are kept while you do.");
        return;
      }
    }
    if (preview) {
      setSaved(true);
      return;
    }
    setBusy(true);
    // What's missing from their profile, saved first, so the survey's check sees it.
    if (profileNeeded) {
      try {
        const supabase = createClient();
        const userId = about?.userId;
        if (!userId) throw new Error("Please sign in again");
        if (missingCore.length > 0) {
          const update: Record<string, unknown> = Object.fromEntries(missingCore.map((key) => [key, details[key].trim()]));
          if (smsConsent) Object.assign(update, { sms_consent: true, sms_consent_text: SMS_CONSENT_TEXT });
          const { error: coreError } = await supabase.from("profiles").update(update).eq("id", userId);
          if (coreError) throw coreError;
        }
        const updates = collectSectionUpdates(askSections, savedFields, fieldValues);
        if (Object.keys(updates).length > 0) {
          const { error: sectionsError } = await supabase.from("profiles").update(columnValuesFromProfile(updates)).eq("id", userId);
          if (sectionsError) throw sectionsError;
          setSavedFields({ ...fieldValues });
        }
      } catch (err) {
        setBusy(false);
        setError(`Couldn't save your profile: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
    // The bio lives on their profile: saved first, so the survey's check sees it.
    if (bio.trim() !== (about?.bio ?? "").trim()) {
      const saved = await saveMyBioAction(bio);
      if (!saved.ok) {
        setBusy(false);
        setError(saved.error);
        return;
      }
    }
    const result = await submitSurveyAction({
      surveyId: survey.id,
      eventIds,
      roleTypeIds: roleIds,
      retreatsWanted: n,
      // Only the commitments asked now (not ones left over from roles they've unticked).
      commitments: Object.fromEntries(asked.map((c) => [c.id, answers[c.id] === true])),
      notes,
      // Only the briefings asked now (not ones left over from retreats or roles they've unticked).
      briefings: Object.fromEntries(
        askedBriefings.map((x) => [
          String(x.retreat.id),
          Object.fromEntries(x.briefings.map((b) => [b.key, briefingAnswer(x.retreat.id, b.key)])),
        ]),
      ),
      therapistTraining: trainingAsked ? training : null,
    });
    if (result.ok && share != null && share !== shareContact) {
      const shared = await setSurveyContactSharingAction(survey.id, share);
      if (!shared.ok) {
        setBusy(false);
        setError(shared.error);
        return;
      }
    }
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      // Nothing to clear.
    }
    setSaved(true);
    router.refresh();
  };

  const notServing = async () => {
    if (preview) {
      setError(null);
      setSaved(true);
      return;
    }
    if (!window.confirm(`Tell us you can't serve on any retreats in ${survey.year}? You can change your mind until the survey closes.`)) return;
    setBusy(true);
    setError(null);
    const result = await setSurveyNotServingAction(survey.id, true);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      // Nothing to clear.
    }
    router.refresh();
  };

  if (!answering) {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p className="rounded-md border bg-muted/40 p-3">
          {r?.not_serving_marked_by
            ? `We've noted that you're not serving on any retreats in ${survey.year}.`
            : `You've told us you're not serving on any retreats in ${survey.year}.`}{" "}
          Thanks for letting us know. We&apos;ll ask again next year.
        </p>
        <div>
          <Button type="button" variant="outline" onClick={() => setAnswering(true)}>
            Changed your mind? Answer the survey
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-5" onSubmit={submit} onChange={() => setTouched(true)} onClick={() => setTouched(true)}>
      {newDates.length > 0 && (
        <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p className="font-medium">There are therapist dates to confirm:</p>
          <ul className="list-disc pl-5">
            {newDates.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          <p>Answer them under For retreat therapists, then update your answers.</p>
        </div>
      )}
      <p className="whitespace-pre-line text-sm">{survey.intro?.trim() || DEFAULT_SURVEY_INTRO}</p>
      {survey.answer_by && <p className="text-sm text-muted-foreground">Please answer by {formatCertDate(survey.answer_by)}.</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border p-3 text-sm">
        <span>Not able to serve this year?</span>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={notServing}>
          I can&apos;t serve on any retreats in {survey.year}
        </Button>
        <span className="w-full text-xs text-muted-foreground">One click, no need to fill in the rest. We&apos;ll ask again next year.</span>
      </div>
      {healthMissing && (
        <div className="flex flex-col gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p>
            <span className="font-medium">To serve on a retreat, we need your health form</span>
            {profile.health.signedLabel
              ? ` (your last one, signed ${profile.health.signedLabel}, is more than a year old).`
              : "."}{" "}
            It takes about ten minutes, only trained staff see it, and it covers a year of retreats. It also asks for
            your emergency contacts. Your answers here are kept while you do it, and you&apos;ll come straight back.
          </p>
          <div>
            <Button asChild size="sm">
              <Link href={profile.health.href}>Start your health form</Link>
            </Button>
          </div>
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Which retreats are you available for?</legend>
        {survey.retreats.length === 0 && <p className="text-sm text-muted-foreground">No retreats are listed yet.</p>}
        {survey.retreats.map((x) => (
          <label key={x.id} className="flex items-center gap-2 text-sm">
            <Checkbox checked={eventIds.includes(x.id)} onCheckedChange={() => setEventIds((l) => toggle(l, x.id))} />
            <span>
              <span className="font-medium">{x.name}</span>{" "}
              <span className="text-muted-foreground">{retreatDateLabel(x.starts_at, x.ends_at, x.timezone)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Which roles are you interested in?</legend>
        {survey.roles.map((x) => (
          <label key={x.id} className="flex items-center gap-2 text-sm">
            <Checkbox checked={roleIds.includes(x.id)} onCheckedChange={() => setRoleIds((l) => toggle(l, x.id))} />
            <span>
              {x.name}
              {x.leadership && <span className="text-muted-foreground"> (leadership)</span>}
            </span>
          </label>
        ))}
      </fieldset>

      <div className="grid gap-1.5">
        <Label htmlFor="wanted">How many retreats would you like to serve on in {survey.year}?</Label>
        <Input id="wanted" inputMode="numeric" className="w-24" value={wanted} onChange={(e) => setWanted(e.target.value)} />
      </div>

      {teamBriefings.length > 0 && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">Can you make the briefings?</p>
            <p className="text-sm text-muted-foreground">
              Each retreat team meets before the retreat.
              {leader ? " Leadership roles have a leadership team briefing as well." : ""}
            </p>
          </div>
          {teamBriefings.map((x) => (
            <fieldset key={x.retreat.id} className="flex flex-col gap-3 rounded-md border p-3">
              <legend className="px-1 text-sm font-medium">
                {x.retreat.name}{" "}
                <span className="font-normal text-muted-foreground">
                  {retreatDateLabel(x.retreat.starts_at, x.retreat.ends_at, x.retreat.timezone)}
                </span>
              </legend>
              {x.briefings.map((b) => (
                <div key={b.key} className="flex flex-col gap-1.5 text-sm">
                  <span>
                    {b.title}: {formatEventDateRange(b.starts_at, b.ends_at, x.retreat.timezone)}
                  </span>
                  <CanMakeIt
                    name={`briefing_${x.retreat.id}_${b.key}`}
                    value={briefingAnswer(x.retreat.id, b.key)}
                    onChange={(v) => setBriefing(x.retreat.id, b.key, v)}
                  />
                </div>
              ))}
            </fieldset>
          ))}
        </div>
      )}

      {asTherapist && (
        <fieldset className="flex flex-col gap-4 rounded-md border p-3 text-sm">
          <legend className="px-1 font-medium">For retreat therapists</legend>
          <div className="flex flex-col gap-1.5">
            <span className="font-medium">
              {THERAPIST_TRAINING_LABEL}, {survey.year}
            </span>
            {trainingAsked ? (
              <>
                <span>{formatEventDateRange(trainingAsked.starts_at, trainingAsked.ends_at, trainingAsked.timezone)}</span>
                <CanMakeIt name={`therapist_training_${survey.id}`} value={training} onChange={setTraining} />
              </>
            ) : (
              <span className="text-muted-foreground">The date isn&apos;t set yet.</span>
            )}
          </div>
          <div className="flex flex-col gap-3">
            <p className="text-muted-foreground">
              The retreat therapist leads an online group with the participants after the retreat. Can you make it for each
              retreat you&apos;re available for?
            </p>
            {survey.retreats
              .filter((x) => eventIds.includes(x.id))
              .map((x) => {
                const group = x.briefings.find((b) => b.key === "post_retreat_group");
                return (
                  <div key={x.id} className="flex flex-col gap-1.5">
                    <span className="font-medium">{x.name}</span>
                    {group ? (
                      <>
                        <span>
                          {group.title}: {formatEventDateRange(group.starts_at, group.ends_at, x.timezone)}
                        </span>
                        <CanMakeIt
                          name={`post_retreat_group_${x.id}`}
                          value={briefingAnswer(x.id, "post_retreat_group")}
                          onChange={(v) => setBriefing(x.id, "post_retreat_group", v)}
                        />
                      </>
                    ) : (
                      <span className="text-muted-foreground">The post-retreat group&apos;s date isn&apos;t set yet.</span>
                    )}
                  </div>
                );
              })}
          </div>
        </fieldset>
      )}

      {asked.length > 0 && (
        <div className="flex flex-col gap-4">
          {leader && (
            <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
              Leadership roles are a big commitment: on top of the retreat itself, there&apos;s extra training, prep work before
              the retreat, and tasks after it.
            </p>
          )}
          {COMMITMENT_GROUPS.map((g) => {
            const items = asked.filter((c) => c.when === g.when);
            if (items.length === 0) return null;
            return (
              <div key={g.when} className="flex flex-col gap-3">
                <p className="text-sm font-semibold">{g.label}</p>
                {items.map((c) => (
                  <fieldset key={c.id} className="flex flex-col gap-1.5 rounded-md border p-3">
                    <legend className="px-1 text-sm font-medium">{c.label}</legend>
                    <p className="whitespace-pre-line text-sm text-muted-foreground">{c.text}</p>
                    <div className="flex gap-4 text-sm">
                      {[
                        { v: true, label: "Yes, I can commit to this" },
                        { v: false, label: "No" },
                      ].map((o) => (
                        <label key={String(o.v)} className="flex items-center gap-2">
                          <input
                            type="radio"
                            name={`commitment_${c.id}`}
                            checked={answers[c.id] === o.v}
                            onChange={() => setAnswers((a) => ({ ...a, [c.id]: o.v }))}
                          />
                          {o.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <fieldset className="flex flex-col gap-4 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">About you</legend>
        <p className="text-sm text-muted-foreground">
          {aboutRequired
            ? "Retreat Lead and Retreat Therapist introduce themselves to the participants, so a bio and a photo are required."
            : "Participants like to know who they'll be with. Add a short bio and a photo, or check the ones you have."}{" "}
          They&apos;re saved on your profile, so you only write them once and can update them any time.
        </p>
        <BioField value={bio} onChange={setBio} therapist={therapist} required={aboutRequired} />
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Your photo{aboutRequired ? "" : " (optional)"}</span>
          {about ? (
            <ProfilePhotoEditor
              userId={about.userId}
              name={about.name}
              initials={about.initials}
              photoUrl={about.photoUrl}
              mode="self"
            />
          ) : (
            <p className="text-sm text-muted-foreground">Volunteers add or replace their photo here.</p>
          )}
        </div>
      </fieldset>

      {profile && !preview && eventIds.length > 0 && (missingCore.length > 0 || askSections.length > 0) && (
        <fieldset className="flex flex-col gap-4 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">Your profile</legend>
          <p className="text-sm text-muted-foreground">
            Everyone on a retreat team gives us what participants do. Just what&apos;s missing from your profile, saved
            there when you send your answers.
          </p>
          {missingCore.length > 0 && (
            <YourDetails
              missing={missingCore}
              values={details}
              onChange={(key, value) => setDetails((prev) => ({ ...prev, [key]: value }))}
              chapters={profile.chapters}
              smsConsent={smsConsent}
              onSmsConsentChange={setSmsConsent}
            />
          )}
          {askSections.map((section) => (
            <RegistrationSectionField
              key={section.id}
              section={section}
              profileFields={savedFields}
              fieldValues={fieldValues}
              onChange={(key, value) => setFieldValues((prev) => ({ ...prev, [key]: value }))}
              editProfileHref="/protected/profile?return_to=%2Fprotected%2Fvolunteer%2Fretreats"
              editing={false}
              onStopEditing={() => {}}
            />
          ))}
        </fieldset>
      )}

      {eventIds.length > 0 && (
        <fieldset className="flex flex-col gap-1.5 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">The retreat roster</legend>
          <p className="text-sm text-muted-foreground">{TEAM_SHARE_TEXT}</p>
          <div className="flex flex-wrap gap-4 text-sm">
            {[
              { v: true, label: "Yes, share my contact info" },
              { v: false, label: "No, thanks" },
            ].map((o) => (
              <label key={String(o.v)} className="flex items-center gap-2">
                <input type="radio" name="share_contact" checked={share === o.v} onChange={() => setShare(o.v)} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="notes">Anything we should know? (optional)</Label>
        <Textarea id="notes" rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving..." : r ? "Update my answers" : "Send my answers"}
        </Button>
        {saved && (
          <span className="text-sm text-muted-foreground">
            {preview
              ? "Preview: that would have been accepted. Nothing was saved."
              : "Thanks, your answers are saved. You can change them until the survey closes."}
          </span>
        )}
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </form>
  );
}

export type MyAssignment = {
  id: number;
  status: "sent" | "confirmed" | "declined";
  role: string;
  leadership: boolean;
  roster_problem: string | null;
  event_name: string;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  region: string | null;
  event_cancelled: boolean;
  /** Merged in by the page (my_contact_sharing). */
  share_contact?: boolean;
};

const TEAM_SHARE_TEXT =
  "After each retreat, participants who choose to get a roster of everyone from their retreat who agreed to share their name, phone and email, so they can stay in touch. Would you like to be on it as part of the team? Participants and team members who were there can also find you under \"Guys from my retreats\" in the member directory.";

/** On or off the roster for one assignment. */
function TeamContactSharing({ assignmentId, initial }: { assignmentId: number; initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-start gap-2">
        <Checkbox
          className="mt-0.5"
          checked={on}
          disabled={busy}
          onCheckedChange={async (v) => {
            const next = v === true;
            setBusy(true);
            setError(null);
            const result = await setAssignmentContactSharingAction(assignmentId, next);
            setBusy(false);
            if (!result.ok) return setError(result.error);
            setOn(next);
          }}
        />
        <span>Share my name, phone and email with the people at this retreat (the retreat roster)</span>
      </label>
      {error && <span className="text-red-500">{error}</span>}
    </div>
  );
}

/** One assignment: confirm (firm) or "I can't commit". */
export function AssignmentCard({ a }: { a: MyAssignment }) {
  const router = useRouter();
  const [understood, setUnderstood] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const respond = async (confirm: boolean) => {
    setBusy(true);
    setError(null);
    const result = await respondToAssignmentAction(a.id, confirm, reason);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.refresh();
  };

  const problem = rosterProblemText(a.roster_problem, "volunteer");
  return (
    <li className="flex flex-col gap-3 rounded-md border p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{a.event_name}</span>
          <span className="text-muted-foreground">
            {retreatDateLabel(a.starts_at, a.ends_at, a.timezone)}
            {a.region ? ` · ${a.region}` : ""}
          </span>
          <span>
            Your role: <span className="font-medium">{a.role}</span>
          </span>
        </div>
        {a.event_cancelled ? (
          <Badge variant="destructive">Retreat cancelled</Badge>
        ) : a.status === "confirmed" ? (
          <Badge>Confirmed</Badge>
        ) : a.status === "declined" ? (
          <Badge variant="outline">You declined</Badge>
        ) : (
          <Badge variant="outline">Waiting for your answer</Badge>
        )}
      </div>

      {a.status === "confirmed" && problem && (
        <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">{problem}</p>
      )}
      {a.status !== "declined" && !a.event_cancelled && a.share_contact !== undefined && (
        <TeamContactSharing assignmentId={a.id} initial={a.share_contact} />
      )}
      {a.status === "confirmed" && a.leadership && (
        <p className="text-muted-foreground">Thank you for taking on a leadership role. We&apos;ll be in touch about the prep work.</p>
      )}

      {a.status === "sent" && !a.event_cancelled && (
        <div className="flex flex-col gap-3">
          <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">{FIRM_COMMITMENT_TEXT}</p>
          {!declining ? (
            <>
              <label className="flex items-start gap-2">
                <Checkbox className="mt-0.5" checked={understood} onCheckedChange={(v) => setUnderstood(v === true)} />
                <span>I understand this is a firm commitment, and I&apos;m fully committed to serving at this retreat.</span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || !understood} onClick={() => respond(true)}>
                  {busy ? "Saving..." : "Confirm (100% firm)"}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setDeclining(true)}>
                  I can&apos;t commit
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`reason_${a.id}`}>Anything you&apos;d like us to know? (optional)</Label>
              <Textarea id={`reason_${a.id}`} rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <Button variant="destructive" disabled={busy} onClick={() => respond(false)}>
                  {busy ? "Saving..." : "Decline this assignment"}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => setDeclining(false)}>
                  Back
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {error && <p className="text-red-500">{error}</p>}
    </li>
  );
}
