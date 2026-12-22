import type { createAdminClient } from "@/lib/supabase/admin";
import { sendRetreatGiftsEmail } from "@/lib/email/send";
import type { AdminDigestSection } from "@/lib/email/templates";
import { formatDateInZone } from "@/lib/format-date";
import { money } from "@/lib/retreat-payments";
import { describeGift, giftCaveats, giftKey, giftTotalCents, loadRetreatGifts, THANK_YOUS_PATH, type RetreatGift } from "@/lib/retreat-gifts";
import { getSiteUrl } from "@/lib/site-url";

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * The daily thank-you email, to whoever is chosen on Admin → Thank-yous
 * (retreat_settings.gift_thanks_recipient_id): gifts not in one of these
 * emails yet, then everyone else still to thank. It goes every day until
 * each is marked thanked, and not at all when there's nobody to thank. New
 * gifts are marked as emailed only after the send, so a failed one lists
 * them as new again tomorrow.
 *
 * It holds donors' contact details, so it only goes to a current admin: if
 * the chosen person isn't one any more, this throws, and the admin digest
 * says so.
 */
export async function runRetreatGiftsEmail(admin: AdminClient): Promise<{ sent: boolean; why: string; fresh: number; waiting: number }> {
  const gifts = await loadRetreatGifts(admin, { toThankOnly: true });
  const fresh = gifts.filter((g) => !g.emailed_at);
  const waiting = gifts.filter((g) => g.emailed_at).reverse();
  const counts = { fresh: fresh.length, waiting: waiting.length };
  if (gifts.length === 0) return { sent: false, why: "nobody to thank", ...counts };

  const { data: settings, error } = await admin.from("retreat_settings").select("gift_thanks_recipient_id").maybeSingle();
  if (error) throw new Error(`loading who gets the thank-you email: ${error.message}`);
  const recipientId = settings?.gift_thanks_recipient_id as string | null | undefined;
  if (!recipientId) return { sent: false, why: "nobody chosen to get it", ...counts };
  const { data: recipient, error: recipientError } = await admin
    .from("profiles")
    .select("first_name, email, role")
    .eq("id", recipientId)
    .maybeSingle();
  if (recipientError) throw new Error(`loading who gets the thank-you email: ${recipientError.message}`);
  if (!recipient?.email || recipient.role !== "admin") {
    throw new Error("The person chosen to get the thank-you email isn't an admin any more, or has no email. Choose someone on Thank-yous.");
  }

  const item = (g: RetreatGift): AdminDigestSection["items"][number] => ({
    label: `${g.name}, ${money(giftTotalCents(g))} gift`,
    detail: [
      g.retreatName,
      describeGift(g),
      `first paid ${formatDateInZone(g.first_paid_at, "America/Denver")}`,
      ...giftCaveats(g),
      g.phone,
      g.email,
    ]
      .filter(Boolean)
      .join(" · "),
    url: `${getSiteUrl()}${THANK_YOUS_PATH}#${giftKey(g)}`,
  });
  await sendRetreatGiftsEmail({
    toEmail: recipient.email as string,
    recipientName: (recipient.first_name as string | null) || null,
    fresh: fresh.map(item),
    waiting: waiting.map(item),
    listUrl: `${getSiteUrl()}${THANK_YOUS_PATH}`,
  });

  if (fresh.length > 0) {
    const now = new Date().toISOString();
    const { error: markError } = await admin
      .from("retreat_gift_thanks")
      .upsert(
        fresh.map((g) => ({ registration_id: g.registration_id, payment_round: g.payment_round, emailed_at: now })),
        { onConflict: "registration_id,payment_round" },
      );
    if (markError) throw new Error(`the email went, but marking its gifts as sent failed: ${markError.message}`);
  }
  return { sent: true, why: "sent", ...counts };
}
