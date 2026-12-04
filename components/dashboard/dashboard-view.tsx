"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import type { Dashboard } from "@/lib/dashboard/metrics";
import { BarCard, KpiTile, TrendCard, type TrendRange } from "@/components/dashboard/charts";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export type ScopeOption = { value: string; label: string; group?: string };

const RANGES: { value: TrendRange; label: string }[] = [
  { value: 12, label: "Last 12 months" },
  { value: 24, label: "Last 2 years" },
  { value: 36, label: "Last 3 years" },
  { value: "all", label: "All time" },
];

/**
 * The dashboard: one row of filters above everything (who: the whole
 * organization, a region or a chapter; when: how far back the trend lines
 * go; and whether to lay the years over each other), then each section: its
 * headline figures, the current picture, and the trends.
 */
export function DashboardView({
  dashboard,
  options,
  scope,
  scopeLabel,
  today,
}: {
  dashboard: Dashboard;
  options: ScopeOption[];
  scope: string;
  scopeLabel: string;
  today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [range, setRange] = useState<TrendRange>(12);
  const [compare, setCompare] = useState(false);

  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  const setScope = (value: string) =>
    startTransition(() => router.push(value === "org" ? "/protected/dashboard" : `/protected/dashboard?scope=${encodeURIComponent(value)}`));

  return (
    <div className="viz-root flex flex-col gap-8">
      <div className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-3 border-b bg-background/95 px-1 py-3 backdrop-blur">
        <Select aria-label="Whose numbers" value={scope} onChange={(e) => setScope(e.target.value)} className="w-auto" disabled={pending}>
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
              aria-pressed={compare === v.on}
              onClick={() => setCompare(v.on)}
              className={cn("rounded px-3 py-1", compare === v.on ? "bg-foreground text-background" : "hover:bg-accent")}
            >
              {v.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">
          {scopeLabel} · as of {today}
          {compare && ` · year against year shows the last ${range === 12 ? 2 : range === 24 ? 3 : range === 36 ? 4 : "8"} years`}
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
                  <KpiTile key={k.label} kpi={k} scopeLabel={scopeLabel} />
                ))}
              </div>
            )}
            {(section.bars.length > 0 || section.trends.length > 0) && (
              <div className="grid gap-4 lg:grid-cols-2">
                {section.bars.map((b) => (
                  <BarCard key={b.id} chart={b} />
                ))}
                {section.trends.map((t) => (
                  <TrendCard key={t.id} chart={t} months={dashboard.months} range={range} compare={compare} />
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
