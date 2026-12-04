import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadDashboardModel } from "@/lib/dashboard/load";
import { computeDashboard, type DashboardScope } from "@/lib/dashboard/metrics";
import { DashboardView, type ScopeOption } from "@/components/dashboard/dashboard-view";

type DashboardSearchParams = { scope?: string; vs?: string };

/** "org", "region:3", "chapter:Denver". */
function parseScope(value: string | undefined): DashboardScope {
  if (value?.startsWith("region:")) {
    const id = Number(value.slice("region:".length));
    if (Number.isInteger(id)) return { kind: "region", regionId: id };
  }
  if (value?.startsWith("chapter:")) return { kind: "chapter", chapter: value.slice("chapter:".length) };
  return { kind: "org" };
}

const scopeValue = (s: DashboardScope) => (s.kind === "org" ? "org" : s.kind === "region" ? `region:${s.regionId}` : `chapter:${s.chapter}`);

async function DashboardLoader({ searchParams }: { searchParams: Promise<DashboardSearchParams> }) {
  const { scope: scopeParam, vs: vsParam } = await searchParams;
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub as string | undefined;
  if (!userId) redirect("/auth/login");

  // Admins: everything. Chapter leads (and the chapter leadership team, as
  // in Members): the whole organization's figures and their own chapters,
  // never another chapter's or a region's.
  const [{ data: profile }, { data: myChapters }] = await Promise.all([
    supabase.from("profiles").select("role").eq("id", userId).maybeSingle(),
    supabase.rpc("my_member_chapters"),
  ]);
  const isAdmin = profile?.role === "admin";
  const ownChapters = ((myChapters ?? []) as string[]).slice().sort();
  if (!isAdmin && ownChapters.length === 0) notFound();

  let loaded: Awaited<ReturnType<typeof loadDashboardModel>>;
  try {
    loaded = await loadDashboardModel();
  } catch (err) {
    return <p className="text-sm text-red-500">Couldn&apos;t load the dashboard: {err instanceof Error ? err.message : String(err)}</p>;
  }
  const { model, regions, chapters } = loaded;

  const options: ScopeOption[] = [{ value: "org", label: "Whole organization" }];
  if (isAdmin) {
    for (const r of regions.filter((r) => r.active)) {
      options.push({ value: `region:${r.id}`, label: `${r.name} region`, group: "Regions" });
    }
    for (const c of chapters.filter((c) => c.active).sort((a, b) => a.name.localeCompare(b.name))) {
      options.push({ value: `chapter:${c.name}`, label: c.display_name ?? c.name, group: "Chapters" });
    }
  } else {
    for (const name of ownChapters) {
      const c = chapters.find((x) => x.name === name);
      options.push({ value: `chapter:${name}`, label: c?.display_name ?? name, group: "Your chapter" });
    }
  }
  let scope = parseScope(scopeParam);
  if (!options.some((o) => o.value === scopeValue(scope))) {
    // Leads land on their chapter; anything they can't see falls back too.
    scope = isAdmin || ownChapters.length === 0 ? { kind: "org" } : { kind: "chapter", chapter: ownChapters[0] };
  }

  // Compared with: anything they can choose as the main view, other than
  // that view itself. Without one, a chapter's or region's headline figures
  // still show the whole organization's beside them.
  const vsScope = vsParam ? parseScope(vsParam) : null;
  const versus = vsScope && scopeValue(vsScope) !== scopeValue(scope) && options.some((o) => o.value === scopeValue(vsScope)) ? vsScope : null;
  const tileScope = versus ?? (scope.kind === "org" ? null : ({ kind: "org" } as DashboardScope));
  const compare = tileScope ? computeDashboard(model, tileScope, { compare: null, showChapterBreakdown: false }) : null;
  const dashboard = computeDashboard(model, scope, {
    compare,
    // Members by chapter lists every chapter: admins only.
    showChapterBreakdown: isAdmin && scope.kind !== "chapter",
  });
  const labelOf = (s: DashboardScope) => options.find((o) => o.value === scopeValue(s))?.label ?? "Whole organization";
  const scopeLabel = labelOf(scope);

  return (
    <DashboardView
      dashboard={dashboard}
      versus={versus ? { dashboard: compare!, value: scopeValue(versus), label: labelOf(versus) } : null}
      tileCompareLabel={tileScope ? labelOf(tileScope) : null}
      options={options}
      scope={scopeValue(scope)}
      scopeLabel={scopeLabel}
      today={model.today}
    />
  );
}

/**
 * Dashboard: attendance, engagement, retreats and chapter programs,
 * outreach, volunteers, retention and retreat enrollment, for the whole
 * organization, a region or a chapter (lib/dashboard/metrics.ts). Admins
 * see everything; chapter leads see the whole organization and their own
 * chapters.
 */
export default function DashboardPage({ searchParams }: { searchParams: Promise<DashboardSearchParams> }) {
  return (
    <div className="flex w-full flex-1 flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">
          How the community is doing, worked out from check-ins, volunteer shifts and logged outreach. Nobody is named
          here: every figure is a count.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <DashboardLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
