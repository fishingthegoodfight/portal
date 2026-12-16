"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { saveDirectorySettingsAction } from "@/lib/actions/member-directory";
import {
  CALL_NOTE_MAX,
  CALL_OR_TEXT,
  CALL_TIMES,
  DIRECTORY_CONSENT_HELP,
  DIRECTORY_CONSENT_LABEL,
  OPEN_TO_CALLS_HELP,
  OPEN_TO_CALLS_LABEL,
  type CallOrText,
  type DirectorySettings,
} from "@/lib/member-directory";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/**
 * Being in the member directory, and the optional "glad to hear from you"
 * details. On Profile (anyone's, for admins) and on the directory itself.
 * The details open once the consent is ticked.
 */
export function DirectorySettingsForm({
  userId,
  initial,
  onSaved,
}: {
  userId: string;
  initial: DirectorySettings;
  onSaved?: () => void;
}) {
  const router = useRouter();
  const [s, setS] = useState<DirectorySettings>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const set = <K extends keyof DirectorySettings>(key: K, value: DirectorySettings[K]) => {
    setSaved(false);
    setS((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const result = await saveDirectorySettingsAction(userId, s);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setSaved(true);
    onSaved?.();
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-4 text-sm">
      <label className="flex items-start gap-2">
        <Checkbox className="mt-0.5" checked={s.listed} onCheckedChange={(c) => set("listed", c === true)} />
        <span className="flex flex-col gap-0.5">
          <span className="font-medium">{DIRECTORY_CONSENT_LABEL}</span>
          <span className="text-muted-foreground">{DIRECTORY_CONSENT_HELP}</span>
        </span>
      </label>

      {s.listed && (
        <div className="flex flex-col gap-4 rounded-md border p-3">
          <label className="flex items-start gap-2">
            <Checkbox className="mt-0.5" checked={s.openToCalls} onCheckedChange={(c) => set("openToCalls", c === true)} />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">{OPEN_TO_CALLS_LABEL}</span>
              <span className="text-muted-foreground">{OPEN_TO_CALLS_HELP}</span>
            </span>
          </label>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">Good times to reach you (optional)</legend>
            <div className="flex flex-wrap gap-2">
              {CALL_TIMES.map(([key, label]) => {
                const on = s.callTimes.includes(key);
                return (
                  <label
                    key={key}
                    className={cn("flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5", on && "border-foreground bg-accent")}
                  >
                    <Checkbox
                      checked={on}
                      onCheckedChange={(c) =>
                        set("callTimes", c === true ? [...s.callTimes, key] : s.callTimes.filter((t) => t !== key))
                      }
                    />
                    {label}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 font-medium">Call or text? (optional)</legend>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(CALL_OR_TEXT) as CallOrText[]).map((key) => (
                <label
                  key={key}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5",
                    s.callOrText === key && "border-foreground bg-accent",
                  )}
                >
                  <input
                    type="radio"
                    name={`call_or_text_${userId}`}
                    checked={s.callOrText === key}
                    onChange={() => set("callOrText", key)}
                  />
                  {CALL_OR_TEXT[key]}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-1.5">
            <Label htmlFor={`call_note_${userId}`}>A line in your own words (optional)</Label>
            <Textarea
              id={`call_note_${userId}`}
              rows={2}
              maxLength={CALL_NOTE_MAX}
              placeholder="e.g. Happy to talk fishing, or if you just need someone to listen."
              value={s.callNote}
              onChange={(e) => set("callNote", e.target.value)}
            />
          </div>
        </div>
      )}

      {error && <p className="text-red-500">{error}</p>}
      <div className="flex items-center gap-3">
        <Button type="button" size="sm" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving..." : "Save"}
        </Button>
        {saved && <span className="text-muted-foreground">Saved.</span>}
      </div>
    </div>
  );
}
