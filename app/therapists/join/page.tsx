import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { withNext } from "@/lib/safe-next";
import { THERAPIST_HOME } from "@/lib/therapist-directory";
import {
  formatCents,
  FTGF_MAX_CENTS,
  PAYMENTS_PER_APPROVAL,
  SESSION_FEE_CENTS,
  SESSIONS_PER_APPROVAL,
  SESSIONS_PER_PAYMENT,
} from "@/lib/therapy-support";
import { Button } from "@/components/ui/button";

/**
 * Where a therapist's invite email lands. Public: nothing here but the
 * program in general and the way in. Signed in, it goes straight to their
 * therapist page, which reads the invite.
 */
async function JoinLoader({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const { invite } = await searchParams;
  const token = invite && /^[0-9a-f]{64}$/.test(invite) ? invite : null;
  const next = token ? `${THERAPIST_HOME}?invite=${token}` : THERAPIST_HOME;

  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (data?.claims) redirect(next);

  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      <Button asChild>
        <Link href={withNext("/auth/sign-up", next)}>Create your account</Link>
      </Button>
      <Button asChild variant="outline">
        <Link href={withNext("/auth/login", next)}>I already have an account</Link>
      </Button>
    </div>
  );
}

export default function TherapistJoinPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  return (
    <main className="flex min-h-svh w-full justify-center p-6 md:p-10">
      <div className="flex w-full max-w-xl flex-col gap-5">
        <h1 className="text-2xl font-bold">Join Fishing the Good Fight&apos;s therapist network</h1>
        <p className="text-sm">
          Fishing the Good Fight is a nonprofit that helps men through fly fishing and community. Our therapist
          network has two parts, and you choose either or both:
        </p>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
          <li>
            <strong>The directory:</strong> our signed-in members can browse it to find someone to talk to.
          </li>
          <li>
            <strong>The FTGF scholarship:</strong> we help clients from our program pay for sessions. The fee is{" "}
            {formatCents(SESSION_FEE_CENTS)}, which you accept as payment in full: he pays you his share (at least
            $20, more if he&apos;s able) and FTGF pays the rest, up to {formatCents(FTGF_MAX_CENTS)}. Up to {SESSIONS_PER_APPROVAL} sessions
            an approval; you log sessions in our portal and we pay you once every {SESSIONS_PER_PAYMENT} sessions (at
            most {PAYMENTS_PER_APPROVAL} payments).
          </li>
        </ul>
        <p className="text-sm text-muted-foreground">
          First, create a portal account (or sign in if you have one). Then fill in your profile: about 15
          minutes. We verify your license before anything goes ahead. For the scholarship, have a signed W-9 ready
          to upload (a PDF or a photo).
        </p>
        <Suspense fallback={null}>
          <JoinLoader searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
