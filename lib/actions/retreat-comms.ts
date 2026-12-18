"use server";

import { createClient } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin/require-admin";
import { sendRetreatCommEmail } from "@/lib/email/send";
import {
  COMM_TEMPLATE_COLUMNS,
  fixInstant,
  RETREAT_COMM_COLUMNS,
  resolveRetreatComms,
  validateCommContent,
  type CommContent,
  type CommTemplateRow,
  type RetreatCommRow,
} from "@/lib/retreat-comms";
import { loadRetreatCommContext, renderComm, senderFor, valuesFor, type RenderedComm } from "@/lib/retreat-comm-data";
import { fieldLabel } from "@/lib/retreat-comm-merge";
import { sendCommToPerson } from "@/lib/retreat-comm-scheduler";
import { createAdminClient } from "@/lib/supabase/admin";
import { toE164 } from "@/lib/phone";
import { sendSms } from "@/lib/twilio";

/**
 * Writing and planning retreat communications. Admins only (RLS on both
 * tables says the same). The test send goes to the admin doing it; "send
 * now" goes to the person, logged like any other send.
 */

export type CommActionResult<T = null> = { ok: true; data: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function gate(): Promise<{ supabase: Supabase; userId: string; email: string } | { error: string }> {
  const supabase = await createClient();
  const g = await requireAdmin(supabase);
  if ("error" in g) return { error: g.error };
  return { supabase, userId: g.actor.userId, email: g.actor.email };
}

async function retreatRoleKeys(supabase: Supabase): Promise<Set<string>> {
  const { data } = await supabase.from("volunteer_role_types").select("key").eq("for_retreats", true);
  return new Set(((data ?? []) as { key: string }[]).map((r) => r.key));
}

/** The content as the database stores it. */
function contentRow(c: CommContent) {
  return {
    name: c.name.trim(),
    channel: c.channel,
    audiences: c.audiences,
    role_keys: c.role_keys,
    condition: c.condition,
    anchor: c.anchor,
    direction: c.direction,
    offset_days: c.offset_days,
    send_time: c.send_time,
    offset_minutes: c.offset_minutes,
    repeat_every_days: c.repeat_every_days,
    repeat_until_days: c.repeat_until_days,
    catch_up: c.catch_up,
    sender: c.sender,
    subject: c.channel === "text" ? "" : c.subject.trim(),
    body: c.body.replace(/\r\n/g, "\n").trim(),
  };
}

// ---- The library --------------------------------------------------------------------------------

export async function saveCommTemplateAction(id: number | null, edited: CommContent): Promise<CommActionResult<{ id: number }>> {
  const content = fixInstant(edited);
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const problem = validateCommContent(content, await retreatRoleKeys(g.supabase));
  if (problem) return fail(problem);
  const row = contentRow(content);
  const { data, error } = id
    ? await g.supabase.from("retreat_comm_templates").update(row).eq("id", id).select("id").maybeSingle()
    : await g.supabase.from("retreat_comm_templates").insert(row).select("id").maybeSingle();
  if (error) return fail(`Couldn't save: ${error.message}`);
  if (!data) return fail("That communication wasn't found");
  return { ok: true, data: { id: data.id as number } };
}

/** Archive (stops it at every retreat that hasn't its own copy) or bring back. */
export async function setCommTemplateActiveAction(id: number, active: boolean): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const { error } = await g.supabase.from("retreat_comm_templates").update({ active }).eq("id", id);
  if (error) return fail(`Couldn't save: ${error.message}`);
  return { ok: true, data: null };
}

/** Deletes it from the library. A retreat's own customized copy is kept,
 * as a one-off of that retreat's. */
export async function deleteCommTemplateAction(id: number): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const { error: keepError } = await g.supabase
    .from("retreat_comms")
    .update({ template_id: null })
    .eq("template_id", id)
    .eq("customized", true);
  if (keepError) return fail(`Couldn't keep the retreats' own copies: ${keepError.message}`);
  const { error } = await g.supabase.from("retreat_comm_templates").delete().eq("id", id);
  if (error) return fail(`Couldn't delete: ${error.message}`);
  return { ok: true, data: null };
}

export async function saveDefaultSenderAction(userId: string | null): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  if (userId) {
    const { data } = await g.supabase.from("profiles").select("id, role").eq("id", userId).maybeSingle();
    if (!data || data.role !== "admin") return fail("The default sender has to be an admin");
  }
  const { error } = await g.supabase.from("retreat_settings").update({ comm_default_sender_id: userId }).eq("id", true);
  if (error) return fail(`Couldn't save: ${error.message}`);
  return { ok: true, data: null };
}

// ---- One retreat ---------------------------------------------------------------------------------

/** Saves this retreat's own version of a template (templateId), changes a
 * one-off (commId), or adds a one-off (neither). */
export async function saveRetreatCommAction(
  eventId: number,
  target: { templateId: number | null; commId: number | null },
  edited: CommContent,
): Promise<CommActionResult<{ key: string }>> {
  const content = fixInstant(edited);
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const problem = validateCommContent(content, await retreatRoleKeys(g.supabase));
  if (problem) return fail(problem);
  const row = { ...contentRow(content), customized: true };

  if (target.templateId != null) {
    const { error } = await g.supabase
      .from("retreat_comms")
      .upsert({ event_id: eventId, template_id: target.templateId, ...row }, { onConflict: "event_id,template_id" });
    if (error) return fail(`Couldn't save: ${error.message}`);
    return { ok: true, data: { key: `t${target.templateId}` } };
  }
  if (target.commId != null) {
    const { data, error } = await g.supabase
      .from("retreat_comms")
      .update(row)
      .eq("id", target.commId)
      .eq("event_id", eventId)
      .is("template_id", null)
      .select("id")
      .maybeSingle();
    if (error) return fail(`Couldn't save: ${error.message}`);
    if (!data) return fail("That communication wasn't found");
    return { ok: true, data: { key: `c${target.commId}` } };
  }
  const { data, error } = await g.supabase
    .from("retreat_comms")
    .insert({ event_id: eventId, template_id: null, ...row })
    .select("id")
    .maybeSingle();
  if (error || !data) return fail(`Couldn't save: ${error?.message ?? "nothing came back"}`);
  return { ok: true, data: { key: `c${data.id}` } };
}

/** Back to the library's version (and on, if it was off). */
export async function resetRetreatCommAction(eventId: number, templateId: number): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const { error } = await g.supabase.from("retreat_comms").delete().eq("event_id", eventId).eq("template_id", templateId);
  if (error) return fail(`Couldn't reset: ${error.message}`);
  return { ok: true, data: null };
}

/** Off (or back on) for this retreat only. */
export async function setRetreatCommDisabledAction(
  eventId: number,
  target: { templateId: number | null; commId: number | null },
  disabled: boolean,
): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  if (target.templateId != null) {
    const { data: existing } = await g.supabase
      .from("retreat_comms")
      .select("id, customized")
      .eq("event_id", eventId)
      .eq("template_id", target.templateId)
      .maybeSingle();
    if (existing) {
      // Back on and not customized: the row has nothing left to say.
      const { error } =
        !disabled && !existing.customized
          ? await g.supabase.from("retreat_comms").delete().eq("id", existing.id)
          : await g.supabase.from("retreat_comms").update({ disabled }).eq("id", existing.id);
      if (error) return fail(`Couldn't save: ${error.message}`);
    } else if (disabled) {
      const { error } = await g.supabase
        .from("retreat_comms")
        .insert({ event_id: eventId, template_id: target.templateId, disabled: true, customized: false });
      if (error) return fail(`Couldn't save: ${error.message}`);
    }
    return { ok: true, data: null };
  }
  if (target.commId == null) return fail("Nothing to change");
  const { error } = await g.supabase.from("retreat_comms").update({ disabled }).eq("id", target.commId).eq("event_id", eventId);
  if (error) return fail(`Couldn't save: ${error.message}`);
  return { ok: true, data: null };
}

export async function deleteRetreatOneOffAction(eventId: number, commId: number): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const { error } = await g.supabase.from("retreat_comms").delete().eq("id", commId).eq("event_id", eventId).is("template_id", null);
  if (error) return fail(`Couldn't delete: ${error.message}`);
  return { ok: true, data: null };
}

// ---- Preview and test ------------------------------------------------------------------------------

async function loadForPreview(supabase: Supabase, eventId: number, key: string) {
  const [{ data: templates }, { data: rows }, ctx] = await Promise.all([
    supabase.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS),
    supabase.from("retreat_comms").select(RETREAT_COMM_COLUMNS).eq("event_id", eventId),
    loadRetreatCommContext(supabase, eventId),
  ]);
  if (!ctx) return null;
  const comm = resolveRetreatComms((templates ?? []) as CommTemplateRow[], (rows ?? []) as RetreatCommRow[]).find(
    (c) => c.key === key,
  );
  return comm ? { comm, ctx } : null;
}

export type CommPreview = RenderedComm & { to: string; from: string; missingLabels: string[] };

/** The communication exactly as one person would get it. */
export async function previewRetreatCommAction(eventId: number, key: string, userId: string): Promise<CommActionResult<CommPreview>> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const loaded = await loadForPreview(g.supabase, eventId, key);
  if (!loaded) return fail("That communication wasn't found");
  const person = loaded.ctx.people.find((p) => p.userId === userId);
  if (!person) return fail("That person isn't at this retreat");
  const sender = senderFor(loaded.comm.content, loaded.ctx);
  const out = renderComm(loaded.comm.content, valuesFor(loaded.ctx, person, sender));
  return {
    ok: true,
    data: {
      ...out,
      to: `${person.firstName} ${person.lastName}`.trim() + (person.email ? ` <${person.email}>` : ""),
      from: sender ? sender.name : "(nobody: the sender isn't set)",
      missingLabels: out.missing.map(fieldLabel),
    },
  };
}

/** Sends it to the admin doing this, filled in as one person would get it.
 * A text comes as an email too, for now. */
export async function sendTestRetreatCommAction(eventId: number, key: string, userId: string): Promise<CommActionResult<{ notice: string }>> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  if (!g.email) return fail("Your account has no email address to send the test to");
  const loaded = await loadForPreview(g.supabase, eventId, key);
  if (!loaded) return fail("That communication wasn't found");
  const person = loaded.ctx.people.find((p) => p.userId === userId);
  if (!person) return fail("That person isn't at this retreat");
  const sender = senderFor(loaded.comm.content, loaded.ctx);
  if (!sender) return fail("It has no sender at this retreat yet, so it can't be tested");
  const content = loaded.comm.content;
  const out = renderComm(content, valuesFor(loaded.ctx, person, sender));
  const isText = content.channel === "text";
  if (isText) {
    // A real text to the admin's own phone, when they've agreed to texts.
    const { data: me } = await g.supabase.from("profiles").select("phone, sms_consent").eq("id", g.userId).maybeSingle();
    if (me?.sms_consent && toE164(me.phone as string | null)) {
      const sms = await sendSms({ userId: g.userId, body: `[Test] ${out.text}`, senderId: g.userId });
      if (!sms.ok) return fail(`Couldn't text you: ${sms.error}`);
      const gaps = out.missing.length ? ` It has empty fields: ${out.missing.map(fieldLabel).join(", ")}.` : "";
      return { ok: true, data: { notice: `Texted to your phone, filled in for ${person.firstName || "them"}.${gaps}` } };
    }
  }
  const subject = `[Test] ${isText ? `Text: ${content.name}` : out.subject}`;
  try {
    const { via } = await sendRetreatCommEmail({
      to: g.email,
      senderName: sender.name || "Fishing the Good Fight",
      senderEmail: sender.email,
      subject,
      html: out.html ?? `<!doctype html><html><body><pre style="font-family:inherit;white-space:pre-wrap;">${out.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre></body></html>`,
      text: out.text,
    });
    const gaps = out.missing.length ? ` It has empty fields: ${out.missing.map(fieldLabel).join(", ")}.` : "";
    return {
      ok: true,
      data: {
        notice:
          `Sent to ${g.email}, filled in for ${person.firstName || "them"}.` +
          (via === "app" ? " (Through the app's usual sender: the Gmail connection isn't set up yet.)" : "") +
          gaps,
      },
    };
  } catch (err) {
    return fail(`Couldn't send: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---- Sending -------------------------------------------------------------------------------------

/** Automatic sending on (from now: nothing scheduled earlier goes) or off. */
export async function setCommSendingAction(on: boolean): Promise<CommActionResult> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const { error } = await g.supabase
    .from("retreat_settings")
    .update({ comm_sending_from: on ? new Date().toISOString() : null })
    .eq("id", true);
  if (error) return fail(`Couldn't save: ${error.message}`);
  return { ok: true, data: null };
}

/** Sends it to one person right now, outside the schedule (logged as a resend). */
export async function sendCommNowAction(eventId: number, key: string, userId: string): Promise<CommActionResult<{ notice: string }>> {
  const g = await gate();
  if ("error" in g) return fail(g.error);
  const loaded = await loadForPreview(g.supabase, eventId, key);
  if (!loaded) return fail("That communication wasn't found");
  const person = loaded.ctx.people.find((p) => p.userId === userId);
  if (!person) return fail("That person isn't at this retreat");
  const r = await sendCommToPerson(createAdminClient(), loaded.ctx, loaded.comm, person, new Date().toISOString(), "manual", null);
  const name = person.firstName || "them";
  if (r.result === "sent") return { ok: true, data: { notice: `Sent to ${name}.` } };
  if (r.result === "held") return fail(`Not sent: ${r.reason}.`);
  if (r.result === "failed") return fail(`Couldn't send: ${r.reason}`);
  return fail("It's already being sent");
}
