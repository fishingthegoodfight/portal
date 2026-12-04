"use server";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdmin } from "@/lib/admin/require-admin";
import { assignLeadEventsToNewAccount } from "@/lib/admin/lead-account";
import { loadRegionsAndChapters, type Chapter, type Region } from "@/lib/chapters";
import { normalizeName } from "@/lib/csv";
import { findProfileByEmail } from "@/lib/profile-lookup";
import { regionTimezones } from "@/lib/retreat-builder";
import { retreatEventTypeName } from "@/lib/retreats";
import { zonedDateTimeToUtc } from "@/lib/timezone";
import {
  checkRetreatImportRow,
  importedRetreatName,
  RETREAT_IMPORT_CHUNK_SIZE,
  RETREAT_IMPORT_MAX_ROWS,
  retreatKey,
  stateFromLocation,
  type CheckedRetreatImportRow,
  type RetreatImportRowInput,
} from "@/lib/retreat-attendance-import";

/**
 * Retreats → Import past retreats, the database side (see
 * lib/retreat-attendance-import.ts). Admins only. Every row is re-checked
 * and re-matched for both the preview and the write; the write never
 * trusts the preview it was confirmed from. Running the same file twice
 * changes nothing the second time.
 *
 *  - People: matched by email (profiles.email, else the login email). A
 *    match only has its blank fields filled in: name, phone, home chapter,
 *    and the address when none is on file. Nothing is overwritten, so a
 *    chapter they chose stays. No match: an account is made the way a
 *    walk-up's is (confirmed, no password, no email sent, no walk-up
 *    welcome). When they sign up later with that email, the sign-up page
 *    sends them to sign in to it, history and all.
 *  - Retreats: one in the row's region whose dates include the Retreat
 *    Date. None: a minimal past retreat is made (named from the location,
 *    the date at noon, unpublished, imported_at; the Water as its fishing
 *    location).
 *  - Attendance: import_attendance_row (the 2026-10-08 "Attendance import"
 *    entry in schema-changes.sql): a confirmed RSVP checked in on the
 *    retreat's date, which counts in Members and the person's history like
 *    a live check-in. No retreat registration, payment, waiver or health
 *    form is created, so nothing about the retreat (its communications,
 *    registrations, rooms) treats them as signed up.
 */

type AdminClient = ReturnType<typeof createAdminClient>;

type Profile = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  chapter: string | null;
  address_line1: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
};
const PROFILE_COLUMNS = "id, email, first_name, last_name, phone, chapter, address_line1, city, state, postal_code";

type RetreatEvent = {
  id: number;
  name: string;
  region_id: number;
  starts_at: string;
  ends_at: string | null;
  timezone: string;
  status: string;
  imported_at: string | null;
};
const EVENT_COLUMNS = "id, name, region_id, starts_at, ends_at, timezone, status, imported_at";

export type RetreatImportPlanRow = CheckedRetreatImportRow & {
  action: "import" | "already" | "skip";
  /** Why it's skipped (or already recorded). */
  reason: string;
  person: "new" | "matched" | null;
  retreat: "new" | "matched" | null;
  /** "Lake George, CO Retreat · Colorado · 2021-04-09" */
  retreatLabel: string;
};

export type RetreatImportPlanPerson = {
  email: string;
  name: string;
  status: "new" | "matched";
  /** matched: blank profile fields this file fills (labels). */
  fills: string[];
  /** The home chapter they'll have ("" for none). */
  chapter: string;
  rows: number;
};

export type RetreatImportPlanRetreat = {
  key: string;
  status: "new" | "matched";
  name: string;
  region: string;
  date: string;
  rows: number;
  /** matched: it was made by an earlier import. */
  previouslyImported: boolean;
};

export type RetreatImportPlan = {
  rows: RetreatImportPlanRow[];
  people: RetreatImportPlanPerson[];
  retreats: RetreatImportPlanRetreat[];
};

const blank = (value: string | null | undefined) => !value || !value.trim();

/** YYYY-MM-DD of an instant in a time zone. */
function localDate(instant: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(new Date(instant));
}

function shiftDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The blank fields a row would fill on a matched profile (never overwrites). */
function fillsFor(profile: Profile, row: CheckedRetreatImportRow): Record<string, string | null> {
  const fills: Record<string, string | null> = {};
  if (blank(profile.first_name) && row.firstName) fills.first_name = row.firstName;
  if (blank(profile.last_name) && row.lastName) fills.last_name = row.lastName;
  if (blank(profile.phone) && row.phone) fills.phone = row.phone;
  if (blank(profile.chapter) && row.chapter) fills.chapter = row.chapter;
  const noAddress = [profile.address_line1, profile.city, profile.state, profile.postal_code].every(blank);
  if (noAddress && row.address) {
    fills.address_line1 = row.address.line1;
    fills.address_line2 = row.address.line2 || null;
    fills.city = row.address.city;
    fills.state = row.address.state;
    fills.postal_code = row.address.postalCode || null;
  }
  return fills;
}

const FILL_LABELS: Record<string, string> = {
  first_name: "first name",
  last_name: "last name",
  phone: "phone",
  chapter: "home chapter",
  address_line1: "address",
};

/** The state whose waiver a new retreat records: the location's, else the
 * one most of the region's chapters are in. */
function retreatState(row: CheckedRetreatImportRow, chapters: Chapter[]): string {
  const fromLocation = stateFromLocation(row.location);
  if (fromLocation) return fromLocation;
  const counts = new Map<string, number>();
  for (const c of chapters) if (c.region_id === row.regionId && c.active && c.state) counts.set(c.state, (counts.get(c.state) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

async function buildPlan(admin: AdminClient, inputs: RetreatImportRowInput[]): Promise<
  | {
      plan: RetreatImportPlan;
      chapters: Chapter[];
      profileByEmail: Map<string, Profile>;
      retreatByKey: Map<string, RetreatEvent>;
    }
  | { error: string }
> {
  let regions: Region[];
  let chapters: Chapter[];
  try {
    ({ regions, chapters } = await loadRegionsAndChapters(admin));
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  const checked = inputs.map((row) => checkRetreatImportRow(row, regions, chapters));
  for (const row of checked) {
    if (row.problems.length === 0 && row.regionId != null && !retreatState(row, chapters)) {
      row.problems.push(`No state for this retreat: give the Retreat Location as "Town, ST", or give ${row.regionName} a chapter`);
    }
  }

  // People, by normalized email (profiles.email is stored normalized).
  const emails = [...new Set(checked.filter((r) => r.problems.length === 0).map((r) => r.email))];
  const profileByEmail = new Map<string, Profile>();
  for (let i = 0; i < emails.length; i += 200) {
    const { data, error } = await admin.from("profiles").select(PROFILE_COLUMNS).in("email", emails.slice(i, i + 200));
    if (error) return { error: error.message };
    for (const p of (data ?? []) as Profile[]) profileByEmail.set(p.email, p);
  }

  // Retreats in the file's regions around its dates (two weeks' slack before
  // each date for a retreat that started earlier; the dates decide).
  const dated = checked.filter((r) => r.retreatDate && r.regionId != null);
  const existing: RetreatEvent[] = [];
  if (dated.length > 0) {
    const dates = dated.map((r) => r.retreatDate).sort();
    const regionIds = [...new Set(dated.map((r) => r.regionId as number))];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin
        .from("events")
        .select(EVENT_COLUMNS)
        .eq("kind", "retreat")
        .in("region_id", regionIds)
        .gte("starts_at", `${shiftDate(dates[0], -15)}T00:00:00Z`)
        .lte("starts_at", `${shiftDate(dates[dates.length - 1], 2)}T00:00:00Z`)
        .order("id")
        .range(from, from + 999);
      if (error) return { error: error.message };
      existing.push(...((data ?? []) as RetreatEvent[]));
      if ((data ?? []).length < 1000) break;
    }
  }
  const retreatsOn = (regionId: number, date: string) =>
    existing.filter((e) => {
      if (e.region_id !== regionId) return false;
      const start = localDate(e.starts_at, e.timezone);
      const end = e.ends_at ? localDate(e.ends_at, e.timezone) : start;
      return start <= date && date <= end;
    });

  const rows: RetreatImportPlanRow[] = [];
  const people = new Map<string, RetreatImportPlanPerson>();
  const retreats = new Map<string, RetreatImportPlanRetreat>();
  const retreatByKey = new Map<string, RetreatEvent>();
  const seen = new Map<string, number>();

  for (const row of checked) {
    const base = {
      ...row,
      person: null,
      retreat: null,
      retreatLabel: [row.location || row.water, row.regionName, row.retreatDate].filter(Boolean).join(" · "),
    };
    if (row.problems.length > 0 || row.regionId == null) {
      rows.push({ ...base, action: "skip", reason: row.problems.join("; ") });
      continue;
    }
    const key = retreatKey(row.regionId, row.retreatDate);
    const dupeKey = `${row.email}|${key}`;
    const earlier = seen.get(dupeKey);
    if (earlier != null) {
      rows.push({ ...base, action: "skip", reason: `Same person and retreat as row ${earlier}` });
      continue;
    }
    seen.set(dupeKey, row.rowNumber);

    // The retreat.
    const candidates = retreatsOn(row.regionId, row.retreatDate);
    const live = candidates.filter((e) => e.status !== "cancelled");
    let retreat: RetreatEvent | null = null;
    if (live.length === 1) retreat = live[0];
    else if (live.length > 1) {
      const byName = live.filter((e) => normalizeName(e.name) === normalizeName(importedRetreatName(row)));
      if (byName.length !== 1) {
        rows.push({
          ...base,
          action: "skip",
          reason: `${live.length} ${row.regionName} retreats on ${row.retreatDate} (${live.map((e) => e.name).join(", ")}): can't tell which`,
        });
        continue;
      }
      retreat = byName[0];
    } else if (candidates.length > 0) {
      rows.push({ ...base, action: "skip", reason: `The ${row.regionName} retreat on ${row.retreatDate} was cancelled` });
      continue;
    }
    if (retreat) retreatByKey.set(key, retreat);
    const name = retreat?.name ?? retreats.get(key)?.name ?? importedRetreatName(row);
    const planRetreat = retreats.get(key) ?? {
      key,
      status: retreat ? ("matched" as const) : ("new" as const),
      name,
      region: row.regionName,
      date: row.retreatDate,
      rows: 0,
      previouslyImported: Boolean(retreat?.imported_at),
    };
    planRetreat.rows += 1;
    retreats.set(key, planRetreat);

    // The person.
    const profile = profileByEmail.get(row.email);
    const rowName = [row.firstName, row.lastName].filter(Boolean).join(" ");
    const planPerson = people.get(row.email) ?? {
      email: row.email,
      name: profile ? [profile.first_name, profile.last_name].filter(Boolean).join(" ") || rowName || row.email : rowName || row.email,
      status: profile ? ("matched" as const) : ("new" as const),
      fills: [] as string[],
      chapter: profile?.chapter ?? "",
      rows: 0,
    };
    planPerson.rows += 1;
    if (profile) {
      for (const field of Object.keys(fillsFor(profile, row))) {
        const label = FILL_LABELS[field];
        if (label && !planPerson.fills.includes(label)) planPerson.fills.push(label);
      }
    }
    if (!planPerson.chapter && row.chapter) planPerson.chapter = row.chapter;
    people.set(row.email, planPerson);

    rows.push({
      ...base,
      retreatLabel: [name, row.regionName, row.retreatDate].join(" · "),
      person: profile ? "matched" : "new",
      retreat: retreat ? "matched" : "new",
      action: "import",
      reason: "",
    });
  }

  // Already recorded (a matched person at a matched retreat): shown, and a
  // no-op on write.
  const matchedEventIds = [...new Set([...retreatByKey.values()].map((e) => e.id))];
  const matchedUserIds = [
    ...new Set(rows.filter((r) => r.person === "matched" && r.retreat === "matched").map((r) => profileByEmail.get(r.email)!.id)),
  ];
  if (matchedEventIds.length > 0 && matchedUserIds.length > 0) {
    const attended = new Set<string>();
    for (let i = 0; i < matchedUserIds.length; i += 200) {
      const { data, error } = await admin
        .from("rsvps")
        .select("event_id, user_id")
        .in("user_id", matchedUserIds.slice(i, i + 200))
        .in("event_id", matchedEventIds)
        .eq("status", "confirmed")
        .not("checked_in_at", "is", null);
      if (error) return { error: error.message };
      for (const r of data ?? []) attended.add(`${r.user_id}|${r.event_id}`);
    }
    for (const row of rows) {
      if (row.action !== "import" || row.person !== "matched" || row.retreat !== "matched") continue;
      const pair = `${profileByEmail.get(row.email)!.id}|${retreatByKey.get(retreatKey(row.regionId!, row.retreatDate))!.id}`;
      if (attended.has(pair)) {
        row.action = "already";
        row.reason = "Already recorded as attending this retreat";
      }
    }
  }

  return {
    plan: { rows, people: [...people.values()], retreats: [...retreats.values()] },
    chapters,
    profileByEmail,
    retreatByKey,
  };
}

async function gate(): Promise<{ admin: AdminClient } | { error: string }> {
  const supabase = await createClient();
  const adminCheck = await requireAdmin(supabase);
  if ("error" in adminCheck) return { error: adminCheck.error };
  try {
    return { admin: createAdminClient() };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Admin client unavailable" };
  }
}

export type RetreatImportPreviewResult = { ok: true; plan: RetreatImportPlan } | { ok: false; error: string };

/** The preview: what the file would do. Writes nothing. */
export async function previewRetreatImportAction(inputs: RetreatImportRowInput[]): Promise<RetreatImportPreviewResult> {
  const g = await gate();
  if ("error" in g) return { ok: false, error: g.error };
  if (inputs.length > RETREAT_IMPORT_MAX_ROWS) return { ok: false, error: `At most ${RETREAT_IMPORT_MAX_ROWS} rows per file` };
  const result = await buildPlan(g.admin, inputs);
  if ("error" in result) return { ok: false, error: result.error };
  return { ok: true, plan: result.plan };
}

export type RetreatImportRowOutcome = {
  rowNumber: number;
  email: string;
  retreatLabel: string;
  outcome: "imported" | "already" | "skipped" | "failed";
  message: string;
};

export type RetreatImportChunkResult = { ok: true; outcomes: RetreatImportRowOutcome[] } | { ok: false; error: string };

/**
 * Writes one chunk (RETREAT_IMPORT_CHUNK_SIZE rows) after the admin
 * confirms. Re-plans the chunk against the database as it is now, so people
 * and retreats made by an earlier chunk are matched, not made twice.
 */
export async function importRetreatChunkAction(inputs: RetreatImportRowInput[]): Promise<RetreatImportChunkResult> {
  const g = await gate();
  if ("error" in g) return { ok: false, error: g.error };
  if (inputs.length > RETREAT_IMPORT_CHUNK_SIZE) return { ok: false, error: `At most ${RETREAT_IMPORT_CHUNK_SIZE} rows at a time` };
  const admin = g.admin;

  const planned = await buildPlan(admin, inputs);
  if ("error" in planned) return { ok: false, error: planned.error };
  const { plan, chapters, profileByEmail, retreatByKey } = planned;
  const zones = regionTimezones(chapters);
  const eventType = await retreatEventTypeName(admin);

  const userIdByEmail = new Map([...profileByEmail.entries()].map(([email, p]) => [email, p.id]));
  const outcomes: RetreatImportRowOutcome[] = [];

  for (const row of plan.rows) {
    const base = { rowNumber: row.rowNumber, email: row.email, retreatLabel: row.retreatLabel };
    if (row.action !== "import") {
      outcomes.push({ ...base, outcome: row.action === "already" ? "already" : "skipped", message: row.reason });
      continue;
    }

    try {
      // The person.
      let userId = userIdByEmail.get(row.email);
      let profile = profileByEmail.get(row.email);
      if (!userId) {
        const { data: created, error: createError } = await admin.auth.admin.createUser({
          email: row.email,
          email_confirm: true,
          user_metadata: { first_name: row.firstName, last_name: row.lastName },
        });
        if (createError?.code === "email_exists") {
          // Their login email differs from their profile's: that's them.
          const found = await findProfileByEmail(admin, row.email);
          if (!found) throw new Error("An account has this email but no profile");
          userId = found.id as string;
          profile = found as unknown as Profile;
        } else if (createError || !created?.user) {
          throw new Error(createError?.message ?? "Couldn't create the account");
        } else {
          userId = created.user.id;
          await assignLeadEventsToNewAccount(admin, userId);
          profile = {
            id: userId,
            email: row.email,
            first_name: null,
            last_name: null,
            phone: null,
            chapter: null,
            address_line1: null,
            city: null,
            state: null,
            postal_code: null,
          };
        }
        userIdByEmail.set(row.email, userId);
      }
      // Fill whatever is still blank (a later row can add what an earlier
      // one didn't have; nothing is ever overwritten).
      if (profile) {
        const fills = fillsFor(profile, row);
        if (Object.keys(fills).length > 0) {
          const { error } = await admin.from("profiles").update(fills).eq("id", userId);
          if (error) throw new Error(`Their details didn't save: ${error.message}`);
          profile = { ...profile, ...fills } as Profile;
        }
        profileByEmail.set(row.email, profile);
      }

      // The retreat.
      const key = retreatKey(row.regionId!, row.retreatDate);
      let retreat = retreatByKey.get(key);
      if (!retreat) {
        const timezone = zones[String(row.regionId)]?.[0] ?? "America/Denver";
        const { data: created, error } = await admin
          .from("events")
          .insert({
            name: importedRetreatName(row),
            kind: "retreat",
            region_id: row.regionId,
            chapter: null,
            event_type: eventType,
            starts_at: zonedDateTimeToUtc(row.retreatDate, "12:00", timezone).toISOString(),
            ends_at: null,
            timezone,
            waiver_state: retreatState(row, chapters),
            capacity: null,
            spots_taken: 0,
            requires_health_history: false,
            is_published: false,
            status: "scheduled",
            imported_at: new Date().toISOString(),
          })
          .select(EVENT_COLUMNS)
          .single();
        if (error || !created) throw new Error(`Couldn't create the retreat: ${error?.message ?? "unknown error"}`);
        retreat = created as RetreatEvent;
        retreatByKey.set(key, retreat);
        if (row.water) {
          const { error: detailsError } = await admin
            .from("retreat_details")
            .upsert({ event_id: retreat.id, fishing_name: row.water.slice(0, 200) });
          if (detailsError) console.error(`[retreat-import] retreat ${retreat.id}: the water didn't save:`, detailsError.message);
        }
      }

      // The attendance.
      const { data: result, error } = await admin.rpc("import_attendance_row", {
        p_event_id: retreat.id,
        p_user_id: userId,
        p_role: "attended",
      });
      if (error) throw new Error(error.message);
      const message = (result as string) ?? "";
      if (message === "already") outcomes.push({ ...base, outcome: "already", message: "Already recorded" });
      else if (message.startsWith("skipped:")) outcomes.push({ ...base, outcome: "skipped", message: message.slice("skipped:".length).trim() });
      else outcomes.push({ ...base, outcome: "imported", message: message === "created" ? "" : message });
    } catch (err) {
      console.error(`[retreat-import] row ${row.rowNumber} failed:`, err);
      outcomes.push({ ...base, outcome: "failed", message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { ok: true, outcomes };
}
