import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadInvitePreview, loadMyTherapistClients, loadMyTherapistProfile } from "@/lib/therapist-access";
import { EMPTY_PROFILE, THERAPIST_HOME } from "@/lib/therapist-directory";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { addDays, dateInZone, formatDateInZone, todayInZone } from "@/lib/format-date";
import { withNext } from "@/lib/safe-next";
import { CONTACT_EMAIL } from "@/lib/contact";
import { ONBOARDING_STATUS_LABELS } from "@/lib/therapy-support";
import { SCHOLARSHIP_TERMS_VERSION } from "@/lib/therapy-terms";
import { TherapistProfileForm } from "@/components/therapist-profile-form";
import { ReplaceW9Form, ViewMyW9Button } from "@/components/therapist-w9";
import { TherapistClients } from "@/components/therapist-clients";
import { ClaimInviteButton, ConfirmCurrentButton } from "@/components/therapist-buttons";
import { ProfilePhotoEditor } from "@/components/profile-photo-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const ZONE = "America/Denver";

type SearchParams = { invite?: string; saved?: string };

/**
 * A therapist's home: the onboarding form until they have a profile; then
 * where it stands (verification, listing, W-9), an invite to accept, and
 * their FTGF clients (confirm, log sessions, payments).
 */
async function TherapistLoader({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { invite, saved } = await searchParams;
  const token = invite && /^[0-9a-f]{64}$/.test(invite) ? invite : null;
  const here = token ? `${THERAPIST_HOME}?invite=${token}` : THERAPIST_HOME;

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) redirect(withNext("/auth/login", here));
  const userId = data.claims.sub as string;

  const [profile, preview] = await Promise.all([
    loadMyTherapistProfile(supabase),
    token ? loadInvitePreview(supabase, token) : Promise.resolve(null),
  ]);

  if (!profile) {
    const [{ data: me }, photoUrls] = await Promise.all([
      supabase.from("profiles").select("first_name, last_name, email, photo_path").eq("id", userId).maybeSingle(),
      loadPhotoUrls(supabase, [userId]),
    ]);
    const name = [me?.first_name, me?.last_name].filter(Boolean).join(" ");
    return (
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold">Join FTGF&apos;s therapist network</h1>
          <p className="text-sm">
            Fishing the Good Fight helps men through fly fishing and community. Our network has two parts, and you
            choose either or both: a <strong>directory</strong> our members can browse to find someone to talk to,
            and the <strong>FTGF scholarship</strong>, where we help your clients from our program pay for sessions.
          </p>
          <p className="text-sm text-muted-foreground">
            It takes about 15 minutes. We verify your license before you&apos;re listed or see any FTGF clients.
          </p>
        </div>
        {preview && !preview.open && (
          <p className="rounded-md border p-3 text-sm text-muted-foreground">
            That invite has already been used or was cancelled. You can still join below.
          </p>
        )}
        <TherapistProfileForm
          initial={{
            ...EMPTY_PROFILE,
            name: name || preview?.therapist_name || "",
            email: (me?.email as string | null) ?? "",
            payment_email: (me?.email as string | null) ?? "",
            accepts_scholarship: preview?.kind === "member" && preview.open,
          }}
          inviteToken={preview?.open ? token : null}
          inviteFrom={preview?.open && preview.kind === "member" ? preview.from || "One of our members" : null}
          isNew
          userId={userId}
          w9OnFile={null}
          photo={
            <ProfilePhotoEditor
              userId={userId}
              name={name}
              initials={initialsOf(me?.first_name, me?.last_name, (me?.email as string | null) ?? "")}
              photoUrl={photoUrls.get(userId) ?? null}
              mode="self"
            />
          }
        />
      </div>
    );
  }

  const clients = profile.accepts_scholarship || profile.onboarding_status === "verified" ? await loadMyTherapistClients(supabase) : [];
  const confirmedAt = profile.confirmed_current_at ?? profile.verified_at;
  // Five months on, a month before it drops out of the directory.
  const staleSoon = confirmedAt !== null && addDays(dateInZone(new Date(confirmedAt), ZONE), 150) <= todayInZone(ZONE);
  // The scholarship terms changed since they agreed: no new clients until
  // they agree to the current ones.
  const termsOutdated = profile.accepts_scholarship && profile.scholarship_terms_version !== SCHOLARSHIP_TERMS_VERSION;
  const needConfirm = profile.listed && profile.onboarding_status === "verified" && (staleSoon || !profile.listed_now);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-bold">Your FTGF therapist page</h1>
          <p className="text-sm text-muted-foreground">{profile.name}</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={`${THERAPIST_HOME}/profile`}>Edit your profile</Link>
        </Button>
      </div>

      {saved && <p className="text-sm text-green-700 dark:text-green-400">Saved. Thank you.</p>}

      {preview && token && (
        <Card>
          <CardHeader>
            <CardTitle>An invite</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            {preview.claimed_by_me ? (
              <p className="text-muted-foreground">You&apos;ve accepted this invite.</p>
            ) : !preview.open ? (
              <p className="text-muted-foreground">This invite has already been used or was cancelled.</p>
            ) : preview.kind === "member" ? (
              <>
                <p>
                  {preview.from || "One of our members"} asked FTGF to help pay for his sessions with you. Accept, and
                  we&apos;ll link his request to your profile.
                  {!profile.accepts_scholarship &&
                    " You'll also need to choose Yes under FTGF scholarship in your profile."}
                </p>
                <ClaimInviteButton token={token} />
              </>
            ) : (
              <p className="text-muted-foreground">You already have a profile, so there&apos;s nothing more to do here.</p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            Your profile <Badge variant="secondary">{ONBOARDING_STATUS_LABELS[profile.onboarding_status]}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          {profile.onboarding_status === "submitted" && (
            <p>We&apos;re verifying your license, usually within a few days. We&apos;ll email you when it&apos;s done.</p>
          )}
          {profile.onboarding_status === "needs_changes" && (
            <div className="flex flex-col gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">
              <p className="font-medium">Before we can verify it, please take a look:</p>
              <p className="whitespace-pre-line">{profile.verification_note}</p>
              <div>
                <Button asChild size="sm">
                  <Link href={`${THERAPIST_HOME}/profile`}>Update your profile</Link>
                </Button>
              </div>
            </div>
          )}
          {profile.onboarding_status === "inactive" && (
            <p>Your profile isn&apos;t active. Write to {CONTACT_EMAIL} if you&apos;d like to talk about it.</p>
          )}
          {profile.onboarding_status === "verified" && (
            <ul className="flex flex-col gap-1">
              <li>
                Directory:{" "}
                {!profile.listed
                  ? "not listed (your choice)."
                  : profile.listed_now
                    ? `listed. Last confirmed ${confirmedAt ? formatDateInZone(confirmedAt, ZONE) : "recently"}.`
                    : "hidden until you confirm it's still accurate."}
              </li>
              <li>
                FTGF scholarship:{" "}
                {!profile.accepts_scholarship
                  ? "not taking scholarship clients."
                  : termsOutdated
                    ? "waiting for you to agree to the updated terms."
                    : "you're set up to see FTGF scholarship clients."}
              </li>
            </ul>
          )}
          {needConfirm && <ConfirmCurrentButton />}
          {termsOutdated && (
            <div className="flex flex-col gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-amber-900 dark:text-amber-200">
              <p className="font-medium">We&apos;ve updated the FTGF scholarship terms.</p>
              <p>
                Please read them and agree again in your profile. Until you do, you can&apos;t take on new FTGF
                scholarship clients. Clients you&apos;re already seeing, and logging their sessions, aren&apos;t affected.
                Professional liability insurance is now required to see scholarship clients.
              </p>
              <div>
                <Button asChild size="sm">
                  <Link href={`${THERAPIST_HOME}/profile`}>Review the terms</Link>
                </Button>
              </div>
            </div>
          )}
          {profile.accepts_scholarship && (
            <div className="flex flex-col gap-2 rounded-md border p-3">
              {profile.w9_received ? (
                <>
                  <p>
                    W-9: on file
                    {profile.w9_uploaded_at && <>, uploaded {formatDateInZone(profile.w9_uploaded_at, ZONE)}</>}.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {profile.w9_path && <ViewMyW9Button />}
                  </div>
                  <ReplaceW9Form userId={userId} needed={false} />
                </>
              ) : (
                <>
                  <p className="font-medium text-amber-700 dark:text-amber-400">
                    Please upload a new W-9. New FTGF scholarship clients can&apos;t choose you until you do.
                  </p>
                  <ReplaceW9Form userId={userId} needed />
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {(profile.accepts_scholarship || clients.length > 0) && (
        <Card>
          <CardHeader>
            <CardTitle>Your FTGF scholarship clients</CardTitle>
          </CardHeader>
          <CardContent>
            <TherapistClients clients={clients} today={todayInZone(ZONE)} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function TherapistPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-3xl">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <TherapistLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
