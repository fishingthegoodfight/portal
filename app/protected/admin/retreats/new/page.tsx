import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { AdminOnlyGate } from "@/components/admin/admin-only-gate";
import { RetreatBuilder } from "@/components/admin/retreat-forms";
import { DEFAULT_PRICE_OPTIONS, EMPTY_ADDRESS, withStandardSessions } from "@/lib/retreat-builder";
import { loadRetreatBuilderOptions } from "../options";

async function NewRetreatLoader() {
  const supabase = await createClient();
  const options = await loadRetreatBuilderOptions(supabase);
  return (
    <RetreatBuilder
      eventId={null}
      initial={{
        name: "",
        regionId: "",
        startDate: "",
        startTime: "15:00",
        endDate: "",
        endTime: "11:00",
        timezone: "America/Denver",
        capacity: "",
        summary: "",
        description: "",
        lodging: EMPTY_ADDRESS,
        saveLodging: true,
        fishing: EMPTY_ADDRESS,
        fishingLatitude: "",
        fishingLongitude: "",
        saveFishing: true,
        photosUrl: "",
        sessions: withStandardSessions([]),
        prices: DEFAULT_PRICE_OPTIONS,
        deposit: "",
        balanceDueDate: "",
        refundPolicy: "",
      }}
      {...options}
    />
  );
}

export default function NewRetreatPage() {
  return (
    <AdminOnlyGate>
      <div className="flex w-full max-w-3xl flex-col gap-6">
        <div>
          <h1 className="text-2xl font-bold">New retreat</h1>
          <p className="text-sm text-muted-foreground">
            Everything about the retreat is on this page. Fill in what you know now (you can come back for the rest), then
            create it. It starts unpublished.
          </p>
        </div>
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
          <NewRetreatLoader />
        </Suspense>
      </div>
    </AdminOnlyGate>
  );
}
