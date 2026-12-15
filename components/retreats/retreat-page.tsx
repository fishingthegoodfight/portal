import Link from "next/link";
import { MeetYourTeam } from "@/components/retreats/meet-your-team";
import { CalendarDays, ExternalLink, Fish, House, Images, MapPin, Video, Wallet } from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import { createAnonClient } from "@/lib/supabase/anon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RegionTag } from "@/components/region-tag";
import { EventPhotoBanner } from "@/components/event-photo-banner";
import { PhotoPrompt } from "@/components/photo-prompt";
import { MyRetreatRegistration } from "@/components/retreats/my-registration";
import { PrecheckCard } from "@/components/retreats/precheck-card";
import { dateInZone, formatEventDateRange, formatEventInstant, todayInZone } from "@/lib/format-date";
import { formatHealthDate } from "@/lib/health-requirements";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { loadPublicRegionsAndChapters, type PublicEvent } from "@/lib/public-events";
import { syncCheckoutSession, type SessionOutcome } from "@/lib/retreat-checkout";
import {
  CHARGE_COLUMNS,
  METHOD_LABELS,
  money,
  PAYMENT_COLUMNS,
  paymentPlans,
  paymentSummary,
  type ChargeRow,
  type PaymentRow,
} from "@/lib/retreat-payments";
import {
  formatDueDate,
  isUnfinishedRegistration,
  REGISTRATION_COLUMNS,
  type MyPrecheck,
  type RegistrationRow,
} from "@/lib/retreat-registration";
import {
  AUDIENCE_LABELS,
  balanceDueDate,
  fishingAddress,
  fishingMapUrl,
  formatPrice,
  loadPriceOptions,
  loadRetreatPublicInfo,
  loadViewerAudiences,
  lodgingAddress,
  lodgingMapUrl,
  regionName,
  RETREAT_DETAILS_COLUMNS,
  RETREAT_SESSION_COLUMNS,
  townLabel,
  type PriceOption,
  type RetreatDetails,
  type RetreatPublicInfo,
  type RetreatSession,
} from "@/lib/retreats";
import { withNext } from "@/lib/safe-next";
import { isStripeConfigured } from "@/lib/stripe";

/** "8 spots left", "1 spot left", "Full", or null with no limit. */
export function retreatSpotsLabel(spotsLeft: number | null): string | null {
  if (spotsLeft == null) return null;
  if (spotsLeft <= 0) return "Full";
  return `${spotsLeft} spot${spotsLeft === 1 ? "" : "s"} left`;
}

function ExternalLinkText({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-medium text-green-700 underline underline-offset-4 dark:text-green-500"
    >
      {children}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}

/** One fact about the retreat in its own box, with a bold title. */
function InfoBox({
  icon: Icon,
  title,
  wide,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={`flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm ${wide ? "sm:col-span-2" : ""}`}>
      <h2 className="flex items-center gap-2 font-semibold">
        <Icon className="size-4 text-green-700 dark:text-green-500" aria-hidden />
        {title}
      </h2>
      <div className="flex flex-col gap-1 leading-relaxed">{children}</div>
    </section>
  );
}

/** What it costs, without the individual options (those are on the form):
 * the range, the true cost, and whether it can be spread out. */
function costLines(prices: PriceOption[], info: RetreatPublicInfo | null, event: PublicEvent): string[] {
  if (prices.length === 0) return [];
  const amounts = prices.map((p) => p.amount_cents);
  const low = Math.min(...amounts);
  const high = Math.max(...amounts);
  const label = (c: number) => (c === 0 ? "Free" : formatPrice(c));
  const lines = [
    low === high
      ? label(low)
      : `${label(low)} to ${label(high)}: you choose the option that fits. Every option gets the same retreat.`,
  ];
  const trueCost = prices.find((p) => p.is_true_cost);
  if (trueCost && low !== high) lines.push(`The true cost per person is ${formatPrice(trueCost.amount_cents)}.`);
  // Payment plans, worked out for the true cost (or the top price).
  const basis = trueCost?.amount_cents ?? high;
  if (basis > 0) {
    const plans = paymentPlans({
      totalCents: basis,
      depositCents: info?.deposit_cents ?? null,
      balanceDueOn: balanceDueDate({
        balance_due_date: info?.balance_due_date ?? null,
        starts_at: event.starts_at,
        timezone: event.timezone,
      }),
      today: dateInZone(new Date(), event.timezone),
    });
    const deposit = plans.find((p) => p.key === "deposit");
    const monthly = plans.filter((p) => p.plan === "installments");
    const ways = [
      deposit ? `a ${money(deposit.todayCents)} deposit now and the rest by ${formatDueDate(deposit.schedule[0].due_on)}` : null,
      monthly.length > 0 ? `up to ${monthly.length + 1} monthly payments` : null,
    ].filter(Boolean);
    lines.push(
      ways.length > 0
        ? `Pay in full, or spread it out: ${ways.join(", or ")}. Card or bank account.`
        : "Paid in full when you register, by card or bank account.",
    );
  }
  return lines;
}

/**
 * A retreat's one page, at /events/[slug] (and, for an unpublished one, at
 * /protected/retreats/[id] for the people managing it). Everyone sees the
 * public facts: dates, spots, cost, the lodging and the water by name and
 * town, the public participant sessions and the description. Signed in, the
 * same page adds what's theirs: their registration and payments, the
 * pre-retreat check-in, and for the people on the retreat the addresses, maps,
 * meeting links and photo album. The private details come straight from
 * retreat_details and retreat_sessions with the person's own client, so the
 * database decides what they may see; this page has no rule of its own.
 */
export async function RetreatPage({
  event,
  past,
  published,
  flash,
}: {
  event: PublicEvent;
  past: boolean;
  published: boolean;
  /** ?registered= and ?checkout= on the way back from registering or Stripe. */
  flash: { registered?: string; checkout?: string };
}) {
  const eventId = event.id;
  const timezone = event.timezone;
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const userId = (auth?.claims?.sub as string | undefined) ?? null;
  // Signed in, read as them (a manager can see an unpublished retreat);
  // otherwise as anon, which sees only what's public.
  const reader = userId ? supabase : createAnonClient();

  // Back from Stripe Checkout: record the payment now rather than waiting
  // for the webhook (both are safe; whichever is first records it).
  let paid: SessionOutcome["state"] | null = null;
  if (userId && flash.checkout && /^cs_[A-Za-z0-9_]+$/.test(flash.checkout)) {
    try {
      paid = (await syncCheckoutSession(flash.checkout, userId)).state;
    } catch (err) {
      console.error("[retreat-checkout] sync on return failed:", err);
      paid = "unknown";
    }
  }

  const [prices, { regions }, { data: spotsData }, info] = await Promise.all([
    loadPriceOptions(reader, eventId),
    loadPublicRegionsAndChapters(),
    reader.rpc("retreat_spots_left", { p_event_id: eventId }),
    loadRetreatPublicInfo(reader, eventId),
  ]);
  const spotsLeft = typeof spotsData === "number" ? spotsData : null;
  const full = spotsLeft != null && spotsLeft <= 0;
  const cancelled = event.status === "cancelled";
  // eslint-disable-next-line react-hooks/purity -- Server Component: renders once per request.
  const registrationOpen = published && !cancelled && !past && new Date(event.starts_at).getTime() > Date.now();

  // ---- What's theirs (signed in only) ----
  const [
    { data: detailsRow },
    { data: sessionRows },
    audiences,
    { data: managesData },
    { data: registration, error: registrationError },
    { data: extra },
  ] = userId
    ? await Promise.all([
        supabase.from("retreat_details").select(RETREAT_DETAILS_COLUMNS).eq("event_id", eventId).maybeSingle(),
        supabase.from("retreat_sessions").select(RETREAT_SESSION_COLUMNS).eq("event_id", eventId).order("starts_at"),
        loadViewerAudiences(supabase, eventId),
        supabase.rpc("can_manage_event", { p_event_id: eventId }),
        supabase.from("retreat_registrations").select(REGISTRATION_COLUMNS).eq("event_id", eventId).eq("user_id", userId).maybeSingle(),
        supabase.from("events").select("refund_policy").eq("id", eventId).maybeSingle(),
      ])
    : [{ data: null }, { data: null }, [], { data: false }, { data: null, error: null }, { data: null }];
  // A failed lookup must not look like "not registered" (it would offer the form again).
  if (registrationError) throw new Error(`Couldn't load your registration: ${registrationError.message}`);
  const manages = Boolean(managesData);
  const onRetreat = audiences.length > 0 || manages;
  const reg = (registration as RegistrationRow | null) ?? null;
  // Never paid: not a registration yet (see isUnfinishedRegistration).
  const unfinished = reg != null && isUnfinishedRegistration(reg);
  const d = (detailsRow as RetreatDetails | null) ?? null;
  const sessions = (sessionRows ?? []) as RetreatSession[];

  const [{ data: position }, { data: precheck }, { data: paymentRows }, { data: chargeRows }] =
    reg && userId
      ? await Promise.all([
          reg.status === "waitlisted"
            ? supabase.rpc("retreat_waitlist_position", { p_event_id: eventId })
            : Promise.resolve({ data: null }),
          reg.status === "confirmed"
            ? supabase.rpc("my_retreat_precheck", { p_event_id: eventId })
            : Promise.resolve({ data: null }),
          supabase
            .from("retreat_payments")
            .select(PAYMENT_COLUMNS)
            .eq("registration_id", reg.id)
            .eq("payment_round", reg.payment_round)
            .order("created_at"),
          supabase
            .from("retreat_scheduled_charges")
            .select(CHARGE_COLUMNS)
            .eq("registration_id", reg.id)
            .eq("payment_round", reg.payment_round)
            .order("due_on"),
        ])
      : [{ data: null }, { data: null }, { data: [] }, { data: [] }];
  const payments = (paymentRows ?? []) as PaymentRow[];
  const charges = (chargeRows ?? []) as ChargeRow[];
  const summary = reg ? paymentSummary(reg.price_cents + reg.donation_cents, payments, charges) : null;
  const check = precheck as MyPrecheck | null;
  const today = todayInZone(timezone);

  // Once the pre-check is open: the photo prompt (or "on file", with a way to replace it).
  let photoPrompt: { name: string; initials: string; url: string | null } | null = null;
  if (userId && check && today >= check.opens_on) {
    const { data: me } = await supabase.from("profiles").select("first_name, last_name, photo_path").eq("id", userId).maybeSingle();
    if (me) {
      photoPrompt = {
        name: [me.first_name, me.last_name].filter(Boolean).join(" "),
        initials: initialsOf(me.first_name as string | null, me.last_name as string | null),
        url: me.photo_path ? ((await loadPhotoUrls(supabase, [userId])).get(userId) ?? null) : null,
      };
    }
  }

  const registerPath = `/protected/retreats/${eventId}/register`;
  const payPath = `/protected/retreats/${eventId}/pay`;
  const registeredHere = reg != null && !unfinished;
  // Someone who could still sign up: not registered, not on the team.
  const prospect = !registeredHere && audiences.length === 0;
  const showCta = prospect && !unfinished && registrationOpen;
  const ctaLabel = full ? "Join the waitlist" : "Register";
  const cost = costLines(prices, info, event);
  const lodgingTown = townLabel(info?.lodging_city, info?.lodging_state);
  const fishingTown = townLabel(info?.fishing_city, info?.fishing_state);
  const lodgingLine = d ? lodgingAddress(d) : null;
  const fishingLine = d ? fishingAddress(d) : null;
  const lodgingMap = d ? lodgingMapUrl(d) : null;
  const fishingMap = d ? fishingMapUrl(d) : null;
  const lodgingName = d?.lodging_name ?? info?.lodging_name ?? null;
  const fishingName = d?.fishing_name ?? info?.fishing_name ?? null;
  const tagline = d?.summary ?? info?.summary ?? null;
  // The people on the retreat see their own sessions, with links; everyone
  // else, the participant sessions marked public.
  const publicSessions = info?.sessions ?? [];

  const ctaButtons = !showCta ? null : prices.length === 0 ? (
    <p className="text-sm text-muted-foreground">Registration opens soon.</p>
  ) : userId ? (
    <Button asChild size="lg" className="w-fit">
      <Link href={registerPath}>{ctaLabel}</Link>
    </Button>
  ) : (
    <div className="flex flex-wrap gap-2">
      <Button asChild size="lg">
        <Link href={withNext("/auth/login", registerPath)}>Sign in to {full ? "join the waitlist" : "register"}</Link>
      </Button>
      <Button asChild size="lg" variant="outline">
        <Link href={withNext("/auth/sign-up", registerPath)}>Create an account</Link>
      </Button>
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {/* ---- Header ---- */}
      <Card className="overflow-hidden">
        <EventPhotoBanner path={event.photo_path} />
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <RegionTag region={regionName(event.region_id, regions)} />
            {!published && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Not published yet</span>
            )}
          </div>
          <CardTitle className="text-2xl md:text-3xl">{event.name}</CardTitle>
          <CardDescription className="text-base">
            {formatEventDateRange(event.starts_at, event.ends_at, timezone)}
            {showCta && spotsLeft != null && <> · {retreatSpotsLabel(spotsLeft)}</>}
          </CardDescription>
          {tagline && <p className="text-base leading-relaxed">{tagline}</p>}
          {onRetreat && (
            <p className="text-sm text-muted-foreground">
              {manages && audiences.length === 0
                ? "You manage this retreat, so you see everything below."
                : `You're here as: ${audiences.map((a) => AUDIENCE_LABELS[a].toLowerCase()).join(", ")}.`}
            </p>
          )}
          {(ctaButtons || manages) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {ctaButtons}
              {manages && (
                <Button asChild variant="outline" size={showCta ? "lg" : "default"}>
                  <Link href={`/protected/admin/retreats/${eventId}`}>Setup</Link>
                </Button>
              )}
            </div>
          )}
        </CardHeader>
      </Card>

      {/* ---- Where things stand ---- */}
      {cancelled && (
        <div role="status" className="rounded-md border border-red-500/50 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-400">
          <p className="font-semibold">This retreat has been cancelled.</p>
          {event.cancellation_reason && <p className="mt-1 whitespace-pre-line">{event.cancellation_reason}</p>}
        </div>
      )}
      {past && (
        <p role="status" className="rounded-md border bg-muted p-3 text-sm">
          This retreat has already happened.
        </p>
      )}
      {(flash.registered === "confirmed" || flash.registered === "waitlisted") && registeredHere && (
        <p role="status" className="rounded-md bg-accent p-3 text-sm">
          {flash.registered === "confirmed"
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

      {unfinished && registrationOpen && (
        <Card className="border-l-4 border-l-amber-500">
          <CardHeader>
            <CardTitle>You haven&apos;t finished registering</CardTitle>
            <CardDescription>
              {reg.payment_problem
                ? `${reg.payment_problem}, so you're not registered yet.`
                : "You started registering but didn't pay, so you're not registered yet and no spot is held for you."}{" "}
              {full ? "It's full right now: starting over puts you on the waitlist." : "Spots go to whoever pays first."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {!full && (
              <Button asChild>
                <Link href={payPath}>Continue to payment</Link>
              </Button>
            )}
            <Button asChild variant="outline">
              <Link href={registerPath}>Change your registration</Link>
            </Button>
          </CardContent>
        </Card>
      )}

      {registeredHere && (
        <MyRetreatRegistration
          eventId={eventId}
          registration={reg}
          waitlistPosition={typeof position === "number" ? position : null}
          offerExpiresLabel={reg.offer_expires_at ? formatEventInstant(reg.offer_expires_at, timezone) : null}
          priceOptions={prices}
          canRegisterAgain={registrationOpen}
          refundPolicy={(extra?.refund_policy as string | null) ?? null}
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
      )}

      {check && userId && (
        <PrecheckCard
          eventId={eventId}
          phase={today < check.opens_on ? "not_open" : today > check.due_on ? "overdue" : "open"}
          state={check.state}
          opensLabel={formatDueDate(check.opens_on)}
          dueLabel={formatDueDate(check.due_on)}
          formSignedLabel={check.form_signed_at ? formatHealthDate(check.form_signed_at) : null}
          newFormHref={`/protected/profile/medical/new?next=${encodeURIComponent(`/protected/retreats/${eventId}`)}`}
        />
      )}

      {photoPrompt && userId && (
        <PhotoPrompt where="precheck" userId={userId} name={photoPrompt.name} initials={photoPrompt.initials} photoUrl={photoPrompt.url} />
      )}

      {/* ---- The facts, one box each ---- */}
      <div className="grid gap-3 sm:grid-cols-2">
        <InfoBox icon={CalendarDays} title="When">
          <p>{formatEventDateRange(event.starts_at, event.ends_at, timezone)}</p>
          {showCta && spotsLeft != null && (
            <p className={full ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground"}>
              {full ? "Full right now: you can join the waitlist without paying anything." : retreatSpotsLabel(spotsLeft)}
            </p>
          )}
        </InfoBox>

        {prospect && cost.length > 0 && !past && !cancelled && (
          <InfoBox icon={Wallet} title="Cost">
            <p className="font-medium">{cost[0]}</p>
            {cost.slice(1).map((line) => (
              <p key={line} className="text-muted-foreground">
                {line}
              </p>
            ))}
          </InfoBox>
        )}

        {(lodgingName || lodgingTown) && (
          <InfoBox icon={House} title="Staying at">
            {lodgingName && <p className="font-medium">{lodgingName}</p>}
            {onRetreat && lodgingLine ? (
              <p className="text-muted-foreground">{lodgingLine}</p>
            ) : (
              lodgingTown && <p className="text-muted-foreground">{lodgingTown}</p>
            )}
            {onRetreat && lodgingMap && (
              <p>
                <ExternalLinkText href={lodgingMap}>Map</ExternalLinkText>
              </p>
            )}
          </InfoBox>
        )}

        {(fishingName || fishingTown) && (
          <InfoBox icon={Fish} title="Fishing">
            {fishingName && <p className="font-medium">{fishingName}</p>}
            {onRetreat && fishingLine ? (
              <p className="text-muted-foreground">{fishingLine}</p>
            ) : (
              fishingTown && <p className="text-muted-foreground">{fishingTown}</p>
            )}
            {onRetreat && fishingMap && (
              <p className="inline-flex items-center gap-1">
                <MapPin className="size-3.5 text-muted-foreground" aria-hidden />
                <ExternalLinkText href={fishingMap}>
                  {d?.fishing_latitude != null ? "Open the pin in Google Maps" : "Map"}
                </ExternalLinkText>
              </p>
            )}
          </InfoBox>
        )}

        {onRetreat ? (
          <InfoBox icon={Video} title="Virtual sessions" wide>
            {sessions.length === 0 ? (
              <p className="text-muted-foreground">None scheduled for you yet.</p>
            ) : (
              <ul className="flex flex-col divide-y">
                {sessions.map((s) => (
                  <li key={s.id} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0">
                    <span className="font-medium">{s.title}</span>
                    <span className="text-muted-foreground">
                      {s.ends_at ? formatEventDateRange(s.starts_at, s.ends_at, timezone) : formatEventInstant(s.starts_at, timezone)}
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
          </InfoBox>
        ) : (
          publicSessions.length > 0 && (
            <InfoBox icon={Video} title="Virtual sessions" wide>
              <ul className="flex flex-col divide-y">
                {publicSessions.map((s) => (
                  <li key={`${s.title}-${s.starts_at}`} className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0">
                    <span className="font-medium">{s.title}</span>
                    <span className="text-muted-foreground">
                      {s.ends_at ? formatEventDateRange(s.starts_at, s.ends_at, timezone) : formatEventInstant(s.starts_at, timezone)} ·
                      online
                    </span>
                  </li>
                ))}
              </ul>
            </InfoBox>
          )
        )}

        {onRetreat && d?.photos_url && (
          <InfoBox icon={Images} title="Shared photo album" wide>
            <p>
              <ExternalLinkText href={d.photos_url}>Open the album</ExternalLinkText>
            </p>
            <p className="text-muted-foreground">For the people on this retreat only. Please don&apos;t share it.</p>
          </InfoBox>
        )}
      </div>

      {!onRetreat && !past && !cancelled && (
        <p className="-mt-3 text-xs text-muted-foreground">
          Full addresses, maps and meeting links are shared with confirmed participants.
        </p>
      )}
      {onRetreat && (
        <p className="-mt-3 text-xs text-muted-foreground">
          Addresses, maps and links are for the people on this retreat only. Please don&apos;t share them.
        </p>
      )}

      {/* ---- The team, for the people on the retreat ---- */}
      {userId && (reg?.status === "confirmed" || onRetreat) && <MeetYourTeam supabase={supabase} eventId={eventId} />}

      {/* ---- About ---- */}
      {event.description && (
        <Card>
          <CardHeader>
            <CardTitle>About this retreat</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="whitespace-pre-line text-sm leading-relaxed">{event.description}</p>
          </CardContent>
        </Card>
      )}

      {/* ---- Sign up, again at the bottom for whoever read all the way down ---- */}
      {showCta && prices.length > 0 && (
        <Card className="border-green-700/40 bg-green-600/5">
          <CardHeader>
            <CardTitle>{full ? "Join the waitlist" : "Ready to join us?"}</CardTitle>
            <CardDescription>
              {full
                ? "It's full right now. Joining the waitlist costs nothing, and we'll email you if a spot opens up."
                : "You'll fill in a health form (once a year), sign the waiver and choose your price. Your spot is yours once your first payment goes through."}
            </CardDescription>
          </CardHeader>
          <CardContent>{ctaButtons}</CardContent>
        </Card>
      )}
    </div>
  );
}
