import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadManagedEventIds } from "@/lib/admin/require-admin";
import { loadChapters } from "@/lib/chapters";
import { MemberProfile } from "@/components/person/member-profile";

async function MemberLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id: userId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) notFound();
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const viewerId = claims?.claims?.sub as string | undefined;
  if (!viewerId) redirect("/auth/login");

  const { data: viewer } = await supabase.from("profiles").select("role").eq("id", viewerId).maybeSingle();
  // Admins have the full, editable page.
  if (viewer?.role === "admin") redirect(`/protected/admin/people/${userId}`);

  // null unless they're a chapter lead of the person's home chapter
  // (can_view_member_details), checked in the database.
  const { data: details, error } = await supabase.rpc("member_details", { p_user_id: userId });
  if (error) return <p className="text-sm text-red-500">Couldn&apos;t load this member: {error.message}</p>;
  if (!details) notFound();

  const [chapters, managedEventIds] = await Promise.all([loadChapters(supabase), loadManagedEventIds(supabase)]);
  const profile = details as Record<string, unknown>;
  const chapter = (profile.chapter as string | null) ?? "";

  return (
    <>
      <Link
        href={`/protected/members?chapter=${encodeURIComponent(chapter)}&view=everyone`}
        className="text-sm underline underline-offset-4"
      >
        ← Members
      </Link>
      <MemberProfile
        supabase={supabase}
        userId={userId}
        profile={profile}
        chapters={chapters}
        canEdit={false}
        managedEventIds={managedEventIds}
      />
      <p className="text-sm text-muted-foreground">
        Something here out of date? They can update it on their own profile, or ask an admin.
      </p>
    </>
  );
}

/**
 * A chapter lead's page for someone whose home chapter they lead, opened
 * from their name on Members: how to reach them, outreach, actual
 * attendance (every chapter's events), and their contact, emergency,
 * dietary and gear details. Read-only, except logging outreach and their
 * photo. The database decides who may see it (member_details,
 * member_attendance).
 */
export default function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-2xl">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <MemberLoader params={params} />
      </Suspense>
    </div>
  );
}
