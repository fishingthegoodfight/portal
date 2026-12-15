"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { saveMyBioAction } from "@/lib/actions/my-bio";
import { BIO_AUDIENCE, BIO_GUIDANCE, BIO_MAX_CHARS, THERAPIST_BIO_GUIDANCE } from "@/lib/retreat-volunteers";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** The bio box itself: guidance (a therapist's asks for their professional
 * background), the text and a counter. Saved by whoever uses it. */
export function BioField({
  value,
  onChange,
  therapist = false,
  required = false,
}: {
  value: string;
  onChange: (value: string) => void;
  therapist?: boolean;
  required?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="bio">Your bio{required ? "" : " (optional)"}</Label>
      <p className="text-sm text-muted-foreground">{therapist ? THERAPIST_BIO_GUIDANCE : BIO_GUIDANCE}</p>
      <Textarea id="bio" rows={5} maxLength={BIO_MAX_CHARS} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="text-xs text-muted-foreground">
        {value.length}/{BIO_MAX_CHARS} · {BIO_AUDIENCE}
      </span>
    </div>
  );
}

/** The bio on someone's own profile page, with its own Save. */
export function BioEditor({ initial, therapist = false }: { initial: string; therapist?: boolean }) {
  const router = useRouter();
  const [bio, setBio] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    const result = await saveMyBioAction(bio);
    setBusy(false);
    if (!result.ok) return setMessage({ ok: false, text: result.error });
    setSaved(bio.trim());
    setMessage({ ok: true, text: "Saved." });
    router.refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <BioField
        value={bio}
        therapist={therapist}
        onChange={(v) => {
          setBio(v);
          setMessage(null);
        }}
      />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button type="button" size="sm" variant="outline" disabled={busy || bio.trim() === saved} onClick={save}>
          {busy ? "Saving..." : "Save bio"}
        </Button>
        {message && <span className={message.ok ? "text-green-700" : "text-red-500"}>{message.text}</span>}
      </div>
    </div>
  );
}
