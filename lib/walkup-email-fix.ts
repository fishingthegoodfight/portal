import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * Which of these people have an email the roster's "Fix email" may correct
 * (lib/actions/fix-walkup-email.ts): their account was made at a walk-up
 * (it has a walkup_welcome_emails row) and nobody has ever signed in to it.
 * Server-only (service role: auth.users).
 */
export async function walkupEmailFixable(
  admin: ReturnType<typeof createAdminClient>,
  userIds: string[],
): Promise<Set<string>> {
  const fixable = new Set<string>();
  if (userIds.length === 0) return fixable;
  const { data: rows, error } = await admin.from("walkup_welcome_emails").select("user_id").in("user_id", userIds);
  if (error) {
    console.error("[fix-email] reading walkup_welcome_emails failed:", error);
    return fixable;
  }
  await Promise.all(
    (rows ?? []).map(async (row) => {
      const id = row.user_id as string;
      const { data } = await admin.auth.admin.getUserById(id);
      if (data?.user && !data.user.last_sign_in_at) fixable.add(id);
    }),
  );
  return fixable;
}
