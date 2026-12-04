"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import type { Dashboard } from "@/lib/dashboard/metrics";
import { BarCard, COMPARE_YEARS, KpiTile, TrendCard, type TrendRange } from "@/components/dashboard/charts";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type ScopeOption = { value: string; label: string; group?: string };

const RANGES: { value: TrendRange; label: string }[] = [
  { value: 12, label: "Last 12 months" },
  { value: 24, label: "Last 2 years" },
  { value: 36, label: "Last 3 years" },
  { value: "all", label: "All time" },
];

/** The scope picker's options, grouped. */
function ScopeOptions({ options }: { options: ScopeOption[] }) {
  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  return (
    <>
      {groups.map((g) =>
        g ? (
          <optgroup key={g} label={g}>
            {options
              .filter((o) => o.group === g)
              .map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
          </optgroup>
        ) : (
          options
            .filter((o) => !o.group)
            .map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))
        ),
      )}
    </>
  );
}

/**
 * The dashboard: one row of filters above everything (whose numbers, and
 * what to compare them with; how far back the trend lines go; and whether
 * to lay the years over each other), then each section: its headline
 * figures, the current picture, and the trends. Changing whose numbers
 * keeps the page where it is.
 */
export function DashboardView({
  dashboard,
  versus,
  tileCompareLabel,
  options,
  scope,
  scopeLabel,
  today,
}: {
  dashboard: Dashboard;
  /** What it's compared with, chart by chart; null when not comparing. */
  versus: { dashboard: Dashboard; value: string; label: string } | null;
  /** Whose figure the headline tiles show alongside (the comparison, or by
   * default the whole organization for a chapter or region). */
  tileCompareLabel: string | null;
  options: ScopeOption[];
  scope: string;
  scopeLabel: string;
  today: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [range, setRange] = useState<TrendRange>(12);
  const [years, setYears] = useState(false);

  const go = (nextScope: string, nextVs: string | null) => {
    const params = new URLSearchParams();
    if (nextScope !== "org") params.set("scope", nextScope);
    if (nextVs && nextVs !== nextScope) params.set("vs", nextVs);
    const qs = params.toString();
    startTransition(() => router.push(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false }));
  };
  const comparing = versus != null;
  const mode = years && !comparing ? "years" : "time";
  const labels = versus ? { aLabel: scopeLabel, bLabel: versus.label } : null;
  const findSection = (id: string) => versus?.dashboard.sections.find((s) => s.id === id);

  return (
    <div className="viz-root flex flex-col gap-8">
      <div className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-3 border-b bg-background/95 px-1 py-3 backdrop-blur">
        <Select aria-label="Whose numbers" value={scope} onChange={(e) => go(e.target.value, versus?.value ?? null)} className="w-auto" disabled={pending}>
          <ScopeOptions options={options} />
        </Select>
        <Select
          aria-label="Compare with"
          value={versus?.value ?? ""}
          onChange={(e) => go(scope, e.target.value || null)}
          className="w-auto"
          disabled={pending}
        >
          <option value="">Compare with…</option>
          <ScopeOptions options={options.filter((o) => o.value !== scope)} />
        </Select>
        <Select
          aria-label="How far back"
          value={String(range)}
          onChange={(e) => setRange(e.target.value === "all" ? "all" : (Number(e.target.value) as TrendRange))}
          className="w-auto"
        >
          {RANGES.map((r) => (
            <option key={String(r.value)} value={String(r.value)}>
              {r.label}
            </option>
          ))}
        </Select>
        <div role="group" aria-label="Trend view" className="flex rounded-md border p-0.5 text-sm">
          {[
            { on: false, label: "Over time" },
            { on: true, label: "Year against year" },
          ].map((v) => (
            <button
              key={v.label}
              type="button"
              aria-pressed={(mode === "years") === v.on}
              disabled={comparing && v.on}
              title={comparing && v.on ? "Not while comparing" : undefined}
              onClick={() => setYears(v.on)}
              className={cn(
                "rounded px-3 py-1 disabled:cursor-not-allowed disabled:opacity-50",
                (mode === "years") === v.on ? "bg-foreground text-background" : "hover:bg-accent",
              )}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">
          {versus ? `${scopeLabel} against ${versus.label}` : scopeLabel} · as of {today}
          {mode === "years" && ` · year against year shows the last ${COMPARE_YEARS[String(range)]} years`}
        </span>
      </div>

      <nav aria-label="Sections" className="flex flex-wrap gap-2 text-sm">
        {dashboard.sections.map((s) => (
          <a key={s.id} href={`#${s.id}`} className="rounded-full border px-3 py-1 hover:bg-accent">
            {s.title}
          </a>
        ))}
      </nav>

      <div className={cn("flex flex-col gap-10 transition-opacity", pending && "opacity-60")}>
        {dashboard.sections.map((section) => (
          <section key={section.id} id={section.id} className="flex scroll-mt-20 flex-col gap-4">
            <div>
              <h2 className="text-xl font-semibold">{section.title}</h2>
              <p className="max-w-3xl text-sm text-muted-foreground">{section.description}</p>
            </div>
            {section.kpis.length > 0 && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                {section.kpis.map((k) => (
                  <KpiTile key={k.label} kpi={k} compareLabel={tileCompareLabel} />
                ))}
              </div>
            )}
            {(section.bars.length > 0 || section.trends.length > 0) && (
              <div className="grid gap-4 lg:grid-cols-2">
                {section.bars.map((b) => (
                  <BarCard key={b.id} chart={b} versusChart={findSection(section.id)?.bars.find((x) => x.id === b.id) ?? null} versus={labels} />
                ))}
                {section.trends.map((t) => (
                  <TrendCard
                    key={t.id}
                    chart={t}
                    versusChart={findSection(section.id)?.trends.find((x) => x.id === t.id) ?? null}
                    versus={labels}
                    months={dashboard.months}
                    range={range}
                    mode={mode}
                  />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
