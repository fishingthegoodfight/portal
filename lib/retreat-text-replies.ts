import type { SupabaseClient } from "@supabase/supabase-js";

import { sendRetreatEmail } from "@/lib/email/send";
import { escapeHtml, wrapHtml } from "@/lib/email/templates";
import { formatPhoneNumber, toE164 } from "@/lib/phone";
import { maskPhone, sendSms } from "@/lib/twilio";

/**
 * A text to FTGF's number that isn't STOP/START: if it's a reply to a
 * retreat text sent to that person in the last REPLY_DAYS, it's passed on
 * to whoever that text was from, by text if they've agreed to texts, else
 * by email, with the person's own number so they can answer directly.
 * Nothing is stored: the reply is only forwarded.
 */

const REPLY_DAYS = 14;
const MAX_FORWARD = 1200;

export async function forwardRetreatTextReply(
  admin: SupabaseClient,
  { from, body, mediaCount }: { from: string; body: string; mediaCount: number },
): Promise<void> {
  const digits = from.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return;
  const forms = [formatPhoneNumber(digits), digits, `1${digits}`, `+1${digits}`];
  const { data: people } = await admin.from("profiles").select("id, first_name, last_name").in("phone", forms);
  const ids = ((people ?? []) as { id: string }[]).map((p) => p.id);
  if (ids.length === 0) return;

  const since = new Date(Date.now() - REPLY_DAYS * 86_400_000).toISOString();
  const { data: sent } = await admin
    .from("retreat_comm_sends")
    .select("event_id, user_id, sender_user_id, comm_name")
    .in("user_id", ids)
    .eq("via", "text")
    .eq("status", "sent")
    .gte("sent_at", since)
    .not("sender_user_id", "is", null)
    .order("sent_at", { ascending: false })
    .limit(1);
  const last = (sent ?? [])[0] as { event_id: number; user_id: string; sender_user_id: string; comm_name: string } | undefined;
  if (!last) return;

  const [{ data: sender }, { data: retreat }] = await Promise.all([
    admin
      .from("profiles")
      .select("id, first_name, email, phone, sms_consent, access_removed_at")
      .eq("id", last.sender_user_id)
      .maybeSingle(),
    admin.from("events").select("name").eq("id", last.event_id).maybeSingle(),
  ]);
  if (!sender || sender.access_removed_at) return;

  const person = ((people ?? []) as { id: string; first_name: string | null; last_name: string | null }[]).find((p) => p.id === last.user_id);
  const name = `${person?.first_name ?? ""} ${person?.last_name ?? ""}`.trim() || "Someone";
  const retreatName = (retreat?.name as string | undefined) ?? "the retreat";
  const phone = formatPhoneNumber(digits);
  const text = body.trim().length > MAX_FORWARD ? `${body.trim().slice(0, MAX_FORWARD)}…` : body.trim();
  const media = mediaCount > 0 ? ` (They also sent ${mediaCount === 1 ? "a picture" : `${mediaCount} pictures`}, which can't be passed on.)` : "";

  if (sender.sms_consent && toE164(sender.phone as string | null)) {
    const forward = `${name} replied to your ${retreatName} text:\n"${text}"${media}\nText them back at ${phone} (not this number).`;
    const r = await sendSms({ userId: sender.id as string, body: forward, senderId: null });
    if (r.ok) {
      console.log(`[retreat-replies] reply from ${maskPhone(digits)} forwarded by text`);
      return;
    }
    console.error(`[retreat-replies] text forward failed, trying email: ${r.error}`);
  }
  const email = (sender.email as string | null)?.trim();
  if (!email) {
    console.error(`[retreat-replies] reply from ${maskPhone(digits)} couldn't be forwarded: the sender has no consent to texts and no email`);
    return;
  }
  const intro = `${name} replied to your ${retreatName} text (“${last.comm_name}”):`;
  const after = `${media ? `${media.trim()} ` : ""}Text them back at ${phone}. Replying to this email doesn't reach them.`;
  await sendRetreatEmail(email, {
    subject: `Text reply from ${name}`,
    html: wrapHtml(
      [
        `<p style="margin:0 0 12px;">${escapeHtml(intro)}</p>`,
        `<p style="margin:0 0 12px;padding-left:12px;border-left:3px solid #d6d3d1;white-space:pre-wrap;">${escapeHtml(text)}</p>`,
        `<p style="margin:0;">${escapeHtml(after)}</p>`,
      ].join("\n"),
    ),
    text: `${intro}\n\n"${text}"\n\n${after}`,
  });
  console.log(`[retreat-replies] reply from ${maskPhone(digits)} forwarded by email`);
}
