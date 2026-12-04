import Link from "next/link";

import { AdminOnlyGate } from "@/components/admin/admin-only-gate";
import { RetreatAttendanceImport } from "@/components/admin/retreat-attendance-import";

// Server Actions on this page take the page's limit: a chunk of new
// accounts and retreats can take a while.
export const maxDuration = 120;

export default function RetreatImportPage() {
  return (
    <AdminOnlyGate>
      <div className="flex w-full max-w-3xl flex-col gap-8">
        <div>
          <Link href="/protected/admin/retreats" className="text-sm text-muted-foreground underline underline-offset-4">
            ← Retreats
          </Link>
          <h1 className="mt-2 mb-1 text-2xl font-bold">Import past retreats</h1>
          <p className="text-sm text-muted-foreground">
            Bring past retreat participants in from the retreat spreadsheet. Each retreat shows in their history and
            counts in Members like a check-in, whether or not they&apos;ve ever signed in. Nothing is written until you
            confirm the preview, and importing the same file again changes nothing. No emails are sent.
          </p>
        </div>
        <RetreatAttendanceImport />
      </div>
    </AdminOnlyGate>
  );
}
