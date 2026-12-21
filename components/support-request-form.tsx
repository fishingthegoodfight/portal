"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import {
  chooseTherapistAction,
  inviteTherapistAction,
  requestSupportRenewalAction,
  resendInviteAction,
  resignReleaseAction,
  submitDetailsAction,
  submitPartnerRequestAction,
  withdrawReleaseAction,
  withdrawRequestAction,
} from "@/lib/actions/therapy-support";
import {
  CONTACT_LABELS,
  formatCents,
  FTGF_MAX_CENTS,
  ftgfShareCents,
  INSURANCE_LABELS,
  parseDollarsToCents,
  PARTICIPANT_SHARE_DOLLARS,
  PARTNER_NAME,
  SESSION_FEE_CENTS,
  type ContactPreference,
  type InsuranceAnswer,
  type PartnerRequestInput,
  type ScholarshipDetailsInput,
} from "@/lib/therapy-support";
import { currentRelease } from "@/lib/therapy-terms";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const NOTE_LABEL = "Anything you'd like us to know? (optional)";
const NOTE_HINT = "No need to share why you're looking for support. Only our small support team sees this.";

/** One choice in a radio group, styled as a bordered option. */
function Choice({
  name,
  value,
  checked,
  onChange,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm",
        checked && "border-foreground bg-accent",
      )}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={() => onChange(value)} />
      {children}
    </label>
  );
}

function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, after?: () => void) => {
    setBusy(true);
    setError(null);
    const result = await fn();
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    after?.();
    router.refresh();
    return true;
  };
  return { busy, error, run };
}

/** Free intern sessions with the Colorado partner: how to reach him, when
 * he's free, and an optional note. */
export function PartnerRequestForm() {
  const [input, setInput] = useState<PartnerRequestInput>({ contactPreference: "", availability: "", note: "" });
  const { busy, error, run } = useSubmit();
  const set = <K extends keyof PartnerRequestInput>(key: K, value: PartnerRequestInput[K]) =>
    setInput((prev) => ({ ...prev, [key]: value }));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => submitPartnerRequestAction(input));
      }}
      className="flex flex-col gap-4"
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">How would you like us to contact you?</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(CONTACT_LABELS) as ContactPreference[]).map((value) => (
            <Choice key={value} name="contact_preference" value={value} checked={input.contactPreference === value} onChange={() => set("contactPreference", value)}>
              {CONTACT_LABELS[value]}
            </Choice>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-2">
        <Label htmlFor="availability">When are you usually available?</Label>
        <Textarea
          id="availability"
          rows={2}
          maxLength={500}
          placeholder="e.g. weekday evenings, Saturday mornings"
          value={input.availability}
          onChange={(e) => set("availability", e.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="partner_note">{NOTE_LABEL}</Label>
        <Textarea id="partner_note" rows={3} maxLength={2000} value={input.note} onChange={(e) => set("note", e.target.value)} />
        <p className="text-xs text-muted-foreground">{NOTE_HINT}</p>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div>
        <Button type="submit" disabled={busy}>
          {busy ? "Sending..." : `Ask for sessions with ${PARTNER_NAME}`}
        </Button>
      </div>
    </form>
  );
}

/**
 * Invite his own therapist: their name and email, and what they'll get.
 * With requestId, for a renewal waiting on a therapist who never joined.
 */
export function InviteTherapistForm({
  requestId,
  initialName = "",
  initialEmail = "",
  myName,
}: {
  requestId?: number;
  initialName?: string;
  initialEmail?: string;
  /** "Mike M.", as the invite will say. */
  myName: string;
}) {
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail);
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setNotice(null);
        void run(
          async () => {
            const result = await inviteTherapistAction({ name, email, requestId });
            if (result.ok) {
              setNotice(
                result.linked
                  ? "They're already in our network, so we've linked them to your request."
                  : `We've emailed ${name.trim()} an invite.`,
              );
            }
            return result;
          },
        );
      }}
      className="flex flex-col gap-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`inv_name_${requestId ?? "new"}`}>Your therapist&apos;s name</Label>
          <Input id={`inv_name_${requestId ?? "new"}`} required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`inv_email_${requestId ?? "new"}`}>Their email</Label>
          <Input id={`inv_email_${requestId ?? "new"}`} type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        We&apos;ll email them from FTGF saying that {myName} would like FTGF to help pay for his sessions with them,
        how the scholarship works, and a link to join. We don&apos;t share anything else about you.
      </p>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {notice && <p className="text-sm text-green-700 dark:text-green-400">{notice}</p>}
      <div>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Sending..." : "Send the invite"}
        </Button>
      </div>
    </form>
  );
}

/** Choose a listed therapist (who takes FTGF clients) for the scholarship. */
export function ChooseTherapistButton({ therapistId, name }: { therapistId: number; name: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useSubmit();
  if (!confirming) {
    return (
      <Button type="button" size="sm" onClick={() => setConfirming(true)}>
        Choose for my scholarship
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <p>
        Choose {name}? Before you do, make sure you&apos;ve talked with them, or booked a first session: they&apos;ll be
        asked to confirm you&apos;re their client.
      </p>
      {error && <p className="text-red-500">{error}</p>}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => void run(() => chooseTherapistAction(therapistId), () => router.push("/protected/support"))}
        >
          {busy ? "Saving..." : "Yes, choose them"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Step 2, his part: what he can pay per session (at least $20, or less
 * with a reason), insurance, the release, and an optional note.
 */
export function ScholarshipDetailsForm({ requestId, therapistName }: { requestId: number; therapistName: string }) {
  const [input, setInput] = useState<ScholarshipDetailsInput>({
    // Blank, so no amount is suggested: he says what he's able to pay.
    contribution: "",
    contributionNote: "",
    hasInsurance: "",
    releaseName: "",
    note: "",
  });
  const [released, setReleased] = useState(false);
  const { busy, error, run } = useSubmit();
  const set = <K extends keyof ScholarshipDetailsInput>(key: K, value: ScholarshipDetailsInput[K]) =>
    setInput((prev) => ({ ...prev, [key]: value }));

  const cents = parseDollarsToCents(input.contribution);
  const under = cents !== null && cents < PARTICIPANT_SHARE_DOLLARS * 100;
  const ftgf = cents !== null ? ftgfShareCents(SESSION_FEE_CENTS, cents) : null;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(() => submitDetailsAction(requestId, input));
      }}
      className="flex flex-col gap-4"
    >
      <div className="grid gap-2">
        <Label htmlFor={`contribution_${requestId}`}>What can you pay {therapistName} per session? ($)</Label>
        <Input
          id={`contribution_${requestId}`}
          inputMode="decimal"
          className="w-32"
          value={input.contribution}
          onChange={(e) => set("contribution", e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          The session fee is {formatCents(SESSION_FEE_CENTS)}. Please put in as much as you&apos;re able, with a minimum
          of ${PARTICIPANT_SHARE_DOLLARS}. FTGF pays the rest (up to {formatCents(FTGF_MAX_CENTS)}), and whatever you can
          put in lets us help more men.
          {ftgf !== null && cents !== null && cents > 0 && ` At ${formatCents(cents)}, FTGF would pay ${formatCents(ftgf)} a session.`}
        </p>
      </div>
      {under && (
        <div className="grid gap-2">
          <Label htmlFor={`contribution_note_${requestId}`}>
            If ${PARTICIPANT_SHARE_DOLLARS} a session isn&apos;t possible right now, that&apos;s OK. A few words on why?
          </Label>
          <Textarea
            id={`contribution_note_${requestId}`}
            rows={2}
            maxLength={500}
            value={input.contributionNote}
            onChange={(e) => set("contributionNote", e.target.value)}
          />
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">Do you have insurance that could cover part of the cost?</legend>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(INSURANCE_LABELS) as InsuranceAnswer[]).map((value) => (
            <Choice key={value} name={`insurance_${requestId}`} value={value} checked={input.hasInsurance === value} onChange={() => set("hasInsurance", value)}>
              {INSURANCE_LABELS[value]}
            </Choice>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          If you have insurance, please use it where you can. We can help with your copay or deductible the same way,
          except for sessions billed to Medicare or Medicaid.
        </p>
      </fieldset>

      <div className="flex flex-col gap-2 rounded-md border p-3">
        <span className="text-sm font-medium">Release</span>
        <p className="text-sm">{currentRelease(therapistName)}</p>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox className="mt-0.5" checked={released} onCheckedChange={(c) => setReleased(c === true)} />
          <span>I agree</span>
        </label>
        {released && (
          <div className="grid gap-1.5">
            <Label htmlFor={`release_${requestId}`}>Type your full name to sign</Label>
            <Input id={`release_${requestId}`} maxLength={200} value={input.releaseName} onChange={(e) => set("releaseName", e.target.value)} />
          </div>
        )}
      </div>

      <div className="grid gap-2">
        <Label htmlFor={`note_${requestId}`}>{NOTE_LABEL}</Label>
        <Textarea id={`note_${requestId}`} rows={3} maxLength={2000} value={input.note} onChange={(e) => set("note", e.target.value)} />
        <p className="text-xs text-muted-foreground">{NOTE_HINT}</p>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div>
        <Button type="submit" disabled={busy || !released}>
          {busy ? "Sending..." : "Send"}
        </Button>
      </div>
    </form>
  );
}

/** Send his invite again. */
export function ResendInviteButton({ requestId }: { requestId: number }) {
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useSubmit();
  if (sent) return <p className="text-sm text-green-700 dark:text-green-400">Sent again.</p>;
  return (
    <div className="flex flex-col gap-1">
      <div>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(() => resendInviteAction(requestId), () => setSent(true))}>
          {busy ? "Sending..." : "Send it again"}
        </Button>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}

/** Cancel a request that isn't approved yet. */
export function WithdrawRequestButton({ requestId }: { requestId: number }) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useSubmit();
  if (!confirming) {
    return (
      <div>
        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          Cancel this request
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <p>Cancel this request? You can start a new one any time, with this therapist or another.</p>
      {error && <p className="text-red-500">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void run(() => withdrawRequestAction(requestId))}>
          {busy ? "Saving..." : "Yes, cancel it"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
          Keep it
        </Button>
      </div>
    </div>
  );
}

/** Sign the current release again: it's ending, it ended, or he withdrew it. */
export function ResignReleaseForm({ requestId, therapistName }: { requestId: number; therapistName: string }) {
  const [agreed, setAgreed] = useState(false);
  const [name, setName] = useState("");
  const { busy, error, run } = useSubmit();
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <span className="font-medium">Release</span>
      <p>{currentRelease(therapistName)}</p>
      <label className="flex items-start gap-2">
        <Checkbox className="mt-0.5" checked={agreed} onCheckedChange={(c) => setAgreed(c === true)} />
        <span>I agree</span>
      </label>
      {agreed && (
        <div className="grid gap-1.5">
          <Label htmlFor={`resign_${requestId}`}>Type your full name to sign</Label>
          <Input id={`resign_${requestId}`} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      )}
      {error && <p className="text-red-500">{error}</p>}
      <div>
        <Button type="button" size="sm" disabled={busy || !agreed || !name.trim()} onClick={() => void run(() => resignReleaseAction(requestId, name))}>
          {busy ? "Saving..." : "Sign"}
        </Button>
      </div>
    </div>
  );
}

/** Withdraw his release. Nothing already shared is undone. */
export function WithdrawReleaseButton({ requestId, therapistName }: { requestId: number; therapistName: string }) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useSubmit();
  if (!confirming) {
    return (
      <div>
        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          Withdraw my release
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <p>
        Withdraw your release? {therapistName} won&apos;t be able to confirm any more of your sessions to FTGF, so FTGF
        can&apos;t help pay for sessions from now on unless you sign it again. Anything already shared stays shared.
        Whether you keep seeing {therapistName} is up to you.
      </p>
      {error && <p className="text-red-500">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void run(() => withdrawReleaseAction(requestId), () => setConfirming(false))}>
          {busy ? "Saving..." : "Yes, withdraw it"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
          Keep it
        </Button>
      </div>
    </div>
  );
}

/** "Request more sessions" on an approval that has used all of its own. */
export function SupportRenewalButton({ previousId, scholarship }: { previousId: number; scholarship: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true);
    setError(null);
    const result = await requestSupportRenewalAction(previousId, note);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setOpen(false);
    router.refresh();
  };

  if (!open) {
    return (
      <div>
        <Button type="button" size="sm" onClick={() => setOpen(true)}>
          Request more sessions
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <p className="text-sm">
        We&apos;ll review it the same way as your first request, depending on what&apos;s available right now.
        {scholarship
          ? " You'll confirm what you can pay and sign the release again, then your therapist confirms."
          : " Your details carry over."}
      </p>
      <div className="grid gap-2">
        <Label htmlFor={`renewal_note_${previousId}`}>{NOTE_LABEL}</Label>
        <Textarea id={`renewal_note_${previousId}`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        <p className="text-xs text-muted-foreground">{NOTE_HINT}</p>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={saving} onClick={() => void submit()}>
          {saving ? "Sending..." : "Send renewal request"}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
