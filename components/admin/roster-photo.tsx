"use client";

import { useState } from "react";

import { initialsOf } from "@/lib/profile-photos";
import { PersonAvatar } from "@/components/person-avatar";
import { ProfilePhotoEditor } from "@/components/profile-photo-editor";

/**
 * A roster row's photo: their face (or initials) beside the name. Tapping
 * it opens adding or replacing it, for a lead at check-in, with the
 * person's OK. Rendered inside a wrapping flex row: the editor takes its
 * own line under the name.
 */
export function RosterPhoto({
  userId,
  firstName,
  lastName,
  photoUrl,
}: {
  userId: string;
  firstName: string;
  lastName: string;
  photoUrl: string | null;
}) {
  const [open, setOpen] = useState(false);
  const name = `${firstName} ${lastName}`.trim();
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={photoUrl ? `${name}'s photo: change it` : `Add a photo of ${name}`}
        aria-expanded={open}
      >
        <PersonAvatar url={photoUrl} initials={initialsOf(firstName, lastName, name)} size={40} />
      </button>
      {open && (
        <span className="order-last basis-full pt-1 font-normal">
          <ProfilePhotoEditor userId={userId} name={name} initials="" photoUrl={photoUrl} mode="leader" compact />
        </span>
      )}
    </>
  );
}
