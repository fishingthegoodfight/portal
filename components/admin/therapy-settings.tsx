"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { saveTherapySettingsAction, setTherapistVerifierAction, setTherapyManagerAction } from "@/lib/actions/therapy-admin";
import type { TherapyManager } from "@/lib/therapy-access";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** The scholarship flat rate, the partner office's monthly sessions and
 * the W-9 threshold. */
export function TherapySettingsForm({
  rateCents,
  partnerMonthlySessions,
  w9ThresholdCents,
}: {
  rateCents: number | null;
  partnerMonthlySessions: number;
  w9ThresholdCents: number;
}) {
  const router = useRouter();
  const [rate, setRate] = useState(rateCents === null ? "" : (rateCents / 100).toFixed(2).replace(/\.00$/, ""));
  const [slots, setSlots] = useState(String(partnerMonthlySessions));
  const [w9, setW9] = useState((w9ThresholdCents / 100).toFixed(2).replace(/\.00$/, ""));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    const result = await saveTherapySettingsAction({
      scholarshipRate: rate,
      partnerMonthlySessions: slots,
      w9Threshold: w9,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSaved(true);
    router.refresh();
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="scholarship_rate">Flat rate for older scholarship requests ($)</Label>
          <Input id="scholarship_rate" inputMode="decimal" placeholder="e.g. 60" value={rate} onChange={(e) => setRate(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            Only for requests from before therapists onboarded themselves. New requests use the member&apos;s
            contribution: FTGF pays $100 minus it, up to $80.
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="partner_slots">Free intern sessions per month (Elevated)</Label>
          <Input id="partner_slots" inputMode="numeric" value={slots} onChange={(e) => setSlots(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            Once this month&apos;s logged sessions reach it, new referrals are waitlisted for next month.
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="w9_threshold">W-9 needed once a therapist is paid ($ in a year)</Label>
          <Input id="w9_threshold" inputMode="decimal" value={w9} onChange={(e) => setW9(e.target.value)} />
          <p className="text-xs text-muted-foreground">
            Therapists paid this much or more in a calendar year with no W-9 on file are flagged. Check the
            current 1099 threshold with your accountant.
          </p>
        </div>
      </div>
      {error && <p className="text-sm text-red-500">{error}</p>}
      {saved && <p className="text-sm text-green-700 dark:text-green-400">Saved.</p>}
      <div>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Saving..." : "Save settings"}
        </Button>
      </div>
    </form>
  );
}

/** Which admins have Therapy Support access. Only shown here. */
export function TherapyManagers({ managers, currentUserId }: { managers: TherapyManager[]; currentUserId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (id: string, on: boolean) => {
    setBusy(id);
    setError(null);
    const result = await setTherapyManagerAction(id, on);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // Removing your own access takes you out of this page.
    if (!on && id === currentUserId) {
      router.push("/protected/admin");
      return;
    }
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y text-sm">
        {managers.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-medium">{m.name || m.email}</span>
              {m.name && <span className="text-muted-foreground">{m.email}</span>}
              {m.id === currentUserId && <Badge variant="outline">You</Badge>}
              {m.hasAccess && <Badge>Has access</Badge>}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void toggle(m.id, !m.hasAccess)}
            >
              {busy === m.id ? "Saving..." : m.hasAccess ? "Remove access" : "Give access"}
            </Button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}

/** Which admins verify therapists' licenses (the therapist directory).
 * They see therapist profiles, never clients. */
export function TherapistVerifiers({ managers }: { managers: TherapyManager[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (id: string, on: boolean) => {
    setBusy(id);
    setError(null);
    const result = await setTherapistVerifierAction(id, on);
    setBusy(null);
    if (!result.ok) return setError(result.error);
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y text-sm">
        {managers.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="font-medium">{m.name || m.email}</span>
              {m.canVerify && <Badge>Verifies therapists</Badge>}
            </span>
            <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void toggle(m.id, !m.canVerify)}>
              {busy === m.id ? "Saving..." : m.canVerify ? "Remove" : "Make a verifier"}
            </Button>
          </li>
        ))}
      </ul>
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}
