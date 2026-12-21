"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { claimInviteAction, confirmCurrentAction } from "@/lib/actions/therapist";
import { THERAPIST_HOME } from "@/lib/therapist-directory";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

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

/** The 6-month check: one form, everything that has to stay true. */
export function ConfirmCurrentForm({
  listed,
  scholarship,
  supervisor,
  liabilityExpiresOn,
}: {
  listed: boolean;
  scholarship: boolean;
  /** "Name (license)" for a pre-licensed therapist, else null. */
  supervisor: string | null;
  liabilityExpiresOn: string | null;
}) {
  const router = useRouter();
  const [licenseOk, setLicenseOk] = useState(false);
  const [supervisorOk, setSupervisorOk] = useState(false);
  const [liability, setLiability] = useState(liabilityExpiresOn ?? "");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (done) return <p className="text-sm text-green-700 dark:text-green-400">Thanks, you&apos;re confirmed for 6 more months.</p>;
  const ready = licenseOk && (!supervisor || supervisorOk) && (!scholarship || liability !== "");
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        Every 6 months we ask you to check{listed ? " your listing (whether you're taking new clients, rates, how to reach you)" : ""}
        {listed ? " and" : ""} that these are still true. Anything to change? Edit your profile first.
      </p>
      <label className="flex items-start gap-2">
        <Checkbox className="mt-0.5" checked={licenseOk} onCheckedChange={(c) => setLicenseOk(c === true)} />
        <span>My license is active and in good standing{listed ? ", and my listing is accurate" : ""}.</span>
      </label>
      {supervisor && (
        <label className="flex items-start gap-2">
          <Checkbox className="mt-0.5" checked={supervisorOk} onCheckedChange={(c) => setSupervisorOk(c === true)} />
          <span>I&apos;m still supervised by {supervisor}.</span>
        </label>
      )}
      {scholarship && (
        <div className="grid gap-1.5">
          <Label htmlFor="confirm_liability">My professional liability insurance policy ends on</Label>
          <Input id="confirm_liability" type="date" className="w-48" value={liability} onChange={(e) => setLiability(e.target.value)} />
        </div>
      )}
      <div>
        <Button
          type="button"
          size="sm"
          disabled={busy || !ready}
          onClick={async () => {
            setBusy(true);
            setError(null);
            const result = await confirmCurrentAction({ licenseOk, liabilityExpiresOn: scholarship ? liability : "", supervisorOk });
            setBusy(false);
            if (!result.ok) return setError(result.error);
            setDone(true);
            router.refresh();
          }}
        >
          {busy ? "Saving..." : "Confirm"}
        </Button>
      </div>
      {error && <p className="text-red-500">{error}</p>}
    </div>
  );
}
