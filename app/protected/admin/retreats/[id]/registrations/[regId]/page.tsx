import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadEventAdminAccess } from "@/lib/admin/require-admin";
import { formatEventDateRange, formatEventInstant } from "@/lib/format-date";
import { centsToInput } from "@/lib/retreats";
import {
  formatDueDate,
  PLAN_LABELS,
  REGISTRATION_COLUMNS,
  ROOM_STATUS_LABELS,
  STATUS_LABELS,
  totalCents,
  type RegistrationRow,
} from "@/lib/retreat-registration";
import {
  CHARGE_COLUMNS,
  CHARGE_STATUS_LABELS,
  METHOD_LABELS,
  money,
  PAYMENT_COLUMNS,
  paymentSummary,
  REFUND_COLUMNS,
  type ChargeRow,
  type PaymentRow,
  type RefundRow,
} from "@/lib/retreat-payments";
import { ClearPaymentProblem, RefundForm, RegistrationActions } from "@/components/admin/retreat-registrations";
import { RetreatAdminNav } from "@/components/admin/retreat-admin-nav";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** One registration: where it stands, every payment, the schedule, refunds
 * (who and why), and any cancellation request. For admins and the retreat
 * lead; refunding is admins only. */
async function RegistrationLoader({ params }: { params: Promise<{ id: string; regId: string }> }) {
  const { id, regId } = await params;
  const eventId = Number(id);
  const registrationId = Number(regId);
  if (!Number.isInteger(eventId) || !Number.isInteger(registrationId)) notFound();

  const supabase = await createClient();
  const { data: allowed } = await supabase.rpc("can_manage_event", { p_event_id: eventId });
  if (!allowed) notFound();

  const [{ data: retreat }, { data: registration }, { data: paymentRows }, { data: chargeRows }, { data: refundRows }, access] =
    await Promise.all([
      supabase.from("events").select("id, name, starts_at, ends_at, timezone, refund_policy").eq("id", eventId).maybeSingle(),
      supabase.from("retreat_registrations").select(REGISTRATION_COLUMNS).eq("id", registrationId).eq("event_id", eventId).maybeSingle(),
      supabase.from("retreat_payments").select(PAYMENT_COLUMNS).eq("registration_id", registrationId).order("created_at"),
      supabase.from("retreat_scheduled_charges").select(CHARGE_COLUMNS).eq("registration_id", registrationId).order("due_on"),
      supabase.from("retreat_refunds").select(REFUND_COLUMNS).eq("registration_id", registrationId).order("created_at"),
      loadEventAdminAccess(supabase),
    ]);
  if (!retreat || !registration) notFound();
  const r = registration as RegistrationRow;
  const timezone = retreat.timezone as string;
  const payments = (paymentRows ?? []) as PaymentRow[];
  // Earlier rounds (a registration that was cancelled, then registered
  // again) stay listed and refundable, but don't count toward this one.
  const charges = ((chargeRows ?? []) as ChargeRow[]).filter((c) => c.payment_round === r.payment_round);
  const refunds = (refundRows ?? []) as RefundRow[];
  const isAdmin = access?.isAdmin ?? false;
  const total = totalCents(r);
  const pay = paymentSummary(
    total,
    payments.filter((p) => p.payment_round === r.payment_round),
    charges,
  );

  // Names with the service role (the page is gated above): the person, and
  // whoever made each refund.
  const ids = [r.user_id, ...refunds.map((f) => f.refunded_by)].filter((u): u is string => Boolean(u));
  const names = new Map<string, { name: string; email: string }>();
  if (ids.length) {
    const { data: profiles } = await createAdminClient()
      .from("profiles")
      .select("id, first_name, last_name, email")
      .in("id", [...new Set(ids)]);
    for (const p of profiles ?? []) {
      const email = (p.email as string | null) ?? "";
      names.set(p.id as string, { name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || email, email });
    }
  }
  const person = r.user_id ? names.get(r.user_id) : undefined;
  const at = (iso: string | null) => (iso ? formatEventInstant(iso, timezone) : "—");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={`/protected/admin/retreats/${eventId}/registrations`} className="text-sm text-muted-foreground hover:underline">
          ← All registrations
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">{person?.name ?? "Account removed"}</h1>
          <Badge variant="outline">{STATUS_LABELS[r.status]}</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {person?.email && `${person.email} · `}
          {retreat.name as string} · {formatEventDateRange(retreat.starts_at as string, retreat.ends_at as string | null, timezone)}
        </p>
        <RetreatAdminNav eventId={eventId} current="registrations" />
      </div>

      {r.payment_problem && (
        <Card className="border-l-4 border-l-red-600">
          <CardHeader>
            <CardTitle className="text-base text-red-700 dark:text-red-400">{r.payment_problem}</CardTitle>
            <CardDescription>
              Flagged {at(r.payment_problem_at)}. It clears by itself when a failed payment is paid; clear it here once
              you&apos;ve dealt with it another way.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ClearPaymentProblem registrationId={r.id} />
          </CardContent>
        </Card>
      )}

      {r.cancel_requested_at && (
        <Card className="border-l-4 border-l-red-600">
          <CardHeader>
            <CardTitle className="text-base">
              {r.status === "cancelled" ? "Asked to cancel (now cancelled)" : "Asked to cancel"}
            </CardTitle>
            <CardDescription>
              {at(r.cancel_requested_at)}. Nothing has been cancelled or refunded by itself: cancel the registration
              and refund (all, part or none) as the refund policy allows.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {r.cancel_request_note ? (
              <p className="whitespace-pre-wrap">&ldquo;{r.cancel_request_note}&rdquo;</p>
            ) : (
              <p className="text-muted-foreground">They didn&apos;t leave a note.</p>
            )}
            {retreat.refund_policy && (
              <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-xs">
                <span className="font-medium">Refund policy: </span>
                {retreat.refund_policy as string}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Registration</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <dl className="grid gap-2 sm:grid-cols-[10rem_1fr]">
            <dt className="text-muted-foreground">Price</dt>
            <dd>
              {r.price_label} · {money(r.price_cents)}
              {r.custom_price_id != null && " (private link)"}
              {r.true_cost_cents != null && r.price_cents > r.true_cost_cents && (
                <span className="text-muted-foreground"> · true cost {money(r.true_cost_cents)}</span>
              )}
            </dd>
            <dt className="text-muted-foreground">Extra donation</dt>
            <dd>{money(r.donation_cents)}</dd>
            <dt className="text-muted-foreground">Total</dt>
            <dd className="font-medium">{money(total)}</dd>
            <dt className="text-muted-foreground">How they&apos;re paying</dt>
            <dd>{r.payment_plan ? PLAN_LABELS[r.payment_plan] : "—"}</dd>
            <dt className="text-muted-foreground">Paid</dt>
            <dd>
              {money(pay.paidCents)}
              {pay.processingCents > 0 && ` (+${money(pay.processingCents)} clearing)`}
              {pay.refundedCents > 0 && ` · ${money(pay.refundedCents)} refunded`}
            </dd>
            <dt className="text-muted-foreground">Balance</dt>
            <dd>{money(pay.balanceCents)}</dd>
            <dt className="text-muted-foreground">Own room</dt>
            <dd>{r.room_request ? ROOM_STATUS_LABELS[r.room_request_status ?? "pending"] : "Not requested"}</dd>
            <dt className="text-muted-foreground">Registered</dt>
            <dd>{at(r.registered_at)}</dd>
            {r.confirmed_at && (
              <>
                <dt className="text-muted-foreground">Confirmed</dt>
                <dd>{at(r.confirmed_at)}</dd>
              </>
            )}
            {r.cancelled_at && (
              <>
                <dt className="text-muted-foreground">Cancelled</dt>
                <dd>
                  {at(r.cancelled_at)}
                  {r.cancel_note && ` · ${r.cancel_note}`}
                </dd>
              </>
            )}
          </dl>
          <RegistrationActions registrationId={r.id} status={r.status} name={person?.name ?? "this person"} />
          {r.status !== "cancelled" && pay.paidCents > 0 && (
            <p className="text-xs text-muted-foreground">
              Cancelling releases the spot and stops any scheduled payments. It doesn&apos;t refund anything: refund
              below, separately.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Payments</CardTitle>
          <CardDescription>
            Payments count toward the true cost first; anything above it is a donation.
            {!isAdmin && " Only admins can refund."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {payments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No payments yet.</p>
          ) : (
            <ul className="flex flex-col divide-y text-sm">
              {payments.map((p) => {
                const left = p.amount_cents - p.refunded_cents;
                return (
                  <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium">
                        {money(p.amount_cents)}
                        {p.status !== "succeeded" && (
                          <Badge variant={p.status === "failed" ? "destructive" : "outline"} className="ml-2">
                            {p.status === "failed" ? "Failed" : "Clearing"}
                          </Badge>
                        )}
                        {p.payment_round !== r.payment_round && (
                          <Badge variant="outline" className="ml-2">
                            Earlier registration (cancelled)
                          </Badge>
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {at(p.paid_at ?? p.created_at)}
                        {p.method && ` · ${METHOD_LABELS[p.method] ?? p.method}`}
                        {` · cost ${money(p.cost_cents)}, donation ${money(p.donation_cents)}`}
                        {p.refunded_cents > 0 && ` · ${money(p.refunded_cents)} refunded`}
                      </span>
                      {p.failure_message && <span className="text-xs text-red-600">{p.failure_message}</span>}
                      {p.receipt_url && (
                        <a href={p.receipt_url} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">
                          Stripe receipt
                        </a>
                      )}
                    </div>
                    {isAdmin && p.status === "succeeded" && left > 0 && (
                      <RefundForm paymentId={p.id} leftLabel={money(left)} leftInput={centsToInput(left)} />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {charges.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Scheduled payments</CardTitle>
            <CardDescription>
              Charged automatically on the day, with a reminder email 5 days before. A failed one emails them a link to
              pay and flags this registration.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y text-sm">
              {charges.map((c) => (
                <li key={c.id} className="flex flex-col gap-0.5 py-2">
                  <span>
                    Payment {c.seq} of {c.of_count} · {money(c.amount_cents)} · {formatDueDate(c.due_on)} ·{" "}
                    <span className={c.status === "failed" ? "font-medium text-red-700 dark:text-red-400" : undefined}>
                      {CHARGE_STATUS_LABELS[c.status]}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {c.reminder_sent_at ? `Reminder sent ${at(c.reminder_sent_at)}` : "No reminder yet"}
                    {c.attempted_at && ` · charged ${at(c.attempted_at)}`}
                    {c.failure_message && ` · ${c.failure_message}`}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {refunds.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Refunds</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y text-sm">
              {refunds.map((f) => (
                <li key={f.id} className="flex flex-col gap-0.5 py-2">
                  <span>
                    {money(f.amount_cents)} · {at(f.created_at)} ·{" "}
                    {f.refunded_by ? (names.get(f.refunded_by)?.name ?? "an admin") : "in the Stripe dashboard"}
                    {f.status !== "succeeded" && ` · ${f.status}`}
                  </span>
                  <span className="whitespace-pre-wrap text-xs text-muted-foreground">{f.reason}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function RetreatRegistrationPage({ params }: { params: Promise<{ id: string; regId: string }> }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RegistrationLoader params={params} />
      </Suspense>
    </div>
  );
}
