"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { myW9LinkAction, setMyW9Action } from "@/lib/actions/therapist";
import { IRS_W9_URL, W9_ACCEPT, W9_BUCKET, w9Extension, w9FileProblem } from "@/lib/therapist-w9";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Uploads a W-9 to the therapist's own folder; returns its path. */
export async function uploadW9(userId: string, file: File): Promise<{ path: string } | { error: string }> {
  const problem = w9FileProblem(file);
  if (problem) return { error: problem };
  const path = `${userId}/w9_${Date.now()}.${w9Extension(file)}`;
  const { error } = await createClient().storage.from(W9_BUCKET).upload(path, file, { contentType: file.type });
  if (error) return { error: `Your W-9 didn't upload: ${error.message}` };
  return { path };
}

/** The file picker, with where to get a blank form. */
export function W9FileInput({
  id,
  onChange,
  required,
}: {
  id: string;
  onChange: (file: File | null) => void;
  required: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Input id={id} type="file" accept={W9_ACCEPT} required={required} onChange={(e) => onChange(e.target.files?.[0] ?? null)} />
      <p className="text-xs text-muted-foreground">
        A completed, signed and dated W-9, as a PDF or a clear photo. Need a blank one?{" "}
        <a href={IRS_W9_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          The IRS form
        </a>
        . Only you and FTGF&apos;s Therapy Support team can open it.
      </p>
    </div>
  );
}

/** Opens their own W-9 (a short-lived link). */
export function ViewMyW9Button() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const result = await myW9LinkAction();
          setBusy(false);
          if (!result.ok) return setError(result.error);
          window.open(result.data.url, "_blank", "noopener,noreferrer");
        }}
      >
        {busy ? "Opening..." : "View my W-9"}
      </Button>
      {error && <span className="text-xs text-red-500">{error}</span>}
    </span>
  );
}

/** On the therapist page: replace the W-9 (or upload the one that's needed). */
export function ReplaceW9Form({ userId, needed }: { userId: string; needed: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(needed);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <div>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
          Replace my W-9
        </Button>
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return setError("Choose your W-9 file.");
        setBusy(true);
        setError(null);
        const up = await uploadW9(userId, file);
        if ("error" in up) {
          setBusy(false);
          return setError(up.error);
        }
        const result = await setMyW9Action(up.path);
        setBusy(false);
        if (!result.ok) return setError(result.error);
        setFile(null);
        setOpen(false);
        router.refresh();
      }}
    >
      <W9FileInput id="w9_replace" onChange={setFile} required />
      {error && <p className="text-sm text-red-500">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Uploading..." : "Upload W-9"}
        </Button>
        {!needed && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
