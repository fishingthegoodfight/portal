"use server";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { EVENT_PHOTOS_BUCKET, isEventPhotoPathFor } from "@/lib/event-photos";

export type EventPhotoResult = { ok: true; updated: number } | { ok: false; error: string };

/**
 * Deletes the stored files no event points at any more. A series can share
 * one file, so a file only goes once nothing uses it. Service role: storage
 * deletes aren't granted to managers for files outside their own event's
 * folder, and a shared file sits in the folder of the event it was first
 * uploaded for. Best effort; a leftover file is harmless.
 */
async function deleteUnusedPhotos(paths: string[]) {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return;
  try {
    const admin = createAdminClient();
    const { data: stillUsed } = await admin.from("events").select("photo_path").in("photo_path", unique);
    const used = new Set((stillUsed ?? []).map((row) => row.photo_path as string));
    const unused = unique.filter((p) => !used.has(p));
    if (unused.length > 0) await admin.storage.from(EVENT_PHOTOS_BUCKET).remove(unused);
  } catch {
    // Leave it: an unused file costs a little storage, nothing else.
  }
}

/**
 * Sets an event's cover photo after the browser has uploaded it into that
 * event's folder (storage policy: managers of the event only). With
 * applyToSeries, the series' other upcoming events get the same photo too,
 * as far as the caller manages them (the events update policies decide).
 */
export async function setEventPhotoAction(input: {
  eventId: number;
  path: string;
  applyToSeries: boolean;
}): Promise<EventPhotoResult> {
  const supabase = await createClient();
  const { eventId, path } = input;
  if (!Number.isInteger(eventId) || !isEventPhotoPathFor(eventId, path)) {
    return { ok: false, error: "Upload the photo again." };
  }
  const { data: allowed } = await supabase.rpc("can_manage_event", { p_event_id: eventId });
  if (!allowed) return { ok: false, error: "You don't manage this event." };

  const { data: event, error: loadError } = await supabase
    .from("events")
    .select("id, series_id, photo_path")
    .eq("id", eventId)
    .maybeSingle();
  if (loadError || !event) return { ok: false, error: loadError?.message ?? "Event not found." };

  const oldPaths: string[] = [];
  if (event.photo_path) oldPaths.push(event.photo_path as string);

  const { error } = await supabase.from("events").update({ photo_path: path }).eq("id", eventId);
  if (error) return { ok: false, error: error.message };
  let updated = 1;

  if (input.applyToSeries && event.series_id) {
    const { data: siblings } = await supabase
      .from("events")
      .select("id, photo_path")
      .eq("series_id", event.series_id)
      .neq("id", eventId)
      .gte("starts_at", new Date().toISOString());
    const ids = (siblings ?? []).map((s) => s.id as number);
    if (ids.length > 0) {
      const { data: changed, error: seriesError } = await supabase
        .from("events")
        .update({ photo_path: path })
        .in("id", ids)
        .select("id");
      if (seriesError) {
        return { ok: false, error: `Saved for this event, but not the rest of the series: ${seriesError.message}` };
      }
      const changedIds = new Set((changed ?? []).map((c) => c.id as number));
      updated += changedIds.size;
      for (const s of siblings ?? []) {
        if (changedIds.has(s.id as number) && s.photo_path) oldPaths.push(s.photo_path as string);
      }
    }
  }

  await deleteUnusedPhotos(oldPaths.filter((p) => p !== path));
  return { ok: true, updated };
}

/** Takes the cover photo off an event (the file goes once nothing uses it). */
export async function removeEventPhotoAction(eventId: number): Promise<EventPhotoResult> {
  const supabase = await createClient();
  if (!Number.isInteger(eventId)) return { ok: false, error: "Event not found." };
  const { data: allowed } = await supabase.rpc("can_manage_event", { p_event_id: eventId });
  if (!allowed) return { ok: false, error: "You don't manage this event." };

  const { data: event } = await supabase.from("events").select("photo_path").eq("id", eventId).maybeSingle();
  const { error } = await supabase.from("events").update({ photo_path: null }).eq("id", eventId);
  if (error) return { ok: false, error: error.message };
  if (event?.photo_path) await deleteUnusedPhotos([event.photo_path as string]);
  return { ok: true, updated: 1 };
}
