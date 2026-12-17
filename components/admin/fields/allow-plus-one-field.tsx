"use client";

import { Checkbox } from "@/components/ui/checkbox";

/**
 * events.allow_plus_one: someone with a confirmed RSVP may bring one guest.
 * The guest gets no account; the member enters the guest's details and
 * answers, and the guest is emailed a link to sign the waiver. The guest
 * takes a spot. Not offered where everyone needs a health form.
 */
export function AllowPlusOneField({
  idPrefix,
  checked,
  onChange,
  requiresHealthHistory,
}: {
  idPrefix: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  requiresHealthHistory: boolean;
}) {
  const id = `${idPrefix}_allow_plus_one`;
  return (
    <div className="flex items-start gap-2 rounded-md border p-3">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked && !requiresHealthHistory}
        disabled={requiresHealthHistory}
        onCheckedChange={(c) => onChange(c === true)}
      />
      <div className="grid gap-1">
        <label htmlFor={id} className="text-sm font-medium leading-none">
          Allow a plus-one
        </label>
        <p className="text-xs text-muted-foreground">
          {requiresHealthHistory
            ? "Not available on an event that requires health history."
            : "Each person who RSVPs can bring one guest. They give the guest's details and answers, the guest takes a spot, and we email the guest a link to sign the waiver. No account is made for the guest."}
        </p>
      </div>
    </div>
  );
}
