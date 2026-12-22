import { after, NextResponse, type NextRequest } from "next/server";

import { isCronAuthorized } from "@/lib/cron-auth";
import { runMailchimpSync } from "@/lib/mailchimp";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 300;

/**
 * Every 15 minutes (a Supabase pg_cron job: the 2026-12-22 "Mailchimp" entry
 * in schema-changes.sql): adds new people to the Mailchimp audience and
 * passes on changed names, emails and chapters (lib/mailchimp.ts). Does
 * nothing until MAILCHIMP_API_KEY and MAILCHIMP_AUDIENCE_ID are set.
 *
 * Under `next dev` this is real too: with the keys in .env.local, opening it
 * syncs the live database's people.
 */
export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // The pg_cron caller gives up waiting after 30 seconds, so answer at once
  // and sync afterwards. The margin covers one person's slowest requests.
  after(async () => {
    try {
      const summary = await runMailchimpSync(createAdminClient(), {
        deadline: startedAt + (maxDuration - 90) * 1000,
      });
      for (const e of summary.errors) console.error("[mailchimp]", e);
      if (summary.due > 0) console.log("[mailchimp] cron run", { ...summary, errors: summary.errors.length });
    } catch (err) {
      console.error("[mailchimp] cron run failed:", err);
    }
  });
  return NextResponse.json({ ok: true, started: true });
}
