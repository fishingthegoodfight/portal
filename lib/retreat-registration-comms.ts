import { createAdminClient } from "@/lib/supabase/admin";
import { formatPhoneNumber } from "@/lib/phone";
import {
  COMM_TEMPLATE_COLUMNS,
  RETREAT_COMM_COLUMNS,
  resolveRetreatComms,
  type CommTemplateRow,
  type InstantAnchor,
  type RetreatCommRow,
} from "@/lib/retreat-comms";
import { loadRetreatCommContext, type CommPerson } from "@/lib/retreat-comm-data";
import { sendCommToPerson } from "@/lib/retreat-comm-scheduler";

/**
 * The messages that go the moment someone's registration is confirmed or
 * they join the waitlist: the communications counted from "confirmed" or
 * "waitlisted" (in the library, or this retreat's own), sent to that person
 * straight away and logged in retreat_comm_sends like any other.
 *
 * Says whether the caller should send the built-in email
 * (retreatRegistrationEmail) instead, so nobody goes without hearing:
 *   - automatic sending is off (as the pre-check emails do), or
 *   - there's no communication with this timing at all (none written yet), or
 *   - an email one was held (no sender, an empty field) or failed.
 * A communication that's switched off for this retreat, or archived, is a
 * choice: nothing is sent and the built-in one isn't either.
 *
 * Runs with the service role, after the caller's gated action. Never throws.
 */
export async function sendRegistrationComms(
  eventId: number,
  userId: string,
  anchor: InstantAnchor,
  roomRequested: boolean,
): Promise<{ builtIn: boolean }> {
  try {
    const admin = createAdminClient();
    const { data: settings } = await admin.from("retreat_settings").select("comm_sending_from").maybeSingle();
    if (!settings?.comm_sending_from) return { builtIn: true };

    const [{ data: templates, error: tError }, { data: rows, error: rError }, ctx] = await Promise.all([
      admin.from("retreat_comm_templates").select(COMM_TEMPLATE_COLUMNS),
      admin.from("retreat_comms").select(RETREAT_COMM_COLUMNS).eq("event_id", eventId),
      loadRetreatCommContext(admin, eventId),
    ]);
    if (tError || rError || !ctx) return { builtIn: true };
    const allTemplates = (templates ?? []) as CommTemplateRow[];
    const allRows = (rows ?? []) as RetreatCommRow[];
    const exists = allTemplates.some((t) => t.anchor === anchor) || allRows.some((r) => r.anchor === anchor);
    if (!exists) return { builtIn: true };

    const comms = resolveRetreatComms(allTemplates, allRows).filter((c) => c.content.anchor === anchor && !c.disabled);
    if (comms.length === 0) return { builtIn: false };

    const person = await personFor(admin, ctx.people, userId, roomRequested);
    if (!person) return { builtIn: true };

    let builtIn = false;
    for (const comm of comms) {
      const occurrenceAt = new Date().toISOString();
      const r = await sendCommToPerson(admin, ctx, comm, person, occurrenceAt, "scheduled", null);
      if (r.result === "held" || r.result === "failed") {
        console.error(`[registration-comms] ${comm.key} for event ${eventId}: ${r.result}: ${r.reason}`);
        if (comm.content.channel === "email") {
          builtIn = true;
          await admin
            .from("retreat_comm_sends")
            .update({ reason: `${r.reason ?? r.result}. The standard registration email went instead.`.slice(0, 500) })
            .eq("event_id", eventId)
            .eq("comm_key", comm.key)
            .eq("occurrence_at", occurrenceAt)
            .eq("user_id", userId);
        }
      }
    }
    return { builtIn };
  } catch (err) {
    console.error("[registration-comms] failed:", err instanceof Error ? err.message : err);
    return { builtIn: true };
  }
}

/** Them as the communications see them: from the retreat's people when
 * they're confirmed, otherwise (the waitlist) from their profile alone. */
async function personFor(
  admin: ReturnType<typeof createAdminClient>,
  people: CommPerson[],
  userId: string,
  roomRequested: boolean,
): Promise<CommPerson | null> {
  const known = people.find((p) => p.userId === userId);
  if (known) return { ...known, roomRequested: roomRequested && !known.ownRoom };
  const { data: p } = await admin
    .from("profiles")
    .select("first_name, last_name, email, phone, sms_consent, access_removed_at")
    .eq("id", userId)
    .maybeSingle();
  if (!p || p.access_removed_at) return null;
  return {
    userId,
    firstName: (p.first_name as string | null)?.trim() ?? "",
    lastName: (p.last_name as string | null)?.trim() ?? "",
    email: (p.email as string | null)?.trim() || null,
    phone: (p.phone as string | null)?.trim() ? formatPhoneNumber(p.phone as string) : null,
    smsConsent: Boolean(p.sms_consent),
    participant: false,
    volunteer: false,
    leadership: false,
    roleKeys: [],
    roleNames: [],
    precheck: null,
    balanceCents: null,
    ownRoom: false,
    roomRequested,
    registeredOn: null,
    joinedAt: null,
    shareContact: false,
  };
}
