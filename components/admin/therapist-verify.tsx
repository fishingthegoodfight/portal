"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { adminInviteTherapistAction, cancelInviteAction, setLicenseExpiriesAction, verifyDecideAction } from "@/lib/actions/therapist-verify";
import type { TherapistOnboardingStatus } from "@/lib/therapy-support";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** Verify, send back with a note, or make inactive. The therapist is
 * emailed (and verifying moves on any member waiting on them). */
export function VerifyDecisionPanel({ therapistId, status }: { therapistId: number; status: TherapistOnboardingStatus }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [mode, setMode] = useState<null | "needs_changes" | "inactive">(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const decide = async (decision: "verify" | "needs_changes" | "inactive") => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await verifyDecideAction(therapistId, decision, note);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setNotice(
      decision === "verify"
        ? "Verified. They've been emailed."
        : decision === "needs_changes"
          ? "Sent back. They've been emailed your note."
          : "Made inactive. They're out of the directory, and no new FTGF clients can choose them.",
    );
    setMode(null);
    setNote("");
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-3 text-sm">
      {mode ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="verify_note">
            {mode === "needs_changes" ? "What needs changing? (they'll see this)" : "Why? (optional, they'll see this)"}
          </Label>
          <Textarea id="verify_note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <Button type="button" size="sm" variant={mode === "inactive" ? "destructive" : "default"} disabled={busy} onClick={() => void decide(mode)}>
              {busy ? "Saving..." : mode === "needs_changes" ? "Send it back" : "Make inactive"}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {status !== "verified" && (
            <Button type="button" size="sm" disabled={busy} onClick={() => void decide("verify")}>
              {busy ? "Saving..." : "License checked: verify"}
            </Button>
          )}
          {status !== "needs_changes" && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode("needs_changes")}>
              Send back with a note…
            </Button>
          )}
          {status !== "inactive" && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setMode("inactive")}>
              Make inactive…
            </Button>
          )}
        </div>
      )}
      {error && <p className="text-red-500">{error}</p>}
      {notice && <p className="text-green-700 dark:text-green-400">{notice}</p>}
    </div>
  );
}

/** Each license's expiry date as the state's lookup shows it. Saving is
 * FTGF's license check (verifying needs every date; for a verified
 * therapist it's the yearly check). */
export function LicenseCheckForm({
  therapistId,
  licenses,
}: {
  therapistId: number;
  licenses: { state: string; type: string; number: string; expires_on: string | null }[];
}) {
  const router = useRouter();
  const [dates, setDates] = useState(licenses.map((l) => l.expires_on ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <span className="font-medium">License check</span>
      <p className="text-muted-foreground">
        Look each license up on the state&apos;s site, and enter the expiry date it shows. Saving records today as
        FTGF&apos;s check.
      </p>
      <div className="flex flex-wrap gap-3">
        {licenses.map((l, i) => (
          <div key={i} className="grid gap-1.5">
            <Label htmlFor={`chk_exp_${i}`}>
              {l.type} {l.state} expires
            </Label>
            <Input
              id={`chk_exp_${i}`}
              type="date"
              className="w-44"
              value={dates[i]}
              onChange={(e) => setDates((prev) => prev.map((d, j) => (j === i ? e.target.value : d)))}
            />
          </div>
        ))}
      </div>
      <div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || dates.some((d) => !d)}
          onClick={async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            const result = await setLicenseExpiriesAction(therapistId, dates);
            setBusy(false);
            if (!result.ok) return setError(result.error);
            setNotice("Saved as today's license check.");
            router.refresh();
          }}
        >
          {busy ? "Saving..." : "Checked on the state's site: save"}
        </Button>
      </div>
      {error && <p className="text-red-500">{error}</p>}
      {notice && <p className="text-green-700 dark:text-green-400">{notice}</p>}
    </div>
  );
}

/** FTGF's own invite: a name and an email. */
export function AdminInviteForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        setNotice(null);
        const result = await adminInviteTherapistAction(name, email);
        setBusy(false);
        if (!result.ok) return setError(result.error);
        setNotice(`Invite sent to ${email.trim()}.`);
        setName("");
        setEmail("");
        router.refresh();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="inv_name">Name</Label>
          <Input id="inv_name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="inv_email">Email</Label>
          <Input id="inv_email" type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {notice && <p className="text-sm text-green-700 dark:text-green-400">{notice}</p>}
      <div>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Sending..." : "Send invite"}
        </Button>
      </div>
    </form>
  );
}

/** One click: invite a retreat therapist (their account already exists). */
export function InviteOneButton({ name, email, again }: { name: string; email: string; again: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (done) return <span className="text-sm text-green-700 dark:text-green-400">Sent</span>;
  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const result = await adminInviteTherapistAction(name, email);
          setBusy(false);
          if (!result.ok) return setError(result.error);
          setDone(true);
          router.refresh();
        }}
      >
        {busy ? "Sending..." : again ? "Invite again" : "Invite"}
      </Button>
      {error && <span className="text-xs text-red-500">{error}</span>}
    </span>
  );
}

/** Cancel one of FTGF's unclaimed invites. */
export function CancelInviteButton({ inviteId }: { inviteId: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const result = await cancelInviteAction(inviteId);
          setBusy(false);
          if (!result.ok) return setError(result.error);
          router.refresh();
        }}
      >
        Cancel
      </Button>
      {error && <span className="text-xs text-red-500">{error}</span>}
    </span>
  );
}
