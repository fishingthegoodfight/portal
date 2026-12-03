"use client";

import { suggestEmailFix } from "@/lib/email-typos";

/**
 * "Did you mean jsmith@gmail.com?" under an email field, with a tap to use
 * it (lib/email-typos.ts). Shows nothing when the address looks fine, so a
 * correct email costs no extra step.
 */
export function EmailTypoHint({ email, onUse }: { email: string; onUse: (fixed: string) => void }) {
  const fix = suggestEmailFix(email);
  if (!fix) return null;
  return (
    <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
      Did you mean <span className="font-semibold">{fix}</span>?{" "}
      <button type="button" className="underline underline-offset-4" onClick={() => onUse(fix)}>
        Use that
      </button>
    </p>
  );
}
