import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { loadMySupportRequests } from "@/lib/therapy-access";
import { loadSupportContext } from "@/lib/therapist-access";
import { addDays, formatDateInZone, todayInZone } from "@/lib/format-date";
import {
  formatCents,
  formatPlainDate,
  PARTICIPANT_SHARE_DOLLARS,
  PARTNER_NAME,
  PROGRAM_LABELS,
  SESSIONS_PER_APPROVAL,
  shortName,
  STATUS_LABELS,
  type OwnSupportRequest,
} from "@/lib/therapy-support";
import {
  InviteTherapistForm,
  PartnerRequestForm,
  ResendInviteButton,
  ResignReleaseForm,
  ScholarshipDetailsForm,
  SupportRenewalButton,
  WithdrawReleaseButton,
  WithdrawRequestButton,
} from "@/components/support-request-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const ZONE = "America/Denver";
const OPEN_STATUSES = new Set([
  "awaiting_therapist",
  "member_details",
  "therapist_review",
  "submitted",
  "approved",
  "waitlisted",
]);
const DIRECTORY = "/protected/support/therapists";

/** Where one request is up to, and what he can do about it. */
function RequestBody({ r, myName }: { r: OwnSupportRequest; myName: string }) {
  const therapist = r.therapistName ?? "your therapist";
  const cancellable = ["awaiting_therapist", "member_details", "therapist_review", "submitted", "waitlisted"].includes(r.status);

  return (
    <div className="flex flex-col gap-3 text-sm">
      {r.status === "awaiting_therapist" &&
        (r.therapistJoined ? (
          r.therapistStatus === "verified" && !r.therapistTakesScholarship ? (
            <p>
              {therapist} has joined our network but isn&apos;t set up for FTGF scholarship clients yet. Ask them to
              choose &ldquo;Yes&rdquo; under FTGF scholarship in their profile, or cancel this and choose someone else.
            </p>
          ) : r.therapistStatus === "inactive" ? (
            <p>{therapist} can&apos;t take FTGF scholarship clients right now. Please cancel this and choose someone else.</p>
          ) : (
            <p>{therapist} has joined our network. We&apos;re verifying their license, and we&apos;ll email you when it&apos;s your turn.</p>
          )
        ) : r.invite ? (
          <>
            <p>
              We emailed {r.invite.therapistName} ({r.invite.email}) an invite to join on{" "}
              {formatDateInZone(r.invite.lastSentAt, ZONE)}
              {r.invite.sendCount > 1 && ` (sent ${r.invite.sendCount} times)`}. Once they&apos;ve joined and we&apos;ve
              verified their license, we&apos;ll email you for the next step. It can help to mention it at your next
              session.
            </p>
            <ResendInviteButton requestId={r.id} />
          </>
        ) : (
          <>
            <p>
              Before we can renew, {therapist} needs to join our therapist network (it&apos;s new). Send them an invite:
            </p>
            <InviteTherapistForm
              requestId={r.id}
              initialName={r.therapistName ?? ""}
              initialEmail={r.therapistEmail ?? ""}
              myName={myName}
            />
          </>
        ))}

      {r.status === "member_details" && (
        <>
          <p>{therapist} is all set. Your part takes a couple of minutes.</p>
          <ScholarshipDetailsForm requestId={r.id} therapistName={r.therapistName ?? "your therapist"} />
        </>
      )}

      {r.status === "therapist_review" && (
        <p>
          Thanks. We&apos;ve asked {therapist} to confirm you&apos;re their client. Then our team reviews it and emails
          you.
        </p>
      )}

      {(r.status === "submitted" || r.status === "waitlisted") && (
        <p className="text-muted-foreground">
          Our team is reviewing it. We&apos;ll email you whenever its status changes.
        </p>
      )}

      {r.contributionCents !== null && r.ftgfCents !== null && ["therapist_review", "submitted", "waitlisted", "approved"].includes(r.status) && (
        <p className="text-muted-foreground">
          You pay {therapist} {formatCents(r.contributionCents)} a session; FTGF pays them {formatCents(r.ftgfCents)}
          {r.status === "approved" ? "" : " once approved"}.
        </p>
      )}

      {r.sessionsApproved !== null && (
        <span className="text-muted-foreground">
          {r.sessionsUsed} of {r.sessionsApproved} sessions used
        </span>
      )}

      {r.program === "scholarship" && <ReleaseStatus r={r} />}

      {r.closedStale && (
        <p className="text-muted-foreground">
          This approval closed after 6 months without a session. If you&apos;d like FTGF&apos;s help again, ask for more
          below.
        </p>
      )}

      {r.status === "withdrawn" && (
        <p className="text-muted-foreground">
          {r.withdrawnReason === "therapist_declined"
            ? `${therapist} wasn't able to take this on through FTGF. You can start a new request with someone else.`
            : "You cancelled this request."}
        </p>
      )}

      {r.canRenew && <SupportRenewalButton previousId={r.id} scholarship={r.program === "scholarship"} />}
      {cancellable && <WithdrawRequestButton requestId={r.id} />}
    </div>
  );
}

/** His release on a scholarship request: until when it lets his therapist
 * share session dates, signing it again when it's ending, ended or
 * withdrawn, and withdrawing it. */
function ReleaseStatus({ r }: { r: OwnSupportRequest }) {
  const live = ["therapist_review", "submitted", "waitlisted", "approved"].includes(r.status);
  if (!live || !r.releaseSignedAt) return null;
  const therapist = r.therapistName ?? "your therapist";
  const today = todayInZone(ZONE);
  const ended = r.releaseEndsOn !== null && r.releaseEndsOn < today;
  const endingSoon = r.releaseEndsOn !== null && !ended && r.releaseEndsOn <= addDays(today, 30);
  if (r.releaseWithdrawn || ended || endingSoon) {
    return (
      <div className="flex flex-col gap-2">
        <p className={endingSoon ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400"}>
          {r.releaseWithdrawn
            ? `You withdrew your release, so ${therapist} can't confirm your sessions to FTGF and FTGF can't help pay for them. Sign it again to pick back up.`
            : ended
              ? `Your release ended on ${formatPlainDate(r.releaseEndsOn!)}, so FTGF can't help pay for sessions until you sign it again.`
              : `Your release ends on ${formatPlainDate(r.releaseEndsOn!)}. Please sign it again so FTGF can keep helping.`}
        </p>
        <ResignReleaseForm requestId={r.id} therapistName={therapist} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {r.releaseEndsOn && (
        <p className="text-xs text-muted-foreground">
          Your release lets {therapist} confirm your session dates to FTGF until {formatPlainDate(r.releaseEndsOn)}.
          We&apos;ll remind you to sign it again before then.
        </p>
      )}
      {r.status === "approved" && <WithdrawReleaseButton requestId={r.id} therapistName={therapist} />}
    </div>
  );
}

/**
 * The participant's side of Therapy Support: his requests and where each
 * is up to, the scholarship (starting with his therapist), and, for
 * Colorado residents, free intern sessions.
 */
async function SupportLoader() {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) redirect("/auth/login");
  const userId = data.claims.sub as string;

  const [requests, context, { data: me }] = await Promise.all([
    loadMySupportRequests(supabase),
    loadSupportContext(supabase),
    supabase.from("profiles").select("first_name, last_name").eq("id", userId).maybeSingle(),
  ]);
  const hasOpen = requests.some((r) => OPEN_STATUSES.has(r.status));
  const fullName = [me?.first_name, me?.last_name].filter(Boolean).join(" ");
  const myName = fullName ? shortName(fullName) : "one of our members";

  return (
    <div className="flex flex-col gap-6">
      {requests.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Your requests</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {requests.map((r) => (
              <div key={r.id} className="flex flex-col gap-2 border-b pb-4 last:border-b-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    {r.program === "partner" ? `Intern sessions with ${PARTNER_NAME}` : PROGRAM_LABELS[r.program]}
                    {r.isRenewal && " (renewal)"}
                    {r.program === "scholarship" && r.therapistName && ` · ${r.therapistName}`} · started{" "}
                    {formatDateInZone(r.submittedAt, ZONE)}
                  </span>
                  <Badge variant={OPEN_STATUSES.has(r.status) ? "default" : "secondary"}>
                    {r.status === "member_details" ? "Your turn" : r.status === "awaiting_therapist" ? "Waiting on your therapist" : STATUS_LABELS[r.status]}
                  </Badge>
                </div>
                <RequestBody r={r} myName={myName} />
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {hasOpen ? (
        <p className="text-sm text-muted-foreground">
          You have a request open, so you can start another once it&apos;s finished. You can always follow it here.
        </p>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>We&apos;ll help you pay for a therapist</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4 text-sm">
              <p>
                Talking things through with a good therapist can change a lot, and money shouldn&apos;t be what stops you.
                You pay what you&apos;re able (at least {formatCents(PARTICIPANT_SHARE_DOLLARS * 100)} a session), and
                FTGF covers the rest.
              </p>
              <div className="flex flex-col gap-1">
                <p className="font-medium">Step 1: who&apos;s your therapist?</p>
                <p className="text-muted-foreground">
                  They need to be part of our therapist network. Nothing else moves forward until they are.
                </p>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="flex flex-col gap-2 rounded-md border p-3">
                  <p className="font-medium">Choose from our directory</p>
                  <p className="text-muted-foreground">
                    Therapists already in our network who take FTGF scholarship clients.
                  </p>
                  <div>
                    <Button asChild size="sm">
                      <Link href={`${DIRECTORY}?scholarship=1`}>Browse the directory</Link>
                    </Button>
                  </div>
                </div>
                <div className="flex flex-col gap-2 rounded-md border p-3">
                  <p className="font-medium">Invite your own therapist</p>
                  <p className="text-muted-foreground">Already seeing someone? We&apos;ll invite them to join.</p>
                </div>
              </div>
              <InviteTherapistForm myName={myName} />
            </CardContent>
          </Card>

          {context.colorado ? (
            <Card>
              <CardHeader>
                <CardTitle>Free sessions in Colorado</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 text-sm">
                <p>
                  Live in Colorado and don&apos;t have a therapist yet? Our partner, {PARTNER_NAME}, sees people we
                  refer at no cost to you, with counselors in training who work under supervision. Up to{" "}
                  {SESSIONS_PER_APPROVAL} sessions at a time.
                </p>
                <PartnerRequestForm />
              </CardContent>
            </Card>
          ) : (
            !context.state && (
              <p className="text-sm text-muted-foreground">
                Live in Colorado? Add your mailing address on your{" "}
                <Link href="/protected/profile" className="underline underline-offset-4">
                  profile
                </Link>{" "}
                to see free sessions with our Colorado partner.
              </p>
            )
          )}
        </>
      )}
    </div>
  );
}

export default function SupportPage() {
  return (
    <div className="flex-1 w-full flex flex-col gap-6 max-w-2xl">
      <div className="flex flex-col gap-3">
        <h1 className="font-bold text-2xl">Support</h1>
        <p className="text-sm">
          Time on the water helps, and sometimes talking with someone helps too. If cost is getting in the way of
          counseling, we&apos;d like to help.
        </p>
        <p className="text-sm">
          Looking for someone to talk to?{" "}
          <Link href={DIRECTORY} className="underline underline-offset-4">
            Browse our therapist directory
          </Link>
          .
        </p>
        <p className="text-sm text-muted-foreground">
          Your requests are private: only a small support team sees them, never your chapter or event leads. In a
          crisis, call or text 988, any time.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading...</p>}>
        <SupportLoader />
      </Suspense>
    </div>
  );
}
