import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { retreatGmailConfigured } from "@/lib/email/send";
import {
  COMM_TEMPLATE_COLUMNS,
  CONDITION_LABELS,
  describeRecipients,
  describeTiming,
  normalizeContent,
  senderLabel,
  sortByTiming,
  type CommTemplateRow,
} from "@/lib/retreat-comms";
import { loadDefaultSender } from "@/lib/retreat-comm-data";
import { CommSendingSwitch, DefaultSenderForm, TemplateRowActions } from "@/components/admin/retreat-comm-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const BASE = "/protected/admin/retreats/communications";

/** The library: the communications every retreat gets. Admins only. */
async function LibraryLoader() {
  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const [{ data, error }, { data: roleTypes }, { data: admins }, sender, { data: settings }] = await Promise.all([
    supabase.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS),
    supabase.from("volunteer_role_types").select("key, name").eq("for_retreats", true),
    supabase.from("profiles").select("id, first_name, last_name").eq("role", "admin").order("first_name"),
    loadDefaultSender(supabase),
    supabase.from("retreat_settings").select("comm_sending_from").maybeSingle(),
  ]);
  const sendingFrom = (settings?.comm_sending_from as string | null | undefined) ?? null;
  if (error) return <p className="text-sm text-red-500">Couldn&apos;t load communications: {error.message}</p>;

  const roleNames = new Map(((roleTypes ?? []) as { key: string; name: string }[]).map((r) => [r.key, r.name]));
  const templates = sortByTiming((data ?? []) as CommTemplateRow[], (t) => normalizeContent(t));
  const active = templates.filter((t) => t.active);
  const archived = templates.filter((t) => !t.active);
  const gmail = retreatGmailConfigured();

  const row = (t: CommTemplateRow) => {
    const c = normalizeContent(t);
    return (
      <li key={t.id} className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`${BASE}/${t.id}`} className="font-medium underline-offset-4 hover:underline">
              {c.name}
            </Link>
            <Badge variant="outline">{c.channel === "email" ? "Email" : "Text"}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">{describeTiming(c)}</p>
          <p className="text-sm text-muted-foreground">
            To {describeRecipients(c, roleNames)} · From {senderLabel(c.sender, sender?.name ?? null)}
          </p>
        </div>
        <div className="flex shrink-0 items-start gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href={`${BASE}/${t.id}`}>Edit</Link>
          </Button>
          <TemplateRowActions id={t.id} active={t.active} name={c.name} />
        </div>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/protected/admin/retreats" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← Retreats
        </Link>
        <h1 className="text-2xl font-bold">Retreat communications</h1>
        <p className="text-sm text-muted-foreground">
          The emails and texts every retreat sends, before and after. Each retreat can turn one off, change its own copy, or add
          one-offs, from that retreat&apos;s Communications page. Changing one here changes it for every retreat that hasn&apos;t
          made its own copy.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Automatic sending: {sendingFrom ? "on" : "off"}</CardTitle>
          <CardDescription>
            {sendingFrom
              ? `On since ${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Denver" }).format(new Date(sendingFrom))} (Mountain). Checked every 5 minutes. A message with a problem (an empty field, no sender) is held and you're emailed; once it's fixed it goes out, for up to 2 days after it was due. Each time a message goes out, you get one copy of it saying who it went to (not the registration emails).`
              : "Nothing goes out on its own yet. Until it's on, the pre-retreat check-in emails still come from the old daily job, and the registration emails (confirmed, waitlist) use their standard wording; once it's on, they come from the templates below."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <CommSendingSwitch on={Boolean(sendingFrom)} />
          <p className="text-xs text-muted-foreground">
            Texts go to people who&apos;ve agreed to texts; everyone else gets the same words by email. A reply to a text is passed on to whoever it was from.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Who they&apos;re from</CardTitle>
          <CardDescription>
            Messages are from the default sender unless they say they&apos;re from a role (the retreat&apos;s Therapist, say).
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <DefaultSenderForm
            admins={((admins ?? []) as { id: string; first_name: string | null; last_name: string | null }[]).map((a) => ({
              id: a.id,
              name: `${a.first_name ?? ""} ${a.last_name ?? ""}`.trim() || "(no name)",
            }))}
            current={sender?.userId ?? null}
          />
          <p className="text-sm text-muted-foreground">
            {gmail
              ? "Sending through your Google Workspace Gmail: from you by your own address, from anyone else by name on the shared address, with replies to them."
              : "The Gmail connection isn't set up yet, so test sends go through the app's usual sender. Set RETREAT_SMTP_USER, RETREAT_SMTP_PASS and RETREAT_ALIAS_EMAIL in Vercel to switch."}
          </p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Every retreat gets ({active.length})</h2>
        <Button asChild size="sm">
          <Link href={`${BASE}/new`}>New communication</Link>
        </Button>
      </div>
      {active.length === 0 ? (
        <p className="text-sm text-muted-foreground">None yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">{active.map(row)}</ul>
      )}

      {archived.length > 0 && (
        <>
          <h2 className="text-lg font-semibold">Archived ({archived.length})</h2>
          <p className="text-sm text-muted-foreground">Not sent, except at a retreat that has its own copy.</p>
          <ul className="flex flex-col gap-2">{archived.map(row)}</ul>
        </>
      )}

      <p className="text-xs text-muted-foreground">
        Conditions: {Object.values(CONDITION_LABELS).join("; ")}.
      </p>
    </div>
  );
}

export default function RetreatCommunicationsPage() {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <LibraryLoader />
      </Suspense>
    </div>
  );
}
