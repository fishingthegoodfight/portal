"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { setWelcomeCallAction } from "@/lib/actions/retreat-welcome-call";

/** "Mark done" / "Undo" beside a registration's welcome call. */
export function WelcomeCallToggle({ registrationId, done }: { registrationId: number; done: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    setBusy(true);
    setError(null);
    const result = await setWelcomeCallAction(registrationId, !done);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    router.refresh();
  };
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={toggle}
        className="font-medium underline-offset-4 hover:underline disabled:opacity-50"
      >
        {busy ? "Saving..." : done ? "Undo" : "Mark done"}
      </button>
      {error && <span className="text-red-500">{error}</span>}
    </>
  );
}
