import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { eventChapterNames, loadChapters, timezoneForChapter } from "@/lib/chapters";
import { formatDateInZone } from "@/lib/format-date";
import { ROLE_LABELS, type Role } from "@/lib/roles";
import { CollapsibleCard } from "@/components/collapsible-card";
import { PersonRoles } from "@/components/admin/person-roles";
import { AdminSections, MemberProfile } from "@/components/person/member-profile";
import { RetreatsCard } from "@/components/person/retreats-card";
import { VolunteerSection } from "./volunteer-section";
import { Badge } from "@/components/ui/badge";

async function PersonLoader({ userId }: { userId: string }) {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) notFound();

  const [{ data: profile }, chapters, { data: signatures }, { data: healthYears }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", userId).maybeSingle(),
    loadChapters(supabase),
    supabase
      .from("waiver_signatures")
      .select("signed_name, signed_at, waiver:waivers(audience, year, title)")
      .eq("user_id", userId)
      .order("signed_at", { ascending: false }),
    // The latest year they have a health form on file for, not its content.
    supabase.rpc("health_history_latest_years", { p_user_ids: [userId] }),
  ]);
  if (!profile) notFound();

  const chapter = (profile.chapter as string | null)?.trim() || null;
  const name = [profile.first_name, profile.last_name].filter(Boolean).join(" ") || profile.email || "Unnamed";
  const email = (profile.email as string | null) ?? "";
  const role = profile.role as Role;
  const ledChapters = (profile.led_chapters as string[] | null) ?? [];
  const timeZone = timezoneForChapter(chapter, chapters);

  const waivers = (signatures ?? []) as unknown as {
    signed_name: string;
    signed_at: string;
    waiver: { audience: string; year: number; title: string } | null;
  }[];
  const latestHealthYear = ((healthYears ?? []) as { latest_year: number }[])[0]?.latest_year ?? null;

  return (
    <MemberProfile
      supabase={supabase}
      userId={userId}
      profile={profile}
      chapters={chapters}
      canEdit
      managedEventIds={null}
      beforeOutreach={<RetreatsCard supabase={supabase} userId={userId} />}
      badges={
        <>
          {role !== "participant" && <Badge variant="outline">{ROLE_LABELS[role]}</Badge>}
          {profile.access_removed_at && (
            <Badge variant="outline" className="border-red-500/50 text-red-700 dark:text-red-400">
              Access removed
            </Badge>
          )}
        </>
      }
    >
      <AdminSections>
        <VolunteerSection
          userId={userId}
          name={name}
          email={email}
          profile={profile}
          timeZone={timeZone}
          actorUserId={adminCheck.actor.userId}
        />

        <CollapsibleCard
          id="forms"
          title="Waivers & health form"
          summary={[
            waivers.length === 0
              ? "No waivers signed"
              : `${waivers.length} ${waivers.length === 1 ? "waiver" : "waivers"} signed`,
            latestHealthYear != null ? `health form ${latestHealthYear}` : "no health form",
          ].join(" · ")}
        >
          <div className="flex flex-col gap-3 text-sm">
            {waivers.length === 0 ? (
              <p className="text-muted-foreground">No waivers signed.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {waivers.map((w, i) => (
                  <li key={i}>
                    {w.waiver?.title ?? "Waiver"}
                    {w.waiver?.audience === "volunteer" && " (volunteer)"}: signed &ldquo;{w.signed_name}&rdquo; on{" "}
                    {formatDateInZone(w.signed_at, timeZone)}
                  </li>
                ))}
              </ul>
            )}
            {/* Only whether one is on file: health content stays behind the
              * logged health read functions (see CLAUDE.md). */}
            <p>
              Health form: {latestHealthYear != null ? `latest on file is ${latestHealthYear}` : "none on file"}
            </p>
          </div>
        </CollapsibleCard>

        <CollapsibleCard
          id="roles"
          title="Site role & access"
          summary={[
            role === "chapter_lead" && ledChapters.length > 0
              ? `Chapter lead: ${ledChapters.join(", ")}`
              : ROLE_LABELS[role],
            profile.can_view_volunteer_screening && "screening notes",
            profile.can_view_health_history && "health histories",
          ]
            .filter(Boolean)
            .join(" · ")}
        >
          <PersonRoles
            isSelf={userId === adminCheck.actor.userId}
            chapterOptions={eventChapterNames(chapters)}
            person={{
              id: userId,
              name,
              email,
              chapter: chapter ?? "",
              role,
              ledChapters,
              canViewScreening: Boolean(profile.can_view_volunteer_screening),
              canViewHealthHistory: Boolean(profile.can_view_health_history),
              accessRemovedAt: (profile.access_removed_at as string | null) ?? null,
            }}
          />
        </CollapsibleCard>

        <p className="text-sm text-muted-foreground">
          Same person with another login?{" "}
          <Link href={`/protected/admin/people/${userId}/merge`} className="underline underline-offset-4">
            Merge with another profile
          </Link>
        </p>
      </AdminSections>
    </MemberProfile>
  );
}

/**
 * An admin's page for anyone with an account: the member profile chapter
 * leads also see (components/person/member-profile.tsx), every block
 * editable, then the admin sections: their volunteer record, waivers and
 * health form, site role and access, and merging. Reached from a name on
 * Members, Team & access, or Certifications.
 */
export default async function PersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-2xl">
      <Link href="/protected/members?chapter=all&view=everyone" className="text-sm underline underline-offset-4">
        ← Members
      </Link>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <PersonLoader userId={id} />
      </Suspense>
    </div>
  );
}
