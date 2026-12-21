"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";

import { deleteTherapistSessionAction, logSessionAction, respondToClientAction } from "@/lib/actions/therapist";
import type { TherapistClient } from "@/lib/therapist-directory";
import { addDays, formatDateInZone } from "@/lib/format-date";
import {
  formatCents,
  formatPlainDate,
  ftgfShareCents,
  INSURANCE_LABELS,
  PAY_TYPE_LABELS,
  parseDollarsToCents,
  SESSION_FEE_CENTS,
  SESSIONS_PER_PAYMENT,
  STATUS_LABELS,
} from "@/lib/therapy-support";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

function Confirm({ client }: { client: TherapistClient }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const respond = async (accept: boolean) => {
    setBusy(true);
    setError(null);
    const result = await respondToClientAction(client.request_id, accept);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    router.refresh();
  };
  const contribution = client.contribution_cents ?? 0;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        He&apos;s asked FTGF to help pay for his sessions with you{client.is_renewal ? " again" : ""}. He&apos;ll pay you{" "}
        <strong>{formatCents(contribution)}</strong> a session. For a self-pay session, FTGF pays you{" "}
        <strong>{formatCents(client.ftgf_cents ?? ftgfShareCents(SESSION_FEE_CENTS, contribution))}</strong>
        {contribution + (client.ftgf_cents ?? 0) < SESSION_FEE_CENTS &&
          ` (together ${formatCents(contribution + (client.ftgf_cents ?? 0))}: FTGF's share is capped)`}
        .
        {client.has_insurance === "government"
          ? " He has Medicare or Medicaid: FTGF can't help with what he owes for sessions billed to them."
          : client.has_insurance && ` Insurance that could help: ${INSURANCE_LABELS[client.has_insurance].toLowerCase()}.`}
      </p>
      {error && <p className="text-red-500">{error}</p>}
      {declining ? (
        <div className="flex flex-col gap-2 rounded-md border border-red-500/50 bg-red-500/5 p-3">
          <p>Let him know you can&apos;t take this on through FTGF? His request will close, and he can start again with someone else.</p>
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => void respond(false)}>
              Yes, I can&apos;t
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(false)}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void respond(true)}>
            {busy ? "Saving..." : "He's my client: confirm"}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(true)}>
            I can&apos;t take this on…
          </Button>
        </div>
      )}
    </div>
  );
}

function LogSession({ client, today }: { client: TherapistClient; today: string }) {
  const router = useRouter();
  const [date, setDate] = useState(today);
  const [kind, setKind] = useState<"attended" | "no_show">("attended");
  const [payType, setPayType] = useState<"self_pay" | "insurance" | "">("");
  const [cost, setCost] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const contribution = client.contribution_cents ?? 0;
  // Medicare/Medicaid: FTGF can't help with sessions billed to them.
  const government = client.has_insurance === "government";
  const costCents = payType === "self_pay" ? (cost.trim() ? parseDollarsToCents(cost) : SESSION_FEE_CENTS) : parseDollarsToCents(cost);
  const preview = kind === "attended" && payType && costCents !== null ? ftgfShareCents(costCents, contribution) : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await logSessionAction({ requestId: client.request_id, date, kind, payType, cost });
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setNotice(
      kind === "no_show"
        ? "No-show logged."
        : `Logged: FTGF owes ${formatCents(result.data.ftgfCents)} for it.${result.data.completed ? " That was his last approved session." : ""}`,
    );
    setCost("");
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-3 rounded-md border p-3 text-sm">
      <span className="font-medium">Log a session</span>
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`date_${client.request_id}`}>Date</Label>
          <Input id={`date_${client.request_id}`} type="date" min={addDays(today, -60)} max={today} value={date} onChange={(e) => setDate(e.target.value)} className="w-40" />
        </div>
        <div className="flex gap-2">
          {(["attended", "no_show"] as const).map((k) => (
            <label key={k} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5", kind === k && "border-foreground bg-accent")}>
              <input type="radio" name={`kind_${client.request_id}`} checked={kind === k} onChange={() => setKind(k)} />
              {k === "attended" ? "He came" : "No-show / late cancel"}
            </label>
          ))}
        </div>
      </div>
      {kind === "attended" && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex gap-2">
            {(government ? (["self_pay"] as const) : (["self_pay", "insurance"] as const)).map((p) => (
              <label key={p} className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5", payType === p && "border-foreground bg-accent")}>
                <input type="radio" name={`pay_${client.request_id}`} checked={payType === p} onChange={() => setPayType(p)} />
                {PAY_TYPE_LABELS[p]}
              </label>
            ))}
          </div>
          {payType === "insurance" && (
            <div className="grid gap-1.5">
              <Label htmlFor={`cost_${client.request_id}`}>What he owed ($, copay or deductible)</Label>
              <Input id={`cost_${client.request_id}`} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} className="w-40" />
            </div>
          )}
          {payType === "self_pay" && (
            <div className="grid gap-1.5">
              <Label htmlFor={`cost_${client.request_id}`}>Fee ($, if less than {formatCents(SESSION_FEE_CENTS)})</Label>
              <Input
                id={`cost_${client.request_id}`}
                inputMode="decimal"
                placeholder={String(SESSION_FEE_CENTS / 100)}
                value={cost}
                onChange={(e) => setCost(e.target.value)}
                className="w-40"
              />
            </div>
          )}
        </div>
      )}
      {kind === "attended" && government && (
        <p className="text-muted-foreground">
          He has Medicare or Medicaid, and FTGF can&apos;t help with sessions billed to them, so only self-pay sessions
          can be logged.
        </p>
      )}
      {preview !== null && (
        <p className="text-muted-foreground">
          He pays you {formatCents(Math.min(contribution, costCents ?? 0))}; FTGF pays you {formatCents(preview)}.
        </p>
      )}
      {kind === "no_show" && (
        <p className="text-muted-foreground">
          FTGF doesn&apos;t pay for it, and it doesn&apos;t count toward his sessions. You may charge him up to{" "}
          {formatCents(contribution)}.
        </p>
      )}
      {error && <p className="text-red-500">{error}</p>}
      {notice && <p className="text-green-700 dark:text-green-400">{notice}</p>}
      <div>
        <Button type="button" size="sm" disabled={busy || (kind === "attended" && !payType)} onClick={() => void save()}>
          {busy ? "Saving..." : "Log it"}
        </Button>
      </div>
    </div>
  );
}

function Sessions({ client }: { client: TherapistClient }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const remove = async (id: number) => {
    setError(null);
    const result = await deleteTherapistSessionAction(id);
    if (!result.ok) return setError(result.error);
    router.refresh();
  };
  if (client.sessions.length === 0) return <p className="text-sm text-muted-foreground">No sessions logged yet.</p>;

  // Payment groups of 4: paid, due (FTGF will pay soon), or waiting for more.
  const batches = new Map<number, { n: number; paid: string | null; due: boolean; cents: number }>();
  for (const s of client.sessions) {
    if (s.kind !== "attended" || s.batch === null) continue;
    const b = batches.get(s.batch) ?? { n: 0, paid: null, due: false, cents: 0 };
    b.n++;
    b.cents += s.ftgf_cents;
    b.paid = s.paid_on ?? b.paid;
    b.due = b.due || s.due === true;
    batches.set(s.batch, b);
  }
  const ended = client.status !== "approved";

  return (
    <div className="flex flex-col gap-3 text-sm">
      <ul className="flex flex-col divide-y rounded-md border">
        {client.sessions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span>
              {formatPlainDate(s.session_date)} ·{" "}
              {s.kind === "no_show" ? (
                "No-show"
              ) : (
                <>
                  {s.pay_type ? PAY_TYPE_LABELS[s.pay_type] : "Session"}
                  {s.pay_type === "insurance" && s.client_cost_cents !== null && `, he owed ${formatCents(s.client_cost_cents)}`}
                  {` · FTGF ${formatCents(s.ftgf_cents)}`}
                </>
              )}
            </span>
            <span className="flex items-center gap-2">
              {s.paid_on ? (
                <Badge variant="secondary">Paid {formatPlainDate(s.paid_on)}</Badge>
              ) : (
                !ended && (
                  <Button type="button" variant="ghost" size="sm" aria-label="Remove this session" onClick={() => void remove(s.id)}>
                    <X className="h-4 w-4" />
                  </Button>
                )
              )}
            </span>
          </li>
        ))}
      </ul>
      {batches.size > 0 && (
        <ul className="flex flex-col gap-1 text-muted-foreground">
          {[...batches.entries()].map(([batch, b]) => (
            <li key={batch}>
              Payment {batch} (sessions {(batch - 1) * SESSIONS_PER_PAYMENT + 1}–{(batch - 1) * SESSIONS_PER_PAYMENT + b.n}),{" "}
              {formatCents(b.cents)}:{" "}
              {b.paid
                ? `paid ${formatPlainDate(b.paid)}`
                : b.due
                  ? "on its way: FTGF pays complete groups of 4 soon after they're logged"
                  : `${SESSIONS_PER_PAYMENT - b.n} more session${SESSIONS_PER_PAYMENT - b.n === 1 ? "" : "s"} to go`}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-red-500">{error}</p>}
    </div>
  );
}

/**
 * The therapist's FTGF clients: confirm a new one, then log sessions once
 * he's approved. Names and amounts only.
 */
export function TherapistClients({ clients, today }: { clients: TherapistClient[]; today: string }) {
  if (clients.length === 0) {
    return <p className="text-sm text-muted-foreground">No FTGF scholarship clients yet.</p>;
  }
  return (
    <ul className="flex flex-col gap-4">
      {clients.map((c) => (
        <li key={c.request_id} className="flex flex-col gap-3 rounded-md border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {c.name}
              {c.is_renewal && <span className="text-muted-foreground"> (renewal)</span>}
            </span>
            <span className="flex items-center gap-2 text-sm">
              {c.sessions_approved !== null && (
                <span className="tabular-nums text-muted-foreground">
                  {c.sessions_used} of {c.sessions_approved} sessions
                </span>
              )}
              <Badge variant={c.status === "therapist_review" ? "default" : "secondary"}>
                {c.status === "therapist_review"
                  ? "Needs you to confirm"
                  : c.status === "submitted" || c.status === "waitlisted"
                    ? "FTGF reviewing"
                    : STATUS_LABELS[c.status]}
              </Badge>
            </span>
          </div>
          {c.status === "therapist_review" && <Confirm client={c} />}
          {(c.status === "submitted" || c.status === "waitlisted") && (
            <p className="text-sm text-muted-foreground">
              Thanks for confirming. FTGF is reviewing his request and will email you both. Sessions are covered from
              the approval date.
            </p>
          )}
          {(c.status === "approved" || c.status === "complete") && (
            <>
              {c.contribution_cents !== null && (
                <p className="text-sm text-muted-foreground">
                  He pays you {formatCents(c.contribution_cents)} a session; FTGF pays the rest, up to{" "}
                  {formatCents(c.ftgf_cents ?? 0)} for a self-pay session.
                  {c.approved_at && ` Covered from ${formatDateInZone(c.approved_at, "America/Denver")}.`}
                </p>
              )}
              <Sessions client={c} />
              {c.status === "approved" && c.release_withdrawn && (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  He has withdrawn his release, so sessions can&apos;t be shared with FTGF (or logged here) unless he
                  signs it again. Please don&apos;t send FTGF anything about him in the meantime.
                </p>
              )}
              {c.status === "approved" && !c.release_withdrawn && !c.release_usable && c.release_ends_on && (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  His release ended on {formatPlainDate(c.release_ends_on)}. Sessions can be logged again once he signs a
                  new one (we&apos;ve asked him to).
                </p>
              )}
              {c.status === "approved" && c.release_usable && c.release_ends_on && (
                <p className="text-xs text-muted-foreground">
                  His release lets you share session dates with FTGF until {formatPlainDate(c.release_ends_on)}. Sessions
                  more than 60 days old can&apos;t be logged here: write to FTGF for those.
                </p>
              )}
              {c.status === "approved" && c.release_usable && <LogSession client={c} today={today} />}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
