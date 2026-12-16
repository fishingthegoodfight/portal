"use client";

import { useMemo, useState } from "react";

import {
  ACCEPTING_LABELS,
  APPROACHES,
  CONTACT_FIRST_LABELS,
  FOCUS_AREAS,
  optionLabel,
  rateRange,
  SEES,
  type DirectoryEntry,
} from "@/lib/therapist-directory";
import { US_STATE_NAMES } from "@/lib/us-states";
import { ChooseTherapistButton } from "@/components/support-request-form";
import { PersonAvatar } from "@/components/person-avatar";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

function initials(name: string): string {
  const w = name.trim().split(/\s+/);
  return ((w[0]?.[0] ?? "") + (w.length > 1 ? (w[w.length - 1][0] ?? "") : "")).toUpperCase() || "?";
}

function Contact({ t }: { t: DirectoryEntry }) {
  const items: { key: string; node: React.ReactNode }[] = [];
  if (t.email) items.push({ key: "email", node: <a href={`mailto:${t.email}`} className="underline underline-offset-4">{t.email}</a> });
  if (t.phone) items.push({ key: "phone", node: <a href={`tel:${t.phone}`} className="underline underline-offset-4">{t.phone}</a> });
  if (t.booking_url)
    items.push({
      key: "booking",
      node: (
        <a href={t.booking_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          Book online
        </a>
      ),
    });
  // Their preferred way first.
  items.sort((a, b) => (a.key === t.contact_first ? -1 : b.key === t.contact_first ? 1 : 0));
  return (
    <div className="flex flex-col gap-1">
      {t.contact_first && <span className="text-xs text-muted-foreground">Best to reach them by {CONTACT_FIRST_LABELS[t.contact_first].toLowerCase()}</span>}
      <div className="flex flex-wrap gap-x-4 gap-y-1">{items.map((i) => <span key={i.key}>{i.node}</span>)}</div>
    </div>
  );
}

/**
 * The directory, filtered in the browser: by state (licensed there or by
 * a compact, so telehealth works; or an office there), in person or
 * telehealth, focus area, taking new clients, and FTGF scholarship.
 */
export function TherapistDirectoryView({
  therapists,
  photoUrls,
  myState,
  scholarshipOnly,
  canChoose,
}: {
  therapists: DirectoryEntry[];
  photoUrls: Record<string, string>;
  myState: string | null;
  scholarshipOnly: boolean;
  /** He has no request open, so he can choose one for the scholarship. */
  canChoose: boolean;
}) {
  const [state, setState] = useState(myState ?? "");
  const [format, setFormat] = useState<"" | "in_person" | "telehealth">("");
  const [focus, setFocus] = useState("");
  const [scholarship, setScholarship] = useState(scholarshipOnly);
  const [openOnly, setOpenOnly] = useState(false);

  const shown = useMemo(
    () =>
      therapists.filter((t) => {
        const officeHere = t.in_person && t.offices.some((o) => !state || o.state === state);
        const teleHere = t.telehealth && (!state || t.states.includes(state));
        if (format === "in_person" && !officeHere) return false;
        if (format === "telehealth" && !teleHere) return false;
        if (!format && state && !officeHere && !teleHere) return false;
        if (focus && !t.focus_areas.includes(focus)) return false;
        if (scholarship && !t.accepts_scholarship) return false;
        if (openOnly && t.accepting === "no") return false;
        return true;
      }),
    [therapists, state, format, focus, scholarship, openOnly],
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor="dir_state">Where you live</Label>
          <Select id="dir_state" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Any state</option>
            {Object.entries(US_STATE_NAMES).map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="dir_format">How</Label>
          <Select id="dir_format" value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
            <option value="">In person or telehealth</option>
            <option value="in_person">In person</option>
            <option value="telehealth">Telehealth</option>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="dir_focus">Focus</Label>
          <Select id="dir_focus" value={focus} onChange={(e) => setFocus(e.target.value)}>
            <option value="">Anything</option>
            {FOCUS_AREAS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm sm:col-span-3">
          <Checkbox checked={scholarship} onCheckedChange={(c) => setScholarship(c === true)} />
          Takes FTGF scholarship clients
        </label>
        <label className="flex items-center gap-2 text-sm sm:col-span-3">
          <Checkbox checked={openOnly} onCheckedChange={(c) => setOpenOnly(c === true)} />
          Taking new clients (or a waitlist)
        </label>
      </div>

      <p className="text-sm text-muted-foreground">
        {shown.length} therapist{shown.length === 1 ? "" : "s"}
        {state && ` for ${US_STATE_NAMES[state as keyof typeof US_STATE_NAMES] ?? state}`}. Telehealth therapists are
        shown where they&apos;re licensed to see you.
      </p>

      {shown.length === 0 ? (
        <p className="text-sm">
          No one matches yet. Our directory is new and growing: try fewer filters, or if you already have a
          therapist, invite them from your Support page.
        </p>
      ) : (
        <ul className="flex flex-col gap-4">
          {shown.map((t) => {
            const rate = rateRange(t.rate_min_cents, t.rate_max_cents);
            return (
              <li key={t.id} className="flex flex-col gap-3 rounded-md border p-4 text-sm">
                <div className="flex items-start gap-3">
                  <PersonAvatar url={t.user_id ? (photoUrls[t.user_id] ?? null) : null} initials={initials(t.name)} size={64} />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-base font-semibold">
                      {t.name}
                      {t.credentials && <span className="font-normal text-muted-foreground">, {t.credentials}</span>}
                    </span>
                    {t.practice && (
                      <span className="text-muted-foreground">
                        {t.website ? (
                          <a href={t.website} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                            {t.practice}
                          </a>
                        ) : (
                          t.practice
                        )}
                      </span>
                    )}
                    <div className="flex flex-wrap gap-1.5">
                      {t.accepts_scholarship && <Badge>Takes FTGF scholarship</Badge>}
                      {t.accepting && <Badge variant="secondary">{ACCEPTING_LABELS[t.accepting]}</Badge>}
                      {t.free_consult && <Badge variant="outline">Free consultation</Badge>}
                      {t.pre_licensed && <Badge variant="outline">Pre-licensed, supervised</Badge>}
                    </div>
                  </div>
                </div>

                {t.about && <p className="whitespace-pre-line">{t.about}</p>}
                {t.first_session && (
                  <div>
                    <p className="font-medium">A first session</p>
                    <p className="whitespace-pre-line text-muted-foreground">{t.first_session}</p>
                  </div>
                )}

                <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)]">
                  <dt className="text-muted-foreground">Where</dt>
                  <dd>
                    {[
                      t.in_person && t.offices.length > 0 && `In person in ${t.offices.map((o) => `${o.city}, ${o.state}`).join("; ")}`,
                      t.telehealth && `Telehealth in ${t.states.join(", ")}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </dd>
                  <dt className="text-muted-foreground">Focus</dt>
                  <dd>{t.focus_areas.map((f) => optionLabel(FOCUS_AREAS, f)).join(", ")}</dd>
                  {t.approaches.length > 0 && (
                    <>
                      <dt className="text-muted-foreground">Approaches</dt>
                      <dd>{t.approaches.map((a) => optionLabel(APPROACHES, a)).join(", ")}</dd>
                    </>
                  )}
                  {t.sees.length > 0 && (
                    <>
                      <dt className="text-muted-foreground">Sees</dt>
                      <dd>{t.sees.map((s) => optionLabel(SEES, s)).join(", ")}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Cost</dt>
                  <dd>
                    {[
                      rate && `${rate} a session`,
                      t.sliding_scale && "sliding scale",
                      t.insurance_plans && `in-network: ${t.insurance_plans}`,
                      t.superbills && "superbills for out-of-network",
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Ask them"}
                  </dd>
                  {t.languages && (
                    <>
                      <dt className="text-muted-foreground">Languages</dt>
                      <dd>{t.languages}</dd>
                    </>
                  )}
                </dl>

                <Contact t={t} />
                {canChoose && t.accepts_scholarship && <div><ChooseTherapistButton therapistId={t.id} name={t.name} /></div>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
