import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { checkinName, loadCheckins, type CheckinRow } from "@/lib/retreat-checkins";
import { retreatDateLabel } from "@/lib/retreat-volunteers";
import { PRECHECK_LABELS, STATUS_LABELS } from "@/lib/retreat-registration";
import { formatPhoneNumber } from "@/lib/phone";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Missing first, then needing to confirm, then done; by name within each. */
const ORDER = { missing: 0, needs_confirm: 1, done: 2 } as const;

async function CheckinsLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims) redirect(`/auth/login?next=/protected/volunteer/retreats/${eventId}/checkins`);

  const [rows, { data: retreat }] = await Promise.all([
    loadCheckins(supabase, eventId),
    supabase.rpc("my_therapist_retreats"),
  ]);
  if (rows == null) {
    return (
      <p className="text-sm text-muted-foreground">
        Only this retreat&apos;s confirmed therapist (and the people managing it) can review its check-ins.
      </p>
    );
  }
  const info = ((retreat ?? []) as { event_id: number; name: string; starts_at: string; ends_at: string | null; timezone: string }[]).find(
    (r) => Number(r.event_id) === eventId,
  );
  const sorted = [...rows].sort(
    (a, b) => ORDER[a.precheck] - ORDER[b.precheck] || checkinName(a).localeCompare(checkinName(b)),
  );
  const done = rows.filter((r) => r.precheck === "done").length;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{info ? info.name : "Pre-retreat check-ins"}</CardTitle>
        <CardDescription>
          {info && `${retreatDateLabel(info.starts_at, info.ends_at, info.timezone)} · `}
          {done} of {rows.length} checked in. Opening someone&apos;s health form is recorded, as it is for all staff.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No one is registered yet.</p>
        ) : (
          <ul className="flex flex-col divide-y text-sm">
            {sorted.map((r: CheckinRow) => (
              <li key={r.user_id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{checkinName(r)}</span>
                    <Badge
                      variant="outline"
                      className={
                        r.precheck === "done"
                          ? "border-green-600/50 text-green-700 dark:text-green-400"
                          : "border-amber-500/50 text-amber-700 dark:text-amber-400"
                      }
                    >
                      {PRECHECK_LABELS[r.precheck]}
                    </Badge>
                    {r.status !== "confirmed" && <Badge variant="outline">{STATUS_LABELS[r.status]}</Badge>}
                  </span>
                  <span className="flex flex-wrap gap-x-2 text-muted-foreground [overflow-wrap:anywhere]">
                    {r.phone && (
                      <a href={`tel:${r.phone.replace(/\D/g, "")}`} className="hover:underline">
                        {formatPhoneNumber(r.phone)}
                      </a>
                    )}
                    {r.email && (
                      <a href={`mailto:${r.email}`} className="hover:underline">
                        {r.email}
                      </a>
                    )}
                  </span>
                </div>
                {r.has_form ? (
                  <Link
                    href={`/protected/volunteer/retreats/${eventId}/checkins/${r.user_id}`}
                    className="shrink-0 font-medium underline-offset-4 hover:underline"
                  >
                    View health form
                  </Link>
                ) : (
                  <span className="shrink-0 text-muted-foreground">No health form on file</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * A retreat's pre-retreat check-ins, for its confirmed therapist: each
 * registrant, where their check-in stands, how to reach them, and their
 * health form (opening one is logged). Access is the database's
 * (can_view_event_health_history), automatic for the retreat's therapist.
 */
export default function RetreatCheckinsPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex w-full max-w-2xl flex-1 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/protected/volunteer/retreats" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← Retreat volunteering
        </Link>
        <h1 className="text-2xl font-bold">Pre-retreat check-ins</h1>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <CheckinsLoader params={params} />
      </Suspense>
    </div>
  );
}
