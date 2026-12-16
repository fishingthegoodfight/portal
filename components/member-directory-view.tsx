"use client";

import { useMemo, useState } from "react";

import {
  CALL_OR_TEXT,
  callTimesText,
  personName,
  type DirectoryPerson,
  type DirectoryRetreat,
} from "@/lib/member-directory";
import { initialsOf } from "@/lib/profile-photos";
import { formatPhoneNumber } from "@/lib/phone";
import { retreatDateLabel } from "@/lib/retreat-volunteers";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

type Listed = Extract<DirectoryPerson, { listed: true }>;

function Pill({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded-full border px-3 py-1 text-sm",
        active ? "border-foreground bg-foreground text-background" : "hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

/** One person: photo, name, where, badges, how to reach them. */
function PersonCard({
  p,
  photoUrl,
  teamRole,
}: {
  p: DirectoryPerson;
  photoUrl: string | null;
  /** On a retreat's list: their role on its team. */
  teamRole?: string | null;
}) {
  const name = personName(p);
  const phone = p.phone ? formatPhoneNumber(p.phone) : null;
  const digits = p.phone?.replace(/[^\d+]/g, "") ?? "";
  const listed = p.listed ? p : null;
  const times = listed ? callTimesText(listed.call_times) : "";
  return (
    <li className="flex gap-3 rounded-md border p-3 text-sm">
      <PersonAvatar url={photoUrl} initials={initialsOf(p.first_name, p.last_name, name)} size={56} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{name}</span>
          {listed && (listed.chapter || listed.region) && (
            <span className="text-muted-foreground">{[listed.chapter, listed.region].filter(Boolean).join(" · ")}</span>
          )}
        </div>
        {(teamRole || listed) && (
          <div className="flex flex-wrap gap-1.5">
            {teamRole && <Badge variant="secondary">Retreat team · {teamRole}</Badge>}
            {listed?.open_to_calls && (
              <Badge className="border-transparent bg-green-700 text-white hover:bg-green-700">Glad to hear from you</Badge>
            )}
            {listed?.chapter_lead && <Badge variant="outline">Chapter lead</Badge>}
            {listed?.retreat_team && !teamRole && <Badge variant="outline">Retreat team</Badge>}
            {listed?.volunteer && <Badge variant="outline">Volunteer</Badge>}
          </div>
        )}
        {listed && (times || listed.call_or_text || listed.call_note) && (
          <div className="flex flex-col gap-0.5">
            {(times || listed.call_or_text) && (
              <span className="text-muted-foreground">
                {[
                  times && `Best: ${times.charAt(0).toLowerCase()}${times.slice(1)}`,
                  listed.call_or_text && CALL_OR_TEXT[listed.call_or_text],
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
            {listed.call_note && <span className="italic">&ldquo;{listed.call_note}&rdquo;</span>}
          </div>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {phone && (
            <>
              <a href={`tel:${digits}`} className="underline underline-offset-4">
                {phone}
              </a>
              <a href={`sms:${digits}`} className="underline underline-offset-4">
                Text
              </a>
            </>
          )}
          {p.email && (
            <a href={`mailto:${p.email}`} className="underline underline-offset-4 [overflow-wrap:anywhere]">
              {p.email}
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * The directory, filtered in the browser. Everyone: search, region and
 * chapter, "glad to hear from you", and badges; the viewer's own chapter,
 * then region, first. My retreats: each retreat he was at, with the others
 * from it who are in the directory or shared their contact with it.
 */
export function MemberDirectoryView({
  people,
  retreats,
  photoUrls,
  myChapter,
  myRegion,
}: {
  people: DirectoryPerson[];
  retreats: DirectoryRetreat[];
  photoUrls: Record<string, string>;
  myChapter: string | null;
  myRegion: string | null;
}) {
  const [tab, setTab] = useState<"everyone" | "retreats">("everyone");
  const [query, setQuery] = useState("");
  const [regions, setRegions] = useState<string[]>([]);
  const [chapter, setChapter] = useState("");
  const [glad, setGlad] = useState(false);
  const [badges, setBadges] = useState<("chapter_lead" | "retreat_team" | "volunteer")[]>([]);
  const [retreatId, setRetreatId] = useState<number | null>(retreats[0]?.id ?? null);

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const listed = useMemo(() => people.filter((p): p is Listed => p.listed), [people]);
  const regionNames = useMemo(
    () => [...new Set(listed.map((p) => p.region).filter((r): r is string => Boolean(r)))].sort(),
    [listed],
  );
  const chapterNames = useMemo(
    () =>
      [
        ...new Set(
          listed
            .filter((p) => regions.length === 0 || (p.region && regions.includes(p.region)))
            .map((p) => p.chapter)
            .filter((c): c is string => Boolean(c)),
        ),
      ].sort(),
    [listed, regions],
  );

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rank = (p: Listed) => (myChapter && p.chapter === myChapter ? 0 : myRegion && p.region === myRegion ? 1 : 2);
    return listed
      .filter((p) => regions.length === 0 || (p.region && regions.includes(p.region)))
      .filter((p) => !chapter || p.chapter === chapter)
      .filter((p) => !glad || p.open_to_calls)
      .filter((p) => badges.length === 0 || badges.some((b) => p[b]))
      .filter((p) => !q || [personName(p), p.chapter, p.email].join(" ").toLowerCase().includes(q))
      .sort((a, b) => rank(a) - rank(b));
  }, [listed, query, regions, chapter, glad, badges, myChapter, myRegion]);

  const retreat = retreats.find((r) => r.id === retreatId) ?? null;
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="flex flex-col gap-5">
      {retreats.length > 0 && (
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          <Pill active={tab === "everyone"} onClick={() => setTab("everyone")}>
            Everyone ({listed.length})
          </Pill>
          <Pill active={tab === "retreats"} onClick={() => setTab("retreats")}>
            Guys from my retreats
          </Pill>
        </div>
      )}

      {tab === "retreats" && retreat ? (
        <div className="flex flex-col gap-4">
          {retreats.length > 1 && (
            <div className="grid gap-1.5 sm:max-w-sm">
              <Label htmlFor="dir_retreat">Retreat</Label>
              <Select id="dir_retreat" value={String(retreat.id)} onChange={(e) => setRetreatId(Number(e.target.value))}>
                {retreats.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <p className="text-sm text-muted-foreground">
            {retreat.name}, {retreatDateLabel(retreat.starts_at, retreat.ends_at, retreat.timezone)}. Everyone from it who&apos;s
            in the directory or chose to share their contact with the others from this retreat. Only people who were
            there see this list.
          </p>
          {retreat.people.length === 0 ? (
            <p className="text-sm">Nobody else from this retreat has shared their contact yet.</p>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {[...retreat.people]
                .map((x) => ({ ...x, p: byId.get(x.id) }))
                .filter((x): x is { id: string; team_role: string | null; p: DirectoryPerson } => Boolean(x.p))
                .sort((a, b) => Number(a.team_role !== null) - Number(b.team_role !== null) || personName(a.p).localeCompare(personName(b.p)))
                .map((x) => (
                  <PersonCard key={x.id} p={x.p} photoUrl={x.p.listed ? (photoUrls[x.id] ?? null) : null} teamRole={x.team_role} />
                ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-3 rounded-md border p-3">
            <Input
              type="search"
              placeholder="Search name, chapter or email"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search the directory"
              className="sm:max-w-sm"
            />
            {regionNames.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">Region</span>
                <div role="group" aria-label="Region" className="flex flex-wrap gap-2">
                  {regionNames.map((r) => (
                    <Pill
                      key={r}
                      active={regions.includes(r)}
                      onClick={() => {
                        setRegions(toggle(regions, r));
                        setChapter("");
                      }}
                    >
                      {r}
                    </Pill>
                  ))}
                </div>
              </div>
            )}
            <div className="grid gap-1.5 sm:max-w-sm">
              <Label htmlFor="dir_chapter">Chapter</Label>
              <Select id="dir_chapter" value={chapter} onChange={(e) => setChapter(e.target.value)}>
                <option value="">Any chapter</option>
                {chapterNames.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={glad} onCheckedChange={(c) => setGlad(c === true)} />
                Glad to hear from you
              </label>
              {(
                [
                  ["chapter_lead", "Chapter leads"],
                  ["retreat_team", "Retreat team"],
                  ["volunteer", "Volunteers"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-2">
                  <Checkbox checked={badges.includes(key)} onCheckedChange={() => setBadges(toggle(badges, key))} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {shown.length} {shown.length === 1 ? "person" : "people"}
            {myChapter && regions.length === 0 && !chapter ? `, ${myChapter} first` : ""}.
          </p>
          {shown.length === 0 ? (
            <p className="text-sm">Nobody matches. Try fewer filters.</p>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {shown.map((p) => (
                <PersonCard key={p.id} p={p} photoUrl={photoUrls[p.id] ?? null} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
