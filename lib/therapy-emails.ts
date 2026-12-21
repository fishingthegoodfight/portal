import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";
import { sendSupportRequestStatusEmail, sendTherapyNoticeEmail } from "@/lib/email/send";
import { SUPPORT_REQUEST_SUBJECT, type SupportRequestEmailStatus } from "@/lib/email/templates";
import { CONTACT_EMAIL } from "@/lib/contact";
import {
  formatCents,
  FTGF_MAX_CENTS,
  PAYMENTS_PER_APPROVAL,
  SESSION_FEE_CENTS,
  SESSIONS_PER_APPROVAL,
  SESSIONS_PER_PAYMENT,
  formatPlainDate,
  shortName,
} from "@/lib/therapy-support";
import { THERAPIST_HOME, THERAPIST_JOIN } from "@/lib/therapist-directory";

/**
 * The therapy programs' emails. Who to write to is looked up with the
 * service role through functions only it can call (therapy_notice_targets
 * and friends, the 2026-12-16 entry in schema-changes.sql), so a member,
 * therapist or verifier never gets anyone else's email address back in
 * their own session. Every send here is best-effort: it's logged and never
 * undoes what was saved.
 *
 * Members' emails stay discreet: the subject is the usual "Your FTGF
 * support request" and nothing about therapy is in the preview.
 */

type Targets = {
  request_id: number;
  status: string;
  program: "scholarship" | "partner";
  is_renewal: boolean;
  member_email: string | null;
  member_first_name: string | null;
  member_name: string;
  therapist_name: string | null;
  therapist_email: string | null;
  therapist_first_name: string | null;
  contribution_cents: number | null;
  ftgf_cents: number | null;
  sessions_approved: number | null;
};

type TherapistTarget = {
  name: string;
  email: string | null;
  first_name: string | null;
  status: string;
  note: string | null;
  accepts_scholarship: boolean;
};

const SUPPORT_PATH = "/protected/support";
const THERAPY_ADMIN = "/protected/admin/therapy";
const VERIFY_ADMIN = "/protected/admin/therapists";

function admin(): SupabaseClient | null {
  try {
    return createAdminClient();
  } catch (err) {
    console.error("[therapy emails] no admin client:", err instanceof Error ? err.message : err);
    return null;
  }
}

async function targets(db: SupabaseClient, requestId: number): Promise<Targets | null> {
  const { data, error } = await db.rpc("therapy_notice_targets", { p_request_id: requestId });
  if (error) console.error(`[therapy emails] targets ${requestId}: ${error.message}`);
  return (data ?? null) as Targets | null;
}

async function therapistTarget(db: SupabaseClient, therapistId: number): Promise<TherapistTarget | null> {
  const { data, error } = await db.rpc("therapy_therapist_notice_target", { p_therapist_id: therapistId });
  if (error) console.error(`[therapy emails] therapist ${therapistId}: ${error.message}`);
  return (data ?? null) as TherapistTarget | null;
}

async function staff(db: SupabaseClient, kind: "manager" | "verifier"): Promise<string[]> {
  const { data, error } = await db.rpc("therapy_staff_emails", { p_kind: kind });
  if (error) console.error(`[therapy emails] ${kind} emails: ${error.message}`);
  return (data ?? []) as string[];
}

async function send(what: string, params: Parameters<typeof sendTherapyNoticeEmail>[0]): Promise<boolean> {
  try {
    await sendTherapyNoticeEmail(params);
    return true;
  } catch (err) {
    console.error(`[therapy emails] ${what}:`, err instanceof Error ? err.message : err);
    return false;
  }
}


/** The scholarship in a few lines, for invites. */
export const SCHOLARSHIP_SUMMARY = [
  `The FTGF scholarship helps the men in our program pay for counseling. The session fee is ${formatCents(SESSION_FEE_CENTS)}, which you accept as payment in full. Your client pays you his share directly (at least $20, more if he's able), and FTGF pays you the rest, up to ${formatCents(FTGF_MAX_CENTS)} a session.`,
  `Each approval covers up to ${SESSIONS_PER_APPROVAL} sessions. You log sessions in our portal, and FTGF pays you once every ${SESSIONS_PER_PAYMENT} sessions (at most ${PAYMENTS_PER_APPROVAL} payments an approval).`,
];

// ---- Invites ----------------------------------------------------------------------------------

/** An invite to onboard: from a member ("Mike M."), or from FTGF. */
export async function emailTherapistInvite(params: {
  to: string;
  therapistName: string;
  fromName: string | null;
  token: string;
}): Promise<boolean> {
  const from = params.fromName;
  return send("invite", {
    to: params.to,
    recipientName: params.therapistName,
    subject: from
      ? `${from} asked you to join Fishing the Good Fight's therapist network`
      : "An invitation to join Fishing the Good Fight's therapist network",
    paragraphs: [
      from
        ? `${from} is part of Fishing the Good Fight, a nonprofit that helps men through fly fishing and community. He'd like FTGF to help pay for his sessions with you, and for that you need to join our therapist network. It takes about 15 minutes.`
        : "Fishing the Good Fight is a nonprofit that helps men through fly fishing and community. We'd like to invite you to join our therapist network: a directory our members can browse, and, if you choose, our scholarship program. It takes about 15 minutes.",
      ...SCHOLARSHIP_SUMMARY,
      "You'll create a portal account (or sign in), then fill in your profile. We verify your license before anything goes ahead. Being listed in the directory is up to you. For the scholarship, have a signed W-9 ready to upload (a PDF or a photo).",
    ],
    buttonLabel: "Join the network",
    path: `${THERAPIST_JOIN}?invite=${params.token}`,
  });
}

// ---- Requests moving along -----------------------------------------------------------------

/** After requests moved on because their therapist became ready: each
 * member is told to fill in his part, or (a renewal) his therapist is
 * asked to confirm. */
export async function notifyAdvanced(requestIds: number[]): Promise<void> {
  if (requestIds.length === 0) return;
  const db = admin();
  if (!db) return;
  for (const id of requestIds) {
    const t = await targets(db, id);
    if (!t) continue;
    if (t.status === "member_details" && t.member_email) {
      await send(`member details ${id}`, {
        to: t.member_email,
        recipientName: t.member_first_name,
        subject: SUPPORT_REQUEST_SUBJECT,
        paragraphs: [
          `${t.therapist_name ?? "Your therapist"} is all set up with us. The next step is yours: a few quick questions about what you can put toward each session.`,
        ],
        buttonLabel: "Finish your request",
        path: SUPPORT_PATH,
      });
    } else if (t.status === "therapist_review") {
      await emailTherapistToConfirm(t);
    }
  }
}

async function emailTherapistToConfirm(t: Targets): Promise<boolean> {
  if (!t.therapist_email || t.status !== "therapist_review") return false;
  const contribution = t.contribution_cents ?? 0;
  return send(`confirm client ${t.request_id}`, {
    to: t.therapist_email,
    recipientName: t.therapist_first_name ?? t.therapist_name,
    subject: `Please confirm a new FTGF scholarship client`,
    paragraphs: [
      `${shortName(t.member_name)} has asked FTGF to help pay for his sessions with you${t.is_renewal ? " again" : ""}.`,
      `He'll pay you ${formatCents(contribution)} a session. For a self-pay session, bill FTGF ${formatCents(t.ftgf_cents ?? 0)} (it can be less for insurance sessions: the portal works it out when you log each one).`,
      "Please confirm he's your client and that you'll see him on these terms. Then we'll review his request and let you both know.",
    ],
    buttonLabel: "Confirm in the portal",
    path: THERAPIST_HOME,
  });
}

/** He finished his part: his therapist confirms next. */
export async function notifyTherapistToConfirm(requestId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await targets(db, requestId);
  return t ? emailTherapistToConfirm(t) : false;
}

/** The usual status email to him, for a change made by someone who may
 * not see his address (his therapist logging the last session). */
export async function notifyMemberStatus(requestId: number, status: SupportRequestEmailStatus): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await targets(db, requestId);
  if (!t?.member_email) return false;
  try {
    await sendSupportRequestStatusEmail({ toEmail: t.member_email, recipientName: t.member_first_name, status });
    return true;
  } catch (err) {
    console.error(`[therapy emails] status ${requestId}:`, err instanceof Error ? err.message : err);
    return false;
  }
}

/** The therapist confirmed: it's ready for FTGF's review. No names in
 * the email. */
export async function notifyManagersSubmitted(requestId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const to = await staff(db, "manager");
  if (to.length === 0) return false;
  return send(`managers ${requestId}`, {
    to,
    recipientName: null,
    subject: "A Therapy Support request is ready for review",
    paragraphs: ["A scholarship request is ready for review: the therapist has confirmed the client."],
    buttonLabel: "Open it",
    path: `${THERAPY_ADMIN}/${requestId}`,
  });
}

/** The therapist couldn't take him on. */
export async function notifyMemberTherapistDeclined(requestId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await targets(db, requestId);
  if (!t?.member_email) return false;
  return send(`therapist declined ${requestId}`, {
    to: t.member_email,
    recipientName: t.member_first_name,
    subject: SUPPORT_REQUEST_SUBJECT,
    paragraphs: [
      `${t.therapist_name ?? "Your therapist"} wasn't able to take this on through FTGF, so this request has closed.`,
      "You can start a new one any time with another therapist, and we're happy to help you find someone.",
    ],
    buttonLabel: "See your Support page",
    path: SUPPORT_PATH,
  });
}

/** Approved: his therapist hears the split and how payment works. (He
 * gets the usual status email.) */
export async function notifyTherapistApproved(requestId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await targets(db, requestId);
  if (!t?.therapist_email || t.program !== "scholarship") return false;
  return send(`therapist approved ${requestId}`, {
    to: t.therapist_email,
    recipientName: t.therapist_first_name ?? t.therapist_name,
    subject: `FTGF scholarship approved for ${shortName(t.member_name)}`,
    paragraphs: [
      `${shortName(t.member_name)}'s scholarship is approved for ${t.sessions_approved ?? SESSIONS_PER_APPROVAL} sessions, starting today. Sessions before today aren't covered.`,
      `He pays you ${formatCents(t.contribution_cents ?? 0)} a session. FTGF pays ${formatCents(t.ftgf_cents ?? 0)} for a self-pay session, and for an insurance session what he owed minus his share, up to ${formatCents(FTGF_MAX_CENTS)}.`,
      `Log each session in the portal (and no-shows, which FTGF doesn't pay). Please log each month's sessions by the 5th of the next month. FTGF pays you once every ${SESSIONS_PER_PAYMENT} sessions.`,
    ],
    buttonLabel: "Log sessions",
    path: THERAPIST_HOME,
  });
}

// ---- Therapists ---------------------------------------------------------------------------

/** A new or changed profile is waiting for verification. */
export async function notifyVerifiersSubmitted(therapistId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const to = await staff(db, "verifier");
  const t = await therapistTarget(db, therapistId);
  if (to.length === 0 || !t) return false;
  return send(`verifiers ${therapistId}`, {
    to,
    recipientName: null,
    subject: `Therapist to verify: ${t.name}`,
    paragraphs: [`${t.name} has sent in their therapist profile. Please check their license before they're listed or see FTGF clients.`],
    buttonLabel: "Verify",
    path: `${VERIFY_ADMIN}/${therapistId}`,
  });
}

/** Their profile was received and is waiting to be verified. */
export async function notifyTherapistReceived(therapistId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await therapistTarget(db, therapistId);
  if (!t?.email) return false;
  return send(`received ${therapistId}`, {
    to: t.email,
    recipientName: t.first_name ?? t.name,
    subject: "We've received your FTGF therapist profile",
    paragraphs: [
      "Thank you for joining. We'll verify your license and let you know, usually within a few days.",
    ],
    buttonLabel: "See your profile",
    path: THERAPIST_HOME,
  });
}

/** A manager marked their W-9 as not usable (unsigned, wrong name...):
 * they upload a new one before taking new FTGF clients. */
export async function notifyTherapistW9Needed(therapistId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await therapistTarget(db, therapistId);
  if (!t?.email) return false;
  return send(`w9 needed ${therapistId}`, {
    to: t.email,
    recipientName: t.first_name ?? t.name,
    subject: "Please upload a new W-9 for FTGF",
    paragraphs: [
      "We weren't able to use the W-9 you uploaded (for example, it wasn't signed and dated, or the name didn't match). Please upload a new one on your therapist page.",
      "Until then, new FTGF scholarship clients can't choose you. Clients you're already seeing aren't affected.",
      `Questions? Write to us at ${CONTACT_EMAIL}.`,
    ],
    buttonLabel: "Upload a W-9",
    path: THERAPIST_HOME,
  });
}

/** Verified, or sent back with a note. */
export async function notifyTherapistDecision(therapistId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await therapistTarget(db, therapistId);
  if (!t?.email) return false;
  if (t.status === "verified") {
    return send(`verified ${therapistId}`, {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "You're verified with FTGF",
      paragraphs: [
        "Your license is verified. If you chose to be listed, FTGF members can now find you in our directory.",
        ...(t.accepts_scholarship
          ? ["When a member asks FTGF to help with his sessions with you, we'll email you to confirm him as your client."]
          : []),
      ],
      buttonLabel: "See your profile",
      path: THERAPIST_HOME,
    });
  }
  if (t.status === "needs_changes") {
    return send(`needs changes ${therapistId}`, {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your FTGF therapist profile needs a change",
      paragraphs: ["Thanks for sending in your profile. Before we can verify it, please take a look at this:", t.note ?? ""],
      buttonLabel: "Update your profile",
      path: `${THERAPIST_HOME}/profile`,
    });
  }
  return false;
}

// ---- His release ----------------------------------------------------------------------------

/** He withdrew his release: his therapist stops sharing (logging) his
 * sessions, and the managers know. No reason is asked or given. */
export async function notifyReleaseWithdrawn(requestId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await targets(db, requestId);
  if (!t) return false;
  let ok = true;
  if (t.therapist_email) {
    ok =
      (await send(`release withdrawn ${requestId}`, {
        to: t.therapist_email,
        recipientName: t.therapist_first_name ?? t.therapist_name,
        subject: "An FTGF client has withdrawn his release",
        paragraphs: [
          `${shortName(t.member_name)} has withdrawn the release that let you confirm his sessions to FTGF. Please don't share anything about him with FTGF from now on, and sessions can't be logged in the portal, unless he signs it again.`,
          "This is only about FTGF's help with payment: whether you keep seeing him is between you and him.",
        ],
        buttonLabel: "See your clients",
        path: THERAPIST_HOME,
      })) && ok;
  }
  const managers = await staff(db, "manager");
  if (managers.length > 0) {
    ok =
      (await send(`release withdrawn managers ${requestId}`, {
        to: managers,
        recipientName: null,
        subject: "A Therapy Support release was withdrawn",
        paragraphs: [
          "A member withdrew the release on his scholarship approval. His therapist can't log sessions until he signs it again, so FTGF can't pay for sessions after today without it.",
        ],
        buttonLabel: "Open it",
        path: `${THERAPY_ADMIN}/${requestId}`,
      })) && ok;
  }
  return ok;
}

/** He signed his release again: his therapist can log sessions again. */
export async function notifyReleaseResigned(requestId: number): Promise<boolean> {
  const db = admin();
  if (!db) return false;
  const t = await targets(db, requestId);
  if (!t?.therapist_email || t.status !== "approved") return false;
  return send(`release signed ${requestId}`, {
    to: t.therapist_email,
    recipientName: t.therapist_first_name ?? t.therapist_name,
    subject: "An FTGF client signed his release again",
    paragraphs: [
      `${shortName(t.member_name)} has signed FTGF's release again, so you can log his sessions in the portal again (any from the last 60 days).`,
    ],
    buttonLabel: "Log sessions",
    path: THERAPIST_HOME,
  });
}

// ---- The daily reminders -----------------------------------------------------------------

export type TherapistReminderSummary = {
  confirmCurrent: number;
  logSessions: number;
  terms: number;
  licenseSoon: number;
  licenseLapsed: number;
  liabilitySoon: number;
  liabilityLapsed: number;
  releaseEnding: number;
  autoInactive: number;
  staleClosed: number;
  checksDue: number;
  failed: number;
};

/** Run from the daily reminders cron with the service role. The database
 * claims each reminder before returning it, so a rerun never repeats one. */
export async function runTherapistReminders(
  db: SupabaseClient,
  { today, dry }: { today: string; dry: boolean },
): Promise<TherapistReminderSummary> {
  const summary: TherapistReminderSummary = {
    confirmCurrent: 0,
    logSessions: 0,
    terms: 0,
    licenseSoon: 0,
    licenseLapsed: 0,
    liabilitySoon: 0,
    liabilityLapsed: 0,
    releaseEnding: 0,
    autoInactive: 0,
    staleClosed: 0,
    checksDue: 0,
    failed: 0,
  };
  const count = (key: Exclude<keyof TherapistReminderSummary, "failed">, ok: boolean) => {
    if (ok) summary[key]++;
    else summary.failed++;
  };
  if (dry) return summary;
  const { data, error } = await db.rpc("therapy_claim_therapist_reminders", { p_today: today });
  if (error) throw new Error(error.message);
  const due = (data ?? {}) as {
    confirm_current?: TherapistTarget[];
    log_sessions?: TherapistTarget[];
    /** Scholarship therapists who agreed to older terms: once per version. */
    terms?: TherapistTarget[];
    license_soon?: (TherapistTarget & { expires_on: string })[];
    /** Already sent back to them (needs_changes) by the database. */
    license_lapsed?: (TherapistTarget & { id: number; expires_on: string })[];
    liability_soon?: (TherapistTarget & { expires_on: string })[];
    liability_lapsed?: (TherapistTarget & { expires_on: string })[];
    release_ending?: (Targets & { ends_on: string })[];
    /** Already made inactive by the database. */
    auto_inactive?: TherapistTarget[];
    /** Already closed by the database. */
    stale_closed?: Targets[];
    /** Due FTGF's yearly license check: the verifiers hear. */
    checks_due?: { id: number; name: string }[];
  };
  for (const t of due.confirm_current ?? []) {
    if (!t.email) continue;
    const ok = await send("confirm current", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your 6-month check-in with FTGF",
      paragraphs: [
        "It's been almost 6 months since you last confirmed your details with FTGF. Please take a minute on your therapist page to confirm your license is still in good standing" +
          (t.accepts_scholarship ? ", and when your liability insurance policy ends" : "") +
          ", and that your directory listing (if you have one) is current.",
        "Until it's done, listings are hidden" + (t.accepts_scholarship ? " and new FTGF scholarship clients can't choose you." : "."),
      ],
      buttonLabel: "Check in",
      path: THERAPIST_HOME,
    });
    count("confirmCurrent", ok);
  }
  for (const t of due.terms ?? []) {
    if (!t.email) continue;
    const ok = await send("terms changed", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Please review FTGF's updated scholarship terms",
      paragraphs: [
        "We've updated the terms for seeing FTGF scholarship clients after a legal review. They make clearer what you may bill for sessions billed to insurance, and that FTGF can't help with what a client owes for sessions billed to Medicare or Medicaid. Professional liability insurance is now required to see scholarship clients.",
        "Please read the terms and agree again in your profile. Until you do, you can't take on new FTGF scholarship clients. Clients you're already seeing, and logging their sessions, aren't affected.",
        `Questions? Write to us at ${CONTACT_EMAIL}.`,
      ],
      buttonLabel: "Review the terms",
      path: `${THERAPIST_HOME}/profile`,
    });
    count("terms", ok);
  }
  for (const t of due.license_soon ?? []) {
    if (!t.email) continue;
    const ok = await send("license soon", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your license expiry date is coming up",
      paragraphs: [
        `The license on your FTGF profile expires on ${formatPlainDate(t.expires_on)}. Once it's renewed, please update the expiry date in your profile and we'll verify it.`,
        "If the date passes first, you'll be out of the FTGF directory and can't take new FTGF clients, and sessions after it can't be logged, until we've verified the renewal.",
      ],
      buttonLabel: "Update my license",
      path: `${THERAPIST_HOME}/profile`,
    });
    count("licenseSoon", ok);
  }
  for (const t of due.license_lapsed ?? []) {
    if (!t.email) continue;
    const ok = await send("license lapsed", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your license expiry date has passed",
      paragraphs: [
        `The license expiry date on your FTGF profile (${formatPlainDate(t.expires_on)}) has passed. Until you add the renewed date and we verify it, you're out of the directory, new FTGF clients can't choose you, and sessions after that date can't be logged.`,
        `If it's already renewed, just update the date in your profile. Questions? Write to us at ${CONTACT_EMAIL}.`,
      ],
      buttonLabel: "Update my license",
      path: `${THERAPIST_HOME}/profile`,
    });
    count("licenseLapsed", ok);
  }
  for (const t of due.liability_soon ?? []) {
    if (!t.email) continue;
    const ok = await send("liability soon", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your liability insurance end date is coming up",
      paragraphs: [
        `The professional liability insurance on your FTGF profile ends on ${formatPlainDate(t.expires_on)}. Once it's renewed, please update the date in your profile.`,
        "It's required to see FTGF scholarship clients: if the date passes, new clients can't choose you until it's updated.",
      ],
      buttonLabel: "Update my profile",
      path: `${THERAPIST_HOME}/profile`,
    });
    count("liabilitySoon", ok);
  }
  for (const t of due.liability_lapsed ?? []) {
    if (!t.email) continue;
    const ok = await send("liability lapsed", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your liability insurance end date has passed",
      paragraphs: [
        `The professional liability insurance on your FTGF profile ended on ${formatPlainDate(t.expires_on)}. New FTGF scholarship clients can't choose you until you add your renewed policy's end date in your profile.`,
        "Clients you're already seeing aren't affected.",
      ],
      buttonLabel: "Update my profile",
      path: `${THERAPIST_HOME}/profile`,
    });
    count("liabilityLapsed", ok);
  }
  for (const q of due.release_ending ?? []) {
    if (!q.member_email) continue;
    const ok = await send(`release ending ${q.request_id}`, {
      to: q.member_email,
      recipientName: q.member_first_name,
      subject: "Please sign your FTGF release again",
      paragraphs: [
        `The release that lets ${q.therapist_name ?? "your therapist"} confirm your session dates to FTGF ends on ${formatPlainDate(q.ends_on)}, a year after you signed it.`,
        "So FTGF can keep helping pay for your sessions, please sign it again on your Support page. It takes a minute.",
      ],
      buttonLabel: "Sign it again",
      path: SUPPORT_PATH,
    });
    count("releaseEnding", ok);
  }
  for (const t of due.auto_inactive ?? []) {
    if (!t.email) continue;
    const ok = await send("auto inactive", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Your FTGF therapist profile is now inactive",
      paragraphs: [
        "It's been 12 months without FTGF clients or a check-in, so we've made your profile inactive: you're out of the directory and new FTGF clients can't choose you.",
        "You're welcome back any time: update your profile and we'll verify it again.",
      ],
      buttonLabel: "Update my profile",
      path: `${THERAPIST_HOME}/profile`,
    });
    count("autoInactive", ok);
  }
  for (const q of due.stale_closed ?? []) {
    const paragraphs = [
      "It's been 6 months without a session logged on this FTGF scholarship approval, so it has closed. Sessions already logged are still paid as usual.",
    ];
    if (q.member_email) {
      const ok = await send(`stale closed ${q.request_id}`, {
        to: q.member_email,
        recipientName: q.member_first_name,
        subject: SUPPORT_REQUEST_SUBJECT,
        paragraphs: [...paragraphs, "If you'd like FTGF's help again, you can ask for more sessions any time on your Support page."],
        buttonLabel: "See your Support page",
        path: SUPPORT_PATH,
      });
      count("staleClosed", ok);
    }
    if (q.therapist_email) {
      const ok = await send(`stale closed therapist ${q.request_id}`, {
        to: q.therapist_email,
        recipientName: q.therapist_first_name ?? q.therapist_name,
        subject: "An FTGF scholarship approval has closed",
        paragraphs: [
          `${shortName(q.member_name)}'s approval had no sessions logged for 6 months, so it has closed. Sessions already logged are still paid as usual. If he's seeing you again, he can ask FTGF for more.`,
        ],
        buttonLabel: "See your clients",
        path: THERAPIST_HOME,
      });
      count("staleClosed", ok);
    }
  }
  // The verifiers: one email for licenses that lapsed and yearly checks due.
  const lapsed = due.license_lapsed ?? [];
  const checks = due.checks_due ?? [];
  if (lapsed.length + checks.length > 0) {
    const to = await staff(db, "verifier");
    if (to.length > 0) {
      const ok = await send("verifier license checks", {
        to,
        recipientName: null,
        subject: "Therapist licenses to check",
        paragraphs: [
          ...(lapsed.length
            ? [`License expired (sent back to them to add the renewed date): ${lapsed.map((t) => `${t.name} (${formatPlainDate(t.expires_on)})`).join(", ")}.`]
            : []),
          ...(checks.length
            ? [`Due their yearly license check on the state's lookup, or missing an expiry date: ${checks.map((t) => t.name).join(", ")}.`]
            : []),
        ],
        buttonLabel: "Open therapists",
        path: VERIFY_ADMIN,
      });
      if (ok) summary.checksDue += checks.length;
      else summary.failed++;
    }
  }
  for (const t of due.log_sessions ?? []) {
    if (!t.email) continue;
    const ok = await send("log sessions", {
      to: t.email,
      recipientName: t.first_name ?? t.name,
      subject: "Please log last month's FTGF sessions by the 5th",
      paragraphs: [
        "A reminder to log last month's sessions with your FTGF scholarship clients, including any no-shows, by the 5th.",
        `FTGF pays you once every ${SESSIONS_PER_PAYMENT} sessions, so logging promptly gets you paid sooner.`,
      ],
      buttonLabel: "Log sessions",
      path: THERAPIST_HOME,
    });
    count("logSessions", ok);
  }
  return summary;
}
