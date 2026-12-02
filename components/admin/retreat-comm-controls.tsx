"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import {
  deleteCommTemplateAction,
  deleteRetreatOneOffAction,
  previewRetreatCommAction,
  resetRetreatCommAction,
  saveDefaultSenderAction,
  sendCommNowAction,
  sendTestRetreatCommAction,
  setCommSendingAction,
  setCommTemplateActiveAction,
  setRetreatCommDisabledAction,
  type CommPreview,
} from "@/lib/actions/retreat-comms";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type Result = { ok: true } | { ok: false; error: string };
const plain = (r: { ok: true } | { ok: false; error: string }): Result => (r.ok ? { ok: true } : r);

function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const run = async (action: () => Promise<Result & { notice?: string }>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await action();
    setBusy(false);
    if (!result.ok) setError(result.error);
    else {
      if (result.notice) setNotice(result.notice);
      router.refresh();
    }
  };
  return { busy, error, notice, run };
}

/** Who "the default sender" is. */
export function DefaultSenderForm({ admins, current }: { admins: { id: string; name: string }[]; current: string | null }) {
  const { busy, error, notice, run } = useRun();
  const [value, setValue] = useState(current ?? "");
  return (
    <form
      className="flex flex-wrap items-end gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const r = await saveDefaultSenderAction(value || null);
          return r.ok ? { ok: true, notice: "Saved." } : r;
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="default_sender">Default sender</Label>
        <Select id="default_sender" className="w-64" value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">Nobody yet</option>
          {admins.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" variant="outline" disabled={busy}>
        {busy ? "Saving..." : "Save"}
      </Button>
      {notice && <span className="text-muted-foreground">{notice}</span>}
      {error && <span className="text-red-500">{error}</span>}
    </form>
  );
}

/** Archive / bring back / delete, for one template in the library. */
export function TemplateRowActions({ id, active, name }: { id: number; active: boolean; name: string }) {
  const { busy, error, run } = useRun();
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => plain(await setCommTemplateActiveAction(id, !active)))}>
          {active ? "Archive" : "Bring back"}
        </Button>
        {!active && (
          <Button
            size="sm"
            variant="ghost"
            className="text-red-600"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Delete “${name}” for good? Retreats that have their own copy keep it.`)) return;
              void run(async () => plain(await deleteCommTemplateAction(id)));
            }}
          >
            Delete
          </Button>
        )}
      </div>
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

/** Off / on / back to the template / delete, for one communication at one retreat. */
export function RetreatCommActions({
  eventId,
  templateId,
  commId,
  source,
  disabled,
  name,
}: {
  eventId: number;
  templateId: number | null;
  commId: number | null;
  source: "template" | "customized" | "one-off";
  disabled: boolean;
  name: string;
}) {
  const { busy, error, run } = useRun();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => run(async () => plain(await setRetreatCommDisabledAction(eventId, { templateId, commId }, !disabled)))}
        >
          {disabled ? "Turn on" : "Turn off for this retreat"}
        </Button>
        {source === "customized" && templateId != null && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Throw away this retreat's changes to “${name}” and use the template again?`)) return;
              void run(async () => plain(await resetRetreatCommAction(eventId, templateId)));
            }}
          >
            Reset to template
          </Button>
        )}
        {source === "one-off" && commId != null && (
          <Button
            size="sm"
            variant="ghost"
            className="text-red-600"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Delete “${name}”?`)) return;
              void run(async () => plain(await deleteRetreatOneOffAction(eventId, commId)));
            }}
          >
            Delete
          </Button>
        )}
      </div>
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

/** See it as one recipient gets it, and send yourself a test. */
export function CommPreviewPanel({
  eventId,
  commKey,
  people,
}: {
  eventId: number;
  commKey: string;
  people: { userId: string; label: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState(people[0]?.userId ?? "");
  const [preview, setPreview] = useState<CommPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (people.length === 0) return null;
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Preview / test
      </Button>
    );
  }

  const load = async (id: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const r = await previewRetreatCommAction(eventId, commKey, id);
    setBusy(false);
    if (r.ok) setPreview(r.data);
    else setError(r.error);
  };

  return (
    <div className="flex w-full flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`preview_${commKey}`} className="text-xs">
            As it goes to
          </Label>
          <Select id={`preview_${commKey}`} className="w-64" value={userId} onChange={(e) => setUserId(e.target.value)}>
            {people.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.label}
              </option>
            ))}
          </Select>
        </div>
        <Button size="sm" variant="outline" disabled={busy || !userId} onClick={() => load(userId)}>
          Preview
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !userId}
          onClick={async () => {
            setBusy(true);
            setError(null);
            setNotice(null);
            const r = await sendTestRetreatCommAction(eventId, commKey, userId);
            setBusy(false);
            if (r.ok) setNotice(r.data.notice);
            else setError(r.error);
          }}
        >
          Send me a test
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !userId}
          onClick={async () => {
            const who = people.find((p) => p.userId === userId)?.label ?? "this person";
            if (!window.confirm(`Send this to ${who} now? It goes to them for real, outside the schedule.`)) return;
            setBusy(true);
            setError(null);
            setNotice(null);
            const r = await sendCommNowAction(eventId, commKey, userId);
            setBusy(false);
            if (r.ok) {
              setNotice(r.data.notice);
              router.refresh();
            } else setError(r.error);
          }}
        >
          Send to them now
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
      {error && <p className="text-xs text-red-500">{error}</p>}
      {preview && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            From {preview.from} · To {preview.to}
          </p>
          {preview.missingLabels.length > 0 && (
            <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              Empty for them: {preview.missingLabels.join(", ")}. This one would be held.
            </p>
          )}
          <div className="rounded-md border bg-white p-3 text-black">
            {preview.html ? (
              <>
                <p className="mb-2 border-b pb-2 text-sm font-semibold">{preview.subject}</p>
                <iframe title="Email preview" className="h-96 w-full" sandbox="" srcDoc={preview.html} />
              </>
            ) : (
              <p className="max-w-xs whitespace-pre-wrap rounded-2xl bg-stone-200 px-3 py-2 text-sm">{preview.text}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Automatic sending on or off, for every retreat. */
export function CommSendingSwitch({ on }: { on: boolean }) {
  const { busy, error, run } = useRun();
  return (
    <div className="flex flex-col gap-1">
      <Button
        className="w-fit"
        variant={on ? "outline" : "default"}
        disabled={busy}
        onClick={() => {
          const ask = on
            ? "Stop automatic sending? Nothing goes out until it's switched on again, and what comes due meanwhile is skipped."
            : "Switch on automatic sending? From now, every retreat's communications go out as they come due. Anything scheduled before now is never sent.";
          if (!window.confirm(ask)) return;
          void run(async () => plain(await setCommSendingAction(!on)));
        }}
      >
        {busy ? "Saving..." : on ? "Stop automatic sending" : "Switch on automatic sending"}
      </Button>
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}
