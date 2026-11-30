/**
 * Event cover photos: one per event, in the public event-photos bucket
 * under "<event id>/…" (see the 2026-11-30 "Event photos" entry in
 * schema-changes.sql). events.photo_path holds the object's path; several
 * events of a series can point at the same file.
 */
export const EVENT_PHOTOS_BUCKET = "event-photos";

/** What the bucket accepts. The upload panel turns everything into JPEG. */
export const EVENT_PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif";

/** Longest side after the browser shrinks a photo before upload. */
export const EVENT_PHOTO_MAX_SIDE = 1600;

/** The public URL of a stored photo, or null for none. */
export function eventPhotoUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${base.replace(/\/$/, "")}/storage/v1/object/public/${EVENT_PHOTOS_BUCKET}/${encoded}`;
}

/** A path the app would have written for this event: "<id>/<name>.jpg". */
export function isEventPhotoPathFor(eventId: number, path: string): boolean {
  return new RegExp(`^${eventId}/[A-Za-z0-9_-]{1,80}\\.(jpg|jpeg|png|webp|gif)$`).test(path);
}
