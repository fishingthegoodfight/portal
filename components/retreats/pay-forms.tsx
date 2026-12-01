"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { payScheduledChargeAction, startRetreatCheckoutAction } from "@/lib/actions/retreat-payments";
import { Button } from "@/components/ui/button";
import type { PlanKey } from "@/lib/retreat-payments";
import { cn } from "@/lib/utils";

export type PlanChoice = {
  key: PlanKey;
  label: string;
  todayLabel: string;
  /** "Mar 1, 2027 · $500" each. */
  later: string[];
};

/** Choose how to pay, then on to Stripe's checkout page. */
export function PlanChooser({ eventId, plans }: { eventId: number; plans: PlanChoice[] }) {
  const router = useRouter();
  const [choice, setChoice] = useState<PlanKey>(plans[0]?.key ?? "full");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    setBusy(true);
    setError(null);
    const result = await startRetreatCheckoutAction(eventId, choice);
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
      return;
    }
    if ("waitlisted" in result.data) {
      router.push(`/protected/retreats/${eventId}?registered=waitlisted`);
      return;
    }
    window.location.assign(result.data.url);
  };

  return (
    <div className="flex flex-col gap-4">
      <div role="radiogroup" aria-label="How to pay" className="flex flex-col gap-2">
        {plans.map((p) => (
          <label
            key={p.key}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm",
              choice === p.key && "border-green-700 bg-green-50 dark:border-green-500 dark:bg-green-950/30",
            )}
          >
            <input
              type="radio"
              name="plan"
              className="mt-1"
              checked={choice === p.key}
              onChange={() => setChoice(p.key)}
            />
            <span className="flex flex-col gap-1">
              <span className="font-medium">{p.label}</span>
              <span>Today: {p.todayLabel}</span>
              {p.later.length > 0 && (
                <span className="text-muted-foreground">Then charged automatically: {p.later.join("; ")}</span>
              )}
            </span>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={busy} onClick={go}>
          {busy ? "Opening checkout..." : "Continue to payment"}
        </Button>
        {error && <span className="text-sm text-red-500">{error}</span>}
      </div>
    </div>
  );
}

/** Pays one scheduled charge now, on Stripe's checkout page. */
export function PayChargeButton({ chargeId, label }: { chargeId: number; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const result = await payScheduledChargeAction(chargeId);
          if (!result.ok) {
            setBusy(false);
            setError(result.error);
            return;
          }
          window.location.assign(result.data.url);
        }}
      >
        {busy ? "Opening checkout..." : label}
      </Button>
      {error && <span className="text-sm text-red-500">{error}</span>}
    </div>
  );
}
