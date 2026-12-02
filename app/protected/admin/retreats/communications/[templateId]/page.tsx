import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { BLANK_CONTENT, COMM_TEMPLATE_COLUMNS, LEADERSHIP_ROLES, normalizeContent, type CommTemplateRow } from "@/lib/retreat-comms";
import { EXAMPLE_VALUES, type MergeValues } from "@/lib/retreat-comm-merge";
import { loadDefaultSender, senderFieldValues } from "@/lib/retreat-comm-data";
import { CommEditor } from "@/components/admin/retreat-comm-editor";

const BASE = "/protected/admin/retreats/communications";

/** Writing (or changing) a communication in the library. Admins only. */
async function TemplateEditorLoader({ params }: { params: Promise<{ templateId: string }> }) {
  const { templateId } = await params;
  const isNew = templateId === "new";
  const id = Number(templateId);
  if (!isNew && !Number.isInteger(id)) notFound();

  const supabase = await createClient();
  const gate = await requireAdmin(supabase);
  if ("error" in gate) notFound();

  const [{ data: template }, { data: roleTypes }, sender] = await Promise.all([
    isNew
      ? Promise.resolve({ data: null })
      : supabase.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS).eq("id", id).maybeSingle(),
    supabase.from("volunteer_role_types").select("key, name, sort_order").eq("for_retreats", true).order("sort_order"),
    loadDefaultSender(supabase),
  ]);
  if (!isNew && !template) notFound();

  const roles = ((roleTypes ?? []) as { key: string; name: string }[]).map((r) => ({ key: r.key, name: r.name }));
  const senderValues: Record<string, MergeValues> = {
    default: sender ? senderFieldValues(sender) : pick(EXAMPLE_VALUES, "sender"),
  };
  for (const role of LEADERSHIP_ROLES) {
    const first = EXAMPLE_VALUES[`${role.prefix}_first_name`];
    senderValues[role.key] = {
      sender_name: EXAMPLE_VALUES[`${role.prefix}_name`],
      sender_first_name: first,
      sender_phone: EXAMPLE_VALUES[`${role.prefix}_phone`],
      sender_email: EXAMPLE_VALUES[`${role.prefix}_email`],
      signature: [EXAMPLE_VALUES[`${role.prefix}_name`], "Fishing the Good Fight", EXAMPLE_VALUES[`${role.prefix}_phone`]].join("\n"),
    };
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={BASE} className="text-sm text-muted-foreground underline-offset-4 hover:underline">
          ← Retreat communications
        </Link>
        <h1 className="text-2xl font-bold">{isNew ? "New communication" : normalizeContent(template as CommTemplateRow).name}</h1>
        <p className="text-sm text-muted-foreground">
          {isNew
            ? "It goes to every retreat once saved."
            : "Changes reach every retreat that hasn't made its own copy, from its next send."}
        </p>
      </div>
      <CommEditor
        target={{ kind: "template", id: isNew ? null : id }}
        initial={isNew ? BLANK_CONTENT : normalizeContent(template as CommTemplateRow)}
        roles={roles}
        defaultSenderName={sender?.name ?? null}
        sampleValues={EXAMPLE_VALUES}
        senderValues={senderValues}
        sampleLabel="Filled in with made-up example values. A retreat's own page previews it with that retreat's real details."
        doneHref={BASE}
      />
    </div>
  );
}

function pick(values: Record<string, string>, prefix: string): MergeValues {
  return Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith(prefix) || k === "signature"));
}

export default function TemplateEditorPage({ params }: { params: Promise<{ templateId: string }> }) {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <TemplateEditorLoader params={params} />
      </Suspense>
    </div>
  );
}
