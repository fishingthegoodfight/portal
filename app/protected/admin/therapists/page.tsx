import Link from "next/link";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadVerifyList } from "@/lib/therapist-access";
import { addDays, formatDateInZone, todayInZone } from "@/lib/format-date";
import { formatPlainDate, ONBOARDING_STATUS_LABELS } from "@/lib/therapy-support";
import { AdminInviteForm, CancelInviteButton, InviteOneButton } from "@/components/admin/therapist-verify";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const ZONE = "America/Denver";
const BASE = "/protected/admin/therapists";

/** Therapists who've onboarded (to verify first), open invites, and
 * retreat therapists not in the network yet. No clients here. */
async function VerifyLoader() {
  const supabase = await createClient();
  const list = await loadVerifyList(supabase);
  if (!list) return <p className="text-sm text-red-500">Couldn&apos;t load therapists.</p>;
  const toVerify = list.therapists.filter((t) => t.status === "submitted").length;
  // Licenses expiring within 60 days.
  const soon = addDays(todayInZone("America/Denver"), 60);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>
            Therapists{toVerify > 0 && <span className="font-normal text-muted-foreground"> · {toVerify} to verify</span>}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {list.therapists.length === 0 ? (
            <p className="text-sm text-muted-foreground">No one has onboarded yet.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {list.therapists.map((t) => (
                <li key={t.id}>
                  <Link
                    href={`${BASE}/${t.id}`}
                    className="grid gap-2 rounded-md border p-3 text-sm hover:bg-accent sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-medium">
                        {t.name}
                        {t.credentials && <span className="font-normal text-muted-foreground">, {t.credentials}</span>}
                      </span>
                      <span className="text-muted-foreground">
                        {[t.practice, t.licenses.map((l) => `${l.type} ${l.state}`).join(", ")].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2 sm:justify-end">
                      {t.listed_now && <Badge variant="outline">Listed</Badge>}
                      {t.listed && !t.listed_now && t.status === "verified" && <Badge variant="outline">Listing stale</Badge>}
                      {t.accepts_scholarship && <Badge variant="outline">Scholarship</Badge>}
                      {t.accepts_scholarship && !t.w9_received && <Badge variant="outline">W-9 pending</Badge>}
                      {t.check_due && <Badge variant="outline">License check due</Badge>}
                      {t.license_lapsed_on && t.status !== "verified" && <Badge variant="outline">License expired</Badge>}
                      {t.status === "verified" && t.license_expires_on && t.license_expires_on <= soon && (
                        <Badge variant="outline">License expires {formatPlainDate(t.license_expires_on)}</Badge>
                      )}
                      <Badge variant={t.status === "submitted" ? "default" : "secondary"}>{ONBOARDING_STATUS_LABELS[t.status]}</Badge>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Invite a therapist</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            They get an email about the directory and the scholarship, with a link to join. (Members invite their own
            therapists from their Support page.)
          </p>
          <AdminInviteForm />
          {list.invites.length > 0 && (
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Waiting to join</span>
              <ul className="flex flex-col divide-y text-sm">
                {list.invites.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      {i.therapist_name} · {i.email}
                      <span className="text-muted-foreground">
                        {" "}
                        · {i.kind === "member" ? "invited by a member" : "invited by FTGF"}, last sent{" "}
                        {formatDateInZone(i.last_sent_at, ZONE)}
                        {i.send_count > 1 && ` (${i.send_count} times)`}
                      </span>
                    </span>
                    {i.kind === "admin" && (
                      <span className="flex items-center gap-1">
                        <InviteOneButton name={i.therapist_name} email={i.email} again />
                        <CancelInviteButton inviteId={i.id} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Retreat therapists not in the network yet</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          {list.retreat_therapists.length === 0 ? (
            <p className="text-muted-foreground">Every approved retreat therapist has a therapist profile.</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {list.retreat_therapists.map((r) => (
                <li key={r.user_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span>
                    {r.name} · {r.email}
                    {r.invited_at && <span className="text-muted-foreground"> · invited {formatDateInZone(r.invited_at, ZONE)}</span>}
                  </span>
                  <InviteOneButton name={r.name} email={r.email} again={r.invited_at !== null} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function TherapistVerifyPage() {
  return (
    <div className="flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">Therapists</h1>
        <p className="text-sm text-muted-foreground">
          Check each therapist&apos;s license before they&apos;re listed or see FTGF clients. Clients and payments live in
          Therapy Support.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <VerifyLoader />
      </Suspense>
    </div>
  );
}
