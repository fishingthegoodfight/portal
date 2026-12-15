import type { createClient } from "@/lib/supabase/server";
import { formatPhoneNumber } from "@/lib/phone";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

export type FoundPerson = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  chapter: string | null;
  role: string;
  ledChapters: string[];
  accessRemoved: boolean;
};

/** Profiles matching `query` by name, email or phone (2+ characters), up to
 * 10, leaving out `excludeId`. For admin pickers (merge, chapter leads);
 * the caller checks it's an admin. */
export async function searchPeople(
  supabase: SupabaseServerClient,
  query: string,
  excludeId?: string,
): Promise<{ people: FoundPerson[] } | { error: string }> {
  // Characters that mean something in a PostgREST filter, or in LIKE.
  const q = query.replace(/[,()*%_\\]/g, " ").trim();
  if (q.length < 2) return { people: [] };
  const words = q.split(/\s+/).filter(Boolean);
  const filters = [
    `first_name.ilike.%${q}%`,
    `last_name.ilike.%${q}%`,
    `email.ilike.%${q}%`,
    // "Jane Smith": first and last name.
    ...(words.length >= 2
      ? [`and(first_name.ilike.%${words[0]}%,last_name.ilike.%${words.slice(1).join(" ")}%)`]
      : []),
  ];
  const columns = "id, first_name, last_name, email, phone, chapter, role, led_chapters, access_removed_at";
  const textQuery = supabase.from("profiles").select(columns).or(filters.join(",")).limit(10);
  // Phones are stored formatted ("(303) 555-0100"), and the parentheses
  // can't go inside .or(), so a number is its own query.
  const digits = q.replace(/\D/g, "");
  const phoneQuery =
    digits.length >= 3 && digits.length === q.replace(/[\s().-]/g, "").length
      ? supabase.from("profiles").select(columns).ilike("phone", `%${formatPhoneNumber(digits)}%`).limit(10)
      : null;
  const [byText, byPhone] = await Promise.all([
    excludeId ? textQuery.neq("id", excludeId) : textQuery,
    phoneQuery ? (excludeId ? phoneQuery.neq("id", excludeId) : phoneQuery) : Promise.resolve({ data: [], error: null }),
  ]);
  const error = byText.error ?? byPhone.error;
  if (error) return { error: error.message };
  const rows = new Map([...(byText.data ?? []), ...(byPhone.data ?? [])].map((p) => [p.id as string, p]));
  return {
    people: [...rows.values()].slice(0, 10).map((p) => ({
      id: p.id as string,
      name: [p.first_name, p.last_name].filter(Boolean).join(" ") || (p.email as string) || "Unnamed",
      email: (p.email as string | null) ?? "",
      phone: (p.phone as string | null) ?? null,
      chapter: (p.chapter as string | null) ?? null,
      role: (p.role as string | null) ?? "participant",
      ledChapters: (p.led_chapters as string[] | null) ?? [],
      accessRemoved: p.access_removed_at != null,
    })),
  };
}
