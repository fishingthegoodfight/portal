"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

import { Button } from "@/components/ui/button";

/**
 * The roster's "Walk-up QR code": a large code a walk-up scans with their
 * own phone to check themselves in (/check-in/<token>, lib/self-checkin.ts),
 * so the lead doesn't type anything and several people can check in at
 * once. Big enough to scan from the lead's phone held up at the table, and
 * downloadable to print and tape to the table.
 */
export function WalkupQrDialog({
  url,
  eventName,
  windowLabel,
  onClose,
}: {
  url: string;
  eventName: string;
  /** When the code works (selfCheckinWindowLabel). */
  windowLabel: string;
  onClose: () => void;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let current = true;
    QRCode.toDataURL(url, { width: 1024, margin: 2, errorCorrectionLevel: "M" })
      .then((dataUrl) => current && setQr(dataUrl))
      .catch(() => current && setQr(null));
    return () => {
      current = false;
    };
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard (e.g. not a secure context): nothing else to do.
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center overflow-y-auto bg-white p-4 text-black">
      <div className="flex w-full max-w-md flex-1 flex-col items-center gap-4 py-4 text-center">
        <p className="text-2xl font-bold">Scan to check in</p>
        <p className="text-base">{eventName}</p>
        {qr ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data: URL made in the browser
          <img src={qr} alt="Check-in QR code" className="aspect-square w-full max-w-sm" />
        ) : (
          <div className="flex aspect-square w-full max-w-sm items-center justify-center text-sm text-neutral-500">
            Making the code...
          </div>
        )}
        <p className="text-sm text-neutral-700">
          Point your phone&apos;s camera at the code. You&apos;ll fill in a short form and sign the
          waiver, and you&apos;re checked in.
        </p>
        <p className="text-xs text-neutral-500">{windowLabel}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={copy}>
            {copied ? "Copied" : "Copy link"}
          </Button>
          {qr && (
            <Button asChild variant="outline" size="sm">
              <a href={qr} download="walk-up-check-in-qr.png">
                Download to print
              </a>
            </Button>
          )}
        </div>
        <Button type="button" className="mt-auto h-11 w-full" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}
