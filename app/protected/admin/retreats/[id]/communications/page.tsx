import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { formatEventDateRange } from "@/lib/format-date";
import {
  COMM_TEMPLATE_COLUMNS,
  describeRecipients,
  describeTiming,
  isInstantAnchor,
  RETREAT_COMM_COLUMNS,
  resolveRetreatComms,
  sendTimes,
  senderLabel,
  type CommTemplateRow,
  type RetreatCommRow,
} from "@/lib/retreat-comms";
import { commIssues, loadRetreatCommContext } from "@/lib/retreat-comm-data";
import { RetreatAdminNav } from "@/components/admin/retreat-admin-nav";
import { CommPreviewPanel, RetreatCommActions } from "@/components/admin/retreat-comm-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type SendRow = {
  id: number;
  comm_key: string;
  user_id: string | null;
  to_address: string | null;
  status: "sending" | "sent" | "failed" | "held";
  kind: "scheduled" | "catch_up" | "manual";
  reason: string | null;
  occurrence_at: string;
  sent_at: string | null;
  updated_at: string;
};

const STATUS_LABELS = { sending: "Sending", sent: "Sent", failed: "Failed", held: "Held" } as const;

const SOURCE_LABELS = { template: "Template", customized: "Changed for this retreat", "one-off": "Only this retreat" } as const;

function instantLabel(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
    timeZoneName: "short",
  }).format(at);
}

/** One retreat's communications: what goes out when, to whom, and anything
 * that would hold one back. Admins only. */
async function RetreatCommsLoader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();

  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const [{ data: templates }, { data: rows }, ctx, { data: settings }, { data: sendRows }] = await Promise.all([
    supabase.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS),
    supabase.from("retreat_comms").select(RETREAT_COMM_COLUMNS).eq("event_id", eventId),
    loadRetreatCommContext(supabase, eventId),
    supabase.from("retreat_settings").select("comm_sending_from").maybeSingle(),
    supabase
      .from("retreat_comm_sends")
      .select("id, comm_key, user_id, to_address, status, kind, reason, occurrence_at, sent_at, updated_at")
      .eq("event_id", eventId)
      .order("updated_at", { ascending: false })
      .limit(2000),
  ]);
  const sendingOn = Boolean(settings?.comm_sending_from);
  const sends = (sendRows ?? []) as SendRow[];
  if (!ctx) notFound();
  const comms = resolveRetreatComms((templates ?? []) as CommTemplateRow[], (rows ?? []) as RetreatCommRow[]);
  const tz = ctx.retreat.timezone;
  // eslint-disable-next-line react-hooks/purity -- Server Component: renders once per request.
  const now = Date.now();
  const base = `/protected/admin/retreats/${eventId}/communications`;

  const held = comms.filter((c) => !c.disabled && commIssues(c.content, ctx).issues.some((i) => i.level === "hold"));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold">{ctx.retreat.name}</h1>
        <p className="text-sm text-muted-foreground">{formatEventDateRange(ctx.retreat.starts_at, ctx.retreat.ends_at, tz)}</p>
        <RetreatAdminNav eventId={eventId} current="communications" />
      </div>

      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        <p>
          Everything this retreat sends, in order. They come from the{" "}
          <Link href="/protected/admin/retreats/communications" className="underline underline-offset-4">
            communications library
          </Link>
          ; change one here and only this retreat gets your version.
        </p>
        {!sendingOn && (
          <p className="rounded-md bg-accent p-3 text-foreground">
            Automatic sending is off (switch it on in the{" "}
            <Link href="/protected/admin/retreats/communications" className="underline underline-offset-4">
              library
            </Link>
            ), so nothing below goes out on its own yet.
          </p>
        )}
        {held.length > 0 && (
          <p className="rounded-md bg-amber-50 p-3 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            {held.length} {held.length === 1 ? "communication has" : "communications have"} something that would hold {held.length === 1 ? "it" : "them"} back. See below.
          </p>
        )}
      </div>

      <div className="flex justify-end">
        <Button asChild size="sm">
          <Link href={`${base}/new`}>Add a one-off</Link>
        </Button>
      </div>

      {comms.length === 0 ? (
        <p className="text-sm text-muted-foreground">No communications yet. Add them to the library, or add a one-off.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {comms.map((comm) => {
            const c = comm.content;
            const times = sendTimes(c, ctx.anchors, tz);
            const { issues, recipients } = commIssues(c, ctx);
            const history = sends.filter((x) => x.comm_key === comm.key);
            const count = (st: SendRow["status"]) => history.filter((x) => x.status === st).length;
            const nameOf = (x: SendRow) => {
              const p = ctx.people.find((q) => q.userId === x.user_id);
              return p ? `${p.firstName} ${p.lastName}`.trim() : (x.to_address ?? "Someone no longer at the retreat");
            };
            const people = recipients.map((p) => ({
              userId: p.userId,
              label: `${p.firstName} ${p.lastName}`.trim() + (p.participant ? "" : ` (${p.roleNames.join(", ") || "volunteer"})`),
            }));
            return (
              <li key={comm.key} className={`flex flex-col gap-2 rounded-md border p-3 ${comm.disabled ? "opacity-60" : ""}`}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`${base}/${comm.key}`} className="font-medium underline-offset-4 hover:underline">
                        {c.name}
                      </Link>
                      <Badge variant="outline">{c.channel === "email" ? "Email" : "Text"}</Badge>
                      <Badge variant={comm.source === "template" ? "secondary" : "default"}>{SOURCE_LABELS[comm.source]}</Badge>
                      {comm.disabled && <Badge variant="destructive">Off</Badge>}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {times == null
                        ? describeTiming(c)
                        : times.length === 0
                          ? "No date yet"
                          : times
                              .map((t) => `${instantLabel(t, tz)}${t.getTime() < now ? " (passed)" : ""}`)
                              .join(" · ")}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      To {describeRecipients(c, ctx.roleNames)}
                      {isInstantAnchor(c.anchor) ? "" : `: ${recipients.length} ${recipients.length === 1 ? "person" : "people"} now`} · From{" "}
                      {senderLabel(c.sender, ctx.defaultSender?.name ?? null)}
                    </p>
                  </div>
                  <Button asChild size="sm" variant="outline" className="shrink-0">
                    <Link href={`${base}/${comm.key}`}>{comm.source === "template" ? "Change for this retreat" : "Edit"}</Link>
                  </Button>
                </div>
                {!comm.disabled && issues.length > 0 && (
                  <ul className="flex flex-col gap-1 text-sm">
                    {issues.map((i) => (
                      <li key={i.message} className={i.level === "hold" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}>
                        {i.level === "hold" ? "⚠ " : ""}
                        {i.message}
                      </li>
                    ))}
                  </ul>
                )}
                {history.length > 0 && (
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">
                      Sent {count("sent")}
                      {count("held") > 0 && ` · held ${count("held")}`}
                      {count("failed") > 0 && ` · failed ${count("failed")}`}
                      {count("sending") > 0 && ` · sending ${count("sending")}`}
                    </summary>
                    <ul className="mt-2 flex flex-col gap-1">
                      {history.map((x) => (
                        <li key={x.id} className="flex flex-wrap gap-x-2">
                          <span className="font-medium">{nameOf(x)}</span>
                          <span className={x.status === "sent" ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}>
                            {STATUS_LABELS[x.status]}
                            {x.kind !== "scheduled" && ` (${x.kind === "manual" ? "sent by hand" : "caught up"})`}
                          </span>
                          <span className="text-muted-foreground">{instantLabel(new Date(x.sent_at ?? x.updated_at), tz)}</span>
                          {x.reason && <span className="text-muted-foreground">· {x.reason}</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="flex flex-wrap items-start gap-2">
                  <CommPreviewPanel eventId={eventId} commKey={comm.key} people={people} />
                  <RetreatCommActions
                    eventId={eventId}
                    templateId={comm.templateId}
                    commId={comm.commId}
                    source={comm.source}
                    disabled={comm.disabled}
                    name={c.name}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function RetreatCommunicationsPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RetreatCommsLoader params={params} />
      </Suspense>
    </div>
  );
}
