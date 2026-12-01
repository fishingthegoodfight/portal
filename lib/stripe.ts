import Stripe from "stripe";

/**
 * The Stripe client, server-only (STRIPE_SECRET_KEY has no NEXT_PUBLIC_
 * prefix; don't import this from a "use client" file). Test mode or live
 * is whichever key is set. The API version is the one this SDK release is
 * pinned to.
 */
let client: Stripe | null = null;

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  client ??= new Stripe(key, { appInfo: { name: "FTGF portal" } });
  return client;
}

export const isStripeConfigured = () => Boolean(process.env.STRIPE_SECRET_KEY);
