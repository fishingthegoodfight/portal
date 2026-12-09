import Link from "next/link";

import { cn } from "@/lib/utils";

/** The registration's pages, in order (components/retreats/registration-form.tsx). */
export type RegistrationStepKey = "contact" | "price" | "health" | "waiver" | "details" | "review";

/** Which pages this person's registration has: contact info only when their
 * profile is missing something, the waiver only when the retreat asks one. */
export function registrationSteps({
  missingContact,
  asksWaiver,
}: {
  missingContact: boolean;
  asksWaiver: boolean;
}): RegistrationStepKey[] {
  return (["contact", "price", "health", "waiver", "details", "review"] as const).filter(
    (k) => (k !== "contact" || missingContact) && (k !== "waiver" || asksWaiver),
  );
}

export const REGISTRATION_STEP_LABELS: Record<RegistrationStepKey, string> = {
  contact: "Contact info",
  price: "Price and payment",
  health: "Health form",
  waiver: "Waiver",
  details: "A few more details",
  review: "Review",
};

/**
 * The step list across the top of the registration, and of the health form
 * when it's part of one. Steps already reached can be revisited: with
 * `onGo` (the form itself) or `hrefFor` (the health form, a separate page).
 */
export function RegistrationSteps({
  steps,
  current,
  reached,
  isDone,
  onGo,
  hrefFor,
}: {
  steps: RegistrationStepKey[];
  current: RegistrationStepKey;
  /** The furthest step reached (an index into `steps`). */
  reached: number;
  isDone: (key: RegistrationStepKey, index: number) => boolean;
  onGo?: (key: RegistrationStepKey) => void;
  hrefFor?: (key: RegistrationStepKey) => string;
}) {
  return (
    <nav aria-label="Registration steps">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
        {steps.map((k, i) => {
          const isCurrent = k === current;
          const done = !isCurrent && isDone(k, i);
          const canGo = i <= reached && !isCurrent;
          const inner = (
            <>
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold",
                  isCurrent && "border-green-700 text-green-800 dark:text-green-400",
                  done && "border-green-700 bg-green-700 text-white",
                  !isCurrent && !done && "text-muted-foreground",
                )}
                aria-hidden
              >
                {done ? "✓" : i + 1}
              </span>
              <span className={isCurrent ? "font-semibold" : canGo ? undefined : "text-muted-foreground"}>
                {REGISTRATION_STEP_LABELS[k]}
              </span>
            </>
          );
          return (
            <li key={k} className="flex items-center gap-2">
              {canGo && onGo ? (
                <button type="button" onClick={() => onGo(k)} className="flex items-center gap-2 rounded hover:underline">
                  {inner}
                </button>
              ) : canGo && hrefFor ? (
                <Link href={hrefFor(k)} className="flex items-center gap-2 rounded hover:underline">
                  {inner}
                </Link>
              ) : (
                <span className="flex items-center gap-2" aria-current={isCurrent ? "step" : undefined}>
                  {inner}
                </span>
              )}
              {i < steps.length - 1 && (
                <span className="text-muted-foreground" aria-hidden>
                  ›
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
