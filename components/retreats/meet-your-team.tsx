import { PersonAvatar } from "@/components/person-avatar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import type { createClient } from "@/lib/supabase/server";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

type TeamRow = {
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  roles: string[];
  leadership: boolean;
  bio: string | null;
};

/**
 * "Meet your team" on a retreat's page: its confirmed team, leadership
 * first, each with their photo, roles and bio. Only for whoever may see the
 * team (retreat_team: confirmed participants, the team, its managers);
 * nothing at all for anyone else, or before anyone is confirmed.
 */
export async function MeetYourTeam({ supabase, eventId }: { supabase: SupabaseServerClient; eventId: number }) {
  const { data, error } = await supabase.rpc("retreat_team", { p_event_id: eventId });
  if (error) return null;
  const team = ((data ?? []) as TeamRow[]).sort(
    (a, b) =>
      Number(b.leadership) - Number(a.leadership) ||
      `${a.first_name ?? ""} ${a.last_name ?? ""}`.localeCompare(`${b.first_name ?? ""} ${b.last_name ?? ""}`),
  );
  if (team.length === 0) return null;
  const photos = await loadPhotoUrls(supabase, team.map((t) => t.user_id));

  return (
    <Card id="team" className="scroll-mt-24">
      <CardHeader>
        <CardTitle>Meet your team</CardTitle>
        <CardDescription>The volunteers serving on this retreat.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {team.map((t) => {
            const name = [t.first_name, t.last_name].filter(Boolean).join(" ") || "A team member";
            return (
              <li key={t.user_id} className="flex gap-4 py-4 first:pt-0 last:pb-0">
                <PersonAvatar url={photos.get(t.user_id)} initials={initialsOf(t.first_name, t.last_name, name)} size={64} />
                <div className="flex min-w-0 flex-col gap-1 text-sm">
                  <span className="text-base font-semibold">{name}</span>
                  <span className="text-muted-foreground">{t.roles.join(", ")}</span>
                  {t.bio && <p className="whitespace-pre-line leading-relaxed">{t.bio}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
