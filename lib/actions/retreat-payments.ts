"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin, requireEventManager } from "@/lib/admin/require-admin";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import { dateInZone } from "@/lib/format-date";
import { balanceDueDate } from "@/lib/retreats";
import { paymentPlans, parseRefundCents, type PlanKey } from "@/lib/retreat-payments";
import { createCheckout, recordRefund, type CheckoutRegistration } from "@/lib/retreat-checkout";
import { emailCancelRequest } from "@/lib/retreat-emails";

/**
 * Paying for a retreat, asking to cancel, and (admins) refunds. Checkout
 * itself happens on Stripe's page: these return its link.
 */

export type PaymentActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const REG_COLUMNS =
  "id, event_id, user_id, status, price_cents, true_cost_cents, donation_cents, stripe_customer_id, payment_processing_at, price_option_id";

type Reg = CheckoutRegistration & { status: string; payment_processing_at: string | null; price_option_id: number | null };

async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = (data?.claims?.sub as string | undefined) ?? null;
  return { supabase, userId };
}

/** Starts the first payment: holds the spot 30 minutes and returns Stripe's checkout link. */
export async function startRetreatCheckoutAction(
  eventId: number,
  planKey: PlanKey,
): Promise<PaymentActionResult<{ url: string } | { waitlisted: true }>> {
  if (!isStripeConfigured()) return fail("Online payment isn't set up yet");
  const { supabase, userId } = await signedIn();
  if (!userId) return fail("Not authenticated");

  const [{ data: reg }, { data: retreat }] = await Promise.all([
    supabase.from("retreat_registrations").select(REG_COLUMNS).eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
    supabase
      .from("events")
      .select("id, name, starts_at, timezone, deposit_cents, balance_due_date, status")
      .eq("id", eventId)
      .eq("kind", "retreat")
      .maybeSingle(),
  ]);
  const r = reg as Reg | null;
  if (!r || !retreat) return fail("You're not registered for this retreat");
  if (retreat.status === "cancelled") return fail("This retreat has been cancelled");
  if (r.payment_processing_at) return fail("Your bank payment is still processing");
  const total = r.price_cents + r.donation_cents;
  if (total <= 0) return fail("There's nothing to pay");

  const plans = paymentPlans({
    totalCents: total,
    depositCents: retreat.deposit_cents as number | null,
    balanceDueOn: balanceDueDate({
      balance_due_date: retreat.balance_due_date as string | null,
      starts_at: retreat.starts_at as string,
      timezone: retreat.timezone as string,
    }),
    today: dateInZone(new Date(), retreat.timezone as string),
  });
  const plan = plans.find((p) => p.key === planKey);
  if (!plan) return fail("That payment option isn't available any more. Choose another.");

  // Holds the spot (or the offer already does), or moves them to the waitlist when full.
  const { data: held, error: holdError } = await supabase.rpc("retreat_start_checkout", { p_event_id: eventId });
  if (holdError) return fail(holdError.message);
  if (held === "full") return { ok: true, data: { waitlisted: true } };

  try {
    const url = await createCheckout({
      registration: r,
      retreatName: retreat.name as string,
      purpose: "initial",
      amountCents: plan.todayCents,
      part: plan.schedule.length ? `payment 1 of ${plan.schedule.length + 1}` : "paid in full",
      plan: plan.plan,
      schedule: plan.schedule,
      scheduledChargeId: null,
      saveForLater: plan.schedule.length > 0,
      // Not registered yet: back from Stripe means back to the form, to
      // change anything. A waitlist offer has no form, so its pay page.
      cancelTo: r.status === "pending_payment" && r.price_option_id != null ? "register" : "pay",
    });
    return { ok: true, data: { url } };
  } catch (err) {
    console.error("[retreat-checkout] start failed:", err);
    return fail("We couldn't start the payment. Please try again in a minute.");
  }
}

/** Pays one scheduled charge now (early, or after it failed). */
export async function payScheduledChargeAction(chargeId: number): Promise<PaymentActionResult<{ url: string }>> {
  if (!isStripeConfigured()) return fail("Online payment isn't set up yet");
  const { supabase, userId } = await signedIn();
  if (!userId) return fail("Not authenticated");
  // RLS: only their own charges are visible.
  const { data: charge } = await supabase
    .from("retreat_scheduled_charges")
    .select("id, registration_id, event_id, user_id, seq, of_count, amount_cents, status")
    .eq("id", chargeId)
    .maybeSingle();
  if (!charge || charge.user_id !== userId) return fail("Payment not found");
  if (charge.status !== "scheduled" && charge.status !== "failed") {
    return fail(charge.status === "paid" ? "That payment is already made" : "That payment is already going through");
  }
  const [{ data: reg }, { data: retreat }, { count: later }] = await Promise.all([
    supabase.from("retreat_registrations").select(REG_COLUMNS).eq("id", charge.registration_id as number).maybeSingle(),
    supabase.from("events").select("name").eq("id", charge.event_id as number).maybeSingle(),
    supabase
      .from("retreat_scheduled_charges")
      .select("id", { count: "exact", head: true })
      .eq("registration_id", charge.registration_id as number)
      .eq("status", "scheduled")
      .neq("id", chargeId),
  ]);
  const r = reg as Reg | null;
  if (!r || r.status !== "confirmed" || !retreat) return fail("This registration isn't active");
  try {
    const url = await createCheckout({
      registration: r,
      retreatName: retreat.name as string,
      purpose: "charge",
      amountCents: charge.amount_cents as number,
      part: `payment ${charge.seq} of ${charge.of_count}`,
      plan: null,
      schedule: [],
      scheduledChargeId: chargeId,
      // Payments still to come go to whatever they pay with now.
      saveForLater: (later ?? 0) > 0,
    });
    return { ok: true, data: { url } };
  } catch (err) {
    console.error("[retreat-checkout] charge payment failed to start:", err);
    return fail("We couldn't start the payment. Please try again in a minute.");
  }
}

/** A paid participant asks to cancel. Tells the admins; refunds nothing by itself. */
export async function requestRetreatCancellationAction(eventId: number, note: string): Promise<PaymentActionResult> {
  const { supabase, userId } = await signedIn();
  if (!userId) return fail("Not authenticated");
  if (note.trim().length > 2000) return fail("Keep it under 2,000 characters");
  const { error } = await supabase.rpc("retreat_request_cancellation", { p_event_id: eventId, p_note: note });
  if (error) return fail(error.message);
  const { data: reg } = await supabase
    .from("retreat_registrations")
    .select("id, payment_round")
    .eq("event_id", eventId)
    .eq("user_id", userId)
    .maybeSingle();
  if (reg) {
    const { data: paid } = await supabase
      .from("retreat_payments")
      .select("amount_cents, refunded_cents")
      .eq("registration_id", reg.id as number)
      .eq("payment_round", reg.payment_round as number)
      .eq("status", "succeeded");
    const paidCents = (paid ?? []).reduce((s, p) => s + (p.amount_cents as number) - (p.refunded_cents as number), 0);
    await emailCancelRequest(eventId, userId, reg.id as number, note.trim() || null, paidCents);
  }
  return { ok: true, data: null };
}

/**
 * Refunds part or all of one payment, through Stripe, recording who and
 * why. Admins only. `key` is made once per refund form, so a double click
 * (or a retry) can't refund twice.
 */
export async function refundRetreatPaymentAction(
  paymentId: number,
  amount: string,
  reason: string,
  key: string,
): Promise<PaymentActionResult> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return fail(gate.error);
  if (!isStripeConfigured()) return fail("Stripe isn't set up");
  if (!reason.trim()) return fail("Say why (it's kept with the refund)");
  if (reason.trim().length > 1000) return fail("Keep the reason under 1,000 characters");
  if (!/^[A-Za-z0-9-]{8,64}$/.test(key)) return fail("Reload the page and try again");

  const { data: payment } = await createAdminClient()
    .from("retreat_payments")
    .select("id, event_id, stripe_payment_intent_id, amount_cents, refunded_cents, status")
    .eq("id", paymentId)
    .maybeSingle();
  if (!payment || payment.status !== "succeeded") return fail("Only a completed payment can be refunded");
  const left = (payment.amount_cents as number) - (payment.refunded_cents as number);
  const cents = parseRefundCents(amount, left);
  if (typeof cents === "string") return fail(cents);

  try {
    const refund = await getStripe().refunds.create(
      {
        payment_intent: payment.stripe_payment_intent_id as string,
        amount: cents,
        metadata: { reason: reason.trim().slice(0, 500), refunded_by: gate.actor.userId, payment_id: String(paymentId) },
      },
      { idempotencyKey: `retreat-refund-${paymentId}-${key}` },
    );
    await recordRefund(refund, reason.trim(), gate.actor.userId);
  } catch (err) {
    console.error("[retreat-refund] failed:", err);
    return fail(err instanceof Error ? `Stripe refused the refund: ${err.message}` : "The refund didn't go through");
  }
  return { ok: true, data: null };
}

/** Clears the payment problem flag once it's been dealt with. */
export async function clearPaymentProblemAction(registrationId: number): Promise<PaymentActionResult> {
  const supabase = await createClient();
  const { data: reg } = await supabase.from("retreat_registrations").select("event_id").eq("id", registrationId).maybeSingle();
  if (!reg) return fail("Registration not found");
  const gate = await requireEventManager(supabase, reg.event_id as number);
  if ("error" in gate) return fail(gate.error);
  const { error } = await supabase.rpc("retreat_admin_clear_payment_problem", { p_registration_id: registrationId });
  if (error) return fail(error.message);
  return { ok: true, data: null };
}
