import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadMyTherapistProfile } from "@/lib/therapist-access";
import { profileToInput, THERAPIST_HOME } from "@/lib/therapist-directory";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { withNext } from "@/lib/safe-next";
import { TherapistProfileForm } from "@/components/therapist-profile-form";
import { ProfilePhotoEditor } from "@/components/profile-photo-editor";

/** Editing a therapist's own profile (the onboarding form, filled in). */
async function ProfileLoader() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) redirect(withNext("/auth/login", `${THERAPIST_HOME}/profile`));
  const userId = data.claims.sub as string;

  const profile = await loadMyTherapistProfile(supabase);
  if (!profile) redirect(THERAPIST_HOME);
  const [{ data: me }, photoUrls] = await Promise.all([
    supabase.from("profiles").select("first_name, last_name, email").eq("id", userId).maybeSingle(),
    loadPhotoUrls(supabase, [userId]),
  ]);

  return (
    <TherapistProfileForm
      initial={profileToInput(profile)}
      inviteToken={null}
      inviteFrom={null}
      isNew={false}
      userId={userId}
      w9OnFile={profile.w9_received ? { uploadedAt: profile.w9_uploaded_at ?? "" } : null}
      photo={
        <ProfilePhotoEditor
          userId={userId}
          name={profile.name}
          initials={initialsOf(me?.first_name, me?.last_name, profile.name)}
          photoUrl={photoUrls.get(userId) ?? null}
          mode="self"
        />
      }
    />
  );
}

export default function TherapistProfilePage() {
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-3xl">
      <div className="flex flex-col gap-1">
        <Link href={THERAPIST_HOME} className="text-sm text-muted-foreground hover:underline">
          ← Your therapist page
        </Link>
        <h1 className="text-2xl font-bold">Your therapist profile</h1>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <ProfileLoader />
      </Suspense>
    </div>
  );
}
