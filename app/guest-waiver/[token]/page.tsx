import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { GuestWaiverForm } from "@/components/guest-waiver-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadGuestWaiverPage } from "@/lib/event-guests-server";

export const metadata: Metadata = {
  title: "Sign the waiver · Fishing the Good Fight",
  robots: { index: false, follow: false },
};

type Params = Promise<{ token: string }>;

async function GuestWaiverLoader({ params }: { params: Params }) {
  const { token } = await params;
  await connection(); // the guest's signature state is about now
  const page = await loadGuestWaiverPage(token);
  if (page.kind === "invalid") notFound();
  const { event, waiver } = page;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">{event.name}</CardTitle>
        <CardDescription>
          {event.dateRange}
          {event.location ? ` · ${event.location}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm">
          Hi {page.guestName}, {page.hostName} is bringing you as their guest.
        </p>
        {event.cancelled ? (
          <p className="text-sm">This event has been cancelled.</p>
        ) : event.over && waiver.status !== "signed" ? (
          <p className="text-sm">This event is over.</p>
        ) : (
          <GuestWaiverForm token={token} waiver={waiver} guestName={page.guestName} />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * A plus-one signs the event's waiver here, from the link in their email
 * (lib/event-guests-server.ts). No sign-in: the token in the URL is the key.
 */
export default function GuestWaiverPage({ params }: { params: Params }) {
  return (
    <main className="flex min-h-screen w-full flex-col items-center">
      <div className="flex w-full max-w-lg flex-1 flex-col gap-6 p-4">
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
          <GuestWaiverLoader params={params} />
        </Suspense>
      </div>
    </main>
  );
}
