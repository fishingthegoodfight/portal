import { after, NextResponse, type NextRequest } from "next/server";

import { isCronAuthorized } from "@/lib/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { runRetreatComms } from "@/lib/retreat-comm-scheduler";
import { runRetreatSessionInvites } from "@/lib/retreat-session-invites";

export const maxDuration = 300;

/**
 * Every 5 minutes (a Supabase pg_cron job: the 2026-12-02 "Retreat
 * communications, part 2" entry in schema-changes.sql): sends the retreat
 * communications that have come due (lib/retreat-comm-scheduler.ts), then
 * keeps the retreat sessions' calendar invites up to date
 * (lib/retreat-session-invites.ts). Nothing goes out while automatic
 * sending is off.
 */
export async function GET(request: NextRequest) {
  const startedAt = Date.now();
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // The pg_cron caller gives up waiting after 30 seconds, so answer at once
  // and send afterwards.
  after(async () => {
    try {
      const summary = await runRetreatComms(createAdminClient(), {
        now: new Date(startedAt),
        deadline: startedAt + (maxDuration - 30) * 1000,
      });
      for (const e of summary.errors) console.error("[retreat-comms]", e);
      if (summary.sent || summary.held || summary.failed) console.log("[retreat-comms] cron run", summary);
    } catch (err) {
      console.error("[retreat-comms] cron run failed:", err);
    }
    try {
      const invites = await runRetreatSessionInvites(createAdminClient(), {
        now: new Date(startedAt),
        deadline: startedAt + (maxDuration - 15) * 1000,
      });
      for (const e of invites.errors) console.error("[retreat-session-invites]", e);
      if (invites.sent || invites.updated || invites.cancelled || invites.failed) {
        console.log("[retreat-session-invites] cron run", invites);
      }
    } catch (err) {
      console.error("[retreat-session-invites] cron run failed:", err);
    }
  });
  return NextResponse.json({ ok: true, started: true });
}
