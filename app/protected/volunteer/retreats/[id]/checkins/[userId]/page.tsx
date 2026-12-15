import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadHealthHistoryForStaff } from "@/lib/health-access";
import { checkinName, loadCheckins } from "@/lib/retreat-checkins";
import { HealthHistoryView } from "@/components/health-history-view";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One registrant's health form, for the retreat's therapist. The access
 * check and the "view" log entry happen in the database call
 * (health_history_for_staff), exactly as for any staff. */
async function FormLoader({ params }: { params: Promise<{ id: string; userId: string }> }) {
  const { id, userId } = await params;
  const eventId = Number(id);
  if (!Number.isInteger(eventId) || !UUID_PATTERN.test(userId)) notFound();

  const supabase = await createClient();
  const rows = await loadCheckins(supabase, eventId);
  const person = rows?.find((r) => r.user_id === userId);
  if (!person) {
    return <p className="text-sm text-muted-foreground">You don&apos;t have access to this person&apos;s health information.</p>;
  }
  const result = await loadHealthHistoryForStaff(supabase, userId, eventId);
  if (!result.ok) {
    return <p className="text-sm text-muted-foreground">You don&apos;t have access to this person&apos;s health information.</p>;
  }
  const name = checkinName(person);
  if (!result.data) return <p className="text-sm">{name} has no health form on file that covers this retreat.</p>;
  return <HealthHistoryView record={result.data} personName={name} />;
}

async function BackLink({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Link href={`/protected/volunteer/retreats/${id}/checkins`} className="text-sm underline underline-offset-4">
      ← All check-ins
    </Link>
  );
}

export default function TherapistHealthFormPage({ params }: { params: Promise<{ id: string; userId: string }> }) {
  return (
    <div className="flex w-full max-w-2xl flex-1 flex-col gap-6">
      <Suspense fallback={null}>
        <BackLink params={params} />
      </Suspense>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <FormLoader params={params} />
      </Suspense>
    </div>
  );
}
