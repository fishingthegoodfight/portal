import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { canVerifyTherapists } from "@/lib/therapist-access";

async function Gate({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  if (!(await canVerifyTherapists(supabase))) notFound();
  return <>{children}</>;
}

/**
 * The therapist directory's admin side: verifying licenses and inviting
 * therapists. Only an admin with profiles.can_verify_therapists (given from
 * Therapy Support → Settings & access). The database enforces the same rule
 * on every read and write (lib/therapist-access.ts).
 */
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}
