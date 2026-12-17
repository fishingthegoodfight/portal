"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { EMPTY_WAIVER_SIGN, WaiverSigning, waiverNeedsInput } from "@/components/waiver-signing";
import { signGuestWaiverAction } from "@/lib/actions/event-guests";
import type { WaiverInfo } from "@/lib/waivers";

/** The plus-one's waiver: read, agree, type their name, sign. */
export function GuestWaiverForm({
  token,
  waiver,
  guestName,
}: {
  token: string;
  waiver: WaiverInfo;
  guestName: string;
}) {
  const router = useRouter();
  const [sign, setSign] = useState({ ...EMPTY_WAIVER_SIGN, name: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (waiver.status === "signed") {
    return (
      <p className="text-sm text-green-700 dark:text-green-400">
        Your waiver is signed ({waiver.label.toLowerCase()}). You&apos;re all set — see you there!
      </p>
    );
  }

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await signGuestWaiverAction(token, sign.name, sign.agreed);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.refresh();
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <WaiverSigning info={waiver} value={sign} onChange={setSign} idPrefix="guest" />
      {waiver.status === "unsigned" && (
        <p className="text-xs text-muted-foreground">Sign with your own full name ({guestName}).</p>
      )}
      {error && <p className="text-sm text-red-500">{error}</p>}
      {waiver.status === "unsigned" && (
        <Button type="submit" className="w-fit" disabled={busy || waiverNeedsInput(waiver, sign)}>
          {busy ? "Signing…" : "Sign the waiver"}
        </Button>
      )}
    </form>
  );
}
