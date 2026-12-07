"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { setProfilePhotoAction } from "@/lib/actions/profile-photos";
import { PROFILE_PHOTO_SIDE, PROFILE_PHOTOS_BUCKET } from "@/lib/profile-photos";
import { createClient } from "@/lib/supabase/client";
import { PersonAvatar } from "@/components/person-avatar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A photo cropped to its centre square and shrunk to PROFILE_PHOTO_SIDE,
 * as JPEG: a phone photo becomes a few dozen KB. */
async function squarePhoto(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This browser can't open that file. Try a JPEG or PNG.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const out = Math.min(PROFILE_PHOTO_SIDE, side);
  const canvas = document.createElement("canvas");
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't prepare the photo.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, out, out);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("Couldn't prepare the photo.");
  return blob;
}

/**
 * Add, replace or remove someone's photo. `self`: their own (profile page).
 * `leader`: someone else's, which asks first that they've said it's OK. On
 * a phone, choosing a photo offers the camera.
 */
export function ProfilePhotoEditor({
  userId,
  name,
  initials,
  photoUrl,
  mode,
  size = 96,
  compact = false,
}: {
  userId: string;
  name: string;
  initials: string;
  photoUrl: string | null;
  mode: "self" | "leader";
  size?: number;
  /** Buttons only, small (roster rows). */
  compact?: boolean;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [okd, setOkd] = useState(mode === "self");
  const [busy, setBusy] = useState<null | "upload" | "remove">(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const upload = async (file: File | undefined) => {
    if (!file || busy) return;
    setMessage(null);
    if (!file.type.startsWith("image/") && !/\.(heic|heif)$/i.test(file.name)) {
      return setMessage({ kind: "error", text: "That isn't a photo. Choose a JPEG or PNG." });
    }
    setBusy("upload");
    try {
      const blob = await squarePhoto(file);
      const path = `${userId}/${crypto.randomUUID()}.jpg`;
      const { error } = await createClient()
        .storage.from(PROFILE_PHOTOS_BUCKET)
        .upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
      if (error) throw new Error(`The upload didn't go through: ${error.message}`);
      const result = await setProfilePhotoAction(userId, path);
      if (!result.ok) throw new Error(result.error);
      setMessage({ kind: "ok", text: "Photo saved." });
      router.refresh();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "Something went wrong." });
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const remove = async () => {
    if (busy || !window.confirm(mode === "self" ? "Remove your photo?" : `Remove ${name}'s photo?`)) return;
    setBusy("remove");
    setMessage(null);
    const result = await setProfilePhotoAction(userId, null);
    setBusy(null);
    if (!result.ok) return setMessage({ kind: "error", text: result.error });
    setMessage({ kind: "ok", text: "Photo removed." });
    router.refresh();
  };

  const buttons = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={cn(compact && "h-7 px-2 text-xs")}
        disabled={busy !== null || !okd}
        onClick={() => inputRef.current?.click()}
      >
        {busy === "upload" ? "Uploading..." : photoUrl ? "Replace photo" : mode === "self" ? "Add a photo" : "Add photo"}
      </Button>
      {photoUrl && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={cn(compact && "h-7 px-2 text-xs")}
          disabled={busy !== null}
          onClick={remove}
        >
          {busy === "remove" ? "Removing..." : "Remove"}
        </Button>
      )}
    </div>
  );

  return (
    <div className={cn("flex gap-3", compact ? "flex-col" : "items-center")}>
      {!compact && <PersonAvatar url={photoUrl} initials={initials} size={size} />}
      <div className="flex flex-col gap-2 text-sm">
        {mode === "leader" && !photoUrl && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={okd} onChange={(e) => setOkd(e.target.checked)} disabled={busy !== null} />
            {name.split(" ")[0] || "They"} said it&apos;s OK to add a photo
          </label>
        )}
        {buttons}
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void upload(e.target.files?.[0])}
        />
        {message && (
          <p className={cn("text-xs", message.kind === "ok" ? "text-green-700" : "text-red-500")}>{message.text}</p>
        )}
      </div>
    </div>
  );
}
