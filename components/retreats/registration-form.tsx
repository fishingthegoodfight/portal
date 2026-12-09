"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

import { PhotoPrompt } from "@/components/photo-prompt";
import { initialsOf } from "@/lib/profile-photos";
import { createClient } from "@/lib/supabase/client";
import { registerForRetreatAction } from "@/lib/actions/retreat-registration";
import { signWaiverAction } from "@/lib/actions/waiver";
import { YourDetails } from "@/components/rsvp-form";
import { RegistrationSectionField } from "@/components/registration-section-field";
import { EMPTY_WAIVER_SIGN, WaiverSigning, waiverNeedsInput, type WaiverSignState } from "@/components/waiver-signing";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { missingDetailsFields, type DetailsCardKey } from "@/lib/core-profile";
import { SMS_CONSENT_TEXT } from "@/lib/sms-consent";
import type { Chapter } from "@/lib/chapters";
import type { WaiverInfo } from "@/lib/waivers";
import {
  collectSectionUpdates,
  columnValuesFromProfile,
  firstIncompleteSection,
  incompleteSectionMessage,
  sectionsForEvent,
} from "@/lib/registration-sections";
import { PriceOptionsIntro } from "@/components/retreats/price-options-intro";
import { formatPrice, parseDollars, type PriceOption } from "@/lib/retreats";
import {
  CONTACT_SHARING_INTRO,
  CONTACT_SHARING_LABEL,
  formatDueDate,
  ROOM_REQUEST_INTRO,
} from "@/lib/retreat-registration";
import { money, paymentPlans, type PlanKey } from "@/lib/retreat-payments";
import { cn } from "@/lib/utils";

type StepKey = "contact" | "price" | "health" | "details" | "review";
const STEP_KEYS: StepKey[] = ["contact", "price", "health", "details", "review"];

function errorMessage(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String((err as { message: unknown }).message) : "Something went wrong";
}

/** One part of the review page, with a way back to the page it came from. */
function ReviewSection({ title, onEdit, children }: { title: string; onEdit: () => void; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 rounded-xl border p-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{title}</h2>
        <Button type="button" variant="ghost" size="sm" onClick={onEdit}>
          Edit
        </Button>
      </div>
      <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-[10rem_1fr]">{children}</dl>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

/**
 * The retreat registration, one page at a time:
 *   1. Contact info: only the name, phone or home chapter still missing
 *      from their profile (skipped when there's nothing to ask).
 *   2. Price and payment: the option, an optional donation, and how to pay.
 *   3. Health form and waiver: the health form is its own page (it also
 *      takes the emergency contacts) and comes back here; then the waiver.
 *   4. A few more details: the profile sections the retreat asks for
 *      (experience and gear, dietary), the photo, a room request and
 *      contact sharing.
 *   5. Review: everything on one page, each part with Edit, then on to
 *      Stripe's checkout (or the waitlist, or straight in at $0).
 * The page is in the URL (?step=), so the browser's back button works. Each
 * page saves what belongs to the profile as they leave it (contact info,
 * the waiver signature, the profile sections); the price, donation and
 * plan are kept in this browser until they've registered, so the trip to
 * the health form loses nothing. registerForRetreatAction then checks
 * everything again in the database. It isn't a registration until the
 * first payment goes through.
 */
export function RetreatRegistrationForm({
  userId,
  eventId,
  retreatName,
  profile,
  profileFields,
  registrationSections,
  waiver,
  chapters,
  priceOptions,
  custom,
  health,
  full,
  payment,
  photoUrl,
  previous,
  cancelled,
}: {
  /** Their unfinished registration's answers (they left Stripe's checkout
   * to change something): the form starts from them. */
  previous: {
    priceOptionId: number | null;
    donationCents: number;
    roomRequest: boolean;
    roomReason: string;
    shareContact: boolean;
    plan: "full" | "deposit" | "installments" | null;
  } | null;
  /** Back from Stripe's checkout without paying: open on the review page. */
  cancelled: boolean;
  /** Their photo, if they have one (signed link). */
  photoUrl: string | null;
  userId: string;
  eventId: number;
  retreatName: string;
  profile: { first_name: string; last_name: string; phone: string; chapter: string };
  profileFields: Record<string, string>;
  registrationSections: string[];
  waiver: WaiverInfo;
  chapters: Chapter[];
  priceOptions: PriceOption[];
  /** A private price link's price, when they came from one. */
  custom: { token: string; amountCents: number } | null;
  health: { current: boolean; signedLabel: string | null; href: string };
  /** No spot free right now: they'll join the waitlist. */
  full: boolean;
  /** For the payment plans: the retreat's deposit and balance due date, and
   * today in its zone. `enabled` is false until Stripe is set up. */
  payment: { enabled: boolean; depositCents: number | null; balanceDueOn: string; today: string };
}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  // The health form collects the emergency contacts; the waiver has its own page.
  const sections = sectionsForEvent(registrationSections).filter(
    (s) => s.kind !== "waiver" && s.id !== "emergency_contact",
  );
  const asksWaiver = sectionsForEvent(registrationSections).some((s) => s.kind === "waiver");

  // ---- Answers ----
  const [missingDetails] = useState(() => missingDetailsFields(profile));
  const [details, setDetails] = useState<Record<DetailsCardKey, string>>(() => ({ ...profile }));
  const [smsConsent, setSmsConsent] = useState(false);
  const [contactSaved, setContactSaved] = useState(false);
  const [savedFields, setSavedFields] = useState<Record<string, string>>(profileFields);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(profileFields);
  const [waiverSign, setWaiverSign] = useState<WaiverSignState>(EMPTY_WAIVER_SIGN);
  const [waiverSigned, setWaiverSigned] = useState(waiver.status === "signed");
  const [priceId, setPriceId] = useState<number | null>(() =>
    previous?.priceOptionId != null && priceOptions.some((o) => o.id === previous.priceOptionId)
      ? previous.priceOptionId
      : priceOptions.length === 1
        ? priceOptions[0].id
        : null,
  );
  const [donation, setDonation] = useState(() =>
    previous && previous.donationCents > 0 ? String(previous.donationCents / 100) : "",
  );
  const [planKey, setPlanKey] = useState<PlanKey>(() =>
    previous?.plan === "deposit" ? "deposit" : previous?.plan === "installments" ? "installments_3" : "full",
  );
  const [roomRequest, setRoomRequest] = useState(previous?.roomRequest ?? false);
  const [roomReason, setRoomReason] = useState(previous?.roomReason ?? "");
  const [shareContact, setShareContact] = useState(previous?.shareContact ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The price, donation and plan, kept in this browser across the trip to
  // the health form (what they just chose wins over an older unfinished
  // registration's).
  const choiceKey = `retreat-register-choice-${eventId}`;
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(choiceKey) ?? "null") as {
        priceId?: unknown;
        donation?: unknown;
        planKey?: unknown;
      } | null;
      if (!saved || cancelled) return;
      /* eslint-disable react-hooks/set-state-in-effect -- restoring a saved choice once, after hydration */
      if (!custom && typeof saved.priceId === "number" && priceOptions.some((o) => o.id === saved.priceId)) {
        setPriceId(saved.priceId);
      }
      if (typeof saved.donation === "string") setDonation(saved.donation);
      if (typeof saved.planKey === "string") setPlanKey(saved.planKey as PlanKey);
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {
      // Nothing saved, or unreadable: start fresh.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);
  useEffect(() => {
    try {
      window.localStorage.setItem(choiceKey, JSON.stringify({ priceId, donation, planKey }));
    } catch {
      // Storage off (private browsing): they choose again after the health form.
    }
  }, [choiceKey, priceId, donation, planKey]);

  // ---- The pages, and which one this is ----
  const steps: StepKey[] = STEP_KEYS.filter((k) => k !== "contact" || missingDetails.length > 0);
  const requested = searchParams.get("step") as StepKey | null;
  const step: StepKey =
    requested && steps.includes(requested) ? requested : cancelled ? "review" : steps[0];
  const stepIndex = steps.indexOf(step);
  const [reached, setReached] = useState(() => Math.max(stepIndex, cancelled ? steps.length - 1 : 0));
  const labels: Record<StepKey, string> = {
    contact: "Contact info",
    price: "Price and payment",
    health: asksWaiver ? "Health form and waiver" : "Health form",
    details: "A few more details",
    review: "Review",
  };

  const go = (to: StepKey) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("step", to);
    params.delete("cancelled");
    window.history.pushState(null, "", `?${params.toString()}`);
    setReached((r) => Math.max(r, steps.indexOf(to)));
    setError(null);
    window.scrollTo({ top: 0 });
  };

  // ---- What they'll pay, and the ways to pay it ----
  const priceCents = custom ? custom.amountCents : (priceOptions.find((o) => o.id === priceId)?.amount_cents ?? null);
  const donationCentsValue = donation.trim() ? parseDollars(donation) : 0;
  const totalCents = priceCents == null || donationCentsValue == null ? null : priceCents + donationCentsValue;
  const plans =
    totalCents != null && totalCents > 0
      ? paymentPlans({
          totalCents,
          depositCents: payment.depositCents,
          balanceDueOn: payment.balanceDueOn,
          today: payment.today,
        })
      : [];
  // A plan that isn't offered for this total falls back to the nearest kind
  // (the most monthly payments there are), then to paying in full.
  const plan =
    plans.find((p) => p.key === planKey) ??
    (planKey.startsWith("installments") ? plans.filter((p) => p.plan === "installments").at(-1) : undefined) ??
    plans[0] ??
    null;
  const paying = !full && totalCents != null && totalCents > 0;

  // ---- What's still missing, page by page ----
  const incomplete = firstIncompleteSection(sections, fieldValues);
  const problemsFor = (k: StepKey): string[] =>
    (k === "contact"
      ? [
          missingDetails.some((key) => !details[key].trim()) ? "Add your name, phone and home chapter." : null,
          missingDetails.includes("phone") && details.phone.replace(/\D/g, "").length !== 10
            ? "Enter a 10-digit phone number."
            : null,
        ]
      : k === "price"
        ? [
            !custom && priceId == null ? "Choose a price option." : null,
            donationCentsValue == null ? "The donation is an amount in dollars, or blank." : null,
            paying && !payment.enabled ? "Online payment isn't switched on yet, so registration can't be completed here." : null,
          ]
        : k === "health"
          ? [
              !health.current ? "Complete your health form." : null,
              asksWaiver && !waiverSigned && waiverNeedsInput(waiver, waiverSign) ? "Read and sign the waiver." : null,
            ]
          : k === "details"
            ? [
                incomplete ? incompleteSectionMessage(incomplete, fieldValues, ".") : null,
                roomRequest && !roomReason.trim() ? "Tell us why you need your own room." : null,
              ]
            : []
    ).filter((p): p is string => Boolean(p));

  // Each page saves its own profile answers on the way out.
  const supabase = createClient();
  const saveContact = async () => {
    if (missingDetails.length === 0 || contactSaved) return;
    const update: Record<string, unknown> = Object.fromEntries(missingDetails.map((key) => [key, details[key].trim()]));
    if (smsConsent) Object.assign(update, { sms_consent: true, sms_consent_text: SMS_CONSENT_TEXT });
    const { error: detailsError } = await supabase.from("profiles").update(update).eq("id", userId);
    if (detailsError) throw detailsError;
    setContactSaved(true);
  };
  const signWaiver = async () => {
    if (!asksWaiver || waiverSigned || waiver.status !== "unsigned") return;
    const signed = await signWaiverAction(eventId, waiverSign.name, waiverSign.agreed);
    if (!signed.ok) throw new Error(signed.error);
    setWaiverSigned(true);
  };
  const saveSections = async () => {
    const updates = collectSectionUpdates(sections, savedFields, fieldValues);
    if (Object.keys(updates).length === 0) return;
    const { error: profileError } = await supabase.from("profiles").update(columnValuesFromProfile(updates)).eq("id", userId);
    if (profileError) throw profileError;
    setSavedFields({ ...fieldValues });
  };

  const next = async () => {
    const problems = problemsFor(step);
    if (problems.length > 0) {
      setError(problems.join(" "));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (step === "contact") await saveContact();
      if (step === "health") await signWaiver();
      if (step === "details") await saveSections();
      go(steps[stepIndex + 1]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    // Everything again, in case a page was skipped (a link straight to the review).
    for (const k of steps) {
      const problems = problemsFor(k);
      if (problems.length > 0) {
        go(k);
        setError(problems.join(" "));
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      await saveContact();
      await signWaiver();
      await saveSections();
      const result = await registerForRetreatAction(
        eventId,
        {
          priceOptionId: custom ? null : priceId,
          customToken: custom?.token ?? "",
          donation,
          roomRequest,
          roomReason,
          shareContact,
        },
        plan?.key ?? "full",
      );
      if (!result.ok) throw new Error(result.error);
      try {
        window.localStorage.removeItem(choiceKey);
      } catch {
        // Nothing to clear.
      }
      // Something to pay: straight on to Stripe's checkout page.
      if (result.checkoutUrl) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      router.push(`/protected/retreats/${eventId}?registered=${result.status}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  // ---- Shared bits ----
  const progress = (
    <nav aria-label="Registration steps">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
        {steps.map((k, i) => {
          const current = k === step;
          const done = i < stepIndex || (i <= reached && i !== stepIndex && problemsFor(k).length === 0);
          const canGo = i <= reached && !current;
          const marker = (
            <span
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                current && "border-green-700 text-green-800 dark:text-green-400",
                done && !current && "border-green-700 bg-green-700 text-white",
                !current && !done && "text-muted-foreground",
              )}
              aria-hidden
            >
              {done && !current ? "✓" : i + 1}
            </span>
          );
          return (
            <li key={k} className="flex items-center gap-2">
              {canGo ? (
                <button type="button" onClick={() => go(k)} className="flex items-center gap-2 rounded hover:underline">
                  {marker}
                  <span>{labels[k]}</span>
                </button>
              ) : (
                <span className="flex items-center gap-2" aria-current={current ? "step" : undefined}>
                  {marker}
                  <span className={current ? "font-semibold" : "text-muted-foreground"}>{labels[k]}</span>
                </span>
              )}
              {i < steps.length - 1 && (
                <span className="text-muted-foreground" aria-hidden>
                  ›
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );

  const buttons = (
    <div className="flex flex-col gap-3">
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {stepIndex > 0 && (
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={() => go(steps[stepIndex - 1])}>
            Back
          </Button>
        )}
        {step === "review" ? (
          <Button type="button" size="lg" disabled={busy} onClick={submit}>
            {busy
              ? paying
                ? "Opening checkout..."
                : "Registering..."
              : full
                ? "Join the waitlist"
                : paying
                  ? "Continue to payment"
                  : "Register"}
          </Button>
        ) : (
          <Button type="button" size="lg" disabled={busy || (step === "health" && !health.current)} onClick={next}>
            {busy ? "Saving..." : steps[stepIndex + 1] === "review" ? "Review" : "Next"}
          </Button>
        )}
      </div>
    </div>
  );

  const page = (title: string, description: string | null, children: React.ReactNode) => (
    <Card>
      <CardHeader>
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Step {stepIndex + 1} of {steps.length}
        </p>
        <CardTitle className="text-xl">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-5">{children}</CardContent>
    </Card>
  );

  const priceLabel = custom ? "Your price" : (priceOptions.find((o) => o.id === priceId)?.label ?? "Not chosen");
  const planLine =
    plan && paying
      ? `${plan.label}: ${money(plan.todayCents)} today${
          plan.schedule.length > 0
            ? `, then ${plan.schedule.map((x) => `${money(x.amount_cents)} on ${formatDueDate(x.due_on)}`).join(", ")}`
            : ""
        }`
      : null;

  // ---- The pages ----
  let body: React.ReactNode;
  if (step === "contact") {
    body = page(
      "Contact info",
      "Just what's missing from your profile, so we know how to reach you.",
      <YourDetails
        missing={missingDetails}
        values={details}
        onChange={(key, value) => {
          setDetails((prev) => ({ ...prev, [key]: value }));
          setContactSaved(false);
        }}
        chapters={chapters}
        smsConsent={smsConsent}
        onSmsConsentChange={setSmsConsent}
      />,
    );
  } else if (step === "price") {
    body = page(
      "Price and payment",
      custom ? null : "Choose what you'll pay. Every option gets the same retreat.",
      <>
        {!custom && <PriceOptionsIntro />}
        {custom ? (
          <p className="rounded-md border p-3 text-sm">
            Your price for this retreat:{" "}
            <span className="font-medium">{custom.amountCents === 0 ? "no charge" : formatPrice(custom.amountCents)}</span>
          </p>
        ) : (
          <div role="radiogroup" aria-label="Price option" className="flex flex-col gap-2">
            {priceOptions.map((option) => (
              <label
                key={option.id}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm",
                  priceId === option.id && "border-green-700 bg-green-600/5",
                )}
              >
                <input
                  type="radio"
                  name="price_option"
                  className="mt-1"
                  checked={priceId === option.id}
                  onChange={() => setPriceId(option.id)}
                />
                <span className="flex flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{option.label}</span>
                    <span className="tabular-nums">{option.amount_cents === 0 ? "Free" : formatPrice(option.amount_cents)}</span>
                  </span>
                  {option.description && <span className="text-muted-foreground">{option.description}</span>}
                </span>
              </label>
            ))}
          </div>
        )}
        <div className="grid gap-1.5 sm:max-w-xs">
          <Label htmlFor="retreat_donation">Additional donation (optional, $)</Label>
          <Input id="retreat_donation" inputMode="decimal" placeholder="0" value={donation} onChange={(e) => setDonation(e.target.value)} />
          <p className="text-xs text-muted-foreground">On top of your price, to help someone else come.</p>
        </div>
        {totalCents != null && (
          <div className="flex items-baseline justify-between gap-3 rounded-md bg-muted/60 p-3 text-sm">
            <span>
              <span className="font-semibold">Your total</span>
              {donationCentsValue != null && donationCentsValue > 0 && priceCents != null && (
                <span className="text-muted-foreground">
                  {" "}
                  ({money(priceCents)} + {money(donationCentsValue)} donation)
                </span>
              )}
            </span>
            <span className="text-base font-semibold tabular-nums">{totalCents === 0 ? "No charge" : money(totalCents)}</span>
          </div>
        )}

        {full ? (
          <p className="text-sm text-muted-foreground">
            You won&apos;t pay anything to join the waitlist. If a spot opens up, we&apos;ll email you an offer, and you pay
            then.
          </p>
        ) : paying && payment.enabled && plan ? (
          <div className="flex flex-col gap-3 border-t pt-5">
            <h3 className="font-semibold">How to pay</h3>
            <div role="radiogroup" aria-label="How to pay" className="flex flex-col gap-2">
              {plans.map((p) => (
                <label
                  key={p.key}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm",
                    plan.key === p.key && "border-green-700 bg-green-600/5",
                  )}
                >
                  <input type="radio" name="plan" className="mt-1" checked={plan.key === p.key} onChange={() => setPlanKey(p.key)} />
                  <span className="flex flex-col gap-1">
                    <span className="font-medium">{p.label}</span>
                    <span>Today: {money(p.todayCents)}</span>
                    {p.schedule.length > 0 && (
                      <span className="text-muted-foreground">
                        Then charged automatically:{" "}
                        {p.schedule.map((s) => `${formatDueDate(s.due_on)} · ${money(s.amount_cents)}`).join("; ")}
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              <li>
                By card or bank account. You pay at the end, after the review page; your spot is held for 30 minutes
                while you do, and spots go to whoever pays first.
              </li>
              <li>A bank payment takes a few business days to clear; your spot is held meanwhile.</li>
              {plans.length > 1 && (
                <li>
                  Later payments are charged automatically to the card or bank account you use now. We email you 5 days
                  before each one, and you can pay early.
                </li>
              )}
            </ul>
          </div>
        ) : totalCents == null && !custom ? (
          <p className="border-t pt-5 text-sm text-muted-foreground">
            Choose a price to see how you can pay: in full, and depending on the price and how far off the retreat is,
            with a deposit or in monthly payments.
          </p>
        ) : null}
      </>,
    );
  } else if (step === "health") {
    body = page(
      labels.health,
      null,
      <>
        {health.current ? (
          <p className="rounded-md border border-green-600/40 bg-green-600/5 p-3 text-sm">
            <span className="font-medium">Your health form is on file</span> (signed {health.signedLabel}). About three
            weeks before the retreat we&apos;ll ask you to check it&apos;s still right.
          </p>
        ) : (
          <div className="flex flex-col gap-3 rounded-md border p-4 text-sm">
            <p className="font-medium">First, your health form</p>
            <p className="text-muted-foreground">
              It takes about ten minutes, only trained staff see it, and it covers a year of retreats. It also asks for
              your emergency contacts. You&apos;ll come straight back to this page afterwards
              {asksWaiver ? " to sign the waiver" : ""}.
            </p>
            <div>
              <Button asChild>
                <Link href={health.href}>Start your health form</Link>
              </Button>
            </div>
          </div>
        )}
        {asksWaiver &&
          health.current &&
          (waiverSigned && waiver.status !== "signed" ? (
            <p className="rounded-md border border-green-600/40 bg-green-600/5 p-3 text-sm">
              <span className="font-medium">Waiver signed.</span>
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <h3 className="font-semibold">Waiver</h3>
              <WaiverSigning info={waiver} value={waiverSign} onChange={setWaiverSign} idPrefix="retreat" />
            </div>
          ))}
      </>,
    );
  } else if (step === "details") {
    body = page(
      "A few more details",
      null,
      <>
        {sections.map((section) => (
          <RegistrationSectionField
            key={section.id}
            section={section}
            profileFields={savedFields}
            fieldValues={fieldValues}
            onChange={(key, value) => setFieldValues((prev) => ({ ...prev, [key]: value }))}
            editProfileHref={`/protected/profile?return_to=${encodeURIComponent(`/protected/retreats/${eventId}/register?step=details`)}`}
            editing={false}
            onStopEditing={() => {}}
          />
        ))}
        <PhotoPrompt
          where="retreat"
          userId={userId}
          name={`${details.first_name || profile.first_name} ${details.last_name || profile.last_name}`.trim()}
          initials={initialsOf(profile.first_name, profile.last_name)}
          photoUrl={photoUrl}
        />
        <div className="flex flex-col gap-2 border-t pt-5">
          <h3 className="font-semibold">Room</h3>
          <p className="text-sm text-muted-foreground">{ROOM_REQUEST_INTRO}</p>
          <label htmlFor="room_request" className="flex items-start gap-2 text-sm">
            <Checkbox
              id="room_request"
              className="mt-0.5"
              checked={roomRequest}
              onCheckedChange={(checked) => setRoomRequest(checked === true)}
            />
            <span>I&apos;m asking for my own room</span>
          </label>
          {roomRequest && (
            <div className="grid gap-1.5">
              <Label htmlFor="room_reason">Why do you need your own room?</Label>
              <Textarea id="room_reason" rows={3} value={roomReason} onChange={(e) => setRoomReason(e.target.value)} />
              <p className="text-xs text-muted-foreground">Seen only by the retreat staff and admins.</p>
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t pt-5">
          <h3 className="font-semibold">Staying in touch</h3>
          <p className="text-sm text-muted-foreground">{CONTACT_SHARING_INTRO}</p>
          <label htmlFor="share_contact" className="flex items-start gap-2 text-sm">
            <Checkbox
              id="share_contact"
              className="mt-0.5"
              checked={shareContact}
              onCheckedChange={(checked) => setShareContact(checked === true)}
            />
            <span>{CONTACT_SHARING_LABEL}</span>
          </label>
          <p className="text-xs text-muted-foreground">Optional. You can change this on your retreat page any time before the retreat ends.</p>
        </div>
      </>,
    );
  } else {
    const name = `${details.first_name || profile.first_name} ${details.last_name || profile.last_name}`.trim();
    body = (
      <Card>
        <CardHeader>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Step {stepIndex + 1} of {steps.length}
          </p>
          <CardTitle className="text-xl">Review your registration</CardTitle>
          <CardDescription>
            {full
              ? "Check everything, then join the waitlist. Nothing is charged."
              : paying
                ? "Check everything, then continue to Stripe's secure checkout to pay. You're registered once that payment goes through."
                : "Check everything, then register."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {missingDetails.length > 0 && (
            <ReviewSection title="Contact info" onEdit={() => go("contact")}>
              <Row label="Name">{name || "—"}</Row>
              <Row label="Phone">{details.phone || profile.phone || "—"}</Row>
              <Row label="Home chapter">{details.chapter || profile.chapter || "—"}</Row>
            </ReviewSection>
          )}
          <ReviewSection title="Price and payment" onEdit={() => go("price")}>
            <Row label="Price">
              {priceLabel}
              {priceCents != null && ` · ${priceCents === 0 ? "no charge" : money(priceCents)}`}
            </Row>
            {donationCentsValue != null && donationCentsValue > 0 && <Row label="Donation">{money(donationCentsValue)}</Row>}
            {totalCents != null && (
              <Row label="Total">
                <span className="font-semibold">{totalCents === 0 ? "No charge" : money(totalCents)}</span>
              </Row>
            )}
            {full ? <Row label="Payment">None now: you&apos;re joining the waitlist</Row> : planLine && <Row label="How you'll pay">{planLine}</Row>}
          </ReviewSection>
          <ReviewSection title={labels.health} onEdit={() => go("health")}>
            <Row label="Health form">{health.current ? `On file, signed ${health.signedLabel}` : "Not done yet"}</Row>
            {asksWaiver && (
              <Row label="Waiver">
                {waiver.status === "signed" ? waiver.label : waiverSigned ? "Signed" : "Not signed yet"}
              </Row>
            )}
          </ReviewSection>
          <ReviewSection title="A few more details" onEdit={() => go("details")}>
            {sections.map((s) => (
              <Row key={s.id} label={s.title.replace(/\?$/, "")}>
                {s.summary(fieldValues) || "—"}
              </Row>
            ))}
            <Row label="Own room">{roomRequest ? `Requested: ${roomReason.trim()}` : "Not requested"}</Row>
            <Row label="Share contact info">{shareContact ? "Yes" : "No"}</Row>
          </ReviewSection>
          {paying && plan && (
            <p className="pt-2 text-sm">
              You&apos;ll pay <span className="font-semibold">{money(plan.todayCents)}</span> now on Stripe&apos;s secure
              checkout page, by card or bank account.
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {progress}
      {cancelled && step === "review" && (
        <p role="status" className="rounded-md bg-accent p-3 text-sm">
          You left the checkout, so nothing was charged and you&apos;re not registered yet. Change anything you like
          with Edit, then continue to payment.
        </p>
      )}
      {full && (
        <p className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
          {retreatName} is full right now. Fill this in to join the waitlist: you won&apos;t be charged anything, and
          we&apos;ll email you if a spot opens up.
        </p>
      )}
      {body}
      {buttons}
    </div>
  );
}
