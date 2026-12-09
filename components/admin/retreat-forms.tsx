"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import {
  priceOptionsFromRetreatAction,
  saveRetreatBuilderAction,
  setRetreatPublishedAction,
} from "@/lib/actions/retreats";
import { AUDIENCE_LABELS, centsToInput, RETREAT_AUDIENCES, type PriceOption, type RetreatAudience } from "@/lib/retreats";
import {
  fillStandardSessions,
  timezoneLabel,
  US_TIMEZONES,
  type BuilderAddress,
  type BuilderPrice,
  type BuilderSession,
  type RetreatBuilderInput,
  type SavedLocation,
  type StandardLinks,
} from "@/lib/retreat-builder";
import { US_STATE_NAMES, US_STATES } from "@/lib/us-states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

type Option = { value: string; label: string };

/**
 * The retreat builder: everything about a retreat on one page, for creating
 * one and for changing it later, with one Save button at the bottom. The
 * time zone follows the region, and the waiver follows the lodging's state.
 */

type Keyed<T> = T & { key: string };
let rowKey = 0;
const nextKey = () => `row${++rowKey}`;
const keyed = <T,>(rows: T[]): Keyed<T>[] => rows.map((r) => ({ ...r, key: nextKey() }));

function Section({ title, description, children }: { title: string; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4 rounded-lg border p-4 sm:p-6">
      <legend className="px-1 text-lg font-semibold">{title}</legend>
      {description && <p className="-mt-2 text-sm text-muted-foreground">{description}</p>}
      {children}
    </fieldset>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function StateSelect({ id, value, onChange, required }: { id: string; value: string; onChange: (v: string) => void; required?: boolean }) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} required={required}>
      <option value="">State…</option>
      {US_STATES.map((s) => (
        <option key={s} value={s}>
          {US_STATE_NAMES[s]}
        </option>
      ))}
    </Select>
  );
}

/** Name and full address, with a picker for the saved ones. */
function AddressBlock({
  prefix,
  what,
  value,
  onChange,
  saved,
  onPickSaved,
  save,
  onSave,
  requireState,
  namePlaceholder,
}: {
  prefix: string;
  what: string;
  value: BuilderAddress;
  onChange: (v: BuilderAddress) => void;
  saved: SavedLocation[];
  onPickSaved: (l: SavedLocation) => void;
  save: boolean;
  onSave: (v: boolean) => void;
  /** The lodging's state picks the waiver, so it's needed even early on. */
  requireState?: boolean;
  namePlaceholder: string;
}) {
  const set = (k: keyof BuilderAddress, v: string) => onChange({ ...value, [k]: v });
  const known = saved.some((l) => l.name.trim().toLowerCase() === value.name.trim().toLowerCase());
  return (
    <div className="flex flex-col gap-3">
      {saved.length > 0 && (
        <Field id={`${prefix}_saved`} label={`Use a saved ${what}`}>
          <Select
            id={`${prefix}_saved`}
            value=""
            onChange={(e) => {
              const l = saved.find((s) => String(s.id) === e.target.value);
              if (l) onPickSaved(l);
            }}
          >
            <option value="">Choose to fill in below…</option>
            {saved.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.city ? ` (${l.city}${l.state ? `, ${l.state}` : ""})` : ""}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field id={`${prefix}_name`} label="Name">
        <Input
          id={`${prefix}_name`}
          value={value.name}
          placeholder={namePlaceholder}
          onChange={(e) => set("name", e.target.value)}
        />
      </Field>
      <Field id={`${prefix}_street`} label="Street address">
        <Input id={`${prefix}_street`} value={value.street} autoComplete="off" onChange={(e) => set("street", e.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem_8rem]">
        <Field id={`${prefix}_city`} label="City or town">
          <Input id={`${prefix}_city`} value={value.city} onChange={(e) => set("city", e.target.value)} />
        </Field>
        <Field id={`${prefix}_state`} label="State">
          <StateSelect id={`${prefix}_state`} value={value.state} onChange={(v) => set("state", v)} required={requireState} />
        </Field>
        <Field id={`${prefix}_zip`} label="ZIP">
          <Input id={`${prefix}_zip`} inputMode="numeric" value={value.postalCode} onChange={(e) => set("postalCode", e.target.value)} />
        </Field>
      </div>
      {value.name.trim() && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={save} onCheckedChange={(c) => onSave(c === true)} />
          {known ? `Update the saved ${what} with these details` : `Save this ${what} for future retreats`}
        </label>
      )}
    </div>
  );
}

export function RetreatBuilder({
  eventId,
  initial,
  regions,
  regionZones,
  savedLocations,
  activeWaivers,
  otherRetreats,
  standardLinks,
}: {
  /** The usual link for each standard meeting (retreat settings). */
  standardLinks: StandardLinks;
  /** null = create. */
  eventId: number | null;
  initial: RetreatBuilderInput;
  regions: Option[];
  /** Region id → its chapters' time zones, most chapters first. */
  regionZones: Record<string, string[]>;
  savedLocations: SavedLocation[];
  /** "CO:2027" for each state and year with an active waiver. */
  activeWaivers: string[];
  /** Retreats to copy a price list from: value = event id. */
  otherRetreats: Option[];
}) {
  const router = useRouter();
  const [form, setForm] = useState<RetreatBuilderInput>(initial);
  // The standard meetings start from their usual dates, times and links.
  const [sessions, setSessions] = useState<Keyed<BuilderSession>[]>(() =>
    keyed(fillStandardSessions(initial.sessions, initial, standardLinks)),
  );
  // A new start or end date moves the standard meetings still on their usual dates.
  const setDate = (key: "startDate" | "endDate", value: string) => {
    const previous = { startDate: form.startDate, endDate: form.endDate };
    const dates = { ...previous, [key]: value };
    set(key, value);
    setSessions((ss) => fillStandardSessions(ss, dates, standardLinks, previous));
  };
  const [prices, setPrices] = useState<Keyed<BuilderPrice>[]>(() => keyed(initial.prices));
  const [copyFrom, setCopyFrom] = useState("");
  const [copyError, setCopyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof RetreatBuilderInput>(key: K, value: RetreatBuilderInput[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
  };

  // ---- Time zone: from the region ----
  const zones = form.regionId ? (regionZones[form.regionId] ?? []) : [];
  const zoneChoices = zones.length > 1 ? zones : zones.length === 0 ? US_TIMEZONES.map((z) => z.value) : [];
  const setRegion = (regionId: string) => {
    const z = regionZones[regionId] ?? [];
    setForm((f) => ({ ...f, regionId, timezone: z.length > 0 && !z.includes(f.timezone) ? z[0] : f.timezone }));
    setSaved(false);
  };

  // ---- Waiver: from the lodging's state ----
  const waiverYear = form.startDate ? Number(form.startDate.slice(0, 4)) : null;
  const waiverState = form.lodging.state;
  const hasWaiver = waiverState && waiverYear ? activeWaivers.includes(`${waiverState}:${waiverYear}`) : null;

  const pick = (kind: "lodging" | "fishing", l: SavedLocation) => {
    const address: BuilderAddress = {
      name: l.name,
      street: l.street_address ?? "",
      city: l.city ?? "",
      state: l.state ?? "",
      postalCode: l.postal_code ?? "",
    };
    setForm((f) =>
      kind === "lodging"
        ? { ...f, lodging: address, saveLodging: false }
        : {
            ...f,
            fishing: address,
            fishingLatitude: l.latitude == null ? "" : String(l.latitude),
            fishingLongitude: l.longitude == null ? "" : String(l.longitude),
            saveFishing: false,
          },
    );
    setSaved(false);
  };

  // ---- Sessions ----
  const updateSession = (key: string, patch: Partial<BuilderSession>) => {
    setSessions((ss) => ss.map((s) => (s.key === key ? { ...s, ...patch } : s)));
    setSaved(false);
  };
  const addSession = () => {
    setSessions((ss) => [
      ...ss,
      {
        key: nextKey(),
        id: null,
        title: "",
        date: "",
        startTime: "",
        endTime: "",
        meetingUrl: "",
        audience: "",
        showPublicly: false,
        standardKey: null,
      },
    ]);
    setSaved(false);
  };

  // ---- Prices ----
  const updatePrice = (key: string, patch: Partial<BuilderPrice>) => {
    setPrices((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : patch.isTrueCost ? { ...r, isTrueCost: false } : r)));
    setSaved(false);
  };
  const movePrice = (index: number, by: number) => {
    setPrices((rs) => {
      const next = [...rs];
      const [row] = next.splice(index, 1);
      next.splice(index + by, 0, row);
      return next;
    });
    setSaved(false);
  };
  const copyPrices = async () => {
    setCopyError(null);
    const result = await priceOptionsFromRetreatAction(Number(copyFrom));
    if (!result.ok) return setCopyError(result.error);
    if (result.data.length === 0) return setCopyError("That retreat has no price options.");
    if (prices.length > 0 && !confirm("Replace the price options below with that retreat's?")) return;
    setPrices(
      keyed(
        result.data.map((o: PriceOption) => ({
          id: null,
          label: o.label,
          amount: centsToInput(o.amount_cents),
          description: o.description ?? "",
          isTrueCost: o.is_true_cost,
        })),
      ),
    );
    setSaved(false);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setSaved(false);
    setError(null);
    const result = await saveRetreatBuilderAction(eventId, {
      ...form,
      // The row keys are for React only; the server ignores extra fields.
      sessions,
      prices,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      // Saved in part: on to its own page so the rest isn't created twice.
      if (eventId == null && "id" in result) router.push(`/protected/admin/retreats/${result.id}`);
      return;
    }
    if (eventId == null) {
      router.push(`/protected/admin/retreats/${result.data.id}?created=1`);
      return;
    }
    setSaved(true);
    router.refresh();
  };

  const lodgingSaved = savedLocations.filter((l) => l.kind === "lodging");
  const fishingSaved = savedLocations.filter((l) => l.kind === "fishing");

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <Section title="Basics">
        <Field id="retreat_name" label="Title">
          <Input id="retreat_name" value={form.name} onChange={(e) => set("name", e.target.value)} required />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="retreat_region"
            label="Region"
            hint={
              form.regionId && zoneChoices.length === 0
                ? `Times are in ${timezoneLabel(form.timezone)} time, the region's time zone.`
                : undefined
            }
          >
            <Select id="retreat_region" value={form.regionId} onChange={(e) => setRegion(e.target.value)} required>
              <option value="">Choose…</option>
              {regions.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
          {form.regionId && zoneChoices.length > 0 && (
            <Field
              id="retreat_timezone"
              label="Time zone"
              hint={zones.length > 1 ? "This region spans more than one time zone: which is the retreat in?" : undefined}
            >
              <Select id="retreat_timezone" value={form.timezone} onChange={(e) => set("timezone", e.target.value)}>
                {!zoneChoices.includes(form.timezone) && <option value={form.timezone}>{timezoneLabel(form.timezone)}</option>}
                {zoneChoices.map((z) => (
                  <option key={z} value={z}>
                    {timezoneLabel(z)}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="retreat_start_date" label="Starts">
            <div className="flex gap-2">
              <Input id="retreat_start_date" type="date" value={form.startDate} onChange={(e) => setDate("startDate", e.target.value)} required />
              <Input aria-label="Start time" type="time" className="w-32" value={form.startTime} onChange={(e) => set("startTime", e.target.value)} required />
            </div>
          </Field>
          <Field id="retreat_end_date" label="Ends">
            <div className="flex gap-2">
              <Input id="retreat_end_date" type="date" value={form.endDate} onChange={(e) => setDate("endDate", e.target.value)} required />
              <Input aria-label="End time" type="time" className="w-32" value={form.endTime} onChange={(e) => set("endTime", e.target.value)} required />
            </div>
          </Field>
        </div>
        <Field id="retreat_capacity" label="Capacity (participants)">
          <Input
            id="retreat_capacity"
            inputMode="numeric"
            placeholder="No limit"
            className="sm:w-48"
            value={form.capacity}
            onChange={(e) => set("capacity", e.target.value)}
          />
        </Field>
        <Field
          id="retreat_summary"
          label="Summary"
          hint={`Public. One line for the retreat tiles and the top of its page, like "Three days of fly fishing, rest and connection on the river." ${form.summary.trim().length}/160`}
        >
          <Input id="retreat_summary" maxLength={160} value={form.summary} onChange={(e) => set("summary", e.target.value)} />
        </Field>
        <Field
          id="retreat_description"
          label="Description"
          hint="Public. The lodging and the water are shown on the public page by name and town only (they're below, so don't repeat them here); the full addresses and map links are only for people on the retreat."
        >
          <Textarea id="retreat_description" rows={6} value={form.description} onChange={(e) => set("description", e.target.value)} />
        </Field>
      </Section>

      <Section
        title="Lodging"
        description="Where everyone stays. Its name and town are on the public page; the street address only for people on the retreat."
      >
        <AddressBlock
          prefix="lodging"
          what="lodging"
          value={form.lodging}
          onChange={(v) => set("lodging", v)}
          saved={lodgingSaved}
          onPickSaved={(l) => pick("lodging", l)}
          save={form.saveLodging}
          onSave={(v) => set("saveLodging", v)}
          requireState
          namePlaceholder="e.g. Elk Creek Lodge"
        />
        {!waiverState ? (
          <p className="text-sm text-muted-foreground">The lodging&apos;s state is needed now, even if the rest isn&apos;t known yet: it picks the waiver participants sign.</p>
        ) : (
          <p
            className={
              hasWaiver === false
                ? "rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300"
                : "text-sm text-muted-foreground"
            }
          >
            Waiver: participants sign the {waiverYear ?? ""} {US_STATE_NAMES[waiverState]} waiver, from the lodging&apos;s state.
            {hasWaiver === false && " There isn't one yet: add it under Waivers before publishing, or nobody can register."}
          </p>
        )}
      </Section>

      <Section
        title="Fishing"
        description="The water. Its name and town are on the public page; the address, pin and map link only for people on the retreat."
      >
        <AddressBlock
          prefix="fishing"
          what="fishing location"
          value={form.fishing}
          onChange={(v) => set("fishing", v)}
          saved={fishingSaved}
          onPickSaved={(l) => pick("fishing", l)}
          save={form.saveFishing}
          onSave={(v) => set("saveFishing", v)}
          namePlaceholder="e.g. Arkansas River"
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="fishing_lat" label="Latitude (optional)">
            <Input id="fishing_lat" inputMode="decimal" placeholder="38.5347" value={form.fishingLatitude} onChange={(e) => set("fishingLatitude", e.target.value)} />
          </Field>
          <Field id="fishing_lng" label="Longitude (optional)">
            <Input id="fishing_lng" inputMode="decimal" placeholder="-105.9989" value={form.fishingLongitude} onChange={(e) => set("fishingLongitude", e.target.value)} />
          </Field>
        </div>
        <p className="-mt-2 text-xs text-muted-foreground">
          For a spot with no street address: in Google Maps, right-click the spot and click the numbers to copy them. With a
          pin, the map link goes to it rather than the address.
        </p>
      </Section>

      <Section title="Shared photo album" description="Only for people on the retreat. Never shown on the public page.">
        <Field id="photos_url" label="Link (optional)">
          <Input id="photos_url" type="url" placeholder="https://photos.app.goo.gl/…" value={form.photosUrl} onChange={(e) => set("photosUrl", e.target.value)} />
        </Field>
      </Section>

      <Section
        title="Virtual sessions"
        description={
          <>
            Each one is shown, with its meeting link, only to the people it&apos;s for, and each of them gets a calendar
            invite (an updated one if the date, time or link changes, and a cancellation if it&apos;s removed or they
            leave the retreat). Every retreat has the first three: they go out once they have a date. Leadership is the
            volunteers here as Retreat Lead, Retreat Therapist, Logistics Coordinator, Lead Fishing Instructor or
            Volunteer Coach; the all-team briefing is every volunteer in every role, the leadership team included. The post-retreat group&apos;s invite also goes to
            the retreat therapist. Tick “public” to put a session&apos;s date and time (never its link) on the public page.
          </>
        }
      >
        <ol className="flex flex-col gap-3">
          {sessions.map((s) => (
            <li key={s.key} className="flex flex-col gap-3 rounded-md border p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field id={`${s.key}_title`} label="Title">
                  <Input id={`${s.key}_title`} value={s.title} onChange={(e) => updateSession(s.key, { title: e.target.value })} required />
                </Field>
                <Field id={`${s.key}_audience`} label="For">
                  <Select
                    id={`${s.key}_audience`}
                    value={s.audience}
                    onChange={(e) => {
                      const audience = e.target.value as RetreatAudience | "";
                      // Only participant sessions can be on the public page.
                      updateSession(s.key, audience === "participants" ? { audience } : { audience, showPublicly: false });
                    }}
                    disabled={s.standardKey != null}
                    required
                  >
                    <option value="">Choose…</option>
                    {RETREAT_AUDIENCES.map((a) => (
                      <option key={a} value={a}>
                        {AUDIENCE_LABELS[a]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field id={`${s.key}_date`} label="Date">
                  <Input
                    id={`${s.key}_date`}
                    type="date"
                    value={s.date}
                    onChange={(e) => updateSession(s.key, { date: e.target.value })}
                    required={!s.standardKey || Boolean(s.startTime || s.endTime)}
                  />
                </Field>
                <Field id={`${s.key}_start`} label="Starts">
                  <Input
                    id={`${s.key}_start`}
                    type="time"
                    value={s.startTime}
                    onChange={(e) => updateSession(s.key, { startTime: e.target.value })}
                    required={!s.standardKey || Boolean(s.date || s.endTime)}
                  />
                </Field>
                <Field id={`${s.key}_end`} label="Ends (optional)">
                  <Input id={`${s.key}_end`} type="time" value={s.endTime} onChange={(e) => updateSession(s.key, { endTime: e.target.value })} />
                </Field>
              </div>
              <Field id={`${s.key}_url`} label="Meeting link">
                <Input
                  id={`${s.key}_url`}
                  type="url"
                  placeholder="https://zoom.us/j/…"
                  value={s.meetingUrl}
                  onChange={(e) => updateSession(s.key, { meetingUrl: e.target.value })}
                />
              </Field>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {s.audience === "participants" ? (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={s.showPublicly} onCheckedChange={(c) => updateSession(s.key, { showPublicly: c === true })} />
                    Public: show its date and time on the public page
                  </label>
                ) : (
                  <span className="text-xs text-muted-foreground">Only the people it&apos;s for see it.</span>
                )}
                {s.standardKey ? (
                  !s.date && <span className="text-xs text-muted-foreground">Not scheduled yet: no invites until it has a date.</span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSessions((ss) => ss.filter((x) => x.key !== s.key));
                      setSaved(false);
                    }}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => addSession()}>
            Add another session
          </Button>
        </div>
      </Section>

      <Section
        title="Price options"
        description="Shown publicly in this order. Mark the option that covers what the retreat actually costs per person as the true cost: anything paid above it is a donation."
      >
        {otherRetreats.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <Field id="copy_prices_from" label="Start from another retreat's list">
              <Select id="copy_prices_from" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)} className="w-72">
                <option value="">Choose…</option>
                {otherRetreats.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Button type="button" variant="outline" disabled={!copyFrom} onClick={copyPrices}>
              Copy
            </Button>
            {copyError && <span className="text-sm text-red-500">{copyError}</span>}
          </div>
        )}
        {prices.length === 0 && <p className="text-sm text-muted-foreground">No price options yet.</p>}
        <ol className="flex flex-col gap-3">
          {prices.map((row, index) => (
            <li key={row.key} className="flex flex-col gap-3 rounded-md border p-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
                <Field id={`${row.key}_label`} label="Label">
                  <Input id={`${row.key}_label`} value={row.label} onChange={(e) => updatePrice(row.key, { label: e.target.value })} required />
                </Field>
                <Field id={`${row.key}_amount`} label="Amount ($)">
                  <Input id={`${row.key}_amount`} inputMode="decimal" value={row.amount} onChange={(e) => updatePrice(row.key, { amount: e.target.value })} required />
                </Field>
              </div>
              <Field id={`${row.key}_description`} label="Description (optional)">
                <Input id={`${row.key}_description`} value={row.description} onChange={(e) => updatePrice(row.key, { description: e.target.value })} />
              </Field>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={row.isTrueCost} onCheckedChange={(c) => updatePrice(row.key, { isTrueCost: c === true })} />
                  True cost
                </label>
                <div className="flex gap-1">
                  <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => movePrice(index, -1)}>
                    Up
                  </Button>
                  <Button type="button" size="sm" variant="ghost" disabled={index === prices.length - 1} onClick={() => movePrice(index, 1)}>
                    Down
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPrices((rs) => rs.filter((r) => r.key !== row.key));
                      setSaved(false);
                    }}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ol>
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          onClick={() => {
            setPrices((rs) => [...rs, { key: nextKey(), id: null, label: "", amount: "", description: "", isTrueCost: false }]);
            setSaved(false);
          }}
        >
          Add a price option
        </Button>
      </Section>

      <Section title="Deposit, balance and refunds">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="retreat_deposit" label="Deposit ($)">
            <Input id="retreat_deposit" inputMode="decimal" placeholder="No deposit option" value={form.deposit} onChange={(e) => set("deposit", e.target.value)} />
          </Field>
          <Field id="retreat_balance_due" label="Balance due" hint="Blank = 60 days before the start.">
            <Input id="retreat_balance_due" type="date" value={form.balanceDueDate} onChange={(e) => set("balanceDueDate", e.target.value)} />
          </Field>
        </div>
        <Field id="retreat_refund_policy" label="Refund policy">
          <Textarea id="retreat_refund_policy" rows={5} value={form.refundPolicy} onChange={(e) => set("refundPolicy", e.target.value)} />
        </Field>
      </Section>

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-lg sm:border">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving..." : eventId == null ? "Create retreat" : "Save"}
        </Button>
        {error && <span className="text-sm text-red-500">{error}</span>}
        {saved && !error && <span className="text-sm text-green-700 dark:text-green-400">Saved.</span>}
        {eventId == null && !error && (
          <span className="text-xs text-muted-foreground">It starts unpublished: publish it from the next page.</span>
        )}
      </div>
    </form>
  );
}

// ---- Publish -------------------------------------------------------------------------------

export function RetreatPublishToggle({ eventId, published }: { eventId: number; published: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant={published ? "outline" : "default"}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const result = await setRetreatPublishedAction(eventId, !published);
          setBusy(false);
          if (!result.ok) setError(result.error);
          else router.refresh();
        }}
      >
        {busy ? "Saving..." : published ? "Unpublish" : "Publish"}
      </Button>
      {error && <span className="text-sm text-red-500">{error}</span>}
    </div>
  );
}
