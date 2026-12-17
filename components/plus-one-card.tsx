"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { RegistrationFieldInput } from "@/components/registration-fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addGuestAction,
  cancelGuestAction,
  resendGuestWaiverAction,
  updateGuestAction,
} from "@/lib/actions/event-guests";
import {
  EMPTY_GUEST,
  guestInputFromRow,
  guestInputProblem,
  guestSections,
  type EventGuest,
  type GuestInput,
} from "@/lib/event-guests";
import { formatPhoneNumber } from "@/lib/phone";
import { visibleFields } from "@/lib/registration-sections";

/**
 * "Bring a plus-one" on the RSVP page, for someone with a confirmed RSVP at
 * an event that allows it. They give their guest's details and the event's
 * registration answers; the guest gets an emailed link to sign the waiver.
 * No account is made for the guest.
 */
export function PlusOneCard({
  eventId,
  registrationSectionIds,
  guest,
  noSpotLeft,
}: {
  eventId: number;
  registrationSectionIds: string[];
  guest: EventGuest | null;
  /** The event is full, so a new plus-one can't be added. */
  noSpotLeft: boolean;
}) {
  const router = useRouter();
  const sections = guestSections(registrationSectionIds);
  const [mode, setMode] = useState<"view" | "form">("view");
  const [form, setForm] = useState<GuestInput>(guest ? guestInputFromRow(guest) : EMPTY_GUEST);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const setAnswer = (key: string, value: string) =>
    setForm((prev) => ({ ...prev, answers: { ...prev.answers, [key]: value } }));

  const run = async (work: () => Promise<{ ok: boolean; error?: string; emailed?: boolean }>, done: (emailed?: boolean) => void) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await work();
      if (!result.ok) {
        setError(result.error ?? "Something went wrong.");
        return;
      }
      done(result.emailed);
      router.refresh();
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const problem = guestInputProblem(form, sections);
    if (problem) {
      setError(problem);
      return;
    }
    void run(
      () => (guest ? updateGuestAction(guest.id, eventId, form) : addGuestAction(eventId, form)),
      (emailed) => {
        setMode("view");
        if (!guest) {
          setNotice(
            emailed === false
              ? "Your plus-one is in, but the waiver email didn't go out — use Resend waiver link."
              : `Your plus-one is in. We've emailed ${form.email.trim()} a link to sign the waiver.`,
          );
        } else if (emailed === true) {
          setNotice(`Saved. We've emailed a new waiver link to ${form.email.trim()}.`);
        } else {
          setNotice("Saved.");
        }
      },
    );
  };

  const remove = () =>
    run(
      () => (guest ? cancelGuestAction(guest.id) : Promise.resolve({ ok: true })),
      () => {
        setConfirmRemove(false);
        setForm(EMPTY_GUEST);
        setNotice("Your plus-one has been removed. Please let them know.");
      },
    );

  const resend = () =>
    run(
      () => (guest ? resendGuestWaiverAction(guest.id) : Promise.resolve({ ok: true })),
      () => setNotice(`We've emailed ${guest?.email} a new waiver link. Older links no longer work.`),
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{guest ? "Your plus-one" : "Bring a plus-one"}</CardTitle>
        <CardDescription>
          {guest
            ? "They take a spot at the event. They need to sign the waiver before the day."
            : "You can bring one guest. We'll ask for the same details we ask of you, and email them a link to sign the waiver — they don't need an account."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {notice && <p className="text-sm text-green-700 dark:text-green-400">{notice}</p>}

        {mode === "view" && guest && (
          <div className="flex flex-col gap-3 text-sm">
            <div>
              <p className="font-medium">
                {guest.firstName} {guest.lastName}
              </p>
              <p className="text-muted-foreground">
                {guest.email} · {guest.phone}
              </p>
              <p className="text-muted-foreground">
                Emergency contact: {guest.emergencyContact} · {guest.emergencyPhone}
              </p>
            </div>
            <p className={guest.waiverSigned ? "text-green-700 dark:text-green-400" : "text-amber-700 dark:text-amber-400"}>
              {guest.waiverSigned
                ? `Waiver signed on ${guest.waiverSignedOn}.`
                : "Waiver not signed yet — the link is in their email."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setForm(guestInputFromRow(guest)); setMode("form"); setError(null); }}>
                Edit details
              </Button>
              {!guest.waiverSigned && (
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={resend}>
                  Resend waiver link
                </Button>
              )}
              {confirmRemove ? (
                <>
                  <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={remove}>
                    Yes, remove them
                  </Button>
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmRemove(false)}>
                    Keep
                  </Button>
                </>
              ) : (
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmRemove(true)}>
                  Remove plus-one
                </Button>
              )}
            </div>
          </div>
        )}

        {mode === "view" && !guest &&
          (noSpotLeft ? (
            <p className="text-sm text-muted-foreground">The event is full, so there&apos;s no spot for a plus-one right now.</p>
          ) : (
            <Button type="button" variant="outline" className="w-fit" onClick={() => { setMode("form"); setError(null); }}>
              Add a plus-one
            </Button>
          ))}

        {mode === "form" && (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label htmlFor="guest_first_name">First name</Label>
                <Input id="guest_first_name" required maxLength={100} value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="guest_last_name">Last name</Label>
                <Input id="guest_last_name" required maxLength={100} value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="guest_email">Email</Label>
                <Input id="guest_email" type="email" required maxLength={254} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="guest_phone">Phone</Label>
                <Input
                  id="guest_phone"
                  type="tel"
                  inputMode="numeric"
                  maxLength={14}
                  placeholder="(303) 555-0100"
                  required
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: formatPhoneNumber(e.target.value) })}
                />
              </div>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">The waiver link goes to their email, so use their own address.</p>

            {sections.map((section) => (
              <fieldset key={section.id} className="grid gap-3 rounded-md border p-3">
                <legend className="px-1 text-sm font-medium">{section.title}</legend>
                <div className={section.layout === "stack" ? "grid gap-4" : "grid grid-cols-2 gap-4"}>
                  {visibleFields(section, form.answers).map((field) => (
                    <RegistrationFieldInput
                      key={field.key}
                      idPrefix="guest_"
                      field={field}
                      value={form.answers[field.key] ?? ""}
                      onChange={setAnswer}
                    />
                  ))}
                </div>
              </fieldset>
            ))}

            {error && <p className="text-sm text-red-500">{error}</p>}
            <div className="flex gap-2">
              <Button type="submit" disabled={busy}>
                {busy ? "Saving…" : guest ? "Save changes" : "Add plus-one"}
              </Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => { setMode("view"); setError(null); }}>
                Cancel
              </Button>
            </div>
          </form>
        )}

        {mode === "view" && error && <p className="text-sm text-red-500">{error}</p>}
      </CardContent>
    </Card>
  );
}
