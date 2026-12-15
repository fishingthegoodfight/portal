import type { createAdminClient } from "@/lib/supabase/admin";
import type { DigestSource } from "@/lib/admin-digest";
import { addDays, formatDateInZone, todayInZone } from "@/lib/format-date";
import { formatPhoneNumber } from "@/lib/phone";
import { money } from "@/lib/retreat-payments";
import { PLAN_LABELS, STATUS_LABELS, totalCents, type RegistrationStatus } from "@/lib/retreat-registration";
import { getSiteUrl } from "@/lib/site-url";
import { zonedDateTimeToUtc } from "@/lib/timezone";

type AdminClient = ReturnType<typeof createAdminClient>;

const ZONE = "America/Denver";

/** Still in: these are owed a welcome call (as in the SQL trigger). */
const LIVE: RegistrationStatus[] = ["pending_payment", "confirmed", "waitlisted", "offered"];

type Row = {
  id: number;
  event_id: number;
  user_id: string | null;
  status: RegistrationStatus;
  price_label: string;
  price_cents: number;
  donation_cents: number;
  payment_plan: "full" | "deposit" | "installments" | null;
  payment_processing_at: string | null;
  room_request: boolean;
  registered_at: string;
  confirmed_at: string | null;
  cancelled_at: string | null;
  welcome_call_at: string | null;
  event: { name: string } | null;
};

const COLUMNS =
  "id, event_id, user_id, status, price_label, price_cents, donation_cents, payment_plan, payment_processing_at, room_request, registered_at, confirmed_at, cancelled_at, welcome_call_at, event:events(name)";

type Person = { name: string; phone: string; chapter: string };

async function loadPeople(admin: AdminClient, rows: Row[]): Promise<Map<string, Person>> {
  const ids = [...new Set(rows.map((r) => r.user_id).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const { data, error } = await admin.from("profiles").select("id, first_name, last_name, email, phone, chapter").in("id", ids);
  if (error) throw new Error(`loading registrants: ${error.message}`);
  return new Map(
    (data ?? []).map((p) => [
      p.id as string,
      {
        name: [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || ((p.email as string | null) ?? "Someone"),
        phone: formatPhoneNumber((p.phone as string | null) ?? ""),
        chapter: ((p.chapter as string | null) ?? "").trim(),
      },
    ]),
  );
}

/** Their person page, where the call is made and logged; the registration
 * itself if the account is gone. */
function callUrl(r: Row): string {
  return r.user_id
    ? `${getSiteUrl()}/protected/admin/people/${r.user_id}#retreats`
    : `${getSiteUrl()}/protected/admin/retreats/${r.event_id}/registrations/${r.id}`;
}

function label(r: Row, people: Map<string, Person>): string {
  const who = r.user_id ? (people.get(r.user_id)?.name ?? "Someone") : "Account removed";
  return `${who} — ${r.event?.name ?? "a retreat"}`;
}

/** Yesterday's start and end, Denver midnight to midnight. */
function yesterday(): { start: string; end: string } {
  const today = todayInZone(ZONE);
  return {
    start: zonedDateTimeToUtc(addDays(today, -1), "00:00", ZONE).toISOString(),
    end: zonedDateTimeToUtc(today, "00:00", ZONE).toISOString(),
  };
}

const within = (iso: string | null, start: string, end: string) =>
  iso != null && new Date(iso) >= new Date(start) && new Date(iso) < new Date(end);

/** What happened yesterday, in a few words. */
function whatHappened(r: Row, start: string, end: string): string {
  const registeredOn = formatDateInZone(r.registered_at, ZONE);
  if (within(r.registered_at, start, end)) {
    switch (r.status) {
      case "confirmed":
        return `Registered · ${money(totalCents(r))}${r.payment_plan ? `, ${PLAN_LABELS[r.payment_plan].toLowerCase()}` : ""}`;
      case "pending_payment":
        return r.payment_processing_at ? "Registered · payment clearing" : "Started registering, didn't finish paying";
      case "waitlisted":
        return "Joined the waitlist";
      case "offered":
        return "Joined the waitlist · offered a spot";
      case "expired":
        return "Joined the waitlist · offer expired";
      case "cancelled":
        return "Registered, then cancelled";
    }
  }
  if (r.status === "cancelled" && within(r.cancelled_at, start, end)) return `Cancelled (registered ${registeredOn})`;
  return `Paid and confirmed (registered ${registeredOn})`;
}

function contact(r: Row, people: Map<string, Person>): string[] {
  const p = r.user_id ? people.get(r.user_id) : undefined;
  return [p?.phone || "no phone on file", p?.chapter || "no home chapter"];
}

/**
 * Every retreat registration from yesterday (Denver, midnight to midnight):
 * new ones whatever came of them (paid, waitlisted, unfinished checkout,
 * cancelled the same day), plus earlier ones that were cancelled or paid
 * yesterday. Each links to the person's page, which has their registration,
 * contact tools and Log outreach: a logged call (talked or left a message)
 * marks the welcome call done.
 */
export const retreatRegistrationsYesterday: DigestSource = async (admin) => {
  const { start, end } = yesterday();
  const range = (column: string) => `and(${column}.gte.${start},${column}.lt.${end})`;
  const { data, error } = await admin
    .from("retreat_registrations")
    .select(COLUMNS)
    .or([range("registered_at"), range("cancelled_at"), range("confirmed_at")].join(","))
    .order("registered_at");
  if (error) throw new Error(`loading yesterday's retreat registrations: ${error.message}`);
  const rows = (data ?? []) as unknown as Row[];
  const people = await loadPeople(admin, rows);
  return {
    section: {
      title: "Retreat registrations yesterday",
      intro:
        "Open each to call: their page has their registration and contact details. Log the call there (talked or left a message) and their welcome call is done.",
      items: rows.map((r) => ({
        label: label(r, people),
        detail: [
          whatHappened(r, start, end),
          r.price_label,
          r.room_request && "room request",
          ...contact(r, people),
          r.welcome_call_at && "welcome call done",
        ]
          .filter(Boolean)
          .join(" · "),
        url: callUrl(r),
      })),
    },
    markSent: async () => {},
  };
};

/**
 * Registrations from before yesterday still owed a welcome call: listed
 * every day until the call is logged (or the registration is cancelled).
 * Yesterday's are in the section above instead.
 */
export const retreatWelcomeCallsDue: DigestSource = async (admin) => {
  const { start } = yesterday();
  const { data, error } = await admin
    .from("retreat_registrations")
    .select(COLUMNS)
    .eq("welcome_call_needed", true)
    .is("welcome_call_at", null)
    .in("status", LIVE)
    .lt("registered_at", start)
    .order("registered_at");
  if (error) throw new Error(`loading retreat welcome calls: ${error.message}`);
  const rows = (data ?? []) as unknown as Row[];
  const people = await loadPeople(admin, rows);
  return {
    section: {
      title: "Retreat welcome calls still to make",
      intro: "Registered earlier and no call logged yet.",
      items: rows.map((r) => ({
        label: label(r, people),
        detail: [STATUS_LABELS[r.status], `registered ${formatDateInZone(r.registered_at, ZONE)}`, ...contact(r, people)].join(
          " · ",
        ),
        url: callUrl(r),
      })),
    },
    markSent: async () => {},
  };
};
