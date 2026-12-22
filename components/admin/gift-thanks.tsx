"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { saveGiftRecipientAction, setGiftThanksAction } from "@/lib/actions/retreat-gifts";
import { THANKS_METHOD_LABELS, THANKS_METHODS, type ThanksMethod } from "@/lib/retreat-gifts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

/** One tap per way of thanking someone, with an optional note. */
export function GiftThanksButtons({ registrationId, paymentRound, name }: { registrationId: number; paymentRound: number; name: string }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<ThanksMethod | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mark = async (method: ThanksMethod) => {
    setBusy(method);
    setError(null);
    const result = await setGiftThanksAction(registrationId, paymentRound, method, note);
    setBusy(null);
    if (!result.ok) return setError(result.error);
    router.refresh();
  };
  return (
    <div className="flex flex-col gap-2">
      <Input
        aria-label={`Note about thanking ${name}`}
        placeholder="Note (optional), then tap how you thanked them"
        maxLength={1000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div role="group" aria-label={`How you thanked ${name}`} className="flex flex-wrap gap-2">
        {THANKS_METHODS.map((method) => (
          <Button
            key={method}
            type="button"
            size="sm"
            variant={method === "not_needed" ? "ghost" : "outline"}
            disabled={busy !== null}
            onClick={() => mark(method)}
          >
            {busy === method ? "Saving..." : THANKS_METHOD_LABELS[method].button}
          </Button>
        ))}
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}

/** Puts someone back on the to-thank list. */
export function GiftThanksUndo({ registrationId, paymentRound }: { registrationId: number; paymentRound: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    setBusy(true);
    setError(null);
    const result = await setGiftThanksAction(registrationId, paymentRound, null);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    router.refresh();
  };
  return (
    <>
      <button type="button" disabled={busy} onClick={undo} className="font-medium underline-offset-4 hover:underline disabled:opacity-50">
        {busy ? "Saving..." : "Undo"}
      </button>
      {error && <span className="text-red-500">{error}</span>}
    </>
  );
}

/** Which admin gets the daily email. */
export function GiftRecipientForm({ admins, current }: { admins: { id: string; name: string }[]; current: string }) {
  const router = useRouter();
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMessage(null);
        const result = await saveGiftRecipientAction(value);
        setBusy(false);
        setMessage(result.ok ? { ok: true, text: "Saved." } : { ok: false, text: result.error });
        if (result.ok) router.refresh();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="gift_recipient">Send the daily email to</Label>
        <Select id="gift_recipient" value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">Nobody (off)</option>
          {admins.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Saving..." : "Save"}
      </Button>
      {message && <span className={message.ok ? "text-muted-foreground" : "text-red-500"}>{message.text}</span>}
    </form>
  );
}
