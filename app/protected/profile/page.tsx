import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { homeChapterOption, loadChapters } from "@/lib/chapters";
import { ProfileForm } from "@/components/profile-form";
import { DirectorySettingsForm } from "@/components/directory-settings-form";
import { directorySettingsFrom } from "@/lib/member-directory";
import { ProfilePhotoEditor } from "@/components/profile-photo-editor";
import { BioEditor } from "@/components/bio-editor";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { formatPhoneNumber } from "@/lib/phone";
import {
  profileValueFromColumn,
  REGISTRATION_SECTIONS,
} from "@/lib/registration-sections";

// Only ever redirect back into our own /protected pages — a bare "starts
// with /protected/" check keeps this from being turned into an open redirect
// via a return_to like "https://evil.example" or "//evil.example".
function safeReturnTo(value: string | undefined): string | null {
  if (!value) return null;
  return value.startsWith("/protected/") ? value : null;
}

async function ProfileFormLoader({
  searchParams,
}: {
  searchParams: Promise<{ return_to?: string }>;
}) {
  const { return_to } = await searchParams;
  const returnTo = safeReturnTo(return_to);

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();

  if (error || !data?.claims) {
    redirect("/auth/login");
  }

  const userId = data.claims.sub as string;
  const userEmail = data.claims.email as string;

  // select("*") rather than an explicit column list so a new registration
  // section's profile column (see lib/registration-sections.ts) is picked up
  // here automatically, same as the RSVP page loader does.
  const [{ data: profile }, { data: volunteer }, chapters, { data: roleKeys }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", userId).maybeSingle(),
    supabase.from("volunteers").select("status").eq("user_id", userId).maybeSingle(),
    loadChapters(supabase),
    // Their approved roles: a retreat therapist's bio asks for more.
    supabase
      .from("volunteer_role_approvals")
      .select("role_type:volunteer_role_types(key)")
      .eq("volunteer_id", userId)
      .is("revoked_at", null),
  ]);
  const isTherapist = ((roleKeys ?? []) as unknown as { role_type: { key: string } | null }[]).some(
    (a) => a.role_type?.key === "retreat_therapist",
  );

  // Every registration field's current value, keyed by its profile column —
  // formatted (e.g. the phone mask) in case a stored value predates that
  // formatting, same as the RSVP page does for its own initial values.
  const photoUrl = profile?.photo_path ? ((await loadPhotoUrls(supabase, [userId])).get(userId) ?? null) : null;

  const registrationFields: Record<string, string> = {};
  for (const section of REGISTRATION_SECTIONS) {
    for (const field of section.fields) {
      registrationFields[field.key] = profileValueFromColumn(field, profile?.[field.key]);
    }
  }

  return (
    <>
    <section className="flex flex-col gap-2 rounded-md border p-4">
      <h2 className="font-semibold">Your photo (optional)</h2>
      <p className="text-sm text-muted-foreground">
        Helps your chapter leaders put a name to your face. Only leaders who look after events you come to see it, never
        the public{volunteer ? ", and if you serve on a retreat team, that retreat's participants and team" : ""}. If
        you&apos;re in the member directory, other signed-in members see it there too. You can remove it any time.
      </p>
      <ProfilePhotoEditor
        userId={userId}
        name={[profile?.first_name, profile?.last_name].filter(Boolean).join(" ")}
        initials={initialsOf(profile?.first_name, profile?.last_name, userEmail ?? "")}
        photoUrl={photoUrl}
        mode="self"
      />
    </section>
    <section id="directory" className="flex scroll-mt-20 flex-col gap-2 rounded-md border p-4">
      <h2 className="font-semibold">Member directory</h2>
      <DirectorySettingsForm userId={userId} initial={directorySettingsFrom(profile)} />
    </section>
    {volunteer && (
      <section className="flex flex-col gap-2 rounded-md border p-4">
        <h2 className="font-semibold">Your bio for retreats</h2>
        <BioEditor initial={(profile?.bio as string | null) ?? ""} therapist={isTherapist} />
      </section>
    )}
    <ProfileForm
      userId={userId}
      loginEmail={profile?.email ?? userEmail ?? ""}
      returnTo={returnTo}
      initialProfile={{
        first_name: profile?.first_name ?? "",
        last_name: profile?.last_name ?? "",
        // Reformat in case the stored value predates the phone mask (e.g.
        // pasted or entered before this field forced a format) so the
        // display is always standardized, not just newly-typed input.
        phone: formatPhoneNumber(profile?.phone ?? ""),
        chapter: homeChapterOption(profile?.chapter, chapters),
        address_line1: profile?.address_line1 ?? "",
        address_line2: profile?.address_line2 ?? "",
        city: profile?.city ?? "",
        state: profile?.state ?? "",
        postal_code: profile?.postal_code ?? "",
      }}
      initialRegistrationFields={registrationFields}
      chapters={chapters}
      initialChapterEmails={profile?.chapter_emails !== false}
      initialSmsConsent={profile?.sms_consent === true}
      // Only approved volunteers are sent the opportunities email (or the
      // finish-registration nudge), so only they see the setting.
      initialOpportunitiesEmail={
        volunteer?.status === "approved" ? profile?.volunteer_opportunities_email !== false : null
      }
    />
    </>
  );
}

export default function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ return_to?: string }>;
}) {
  return (
    <div className="flex-1 w-full flex flex-col gap-8 max-w-lg">
      <div>
        <h1 className="font-bold text-2xl mb-1">Your profile</h1>
        <p className="text-sm text-muted-foreground">
          Keep your contact details up to date. This information is used to
          pre-fill RSVPs and volunteer signups.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <ProfileFormLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
