"use server";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { loadRegionsAndChapters } from "@/lib/chapters";
import { zonedDateTimeToUtc } from "@/lib/timezone";
import { isWaiverState, resolveEventWaiver, waiverStateName } from "@/lib/waivers";
import { US_STATES } from "@/lib/us-states";
import {
  isRetreatAudience,
  standardSession,
  parseDollars,
  PRICE_OPTION_COLUMNS,
  retreatEventTypeName,
  type PriceOption,
} from "@/lib/retreats";
import type { BuilderAddress, RetreatBuilderInput } from "@/lib/retreat-builder";

/**
 * Building a retreat: everything on one page, saved with one button. Admins
 * only (the retreat lead was taken out: retreat volunteer assignments are
 * their own thing, to be built separately). RLS on the retreat tables says
 * the same.
 */

export type RetreatActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

type Supabase = Awaited<ReturnType<typeof createClient>>;

function httpsUrl(value: string, what: string): { ok: true; url: string | null } | { ok: false; error: string } {
  const url = value.trim();
  if (!url) return { ok: true, url: null };
  try {
    if (new URL(url).protocol !== "https:") return fail(`${what} has to start with https://`);
  } catch {
    return fail(`${what} isn't a link`);
  }
  return { ok: true, url };
}

function cleanAddress(a: BuilderAddress, what: string): { ok: true; value: BuilderAddress } | { ok: false; error: string } {
  const value = {
    name: a.name.trim(),
    street: a.street.trim(),
    city: a.city.trim(),
    state: a.state.trim().toUpperCase(),
    postalCode: a.postalCode.trim(),
  };
  if (value.name.length > 200) return fail(`The ${what} name is too long`);
  if (value.street.length > 300 || value.city.length > 100 || value.postalCode.length > 20) {
    return fail(`Part of the ${what} address is too long`);
  }
  if (value.state && !US_STATES.includes(value.state)) return fail(`Choose the ${what}'s state`);
  if (value.postalCode && !/^\d{5}(-\d{4})?$/.test(value.postalCode)) return fail(`The ${what} ZIP code isn't valid`);
  return { ok: true, value };
}

const blankToNull = (v: string) => v || null;

/** Everything checked before anything is written, so a mistake never
 * leaves a retreat half saved. */
async function parseBuilder(supabase: Supabase, input: RetreatBuilderInput) {
  const name = input.name.trim();
  if (!name) return fail("Give the retreat a title");
  if (name.length > 200) return fail("The title is too long");

  const regionId = Number(input.regionId);
  const { regions } = await loadRegionsAndChapters(supabase);
  if (!regions.some((r) => r.id === regionId)) return fail("Choose a region");

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate) || !/^\d{2}:\d{2}$/.test(input.startTime)) {
    return fail("Give a start date and time");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.endDate) || !/^\d{2}:\d{2}$/.test(input.endTime)) {
    return fail("Give an end date and time");
  }
  const timezone = input.timezone.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    return fail("Choose a time zone");
  }
  const startsAt = zonedDateTimeToUtc(input.startDate, input.startTime, timezone);
  const endsAt = zonedDateTimeToUtc(input.endDate, input.endTime, timezone);
  if (endsAt.getTime() <= startsAt.getTime()) return fail("The retreat has to end after it starts");

  let capacity: number | null = null;
  if (input.capacity.trim()) {
    capacity = Number(input.capacity.trim());
    if (!Number.isInteger(capacity) || capacity < 1) return fail("Capacity is a whole number of at least 1, or blank");
  }
  const description = input.description.trim();
  if (description.length > 10000) return fail("The description is too long");
  const summary = input.summary.trim().replace(/\s+/g, " ");
  if (summary.length > 160) return fail("Keep the summary to one line (160 characters at most)");

  // ---- Where ----
  const lodging = cleanAddress(input.lodging, "lodging");
  if (!lodging.ok) return lodging;
  // The waiver follows the state the retreat is in: where they stay. The
  // rest of the lodging can wait; its state can't (every event has a waiver).
  const waiverState = lodging.value.state;
  if (!isWaiverState(waiverState)) return fail("Choose the lodging's state: it picks the waiver");
  if ((lodging.value.street || lodging.value.city) && !lodging.value.name) return fail("Give the lodging's name");

  const fishing = cleanAddress(input.fishing, "fishing location");
  if (!fishing.ok) return fishing;
  const lat = input.fishingLatitude.trim();
  const lng = input.fishingLongitude.trim();
  if (!lat !== !lng) return fail("Give both the latitude and the longitude of the fishing spot, or neither");
  const latitude = lat ? Number(lat) : null;
  const longitude = lng ? Number(lng) : null;
  if (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) {
    return fail("Latitude is a number between -90 and 90");
  }
  if (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
    return fail("Longitude is a number between -180 and 180");
  }
  if ((fishing.value.street || fishing.value.city || latitude != null) && !fishing.value.name) {
    return fail("Give the fishing location's name (the river or lake)");
  }

  const photos = httpsUrl(input.photosUrl, "The photo album link");
  if (!photos.ok) return photos;

  // ---- Sessions ----
  if (input.sessions.length > 30) return fail("That's more sessions than a retreat can have (30)");
  const sessions = [];
  const standardSeen = new Set<string>();
  for (const [i, s] of input.sessions.entries()) {
    const title = s.title.trim();
    const which = title ? `"${title}"` : `Session ${i + 1}`;
    // A standard meeting keeps its audience; with no date yet it isn't
    // saved (one that was saved and has its date cleared is removed).
    const std = s.standardKey ? standardSession(s.standardKey) : null;
    if (s.standardKey && (!std || standardSeen.has(std.key))) return fail(`${which} isn't a meeting this retreat can have`);
    if (std) {
      standardSeen.add(std.key);
      if (!s.date && !s.startTime && !s.endTime) continue;
    }
    const audience = std ? std.audience : s.audience;
    if (!title) return fail(`${which} needs a title`);
    if (title.length > 200) return fail(`${which}'s title is too long`);
    if (!isRetreatAudience(audience)) return fail(`Choose who ${which} is for`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s.date) || !/^\d{2}:\d{2}$/.test(s.startTime)) {
      return fail(`Give ${which} a date and start time`);
    }
    if (s.endTime && !/^\d{2}:\d{2}$/.test(s.endTime)) return fail(`${which}'s end time isn't a time`);
    const meeting = httpsUrl(s.meetingUrl, `${which}'s meeting link`);
    if (!meeting.ok) return meeting;
    const sStart = zonedDateTimeToUtc(s.date, s.startTime, timezone);
    const sEnd = s.endTime ? zonedDateTimeToUtc(s.date, s.endTime, timezone) : null;
    if (sEnd && sEnd.getTime() <= sStart.getTime()) return fail(`${which} has to end after it starts`);
    sessions.push({
      id: s.id,
      title,
      starts_at: sStart.toISOString(),
      ends_at: sEnd?.toISOString() ?? null,
      meeting_url: meeting.url,
      audience,
      // Only participant sessions ever go on the public page.
      show_publicly: s.showPublicly && audience === "participants",
      standard_key: std?.key ?? null,
    });
  }

  // ---- Prices ----
  if (input.prices.length > 20) return fail("That's more price options than a retreat can have (20)");
  if (input.prices.filter((o) => o.isTrueCost).length > 1) return fail("Only one price option can be the true cost");
  const prices = [];
  for (const [index, option] of input.prices.entries()) {
    const label = option.label.trim();
    if (!label) return fail(`Price option ${index + 1} needs a label`);
    if (label.length > 100) return fail(`"${label.slice(0, 30)}…" is too long a label`);
    const amount = parseDollars(option.amount);
    if (amount == null) return fail(`"${label}" needs an amount in dollars (0 is fine)`);
    const optionDescription = option.description.trim();
    if (optionDescription.length > 500) return fail(`"${label}"'s description is too long`);
    prices.push({
      id: option.id,
      label,
      amount_cents: amount,
      description: optionDescription || null,
      is_true_cost: option.isTrueCost,
      sort_order: (index + 1) * 10,
    });
  }

  // ---- Payments ----
  let deposit: number | null = null;
  if (input.deposit.trim()) {
    deposit = parseDollars(input.deposit);
    if (deposit == null) return fail("The deposit is an amount in dollars, or blank");
  }
  const due = input.balanceDueDate.trim();
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return fail("The balance due date isn't a date");
  if (due && due >= input.startDate) return fail("The balance has to be due before the retreat starts");
  const refundPolicy = input.refundPolicy.trim();
  if (refundPolicy.length > 5000) return fail("The refund policy is too long");

  return {
    ok: true as const,
    event: {
      name,
      region_id: regionId,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      timezone,
      description: description || null,
      capacity,
      waiver_state: waiverState,
      deposit_cents: deposit,
      balance_due_date: due || null,
      refund_policy: refundPolicy || null,
    },
    details: {
      lodging_name: blankToNull(lodging.value.name),
      lodging_street: blankToNull(lodging.value.street),
      lodging_city: blankToNull(lodging.value.city),
      lodging_state: lodging.value.state,
      lodging_postal_code: blankToNull(lodging.value.postalCode),
      fishing_name: blankToNull(fishing.value.name),
      fishing_street: blankToNull(fishing.value.street),
      fishing_city: blankToNull(fishing.value.city),
      fishing_state: blankToNull(fishing.value.state),
      fishing_postal_code: blankToNull(fishing.value.postalCode),
      fishing_latitude: latitude,
      fishing_longitude: longitude,
      photos_url: photos.url,
      summary: summary || null,
    },
    lodging: lodging.value,
    fishing: { ...fishing.value, latitude, longitude },
    sessions,
    prices,
  };
}

/** Saves a location for next time: new by name, or that one updated. */
async function saveLocation(
  supabase: Supabase,
  kind: "lodging" | "fishing",
  a: BuilderAddress & { latitude?: number | null; longitude?: number | null },
) {
  if (!a.name) return;
  const row = {
    kind,
    name: a.name,
    street_address: blankToNull(a.street),
    city: blankToNull(a.city),
    state: blankToNull(a.state),
    postal_code: blankToNull(a.postalCode),
    latitude: a.latitude ?? null,
    longitude: a.longitude ?? null,
    active: true,
    updated_at: new Date().toISOString(),
  };
  const { data: existing } = await supabase
    .from("retreat_locations")
    .select("id")
    .eq("kind", kind)
    .ilike("name", a.name.replace(/[%_\\]/g, (c) => `\\${c}`))
    .limit(1);
  const id = (existing?.[0]?.id as number | undefined) ?? null;
  const { error } = id
    ? await supabase.from("retreat_locations").update(row).eq("id", id)
    : await supabase.from("retreat_locations").insert(row);
  if (error) console.error(`[retreat-builder] saving ${kind} location "${a.name}":`, error.message);
}

/**
 * Creates (eventId null) or saves a retreat, all of it: the basics, where
 * it is (the lodging's state picks the waiver), the sessions, the price
 * options and the payment settings. A new retreat starts unpublished.
 */
export async function saveRetreatBuilderAction(
  eventId: number | null,
  input: RetreatBuilderInput,
): Promise<RetreatActionResult<{ id: number }> | { ok: false; error: string; id: number }> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return fail(gate.error);

  const parsed = await parseBuilder(supabase, input);
  if (!parsed.ok) return parsed;

  let id = eventId;
  if (id == null) {
    const { data, error } = await supabase
      .from("events")
      .insert({
        ...parsed.event,
        kind: "retreat",
        chapter: null,
        event_type: await retreatEventTypeName(supabase),
        spots_taken: 0,
        registration_sections: ["emergency_contact", "dietary", "fly_fishing_sizing", "waiver"],
        requires_health_history: true,
        is_published: false,
        status: "scheduled",
      })
      .select("id")
      .single();
    if (error || !data) return fail(error?.message ?? "Couldn't create the retreat");
    id = data.id as number;
  } else {
    const { error } = await supabase.from("events").update(parsed.event).eq("id", id).eq("kind", "retreat");
    if (error) return fail(error.message);
  }
  // From here on a failure still has the retreat saved: say so, with its id.
  const partly = (what: string, message: string) => ({
    ok: false as const,
    error: `The retreat is saved, but ${what} didn't save: ${message}`,
    id: id!,
  });

  const { error: detailsError } = await supabase.from("retreat_details").upsert({
    event_id: id,
    ...parsed.details,
    updated_by: gate.actor.userId,
    updated_at: new Date().toISOString(),
  });
  if (detailsError) return partly("where it is", detailsError.message);

  // Sessions: the list as shown. Kept ones updated, new ones added, the rest removed.
  const { data: oldSessions, error: sessionsLoadError } = await supabase
    .from("retreat_sessions")
    .select("id")
    .eq("event_id", id);
  if (sessionsLoadError) return partly("the sessions", sessionsLoadError.message);
  const keepSessions = new Set(parsed.sessions.map((s) => s.id).filter((x): x is number => x != null));
  const goneSessions = ((oldSessions ?? []) as { id: number }[]).map((s) => s.id).filter((x) => !keepSessions.has(x));
  if (goneSessions.length) {
    const { error } = await supabase.from("retreat_sessions").delete().eq("event_id", id).in("id", goneSessions);
    if (error) return partly("the sessions", error.message);
  }
  const now = new Date().toISOString();
  for (const { id: sessionId, ...row } of parsed.sessions) {
    const { error } = sessionId
      ? await supabase.from("retreat_sessions").update({ ...row, updated_at: now }).eq("id", sessionId).eq("event_id", id)
      : await supabase.from("retreat_sessions").insert({ ...row, event_id: id });
    if (error) return partly("the sessions", error.message);
  }

  // Price options, the same way. The true-cost mark is cleared first, so
  // moving it between rows never trips the one-per-retreat index.
  const { data: oldPrices, error: pricesLoadError } = await supabase
    .from("retreat_price_options")
    .select("id")
    .eq("event_id", id);
  if (pricesLoadError) return partly("the price options", pricesLoadError.message);
  const keepPrices = new Set(parsed.prices.map((p) => p.id).filter((x): x is number => x != null));
  const gonePrices = ((oldPrices ?? []) as { id: number }[]).map((p) => p.id).filter((x) => !keepPrices.has(x));
  const { error: clearError } = await supabase
    .from("retreat_price_options")
    .update({ is_true_cost: false })
    .eq("event_id", id)
    .eq("is_true_cost", true);
  if (clearError) return partly("the price options", clearError.message);
  if (gonePrices.length) {
    const { error } = await supabase.from("retreat_price_options").delete().eq("event_id", id).in("id", gonePrices);
    if (error) return partly("the price options", error.message);
  }
  for (const { id: priceId, ...row } of parsed.prices) {
    const { error } = priceId
      ? await supabase.from("retreat_price_options").update({ ...row, updated_at: now }).eq("id", priceId).eq("event_id", id)
      : await supabase.from("retreat_price_options").insert({ ...row, event_id: id });
    if (error) return partly("the price options", error.message);
  }

  if (input.saveLodging) await saveLocation(supabase, "lodging", parsed.lodging);
  if (input.saveFishing && parsed.fishing.name) await saveLocation(supabase, "fishing", parsed.fishing);

  return { ok: true, data: { id } };
}

/** Publish or unpublish. Publishing needs the waiver for the retreat's
 * state and year: nobody could register without it. */
export async function setRetreatPublishedAction(eventId: number, published: boolean): Promise<RetreatActionResult> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return fail(gate.error);
  if (published) {
    const { data: retreat } = await supabase
      .from("events")
      .select("chapter, waiver_state, starts_at, timezone")
      .eq("id", eventId)
      .eq("kind", "retreat")
      .maybeSingle();
    if (!retreat) return fail("Retreat not found");
    const waiver = await resolveEventWaiver(supabase, retreat as { chapter: string | null; waiver_state: string | null; starts_at: string; timezone: string });
    if (waiver.kind === "no_state") return fail("Give the lodging's state first: it picks the waiver");
    if (waiver.kind === "no_waiver") {
      return fail(
        `There's no ${waiver.year} ${waiverStateName(waiver.state)} waiver yet, so nobody could register. Add it under Waivers, then publish.`,
      );
    }
  }
  const { error } = await supabase
    .from("events")
    .update({ is_published: published })
    .eq("id", eventId)
    .eq("kind", "retreat");
  if (error) return fail(error.message);
  return { ok: true, data: null };
}

/** Another retreat's price options, to start this one's list from (they're
 * saved, as new rows, with the rest of the page). */
export async function priceOptionsFromRetreatAction(fromEventId: number): Promise<RetreatActionResult<PriceOption[]>> {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) return fail(gate.error);
  const { data, error } = await supabase
    .from("retreat_price_options")
    .select(PRICE_OPTION_COLUMNS)
    .eq("event_id", fromEventId)
    .order("sort_order", { ascending: true });
  if (error) return fail(error.message);
  return { ok: true, data: (data ?? []) as PriceOption[] };
}
