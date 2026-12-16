import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadPhotoUrls } from "@/lib/profile-photos";
import { directorySettingsFrom, type MemberDirectory } from "@/lib/member-directory";
import { DirectorySettingsForm } from "@/components/directory-settings-form";
import { MemberDirectoryView } from "@/components/member-directory-view";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

async function DirectoryLoader() {
  const supabase = await createClient();
  const { data: claims, error: authError } = await supabase.auth.getClaims();
  if (authError || !claims?.claims) redirect("/auth/login?next=/protected/directory");
  const userId = claims.claims.sub as string;

  const [{ data, error }, { data: me }] = await Promise.all([
    supabase.rpc("member_directory"),
    supabase
      .from("profiles")
      .select("directory_opt_in, open_to_calls, call_times, call_or_text, call_note")
      .eq("id", userId)
      .maybeSingle(),
  ]);
  if (error) return <p className="text-sm text-red-500">Couldn&apos;t load the directory: {error.message}</p>;
  const directory = data as MemberDirectory;
  const photos = await loadPhotoUrls(
    supabase,
    directory.people.filter((p) => p.listed && p.has_photo).map((p) => p.id),
  );
  const listed = directory.me?.listed ?? false;

  return (
    <div className="flex flex-col gap-6">
      {listed ? (
        <p className="text-sm text-muted-foreground">
          You&apos;re in the directory.{" "}
          <Link href="/protected/profile#directory" className="underline underline-offset-4">
            Edit your listing
          </Link>{" "}
          (good times to reach you, call or text, a line in your own words), or add a photo on your profile.
        </p>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>You&apos;re not in the directory</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm">
              So other guys can&apos;t find you here. Add yourself and they can reach you, and you can tell them you&apos;re
              glad to hear from them.
            </p>
            <DirectorySettingsForm userId={userId} initial={directorySettingsFrom(me)} />
          </CardContent>
        </Card>
      )}
      <MemberDirectoryView
        people={directory.people}
        retreats={directory.retreats}
        photoUrls={Object.fromEntries(photos)}
        myChapter={directory.me?.chapter ?? null}
        myRegion={directory.me?.region ?? null}
      />
    </div>
  );
}

/**
 * The member directory: signed-in members only, never public. Everyone who
 * chose to be in it, and the guys from each retreat the viewer was at
 * (member_directory(), lib/member-directory.ts).
 */
export default function DirectoryPage() {
  return (
    <div className="flex w-full max-w-4xl flex-1 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold">Directory</h1>
        <p className="text-sm">
          FTGF guys who&apos;ve chosen to stay in touch. Reach out: a call or a text means more than you&apos;d think.
        </p>
        <p className="text-xs text-muted-foreground">
          Only signed-in members see this. Please keep these details within FTGF.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <DirectoryLoader />
      </Suspense>
    </div>
  );
}
