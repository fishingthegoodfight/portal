"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import type { RosterGuest } from "@/lib/admin/roster";
import { cancelGuestAction, resendGuestWaiverAction, setGuestCheckedInAction } from "@/lib/actions/event-guests";
import { rosterAnswerSections, rosterSectionAnswer } from "@/lib/registration-sections";

/**
 * Plus-ones on the event roster: who brought them, contact and emergency
 * details, the event's answers, waiver status (signed from their emailed
 * link), check-in, and Resend link / Remove. A guest has no account, so
 * none of the person tools apply.
 */
export function EventGuestsRoster({
  guests,
  registrationSectionIds,
  allowPlusOne,
}: {
  guests: RosterGuest[];
  registrationSectionIds: string[];
  allowPlusOne: boolean;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [message, setMessage] = useState<{ id: number; text: string; error: boolean } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<number | null>(null);
  const sections = rosterAnswerSections(registrationSectionIds);

  if (guests.length === 0 && !allowPlusOne) return null;

  const run = async (id: number, work: () => Promise<{ ok: boolean; error?: string }>, success?: string) => {
    setBusyId(id);
    setMessage(null);
    try {
      const result = await work();
      if (!result.ok) setMessage({ id, text: result.error ?? "Something went wrong.", error: true });
      else {
        if (success) setMessage({ id, text: success, error: false });
        router.refresh();
      }
    } catch {
      setMessage({ id, text: "Couldn't reach the server. Try again.", error: true });
    } finally {
      setBusyId(null);
      setConfirmRemove(null);
    }
  };

  const unsigned = guests.filter((g) => !g.waiverSigned).length;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Plus-ones ({guests.length})</CardTitle>
        <CardDescription>
          Guests members are bringing. No accounts — they sign the waiver from an emailed link.
          {unsigned > 0 ? ` ${unsigned} still ${unsigned === 1 ? "needs" : "need"} to sign.` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {guests.length === 0 && <p className="text-sm text-muted-foreground">No plus-ones yet.</p>}
        {guests.map((g) => (
          <div key={g.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="font-medium">
                  {g.firstName} {g.lastName}{" "}
                  <span className="font-normal text-muted-foreground">· guest of {g.hostName}</span>
                </p>
                <p className="text-muted-foreground">
                  <a href={`mailto:${g.email}`} className="underline underline-offset-2">
                    {g.email}
                  </a>{" "}
                  · <a href={`tel:${g.phone}`}>{g.phone}</a>
                </p>
                <p className="text-muted-foreground">
                  Emergency: {g.emergencyContact} · {g.emergencyPhone}
                </p>
                {sections.map((section) => (
                  <p key={section.id} className="text-muted-foreground">
                    {section.title}: {rosterSectionAnswer(section, g.answers) ?? "not answered"}
                  </p>
                ))}
                <p className={g.waiverSigned ? "text-green-700 dark:text-green-400" : "font-medium text-amber-700 dark:text-amber-400"}>
                  {g.waiverSigned ? `Waiver signed ${g.waiverSignedOn}` : "Waiver NOT signed"}
                </p>
              </div>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={g.checkedInAt != null}
                  disabled={busyId === g.id}
                  onCheckedChange={(c) => run(g.id, () => setGuestCheckedInAction(g.id, c === true))}
                />
                Checked in
              </label>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {!g.waiverSigned && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyId === g.id}
                  onClick={() => run(g.id, () => resendGuestWaiverAction(g.id), `Sent a new waiver link to ${g.email}.`)}
                >
                  Resend waiver link
                </Button>
              )}
              {confirmRemove === g.id ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busyId === g.id}
                    onClick={() => run(g.id, () => cancelGuestAction(g.id))}
                  >
                    Yes, remove
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmRemove(null)}>
                    Keep
                  </Button>
                </>
              ) : (
                <Button type="button" size="sm" variant="ghost" disabled={busyId === g.id} onClick={() => setConfirmRemove(g.id)}>
                  Remove
                </Button>
              )}
            </div>
            {message?.id === g.id && (
              <p className={message.error ? "text-red-500" : "text-green-700 dark:text-green-400"}>{message.text}</p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
