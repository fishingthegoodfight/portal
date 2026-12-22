import type { SupabaseClient } from "@supabase/supabase-js";

import { money } from "@/lib/retreat-payments";
import { formatPhoneNumber } from "@/lib/phone";

/**
 * Retreat gifts: someone paid a price above the one marked "true cost", or
 * added a donation. Which registrations count is the retreat_gifts view's
 * decision (the 2026-12-22 "Thank-yous for retreat gifts" entry in
 * schema-changes.sql); this is the row shape, the wording, and loading them
 * for Admin → Thank-yous and the daily email.
 */

export const THANK_YOUS_PATH = "/protected/admin/thank-yous";

export const THANKS_METHODS = ["call", "email", "text", "card", "in_person", "not_needed"] as const;
export type ThanksMethod = (typeof THANKS_METHODS)[number];

/** The buttons, and how a recorded one reads. */
export const THANKS_METHOD_LABELS: Record<ThanksMethod, { button: string; done: string }> = {
  call: { button: "Called", done: "Thanked by phone" },
  email: { button: "Emailed", done: "Thanked by email" },
  text: { button: "Texted", done: "Thanked by text" },
  card: { button: "Sent a card", done: "Thanked with a card" },
  in_person: { button: "In person", done: "Thanked in person" },
  not_needed: { button: "Not needed", done: "No thank-you needed" },
};

type GiftRow = {
  registration_id: number;
  payment_round: number;
  event_id: number;
  user_id: string | null;
  status: string;
  price_label: string;
  price_cents: number;
  true_cost_cents: number | null;
  above_true_cost_cents: number;
  extra_donation_cents: number;
  first_paid_at: string;
  paid_cents: number;
  refunded_cents: number;
  emailed_at: string | null;
  thanked_at: string | null;
  thanked_by: string | null;
  method: ThanksMethod | null;
  note: string | null;
};

export type RetreatGift = GiftRow & {
  retreatName: string;
  name: string;
  email: string;
  phone: string;
  /** Mailing address lines, for a card; empty when there's none on file. */
  address: string[];
  thankedByName: string | null;
};

export const giftTotalCents = (g: Pick<GiftRow, "above_true_cost_cents" | "extra_donation_cents">) =>
  g.above_true_cost_cents + g.extra_donation_cents;

/** Its anchor on the Thank-yous page. */
export const giftKey = (g: Pick<GiftRow, "registration_id" | "payment_round">) =>
  `gift-${g.registration_id}-${g.payment_round}`;

/** "Chose Option 7, $1,750 ($500 above the true cost) · added a $100 donation" */
export function describeGift(g: GiftRow): string {
  return [
    g.above_true_cost_cents > 0 &&
      `Chose ${g.price_label}, ${money(g.price_cents)} (${money(g.above_true_cost_cents)} above the true cost)`,
    g.extra_donation_cents > 0 && `Added a ${money(g.extra_donation_cents)} donation`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What to know before thanking them: still paying, cancelled, refunded. */
export function giftCaveats(g: GiftRow): string[] {
  const owed = g.price_cents + g.extra_donation_cents - g.paid_cents;
  return [
    g.status === "cancelled" ? "registration cancelled" : null,
    g.status !== "cancelled" && owed > 0 ? `paying over time, ${money(g.paid_cents)} so far` : null,
    g.refunded_cents > 0 ? `${money(g.refunded_cents)} refunded` : null,
  ].filter((c): c is string => c != null);
}

/** Every gift, newest first. `client` is an admin's own session, or the
 * service role (the daily email). Throws if anything can't be read. */
export async function loadRetreatGifts(client: SupabaseClient, options: { toThankOnly?: boolean } = {}): Promise<RetreatGift[]> {
  let query = client.from("retreat_gifts").select("*").order("first_paid_at", { ascending: false });
  if (options.toThankOnly) query = query.is("thanked_at", null);
  const { data, error } = await query;
  if (error) throw new Error(`loading retreat gifts: ${error.message}`);
  const rows = (data ?? []) as GiftRow[];
  if (rows.length === 0) return [];

  const personIds = [...new Set(rows.flatMap((r) => [r.user_id, r.thanked_by]).filter((id): id is string => Boolean(id)))];
  const [events, people] = await Promise.all([
    client.from("events").select("id, name").in("id", [...new Set(rows.map((r) => r.event_id))]),
    personIds.length
      ? client
          .from("profiles")
          .select("id, first_name, last_name, email, phone, address_line1, address_line2, city, state, postal_code")
          .in("id", personIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (events.error) throw new Error(`loading the gifts' retreats: ${events.error.message}`);
  if (people.error) throw new Error(`loading who gave: ${people.error.message}`);
  const eventName = new Map((events.data ?? []).map((e) => [e.id as number, e.name as string]));
  const personById = new Map(((people.data ?? []) as Record<string, string | null>[]).map((p) => [p.id as string, p]));
  const nameOf = (p: Record<string, string | null> | undefined) =>
    p ? [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.email || "Someone" : null;

  return rows.map((r) => {
    const p = r.user_id ? personById.get(r.user_id) : undefined;
    return {
      ...r,
      retreatName: eventName.get(r.event_id) ?? "a retreat",
      name: nameOf(p) ?? "Account removed",
      email: p?.email ?? "",
      phone: formatPhoneNumber(p?.phone ?? ""),
      address: p?.address_line1
        ? [
            p.address_line1,
            p.address_line2 ?? "",
            [[p.city, p.state].filter(Boolean).join(", "), p.postal_code].filter(Boolean).join(" "),
          ].filter(Boolean)
        : [],
      thankedByName: r.thanked_by ? nameOf(personById.get(r.thanked_by)) : null,
    };
  });
}
