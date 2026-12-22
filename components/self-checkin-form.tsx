"use client";

import { useMemo, useState } from "react";

import {
  selfCheckinAction,
  selfCheckinLookupAction,
  type SelfCheckinLookupResult,
} from "@/lib/actions/self-checkin";
import { RegistrationSectionField } from "@/components/registration-section-field";
import { EMPTY_WAIVER_SIGN, WaiverSigning, waiverNeedsInput, type WaiverSignState } from "@/components/waiver-signing";
import { EmergencyContactFields } from "@/components/emergency-contact-fields";
import { HomeChapterField } from "@/components/chapter-select";
import { RevealPanel } from "@/components/reveal-panel";
import { EmailTypoHint } from "@/components/email-typo-hint";
import { Button } from "@/components/ui/button";
import { NEWSLETTER_NOTICE } from "@/lib/newsletter";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isEmailAddress } from "@/lib/profile-email";
import { formatPhoneNumber } from "@/lib/phone";
import { activeChapters, type Chapter } from "@/lib/chapters";
import type { CoreProfileKey } from "@/lib/core-profile";
import {
  firstIncompleteSection,
  incompleteSectionMessage,
  secondContactProblem,
  sectionsForEvent,
} from "@/lib/registration-sections";

type Lookup = Extract<SelfCheckinLookupResult, { ok: true }>;

type Details = {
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
};

const EMPTY_DETAILS: Details = {
  firstName: "",
  lastName: "",
  phone: "",
  emergencyContactName: "",
  emergencyContactPhone: "",
  emergencyContactRelationship: "",
  emergencyContact2Name: "",
  emergencyContact2Phone: "",
  emergencyContact2Relationship: "",
  chapter: "",
};

/**
 * The walk-up's own check-in form, on their phone (app/check-in/[token]):
 * their email first, then only what isn't on file, then the waiver, then
 * done — with "Check in someone else" for a family sharing one phone. The
 * same rules as the lead's Add walk-up; anything needing a lead's call (a
 * full event, a volunteer here) sends them to the check-in table.
 */
export function SelfCheckinForm({
  token,
  eventName,
  eventChapter,
  registrationSectionIds,
  chapters,
  onCheckedIn,
}: {
  token: string;
  eventName: string;
  /** The event's chapter: the home chapter starts there. */
  eventChapter: string | null;
  registrationSectionIds: string[];
  chapters: Chapter[];
  /** Called after each check-in: a volunteer's check-in page refreshes its
   * guest list (app/protected/volunteer/check-in). */
  onCheckedIn?: () => void;
}) {
  const startingChapter = activeChapters(chapters).some((c) => c.name === eventChapter) ? (eventChapter ?? "") : "";
  const [email, setEmail] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [details, setDetails] = useState<Details>({ ...EMPTY_DETAILS, chapter: startingChapter });
  const [showSecondContact, setShowSecondContact] = useState(false);
  const [sectionValues, setSectionValues] = useState<Record<string, string>>({});
  const [sign, setSign] = useState<WaiverSignState>(EMPTY_WAIVER_SIGN);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Done: who was checked in, and whether they already were.
  const [done, setDone] = useState<{ name: string; already: boolean } | null>(null);

  const eventSections = useMemo(
    () => sectionsForEvent(registrationSectionIds).filter((s) => !s.alwaysRequired && s.kind !== "waiver"),
    [registrationSectionIds],
  );
  const askedSections = lookup ? eventSections.filter((s) => lookup.askSections.includes(s.id)) : [];
  const asks = (field: CoreProfileKey) => lookup?.askCore.includes(field) ?? false;

  const reset = () => {
    setEmail("");
    setLookup(null);
    setDetails({ ...EMPTY_DETAILS, chapter: startingChapter });
    setShowSecondContact(false);
    setSectionValues({});
    setSign(EMPTY_WAIVER_SIGN);
    setError(null);
    setDone(null);
  };

  const changeEmail = (next: string) => {
    setEmail(next);
    // A different email is a different person: start over.
    if (lookup) {
      setLookup(null);
      setSectionValues({});
      setSign(EMPTY_WAIVER_SIGN);
    }
    setError(null);
  };

  const field = (key: keyof Details) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setDetails((prev) => ({ ...prev, [key]: e.target.value }));
  const phoneField =
    (key: "phone" | "emergencyContactPhone" | "emergencyContact2Phone") => (e: React.ChangeEvent<HTMLInputElement>) =>
      setDetails((prev) => ({ ...prev, [key]: formatPhoneNumber(e.target.value) }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!lookup) {
      if (!isEmailAddress(email)) {
        setError("Enter your email address.");
        return;
      }
      setBusy(true);
      const result = await selfCheckinLookupAction(token, email);
      setBusy(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.alreadyCheckedIn) {
        setDone({ name: "", already: true });
        return;
      }
      setLookup(result);
      return;
    }

    const secondContactError = secondContactProblem(details.emergencyContact2Name, details.emergencyContact2Phone);
    if (secondContactError) {
      setError(secondContactError);
      return;
    }
    const incomplete = firstIncompleteSection(askedSections, sectionValues);
    if (incomplete) {
      setError(incompleteSectionMessage(incomplete, sectionValues, " above."));
      return;
    }
    if (waiverNeedsInput(lookup.waiver, sign)) {
      setError(
        lookup.waiver.status === "unavailable"
          ? lookup.waiver.message
          : "Read the waiver, tick the box, and type your full name to sign.",
      );
      return;
    }

    setBusy(true);
    const result = await selfCheckinAction(token, {
      email,
      ...details,
      sections: sectionValues,
      waiverName: sign.name,
      waiverAgreed: sign.agreed,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setDone({ name: details.firstName.trim(), already: false });
    onCheckedIn?.();
  };

  if (done) {
    return (
      <div className="flex flex-col items-center gap-4 py-6 text-center">
        <p className="text-5xl" aria-hidden>
          ✓
        </p>
        <p className="text-xl font-semibold">
          {done.already
            ? "You're already checked in."
            : `You're checked in${done.name ? `, ${done.name}` : ""}!`}
        </p>
        <p className="text-sm text-muted-foreground">Enjoy {eventName}.</p>
        <Button type="button" variant="outline" className="h-11" onClick={reset}>
          Check in someone else
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-2">
        <Label htmlFor="self_email">Your email</Label>
        <Input
          id="self_email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoFocus
          required
          value={email}
          onChange={(e) => changeEmail(e.target.value)}
        />
        {isEmailAddress(email) && <EmailTypoHint email={email} onUse={changeEmail} />}
        {!lookup && (
          <p className="text-xs text-muted-foreground">
            If you&apos;ve been to one of our events before, use the same email and we&apos;ll skip what we already
            have.
          </p>
        )}
      </div>

      {lookup?.known && (
        <p className="rounded-md border bg-muted/50 p-3 text-sm">
          Welcome back!{" "}
          {lookup.askCore.length > 0 || askedSections.length > 0 || lookup.waiver.status === "unsigned"
            ? "Just a few things we don't have yet."
            : "We have everything we need."}
        </p>
      )}

      {(asks("first_name") || asks("last_name")) && (
        <div className="grid grid-cols-2 gap-4">
          {asks("first_name") && (
            <div className="grid gap-2">
              <Label htmlFor="self_first_name">First name</Label>
              <Input
                id="self_first_name"
                required
                autoComplete="given-name"
                value={details.firstName}
                onChange={field("firstName")}
              />
            </div>
          )}
          {asks("last_name") && (
            <div className="grid gap-2">
              <Label htmlFor="self_last_name">Last name</Label>
              <Input
                id="self_last_name"
                required
                autoComplete="family-name"
                value={details.lastName}
                onChange={field("lastName")}
              />
            </div>
          )}
        </div>
      )}
      {asks("phone") && (
        <div className="grid gap-2">
          <Label htmlFor="self_phone">Phone</Label>
          <Input
            id="self_phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel"
            placeholder="(303) 555-0100"
            maxLength={14}
            required
            value={details.phone}
            onChange={phoneField("phone")}
          />
        </div>
      )}
      {(asks("emergency_contact") || asks("emergency_phone")) && (
        <EmergencyContactFields
          title="Emergency contact"
          idPrefix="self_ec1"
          required
          relationshipOptional
          name={details.emergencyContactName}
          phone={details.emergencyContactPhone}
          relationship={details.emergencyContactRelationship}
          onName={field("emergencyContactName")}
          onPhone={phoneField("emergencyContactPhone")}
          onRelationship={field("emergencyContactRelationship")}
        />
      )}
      {lookup && !lookup.known && !showSecondContact && (
        <button
          type="button"
          className="w-fit text-sm underline underline-offset-4"
          onClick={() => setShowSecondContact(true)}
        >
          + Add a second emergency contact
        </button>
      )}
      {lookup && !lookup.known && showSecondContact && (
        <EmergencyContactFields
          title="Second emergency contact (optional)"
          idPrefix="self_ec2"
          name={details.emergencyContact2Name}
          phone={details.emergencyContact2Phone}
          relationship={details.emergencyContact2Relationship}
          onName={field("emergencyContact2Name")}
          onPhone={phoneField("emergencyContact2Phone")}
          onRelationship={field("emergencyContact2Relationship")}
        />
      )}
      {asks("chapter") && (
        <HomeChapterField
          idPrefix="self"
          value={details.chapter}
          onChange={(value) => setDetails((prev) => ({ ...prev, chapter: value }))}
          required
          chapters={chapters}
        />
      )}
      {askedSections.map((section) => (
        <RegistrationSectionField
          key={section.id}
          section={section}
          profileFields={{}}
          fieldValues={sectionValues}
          onChange={(key, value) => setSectionValues((prev) => ({ ...prev, [key]: value }))}
          requiredNote="Required."
        />
      ))}
      {lookup && (
        <div className="grid gap-1 rounded-md border p-3">
          <span className="text-sm font-medium">Liability waiver</span>
          <WaiverSigning info={lookup.waiver} value={sign} onChange={setSign} idPrefix="self" />
        </div>
      )}

      {lookup && !lookup.known && (
        <p className="text-sm">
          Checking in as <span className="font-semibold">{email.trim()}</span>. Make sure it&apos;s right:
          it&apos;s how you&apos;ll get into your account.
        </p>
      )}
      {lookup && !lookup.known && <p className="text-xs text-muted-foreground">{NEWSLETTER_NOTICE}</p>}

      {error && (
        <RevealPanel role="alert" revealKey={error} className="text-sm text-red-500">
          {error}
        </RevealPanel>
      )}

      <Button type="submit" className="h-12 text-base" disabled={busy}>
        {busy ? (lookup ? "Checking in..." : "Looking you up...") : lookup ? "Check in" : "Continue"}
      </Button>
    </form>
  );
}
