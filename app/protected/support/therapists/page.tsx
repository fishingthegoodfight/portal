import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadDirectory, loadSupportContext } from "@/lib/therapist-access";
import { loadMySupportRequests } from "@/lib/therapy-access";
import { loadPhotoUrls } from "@/lib/profile-photos";
import { TherapistDirectoryView } from "@/components/therapist-directory-view";

const OPEN = new Set(["awaiting_therapist", "member_details", "therapist_review", "submitted", "approved", "waitlisted"]);

async function DirectoryLoader({ searchParams }: { searchParams: Promise<{ scholarship?: string }> }) {
  const { scholarship } = await searchParams;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) redirect("/auth/login");

  const [therapists, context, requests] = await Promise.all([
    loadDirectory(supabase),
    loadSupportContext(supabase),
    loadMySupportRequests(supabase),
  ]);
  const photos = await loadPhotoUrls(
    supabase,
    therapists.map((t) => t.user_id).filter((id): id is string => Boolean(id)),
  );

  return (
    <TherapistDirectoryView
      therapists={therapists}
      photoUrls={Object.fromEntries(photos)}
      myState={context.state}
      scholarshipOnly={scholarship === "1"}
      canChoose={!requests.some((r) => OPEN.has(r.status))}
    />
  );
}

/**
 * The therapist directory, for any signed-in member: verified therapists
 * who chose to be listed and confirmed it in the last 6 months.
 */
export default function TherapistDirectoryPage({ searchParams }: { searchParams: Promise<{ scholarship?: string }> }) {
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-3xl">
      <div className="flex flex-col gap-2">
        <Link href="/protected/support" className="text-sm text-muted-foreground hover:underline">
          ← Support
        </Link>
        <h1 className="text-2xl font-bold">Therapist directory</h1>
        <p className="text-sm">
          Therapists who&apos;ve joined our network. Reach out to anyone directly: many offer a free first call. Those
          marked &ldquo;Takes FTGF scholarship&rdquo; can see you with FTGF&apos;s help paying.
        </p>
        <p className="text-xs text-muted-foreground">
          FTGF checks each therapist&apos;s license when they join, but doesn&apos;t screen, endorse or refer: you choose who&apos;s right
          for you. In a crisis, call or text 988, any time.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <DirectoryLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
