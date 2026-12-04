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
 */

export const SLOT = (i: number) => `var(--viz-${(i % 8) + 1})`;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

// ---- Stat tile ----------------------------------------------------------------------------------

export function KpiTile({ kpi, scopeLabel }: { kpi: Kpi; scopeLabel: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-card p-4">
      <span className="text-sm text-muted-foreground">{kpi.label}</span>
      <span className="text-2xl font-semibold">{formatValue(kpi.value, kpi.unit)}</span>
      {kpi.detail && <span className="text-xs text-muted-foreground">{kpi.detail}</span>}
      {kpi.national !== undefined && (
        <span className="text-xs text-muted-foreground">
          Whole organization: <span className="font-medium text-foreground">{formatValue(kpi.national, kpi.unit)}</span>
          <span className="sr-only"> (this is {scopeLabel})</span>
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

function Legend({ items, kind }: { items: { label: string; color: string }[]; kind: "line" | "rect" }) {
  if (items.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((it) => (
        <li key={it.label} className="flex items-center gap-1.5">
          {kind === "line" ? (
            <span aria-hidden className="inline-block h-0.5 w-4 rounded" style={{ background: it.color }} />
          ) : (
            <span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: it.color }} />
          )}
          {it.label}
        </li>
      ))}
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
              {head.map((h) => (
                <th key={h} className="border-b px-2 py-1 font-medium">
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

/** Values lead, labels follow; each row keyed by a short line in its color. */
function ChartTooltip({ active, payload, label, unit, details }: TooltipContentProps<number, string> & { unit: Unit; details?: Map<string, string> }) {
  if (!active || !payload?.length) return null;
  const rows = [...payload].reverse();
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-sm">
      <p className="mb-1 text-muted-foreground">{label}</p>
      <ul className="flex flex-col gap-0.5">
        {rows.map((p) => (
          <li key={String(p.dataKey)} className="flex items-center gap-2">
            <span aria-hidden className="inline-block h-0.5 w-3 rounded" style={{ background: p.color }} />
            <span className="font-semibold text-foreground">{formatValue(p.value as number | null, unit)}</span>
            {(payload.length > 1 || !details) && <span className="text-muted-foreground">{p.name}</span>}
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

export function BarCard({ chart }: { chart: BarChartData }) {
  const data = chart.bars.map((b) => ({ label: b.label, value: b.value }));
  const details = new Map(chart.bars.filter((b) => b.detail).map((b) => [b.label, b.detail as string]));
  const height = Math.max(80, data.length * 32 + 24);
  return (
    <ChartCard title={chart.title} description={chart.description}>
      {data.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show yet.</p>
      ) : (
        <>
          <div style={{ height }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 0 }}>
                <CartesianGrid horizontal={false} stroke="var(--viz-grid)" />
                <XAxis type="number" {...axisProps} tickFormatter={tickFormatter(chart.unit)} allowDecimals={chart.unit !== "count"} />
                <YAxis type="category" dataKey="label" {...axisProps} width={150} axisLine={false} interval={0} />
                <Tooltip
                  cursor={{ fill: "var(--viz-grid)", opacity: 0.5 }}
                  content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} unit={chart.unit} details={details} />}
                />
                <Bar dataKey="value" name={chart.title} fill={SLOT(0)} barSize={16} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                  <LabelList
                    dataKey="value"
                    position="right"
                    formatter={(v: unknown) => formatValue(v as number | null, chart.unit)}
                    style={{ fill: "var(--viz-text)", fontSize: 12 }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <TableView
            head={["", chart.title, ...(details.size ? ["Details"] : [])]}
            rows={chart.bars.map((b) => [b.label, formatValue(b.value, chart.unit), ...(details.size ? [b.detail ?? ""] : [])])}
          />
        </>
      )}
    </ChartCard>
  );
}

// ---- Trends: over time, or year against year --------------------------------------------------

export type TrendRange = 12 | 24 | 36 | "all";

/** How many years the comparison shows, for each range. */
const COMPARE_YEARS: Record<string, number> = { "12": 2, "24": 3, "36": 4, all: 8 };

export function TrendCard({ chart, months: allMonths, range, compare }: { chart: TrendChart; months: string[]; range: TrendRange; compare: boolean }) {
  // This month is still going: a monthly count would look like a drop.
  const months = chart.ongoing ? allMonths.slice(0, -1) : allMonths;
  const [seriesKey, setSeriesKey] = useState(chart.series[0]?.key ?? "");
  const hasPicker = chart.series.length > 1 && (compare || chart.id === "avg-attendance");
  const picked = chart.series.find((s) => s.key === seriesKey) ?? chart.series[0];

  // Which months, and the series drawn.
  const from = range === "all" ? 0 : Math.max(0, months.length - range);
  let data: Record<string, string | number | null>[];
  let drawn: { key: string; label: string; color: string }[];
  let head: string[];
  let tableRows: string[][];

  if (compare) {
    const years = [...new Set(months.map((m) => m.slice(0, 4)))].slice(-COMPARE_YEARS[String(range)]);
    const byMonth = new Map(months.map((m, i) => [m, picked.values[i]]));
    data = MONTH_NAMES.map((name, mi) => {
      const row: Record<string, string | number | null> = { label: name };
      for (const y of years) row[y] = byMonth.get(`${y}-${String(mi + 1).padStart(2, "0")}`) ?? null;
      return row;
    });
    // Most recent year in slot 1, the year before in slot 2...
    drawn = years
      .slice()
      .reverse()
      .map((y, i) => ({ key: y, label: y, color: SLOT(i) }));
    head = ["Month", ...years];
    tableRows = data.map((r) => [String(r.label), ...years.map((y) => formatValue(r[y] as number | null, chart.unit))]);
  } else {
    const shown = hasPicker ? [picked] : chart.series;
    data = months.slice(from).map((m, j) => {
      const row: Record<string, string | number | null> = { label: monthLabel(m) };
      for (const s of shown) row[s.key] = s.values[from + j];
      return row;
    });
    drawn = shown.map((s) => ({ key: s.key, label: s.label, color: SLOT(chart.series.indexOf(s)) }));
    head = ["Month", ...shown.map((s) => s.label)];
    tableRows = data.map((r) => [String(r.label), ...shown.map((s) => formatValue(r[s.key] as number | null, chart.unit))]).reverse();
  }

  const stacked = chart.kind === "stacked" && !compare;
  const hasData = data.some((r) => drawn.some((d) => r[d.key] != null && r[d.key] !== 0));

  return (
    <ChartCard title={chart.title} description={chart.description}>
      {hasPicker && (
        <Select
          aria-label={compare ? "Which line to compare" : "Event type"}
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
      <Legend items={drawn.map((d) => ({ label: d.label, color: d.color }))} kind={stacked ? "rect" : "line"} />
      {!hasData ? (
        <p className="text-sm text-muted-foreground">Nothing to show for this period yet.</p>
      ) : (
        <div className="h-60">
          <ResponsiveContainer width="100%" height="100%">
            {stacked ? (
              <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
                <XAxis dataKey="label" {...axisProps} minTickGap={24} />
                <YAxis {...axisProps} axisLine={false} width={48} tickFormatter={tickFormatter(chart.unit)} allowDecimals={false} />
                <Tooltip
                  cursor={{ fill: "var(--viz-grid)", opacity: 0.5 }}
                  content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} unit={chart.unit} />}
                />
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
            ) : (
              <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
                <XAxis dataKey="label" {...axisProps} minTickGap={24} />
                <YAxis
                  {...axisProps}
                  axisLine={false}
                  width={48}
                  tickFormatter={tickFormatter(chart.unit)}
                  allowDecimals={chart.unit !== "count"}
                  domain={chart.unit === "percent" ? [0, 100] : [0, "auto"]}
                />
                <Tooltip
                  cursor={{ stroke: "var(--viz-axis)", strokeWidth: 1 }}
                  content={(p) => <ChartTooltip {...(p as TooltipContentProps<number, string>)} unit={chart.unit} />}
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
                    dot={data.length <= 2 ? { r: 4, fill: d.color, stroke: "var(--viz-surface)", strokeWidth: 2 } : false}
                    activeDot={{ r: 4, fill: d.color, stroke: "var(--viz-surface)", strokeWidth: 2 }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
      <TableView head={head} rows={tableRows} />
    </ChartCard>
  );
}
