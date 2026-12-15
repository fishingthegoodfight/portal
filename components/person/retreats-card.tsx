import Link from "next/link";

import { WelcomeCallToggle } from "@/components/person/welcome-call-toggle";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateInZone, formatEventDateRange } from "@/lib/format-date";
import { CHARGE_COLUMNS, money, PAYMENT_COLUMNS, paymentSummary, type ChargeRow, type PaymentRow } from "@/lib/retreat-payments";
import {
  formatDueDate,
  isUnfinishedRegistration,
  PLAN_LABELS,
  REGISTRATION_COLUMNS,
  ROOM_STATUS_LABELS,
  STATUS_LABELS,
  totalCents,
  type RegistrationRow,
} from "@/lib/retreat-registration";
import type { createClient } from "@/lib/supabase/server";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

type Registration = RegistrationRow & {
  welcome_call_needed: boolean;
  welcome_call_at: string | null;
  welcome_call_by: string | null;
  event: { name: string; starts_at: string; ends_at: string | null; timezone: string } | null;
};

/** Still in: owed a welcome call (as in the database trigger). */
const LIVE = new Set(["pending_payment", "confirmed", "waitlisted", "offered"]);

/**
 * Admins, on someone's page: their retreat registrations, newest first,
 * with what you'd want in front of you on the welcome call (status, price,
 * paid and balance, plan, room request) and whether the call is done. The
 * digest's retreat sections link here. Nothing at all for someone who has
 * never registered.
 */
export async function RetreatsCard({ supabase, userId }: { supabase: SupabaseServerClient; userId: string }) {
  const { data, error } = await supabase
    .from("retreat_registrations")
    .select(`${REGISTRATION_COLUMNS}, welcome_call_needed, welcome_call_at, welcome_call_by, event:events(name, starts_at, ends_at, timezone)`)
    .eq("user_id", userId)
    .order("registered_at", { ascending: false });
  if (error) {
    return <p className="text-sm text-red-500">Couldn&apos;t load their retreat registrations: {error.message}</p>;
  }
  const registrations = (data ?? []) as unknown as Registration[];
  if (registrations.length === 0) return null;

  const ids = registrations.map((r) => r.id);
  const callerIds = [...new Set(registrations.map((r) => r.welcome_call_by).filter((id): id is string => Boolean(id)))];
  const [{ data: paymentRows }, { data: chargeRows }, { data: callers }] = await Promise.all([
    supabase.from("retreat_payments").select(PAYMENT_COLUMNS).in("registration_id", ids),
    supabase.from("retreat_scheduled_charges").select(CHARGE_COLUMNS).in("registration_id", ids),
    callerIds.length
      ? supabase.from("profiles").select("id, first_name, last_name").in("id", callerIds)
      : Promise.resolve({ data: [] as { id: string; first_name: string | null; last_name: string | null }[] }),
  ]);
  const payments = (paymentRows ?? []) as PaymentRow[];
  const charges = (chargeRows ?? []) as ChargeRow[];
  const callerName = new Map(
    (callers ?? []).map((p) => [p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" ") || "someone"]),
  );
  const owed = registrations.filter((r) => r.welcome_call_needed && !r.welcome_call_at && LIVE.has(r.status)).length;

  return (
    <Card id="retreats" className="scroll-mt-24">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Retreats</CardTitle>
        {owed > 0 && (
          <p className="text-sm text-amber-700 dark:text-amber-400">
            Welcome call to make. Log it under Outreach (talked or left a message) and it&apos;s marked done.
          </p>
        )}
      </CardHeader>
      <CardContent className="flex flex-col divide-y text-sm">
        {registrations.map((r) => {
          const tz = r.event?.timezone ?? "America/Denver";
          const pay = paymentSummary(
            totalCents(r),
            payments.filter((p) => p.registration_id === r.id && p.payment_round === r.payment_round),
            charges.filter((c) => c.registration_id === r.id && c.payment_round === r.payment_round),
          );
          const unfinished = isUnfinishedRegistration(r);
          const callDone = Boolean(r.welcome_call_at);
          const callOwed = r.welcome_call_needed && !callDone && LIVE.has(r.status);
          return (
            <div key={r.id} className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/protected/admin/retreats/${r.event_id}/registrations/${r.id}`}
                  className="font-medium hover:underline"
                >
                  {r.event?.name ?? "A retreat"}
                </Link>
                <Badge variant="outline">{unfinished ? "Didn't finish paying" : STATUS_LABELS[r.status]}</Badge>
              </div>
              {r.event && (
                <span className="text-muted-foreground">
                  {formatEventDateRange(r.event.starts_at, r.event.ends_at, tz)} · registered{" "}
                  {formatDateInZone(r.registered_at, tz)}
                </span>
              )}
              <span>
                {r.price_label} · {money(totalCents(r))}
                {r.donation_cents > 0 && ` (includes ${money(r.donation_cents)} donation)`}
                {r.payment_plan && ` · ${PLAN_LABELS[r.payment_plan]}`}
              </span>
              {(pay.paidCents > 0 || pay.processingCents > 0 || r.status === "confirmed") && (
                <span>
                  Paid {money(pay.paidCents)}
                  {pay.processingCents > 0 && ` (+${money(pay.processingCents)} clearing)`}
                  {pay.balanceCents > 0 ? ` · balance ${money(pay.balanceCents)}` : " · paid in full"}
                  {pay.nextCharge && ` · next ${money(pay.nextCharge.amount_cents)} on ${formatDueDate(pay.nextCharge.due_on)}`}
                  {pay.refundedCents > 0 && ` · ${money(pay.refundedCents)} refunded`}
                </span>
              )}
              {r.payment_problem && <span className="text-red-700 dark:text-red-400">{r.payment_problem}</span>}
              {r.room_request && (
                <span>
                  Room request: {r.room_request_status ? ROOM_STATUS_LABELS[r.room_request_status] : "pending"}
                  {r.room_request_reason && <span className="text-muted-foreground"> · &ldquo;{r.room_request_reason}&rdquo;</span>}
                </span>
              )}
              {r.cancel_requested_at && r.status !== "cancelled" && (
                <span className="text-red-700 dark:text-red-400">Asked to cancel</span>
              )}
              {(callDone || callOwed) && (
                <span className="flex flex-wrap items-center gap-x-2">
                  {callDone ? (
                    <span className="text-green-700 dark:text-green-400">
                      Welcome call done {formatDateInZone(r.welcome_call_at as string, tz)}
                      {r.welcome_call_by && ` by ${callerName.get(r.welcome_call_by) ?? "someone"}`}
                    </span>
                  ) : (
                    <span className="text-amber-700 dark:text-amber-400">Welcome call not made yet</span>
                  )}
                  <WelcomeCallToggle registrationId={r.id} done={callDone} />
                </span>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
