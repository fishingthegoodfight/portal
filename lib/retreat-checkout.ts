import type Stripe from "stripe";

import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/stripe";
import { getSiteUrl } from "@/lib/site-url";
import { splitPayment } from "@/lib/retreat-payments";
import { emailBankPaymentFailed, emailChargeFailed, emailRegistration } from "@/lib/retreat-emails";

/**
 * Talking to Stripe for retreat payments: Checkout sessions (the first
 * payment, or paying one scheduled charge now), and turning what Stripe
 * reports into retreat_payment_record calls. Everything here runs with the
 * service role; callers check who's asking first.
 *
 * Every path into recordIntent is safe to repeat: the database ignores a
 * PaymentIntent status it has already recorded, so a webhook delivered
 * twice, or the webhook and the return from Checkout both reporting the
 * same payment, records it once and sends its emails once.
 */

const ORG_NAME = "Fishing the Good Fight";
/** Stripe's minimum Checkout lifetime is 30 minutes; the spot is held 30. */
const CHECKOUT_MINUTES = 31;

type Admin = ReturnType<typeof createAdminClient>;

export type CheckoutRegistration = {
  id: number;
  event_id: number;
  user_id: string;
  price_cents: number;
  true_cost_cents: number | null;
  donation_cents: number;
  stripe_customer_id: string | null;
};

/** What's been paid or is processing so far in the registration's current
 * round (an earlier, cancelled registration's payments don't count): the
 * split counts from here. */
async function paidSoFar(admin: Admin, registrationId: number): Promise<number> {
  const { data: reg } = await admin
    .from("retreat_registrations")
    .select("payment_round")
    .eq("id", registrationId)
    .maybeSingle();
  if (!reg) throw new Error(`Registration ${registrationId} not found`);
  const { data, error } = await admin
    .from("retreat_payments")
    .select("amount_cents")
    .eq("registration_id", registrationId)
    .eq("payment_round", reg.payment_round as number)
    .in("status", ["succeeded", "processing"]);
  if (error) throw new Error(`Couldn't load payments: ${error.message}`);
  return (data ?? []).reduce((s, p) => s + (p.amount_cents as number), 0);
}

export async function splitFor(registration: CheckoutRegistration, amountCents: number) {
  const already = await paidSoFar(createAdminClient(), registration.id);
  return splitPayment({
    priceCents: registration.price_cents,
    trueCostCents: registration.true_cost_cents,
    alreadyCents: already,
    amountCents,
  });
}

/** The person's Stripe customer: theirs from this or an earlier retreat, or a new one. */
async function customerFor(admin: Admin, registration: CheckoutRegistration): Promise<string> {
  if (registration.stripe_customer_id) return registration.stripe_customer_id;
  const { data: earlier } = await admin
    .from("retreat_registrations")
    .select("stripe_customer_id")
    .eq("user_id", registration.user_id)
    .not("stripe_customer_id", "is", null)
    .limit(1);
  let id = (earlier?.[0]?.stripe_customer_id as string | undefined) ?? null;
  if (!id) {
    const { data: person } = await admin
      .from("profiles")
      .select("email, first_name, last_name")
      .eq("id", registration.user_id)
      .maybeSingle();
    const customer = await getStripe().customers.create(
      {
        email: (person?.email as string | null) ?? undefined,
        name: [person?.first_name, person?.last_name].filter(Boolean).join(" ").trim() || undefined,
        metadata: { user_id: registration.user_id },
      },
      { idempotencyKey: `retreat-customer-${registration.id}` },
    );
    id = customer.id;
  }
  await admin.from("retreat_registrations").update({ stripe_customer_id: id }).eq("id", registration.id);
  return id;
}

/** The receipt's description: what this payment was, and its split. */
export function paymentDescription(
  retreatName: string,
  part: string,
  split: { costCents: number; donationCents: number },
): string {
  const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
  return split.donationCents > 0
    ? `${retreatName}, ${part}. Retreat cost ${dollars(split.costCents)}; tax-deductible donation ${dollars(split.donationCents)} (no goods or services were provided for the donation).`
    : `${retreatName}, ${part}. Retreat cost ${dollars(split.costCents)}.`;
}

/**
 * A Checkout session for one payment. Two line items when part of it is a
 * donation, so the receipt shows the split. With `saveForLater`, the card
 * or bank account is saved for the plan's later charges.
 */
export async function createCheckout(params: {
  registration: CheckoutRegistration;
  retreatName: string;
  purpose: "initial" | "charge";
  amountCents: number;
  part: string;
  plan: "full" | "deposit" | "installments" | null;
  schedule: { due_on: string; amount_cents: number }[];
  scheduledChargeId: number | null;
  saveForLater: boolean;
  /** Where Stripe's back link goes: the registration form (to change
   * anything, the price included) or the pay page (the default). */
  cancelTo?: "register" | "pay";
}): Promise<string> {
  const admin = createAdminClient();
  const stripe = getStripe();
  const r = params.registration;
  const customer = await customerFor(admin, r);
  const split = await splitFor(r, params.amountCents);
  const metadata = {
    registration_id: String(r.id),
    purpose: params.purpose,
    scheduled_charge_id: params.scheduledChargeId ? String(params.scheduledChargeId) : "",
  };
  const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
  if (split.costCents > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: split.costCents,
        product_data: { name: `${params.retreatName}: retreat cost`, description: params.part },
      },
    });
  }
  if (split.donationCents > 0) {
    lineItems.push({
      quantity: 1,
      price_data: {
        currency: "usd",
        unit_amount: split.donationCents,
        product_data: {
          name: `Donation to ${ORG_NAME}`,
          description: "Tax-deductible. No goods or services were provided in exchange for this donation.",
        },
      },
    });
  }
  const site = getSiteUrl();
  const back = `${site}/protected/retreats/${r.event_id}`;
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    customer,
    allowed_payment_method_types: ["card", "us_bank_account"],
    line_items: lineItems,
    submit_type: "pay",
    client_reference_id: String(r.id),
    metadata,
    payment_intent_data: {
      description: paymentDescription(params.retreatName, params.part, split),
      metadata,
      ...(params.saveForLater ? { setup_future_usage: "off_session" as const } : {}),
    },
    success_url: `${back}?checkout={CHECKOUT_SESSION_ID}`,
    cancel_url:
      params.cancelTo === "register"
        ? `${back}/register?cancelled=1`
        : `${back}/pay?cancelled=1${params.scheduledChargeId ? `&charge=${params.scheduledChargeId}` : ""}`,
    expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_MINUTES * 60,
  });
  if (!session.url) throw new Error("Stripe didn't return a checkout link");
  const { error } = await admin.from("retreat_checkout_sessions").insert({
    id: session.id,
    registration_id: r.id,
    purpose: params.purpose,
    scheduled_charge_id: params.scheduledChargeId,
    plan: params.plan,
    amount_cents: params.amountCents,
    cost_cents: split.costCents,
    donation_cents: split.donationCents,
    schedule: params.schedule,
    expires_at: session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null,
  });
  if (error) throw new Error(`Couldn't save the checkout: ${error.message}`);
  return session.url;
}

type Recorded = {
  changed: boolean;
  newly_confirmed: boolean;
  status: string;
  registration_status: string;
};

/** A PaymentIntent's status as the database records it, or null for one
 * that's still waiting on the person (nothing to record yet). */
function recordStatus(pi: Stripe.PaymentIntent, sessionComplete: boolean): "processing" | "succeeded" | "failed" | null {
  if (pi.status === "succeeded") return "succeeded";
  if (pi.status === "processing") return "processing";
  // After processing (a bank payment that didn't clear, or a declined
  // off-session charge), Stripe puts the intent back to needing a method.
  if (pi.status === "requires_payment_method" && (sessionComplete || pi.last_payment_error)) return "failed";
  if (pi.status === "canceled" && pi.last_payment_error) return "failed";
  return null;
}

/** Records one PaymentIntent's current state, and sends what follows from it. */
async function recordIntent(
  pi: Stripe.PaymentIntent,
  ctx: {
    registrationId: number;
    sessionId: string | null;
    scheduledChargeId: number | null;
    costCents: number;
    donationCents: number;
    plan: string | null;
    schedule: unknown;
    sessionComplete: boolean;
  },
): Promise<Recorded | null> {
  const status = recordStatus(pi, ctx.sessionComplete);
  if (!status) return null;
  const admin = createAdminClient();
  const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  const method =
    (typeof pi.payment_method === "object" && pi.payment_method?.type) || charge?.payment_method_details?.type || null;
  const paymentMethodId = typeof pi.payment_method === "string" ? pi.payment_method : (pi.payment_method?.id ?? null);
  const customerId = typeof pi.customer === "string" ? pi.customer : (pi.customer?.id ?? null);
  const { data, error } = await admin.rpc("retreat_payment_record", {
    p_registration_id: ctx.registrationId,
    p_payment_intent_id: pi.id,
    p_status: status,
    p_amount_cents: pi.amount,
    p_cost_cents: ctx.costCents,
    p_donation_cents: ctx.donationCents,
    p_session_id: ctx.sessionId,
    p_scheduled_charge_id: ctx.scheduledChargeId,
    p_method: method,
    p_receipt_url: charge?.receipt_url ?? null,
    p_failure: status === "failed" ? (pi.last_payment_error?.message ?? "The payment didn't go through") : null,
    p_customer_id: customerId,
    // Only a method saved for later charges replaces the saved one.
    p_payment_method_id: pi.setup_future_usage === "off_session" ? paymentMethodId : null,
    p_plan: ctx.plan,
    p_schedule: ctx.schedule ?? [],
  });
  if (error) throw new Error(`retreat_payment_record: ${error.message}`);
  const result = data as Recorded;

  if (result.changed) {
    const { data: reg } = await admin
      .from("retreat_registrations")
      .select("event_id, user_id, room_request")
      .eq("id", ctx.registrationId)
      .maybeSingle();
    const eventId = reg?.event_id as number | undefined;
    const userId = reg?.user_id as string | null | undefined;
    if (eventId && userId) {
      if (result.newly_confirmed) await emailRegistration(eventId, userId, "confirmed", Boolean(reg?.room_request));
      if (status === "failed" && ctx.scheduledChargeId) await emailChargeFailed(ctx.scheduledChargeId);
      if (status === "failed" && !ctx.scheduledChargeId && result.registration_status !== "cancelled") {
        await emailBankPaymentFailed(eventId, userId);
      }
    }
  }
  return result;
}

const EXPAND = ["payment_intent.latest_charge", "payment_intent.payment_method"];

export type SessionOutcome = { state: "succeeded" | "processing" | "failed" | "open" | "expired" | "unknown"; eventId: number | null };

/**
 * Brings one Checkout session's payment into the database. From the
 * webhook, and from the person's return to the site (so the page is right
 * even if the webhook is slow). `userId` limits it to that person's own.
 */
export async function syncCheckoutSession(sessionId: string, userId?: string): Promise<SessionOutcome> {
  const admin = createAdminClient();
  const { data: row } = await admin
    .from("retreat_checkout_sessions")
    .select("id, registration_id, purpose, scheduled_charge_id, plan, cost_cents, donation_cents, schedule")
    .eq("id", sessionId)
    .maybeSingle();
  if (!row) return { state: "unknown", eventId: null };
  const { data: reg } = await admin
    .from("retreat_registrations")
    .select("id, event_id, user_id")
    .eq("id", row.registration_id as number)
    .maybeSingle();
  if (!reg || (userId && reg.user_id !== userId)) return { state: "unknown", eventId: null };
  const eventId = reg.event_id as number;

  const session = await getStripe().checkout.sessions.retrieve(sessionId, { expand: EXPAND });
  if (session.status === "expired") return { state: "expired", eventId };
  const pi = typeof session.payment_intent === "object" ? session.payment_intent : null;
  if (!pi) return { state: "open", eventId };
  await recordIntent(pi, {
    registrationId: reg.id as number,
    sessionId,
    scheduledChargeId: (row.scheduled_charge_id as number | null) ?? null,
    costCents: row.cost_cents as number,
    donationCents: row.donation_cents as number,
    plan: (row.plan as string | null) ?? null,
    schedule: row.purpose === "initial" ? row.schedule : [],
    sessionComplete: session.status === "complete",
  });
  return { state: recordStatus(pi, session.status === "complete") ?? "open", eventId };
}

/** An off-session (scheduled) charge's PaymentIntent, from the daily job
 * or the webhook. */
export async function syncScheduledIntent(paymentIntentId: string): Promise<Recorded | null> {
  const pi = await getStripe().paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge", "payment_method"] });
  const m = pi.metadata ?? {};
  if (m.off_session !== "1" || !m.registration_id || !m.scheduled_charge_id) return null;
  return recordIntent(pi, {
    registrationId: Number(m.registration_id),
    sessionId: null,
    scheduledChargeId: Number(m.scheduled_charge_id),
    costCents: Number(m.cost_cents ?? pi.amount),
    donationCents: Number(m.donation_cents ?? 0),
    plan: null,
    schedule: [],
    sessionComplete: false,
  });
}

/** A refund as Stripe reports it (ours, or one made in the dashboard). */
export async function recordRefund(refund: Stripe.Refund, reason?: string | null, refundedBy?: string | null) {
  const piId = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
  if (!piId) return null;
  const { data, error } = await createAdminClient().rpc("retreat_refund_record", {
    p_stripe_refund_id: refund.id,
    p_payment_intent_id: piId,
    p_amount_cents: refund.amount,
    p_status: refund.status ?? "pending",
    p_reason: reason ?? refund.metadata?.reason ?? null,
    p_refunded_by: refundedBy ?? (refund.metadata?.refunded_by || null),
  });
  if (error) throw new Error(`retreat_refund_record: ${error.message}`);
  return data as number | null;
}

/** One verified webhook event. Throws to have Stripe retry it. */
export async function handleStripeEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
      await syncCheckoutSession(event.data.object.id);
      return;
    case "payment_intent.succeeded":
    case "payment_intent.processing":
    case "payment_intent.payment_failed":
      if (event.data.object.metadata?.off_session === "1") await syncScheduledIntent(event.data.object.id);
      return;
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      await recordRefund(event.data.object);
      return;
    default:
      return;
  }
}
