import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { dateInZone, formatEventDateRange } from "@/lib/format-date";
import { balanceDueDate } from "@/lib/retreats";
import { formatDueDate, REGISTRATION_COLUMNS, type RegistrationRow } from "@/lib/retreat-registration";
import {
  CHARGE_COLUMNS,
  money,
  PAYMENT_COLUMNS,
  paymentPlans,
  splitPayment,
  type ChargeRow,
  type PaymentRow,
} from "@/lib/retreat-payments";
import { isStripeConfigured } from "@/lib/stripe";
import { PayChargeButton, PlanChooser } from "@/components/retreats/pay-forms";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Paying for a retreat: the first payment (choosing a plan), or one
 * scheduled payment now (?charge=ID: early, or after it failed, which is
 * where the failed-payment email links). Both go on to Stripe Checkout.
 */
async function PayLoader({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ charge?: string; cancelled?: string }>;
}) {
  const { id } = await params;
  const { charge: chargeParam, cancelled } = await searchParams;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();
  const here = `/protected/retreats/${eventId}`;

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) redirect("/auth/login");
  const userId = auth.claims.sub as string;

  const [{ data: retreat }, { data: registration, error: registrationError }] = await Promise.all([
    supabase
      .from("events")
      .select("id, name, starts_at, ends_at, timezone, status, deposit_cents, balance_due_date")
      .eq("id", eventId)
      .eq("kind", "retreat")
      .maybeSingle(),
    supabase.from("retreat_registrations").select(REGISTRATION_COLUMNS).eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
  ]);
  if (registrationError) throw new Error(`Couldn't load your registration: ${registrationError.message}`);
  const reg = registration as RegistrationRow | null;
  if (!retreat || !reg) redirect(here);
  const timezone = retreat.timezone as string;
  const total = reg.price_cents + reg.donation_cents;

  const header = (
    <div className="flex flex-col gap-1">
      <h1 className="text-2xl font-bold">Pay for {retreat.name as string}</h1>
      <p className="text-sm text-muted-foreground">
        {formatEventDateRange(retreat.starts_at as string, retreat.ends_at as string | null, timezone)}
      </p>
      {cancelled && (
        <p role="status" className="mt-2 rounded-md bg-accent p-3 text-sm">
          {chargeParam
            ? "You left the checkout without paying. Nothing was charged."
            : "You left the checkout without paying, so nothing was charged and you're not registered yet. Choose how to pay below to finish registering."}
        </p>
      )}
    </div>
  );
  const notReady = (
    <Card>
      <CardContent className="pt-6 text-sm">
        Online payment isn&apos;t switched on yet. Reply to your registration email and we&apos;ll help.
      </CardContent>
    </Card>
  );

  // ---- One scheduled payment ----
  if (chargeParam) {
    const { data: chargeRow } = await supabase
      .from("retreat_scheduled_charges")
      .select(CHARGE_COLUMNS)
      .eq("id", Number(chargeParam))
      .eq("registration_id", reg.id)
      .eq("payment_round", reg.payment_round)
      .maybeSingle();
    const c = chargeRow as ChargeRow | null;
    if (!c) redirect(here);
    const payable = (c.status === "scheduled" || c.status === "failed") && reg.status === "confirmed";
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Card className={c.status === "failed" ? "border-l-4 border-l-red-600" : undefined}>
          <CardHeader>
            <CardTitle>
              Payment {c.seq} of {c.of_count}: {money(c.amount_cents)}
            </CardTitle>
            <CardDescription>
              {c.status === "failed"
                ? `This was due ${formatDueDate(c.due_on)} and didn't go through${c.failure_message ? `: ${c.failure_message}` : "."} Your spot is still yours.`
                : c.status === "scheduled"
                  ? `Due ${formatDueDate(c.due_on)}. You can pay it now instead of waiting for the automatic charge.`
                  : c.status === "paid"
                    ? "This one's paid. Thank you."
                    : "This payment is already going through."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            {payable && !isStripeConfigured() && notReady}
            {payable && isStripeConfigured() && (
              <>
                <PayChargeButton chargeId={c.id} label={`Pay ${money(c.amount_cents)} now`} />
                <p className="text-xs text-muted-foreground">
                  By card or bank account. Whatever you use becomes the one your remaining payments are charged to.
                </p>
              </>
            )}
            <Button asChild variant="ghost" size="sm" className="w-fit">
              <Link href={here}>Back to your registration</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ---- The first payment ----
  const { data: paid } = await supabase
    .from("retreat_payments")
    .select(PAYMENT_COLUMNS)
    .eq("registration_id", reg.id)
    .eq("payment_round", reg.payment_round)
    .in("status", ["succeeded", "processing"]);
  if (
    (reg.status !== "pending_payment" && reg.status !== "offered") ||
    total <= 0 ||
    reg.payment_processing_at ||
    ((paid ?? []) as PaymentRow[]).length > 0 ||
    retreat.status === "cancelled"
  ) {
    redirect(here);
  }
  if (!isStripeConfigured()) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        {notReady}
      </div>
    );
  }

  const balanceDueOn = balanceDueDate({
    balance_due_date: retreat.balance_due_date as string | null,
    starts_at: retreat.starts_at as string,
    timezone,
  });
  const plans = paymentPlans({
    totalCents: total,
    depositCents: retreat.deposit_cents as number | null,
    balanceDueOn,
    today: dateInZone(new Date(), timezone),
  });
  const split = splitPayment({
    priceCents: reg.price_cents,
    trueCostCents: reg.true_cost_cents,
    alreadyCents: 0,
    amountCents: total,
  });

  return (
    <div className="flex flex-col gap-6">
      {header}
      <Card>
        <CardHeader>
          <CardTitle>{money(total)} in all</CardTitle>
          <CardDescription>
            {reg.price_label} · {money(reg.price_cents)}
            {reg.donation_cents > 0 && ` · extra donation ${money(reg.donation_cents)}`}
            {split.donationCents > 0 &&
              `. Of this, ${money(split.costCents)} is the retreat's cost and ${money(split.donationCents)} is a tax-deductible donation; your receipts show the split.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <PlanChooser
            eventId={eventId}
            plans={plans.map((p) => ({
              key: p.key,
              label: p.label,
              todayLabel: money(p.todayCents),
              later: p.schedule.map((s) => `${formatDueDate(s.due_on)} · ${money(s.amount_cents)}`),
            }))}
          />
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>
              {reg.status === "offered"
                ? "Your offered spot becomes yours as soon as this payment goes through."
                : "Your spot is held for 30 minutes while you pay, and is yours once the payment goes through. Spots go to whoever pays first."}
            </li>
            <li>Pay by card or by bank account. A bank payment takes a few business days to clear; your spot is held meanwhile.</li>
            {plans.length > 1 && (
              <li>
                With a deposit or monthly payments, the later ones are charged automatically to the card or bank account
                you use now. We email you 5 days before each one, and you can pay early.
              </li>
            )}
          </ul>
          {reg.status === "pending_payment" && reg.price_option_id != null ? (
            <Button asChild variant="outline" size="sm" className="w-fit">
              <Link href={`${here}/register`}>Change your price or registration</Link>
            </Button>
          ) : (
            <Button asChild variant="ghost" size="sm" className="w-fit">
              <Link href={here}>Back to the retreat</Link>
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function RetreatPayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ charge?: string; cancelled?: string }>;
}) {
  return (
    <div className="flex w-full max-w-2xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <PayLoader params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
