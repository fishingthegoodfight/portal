"use client";

import { useState } from "react";

import { dismissPhotoPromptAction } from "@/lib/actions/profile-photos";
import { PHOTO_PROMPTS, type PhotoPromptKey } from "@/lib/profile-photos";
import { ProfilePhotoEditor } from "@/components/profile-photo-editor";
import { Button } from "@/components/ui/button";

/**
 * An optional "add a photo of yourself" box, worded for where it's shown
 * (PHOTO_PROMPTS). Adding one saves straight away, apart from any form it
 * sits in. With a photo already on file it just says so (and offers to
 * replace it). `dismissible`: a "No thanks" that hides this kind of prompt
 * for good (profiles.photo_prompt_dismissed_at).
 */
export function PhotoPrompt({
  where,
  userId,
  name,
  initials,
  photoUrl,
  dismissible = false,
}: {
  where: PhotoPromptKey;
  userId: string;
  name: string;
  initials: string;
  photoUrl: string | null;
  dismissible?: boolean;
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const copy = PHOTO_PROMPTS[where];
  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3 text-sm">
      {photoUrl ? (
        <p className="font-medium">Thanks, your photo is on file.</p>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="font-medium">{copy.title}</p>
          <p className="text-muted-foreground">{copy.text}</p>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ProfilePhotoEditor userId={userId} name={name} initials={initials} photoUrl={photoUrl} mode="self" size={64} />
        {dismissible && !photoUrl && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setHidden(true);
              void dismissPhotoPromptAction();
            }}
          >
            No thanks
          </Button>
        )}
      </div>
    </div>
  );
}
