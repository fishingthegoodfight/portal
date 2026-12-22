import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { currentHomeChapterName, NOT_LOCAL_CHAPTER } from "@/lib/chapters";

/**
 * Keeps the Mailchimp audience up to date with the portal's people (the
 * 2026-12-22 "Mailchimp" entry in schema-changes.sql). Sweeps whoever
 * mailchimp_sync_due() says is new or changed, so it covers every way an
 * account gets made without each of them calling Mailchimp.
 *
 * Sent: email, name, and home chapter as a "Chapter: Denver" tag. Never
 * anything about retreats, therapy or health.
 *
 * Someone who has unsubscribed is never subscribed again: each contact is
 * looked up first, and one that's unsubscribed, bounced ("cleaned") or
 * archived is left exactly as it is. Server-only.
 */

/** Mailchimp allows 10 connections at once, for the whole account. */
const CONCURRENCY = 4;
const BATCH = 500;
const RETRY_MS = 60 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
/** This many people in a row failing on Mailchimp's end: stop until next run. */
const MAX_FAILURES_IN_A_ROW = 5;

type DuePerson = {
  user_id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  chapter: string | null;
  synced_email: string | null;
  synced_chapter: string | null;
};

type SyncStatus = "subscribed" | "left_alone" | "refused";

export type MailchimpRunSummary = {
  configured: boolean;
  due: number;
  subscribed: number;
  leftAlone: number;
  refused: number;
  failed: number;
  errors: string[];
};

class MailchimpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Api = (method: string, path: string, body?: unknown) => Promise<unknown>;

function mailchimpApi(apiKey: string): Api {
  // The data center is the end of the key: "…-us21".
  const dataCenter = apiKey.split("-").pop() ?? "";
  if (!apiKey.includes("-") || !/^[a-z]+\d+$/.test(dataCenter)) {
    throw new Error("MAILCHIMP_API_KEY should end in its data center, like -us21");
  }
  return async (method, path, body) => {
    const response = await fetch(`https://${dataCenter}.api.mailchimp.com/3.0${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let json: { title?: string; detail?: string } | null = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // An HTML error page from their CDN; the status says enough.
    }
    if (!response.ok) {
      throw new MailchimpError(
        response.status,
        [`${response.status}`, json?.title, json?.detail].filter(Boolean).join(" — ").slice(0, 500),
      );
    }
    return json;
  };
}

const memberPath = (audienceId: string, email: string) =>
  `/lists/${audienceId}/members/${createHash("md5").update(email.trim().toLowerCase()).digest("hex")}`;

/** Their status in the audience, or null when they aren't in it. */
async function memberStatus(api: Api, path: string): Promise<string | null> {
  try {
    const member = (await api("GET", `${path}?fields=status`)) as { status?: string } | null;
    if (!member?.status) throw new Error("Mailchimp returned a contact with no status");
    return member.status;
  } catch (err) {
    if (err instanceof MailchimpError && err.status === 404) return null;
    throw err;
  }
}

function chapterTag(chapter: string | null): string | null {
  const name = currentHomeChapterName(chapter);
  return name && name !== NOT_LOCAL_CHAPTER ? `Chapter: ${name}` : null;
}

async function syncPerson(api: Api, audienceId: string, person: DuePerson): Promise<SyncStatus> {
  const path = memberPath(audienceId, person.email);
  const oldPath =
    person.synced_email && person.synced_email !== person.email ? memberPath(audienceId, person.synced_email) : null;
  const [status, oldStatus] = await Promise.all([
    memberStatus(api, path),
    oldPath ? memberStatus(api, oldPath) : null,
  ]);

  // They unsubscribed at their old address: that holds at the new one too.
  if (oldStatus === "unsubscribed" && status === null) return "left_alone";

  if (status === "unsubscribed" || status === "cleaned" || status === "archived") {
    return "left_alone";
  }

  const firstName = person.first_name?.trim();
  const lastName = person.last_name?.trim();
  // Blank names are left out, so they don't wipe one Mailchimp already has.
  const mergeFields = { ...(firstName ? { FNAME: firstName } : {}), ...(lastName ? { LNAME: lastName } : {}) };
  // An audience with other required fields would refuse everyone otherwise.
  const query = "?skip_merge_validation=true";

  if (status === null) {
    // status_if_new, not status: if they were added a moment ago, whatever
    // they chose stands.
    await api("PUT", `${path}${query}`, {
      email_address: person.email,
      status_if_new: "subscribed",
      merge_fields: mergeFields,
    });
  } else {
    await api("PATCH", `${path}${query}`, {
      merge_fields: mergeFields,
      // "transactional" = known to Mailchimp but never on the list.
      ...(status === "transactional" ? { status: "subscribed" } : {}),
    });
  }

  const tag = chapterTag(person.chapter);
  const oldTag = chapterTag(person.synced_chapter);
  const tags = [
    ...(oldTag && oldTag !== tag ? [{ name: oldTag, status: "inactive" }] : []),
    ...(tag ? [{ name: tag, status: "active" }] : []),
  ];
  if (tags.length > 0) await api("POST", `${path}/tags`, { tags });

  // Their email changed (or a typo was fixed): the old address comes off
  // the list. DELETE archives; it can be brought back in Mailchimp.
  if (oldPath && oldStatus === "subscribed") await api("DELETE", oldPath);

  return "subscribed";
}

/** Sends everyone who's new or changed, until done or `deadline` (epoch ms);
 * the rest go on the next run. Does nothing while Mailchimp isn't set up. */
export async function runMailchimpSync(
  admin: SupabaseClient,
  { deadline }: { deadline: number },
): Promise<MailchimpRunSummary> {
  const summary: MailchimpRunSummary = {
    configured: false,
    due: 0,
    subscribed: 0,
    leftAlone: 0,
    refused: 0,
    failed: 0,
    errors: [],
  };
  const apiKey = process.env.MAILCHIMP_API_KEY?.trim();
  const audienceId = process.env.MAILCHIMP_AUDIENCE_ID?.trim();
  if (!apiKey || !audienceId) return summary;
  summary.configured = true;

  const { data, error } = await admin.rpc("mailchimp_sync_due", { p_limit: BATCH });
  if (error) throw new Error(`loading who's due: ${error.message}`);
  const queue = (data ?? []) as DuePerson[];
  summary.due = queue.length;
  if (queue.length === 0) return summary;

  const api = mailchimpApi(apiKey);
  // A wrong key or audience ID fails here, before anyone is marked. It also
  // means a 404 further on is about the person, not the audience.
  await api("GET", `/lists/${audienceId}?fields=id`);

  let next = 0;
  let failuresInARow = 0;
  let stopped = false;

  const save = async (userId: string, row: Record<string, unknown>) => {
    const { error: saveError } = await admin
      .from("mailchimp_sync")
      .upsert({ user_id: userId, ...row }, { onConflict: "user_id" });
    if (saveError) {
      // Can't record progress: stop, rather than repeat the same people.
      stopped = true;
      summary.errors.push(`saving ${userId}: ${saveError.message}`);
    }
  };

  const worker = async () => {
    while (!stopped && next < queue.length && Date.now() < deadline) {
      const person = queue[next++];
      let status: SyncStatus;
      let refusal: string | null = null;
      try {
        status = await syncPerson(api, audienceId, person);
        failuresInARow = 0;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof MailchimpError && err.status === 400) {
          // About this address: invalid, or deleted for good in Mailchimp
          // (only the person can rejoin then). Trying again won't help.
          status = "refused";
          refusal = message;
          failuresInARow = 0;
        } else {
          summary.failed++;
          summary.errors.push(`${person.user_id}: ${message}`);
          failuresInARow++;
          const accountWide = err instanceof MailchimpError && [401, 403, 429].includes(err.status);
          if (accountWide || failuresInARow >= MAX_FAILURES_IN_A_ROW) stopped = true;
          // What was last sent stays on the row, so the retry still knows
          // the old email and tag.
          if (!accountWide) {
            await save(person.user_id, {
              last_error: message,
              retry_after: new Date(Date.now() + RETRY_MS).toISOString(),
            });
          }
          continue;
        }
      }
      await save(person.user_id, {
        email: person.email,
        first_name: person.first_name,
        last_name: person.last_name,
        chapter: person.chapter,
        status,
        synced_at: new Date().toISOString(),
        retry_after: null,
        last_error: refusal,
      });
      if (status === "subscribed") summary.subscribed++;
      else if (status === "left_alone") summary.leftAlone++;
      else summary.refused++;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return summary;
}
