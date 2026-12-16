import Image from "next/image";
import { PersonAvatar } from "@/components/person-avatar";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import Link from "next/link";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { Button } from "@/components/ui/button";
import { AccountMenu, ManageMenu } from "@/components/header-menus";
import { MobileNav, type NavItem } from "@/components/mobile-nav";
import { NavLink } from "@/components/nav-link";

/** Signed out: the two-line logo; the reversed (white-lettered) one in dark mode. */
function HeaderWordmark() {
  return (
    <Link href="/" className="shrink-0" aria-label="Fishing the Good Fight home">
      <Image
        src="/brand/header-logo.png"
        alt="Fishing the Good Fight"
        width={490}
        height={96}
        priority
        className="h-8 w-auto sm:h-10 dark:hidden"
      />
      <Image
        src="/brand/header-logo-reversed.png"
        alt="Fishing the Good Fight"
        width={490}
        height={96}
        priority
        className="hidden h-8 w-auto sm:h-10 dark:block"
      />
    </Link>
  );
}

/** Signed in: the round FTGF emblem, which leaves room for the links. */
function HeaderEmblem() {
  return (
    <Link href="/" className="shrink-0" aria-label="Fishing the Good Fight home">
      <Image
        src="/brand/header-emblem.png"
        alt="Fishing the Good Fight"
        width={135}
        height={128}
        priority
        className="h-10 w-auto dark:hidden"
      />
      <Image
        src="/brand/header-emblem-reversed.png"
        alt="Fishing the Good Fight"
        width={135}
        height={128}
        priority
        className="hidden h-10 w-auto dark:block"
      />
    </Link>
  );
}

/**
 * One auth check backs both halves of the header (nav links on the left,
 * account area on the right) so it only hits Supabase once per render
 * instead of twice.
 */
async function HeaderContent() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;

  if (!claims) {
    return (
      <>
        <HeaderWordmark />
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href="/auth/login">Sign in</Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/auth/sign-up">Sign up</Link>
          </Button>
        </div>
      </>
    );
  }

  const userId = claims.sub as string;
  const [
    { data: profile },
    { data: volunteer },
    { data: hasEventAdminAccess },
    { data: memberChapters },
    { data: supportContext },
  ] = await Promise.all([
    supabase.from("profiles").select("role, first_name, last_name, photo_path").eq("id", userId).maybeSingle(),
    supabase.from("volunteers").select("user_id").eq("user_id", userId).maybeSingle(),
    supabase.rpc("has_event_admin_access"),
    // Members: admins and chapter leads.
    supabase.rpc("my_member_chapters"),
    // is_therapist: they've onboarded into the therapist directory.
    supabase.rpc("my_support_context"),
  ]);
  const isTherapist = (supportContext as { is_therapist?: boolean } | null)?.is_therapist === true;
  const isLeader = profile?.role === "admin" || ((memberChapters as string[] | null) ?? []).length > 0;
  // Everyone's pages, in the row.
  const main: NavItem[] = [
    { href: "/protected/events", label: "Events" },
    { href: "/retreats", label: "Retreats" },
    { href: "/protected/directory", label: "Directory" },
    { href: "/protected/support", label: "Support" },
  ];
  // Their own pages, under their photo.
  const mine: NavItem[] = [
    { href: "/protected/profile", label: "My profile" },
    ...(volunteer ? [{ href: "/protected/volunteer", label: "Volunteer" }] : []),
    ...(isTherapist ? [{ href: "/protected/therapist", label: "Therapist" }] : []),
  ];
  // Leaders' tools: one "Manage" dropdown (or a plain link if there's one).
  const manage: NavItem[] = [
    ...(isLeader
      ? [
          { href: "/protected/members", label: "Members" },
          { href: "/protected/dashboard", label: "Dashboard" },
        ]
      : []),
    // Admins get the whole admin area; chapter leads and event leads get the
    // same entry point, which shows them only their own events.
    ...(profile?.role === "admin"
      ? [{ href: "/protected/admin", label: "Admin" }]
      : hasEventAdminAccess
        ? [{ href: "/protected/admin", label: "Manage events" }]
        : []),
  ];
  const photoUrl = profile?.photo_path ? ((await loadPhotoUrls(supabase, [userId])).get(userId) ?? null) : null;
  // First name when there is one; the email only if none is on file.
  const greeting = `Hey, ${(profile?.first_name as string | null)?.trim() || (claims.email as string)}!`;

  const avatar = (
    <PersonAvatar
      url={photoUrl}
      initials={initialsOf(profile?.first_name as string | null, profile?.last_name as string | null, (claims.email as string) ?? "")}
      size={32}
    />
  );

  // Phones get the Menu button instead of the link row.
  return (
    <>
      <div className="flex gap-5 items-center">
        <HeaderEmblem />
        {main.map((item) => (
          <span key={item.href} className="hidden md:inline">
            <NavLink href={item.href}>{item.label}</NavLink>
          </span>
        ))}
        {manage.length === 1 ? (
          <span className="hidden md:inline">
            <NavLink href={manage[0].href}>{manage[0].label}</NavLink>
          </span>
        ) : (
          manage.length > 1 && (
            <span className="hidden md:inline">
              <ManageMenu items={manage} />
            </span>
          )
        )}
      </div>
      <div className="hidden md:flex items-center">
        <AccountMenu avatar={avatar} greeting={greeting} items={mine} />
      </div>
      <MobileNav groups={[main, mine, manage]} greeting={greeting} />
    </>
  );
}

export function SiteHeader() {
  return (
    <nav className="site-header w-full flex justify-center border-b border-b-foreground/10 h-16 print:hidden">
      <div className="w-full max-w-5xl flex justify-between items-center p-3 px-5 text-sm">
        <Suspense fallback={<HeaderWordmark />}>
          <HeaderContent />
        </Suspense>
      </div>
    </nav>
  );
}
