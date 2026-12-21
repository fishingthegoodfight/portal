import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadVerifyTherapist } from "@/lib/therapist-access";
import { addDays, dateInZone, formatDateInZone, todayInZone } from "@/lib/format-date";
import {
  ACCEPTING_LABELS,
  APPROACHES,
  CONTACT_FIRST_LABELS,
  FOCUS_AREAS,
  LICENSE_LOOKUP_URLS,
  optionLabel,
  PAYMENT_METHOD_CHOICES,
  rateRange,
  SEES,
} from "@/lib/therapist-directory";
import { formatPlainDate, ONBOARDING_STATUS_LABELS } from "@/lib/therapy-support";
import { SCHOLARSHIP_TERMS_VERSION } from "@/lib/therapy-terms";
import { US_STATE_NAMES } from "@/lib/us-states";
import { LicenseCheckForm, VerifyDecisionPanel } from "@/components/admin/therapist-verify";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const ZONE = "America/Denver";
const date = (iso: string) => formatDateInZone(iso, ZONE);
const yesNo = (v: boolean | null) => (v === null ? null : v ? "Yes" : "No");

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === "" || value === false) return null;
  return (
    <div className="grid gap-0.5 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

/** One therapist, everything they gave: the license to check, and the rest
 * of their profile as members will see it. */
async function TherapistLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id: idParam } = await params;
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) notFound();
  const supabase = await createClient();
  const t = await loadVerifyTherapist(supabase, id);
  if (!t) notFound();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link href="/protected/admin/therapists" className="text-sm text-muted-foreground hover:underline">
          ← Therapists
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">
            {t.name}
            {t.credentials && <span className="font-normal text-muted-foreground">, {t.credentials}</span>}
          </h1>
          <Badge>{ONBOARDING_STATUS_LABELS[t.onboarding_status]}</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {[t.practice, t.login_email && `signs in as ${t.login_email}`, t.submitted_at && `sent ${date(t.submitted_at)}`]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>License</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <ul className="flex flex-col gap-2">
            {t.licenses.map((l, i) => (
              <li key={i} className="flex flex-col gap-0.5 rounded-md border p-3">
                <span className="font-medium">
                  {l.type} · {US_STATE_NAMES[l.state] ?? l.state} · #{l.number}
                </span>
                <span className="text-muted-foreground">
                  {l.expires_on ? `Expires ${formatPlainDate(l.expires_on)}` : "No expiry date given"} ·{" "}
                  {LICENSE_LOOKUP_URLS[l.state] ? (
                    <a href={LICENSE_LOOKUP_URLS[l.state]} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                      Look it up
                    </a>
                  ) : (
                    `search "${US_STATE_NAMES[l.state] ?? l.state} license lookup"`
                  )}
                </span>
              </li>
            ))}
          </ul>
          {t.pre_licensed && (
            <p>
              Pre-licensed, supervised by {t.supervisor_name} ({t.supervisor_license}). Check the supervisor&apos;s license
              too.
            </p>
          )}
          <dl className="flex flex-col gap-2">
            <Row label="Attested in good standing" value={t.license_attested_at && date(t.license_attested_at)} />
            <Row
              label="FTGF's last license check"
              value={
                t.license_checked_at
                  ? `${date(t.license_checked_at)}${
                      dateInZone(new Date(t.license_checked_at), ZONE) < addDays(todayInZone(ZONE), -365) ? " (yearly check due)" : ""
                    }`
                  : t.onboarding_status === "verified"
                    ? "Not yet (yearly check due)"
                    : null
              }
            />
            <Row label="License lapsed" value={t.license_lapsed_on && `${formatPlainDate(t.license_lapsed_on)}: no sessions after this until verified again`} />
            <Row label="Made inactive automatically" value={t.auto_inactive_at && date(t.auto_inactive_at)} />
            <Row label="Verified" value={t.verified_at && `${date(t.verified_at)}${t.verified_by_name ? ` by ${t.verified_by_name}` : ""}`} />
            <Row label="Note to them" value={t.verification_note && <span className="whitespace-pre-line">{t.verification_note}</span>} />
          </dl>
          <LicenseCheckForm therapistId={t.id} licenses={t.licenses} />
          <VerifyDecisionPanel therapistId={t.id} status={t.onboarding_status} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Directory profile</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="flex flex-col gap-2 text-sm">
            <Row
              label="Listed"
              value={t.listed ? (t.listed_now ? "Yes, showing now" : "Chose to be listed (not showing yet)") : "No"}
            />
            <Row label="Last confirmed current" value={t.confirmed_current_at && date(t.confirmed_current_at)} />
            <Row label="Website" value={t.website} />
            <Row label="Email" value={t.email} />
            <Row label="Phone" value={t.phone} />
            <Row label="Booking link" value={t.booking_url} />
            <Row label="Reach first by" value={t.contact_first && CONTACT_FIRST_LABELS[t.contact_first]} />
            <Row label="In person" value={t.in_person && t.offices.map((o) => `${o.city}, ${o.state}${o.zip ? ` ${o.zip}` : ""}`).join("; ")} />
            <Row label="Telehealth" value={t.telehealth && `Yes${t.compact_states.length ? `, plus ${t.compact_states.join(", ")} by compact` : ""}`} />
            <Row label="Sees" value={t.sees.map((s) => optionLabel(SEES, s)).join(", ")} />
            <Row label="Languages" value={t.languages} />
            <Row label="New clients" value={t.accepting && ACCEPTING_LABELS[t.accepting]} />
            <Row label="Free consultation" value={yesNo(t.free_consult)} />
            <Row label="Private-pay rate" value={rateRange(t.rate_min_cents, t.rate_max_cents)} />
            <Row label="Sliding scale" value={yesNo(t.sliding_scale)} />
            <Row label="In-network" value={t.insurance_plans} />
            <Row label="Superbills" value={yesNo(t.superbills)} />
            <Row label="Focus areas" value={t.focus_areas.map((f) => optionLabel(FOCUS_AREAS, f)).join(", ")} />
            <Row label="Approaches" value={t.approaches.map((a) => optionLabel(APPROACHES, a)).join(", ")} />
            <Row label="Before reaching out" value={t.about && <span className="whitespace-pre-line">{t.about}</span>} />
            <Row label="A first session" value={t.first_session && <span className="whitespace-pre-line">{t.first_session}</span>} />
            <Row label="Shows their photo" value={yesNo(t.show_photo)} />
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>FTGF scholarship</CardTitle>
        </CardHeader>
        <CardContent>
          {t.accepts_scholarship ? (
            <dl className="flex flex-col gap-2 text-sm">
              <Row
                label="Agreed to the terms"
                value={
                  t.scholarship_terms_version === SCHOLARSHIP_TERMS_VERSION
                    ? t.scholarship_agreed_at && `${date(t.scholarship_agreed_at)} (current terms, ${SCHOLARSHIP_TERMS_VERSION})`
                    : "Not to the current terms yet: no new clients until they do"
                }
              />
              <Row label="Payment notices to" value={t.payment_email} />
              <Row label="Paid by" value={t.payment_method && PAYMENT_METHOD_CHOICES[t.payment_method]} />
              <Row
                label="Liability insurance"
                value={
                  t.liability_insurance
                    ? `Yes${t.liability_expires_on ? `, ends ${formatPlainDate(t.liability_expires_on)}` : ", no end date given"}`
                    : yesNo(t.liability_insurance)
                }
              />
              <Row
                label="W-9"
                value={t.w9_received ? "On file (Therapy Support managers can open it)" : "Not on file: they need to upload one"}
              />
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">Not taking scholarship clients.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function TherapistVerifyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <TherapistLoader params={params} />
      </Suspense>
    </div>
  );
}
