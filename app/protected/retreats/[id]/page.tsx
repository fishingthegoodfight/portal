import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { publicEventPath } from "@/lib/event-slug";
import { hasHappened, PUBLIC_EVENT_COLUMNS, type PublicEvent } from "@/lib/public-events";
import { RetreatPage } from "@/components/retreats/retreat-page";

type SearchParams = { registered?: string; checkout?: string };

/**
 * The address every email, invite and Stripe return uses for a retreat.
 * A retreat has one page, its public one (/events/[slug]), which shows
 * each person what's theirs once they're signed in, so a published retreat
 * goes there, keeping ?registered and ?checkout. An unpublished one has no
 * public page yet: the people managing it see the same page here.
 */
async function RetreatRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const flash = await searchParams;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) redirect("/auth/login");

  const { data } = await supabase
    .from("events")
    .select(`${PUBLIC_EVENT_COLUMNS}, is_published`)
    .eq("id", eventId)
    .eq("kind", "retreat")
    .maybeSingle();
  if (!data) notFound();
  const event = data as PublicEvent & { is_published: boolean | null };

  if (event.is_published) {
    const query = new URLSearchParams();
    if (flash.registered) query.set("registered", flash.registered);
    if (flash.checkout) query.set("checkout", flash.checkout);
    const qs = query.toString();
    redirect(`${publicEventPath(event.slug)}${qs ? `?${qs}` : ""}`);
  }

  const cancelled = event.status === "cancelled";
  return (
    <RetreatPage event={event} past={!cancelled && hasHappened(event, new Date())} published={false} flash={flash} />
  );
}

export default function ProtectedRetreatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  return (
    <div className="flex w-full max-w-2xl flex-1 flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RetreatRedirect params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
