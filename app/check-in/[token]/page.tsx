import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { createAdminClient } from "@/lib/supabase/admin";
import { loadChapters } from "@/lib/chapters";
import { loadSelfCheckin } from "@/lib/self-checkin";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SelfCheckinForm } from "@/components/self-checkin-form";

export const metadata: Metadata = {
  title: "Check in · Fishing the Good Fight",
  robots: { index: false, follow: false },
};

type Params = Promise<{ token: string }>;

async function SelfCheckinLoader({ params }: { params: Params }) {
  const { token } = await params;
  await connection(); // whether check-in is open is about now, not build time
  const state = await loadSelfCheckin(token);
  if (state.kind === "invalid") notFound();
  const { event } = state;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-2xl">Check in</CardTitle>
        <CardDescription>
          {event.name} · {event.dateRange}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {state.kind === "unavailable" ? (
          <p className="text-base">{state.message}</p>
        ) : (
          <SelfCheckinForm
            token={token}
            eventName={event.name}
            eventChapter={event.chapter}
            registrationSectionIds={event.registrationSections}
            chapters={await loadChapters(createAdminClient())}
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Walk-up self check-in, opened from the QR code on the event's roster
 * (lib/self-checkin.ts). No sign-in: the token in the URL is the key, and
 * only during the event's check-in window.
 */
export default function SelfCheckinPage({ params }: { params: Params }) {
  return (
    <main className="flex min-h-screen w-full flex-col items-center">
      <div className="flex w-full max-w-lg flex-1 flex-col gap-6 p-4">
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
          <SelfCheckinLoader params={params} />
        </Suspense>
      </div>
    </main>
  );
}
