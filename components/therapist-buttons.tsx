"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { claimInviteAction, confirmCurrentAction } from "@/lib/actions/therapist";
import { THERAPIST_HOME } from "@/lib/therapist-directory";
import { Button } from "@/components/ui/button";

/** Accept an invite with a profile you already have. */
export function ClaimInviteButton({ token }: { token: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await claimInviteAction(token);
            setBusy(false);
            if (!result.ok) return setError(result.error);
            router.replace(THERAPIST_HOME);
            router.refresh();
          }}
        >
          {busy ? "Saving..." : "Accept"}
        </Button>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}

/** "Still accurate": keeps the listing up another 6 months. */
export function ConfirmCurrentButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (done) return <p className="text-sm text-green-700 dark:text-green-400">Thanks, your listing is confirmed for 6 more months.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await confirmCurrentAction();
            setBusy(false);
            if (!result.ok) return setError(result.error);
            setDone(true);
            router.refresh();
          }}
        >
          {busy ? "Saving..." : "My listing is still accurate"}
        </Button>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}
