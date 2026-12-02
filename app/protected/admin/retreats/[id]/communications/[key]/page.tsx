import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import {
  BLANK_CONTENT,
  COMM_TEMPLATE_COLUMNS,
  RETREAT_COMM_COLUMNS,
  resolveRetreatComms,
  type CommTemplateRow,
  type RetreatCommRow,
} from "@/lib/retreat-comms";
import { EXAMPLE_VALUES, MERGE_GROUPS } from "@/lib/retreat-comm-merge";
import { loadRetreatCommContext, recipientsFor, senderChoices, valuesFor } from "@/lib/retreat-comm-data";
import { CommEditor } from "@/components/admin/retreat-comm-editor";

const PERSON_FIELDS = MERGE_GROUPS[0].fields.map((f) => f.key);

/** One retreat's own version of a communication, or a one-off. Admins only. */
async function RetreatCommEditorLoader({ params }: { params: Promise<{ id: string; key: string }> }) {
  const { id, key } = await params;
  const eventId = Number(id);
  if (!Number.isInteger(eventId)) notFound();
  const isNew = key === "new";
  if (!isNew && !/^[tc]\d+$/.test(key)) notFound();

  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const [{ data: templates }, { data: rows }, { data: roleTypes }, ctx] = await Promise.all([
    supabase.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS),
    supabase.from("retreat_comms").select(RETREAT_COMM_COLUMNS).eq("event_id", eventId),
    supabase.from("volunteer_role_types").select("key, name, sort_order").eq("for_retreats", true).order("sort_order"),
    loadRetreatCommContext(supabase, eventId),
  ]);
  if (!ctx) notFound();
  const comm = isNew
    ? null
    : resolveRetreatComms((templates ?? []) as CommTemplateRow[], (rows ?? []) as RetreatCommRow[]).find((c) => c.key === key);
  if (!isNew && !comm) notFound();

  const initial = comm?.content ?? BLANK_CONTENT;
  const someone = recipientsFor(initial, ctx)[0] ?? null;
  const values = valuesFor(ctx, someone, null);
  if (!someone) for (const f of PERSON_FIELDS) values[f] = EXAMPLE_VALUES[f];
  const back = `/protected/admin/retreats/${eventId}/communications`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={back} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← {ctx.retreat.name}: communications
        </Link>
        <h1 className="text-2xl font-bold">{isNew ? "New one-off" : initial.name}</h1>
        <p className="text-sm text-muted-foreground">
          {isNew
            ? "Sent at this retreat only."
            : comm?.source === "template"
              ? "Saving makes this retreat's own copy. Later changes to the library's version won't reach it, unless you reset it to the template."
              : comm?.source === "customized"
                ? "This retreat's own copy of a library communication."
                : "Sent at this retreat only."}
        </p>
      </div>
      <CommEditor
        target={{ kind: "retreat", eventId, templateId: comm?.templateId ?? null, commId: comm?.source === "one-off" ? comm.commId : null }}
        initial={initial}
        roles={((roleTypes ?? []) as { key: string; name: string }[]).map((r) => ({ key: r.key, name: r.name }))}
        defaultSenderName={ctx.defaultSender?.name ?? null}
        sampleValues={values}
        senderValues={senderChoices(ctx)}
        sampleLabel={
          someone
            ? `Filled in with this retreat's details, as ${someone.firstName || "the first recipient"} would get it.`
            : "Filled in with this retreat's details; the person's own fields are made-up examples (nobody it goes to yet)."
        }
        doneHref={back}
      />
    </div>
  );
}

export default function RetreatCommEditorPage({ params }: { params: Promise<{ id: string; key: string }> }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <RetreatCommEditorLoader params={params} />
      </Suspense>
    </div>
  );
}
