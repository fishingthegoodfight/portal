/**
 * The dashboard's numbers (/protected/dashboard), worked out from
 * dashboard_data() (the 2026-12-04 "Dashboard" entry in schema-changes.sql)
 * each time, never stored. Plain functions; the page runs them on the server
 * and sends the browser only the totals.
 *
 * Everything is by calendar month, from the first month with any activity
 * to this one. A month's "as of" date is its last day (today, for this
 * month). Engagement status uses the Members rules (lib/members.ts) as of
 * that date, so history can be rebuilt without snapshots. Counts are by
 * person; nobody is ever named.
 *
 * Two kinds of scope:
 *   events: what happened at events in the scope (a chapter's events; a
 *     region's chapters' events and its retreats). Attendance, volunteers,
 *     retreat enrollment.
 *   people: men whose home chapter is in the scope (everyone, for the whole
 *     organization, including those with no chapter), counting everything
 *     they did anywhere. Engagement, retreats and chapter programs, outreach,
 *     retention.
 */

import type { MemberSettings } from "@/lib/members";

// ---- Raw data, as dashboard_data() returns it --------------------------------------------------

export type DashboardRaw = {
  /** index, home chapter, account made (YYYY-MM-DD) */
  people: [number, string | null, string][];
  /** id, chapter, region id, kind, event type, local date, retreat name, capacity */
  events: [number, string | null, number | null, string, string | null, string, string | null, number | null][];
  /** person, event */
  checkins: [number, number][];
  /** event, confirmed live RSVPs, checked in */
  rsvpStats: [number, number, number][];
  /** person, event, hours */
  shifts: [number, number, number | null][];
  /** person, date, type, outcome */
  touches: [number, string, string, string | null][];
  /** event, status, registered (YYYY-MM-DD) */
  registrations: [number, string, string][];
};

export type DashboardScope = { kind: "org" } | { kind: "region"; regionId: number } | { kind: "chapter"; chapter: string };

// ---- What the page shows ------------------------------------------------------------------------

export type Unit = "count" | "percent" | "decimal" | "hours";

export type Series = { key: string; label: string; values: (number | null)[] };

export type TrendChart = {
  id: string;
  title: string;
  description: string;
  unit: Unit;
  /** line: separate lines; stacked: parts of a whole (stacked columns). */
  kind: "line" | "stacked";
  /** Counts things that happen during a month, so this month (still
   * going) is left off the chart rather than shown as a drop. */
  ongoing?: boolean;
  /** Index into the months from which values are still filling in (a
   * 60-day window not over yet): drawn as a dashed "so far" stretch. */
  provisionalFrom?: number;
  series: Series[];
};

export type BarChart = {
  id: string;
  title: string;
  description: string;
  unit: Unit;
  bars: { label: string; value: number | null; detail?: string }[];
};

export type Kpi = {
  label: string;
  value: number | null;
  unit: Unit;
  /** The same figure for what it's compared with (by default the whole
   * organization, beside a chapter's or region's). */
  compare?: number | null;
  detail?: string;
};

export type DashboardSection = {
  id: string;
  title: string;
  description: string;
  kpis: Kpi[];
  bars: BarChart[];
  trends: TrendChart[];
};

export type Dashboard = {
  /** YYYY-MM, oldest first; every trend's values line up with these. */
  months: string[];
  sections: DashboardSection[];
};

// ---- Dates as day numbers ---------------------------------------------------------------------------

const DAY = 86_400_000;
const dn = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY);
};
const monthOf = (date: string) => date.slice(0, 7);
function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** How many sorted numbers are <= x. */
function countUpTo(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
/** Any sorted number in (from, to]? */
const anyIn = (sorted: number[], from: number, to: number) => countUpTo(sorted, to) > countUpTo(sorted, from);

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10) / 10 : null);

// ---- Engagement status as of a day (lib/members.ts's rules) -----------------------------------

export const BANDS = ["new", "active", "quiet", "dropped", "one_visit", "none"] as const;
export type Band = (typeof BANDS)[number];
export const BAND_NAMES: Record<Band, string> = {
  new: "New",
  active: "Active",
  quiet: "Quiet",
  dropped: "Dropped",
  one_visit: "One visit",
  none: "No check-ins yet",
};

/** Their status on `day`, from their sorted activity days. */
function bandOn(activity: number[], day: number, s: MemberSettings): Band {
  const n = countUpTo(activity, day);
  if (n === 0) return "none";
  if (day - activity[0] <= s.newDays) return "new";
  if (n === 1) return "one_visit";
  const since = day - activity[n - 1];
  if (since <= s.activeDays) return "active";
  if (since < s.droppedDays) return "quiet";
  return "dropped";
}

/** Away: Quiet, Dropped or One visit. Who outreach is for, and who can come back. */
const AWAY = new Set<Band>(["quiet", "dropped", "one_visit"]);

// ---- The model: raw data indexed once ----------------------------------------------------------

type Ev = { id: number; chapter: string | null; regionId: number | null; retreat: boolean; type: string; day: number; date: string; name: string | null; capacity: number | null };
type Person = {
  i: number;
  chapter: string | null;
  joined: number;
  /** Distinct event days they were at, as a participant or volunteer (Members' "check-ins"). */
  activity: number[];
  /** Participant check-ins: [day, event id], sorted. */
  attended: { day: number; event: Ev }[];
  /** Served shifts, sorted by day. */
  served: { day: number; event: Ev; hours: number | null }[];
  touches: { day: number; type: string; outcome: string | null }[];
};

export type DashboardModel = {
  today: string;
  todayN: number;
  months: string[];
  events: Map<number, Ev>;
  people: Person[];
  rsvpStats: Map<number, { confirmed: number; checked: number }>;
  registrations: { event: Ev; status: string; day: number; date: string }[];
  chapterRegion: Map<string, number>;
  settings: MemberSettings;
};

/** At most this many years of months (older data still counts toward status). */
const MAX_YEARS = 12;

export function buildModel(raw: DashboardRaw, chapterRegion: Map<string, number>, settings: MemberSettings, today: string): DashboardModel {
  const events = new Map<number, Ev>();
  for (const [id, chapter, regionId, kind, type, date, name, capacity] of raw.events) {
    events.set(id, { id, chapter, regionId, retreat: kind === "retreat", type: type || "Other", day: dn(date), date, name, capacity });
  }
  const people = new Map<number, Person>();
  for (const [i, chapter, joined] of raw.people) {
    people.set(i, { i, chapter, joined: dn(joined), activity: [], attended: [], served: [], touches: [] });
  }
  const seenEvent = new Map<number, Set<number>>();
  const addActivity = (p: Person, e: Ev) => {
    const seen = seenEvent.get(p.i) ?? new Set<number>();
    if (seen.has(e.id)) return;
    seen.add(e.id);
    seenEvent.set(p.i, seen);
    p.activity.push(e.day);
  };
  for (const [i, eventId] of raw.checkins) {
    const p = people.get(i);
    const e = events.get(eventId);
    if (!p || !e) continue;
    p.attended.push({ day: e.day, event: e });
    addActivity(p, e);
  }
  for (const [i, eventId, hours] of raw.shifts) {
    const p = people.get(i);
    const e = events.get(eventId);
    if (!p || !e) continue;
    p.served.push({ day: e.day, event: e, hours: hours == null ? null : Number(hours) });
    addActivity(p, e);
  }
  for (const [i, date, type, outcome] of raw.touches) {
    const p = people.get(i);
    if (p) p.touches.push({ day: dn(date), type, outcome });
  }
  for (const p of people.values()) {
    p.activity.sort((a, b) => a - b);
    p.attended.sort((a, b) => a.day - b.day);
    p.served.sort((a, b) => a.day - b.day);
    p.touches.sort((a, b) => a.day - b.day);
  }

  // Months: from the first activity (or outreach) to this one.
  const todayN = dn(today);
  let first = today;
  for (const e of events.values()) if (e.day <= todayN && e.date < first) first = e.date;
  for (const [, date] of raw.touches) if (date < first) first = date;
  const earliest = `${Number(today.slice(0, 4)) - MAX_YEARS + 1}-01`;
  let month = monthOf(first) < earliest ? earliest : monthOf(first);
  const months: string[] = [];
  while (month <= monthOf(today)) {
    months.push(month);
    month = nextMonth(month);
  }

  return {
    today,
    todayN,
    months,
    events,
    people: [...people.values()],
    rsvpStats: new Map(raw.rsvpStats.map(([id, confirmed, checked]) => [id, { confirmed, checked }])),
    registrations: raw.registrations.flatMap(([eventId, status, date]) => {
      const e = events.get(eventId);
      return e ? [{ event: e, status, day: dn(date), date }] : [];
    }),
    chapterRegion,
    settings,
  };
}

// ---- Scope --------------------------------------------------------------------------------------

function eventIn(scope: DashboardScope, e: Ev, chapterRegion: Map<string, number>): boolean {
  if (scope.kind === "org") return true;
  if (scope.kind === "chapter") {
    // A chapter's retreats are its region's.
    if (e.retreat) return e.regionId != null && e.regionId === chapterRegion.get(scope.chapter);
    return e.chapter === scope.chapter;
  }
  if (e.retreat) return e.regionId === scope.regionId;
  return e.chapter != null && chapterRegion.get(e.chapter) === scope.regionId;
}

function personIn(scope: DashboardScope, p: Person, chapterRegion: Map<string, number>): boolean {
  if (scope.kind === "org") return true;
  if (scope.kind === "chapter") return p.chapter === scope.chapter;
  return p.chapter != null && chapterRegion.get(p.chapter) === scope.regionId;
}

// ---- The numbers -----------------------------------------------------------------------------------

type MonthInfo = { month: string; start: number; end: number; resolvedBy: (days: number) => boolean };

/** The last N months (this one included) as an index range. */
const lastMonths = (months: string[], n: number) => ({ from: Math.max(0, months.length - n), to: months.length });

export function computeDashboard(
  model: DashboardModel,
  scope: DashboardScope,
  opts: { compare: Dashboard | null; showChapterBreakdown: boolean },
): Dashboard {
  const { months, todayN, settings, chapterRegion } = model;
  const info: MonthInfo[] = months.map((month) => {
    const start = dn(`${month}-01`);
    const end = Math.min(dn(monthEnd(month)), todayN);
    return { month, start, end, resolvedBy: (days) => dn(monthEnd(month)) + days <= todayN };
  });
  const idx = new Map(months.map((m, i) => [m, i]));
  const monthIndex = (day: number) => {
    const d = new Date(day * DAY).toISOString().slice(0, 7);
    return idx.get(d);
  };
  const zeros = () => months.map(() => 0);
  const nulls = () => months.map((): number | null => null);
  const last12 = lastMonths(months, 12);
  const sumLast = (values: number[], range = last12) => values.slice(range.from, range.to).reduce((a, b) => a + b, 0);

  const inEvents = (e: Ev) => eventIn(scope, e, chapterRegion);
  const people = model.people.filter((p) => personIn(scope, p, chapterRegion));
  const compareKpi = (sectionId: string, label: string) =>
    opts.compare?.sections.find((s) => s.id === sectionId)?.kpis.find((k) => k.label === label)?.value ?? null;
  const withNational = (sectionId: string, kpis: Kpi[]): Kpi[] =>
    opts.compare ? kpis.map((k) => ({ ...k, compare: compareKpi(sectionId, k.label) })) : kpis;

  // ================= Attendance (events in scope, participants) =================
  const checkinsByMonth = zeros();
  const eventsByMonth = zeros();
  const menByMonth = months.map(() => new Set<number>());
  const byType = new Map<string, { checkins: number[]; events: number[] }>();
  const eventCheckins = new Map<number, number>();
  for (const p of model.people) {
    for (const a of p.attended) {
      if (a.day > todayN || !inEvents(a.event)) continue;
      const m = monthIndex(a.day);
      if (m == null) continue;
      checkinsByMonth[m]++;
      menByMonth[m].add(p.i);
      eventCheckins.set(a.event.id, (eventCheckins.get(a.event.id) ?? 0) + 1);
    }
  }
  for (const [id, n] of eventCheckins) {
    const e = model.events.get(id)!;
    const m = monthIndex(e.day);
    if (m == null) continue;
    eventsByMonth[m]++;
    const t = byType.get(e.type) ?? { checkins: zeros(), events: zeros() };
    t.checkins[m] += n;
    t.events[m]++;
    byType.set(e.type, t);
  }
  const avgByMonth = months.map((_, m) => ratio(checkinsByMonth[m], eventsByMonth[m]));
  const types = [...byType.entries()].sort((a, b) => sumLast(b[1].events) - sumLast(a[1].events) || a[0].localeCompare(b[0]));

  // First-timers: their first-ever participant check-in, at an event in scope.
  const firstTimers = zeros();
  const secondVisit = zeros();
  const secondVisitBase = zeros();
  for (const p of model.people) {
    const first = p.attended[0];
    if (!first || first.day > todayN || !inEvents(first.event)) continue;
    const m = monthIndex(first.day);
    if (m == null) continue;
    firstTimers[m]++;
    if (info[m].resolvedBy(90)) {
      secondVisitBase[m]++;
      if (anyIn(p.activity, first.day, first.day + 90)) secondVisit[m]++;
    }
  }
  const secondVisitRate = months.map((_, m) => (info[m].resolvedBy(90) ? pct(secondVisit[m], secondVisitBase[m]) : null));

  const rsvpConfirmed = zeros();
  const rsvpChecked = zeros();
  for (const [id, s] of model.rsvpStats) {
    const e = model.events.get(id);
    if (!e || !inEvents(e)) continue;
    const m = monthIndex(e.day);
    if (m == null) continue;
    rsvpConfirmed[m] += s.confirmed;
    rsvpChecked[m] += s.checked;
  }
  const noShowRate = months.map((_, m) => pct(rsvpConfirmed[m] - rsvpChecked[m], rsvpConfirmed[m]));
  const men12 = new Set<number>();
  for (let m = last12.from; m < last12.to; m++) for (const i of menByMonth[m]) men12.add(i);
  const resolved12 = lastMonths(months.slice(0, months.length - 3), 12);

  const attendance: DashboardSection = {
    id: "attendance",
    title: "Attendance",
    description: "Participants checked in at events (volunteers are counted under Volunteers). Imported history counts.",
    kpis: withNational("attendance", [
      { label: "Average attendance per event", value: ratio(sumLast(checkinsByMonth), sumLast(eventsByMonth)), unit: "decimal", detail: "Last 12 months" },
      { label: "Men served", value: men12.size, unit: "count", detail: "Different men, last 12 months" },
      { label: "First-timers", value: sumLast(firstTimers), unit: "count", detail: "Last 12 months" },
      {
        label: "Came back within 90 days",
        value: pct(sumLast(secondVisit, resolved12), sumLast(secondVisitBase, resolved12)),
        unit: "percent",
        detail: "First-timers who came again within 90 days",
      },
      { label: "No-show rate", value: pct(sumLast(rsvpConfirmed) - sumLast(rsvpChecked), sumLast(rsvpConfirmed)), unit: "percent", detail: "RSVP'd but didn't check in, last 12 months" },
    ]),
    bars: [
      {
        id: "avg-by-type",
        title: "Average attendance by event type",
        description: "Last 12 months: check-ins per event held.",
        unit: "decimal",
        bars: types
          .filter(([, t]) => sumLast(t.events) > 0)
          .map(([type, t]) => ({
            label: type,
            value: ratio(sumLast(t.checkins), sumLast(t.events)),
            detail: `${sumLast(t.events)} events, ${sumLast(t.checkins)} check-ins`,
          })),
      },
    ],
    trends: [
      {
        id: "avg-attendance",
        ongoing: true,
        title: "Average attendance per event",
        description: "Check-ins per event held, by month. Pick an event type to see just that type.",
        unit: "decimal",
        kind: "line",
        series: [
          { key: "all", label: "All event types", values: avgByMonth },
          ...types.map(([type, t]) => ({ key: `type:${type}`, label: type, values: months.map((_, m) => ratio(t.checkins[m], t.events[m])) })),
        ],
      },
      {
        id: "checkins",
        ongoing: true,
        title: "Check-ins and men served",
        description: "Each month: all check-ins, and how many different men they were.",
        unit: "count",
        kind: "line",
        series: [
          { key: "checkins", label: "Check-ins", values: checkinsByMonth },
          { key: "men", label: "Different men", values: menByMonth.map((s) => s.size) },
        ],
      },
      {
        id: "first-timers",
        ongoing: true,
        title: "First-timers",
        description: "Men whose first-ever check-in was that month.",
        unit: "count",
        kind: "line",
        series: [{ key: "first", label: "First-timers", values: firstTimers }],
      },
      {
        id: "second-visit",
        title: "First-timers who came back within 90 days",
        description: "By the month of their first visit. The last three months fill in as their 90 days pass.",
        unit: "percent",
        kind: "line",
        series: [{ key: "rate", label: "Came back", values: secondVisitRate }],
      },
      {
        id: "no-show",
        ongoing: true,
        title: "No-show rate",
        description: "Of RSVPs made in the portal for events that month, the share not checked in.",
        unit: "percent",
        kind: "line",
        series: [{ key: "rate", label: "No-shows", values: noShowRate }],
      },
    ],
  };

  // ================= Engagement (people in scope) =================
  const bandSeries = Object.fromEntries(BANDS.map((b) => [b, zeros()])) as Record<Band, number[]>;
  const cameBack = zeros();
  const slipped = zeros();
  const bandsToday = Object.fromEntries(BANDS.map((b) => [b, 0])) as Record<Band, number>;
  const byChapter = new Map<string, number>();
  for (const p of people) {
    const since = Math.min(p.joined, p.activity[0] ?? Infinity);
    let prev: Band | null = null;
    for (let m = 0; m < months.length; m++) {
      if (since > info[m].end) {
        prev = null;
        continue;
      }
      const band = bandOn(p.activity, info[m].end, settings);
      bandSeries[band][m]++;
      if (prev) {
        if (AWAY.has(prev) && band === "active") cameBack[m]++;
        else if ((prev === "active" || prev === "new") && (band === "quiet" || band === "one_visit")) slipped[m]++;
        else if (prev === "quiet" && band === "dropped") slipped[m]++;
      }
      prev = band;
    }
    bandsToday[bandOn(p.activity, todayN, settings)]++;
    const c = p.chapter ?? "No home chapter";
    byChapter.set(c, (byChapter.get(c) ?? 0) + 1);
  }
  const members = months.map((_, m) => BANDS.reduce((sum, b) => sum + bandSeries[b][m], 0));
  const engagedToday = bandsToday.new + bandsToday.active;
  const chapterBars = opts.showChapterBreakdown
    ? [
        {
          id: "by-chapter",
          title: "Members by home chapter",
          description: "Everyone in the portal, by the home chapter on their profile.",
          unit: "count" as const,
          bars: [...byChapter.entries()]
            .filter(([c]) => scope.kind === "org" || c !== "No home chapter")
            .sort((a, b) => (a[0] === "No home chapter" ? 1 : b[0] === "No home chapter" ? -1 : b[1] - a[1]))
            .map(([label, value]) => ({ label, value })),
        },
      ]
    : [];

  const engagement: DashboardSection = {
    id: "engagement",
    title: "Member engagement",
    description:
      "Everyone in the portal counts as a member, with or without a home chapter or a sign-in. Status uses the Members rules (Setup → Members), worked out as of the end of each month.",
    kpis: withNational("engagement", [
      { label: "Members", value: people.length, unit: "count" },
      { label: "Active or new", value: pct(engagedToday, people.length), unit: "percent", detail: `${engagedToday} men` },
      { label: "Quiet", value: pct(bandsToday.quiet, people.length), unit: "percent", detail: `${bandsToday.quiet} men` },
      { label: "Dropped", value: pct(bandsToday.dropped, people.length), unit: "percent", detail: `${bandsToday.dropped} men` },
      { label: "Comebacks", value: sumLast(cameBack), unit: "count", detail: "Times someone went back to Active from Quiet, Dropped or One visit, last 12 months" },
    ]),
    bars: [
      {
        id: "bands-now",
        title: "Members by status today",
        description: "How many men are in each Members status right now.",
        unit: "count",
        bars: BANDS.map((b) => ({ label: BAND_NAMES[b], value: bandsToday[b] })),
      },
      ...chapterBars,
    ],
    trends: [
      {
        id: "bands",
        title: "Members by status",
        description: "Everyone, by status at the end of each month.",
        unit: "count",
        kind: "stacked",
        series: BANDS.map((b) => ({ key: b, label: BAND_NAMES[b], values: bandSeries[b] })),
      },
      {
        id: "members",
        title: "Total members",
        description: "Everyone in the portal or with a check-in by the end of each month.",
        unit: "count",
        kind: "line",
        series: [{ key: "members", label: "Members", values: members }],
      },
      {
        id: "movement",
        ongoing: true,
        title: "Coming back and slipping away",
        description:
          "Came back: Active at the end of the month after being Quiet, Dropped or One visit at the end of the one before. Slipped: from Active or New to Quiet or One visit, or from Quiet to Dropped.",
        unit: "count",
        kind: "line",
        series: [
          { key: "back", label: "Came back", values: cameBack },
          { key: "slipped", label: "Slipped", values: slipped },
        ],
      },
    ],
  };

  // ================= Retreats and chapter programs (people in scope) =================
  const retreatAll = nulls();
  const retreatBefore = nulls();
  const retreatAfter = nulls();
  const chapterDidRetreat = nulls();
  const HALF_YEAR = 182;
  type Cross = { firstRetreat: number | null; chapterDays: number[] };
  const cross: Cross[] = people.map((p) => ({
    firstRetreat: p.attended.find((a) => a.event.retreat)?.day ?? null,
    chapterDays: p.attended.filter((a) => !a.event.retreat).map((a) => a.day),
  }));
  const crossAt = (day: number) => {
    let retreaters = 0;
    let also = 0;
    let before = 0;
    let afterBase = 0;
    let after = 0;
    let chapterPeople = 0;
    let chapterRetreated = 0;
    for (const c of cross) {
      const retreated = c.firstRetreat != null && c.firstRetreat <= day;
      const inChapter = countUpTo(c.chapterDays, day) > 0;
      if (inChapter) {
        chapterPeople++;
        if (retreated) chapterRetreated++;
      }
      if (!retreated) continue;
      const r = c.firstRetreat as number;
      retreaters++;
      if (inChapter) also++;
      if (c.chapterDays.length && c.chapterDays[0] < r) before++;
      if (r + HALF_YEAR <= day) {
        afterBase++;
        if (anyIn(c.chapterDays, r, r + HALF_YEAR)) after++;
      }
    }
    return { retreaters, also, before, afterBase, after, chapterPeople, chapterRetreated };
  };
  for (let m = 0; m < months.length; m++) {
    const x = crossAt(info[m].end);
    retreatAll[m] = pct(x.also, x.retreaters);
    retreatBefore[m] = pct(x.before, x.retreaters);
    retreatAfter[m] = pct(x.after, x.afterBase);
    chapterDidRetreat[m] = pct(x.chapterRetreated, x.chapterPeople);
  }
  const xNow = crossAt(todayN);
  const programs: DashboardSection = {
    id: "programs",
    title: "Retreats and chapter programs",
    description:
      "Men who've been on a retreat (as a participant) and men who've been to chapter events, and how much the two overlap. Each month counts everything up to its end.",
    kpis: withNational("programs", [
      { label: "Retreat participants also in chapter programs", value: pct(xNow.also, xNow.retreaters), unit: "percent", detail: `${xNow.also} of ${xNow.retreaters} retreat participants` },
      { label: "Came to chapter events before their retreat", value: pct(xNow.before, xNow.retreaters), unit: "percent", detail: "Chapters feeding retreats" },
      {
        label: "At a chapter event within 6 months after their retreat",
        value: pct(xNow.after, xNow.afterBase),
        unit: "percent",
        detail: `${xNow.after} of ${xNow.afterBase} whose retreat was 6+ months ago`,
      },
      { label: "Chapter participants who've done a retreat", value: pct(xNow.chapterRetreated, xNow.chapterPeople), unit: "percent", detail: `${xNow.chapterRetreated} of ${xNow.chapterPeople}` },
    ]),
    bars: [],
    trends: [
      {
        id: "retreat-overlap",
        title: "Retreat participants in chapter programs",
        description: "Of men who'd been on a retreat by then: any chapter event ever, one before their first retreat, and one within 6 months after it.",
        unit: "percent",
        kind: "line",
        series: [
          { key: "any", label: "Any chapter event", values: retreatAll },
          { key: "before", label: "Before their retreat", values: retreatBefore },
          { key: "after", label: "Within 6 months after", values: retreatAfter },
        ],
      },
      {
        id: "chapter-retreat",
        title: "Chapter participants who've done a retreat",
        description: "Of men who'd been to a chapter event by then.",
        unit: "percent",
        kind: "line",
        series: [{ key: "rate", label: "Done a retreat", values: chapterDidRetreat }],
      },
    ],
  };

  // ================= Outreach (people in scope) =================
  const WINDOW = 60;
  const RECENT = 365;
  const touchTypes = ["call", "text", "in_person", "email"];
  const typeNames: Record<string, string> = { call: "Calls", text: "Texts", in_person: "In person", email: "Emails" };
  const touchByType = Object.fromEntries(touchTypes.map((t) => [t, zeros()])) as Record<string, number[]>;
  // Every attempt, its result so far (for the line) ...
  const attempts = zeros();
  const attemptsBack = zeros();
  const baseline = zeros();
  const baselineBack = zeros();
  // ... and only those whose 60 days are up (for the headline figures).
  const attemptsDone = zeros();
  const attemptsDoneBack = zeros();
  const baselineDone = zeros();
  const baselineDoneBack = zeros();
  let openAttempts = 0;
  let openBack = 0;
  const awayStart = zeros();
  const awayReached = zeros();
  const outcomeTotals = new Map<string, { n: number; back: number; open: number }>();
  for (const p of people) {
    // Every logged outreach, by type.
    for (const t of p.touches) {
      const m = monthIndex(t.day);
      if (m != null && touchByType[t.type]) touchByType[t.type][m]++;
    }
    // Attempts: outreach to someone away (and seen within the last year),
    // one per 60 days (follow-ups inside the window are the same attempt).
    let lastAttempt = -Infinity;
    for (const t of p.touches) {
      if (t.day - lastAttempt < WINDOW) continue;
      const before = t.day - 1;
      const n = countUpTo(p.activity, before);
      if (n === 0 || !AWAY.has(bandOn(p.activity, before, settings)) || before - p.activity[n - 1] > RECENT) continue;
      lastAttempt = t.day;
      const m = monthIndex(t.day);
      if (m == null) continue;
      // Still open: its 60 days aren't up, so this is the result so far.
      const open = t.day + WINDOW > todayN;
      const back = anyIn(p.activity, t.day, Math.min(t.day + WINDOW, todayN));
      attempts[m]++;
      if (back) attemptsBack[m]++;
      if (open) {
        openAttempts++;
        if (back) openBack++;
      } else {
        attemptsDone[m]++;
        if (back) attemptsDoneBack[m]++;
      }
      if (t.day > todayN - 365) {
        const key = t.type === "in_person" ? "reached" : (t.outcome ?? "unknown");
        const o = outcomeTotals.get(key) ?? { n: 0, back: 0, open: 0 };
        o.n++;
        if (back) o.back++;
        if (open) o.open++;
        outcomeTotals.set(key, o);
      }
    }
    // Each month: were they away at its start, and did anyone reach out?
    for (let m = 0; m < months.length; m++) {
      const start = info[m].start;
      const before = start - 1;
      const n = countUpTo(p.activity, before);
      if (n === 0 || !AWAY.has(bandOn(p.activity, before, settings)) || before - p.activity[n - 1] > RECENT) continue;
      if (Math.min(p.joined, p.activity[0]) > before) continue;
      awayStart[m]++;
      const touchedInMonth = p.touches.some((t) => t.day >= start && t.day <= info[m].end);
      if (touchedInMonth) awayReached[m]++;
      // Comparison: no outreach from 60 days before the month to 60 days into it.
      if (start > todayN) continue;
      if (p.touches.some((t) => t.day >= start - WINDOW && t.day < start + WINDOW)) continue;
      const back = anyIn(p.activity, before, Math.min(before + WINDOW, todayN));
      baseline[m]++;
      if (back) baselineBack[m]++;
      if (start + WINDOW <= todayN) {
        baselineDone[m]++;
        if (back) baselineDoneBack[m]++;
      }
    }
  }
  const reengage = months.map((_, m) => pct(attemptsBack[m], attempts[m]));
  const baselineRate = months.map((_, m) => pct(baselineBack[m], baseline[m]));
  const reach = months.map((_, m) => pct(awayReached[m], awayStart[m]));
  const resolvedOutreach = lastMonths(months.slice(0, Math.max(0, months.length - 2)), 12);
  // From the month holding the oldest outreach whose 60 days aren't up.
  const openFrom = monthIndex(todayN - WINDOW + 1) ?? months.length - 1;
  const outcomeNames: Record<string, string> = { reached: "Reached them", message: "Left a message", no_answer: "No answer or no reply", unknown: "Not recorded" };

  const outreach: DashboardSection = {
    id: "outreach",
    title: "Outreach and re-engagement",
    description:
      "Outreach logged in Members. Re-engagement looks at men who were Quiet, Dropped or One visit (and had been to something in the past year) when someone reached out, and whether they checked in within 60 days. Outreach within 60 days of an earlier one counts as the same attempt. Recent outreach whose 60 days aren't up yet shows its result so far. The comparison is men in the same situation that nobody reached out to: it's a rough guide, not an experiment.",
    kpis: withNational("outreach", [
      { label: "Outreach logged", value: sumLast(Object.values(touchByType).reduce((a, v) => a.map((x, i) => x + v[i]), zeros())), unit: "count", detail: "Last 12 months" },
      {
        label: "Came back within 60 days of outreach",
        value: pct(sumLast(attemptsDoneBack, resolvedOutreach), sumLast(attemptsDone, resolvedOutreach)),
        unit: "percent",
        detail: `${sumLast(attemptsDoneBack, resolvedOutreach)} of ${sumLast(attemptsDone, resolvedOutreach)} men reached out to, last 12 months (60 days up)`,
      },
      {
        label: "Back so far, from the last 60 days' outreach",
        value: pct(openBack, openAttempts),
        unit: "percent",
        detail: `${openBack} of ${openAttempts} men so far; their 60 days aren't up yet`,
      },
      {
        label: "Came back with no outreach",
        value: pct(sumLast(baselineDoneBack, resolvedOutreach), sumLast(baselineDone, resolvedOutreach)),
        unit: "percent",
        detail: "The comparison: men away who weren't reached out to",
      },
      { label: "Men away who got outreach that month", value: pct(sumLast(awayReached), sumLast(awayStart)), unit: "percent", detail: "Average month, last 12 months" },
    ]),
    bars: [
      {
        id: "by-outcome",
        title: "Came back within 60 days, by how the outreach went",
        description:
          "Outreach in the last 12 months, including recent outreach's result so far. How it went is recorded from December 2026 on.",
        unit: "percent",
        bars: ["reached", "message", "no_answer", "unknown"]
          .filter((k) => outcomeTotals.has(k))
          .map((k) => {
            const o = outcomeTotals.get(k)!;
            return {
              label: outcomeNames[k],
              value: pct(o.back, o.n),
              detail: `${o.back} of ${o.n}${o.open ? ` (${o.open} still within their 60 days)` : ""}`,
            };
          }),
      },
    ],
    trends: [
      {
        id: "reengagement",
        title: "Came back within 60 days",
        description:
          "By the month of the outreach (or, for the comparison, the month they were away at the start of). The dashed stretch is the result so far: those 60 days aren't up yet.",
        unit: "percent",
        kind: "line",
        provisionalFrom: openFrom,
        series: [
          { key: "outreach", label: "After outreach", values: reengage },
          { key: "none", label: "No outreach", values: baselineRate },
        ],
      },
      {
        id: "touches",
        ongoing: true,
        title: "Outreach logged",
        description: "Every logged outreach, by how.",
        unit: "count",
        kind: "stacked",
        series: touchTypes.map((t) => ({ key: t, label: typeNames[t], values: touchByType[t] })),
      },
      {
        id: "reach",
        ongoing: true,
        title: "Men away who got outreach",
        description: "Of men who were Quiet, Dropped or One visit at the start of the month (seen in the past year), the share someone reached out to that month.",
        unit: "percent",
        kind: "line",
        series: [{ key: "reach", label: "Got outreach", values: reach }],
      },
    ],
  };

  // ================= Volunteers (events in scope) =================
  const volunteersByMonth = months.map(() => new Set<number>());
  const shiftsByMonth = zeros();
  const hoursByMonth = zeros();
  const newVolunteers = zeros();
  for (const p of model.people) {
    for (const s of p.served) {
      if (!inEvents(s.event)) continue;
      const m = monthIndex(s.day);
      if (m == null) continue;
      volunteersByMonth[m].add(p.i);
      shiftsByMonth[m]++;
      hoursByMonth[m] += s.hours ?? 0;
    }
    const first = p.served[0];
    if (first && inEvents(first.event)) {
      const m = monthIndex(first.day);
      if (m != null) newVolunteers[m]++;
    }
  }
  const volunteers12 = new Set<number>();
  for (let m = last12.from; m < last12.to; m++) for (const i of volunteersByMonth[m]) volunteers12.add(i);
  const roundHours = (h: number) => Math.round(h);
  const volunteers: DashboardSection = {
    id: "volunteers",
    title: "Volunteers",
    description: "Volunteer shifts checked in at events in scope. Hours come from each shift's start and end times.",
    kpis: withNational("volunteers", [
      { label: "Active volunteers", value: volunteers12.size, unit: "count", detail: "Served in the last 12 months" },
      { label: "Shifts served", value: sumLast(shiftsByMonth), unit: "count", detail: "Last 12 months" },
      { label: "Volunteer hours", value: roundHours(sumLast(hoursByMonth)), unit: "hours", detail: "Last 12 months" },
      { label: "New volunteers", value: sumLast(newVolunteers), unit: "count", detail: "First shift in the last 12 months" },
      { label: "Participants per volunteer shift", value: ratio(sumLast(checkinsByMonth), sumLast(shiftsByMonth)), unit: "decimal", detail: "Last 12 months" },
    ]),
    bars: [],
    trends: [
      {
        id: "volunteers",
        ongoing: true,
        title: "Volunteers serving",
        description: "Different volunteers who served each month, and how many were serving for the first time.",
        unit: "count",
        kind: "line",
        series: [
          { key: "volunteers", label: "Volunteers", values: volunteersByMonth.map((s) => s.size) },
          { key: "new", label: "First-time volunteers", values: newVolunteers },
        ],
      },
      {
        id: "hours",
        ongoing: true,
        title: "Volunteer hours",
        description: "Hours of shifts served each month.",
        unit: "hours",
        kind: "line",
        series: [{ key: "hours", label: "Hours", values: hoursByMonth.map(roundHours) }],
      },
      {
        id: "ratio",
        ongoing: true,
        title: "Participants per volunteer shift",
        description: "Participant check-ins for each volunteer shift served, each month.",
        unit: "decimal",
        kind: "line",
        series: [{ key: "ratio", label: "Participants per shift", values: months.map((_, m) => ratio(checkinsByMonth[m], shiftsByMonth[m])) }],
      },
    ],
  };

  // ================= Retention (people in scope) =================
  const cohort = zeros();
  const kept6 = zeros();
  const base6 = zeros();
  const kept12 = zeros();
  const base12 = zeros();
  const keptAt = (p: Person, first: number, days: number) => anyIn(p.activity, first + days - settings.activeDays - 1, first + days);
  for (const p of people) {
    const first = p.activity[0];
    if (first == null || first > todayN) continue;
    const m = monthIndex(first);
    if (m == null) continue;
    cohort[m]++;
    if (dn(monthEnd(months[m])) + 182 <= todayN) {
      base6[m]++;
      if (keptAt(p, first, 182)) kept6[m]++;
    }
    if (dn(monthEnd(months[m])) + 365 <= todayN) {
      base12[m]++;
      if (keptAt(p, first, 365)) kept12[m]++;
    }
  }
  const r6 = lastMonths(months.slice(0, Math.max(0, months.length - 6)), 12);
  const r12 = lastMonths(months.slice(0, Math.max(0, months.length - 12)), 12);
  const retention: DashboardSection = {
    id: "retention",
    title: "Retention",
    description: `Of the men who first came in a month, the share still active 6 and 12 months after their first visit: a check-in or shift in the ${settings.activeDays} days leading up to that point (the Members "Active" window). A month fills in once 6 (or 12) months have passed.`,
    kpis: withNational("retention", [
      { label: "Still active at 6 months", value: pct(sumLast(kept6, r6), sumLast(base6, r6)), unit: "percent", detail: `${sumLast(kept6, r6)} of ${sumLast(base6, r6)} men who first came 6 to 18 months ago` },
      { label: "Still active at 12 months", value: pct(sumLast(kept12, r12), sumLast(base12, r12)), unit: "percent", detail: `${sumLast(kept12, r12)} of ${sumLast(base12, r12)} men who first came 12 to 24 months ago` },
    ]),
    bars: [],
    trends: [
      {
        id: "retention",
        title: "Still active after their first visit",
        description: "By the month of their first visit.",
        unit: "percent",
        kind: "line",
        series: [
          { key: "6", label: "At 6 months", values: months.map((_, m) => pct(kept6[m], base6[m])) },
          { key: "12", label: "At 12 months", values: months.map((_, m) => pct(kept12[m], base12[m])) },
        ],
      },
      {
        id: "cohorts",
        ongoing: true,
        title: "New men each month",
        description: "Men whose first-ever check-in or volunteer shift was that month: the size of each starting group.",
        unit: "count",
        kind: "line",
        series: [{ key: "cohort", label: "First visits", values: cohort }],
      },
    ],
  };

  // ================= Retreat enrollment (retreats in scope) =================
  const ACTIVE_REG = new Set(["pending_payment", "confirmed", "waitlisted", "offered"]);
  const regsByMonth = zeros();
  const perRetreat = new Map<number, { e: Ev; confirmed: number; waitlisted: number; pending: number }>();
  for (const r of model.registrations) {
    if (!inEvents(r.event)) continue;
    const m = monthIndex(r.day);
    if (m != null && r.status !== "expired") regsByMonth[m]++;
    if (!ACTIVE_REG.has(r.status)) continue;
    const x = perRetreat.get(r.event.id) ?? { e: r.event, confirmed: 0, waitlisted: 0, pending: 0 };
    if (r.status === "confirmed") x.confirmed++;
    else if (r.status === "waitlisted" || r.status === "offered") x.waitlisted++;
    else x.pending++;
    perRetreat.set(r.event.id, x);
  }
  const upcoming = [...perRetreat.values()].filter((x) => x.e.day >= todayN).sort((a, b) => a.e.day - b.e.day);
  const retreatEnrollment: DashboardSection = {
    id: "retreats",
    title: "Retreat enrollment",
    description: "Registrations made in the portal (imported past retreats have none).",
    kpis: withNational("retreats", [
      { label: "Registrations", value: sumLast(regsByMonth), unit: "count", detail: "Started in the last 12 months" },
      { label: "Confirmed for upcoming retreats", value: upcoming.reduce((a, x) => a + x.confirmed, 0), unit: "count" },
      { label: "On waitlists", value: upcoming.reduce((a, x) => a + x.waitlisted, 0), unit: "count" },
    ]),
    bars: [
      {
        id: "upcoming-retreats",
        title: "Upcoming retreats: confirmed",
        description: "Confirmed participants for each upcoming retreat, with its capacity, waitlist and unpaid registrations in the details.",
        unit: "count",
        bars: upcoming.map((x) => ({
          label: `${x.e.name ?? "Retreat"} (${x.e.date})`,
          value: x.confirmed,
          detail: [
            x.e.capacity ? `${x.confirmed} of ${x.e.capacity} spots` : null,
            x.waitlisted ? `${x.waitlisted} waitlisted` : null,
            x.pending ? `${x.pending} not paid yet` : null,
          ]
            .filter(Boolean)
            .join(", "),
        })),
      },
    ],
    trends: [
      {
        id: "registrations",
        ongoing: true,
        title: "Retreat registrations",
        description: "Registrations started each month.",
        unit: "count",
        kind: "line",
        series: [{ key: "regs", label: "Registrations", values: regsByMonth }],
      },
    ],
  };

  return { months, sections: [attendance, engagement, programs, outreach, volunteers, retention, retreatEnrollment] };
}
