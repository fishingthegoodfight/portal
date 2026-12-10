import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { formatEventDateRange } from "@/lib/format-date";
import { publicEventPath } from "@/lib/event-slug";
import { toZonedDateTimeInputs } from "@/lib/timezone";
import {
  centsToInput,
  loadPriceOptions,
  regionName,
  RETREAT_COLUMNS,
  RETREAT_DETAILS_COLUMNS,
  RETREAT_SESSION_COLUMNS,
  type RetreatDetails,
  type RetreatRow,
  type RetreatSession,
} from "@/lib/retreats";
import { loadRegionsAndChapters } from "@/lib/chapters";
import { withStandardSessions } from "@/lib/retreat-builder";
import { RetreatBuilder, RetreatPublishToggle } from "@/components/admin/retreat-forms";
import { RegionTag } from "@/components/region-tag";
import { RetreatAdminNav } from "@/components/admin/retreat-admin-nav";
import { EventPhotoPanel } from "@/components/admin/event-photo-panel";
import { eventPhotoUrl } from "@/lib/event-photos";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadRetreatBuilderOptions } from "../options";

/** Everything about one retreat but its people (that's the roster), on one
 * page with one Save. Admins only. */
async function RetreatSetupLoader({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const [{ id }, { created }] = await Promise.all([params, searchParams]);
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();

  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const [{ data: retreat }, { data: details }, { data: sessions }, prices, { regions }] = await Promise.all([
    supabase.from("events").select(RETREAT_COLUMNS).eq("id", eventId).eq("kind", "retreat").maybeSingle(),
    supabase.from("retreat_details").select(RETREAT_DETAILS_COLUMNS).eq("event_id", eventId).maybeSingle(),
    supabase.from("retreat_sessions").select(RETREAT_SESSION_COLUMNS).eq("event_id", eventId).order("starts_at"),
    loadPriceOptions(supabase, eventId),
    loadRegionsAndChapters(supabase),
  ]);
  if (!retreat) notFound();
  const r = retreat as RetreatRow;
  const d = (details as RetreatDetails | null) ?? null;
  const options = await loadRetreatBuilderOptions(supabase, { regionId: r.region_id, eventId: r.id });
  const start = toZonedDateTimeInputs(new Date(r.starts_at), r.timezone);
  const end = r.ends_at ? toZonedDateTimeInputs(new Date(r.ends_at), r.timezone) : { date: "", time: "" };
  const year = Number(start.date.slice(0, 4));
  const hasWaiver = r.waiver_state ? options.activeWaivers.includes(`${r.waiver_state}:${year}`) : false;

  const missing = [
    !d?.lodging_name && "the lodging",
    !d?.fishing_name && "the fishing location",
    prices.length === 0 && "price options",
    prices.length > 0 && !prices.some((p) => p.is_true_cost) && "which price is the true cost",
    !hasWaiver && `the ${year} waiver for ${r.waiver_state ?? "its state"} (under Waivers)`,
  ].filter(Boolean) as string[];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">{r.name}</h1>
          {r.status === "cancelled" && <Badge variant="destructive">Cancelled</Badge>}
          {!r.is_published && <Badge variant="outline">Unpublished</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <RegionTag region={regionName(r.region_id, regions)} />
          <span>{formatEventDateRange(r.starts_at, r.ends_at, r.timezone)}</span>
        </div>
        <RetreatAdminNav
          eventId={r.id}
          current="setup"
          extra={
            <>
              <Button asChild variant="outline" size="sm">
                <Link href={`/protected/retreats/${r.id}`}>As participants see it</Link>
              </Button>
              {r.is_published && (
                <Button asChild variant="outline" size="sm">
                  <Link href={publicEventPath(r.slug)}>Public page</Link>
                </Button>
              )}
            </>
          }
        />
      </div>

      {created && (
        <p role="status" className="rounded-md bg-accent p-3 text-sm">
          Retreat created. It&apos;s not published yet: publish it below when it&apos;s ready.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{r.is_published ? "Published" : "Not published yet"}</CardTitle>
          <CardDescription>
            {r.is_published
              ? "Anyone can see the public page: title, region, dates, description, the lodging and water by name and town, public sessions, prices and spots left."
              : "Nobody but admins can see it."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!r.is_published && missing.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-400">Still to add: {missing.join(", ")}.</p>
          )}
          <p className="text-sm text-muted-foreground">
            {r.is_published
              ? prices.length > 0
                ? "Registration is open: people register from the public page. "
                : "Registration opens once it has price options. "
              : "Once it's published and has price options, people can register from the public page. "}
            <Link href={`/protected/admin/retreats/${r.id}/registrations`} className="underline underline-offset-4">
              See registrations
            </Link>
            .
          </p>
          <RetreatPublishToggle eventId={r.id} published={r.is_published} />
        </CardContent>
      </Card>

      <EventPhotoPanel
        eventId={r.id}
        photoUrl={eventPhotoUrl(r.photo_path)}
        inSeries={false}
        description="Shown on the retreat's tile on the Retreats page, at the top of its public page, and on the public events list. A wide photo works best: tiles crop to 16:9. It saves as soon as you choose it."
      />

      <RetreatBuilder
        key={`${r.id}`}
        eventId={r.id}
        initial={{
          name: r.name,
          regionId: String(r.region_id),
          startDate: start.date,
          startTime: start.time,
          endDate: end.date,
          endTime: end.time,
          timezone: r.timezone,
          capacity: r.capacity == null ? "" : String(r.capacity),
          description: r.description ?? "",
          lodging: {
            name: d?.lodging_name ?? "",
            // An older retreat's one-line address goes in the street box.
            street: d?.lodging_street ?? (d?.lodging_city ? "" : (d?.lodging_address ?? "")),
            city: d?.lodging_city ?? "",
            state: d?.lodging_state ?? r.waiver_state ?? "",
            postalCode: d?.lodging_postal_code ?? "",
          },
          saveLodging: false,
          fishing: {
            name: d?.fishing_name ?? "",
            street: d?.fishing_street ?? (d?.fishing_city ? "" : (d?.fishing_address ?? "")),
            city: d?.fishing_city ?? "",
            state: d?.fishing_state ?? "",
            postalCode: d?.fishing_postal_code ?? "",
          },
          fishingLatitude: d?.fishing_latitude == null ? "" : String(d.fishing_latitude),
          fishingLongitude: d?.fishing_longitude == null ? "" : String(d.fishing_longitude),
          saveFishing: false,
          photosUrl: d?.photos_url ?? "",
          summary: d?.summary ?? "",
          sessions: withStandardSessions(((sessions ?? []) as RetreatSession[]).map((s) => {
            const at = toZonedDateTimeInputs(new Date(s.starts_at), r.timezone);
            return {
              id: s.id,
              title: s.title,
              date: at.date,
              startTime: at.time,
              endTime: s.ends_at ? toZonedDateTimeInputs(new Date(s.ends_at), r.timezone).time : "",
              meetingUrl: s.meeting_url ?? "",
              audience: s.audience,
              showPublicly: s.show_publicly,
              standardKey: s.standard_key,
            };
          })),
          prices: prices.map((p) => ({
            id: p.id,
            label: p.label,
            amount: centsToInput(p.amount_cents),
            description: p.description ?? "",
            isTrueCost: p.is_true_cost,
          })),
          deposit: centsToInput(r.deposit_cents),
          balanceDueDate: r.balance_due_date ?? "",
          refundPolicy: r.refund_policy ?? "",
        }}
        {...options}
      />
    </div>
  );
}

export default function RetreatSetupPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RetreatSetupLoader params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
