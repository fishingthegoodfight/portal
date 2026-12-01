import { daysBetween } from "@/lib/format-date";
import { formatPrice, parseDollars } from "@/lib/retreats";

/**
 * Retreat payments: the row shapes, the payment plans someone can choose,
 * and how each payment splits between the retreat's cost and a donation.
 * Recording is the database's (retreat_payment_record, in the 2026-11-04
 * "Retreats, part 3" entry of schema-changes.sql); talking to Stripe is
 * lib/retreat-checkout.ts.
 */

export type PaymentStatus = "processing" | "succeeded" | "failed";
export type ChargeStatus = "scheduled" | "processing" | "paid" | "failed" | "cancelled";

export const PAYMENT_COLUMNS =
  "id, registration_id, scheduled_charge_id, stripe_payment_intent_id, amount_cents, cost_cents, donation_cents, method, status, failure_message, receipt_url, refunded_cents, paid_at, created_at, payment_round";
export type PaymentRow = {
  id: number;
  registration_id: number;
  scheduled_charge_id: number | null;
  stripe_payment_intent_id: string;
  amount_cents: number;
  cost_cents: number;
  donation_cents: number;
  method: string | null;
  status: PaymentStatus;
  failure_message: string | null;
  receipt_url: string | null;
  refunded_cents: number;
  paid_at: string | null;
  created_at: string;
  /** Which registration round it was paid in (see retreat_registrations.payment_round). */
  payment_round: number;
};

export const CHARGE_COLUMNS =
  "id, registration_id, seq, of_count, due_on, amount_cents, status, reminder_sent_at, attempted_at, failure_message, paid_at, payment_round";
export type ChargeRow = {
  id: number;
  registration_id: number;
  seq: number;
  of_count: number;
  due_on: string;
  amount_cents: number;
  status: ChargeStatus;
  reminder_sent_at: string | null;
  attempted_at: string | null;
  failure_message: string | null;
  paid_at: string | null;
  payment_round: number;
};

export const REFUND_COLUMNS = "id, payment_id, registration_id, amount_cents, reason, refunded_by, status, created_at";
export type RefundRow = {
  id: number;
  payment_id: number;
  registration_id: number;
  amount_cents: number;
  reason: string;
  refunded_by: string | null;
  status: string;
  created_at: string;
};

export const CHARGE_STATUS_LABELS: Record<ChargeStatus, string> = {
  scheduled: "Scheduled",
  processing: "Processing",
  paid: "Paid",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const METHOD_LABELS: Record<string, string> = { card: "Card", us_bank_account: "Bank account" };

/** Reminder email this many days before a scheduled charge. */
export const CHARGE_REMINDER_DAYS = 5;
/** Smallest part a plan splits a payment into. */
const MIN_PART_CENTS = 1000;
const MAX_INSTALLMENTS = 3;

export const money = (cents: number) => (cents === 0 ? "$0" : formatPrice(cents));

export type PlanKey = "full" | "deposit" | "installments_2" | "installments_3";
export type PlanOption = {
  key: PlanKey;
  plan: "full" | "deposit" | "installments";
  label: string;
  /** Charged at checkout. */
  todayCents: number;
  /** The later charges, charged to the saved card or bank account. */
  schedule: { due_on: string; amount_cents: number }[];
};

/** "YYYY-MM-DD" plus `months`, kept to the end of a shorter month. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * The ways someone can pay `totalCents`: in full; the retreat's deposit now
 * and the rest on the balance due date; or 2–3 monthly installments, the
 * first now and the last no later than the balance due date. A plan is
 * offered only while its dates are still ahead of `today`.
 */
export function paymentPlans({
  totalCents,
  depositCents,
  balanceDueOn,
  today,
}: {
  totalCents: number;
  depositCents: number | null;
  balanceDueOn: string;
  today: string;
}): PlanOption[] {
  const plans: PlanOption[] = [{ key: "full", plan: "full", label: "Pay in full", todayCents: totalCents, schedule: [] }];
  if (totalCents <= 0) return plans;
  const lastDay = balanceDueOn;
  if (
    depositCents != null &&
    depositCents >= MIN_PART_CENTS &&
    totalCents - depositCents >= MIN_PART_CENTS &&
    // A later charge needs a couple of days' runway.
    daysBetween(today, lastDay) >= 2
  ) {
    plans.push({
      key: "deposit",
      plan: "deposit",
      label: "Deposit now, the balance later",
      todayCents: depositCents,
      schedule: [{ due_on: lastDay, amount_cents: totalCents - depositCents }],
    });
  }
  for (let n = 2; n <= MAX_INSTALLMENTS; n++) {
    const dates = Array.from({ length: n - 1 }, (_, i) => addMonths(today, i + 1));
    if (dates[dates.length - 1] > lastDay) break;
    const part = Math.floor(totalCents / n);
    if (part < MIN_PART_CENTS) break;
    plans.push({
      key: n === 2 ? "installments_2" : "installments_3",
      plan: "installments",
      label: `${n} monthly payments`,
      todayCents: totalCents - part * (n - 1),
      schedule: dates.map((due_on) => ({ due_on, amount_cents: part })),
    });
  }
  return plans;
}

/**
 * How a payment splits: toward the retreat's true cost first, and anything
 * above it (a price above the true cost, plus any extra donation) is a
 * donation. `alreadyCents` is what's been paid (or is processing) before
 * this payment. With no true cost recorded, the price itself is the cost.
 */
export function splitPayment({
  priceCents,
  trueCostCents,
  alreadyCents,
  amountCents,
}: {
  priceCents: number;
  trueCostCents: number | null;
  alreadyCents: number;
  amountCents: number;
}): { costCents: number; donationCents: number } {
  const costBasis = trueCostCents == null ? priceCents : Math.min(priceCents, trueCostCents);
  const costCents = Math.max(0, Math.min(amountCents, costBasis - alreadyCents));
  return { costCents, donationCents: amountCents - costCents };
}

/** Paid, processing, refunded, balance and the next charge, for one registration. */
export function paymentSummary(
  totalCents: number,
  payments: Pick<PaymentRow, "amount_cents" | "status" | "refunded_cents">[],
  charges: Pick<ChargeRow, "due_on" | "amount_cents" | "status">[],
) {
  const paidCents = payments.filter((p) => p.status === "succeeded").reduce((s, p) => s + p.amount_cents, 0);
  const processingCents = payments.filter((p) => p.status === "processing").reduce((s, p) => s + p.amount_cents, 0);
  const refundedCents = payments.reduce((s, p) => s + p.refunded_cents, 0);
  const open = charges
    .filter((c) => c.status === "scheduled" || c.status === "failed" || c.status === "processing")
    .sort((a, b) => a.due_on.localeCompare(b.due_on));
  return {
    paidCents,
    processingCents,
    refundedCents,
    balanceCents: Math.max(0, totalCents - paidCents - processingCents),
    nextCharge: open.find((c) => c.status !== "processing") ?? null,
    failedCharge: open.find((c) => c.status === "failed") ?? null,
  };
}

/** A refund amount in dollars, up to what's left on the payment; or why not. */
export function parseRefundCents(amount: string, leftCents: number): number | string {
  const cents = parseDollars(amount);
  if (cents == null || cents <= 0) return "Give an amount in dollars";
  if (cents > leftCents) return `At most ${money(leftCents)} is left to refund on this payment`;
  return cents;
}
