import { notFound, redirect } from "next/navigation";
import { loadPhotoUrls } from "@/lib/profile-photos";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { MembersView, type PersonTags } from "@/components/members-view";
import { AddPersonForm } from "@/components/admin/add-person-form";
import { TeamAccess } from "@/components/admin/team-access";
import { eventChapterNames, homeChapterOption, loadChapters, NOT_LOCAL_CHAPTER } from "@/lib/chapters";
import type { VolunteerStatus } from "@/lib/volunteers";
import { todayInZone } from "@/lib/format-date";
import {
  describeMember,
  MEMBER_VIEWS,
  memberSettingsFrom,
  type MemberStats,
  type MemberView,
} from "@/lib/members";

// Room for an email sent from here to go out in the background of the
// request that queued it (lib/actions/bulk-email.ts).
export const maxDuration = 300;

/** "All chapters" in the switcher (admins). */
const ALL = "all";
/** Admins: people whose home chapter is "No local chapter" (any spelling). */
const NOT_LOCAL = "not-local";
/** Admins: people with no home chapter, or one that isn't a chapter. */
const UNASSIGNED = "unassigned";

type MembersSearchParams = { chapter?: string; view?: string };

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/** Admins only: each person's site role (when above participant),
 * volunteer status and approved roles, and whether they're in the member
 * directory, for the tags on Everyone and its "Who" filter, plus the active
 * role types in their usual order. */
async function loadPersonTags(
  supabase: SupabaseServerClient,
): Promise<{ tags: Record<string, PersonTags>; roleTypeNames: string[] }> {
  const [{ data: staff }, { data: volunteers }, { data: approvals }, { data: roleTypes }, { data: listed }] = await Promise.all([
    supabase.from("profiles").select("id, role").in("role", ["admin", "chapter_lead"]),
    supabase.from("volunteers").select("user_id, status"),
    supabase
      .from("volunteer_role_approvals")
      .select("volunteer_id, role_type:volunteer_role_types(name)")
      .is("revoked_at", null),
    supabase.from("volunteer_role_types").select("name").eq("active", true).order("sort_order", { ascending: true }),
    supabase.from("profiles").select("id").eq("directory_opt_in", true),
  ]);
  const tags: Record<string, PersonTags> = {};
  const tagFor = (id: string) => (tags[id] ??= {});
  for (const p of staff ?? []) tagFor(p.id as string).role = p.role as PersonTags["role"];
  for (const p of listed ?? []) tagFor(p.id as string).listed = true;
  for (const v of volunteers ?? []) {
    tagFor(v.user_id as string).volunteer = { status: v.status as VolunteerStatus, roles: [] };
  }
  for (const a of (approvals ?? []) as unknown as { volunteer_id: string; role_type: { name: string } | null }[]) {
    if (a.role_type) tags[a.volunteer_id]?.volunteer?.roles.push(a.role_type.name);
  }
  return { tags, roleTypeNames: (roleTypes ?? []).map((r) => r.name as string) };
}

async function MembersLoader({ searchParams }: { searchParams: Promise<MembersSearchParams> }) {
  const { chapter: requested, view: viewParam } = await searchParams;
  const requestedView: MemberView =
    viewParam && viewParam in MEMBER_VIEWS ? (viewParam as MemberView) : "outreach";
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub as string | undefined;
  if (!userId) redirect("/auth/login");

  const [{ data: profile }, { data: myChapters }, { data: settingsRow }, chapters] = await Promise.all([
    supabase.from("profiles").select("role, led_chapters").eq("id", userId).maybeSingle(),
    supabase.rpc("my_member_chapters"),
    supabase.from("app_settings").select("*").maybeSingle(),
    loadChapters(supabase),
  ]);
  const isAdmin = profile?.role === "admin";
  const view: MemberView = requestedView === "team" && !isAdmin ? "outreach" : requestedView;
  const allChapterNames = chapters.map((c) => c.name);
  const visible = isAdmin ? allChapterNames : ((myChapters ?? []) as string[]);
  // Participants (and anyone with no chapter to see) don't get the page.
  if (!isAdmin && visible.length === 0) notFound();

  // One or more chapters (?chapter=Atlanta,Rome), or, for admins, one of
  // All, No local chapter or Unassigned on its own.
  const requestedList = (requested ?? "")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const special = isAdmin ? requestedList.find((c) => c === ALL || c === NOT_LOCAL || c === UNASSIGNED) : undefined;
  const picked = [...new Set(requestedList.filter((c) => visible.includes(c)))];
  const selectedList: string[] = special
    ? [special]
    : picked.length > 0
      ? picked
      : isAdmin
        ? [ALL]
        : [visible[0]];
  const selected = selectedList[0];

  // Names open the person's page: admins' editable one, or a chapter lead's
  // read-only one when every chapter shown is one they lead (member_details
  // checks it again).
  const ledChapters = profile?.role === "chapter_lead" ? ((profile.led_chapters as string[] | null) ?? []) : [];
  const profileBase = isAdmin
    ? "/protected/admin/people/"
    : selectedList.every((c) => ledChapters.includes(c))
      ? "/protected/members/"
      : null;

  // No local chapter and Unassigned are everyone's list, picked down here:
  // older spellings and chapters that no longer exist can't be matched by
  // name in the database.
  const everyone = selected === ALL || selected === NOT_LOCAL || selected === UNASSIGNED;
  const [results, adminTags] = await Promise.all([
    everyone
      ? Promise.all([supabase.rpc("members_list", { p_chapter: null, p_all: true })])
      : Promise.all(selectedList.map((c) => supabase.rpc("members_list", { p_chapter: c, p_all: false }))),
    isAdmin ? loadPersonTags(supabase) : null,
  ]);
  const error = results.find((r) => r.error)?.error;
  if (error) return <p className="text-sm text-red-500">Couldn&apos;t load members: {error.message}</p>;
  const data = results.flatMap((r) => (r.data ?? []) as MemberStats[]);

  const settings = memberSettingsFrom(settingsRow as Record<string, unknown> | null);
  const today = todayInZone("America/Denver");
  const homeOf = (row: MemberStats) => homeChapterOption(row.chapter, chapters);
  const members = data
    .filter((row) =>
      selected === NOT_LOCAL ? homeOf(row) === NOT_LOCAL_CHAPTER : selected === UNASSIGNED ? homeOf(row) === "" : true,
    )
    .map((row) => describeMember(row, settings, today));
  const photos = Object.fromEntries(await loadPhotoUrls(supabase, members.map((m) => m.user_id)));

  // Unassigned only: each person's address on their row, to pick a chapter
  // without opening them (admins read every profile). In batches, so a long
  // list doesn't overflow the request URL.
  let addresses: Record<string, { text: string; state: string }> | null = null;
  if (selected === UNASSIGNED) {
    addresses = {};
    const ids = members.map((m) => m.user_id);
    for (let i = 0; i < ids.length; i += 100) {
      const { data: rows } = await supabase
        .from("profiles")
        .select("id, address_line1, address_line2, city, state, postal_code")
        .in("id", ids.slice(i, i + 100));
      for (const p of rows ?? []) {
        const str = (key: string) => ((p as Record<string, string | null>)[key] ?? "").trim();
        const text = [
          str("address_line1"),
          str("address_line2"),
          [str("city"), [str("state"), str("postal_code")].filter(Boolean).join(" ")].filter(Boolean).join(", "),
        ]
          .filter(Boolean)
          .join(", ");
        addresses[p.id as string] = { text, state: str("state").toUpperCase() };
      }
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {isAdmin && <AddPersonForm chapterOptions={eventChapterNames(chapters)} />}
      <MembersView
        // A different chapter starts a fresh selection.
        key={selectedList.join(",")}
        members={members}
        photos={photos}
        today={today}
        view={view}
        chapterOptions={isAdmin ? [ALL, ...allChapterNames, NOT_LOCAL, UNASSIGNED] : visible}
        chapterLabels={{ [ALL]: "All chapters", [NOT_LOCAL]: NOT_LOCAL_CHAPTER, [UNASSIGNED]: "Unassigned" }}
        selected={selectedList}
        allValue={ALL}
        exclusiveValues={[ALL, NOT_LOCAL, UNASSIGNED]}
        mixedChapters={everyone || selectedList.length > 1}
        isAdmin={isAdmin}
        profileBase={profileBase}
        chapterNames={allChapterNames}
        addresses={addresses}
        chapterStates={Object.fromEntries(chapters.filter((c) => c.active).map((c) => [c.name, c.state]))}
        tags={adminTags?.tags ?? null}
        roleTypeNames={adminTags?.roleTypeNames ?? []}
        team={
          view === "team" ? (
            <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
              <TeamAccess />
            </Suspense>
          ) : null
        }
      />
    </div>
  );
}

/**
 * Members: who needs outreach, and everyone whose home chapter is a chapter,
 * with how engaged they are and who last reached out (lib/members.ts). For admins and chapter leads
 * (the chapters they lead); the database enforces it (members_list). Not the participant
 * directory, which is a separate, opt-in idea.
 *
 * Admins also manage people here: Add a person (volunteer or site role),
 * role and volunteer tags with a "Who" filter on Everyone, and the Team &
 * access tab (admins, chapter leads, sensitive-data access, removals). Each
 * name opens the person's page, where everything else about them is edited.
 */
export default function MembersPage({ searchParams }: { searchParams: Promise<MembersSearchParams> }) {
  return (
    <div className="flex-1 w-full flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Members</h1>
        <p className="text-sm text-muted-foreground">
          Who to reach out to, and everyone in the chapter. Log outreach when you call, text, email or talk with
          someone, so the rest of the team knows they&apos;ve been reached.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <MembersLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
