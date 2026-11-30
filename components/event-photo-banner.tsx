import { eventPhotoUrl } from "@/lib/event-photos";

/** The event's cover photo across the top of its public page; nothing when
 * it has none. Sits first inside a Card (which clips the corners). */
export function EventPhotoBanner({ path }: { path: string | null }) {
  const url = eventPhotoUrl(path);
  if (!url) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a Supabase public URL, already sized on upload
    <img src={url} alt="" className="aspect-[16/9] w-full rounded-t-xl object-cover" />
  );
}
