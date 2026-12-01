import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";

import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/stripe";
import { handleStripeEvent } from "@/lib/retreat-checkout";

/**
 * Stripe's webhook. Every request must carry Stripe's signature for
 * STRIPE_WEBHOOK_SECRET, checked against the raw body before anything is
 * read from it. Each event is recorded in stripe_webhook_events, and one
 * already processed is acknowledged without doing anything, so a repeated
 * delivery is harmless (and the handlers are safe to repeat anyway). A
 * failure returns 500 so Stripe retries it later.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[stripe-webhook] STRIPE_WEBHOOK_SECRET is not set");
    return NextResponse.json({ error: "Not configured" }, { status: 500 });
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing signature" }, { status: 400 });

  const body = await request.text();
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, signature, secret);
  } catch (err) {
    console.warn("[stripe-webhook] bad signature:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Bad signature" }, { status: 400 });
  }

  const admin = createAdminClient();
  await admin.from("stripe_webhook_events").upsert({ id: event.id, type: event.type }, { onConflict: "id", ignoreDuplicates: true });
  const { data: seen } = await admin.from("stripe_webhook_events").select("processed_at").eq("id", event.id).maybeSingle();
  if (seen?.processed_at) return NextResponse.json({ ok: true, duplicate: true });

  try {
    await handleStripeEvent(event);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[stripe-webhook] ${event.type} ${event.id} failed:`, message);
    await admin.from("stripe_webhook_events").update({ last_error: message.slice(0, 1000) }).eq("id", event.id);
    return NextResponse.json({ error: "Processing failed" }, { status: 500 });
  }
  await admin
    .from("stripe_webhook_events")
    .update({ processed_at: new Date().toISOString(), last_error: null })
    .eq("id", event.id);
  return NextResponse.json({ ok: true });
}
