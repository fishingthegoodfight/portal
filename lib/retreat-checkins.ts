import type { createClient } from "@/lib/supabase/server";
import type { PrecheckState, RegistrationStatus } from "@/lib/retreat-registration";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/** One row of retreat_checkin_review: a live registrant, no health content. */
export type CheckinRow = {
  user_id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  status: RegistrationStatus;
  has_form: boolean;
  precheck: PrecheckState;
};

/** A retreat's registrants and their check-ins, for its therapist (and
 * managers with health access); null when the caller may not review them.
 * The database decides (can_view_event_health_history). */
export async function loadCheckins(supabase: SupabaseServerClient, eventId: number): Promise<CheckinRow[] | null> {
  const { data, error } = await supabase.rpc("retreat_checkin_review", { p_event_id: eventId });
  if (error) return null;
  return (data ?? []) as CheckinRow[];
}

export const checkinName = (r: Pick<CheckinRow, "first_name" | "last_name" | "email">) =>
  [r.first_name, r.last_name].filter(Boolean).join(" ") || r.email || "Someone";
