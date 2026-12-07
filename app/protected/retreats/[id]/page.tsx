import Link from "next/link";
import { PhotoPrompt } from "@/components/photo-prompt";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ExternalLink, MapPin } from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import { loadRegionsAndChapters } from "@/lib/chapters";
import { formatEventDateRange, formatEventInstant, todayInZone } from "@/lib/format-date";
import { formatHealthDate } from "@/lib/health-requirements";
import {
  formatDueDate,
  isUnfinishedRegistration,
  REGISTRATION_COLUMNS,
  type MyPrecheck,
  type RegistrationRow,
} from "@/lib/retreat-registration";
import { MyRetreatRegistration } from "@/components/retreats/my-registration";
import { syncCheckoutSession, type SessionOutcome } from "@/lib/retreat-checkout";
import { isStripeConfigured } from "@/lib/stripe";
import {
  CHARGE_COLUMNS,
  METHOD_LABELS,
  PAYMENT_COLUMNS,
  paymentSummary,
  type ChargeRow,
  type PaymentRow,
} from "@/lib/retreat-payments";
import { PrecheckCard } from "@/components/retreats/precheck-card";
import { publicEventPath } from "@/lib/event-slug";
import {
  AUDIENCE_LABELS,
  fishingMapUrl,
  lodgingMapUrl,
  lodgingAddress,
  fishingAddress,
  loadRetreatPublicInfo,
  loadPriceOptions,
  loadViewerAudiences,
  regionName,
  RETREAT_DETAILS_COLUMNS,
  RETREAT_SESSION_COLUMNS,
  type RetreatDetails,
  type RetreatSession,
} from "@/lib/retreats";
import { RetreatPublicFacts } from "@/components/retreats/public-retreat";
import { RegionTag } from "@/components/region-tag";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

function ExternalLinkText({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-green-700 underline underline-offset-4 dark:text-green-500"
    >
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}

/**
 * One retreat for a signed-in person. The private details come straight
 * from retreat_details and retreat_sessions with the person's own client:
 * the database returns only what they may see (confirmed participants,
 * volunteers here, the leadership team for leadership sessions, the
 * retreat lead and admins), so this page has no rule of its own.
 */
async function RetreatLoader({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ registered?: string; checkout?: string }>;
}) {
  const { id } = await params;
  const { registered, checkout } = await searchParams;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) redirect("/auth/login");
  const userId = auth.claims.sub as string;

  // Back from Stripe Checkout: record the payment now rather than waiting
  // for the webhook (both are safe; whichever is first records it).
  let paid: SessionOutcome["state"] | null = null;
  if (checkout && /^cs_[A-Za-z0-9_]+$/.test(checkout)) {
    try {
      paid = (await syncCheckoutSession(checkout, userId)).state;
    } catch (err) {
      console.error("[retreat-checkout] sync on return failed:", err);
      paid = "unknown";
    }
  }

  const { data: retreat } = await supabase
    .from("events")
    .select("id, slug, name, region_id, starts_at, ends_at, timezone, description, status, is_published, refund_policy")
    .eq("id", eventId)
    .eq("kind", "retreat")
    .maybeSingle();
  if (!retreat) notFound();

  const [
    { data: details },
    { data: sessions },
    audiences,
    { data: manages },
    { regions },
    { data: registration, error: registrationError },
    prices,
    { data: spotsLeft },
    publicInfo,
  ] = await Promise.all([
    supabase.from("retreat_details").select(RETREAT_DETAILS_COLUMNS).eq("event_id", eventId).maybeSingle(),
    supabase.from("retreat_sessions").select(RETREAT_SESSION_COLUMNS).eq("event_id", eventId).order("starts_at"),
    loadViewerAudiences(supabase, eventId),
    supabase.rpc("can_manage_event", { p_event_id: eventId }),
    loadRegionsAndChapters(supabase),
    supabase.from("retreat_registrations").select(REGISTRATION_COLUMNS).eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
    loadPriceOptions(supabase, eventId),
    supabase.rpc("retreat_spots_left", { p_event_id: eventId }),
    loadRetreatPublicInfo(supabase, eventId),
  ]);
  // A failed lookup must not look like "not registered" (it would offer the form again).
  if (registrationError) throw new Error(`Couldn't load your registration: ${registrationError.message}`);
  const reg = (registration as RegistrationRow | null) ?? null;
  // Never paid: not a registration yet (see isUnfinishedRegistration).
  const unfinished = reg != null && isUnfinishedRegistration(reg);
  const [{ data: position }, { data: precheck }, { data: paymentRows }, { data: chargeRows }] = await Promise.all([
    reg?.status === "waitlisted"
      ? supabase.rpc("retreat_waitlist_position", { p_event_id: eventId })
      : Promise.resolve({ data: null }),
    reg?.status === "confirmed"
      ? supabase.rpc("my_retreat_precheck", { p_event_id: eventId })
      : Promise.resolve({ data: null }),
    reg
      ? supabase
          .from("retreat_payments")
          .select(PAYMENT_COLUMNS)
          .eq("registration_id", reg.id)
          .eq("payment_round", reg.payment_round)
          .order("created_at")
      : Promise.resolve({ data: [] }),
    reg
      ? supabase
          .from("retreat_scheduled_charges")
          .select(CHARGE_COLUMNS)
          .eq("registration_id", reg.id)
          .eq("payment_round", reg.payment_round)
          .order("due_on")
      : Promise.resolve({ data: [] }),
  ]);
  const payments = (paymentRows ?? []) as PaymentRow[];
  const charges = (chargeRows ?? []) as ChargeRow[];
  const summary = reg ? paymentSummary(reg.price_cents + reg.donation_cents, payments, charges) : null;
  const d = details as RetreatDetails | null;
  const sessionRows = (sessions ?? []) as RetreatSession[];
  const timezone = retreat.timezone as string;
  const onRetreat = audiences.length > 0 || Boolean(manages);
  const registrationOpen =
    retreat.status === "scheduled" &&
    Boolean(retreat.is_published) &&
    // eslint-disable-next-line react-hooks/purity -- Server Component: renders once per request.
    new Date(retreat.starts_at as string).getTime() > Date.now();
  const check = precheck as MyPrecheck | null;
  const today = todayInZone(timezone);
  // Once the pre-check is open: the photo prompt (or "on file", with a
  // way to replace it).
  let photoPrompt: { name: string; initials: string; url: string | null } | null = null;
  if (check && today >= check.opens_on) {
    const { data: me } = await supabase.from("profiles").select("first_name, last_name, photo_path").eq("id", userId).maybeSingle();
    if (me) {
      photoPrompt = {
        name: [me.first_name, me.last_name].filter(Boolean).join(" "),
        initials: initialsOf(me.first_name as string | null, me.last_name as string | null),
        url: me.photo_path ? ((await loadPhotoUrls(supabase, [userId])).get(userId) ?? null) : null,
      };
    }
  }
  const here = `/protected/retreats/${eventId}`;
  const fishingMap = d ? fishingMapUrl(d) : null;
  const lodgingMap = d ? lodgingMapUrl(d) : null;
  const lodgingLine = d ? lodgingAddress(d) : null;
  const fishingLine = d ? fishingAddress(d) : null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold">{retreat.name as string}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <RegionTag region={regionName(retreat.region_id as number, regions)} />
          <span>{formatEventDateRange(retreat.starts_at as string, retreat.ends_at as string | null, timezone)}</span>
        </div>
        {retreat.status === "cancelled" && (
          <p className="rounded-md border border-red-500/50 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-400">
            This retreat has been cancelled.
          </p>
        )}
        {onRetreat && (
          <p className="text-sm text-muted-foreground">
            {manages && audiences.length === 0
              ? "You manage this retreat, so you see everything below."
              : `You're here as: ${audiences.map((a) => AUDIENCE_LABELS[a].toLowerCase()).join(", ")}.`}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={publicEventPath(retreat.slug as string)}>Public page</Link>
          </Button>
          {Boolean(manages) && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/protected/admin/retreats/${eventId}`}>Setup</Link>
            </Button>
          )}
        </div>
      </div>

      {(registered === "confirmed" || registered === "waitlisted") && reg && !unfinished && (
        <p role="status" className="rounded-md bg-accent p-3 text-sm">
          {registered === "confirmed"
            ? "You're registered and confirmed. We've emailed you the details."
            : "You're on the waitlist. We've emailed you to say so."}
        </p>
      )}

      {paid && (
        <p role="status" className="rounded-md bg-accent p-3 text-sm">
          {paid === "succeeded"
            ? "Payment received. Thank you! Stripe emails you a receipt."
            : paid === "processing"
              ? "Your bank payment is on its way. It takes a few business days to clear, and your spot is held until it does."
              : paid === "failed"
                ? "That payment didn't go through. You can try again below."
                : paid === "open"
                  ? "Your payment isn't complete yet. If you closed the checkout, you can start again below."
                  : "We couldn't confirm that payment just now. If you paid, it'll show here shortly."}
        </p>
      )}

      {unfinished ? (
        registrationOpen && (
          <Card className="border-l-4 border-l-amber-500">
            <CardHeader>
              <CardTitle>You haven&apos;t finished registering</CardTitle>
              <CardDescription>
                {reg.payment_problem
                  ? `${reg.payment_problem}, so you're not registered yet.`
                  : "You started registering but didn't pay, so you're not registered yet and no spot is held for you."}{" "}
                {typeof spotsLeft === "number" && spotsLeft <= 0
                  ? "It's full right now: starting over puts you on the waitlist."
                  : "Spots go to whoever pays first."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {!(typeof spotsLeft === "number" && spotsLeft <= 0) && (
                <Button asChild>
                  <Link href={`${here}/pay`}>Continue to payment</Link>
                </Button>
              )}
              <Button asChild variant="outline">
                <Link href={`${here}/register`}>Start over</Link>
              </Button>
            </CardContent>
          </Card>
        )
      ) : reg ? (
        <MyRetreatRegistration
          eventId={eventId}
          registration={reg}
          waitlistPosition={typeof position === "number" ? position : null}
          offerExpiresLabel={reg.offer_expires_at ? formatEventInstant(reg.offer_expires_at, timezone) : null}
          priceOptions={prices}
          canRegisterAgain={registrationOpen}
          refundPolicy={(retreat.refund_policy as string | null) ?? null}
          payment={{
            enabled: isStripeConfigured(),
            paidCents: summary!.paidCents,
            processingCents: summary!.processingCents,
            refundedCents: summary!.refundedCents,
            balanceCents: summary!.balanceCents,
            charges: charges
              .filter((c) => c.status !== "cancelled")
              .map((c) => ({
                id: c.id,
                label: `Payment ${c.seq} of ${c.of_count}`,
                dueLabel: formatDueDate(c.due_on),
                amountCents: c.amount_cents,
                status: c.status,
                failure: c.failure_message,
              })),
            payments: payments
              .filter((p) => p.status !== "failed")
              .map((p) => ({
                id: p.id,
                dateLabel: formatEventInstant(p.paid_at ?? p.created_at, timezone),
                amountCents: p.amount_cents,
                donationCents: p.donation_cents,
                refundedCents: p.refunded_cents,
                status: p.status,
                method: p.method ? (METHOD_LABELS[p.method] ?? p.method) : null,
                receiptUrl: p.receipt_url,
              })),
          }}
        />
      ) : (
        registrationOpen &&
        audiences.length === 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Register</CardTitle>
              <CardDescription>
                {typeof spotsLeft === "number"
                  ? spotsLeft > 0
                    ? `${spotsLeft} spot${spotsLeft === 1 ? "" : "s"} left.`
                    : "Full right now: you can join the waitlist without paying anything."
                  : "Spots go to whoever pays first."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild>
                <Link href={`${here}/register`}>
                  {typeof spotsLeft === "number" && spotsLeft <= 0 ? "Join the waitlist" : "Register"}
                </Link>
              </Button>
            </CardContent>
          </Card>
        )
      )}

      {check && (
        <PrecheckCard
          eventId={eventId}
          phase={today < check.opens_on ? "not_open" : today > check.due_on ? "overdue" : "open"}
          state={check.state}
          opensLabel={formatDueDate(check.opens_on)}
          dueLabel={formatDueDate(check.due_on)}
          formSignedLabel={check.form_signed_at ? formatHealthDate(check.form_signed_at) : null}
          newFormHref={`/protected/profile/medical/new?next=${encodeURIComponent(here)}`}
        />
      )}

      {photoPrompt && (
        <PhotoPrompt where="precheck" userId={userId} name={photoPrompt.name} initials={photoPrompt.initials} photoUrl={photoPrompt.url} />
      )}

      {!onRetreat ? (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6 text-sm">
            <RetreatPublicFacts info={publicInfo} timezone={timezone} />
            <p className="text-muted-foreground">
              The full addresses, maps and meeting links are shared with confirmed participants and the volunteers at
              this retreat.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Where</CardTitle>
              <CardDescription>For the people on this retreat only. Please don&apos;t share it.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 text-sm">
              {!d || (!d.lodging_name && !lodgingLine && !d.fishing_name && !fishingMap) ? (
                <p className="text-muted-foreground">Details coming soon.</p>
              ) : (
                <dl className="grid gap-3 sm:grid-cols-[8rem_1fr]">
                  {(d.lodging_name || lodgingLine) && (
                    <>
                      <dt className="font-medium text-muted-foreground">Lodging</dt>
                      <dd className="flex flex-col gap-0.5">
                        {d.lodging_name && <span>{d.lodging_name}</span>}
                        {lodgingLine && <span className="text-muted-foreground">{lodgingLine}</span>}
                        {lodgingMap && (
                          <span>
                            <ExternalLinkText href={lodgingMap}>Map</ExternalLinkText>
                          </span>
                        )}
                      </dd>
                    </>
                  )}
                  {(d.fishing_name || fishingMap) && (
                    <>
                      <dt className="font-medium text-muted-foreground">Fishing</dt>
                      <dd className="flex flex-col gap-0.5">
                        {d.fishing_name && <span>{d.fishing_name}</span>}
                        {fishingLine && <span className="text-muted-foreground">{fishingLine}</span>}
                        {fishingMap && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="size-3.5 text-muted-foreground" aria-hidden />
                            <ExternalLinkText href={fishingMap}>
                              {d.fishing_latitude != null ? "Open the pin in Google Maps" : "Map"}
                            </ExternalLinkText>
                          </span>
                        )}
                      </dd>
                    </>
                  )}
                </dl>
              )}
              {d?.photos_url && (
                <p>
                  <ExternalLinkText href={d.photos_url}>Shared photo album</ExternalLinkText>
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Virtual sessions</CardTitle>
            </CardHeader>
            <CardContent className="text-sm">
              {sessionRows.length === 0 ? (
                <p className="text-muted-foreground">None scheduled for you yet.</p>
              ) : (
                <ul className="flex flex-col divide-y">
                  {sessionRows.map((s) => (
                    <li key={s.id} className="flex flex-col gap-0.5 py-3 first:pt-0 last:pb-0">
                      <span className="font-medium">{s.title}</span>
                      <span className="text-muted-foreground">
                        {s.ends_at
                          ? formatEventDateRange(s.starts_at, s.ends_at, timezone)
                          : formatEventInstant(s.starts_at, timezone)}
                        {manages ? ` · for ${AUDIENCE_LABELS[s.audience].toLowerCase()}` : ""}
                      </span>
                      {s.meeting_url ? (
                        <span>
                          <ExternalLinkText href={s.meeting_url}>Join the meeting</ExternalLinkText>
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Meeting link coming soon.</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}

      {retreat.description && (
        <p className="whitespace-pre-line text-sm text-muted-foreground">{retreat.description as string}</p>
      )}
    </div>
  );
}

export default function RetreatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ registered?: string; checkout?: string }>;
}) {
  return (
    <div className="flex w-full max-w-2xl flex-1 flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RetreatLoader params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
