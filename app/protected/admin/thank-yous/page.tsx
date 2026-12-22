import Link from "next/link";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { AdminOnlyGate } from "@/components/admin/admin-only-gate";
import { GiftRecipientForm, GiftThanksButtons, GiftThanksUndo } from "@/components/admin/gift-thanks";
import { formatDateInZone } from "@/lib/format-date";
import { money } from "@/lib/retreat-payments";
import {
  describeGift,
  giftCaveats,
  giftKey,
  giftTotalCents,
  loadRetreatGifts,
  THANKS_METHOD_LABELS,
  type RetreatGift,
} from "@/lib/retreat-gifts";

const ZONE = "America/Denver";

function GiftSummary({ gift: g }: { gift: RetreatGift }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        {g.user_id ? (
          <Link href={`/protected/admin/people/${g.user_id}`} className="font-medium underline-offset-4 hover:underline">
            {g.name}
          </Link>
        ) : (
          <span className="font-medium">{g.name}</span>
        )}
        <span className="font-medium">{money(giftTotalCents(g))} gift</span>
      </div>
      <span className="text-sm">{describeGift(g)}</span>
      <span className="text-sm text-muted-foreground">
        <Link
          href={`/protected/admin/retreats/${g.event_id}/registrations/${g.registration_id}`}
          className="underline-offset-4 hover:underline"
        >
          {g.retreatName}
        </Link>
        {[` · first paid ${formatDateInZone(g.first_paid_at, ZONE)}`, ...giftCaveats(g)].join(" · ")}
      </span>
    </div>
  );
}

/** Everyone whose retreat payment includes a gift: who's still to thank,
 * oldest first, then who's been thanked, how and by whom. */
async function ThankYous() {
  const supabase = await createClient();
  const [gifts, { data: admins }, { data: settings }] = await Promise.all([
    loadRetreatGifts(supabase).catch((err: unknown) => (err instanceof Error ? err.message : String(err))),
    supabase.from("profiles").select("id, first_name, last_name, email").eq("role", "admin").order("first_name"),
    supabase.from("retreat_settings").select("gift_thanks_recipient_id").maybeSingle(),
  ]);
  if (typeof gifts === "string") {
    return <p className="text-sm text-red-500">Couldn&apos;t load the list: {gifts}. (Has the 2026-12-22 SQL been run?)</p>;
  }
  const toThank = gifts.filter((g) => !g.thanked_at).reverse();
  const thanked = gifts
    .filter((g) => g.thanked_at)
    .sort((a, b) => (b.thanked_at as string).localeCompare(a.thanked_at as string));
  const recipient = (settings?.gift_thanks_recipient_id as string | null | undefined) ?? "";
  const adminList = (admins ?? []).map((p) => ({
    id: p.id as string,
    name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || ((p.email as string | null) ?? "Someone"),
  }));

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">To thank ({toThank.length})</h2>
        {toThank.length === 0 ? (
          <p className="text-sm text-muted-foreground">Everyone has been thanked.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {toThank.map((g) => (
              <li key={giftKey(g)} id={giftKey(g)} className="flex scroll-mt-24 flex-col gap-3 rounded-md border p-4">
                <GiftSummary gift={g} />
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {g.phone && (
                    <a href={`tel:${g.phone.replace(/\D/g, "")}`} className="underline underline-offset-4">
                      {g.phone}
                    </a>
                  )}
                  {g.email && (
                    <a href={`mailto:${g.email}`} className="break-all underline underline-offset-4">
                      {g.email}
                    </a>
                  )}
                  {g.address.length > 0 && <span className="text-muted-foreground">{g.address.join(", ")}</span>}
                </div>
                <GiftThanksButtons registrationId={g.registration_id} paymentRound={g.payment_round} name={g.name} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {thanked.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Thanked ({thanked.length})</h2>
          <ul className="flex flex-col divide-y rounded-md border">
            {thanked.map((g) => (
              <li key={giftKey(g)} id={giftKey(g)} className="flex scroll-mt-24 flex-col gap-1 p-4">
                <GiftSummary gift={g} />
                <div className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                  <span>
                    {[
                      g.method && THANKS_METHOD_LABELS[g.method].done,
                      formatDateInZone(g.thanked_at as string, ZONE),
                      g.thankedByName && `marked by ${g.thankedByName}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <GiftThanksUndo registrationId={g.registration_id} paymentRound={g.payment_round} />
                </div>
                {g.note && <p className="whitespace-pre-wrap text-sm">{g.note}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2 border-t pt-4">
        <h2 className="text-lg font-semibold">Daily email</h2>
        <p className="text-sm text-muted-foreground">
          Each morning: new gifts, and everyone still to thank. Nothing is sent on a day with nobody to thank.
        </p>
        {!recipient && <p className="text-sm text-amber-700 dark:text-amber-400">Off: nobody is chosen to get it.</p>}
        {recipient && !adminList.some((a) => a.id === recipient) && (
          <p className="text-sm text-red-500">The person chosen isn&apos;t an admin any more, so it isn&apos;t sending. Choose someone.</p>
        )}
        <GiftRecipientForm admins={adminList} current={adminList.some((a) => a.id === recipient) ? recipient : ""} />
      </section>
    </div>
  );
}

export default function ThankYousPage() {
  return (
    <AdminOnlyGate>
      <div className="flex w-full max-w-3xl flex-col gap-6">
        <div>
          <h1 className="mb-1 text-2xl font-bold">Thank-yous</h1>
          <p className="text-sm text-muted-foreground">
            People who chose a retreat price above the true cost, or added a donation. They&apos;re listed from their
            first payment, even if they&apos;re paying over time.
          </p>
        </div>
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
          <ThankYous />
        </Suspense>
      </div>
    </AdminOnlyGate>
  );
}
