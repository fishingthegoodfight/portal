"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";

import type { BarChart as BarChartData, Kpi, TrendChart, Unit } from "@/lib/dashboard/metrics";
import { Select } from "@/components/ui/select";

/**
 * The dashboard's chart pieces. Colors are the validated categorical slots
 * in app/globals.css (.viz-root), assigned in fixed order by series, never
 * by rank. Every chart has a table view, which is also where light-mode
 * colors too faint to read alone are relieved.
 *
 * Comparing two scopes: the main one is always slot 1 and the one it's
 * compared with slot 2. Rates and averages share one chart; counts sit side
 * by side, each on its own scale (a chapter's 50 against the
 * organization's 600 on one axis would flatten the chapter).
 */

export const SLOT = (i: number) => `var(--viz-${(i % 8) + 1})`;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SO_FAR = "__so_far";

export function monthLabel(month: string): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

export function formatValue(value: number | null | undefined, unit: Unit): string {
  if (value == null) return "—";
  if (unit === "percent") return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  if (unit === "decimal") return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
  if (unit === "hours") return `${Math.round(value).toLocaleString("en-US")} h`;
  return Math.round(value).toLocaleString("en-US");
}

/** Axis ticks: whole, compact past 10,000. */
function tickFormatter(unit: Unit) {
  return (v: number) => {
    if (unit === "percent") return `${v}%`;
    if (Math.abs(v) >= 10_000) return `${Math.round(v / 1000)}K`;
    return v.toLocaleString("en-US", { maximumFractionDigits: 1 });
  };
}

/** Counts and hours can't share an axis across scopes; rates can. */
const sameScale = (unit: Unit) => unit === "percent" || unit === "decimal";

export type Versus = { aLabel: string; bLabel: string };

// ---- Stat tile ----------------------------------------------------------------------------------

export function KpiTile({ kpi, compareLabel }: { kpi: Kpi; compareLabel: string | null }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-card p-4">
      <span className="text-sm text-muted-foreground">{kpi.label}</span>
      <span className="text-2xl font-semibold">{formatValue(kpi.value, kpi.unit)}</span>
      {kpi.detail && <span className="text-xs text-muted-foreground">{kpi.detail}</span>}
      {kpi.compare !== undefined && compareLabel && (
        <span className="text-xs text-muted-foreground">
          {compareLabel}: <span className="font-medium text-foreground">{formatValue(kpi.compare, kpi.unit)}</span>
        </span>
      )}
    </div>
  );
}

// ---- Shared bits ------------------------------------------------------------------------------------

function ChartCard({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <div>
        <h3 className="font-semibold">{title}</h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  );
}

function Legend({ items, kind, soFar }: { items: { label: string; color: string }[]; kind: "line" | "rect"; soFar?: boolean }) {
  if (items.length < 2 && !soFar) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.length >= 2 &&
        items.map((it) => (
          <li key={it.label} className="flex items-center gap-1.5">
            {kind === "line" ? (
              <span aria-hidden className="inline-block h-0.5 w-4 rounded" style={{ background: it.color }} />
            ) : (
              <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: it.color }} />
            )}
            {it.label}
          </li>
        ))}
      {soFar && (
        <li className="flex items-center gap-1.5">
          <svg aria-hidden width="16" height="2">
            <line x1="0" y1="1" x2="16" y2="1" stroke="var(--viz-text-2)" strokeWidth="2" strokeDasharray="3 3" />
          </svg>
          So far (60 days not up yet)
        </li>
      )}
    </ul>
  );
}

function TableView({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">Show as a table</summary>
      <div className="mt-2 max-h-80 overflow-auto">
        <table className="w-full text-left tabular-nums">
          <thead className="sticky top-0 bg-card">
            <tr>
              {head.map((h, i) => (
                <th key={i} className="border-b px-2 py-1 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b last:border-0">
                {r.map((c, j) => (
                  <td key={j} className="px-2 py-1">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** Values lead, labels follow; each row keyed by a short line in its color.
 * A "so far" stretch and its solid line are one series here. */
function ChartTooltip({
  active,
  payload,
  label,
  unit,
  details,
}: TooltipContentProps<number, string> & { unit: Unit; details?: Map<string, string> }) {
  if (!active || !payload?.length) return null;
  const rows = new Map<string, { value: number | null; name: string; color: string; soFar: boolean }>();
  for (const p of payload) {
    const key = String(p.dataKey);
    const base = key.endsWith(SO_FAR) ? key.slice(0, -SO_FAR.length) : key;
    const value = (p.value as number | null | undefined) ?? null;
    const existing = rows.get(base);
    if (existing && existing.value != null && !existing.soFar) continue;
    if (existing && value == null) continue;
    rows.set(base, { value, name: String(p.name ?? "").replace(/ \(so far\)$/, ""), color: String(p.color), soFar: key.endsWith(SO_FAR) });
  }
  const list = [...rows.values()].reverse();
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-sm">
      <p className="mb-1 text-muted-foreground">{label}</p>
      <ul className="flex flex-col gap-0.5">
        {list.map((r) => (
          <li key={r.name} className="flex items-center gap-2">
            <span aria-hidden className="inline-block h-0.5 w-3 rounded" style={{ background: r.color }} />
            <span className="font-semibold text-foreground">{formatValue(r.value, unit)}</span>
            {(list.length > 1 || !details) && <span className="text-muted-foreground">{r.name}</span>}
            {r.soFar && <span className="text-muted-foreground">(so far)</span>}
          </li>
        ))}
      </ul>
      {details?.get(String(label)) && <p className="mt-1 text-muted-foreground">{details.get(String(label))}</p>}
    </div>
  );
}

const axisProps = {
  stroke: "var(--viz-axis)",
  tick: { fill: "var(--viz-text-2)", fontSize: 12 },
  tickLine: false,
} as const;

// ---- Bars: the current picture ------------------------------------------------------------------

export function BarCard({ chart, versusChart, versus }: { chart: BarChartData; versusChart: BarChartData | null; versus: Versus | null }) {
  const paired = Boolean(versus && versusChart);
  const other = new Map((versusChart?.bars ?? []).map((b) => [b.label, b]));
  const labels = [...chart.bars.map((b) => b.label), ...(paired ? (versusChart?.bars ?? []).map((b) => b.label).filter((l) => !chart.bars.some((b) => b.label === l)) : [])];
  const mine = new Map(chart.bars.map((b) => [b.label, b]));
  const data = labels.map((label) => ({ label, a: mine.get(label)?.value ?? null, b: other.get(label)?.value ?? null }));
  const details = new Map(chart.bars.filter((b) => b.detail).map((b) => [b.label, b.detail as string]));
  const height = Math.max(80, data.length * (paired ? 44 : 32) + 24);
  const label = (v: unknown) => formatValue(v as number | null, chart.unit);
  return (
    <ChartCard title={chart.title} description={chart.description}>
      {data.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show yet.</p>
      ) : (
        <>
          {paired && versus && (
            <Legend
              kind="rect"
              items={[
                { label: versus.aLabel, color: SLOT(0) },
                { label: versus.bLabel, color: SLOT(1) },
              ]}
            />
          )}
          <div style={{ height }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid horizontal={false} stroke="var(--viz-grid)" />
                <XAxis type="number" {...axisProps} tickFormatter={tickFormatter(chart.unit)} allowDecimals={chart.unit !== "count"} />
                <YAxis type="category" dataKey="label" {...axisProps} width={150} axisLine={false} interval={0} />
                <Tooltip
                  cursor={{ fill: "var(--viz-grid)", opacity: 0.5 }}
                  content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} unit={chart.unit} details={paired ? undefined : details} />}
                />
                <Bar dataKey="a" name={versus?.aLabel ?? chart.title} fill={SLOT(0)} barSize={paired ? 12 : 16} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                  <LabelList dataKey="a" position="right" formatter={label} style={{ fill: "var(--viz-text)", fontSize: 12 }} />
                </Bar>
                {paired && (
                  <Bar dataKey="b" name={versus?.bLabel} fill={SLOT(1)} barSize={12} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                    <LabelList dataKey="b" position="right" formatter={label} style={{ fill: "var(--viz-text)", fontSize: 12 }} />
                  </Bar>
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <TableView
            head={paired && versus ? ["", versus.aLabel, versus.bLabel] : ["", chart.title, ...(details.size ? ["Details"] : [])]}
            rows={data.map((r) =>
              paired
                ? [r.label, formatValue(r.a, chart.unit), formatValue(r.b, chart.unit)]
                : [r.label, formatValue(r.a, chart.unit), ...(details.size ? [details.get(r.label) ?? ""] : [])],
            )}
          />
        </>
      )}
    </ChartCard>
  );
}

// ---- Trends: over time, year against year, or two scopes ---------------------------------------

export type TrendRange = 12 | 24 | 36 | "all";
export type TrendMode = "time" | "years";

/** How many years the year-against-year view shows, for each range. */
export const COMPARE_YEARS: Record<string, number> = { "12": 2, "24": 3, "36": 4, all: 8 };

type Row = Record<string, string | number | null>;
type Drawn = { key: string; label: string; color: string };

/**
 * Rows for the months shown. A series with a still-filling-in tail (from
 * `soFarFrom`, an index into `values`) gets a second key for that stretch,
 * joined to the solid line at its last settled month.
 */
function timeRows(
  months: string[],
  from: number,
  series: { key: string; values: (number | null)[] }[],
  soFarFrom: number | null,
): { rows: Row[]; hasSoFar: boolean } {
  let hasSoFar = false;
  const rows = months.slice(from).map((m, j) => {
    const i = from + j;
    const row: Row = { label: monthLabel(m) };
    for (const s of series) {
      const v = s.values[i] ?? null;
      if (soFarFrom == null) {
        row[s.key] = v;
        continue;
      }
      row[s.key] = i < soFarFrom ? v : null;
      row[s.key + SO_FAR] = i >= soFarFrom - 1 ? v : null;
      if (i >= soFarFrom && v != null) hasSoFar = true;
    }
    return row;
  });
  return { rows, hasSoFar };
}

function LinePlot({ data, drawn, unit, soFar, height = "h-60" }: { data: Row[]; drawn: Drawn[]; unit: Unit; soFar: boolean; height?: string }) {
  const hasData = data.some((r) => drawn.some((d) => (r[d.key] ?? r[d.key + SO_FAR]) != null && (r[d.key] ?? r[d.key + SO_FAR]) !== 0));
  if (!hasData) return <p className="text-sm text-muted-foreground">Nothing to show for this period yet.</p>;
  const dot = (color: string) => (data.length <= 2 ? { r: 4, fill: color, stroke: "var(--viz-surface)", strokeWidth: 2 } : false);
  const active = (color: string) => ({ r: 4, fill: color, stroke: "var(--viz-surface)", strokeWidth: 2 });
  return (
    <div className={height}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis dataKey="label" {...axisProps} minTickGap={24} />
          <YAxis
            {...axisProps}
            axisLine={false}
            width={48}
            tickFormatter={tickFormatter(unit)}
            allowDecimals={unit !== "count"}
            domain={unit === "percent" ? [0, 100] : [0, "auto"]}
          />
          <Tooltip
            cursor={{ stroke: "var(--viz-axis)", strokeWidth: 1 }}
            content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} unit={unit} />}
          />
          {drawn.map((d) => (
            <Line
              key={d.key}
              type="linear"
              dataKey={d.key}
              name={d.label}
              stroke={d.color}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              dot={dot(d.color)}
              activeDot={active(d.color)}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
          {soFar &&
            drawn.map((d) => (
              <Line
                key={d.key + SO_FAR}
                type="linear"
                dataKey={d.key + SO_FAR}
                name={`${d.label} (so far)`}
                stroke={d.color}
                strokeWidth={2}
                strokeDasharray="4 4"
                strokeLinecap="round"
                dot={false}
                activeDot={active(d.color)}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function StackedPlot({ data, drawn, unit }: { data: Row[]; drawn: Drawn[]; unit: Unit }) {
  const hasData = data.some((r) => drawn.some((d) => r[d.key] != null && r[d.key] !== 0));
  if (!hasData) return <p className="text-sm text-muted-foreground">Nothing to show for this period yet.</p>;
  return (
    <div className="h-60">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
          <XAxis dataKey="label" {...axisProps} minTickGap={24} />
          <YAxis {...axisProps} axisLine={false} width={48} tickFormatter={tickFormatter(unit)} allowDecimals={false} />
          <Tooltip cursor={{ fill: "var(--viz-grid)", opacity: 0.5 }} content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} unit={unit} />} />
          {drawn.map((d, i) => (
            <Bar
              key={d.key}
              dataKey={d.key}
              name={d.label}
              stackId="a"
              fill={d.color}
              stroke="var(--viz-surface)"
              strokeWidth={1}
              maxBarSize={24}
              radius={i === drawn.length - 1 ? [4, 4, 0, 0] : 0}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function TrendCard({
  chart,
  versusChart,
  versus,
  months: allMonths,
  range,
  mode,
}: {
  chart: TrendChart;
  /** The same chart for the scope it's compared with, when comparing. */
  versusChart: TrendChart | null;
  versus: Versus | null;
  months: string[];
  range: TrendRange;
  mode: TrendMode;
}) {
  const [seriesKey, setSeriesKey] = useState(chart.series[0]?.key ?? "");
  // This month is still going: a monthly count would look like a drop.
  const months = chart.ongoing ? allMonths.slice(0, -1) : allMonths;
  const comparing = Boolean(versus && versusChart);
  const hasPicker = chart.series.length > 1 && (comparing || mode === "years" || chart.id === "avg-attendance");
  const picked = chart.series.find((s) => s.key === seriesKey) ?? chart.series[0];
  const from = range === "all" ? 0 : Math.max(0, months.length - range);
  const soFarFrom = chart.provisionalFrom ?? null;
  const v = (x: number | null | undefined) => formatValue(x ?? null, chart.unit);

  let body: React.ReactNode;
  let head: string[];
  let tableRows: string[][];

  if (comparing && versus && versusChart) {
    // Two scopes: the picked series in each.
    const theirs = versusChart.series.find((s) => s.key === picked.key);
    const a = { key: "a", values: picked.values };
    const b = { key: "b", values: theirs?.values ?? picked.values.map(() => null) };
    const { rows, hasSoFar } = timeRows(months, from, [a, b], soFarFrom);
    const drawnA = { key: "a", label: versus.aLabel, color: SLOT(0) };
    const drawnB = { key: "b", label: versus.bLabel, color: SLOT(1) };
    body = sameScale(chart.unit) ? (
      <>
        <Legend kind="line" items={[drawnA, drawnB]} soFar={hasSoFar} />
        <LinePlot data={rows} drawn={[drawnA, drawnB]} unit={chart.unit} soFar={soFarFrom != null} />
      </>
    ) : (
      <>
        <Legend kind="line" items={[]} soFar={hasSoFar} />
        <div className="grid gap-3 sm:grid-cols-2">
          {[drawnA, drawnB].map((d) => (
            <div key={d.key} className="flex min-w-0 flex-col gap-1">
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span aria-hidden className="inline-block h-0.5 w-4 rounded" style={{ background: d.color }} />
                {d.label}
              </span>
              <LinePlot data={rows} drawn={[d]} unit={chart.unit} soFar={soFarFrom != null} height="h-48" />
            </div>
          ))}
        </div>
      </>
    );
    head = ["Month", versus.aLabel, versus.bLabel];
    const months2 = months.slice(from);
    tableRows = months2.map((m, j) => [monthLabel(m), v(a.values[from + j]), v(b.values[from + j])]).reverse();
  } else if (mode === "years") {
    const years = [...new Set(months.map((m) => m.slice(0, 4)))].slice(-COMPARE_YEARS[String(range)]);
    const byMonth = new Map(months.map((m, i) => [m, picked.values[i]]));
    const rows: Row[] = MONTH_NAMES.map((name, mi) => {
      const row: Row = { label: name };
      for (const y of years) row[y] = byMonth.get(`${y}-${String(mi + 1).padStart(2, "0")}`) ?? null;
      return row;
    });
    // Most recent year in slot 1, the year before in slot 2...
    const drawn = years
      .slice()
      .reverse()
      .map((y, i) => ({ key: y, label: y, color: SLOT(i) }));
    body = (
      <>
        <Legend kind="line" items={drawn} />
        <LinePlot data={rows} drawn={drawn} unit={chart.unit} soFar={false} />
      </>
    );
    head = ["Month", ...years];
    tableRows = rows.map((r) => [String(r.label), ...years.map((y) => v(r[y] as number | null))]);
  } else {
    const shown = hasPicker ? [picked] : chart.series;
    const drawn = shown.map((s) => ({ key: s.key, label: s.label, color: SLOT(chart.series.indexOf(s)) }));
    if (chart.kind === "stacked") {
      const { rows } = timeRows(months, from, shown, null);
      body = (
        <>
          <Legend kind="rect" items={drawn} />
          <StackedPlot data={rows} drawn={drawn} unit={chart.unit} />
        </>
      );
    } else {
      const { rows, hasSoFar } = timeRows(months, from, shown, soFarFrom);
      body = (
        <>
          <Legend kind="line" items={drawn} soFar={hasSoFar} />
          <LinePlot data={rows} drawn={drawn} unit={chart.unit} soFar={soFarFrom != null} />
        </>
      );
    }
    head = ["Month", ...shown.map((s) => s.label)];
    tableRows = months
      .slice(from)
      .map((m, j) => [monthLabel(m) + (soFarFrom != null && from + j >= soFarFrom ? " (so far)" : ""), ...shown.map((s) => v(s.values[from + j]))])
      .reverse();
  }

  return (
    <ChartCard title={chart.title} description={chart.description}>
      {hasPicker && (
        <Select
          aria-label={chart.id === "avg-attendance" ? "Event type" : "Which line"}
          value={picked.key}
          onChange={(e) => setSeriesKey(e.target.value)}
          className="w-fit max-w-full"
        >
          {chart.series.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </Select>
      )}
      {body}
      <TableView head={head} rows={tableRows} />
    </ChartCard>
  );
}
