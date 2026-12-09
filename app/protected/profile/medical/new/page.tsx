import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { HealthHistoryForm } from "@/components/health-history-form";
import { formatPhoneNumber } from "@/lib/phone";
import { safeNext } from "@/lib/safe-next";
import { missingDetailsFields } from "@/lib/core-profile";
import { sectionsForEvent } from "@/lib/registration-sections";
import { RegistrationSteps, registrationSteps } from "@/components/retreats/registration-steps";

async function NewHealthFormLoader({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) redirect("/auth/login");
  const userId = data.claims.sub as string;

  // Only the profile's emergency contacts are pre-filled (they're the live,
  // roster-visible ones). Nothing from an earlier form is.
  const { data: profile } = await supabase
    .from("profiles")
    .select(
      "first_name, last_name, phone, chapter, emergency_contact, emergency_phone, emergency_contact_relationship, emergency_contact_2, emergency_phone_2, emergency_contact_2_relationship",
    )
    .eq("id", userId)
    .maybeSingle();

  // Part of a retreat registration: its step list stays across the top.
  const returnTo = safeNext(next);
  const registering = returnTo?.match(/^\/protected\/retreats\/(\d+)\/register(?:\?(.*))?$/) ?? null;
  let steps: React.ReactNode = null;
  if (registering) {
    const eventId = Number(registering[1]);
    const { data: retreat } = await supabase
      .from("events")
      .select("name, registration_sections")
      .eq("id", eventId)
      .maybeSingle();
    if (retreat) {
      const keys = registrationSteps({
        missingContact:
          missingDetailsFields({
            first_name: (profile?.first_name as string | null) ?? "",
            last_name: (profile?.last_name as string | null) ?? "",
            phone: (profile?.phone as string | null) ?? "",
            chapter: (profile?.chapter as string | null) ?? "",
          }).length > 0,
        asksWaiver: sectionsForEvent((retreat.registration_sections as string[] | null) ?? []).some((x) => x.kind === "waiver"),
      });
      const price = new URLSearchParams(registering[2] ?? "").get("price");
      const here = keys.indexOf("health");
      steps = (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">Registering for {retreat.name as string}</p>
          <RegistrationSteps
            steps={keys}
            current="health"
            reached={here}
            isDone={(_k, i) => i < here}
            hrefFor={(k) => {
              const q = new URLSearchParams({ step: k });
              if (price) q.set("price", price);
              return `/protected/retreats/${eventId}/register?${q.toString()}`;
            }}
          />
        </div>
      );
    }
  }

  return (
    <>
      {steps}
      <HealthHistoryForm
      returnTo={returnTo ?? "/protected/profile/medical"}
      contacts={{
        emergencyContactName: profile?.emergency_contact ?? "",
        emergencyContactPhone: formatPhoneNumber(profile?.emergency_phone ?? ""),
        emergencyContactRelationship: profile?.emergency_contact_relationship ?? "",
        emergencyContact2Name: profile?.emergency_contact_2 ?? "",
        emergencyContact2Phone: formatPhoneNumber(profile?.emergency_phone_2 ?? ""),
        emergencyContact2Relationship: profile?.emergency_contact_2_relationship ?? "",
      }}
      />
    </>
  );
}

export default function NewHealthFormPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-2xl">
      <h1 className="font-bold text-2xl">Health form</h1>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <NewHealthFormLoader searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
