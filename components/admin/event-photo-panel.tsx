"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ImagePlus } from "lucide-react";

import { removeEventPhotoAction, setEventPhotoAction } from "@/lib/actions/event-photos";
import { EVENT_PHOTO_ACCEPT, EVENT_PHOTO_MAX_SIDE, EVENT_PHOTOS_BUCKET } from "@/lib/event-photos";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** Shrinks a photo to EVENT_PHOTO_MAX_SIDE on its longest side, as JPEG, so
 * a 12 MB phone photo becomes a few hundred KB that loads fast in a tile. */
async function shrinkPhoto(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This browser can't open that file. Try a JPEG or PNG.");
  }
  const scale = Math.min(1, EVENT_PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't prepare the photo.");
  ctx.fillStyle = "#fff"; // a transparent PNG gets a white background, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("Couldn't prepare the photo.");
  return blob;
}

/**
 * The event's cover photo, on its admin page: shown as a tile on the public
 * events list and at the top of its public page. Choosing (or dropping) a
 * photo saves it straight away; there's no separate Save.
 */
export function EventPhotoPanel({
  eventId,
  photoUrl,
  inSeries,
  description = "Shown on the public events list (and its embed on the website) and at the top of the event's public page. A wide photo works best.",
}: {
  eventId: number;
  photoUrl: string | null;
  /** Where the photo shows, under the card's title. */
  description?: string;
  /** Offer "use it for the rest of the series too". */
  inSeries: boolean;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [applyToSeries, setApplyToSeries] = useState(false);
  const [busy, setBusy] = useState<null | "upload" | "remove">(null);
  const [dragging, setDragging] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const upload = async (file: File | undefined) => {
    if (!file || busy) return;
    setMessage(null);
    if (!file.type.startsWith("image/") && !/\.(heic|heif)$/i.test(file.name)) {
      return setMessage({ kind: "error", text: "That isn't a photo. Choose a JPEG or PNG." });
    }
    setBusy("upload");
    try {
      const blob = await shrinkPhoto(file);
      const path = `${eventId}/${crypto.randomUUID()}.jpg`;
      const { error: uploadError } = await createClient()
        .storage.from(EVENT_PHOTOS_BUCKET)
        .upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
      if (uploadError) throw new Error(`The upload didn't go through: ${uploadError.message}`);
      const result = await setEventPhotoAction({ eventId, path, applyToSeries: inSeries && applyToSeries });
      if (!result.ok) throw new Error(result.error);
      setMessage({
        kind: "ok",
        text: result.updated > 1 ? `Photo saved for this event and ${result.updated - 1} more in the series.` : "Photo saved.",
      });
      router.refresh();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "Something went wrong." });
    } finally {
      setBusy(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const remove = async () => {
    if (busy || !window.confirm("Remove this event's photo?")) return;
    setBusy("remove");
    setMessage(null);
    const result = await removeEventPhotoAction(eventId);
    setBusy(null);
    if (!result.ok) return setMessage({ kind: "error", text: result.error });
    setMessage({ kind: "ok", text: "Photo removed." });
    router.refresh();
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Event photo</CardTitle>
        <p className="text-sm text-muted-foreground">
          {description}
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void upload(e.dataTransfer.files?.[0]);
          }}
          disabled={busy !== null}
          className={cn(
            "relative flex aspect-[16/9] w-full max-w-md items-center justify-center overflow-hidden rounded-md border border-dashed bg-muted/40 text-sm text-muted-foreground transition-colors hover:bg-muted",
            dragging && "border-foreground bg-muted",
          )}
          aria-label={photoUrl ? "Replace the event photo" : "Add an event photo"}
        >
          {photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- a Supabase public URL, already sized on upload
            <img src={photoUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-2">
              <ImagePlus className="h-6 w-6" aria-hidden />
              Click to choose a photo, or drop one here
            </span>
          )}
          {busy === "upload" && (
            <span className="absolute inset-0 flex items-center justify-center bg-background/70 font-medium text-foreground">
              Uploading...
            </span>
          )}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={EVENT_PHOTO_ACCEPT}
          className="hidden"
          onChange={(e) => void upload(e.target.files?.[0])}
        />
        {inSeries && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={applyToSeries}
              onChange={(e) => setApplyToSeries(e.target.checked)}
              disabled={busy !== null}
            />
            Also use it for the upcoming events in this series
          </label>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => inputRef.current?.click()}>
            {photoUrl ? "Replace photo" : "Choose photo"}
          </Button>
          {photoUrl && (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={remove}>
              {busy === "remove" ? "Removing..." : "Remove"}
            </Button>
          )}
        </div>
        {message && (
          <p className={cn("text-sm", message.kind === "ok" ? "text-green-700" : "text-red-500")}>{message.text}</p>
        )}
      </CardContent>
    </Card>
  );
}
