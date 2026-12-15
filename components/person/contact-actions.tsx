"use client";

import { useRouter } from "next/navigation";

import { logMemberTouchAction } from "@/lib/actions/members";
import { PhoneTools } from "@/components/phone-tools";

/** The top of a member's page: call, text (and log it), copy, and email,
 * the same tools as their row on Members. */
export function ContactActions({
  memberId,
  name,
  phone,
  email,
  today,
}: {
  memberId: string;
  name: string;
  phone: string;
  email: string;
  today: string;
}) {
  const router = useRouter();
  if (!phone && !email) return <p className="text-sm text-muted-foreground">No phone or email on file.</p>;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
      {phone && (
        <PhoneTools
          phone={phone}
          name={name}
          onLogText={async () => {
            const result = await logMemberTouchAction({ memberId, type: "text", touchedOn: today, note: "" });
            if (result.ok) router.refresh();
            return result;
          }}
        />
      )}
      {phone && email && <span aria-hidden>·</span>}
      {email && (
        <a href={`mailto:${email}`} className="hover:underline [overflow-wrap:anywhere]">
          {email}
        </a>
      )}
    </p>
  );
}
