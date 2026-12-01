import { NextResponse, type NextRequest } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { runRetreatCharges } from "@/lib/retreat-charges";

/**
 * Dev only (404 elsewhere): runs just the retreat-charges part of the daily
 * job, so testing a scheduled charge doesn't also send everyone's real event
 * reminders and digests for a pretend date.
 * ?today=YYYY-MM-DD pretends it's that day (15:00 UTC); ?dry=1 only logs.
 */
export async function GET(request: NextRequest) {
  if (process.env.NODE_ENV !== "development") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const { searchParams } = new URL(request.url);
  const today = searchParams.get("today");
  let now = new Date();
  if (today) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) {
      return NextResponse.json({ error: "today must be YYYY-MM-DD" }, { status: 400 });
    }
    now = new Date(`${today}T15:00:00Z`);
  }
  const summary = await runRetreatCharges(createAdminClient(), { now, dry: searchParams.get("dry") === "1" });
  for (const failure of summary.errors) console.error("[retreat-charges]", failure);
  return NextResponse.json({ now: now.toISOString(), ...summary });
}
