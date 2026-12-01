import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import { getStripe, isStripeConfigured } from "@/lib/stripe";
import { addDays, dateInZone, daysBetween } from "@/lib/format-date";
import { CHARGE_REMINDER_DAYS } from "@/lib/retreat-payments";
import { paymentDescription, splitFor, syncScheduledIntent, type CheckoutRegistration } from "@/lib/retreat-checkout";
import { emailChargeFailed, emailChargeReminder } from "@/lib/retreat-emails";

/**
 * Scheduled retreat charges, from the daily job. By local date in the
 * retreat's zone:
 *   - CHARGE_REMINDER_DAYS (5) days before (or the first run inside that):
 *     a reminder email, once (reminder_sent_at)
 *   - on the day (or the first run after): charged to the saved card or
 *     bank account, off-session. A card result is known at once; a bank
 *     payment is 'processing' until the webhook says how it went.
 *   - a failure: the charge is marked failed, the registration is flagged,
 *     and the person is emailed a link to pay (once, failed_email_at)
 * Each charge is claimed with a conditional update before Stripe is
 * called (scheduled → processing), and the PaymentIntent is created with
 * an idempotency key per charge, so overlapping runs charge it once. If
 * Stripe can't be reached, the claim is put back for the next run.
 */

export type ChargeRunSummary = {
  reminders: number;
  charged: number;
  processing: number;
  failed: number;
  skipped: number;
  errors: string[];
};

type Charge = {
  id: number;
  registration_id: number;
  event_id: number;
  user_id: string | null;
  seq: number;
  of_count: number;
  due_on: string;
  amount_cents: number;
  reminder_sent_at: string | null;
};
type Reg = CheckoutRegistration & { status: string; stripe_payment_method_id: string | null };

export async function runRetreatCharges(
  supabase: SupabaseClient,
  { now, dry }: { now: Date; dry: boolean },
): Promise<ChargeRunSummary> {
  const summary: ChargeRunSummary = { reminders: 0, charged: 0, processing: 0, failed: 0, skipped: 0, errors: [] };
  if (!isStripeConfigured()) {
    summary.errors.push("STRIPE_SECRET_KEY is not set");
    return summary;
  }

  // Coarse UTC window (a day of slack); exact local dates below.
  const horizon = addDays(dateInZone(now, "UTC"), CHARGE_REMINDER_DAYS + 1);
  const { data: charges, error } = await supabase
    .from("retreat_scheduled_charges")
    .select("id, registration_id, event_id, user_id, seq, of_count, due_on, amount_cents, reminder_sent_at")
    .eq("status", "scheduled")
    .lte("due_on", horizon)
    .order("due_on");
  if (error) throw new Error(`loading charges: ${error.message}`);
  const list = (charges ?? []) as Charge[];
  if (list.length === 0) return summary;

  const [{ data: regs }, { data: events }] = await Promise.all([
    supabase
      .from("retreat_registrations")
      .select("id, event_id, user_id, status, price_cents, true_cost_cents, donation_cents, stripe_customer_id, stripe_payment_method_id")
      .in("id", [...new Set(list.map((c) => c.registration_id))]),
    supabase.from("events").select("id, name, timezone").in("id", [...new Set(list.map((c) => c.event_id))]),
  ]);
  const regById = new Map(((regs ?? []) as Reg[]).map((r) => [r.id, r]));
  const eventById = new Map((events ?? []).map((e) => [e.id as number, e as { id: number; name: string; timezone: string }]));
  const methodType = new Map<string, string | null>();

  for (const charge of list) {
    const reg = regById.get(charge.registration_id);
    const retreat = eventById.get(charge.event_id);
    if (!reg || !retreat || reg.status !== "confirmed" || !charge.user_id) {
      summary.skipped++;
      continue;
    }
    const today = dateInZone(now, retreat.timezone);
    const daysOut = daysBetween(today, charge.due_on);
    const pmId = reg.stripe_payment_method_id;
    if (pmId && !methodType.has(pmId)) {
      try {
        methodType.set(pmId, (await getStripe().paymentMethods.retrieve(pmId)).type);
      } catch {
        methodType.set(pmId, null);
      }
    }
    const method = pmId ? (methodType.get(pmId) ?? null) : null;

    // ---- Reminder ----
    if (daysOut > 0) {
      if (daysOut > CHARGE_REMINDER_DAYS || charge.reminder_sent_at) continue;
      if (dry) {
        summary.skipped++;
        console.log(`[retreat-charges] DRY reminder for charge ${charge.id} (${charge.due_on})`);
        continue;
      }
      const { data: claimed } = await supabase
        .from("retreat_scheduled_charges")
        .update({ reminder_sent_at: new Date().toISOString() })
        .eq("id", charge.id)
        .is("reminder_sent_at", null)
        .select("id");
      if (!claimed?.length) continue;
      try {
        await emailChargeReminder(charge.event_id, charge.user_id, charge, method);
        summary.reminders++;
      } catch (err) {
        await supabase.from("retreat_scheduled_charges").update({ reminder_sent_at: null }).eq("id", charge.id);
        summary.errors.push(`reminder for charge ${charge.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
      continue;
    }

    // ---- Charge ----
    if (dry) {
      summary.skipped++;
      console.log(`[retreat-charges] DRY would charge ${charge.id}: ${charge.amount_cents} cents`);
      continue;
    }
    const { data: claimed } = await supabase
      .from("retreat_scheduled_charges")
      .update({ status: "processing", attempted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", charge.id)
      .eq("status", "scheduled")
      .select("id");
    if (!claimed?.length) continue;

    // Failed without a PaymentIntent to record: marked here, flagged, emailed.
    const markFailed = async (message: string) => {
      const at = new Date().toISOString();
      await supabase
        .from("retreat_scheduled_charges")
        .update({ status: "failed", failure_message: message, updated_at: at })
        .eq("id", charge.id)
        .eq("status", "processing");
      await supabase
        .from("retreat_registrations")
        .update({ payment_problem: "A scheduled payment failed", payment_problem_at: at })
        .eq("id", reg.id);
      await emailChargeFailed(charge.id);
      summary.failed++;
    };

    if (!pmId || !reg.stripe_customer_id) {
      await markFailed("No saved card or bank account");
      continue;
    }

    const split = await splitFor(reg, charge.amount_cents);
    const part = `payment ${charge.seq} of ${charge.of_count}`;
    let pi: Stripe.PaymentIntent | null = null;
    try {
      pi = await getStripe().paymentIntents.create(
        {
          amount: charge.amount_cents,
          currency: "usd",
          customer: reg.stripe_customer_id,
          payment_method: pmId,
          ...(method ? { allowed_payment_method_types: [method as Stripe.PaymentIntentCreateParams.AllowedPaymentMethodType] } : {}),
          off_session: true,
          confirm: true,
          description: paymentDescription(retreat.name, part, split),
          metadata: {
            registration_id: String(reg.id),
            purpose: "charge",
            scheduled_charge_id: String(charge.id),
            off_session: "1",
            cost_cents: String(split.costCents),
            donation_cents: String(split.donationCents),
          },
        },
        { idempotencyKey: `retreat-charge-${charge.id}` },
      );
    } catch (err) {
      // A decline comes back as an error carrying the failed PaymentIntent.
      const failedIntent = (err as { payment_intent?: Stripe.PaymentIntent }).payment_intent;
      if (failedIntent?.id) {
        pi = failedIntent;
      } else {
        await supabase
          .from("retreat_scheduled_charges")
          .update({ status: "scheduled", updated_at: new Date().toISOString() })
          .eq("id", charge.id)
          .eq("status", "processing");
        summary.errors.push(`charge ${charge.id}: ${err instanceof Error ? err.message : String(err)} (will retry)`);
        continue;
      }
    }

    try {
      const recorded = await syncScheduledIntent(pi.id);
      if (pi.status === "succeeded") summary.charged++;
      else if (pi.status === "processing") summary.processing++;
      else if (recorded) summary.failed++;
      // Nothing to record: the card's bank wants them to confirm it
      // themselves, which they do through the pay link.
      else await markFailed("Your bank needs you to confirm this payment yourself");
    } catch (err) {
      summary.errors.push(`recording charge ${charge.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return summary;
}
