"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  setRetreatContactSharingAction,
  updateRetreatRegistrationAction,
  withdrawFromRetreatAction,
} from "@/lib/actions/retreat-registration";
import { requestRetreatCancellationAction } from "@/lib/actions/retreat-payments";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { centsToInput, formatPrice, type PriceOption } from "@/lib/retreats";
import {
  CONTACT_SHARING_LABEL,
  ROOM_REQUEST_INTRO,
  ROOM_STATUS_LABELS,
  STATUS_LABELS,
  type RegistrationRow,
} from "@/lib/retreat-registration";
import { CHARGE_STATUS_LABELS, type ChargeStatus, type PaymentStatus } from "@/lib/retreat-payments";
import { cn } from "@/lib/utils";

/** What the person has paid and has still to pay, ready to show. */
export type MyPayments = {
  /** Online payment is switched on (STRIPE_SECRET_KEY set). */
  enabled: boolean;
  paidCents: number;
  processingCents: number;
  refundedCents: number;
  balanceCents: number;
  charges: {
    id: number;
    label: string;
    dueLabel: string;
    amountCents: number;
    status: ChargeStatus;
    failure: string | null;
  }[];
  payments: {
    id: number;
    dateLabel: string;
    amountCents: number;
    donationCents: number;
    refundedCents: number;
    status: PaymentStatus;
    method: string | null;
    receiptUrl: string | null;
  }[];
};

const TONES: Record<string, string> = {
  confirmed: "border-l-green-600",
  pending_payment: "border-l-blue-600",
  offered: "border-l-blue-600",
  waitlisted: "border-l-amber-500",
  expired: "border-l-muted-foreground",
  cancelled: "border-l-muted-foreground",
};

const money = (cents: number) => (cents === 0 ? "$0" : formatPrice(cents));

/** The signed-in person's registration: where it stands, what they chose,
 * and what they can still change. */
export function MyRetreatRegistration({
  eventId,
  registration,
  waitlistPosition,
  offerExpiresLabel,
  priceOptions,
  canRegisterAgain,
  payment,
  refundPolicy,
}: {
  eventId: number;
  registration: RegistrationRow;
  waitlistPosition: number | null;
  /** When an open offer runs out, formatted in the retreat's zone. */
  offerExpiresLabel: string | null;
  priceOptions: PriceOption[];
  /** Registration is open, for someone whose earlier one ended. */
  canRegisterAgain: boolean;
  payment: MyPayments;
  refundPolicy: string | null;
}) {
  const router = useRouter();
  const r = registration;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = r.price_cents + r.donation_cents;
  const processing = Boolean(r.payment_processing_at);
  const unpaid = !processing && (r.status === "pending_payment" || r.status === "waitlisted" || r.status === "offered");
  const payHref = `/protected/retreats/${eventId}/pay`;

  const withdraw = async () => {
    const what = r.status === "offered" ? "decline this offer" : r.status === "waitlisted" ? "leave the waitlist" : "withdraw your registration";
    if (!confirm(`Are you sure you want to ${what}?`)) return;
    setBusy(true);
    setError(null);
    const result = await withdrawFromRetreatAction(eventId);
    setBusy(false);
    if (!result.ok) setError(result.error);
    else router.refresh();
  };

  const claimFree = async () => {
    setBusy(true);
    setError(null);
    const result = await updateRetreatRegistrationAction(eventId, {
      priceOptionId: r.price_option_id,
      customToken: "",
      donation: centsToInput(r.donation_cents),
      roomRequest: r.room_request,
      roomReason: r.room_request_reason ?? "",
    });
    setBusy(false);
    if (!result.ok) setError(result.error);
    else if (result.status !== "confirmed") setError("That spot couldn't be confirmed. Reply to the offer email and we'll help.");
    else router.refresh();
  };

  const statusLine = (() => {
    switch (r.status) {
      case "confirmed":
        return "You're confirmed. We're glad you're coming.";
      case "pending_payment":
        return processing
          ? "Your bank payment is on its way. It takes a few business days to clear, and your spot is held until it does."
          : "You haven't finished registering: it's complete once your first payment goes through.";
      case "waitlisted":
        return `You're ${waitlistPosition ? `#${waitlistPosition} ` : ""}on the waitlist. You haven't been charged anything. If a spot opens up, we'll email you an offer with a deadline.`;
      case "offered":
        return `A spot is held for you${offerExpiresLabel ? ` until ${offerExpiresLabel}` : ""}. After that it goes to the next person on the waitlist.`;
      case "expired":
        return "The spot we offered you wasn't taken in time, so it went to the next person. Reply to the offer email if you'd still like to come.";
      case "cancelled":
        return `Your registration is cancelled${r.cancel_note ? ` (${r.cancel_note.toLowerCase()})` : ""}.`;
    }
  })();

  return (
    <Card className={cn("border-l-4", TONES[r.status])}>
      <CardHeader>
        <CardTitle>Your registration: {STATUS_LABELS[r.status]}</CardTitle>
        <CardDescription>{statusLine}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        {r.status === "offered" && total === 0 && (
          <Button className="w-fit" disabled={busy} onClick={claimFree}>
            {busy ? "Claiming..." : "Claim your spot"}
          </Button>
        )}
        {unpaid && (r.status === "offered" || r.status === "pending_payment") && total > 0 && (
          payment.enabled ? (
            <Button asChild className="w-fit">
              <Link href={payHref}>{r.status === "offered" ? "Pay to claim your spot" : "Pay now"}</Link>
            </Button>
          ) : (
            <p className="rounded-md border bg-muted/50 p-3">
              Online payment isn&apos;t switched on yet. Reply to your registration email and we&apos;ll help.
            </p>
          )
        )}

        {r.status !== "cancelled" && r.status !== "expired" && !editing && (
          <dl className="grid gap-2 sm:grid-cols-[9rem_1fr]">
            <dt className="text-muted-foreground">Price</dt>
            <dd>
              {r.price_label} · {money(r.price_cents)}
            </dd>
            {r.donation_cents > 0 && (
              <>
                <dt className="text-muted-foreground">Extra donation</dt>
                <dd>{money(r.donation_cents)}</dd>
              </>
            )}
            {r.donation_cents > 0 && (
              <>
                <dt className="text-muted-foreground">Total</dt>
                <dd className="font-medium">{money(total)}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Own room</dt>
            <dd>
              {r.room_request
                ? `Requested · ${ROOM_STATUS_LABELS[r.room_request_status ?? "pending"]}`
                : "Not requested"}
            </dd>
          </dl>
        )}

        {r.status !== "cancelled" && r.status !== "expired" && !editing && (
          <ContactSharing eventId={eventId} initial={r.share_contact} />
        )}

        {(r.status === "confirmed" || processing) && total > 0 && (
          <PaymentsPanel eventId={eventId} payment={payment} />
        )}

        {editing && (
          <ChangeForm
            eventId={eventId}
            registration={r}
            priceOptions={priceOptions}
            onDone={() => {
              setEditing(false);
              router.refresh();
            }}
            onCancel={() => setEditing(false)}
          />
        )}

        {!editing && (
          <div className="flex flex-wrap gap-2">
            {r.status !== "cancelled" && r.status !== "expired" && !processing && (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                {unpaid ? "Change my answers" : "Change my room request"}
              </Button>
            )}
            {unpaid && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={withdraw}>
                {r.status === "offered" ? "Decline the offer" : r.status === "waitlisted" ? "Leave the waitlist" : "Withdraw"}
              </Button>
            )}
            {(r.status === "cancelled" || r.status === "expired") && canRegisterAgain && (
              <Button asChild size="sm">
                <Link href={`/protected/retreats/${eventId}/register`}>Register again</Link>
              </Button>
            )}
          </div>
        )}
        {(r.status === "confirmed" || processing) && !editing && (
          <CancelRequest eventId={eventId} requestedAt={r.cancel_requested_at} refundPolicy={refundPolicy} />
        )}
        {error && <p className="text-sm text-red-500">{error}</p>}
      </CardContent>
    </Card>
  );
}

function ChangeForm({
  eventId,
  registration: r,
  priceOptions,
  onDone,
  onCancel,
}: {
  eventId: number;
  registration: RegistrationRow;
  priceOptions: PriceOption[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const priceEditable = r.status !== "confirmed" && r.custom_price_id == null;
  const donationEditable = r.status !== "confirmed";
  const [priceId, setPriceId] = useState<number | null>(r.price_option_id);
  const [donation, setDonation] = useState(centsToInput(r.donation_cents));
  const [roomRequest, setRoomRequest] = useState(r.room_request);
  const [roomReason, setRoomReason] = useState(r.room_request_reason ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const result = await updateRetreatRegistrationAction(eventId, {
      priceOptionId: priceId,
      customToken: "",
      donation,
      roomRequest,
      roomReason,
    });
    setBusy(false);
    if (!result.ok) setError(result.error);
    else onDone();
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4 rounded-md border p-3">
      {priceEditable && (
        <div role="radiogroup" aria-label="Price option" className="flex flex-col gap-2">
          <span className="font-medium">Price</span>
          {priceOptions.map((option) => (
            <label key={option.id} className="flex items-center gap-2">
              <input type="radio" name="change_price" checked={priceId === option.id} onChange={() => setPriceId(option.id)} />
              {option.label} · {option.amount_cents === 0 ? "Free" : formatPrice(option.amount_cents)}
            </label>
          ))}
        </div>
      )}
      {donationEditable && (
        <div className="grid gap-1.5 sm:max-w-xs">
          <Label htmlFor="change_donation">Additional donation ($)</Label>
          <Input id="change_donation" inputMode="decimal" value={donation} onChange={(e) => setDonation(e.target.value)} />
        </div>
      )}
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground">{ROOM_REQUEST_INTRO}</p>
        <label htmlFor="change_room" className="flex items-start gap-2">
          <Checkbox id="change_room" className="mt-0.5" checked={roomRequest} onCheckedChange={(c) => setRoomRequest(c === true)} />
          I&apos;m asking for my own room
        </label>
        {roomRequest && (
          <div className="grid gap-1.5">
            <Label htmlFor="change_room_reason">Why do you need your own room?</Label>
            <Textarea id="change_room_reason" rows={3} value={roomReason} onChange={(e) => setRoomReason(e.target.value)} />
            {r.room_request_status && r.room_request_status !== "pending" && (
              <p className="text-xs text-muted-foreground">Changing this sends your request back for review.</p>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Saving..." : "Save changes"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </form>
  );
}

/** Paid so far, what's left and when, and receipts. */
function PaymentsPanel({ eventId, payment }: { eventId: number; payment: MyPayments }) {
  const failed = payment.charges.find((c) => c.status === "failed");
  return (
    <div className="flex flex-col gap-3 rounded-md border p-3">
      <p className="font-medium">Payments</p>
      {failed && (
        <div className="flex flex-col gap-2 rounded-md border border-red-500/50 bg-red-500/10 p-3 text-red-700 dark:text-red-400">
          <p>
            {failed.label} ({money(failed.amountCents)}, due {failed.dueLabel}) didn&apos;t go through
            {failed.failure ? `: ${failed.failure}` : "."} Your spot is still yours: please pay it soon.
          </p>
          {payment.enabled && (
            <Button asChild size="sm" className="w-fit">
              <Link href={`/protected/retreats/${eventId}/pay?charge=${failed.id}`}>Pay {money(failed.amountCents)} now</Link>
            </Button>
          )}
        </div>
      )}
      <dl className="grid grid-cols-[9rem_1fr] gap-1.5">
        <dt className="text-muted-foreground">Paid</dt>
        <dd>{money(payment.paidCents)}</dd>
        {payment.processingCents > 0 && (
          <>
            <dt className="text-muted-foreground">Clearing</dt>
            <dd>{money(payment.processingCents)} (bank payment)</dd>
          </>
        )}
        {payment.refundedCents > 0 && (
          <>
            <dt className="text-muted-foreground">Refunded</dt>
            <dd>{money(payment.refundedCents)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Still to pay</dt>
        <dd className="font-medium">{money(payment.balanceCents)}</dd>
      </dl>
      {payment.charges.length > 0 && (
        <ul className="flex flex-col divide-y">
          {payment.charges.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {c.label} · {money(c.amountCents)} · {c.status === "paid" ? "paid" : `due ${c.dueLabel}`}
                {c.status !== "paid" && c.status !== "scheduled" && ` · ${CHARGE_STATUS_LABELS[c.status]}`}
              </span>
              {c.status === "scheduled" && payment.enabled && (
                <Button asChild size="sm" variant="outline">
                  <Link href={`/protected/retreats/${eventId}/pay?charge=${c.id}`}>Pay early</Link>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {payment.charges.some((c) => c.status === "scheduled") && (
        <p className="text-xs text-muted-foreground">
          Scheduled payments are charged automatically to the card or bank account you paid with. We email you 5 days
          before each one.
        </p>
      )}
      {payment.payments.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-muted-foreground">Receipts</p>
          <ul className="flex flex-col gap-1 text-xs">
            {payment.payments.map((p) => (
              <li key={p.id}>
                {p.dateLabel} · {money(p.amountCents)}
                {p.method && ` · ${p.method}`}
                {p.donationCents > 0 && ` (includes ${money(p.donationCents)} donation)`}
                {p.status === "processing" && " · clearing"}
                {p.refundedCents > 0 && ` · ${money(p.refundedCents)} refunded`}
                {p.receiptUrl && (
                  <>
                    {" · "}
                    <a href={p.receiptUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                      Receipt
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** A paid participant asks to cancel: the team decides about any refund. */
function CancelRequest({
  eventId,
  requestedAt,
  refundPolicy,
}: {
  eventId: number;
  requestedAt: string | null;
  refundPolicy: string | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (requestedAt) {
    return (
      <p className="text-xs text-muted-foreground">
        You&apos;ve asked to cancel. The team will be in touch about what happens next.
      </p>
    );
  }
  if (!open) {
    return (
      <button type="button" className="w-fit text-xs text-muted-foreground underline underline-offset-4" onClick={() => setOpen(true)}>
        Need to cancel?
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <p>
        Asking to cancel tells the retreat team. Nothing is cancelled or refunded straight away: they&apos;ll be in touch
        about your spot and any refund under the retreat&apos;s refund policy.
      </p>
      {refundPolicy && (
        <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-xs">
          <span className="font-medium">Refund policy: </span>
          {refundPolicy}
        </p>
      )}
      <Label htmlFor="cancel_note">Anything you&apos;d like them to know (optional)</Label>
      <Textarea id="cancel_note" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await requestRetreatCancellationAction(eventId, note);
            setBusy(false);
            if (!result.ok) setError(result.error);
            else router.refresh();
          }}
        >
          {busy ? "Sending..." : "Ask to cancel"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Never mind
        </Button>
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </div>
  );
}

/** The contact-sharing answer, changeable here. */
function ContactSharing({ eventId, initial }: { eventId: number; initial: boolean }) {
  const [share, setShare] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="share_contact_mine" className="flex items-start gap-2 text-sm">
        <Checkbox
          id="share_contact_mine"
          className="mt-0.5"
          checked={share}
          disabled={busy}
          onCheckedChange={async (checked) => {
            const next = checked === true;
            setBusy(true);
            setError(null);
            const r = await setRetreatContactSharingAction(eventId, next);
            setBusy(false);
            if (r.ok) setShare(next);
            else setError(r.error);
          }}
        />
        <span>{CONTACT_SHARING_LABEL}</span>
      </label>
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}
