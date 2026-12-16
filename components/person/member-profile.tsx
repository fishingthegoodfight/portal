import Link from "next/link";
import type { ReactNode } from "react";

import { ProfilePhotoEditor } from "@/components/profile-photo-editor";
import { ChapterTag } from "@/components/chapter-tag";
import { LastOutreach, MemberBandBadge } from "@/components/members-view";
import { ContactDetailsForm, ProfileSectionForm } from "@/components/admin/person-details-forms";
import { PersonOutreach, type OutreachEntry } from "@/components/admin/person-outreach";
import { ContactActions } from "@/components/person/contact-actions";
import { DetailBlock } from "@/components/person/detail-block";
import { ShowMoreList } from "@/components/person/show-more";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { homeChapterOption, type Chapter } from "@/lib/chapters";
import { formatDateInZone, todayInZone } from "@/lib/format-date";
import { attendanceLine, loadAttendance, type AttendedEvent } from "@/lib/member-attendance";
import { attendanceSummary, describeMember, memberSettingsFrom, type Member, type MemberStats } from "@/lib/members";
import { formatPhoneNumber, toE164 } from "@/lib/phone";
import { initialsOf, loadPhotoUrls } from "@/lib/profile-photos";
import { DIETARY_NONE, profileValueFromColumn, REGISTRATION_SECTIONS } from "@/lib/registration-sections";
import type { createClient } from "@/lib/supabase/server";
import { DirectorySettingsForm } from "@/components/directory-settings-form";
import { directorySettingsFrom } from "@/lib/member-directory";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * A member's page, top to bottom in the order it's used: who they are and
 * how to reach them, outreach, attendance, then their details on file
 * (contact, emergency contacts, dietary, fly fishing & gear). Shared by the
 * admin person page (canEdit: every block editable, with the admin
 * sections passed as children below) and a chapter lead's read-only page
 * (/protected/members/[id]). Attendance is actual attendance only
 * (member_attendance): no no-shows, cancellations or waitlist outcomes.
 */
export async function MemberProfile({
  supabase,
  userId,
  profile,
  chapters,
  canEdit,
  managedEventIds,
  badges,
  beforeOutreach,
  children,
}: {
  supabase: SupabaseServerClient;
  userId: string;
  /** Their profile: a profiles row, or member_details() for a lead. */
  profile: Record<string, unknown>;
  chapters: Chapter[];
  /** Admins: edit every block. */
  canEdit: boolean;
  /** Events that link to their page; null = every event (admins). */
  managedEventIds: Set<number> | null;
  /** Extra badges beside the name (site role, access removed). */
  badges?: ReactNode;
  /** Between the header and Outreach (admins: their retreat registrations,
   * for the welcome call). */
  beforeOutreach?: ReactNode;
  /** Admin-only sections, after the details. */
  children?: ReactNode;
}) {
  const chapter = (profile.chapter as string | null)?.trim() || null;
  const today = todayInZone("America/Denver");

  const [membersResult, { data: touches }, { data: settingsRow }, attendance, photos] = await Promise.all([
    // The same numbers as Members: their chapter's list, or everyone's for
    // someone with no chapter (admins only), picked down to them.
    supabase.rpc("members_list", { p_chapter: chapter, p_all: chapter == null }),
    supabase
      .from("member_touches")
      .select("id, touched_on, touch_type, logged_by_name, note, outcome")
      .eq("member_id", userId)
      .order("touched_on", { ascending: false })
      .order("created_at", { ascending: false }),
    supabase.from("app_settings").select("*").maybeSingle(),
    loadAttendance(supabase, userId),
    loadPhotoUrls(supabase, [userId]),
  ]);

  const statsRow = ((membersResult.data ?? []) as MemberStats[]).find((m) => m.user_id === userId);
  const member: Member | null = statsRow
    ? describeMember(statsRow, memberSettingsFrom(settingsRow as Record<string, unknown> | null), today)
    : null;

  const str = (key: string) => ((profile[key] as string | null | undefined) ?? "").trim();
  const firstName = str("first_name");
  const lastName = str("last_name");
  const email = str("email");
  const name = [firstName, lastName].filter(Boolean).join(" ") || email || "Unnamed";
  const phone = formatPhoneNumber(str("phone"));
  const fields: Record<string, string> = {};
  for (const section of REGISTRATION_SECTIONS) {
    for (const field of section.fields) fields[field.key] = profileValueFromColumn(field, profile[field.key]);
  }

  const outreach: OutreachEntry[] = (touches ?? []).map((t) => ({
    id: t.id as number,
    on: t.touched_on as string,
    type: t.touch_type as string,
    by: t.logged_by_name as string,
    note: t.note as string | null,
    outcome: (t.outcome as string | null) ?? null,
  }));

  const upcoming = attendance.filter((e) => e.upcoming).reverse(); // soonest first
  const past = attendance.filter((e) => !e.upcoming);
  const attendanceSummaryLine = [
    `Attended ${past.length} ${past.length === 1 ? "event" : "events"}`,
    past[0] && `last ${formatDateInZone(past[0].startsAt, past[0].timezone)}`,
    upcoming.length > 0 && `${upcoming.length} upcoming`,
  ]
    .filter(Boolean)
    .join(" · ");

  const eventItem = (e: AttendedEvent) => {
    // Retreats open on the Retreats pages (admins); other events on their
    // event page, for anyone who manages them.
    const href =
      e.retreat
        ? managedEventIds == null
          ? `/protected/admin/retreats/${e.eventId}`
          : null
        : managedEventIds == null || managedEventIds.has(e.eventId)
          ? `/protected/admin/events/${e.eventId}`
          : null;
    return (
      <li key={e.eventId} className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:gap-3">
        <span className="w-28 shrink-0 text-muted-foreground">{formatDateInZone(e.startsAt, e.timezone)}</span>
        <span className="flex min-w-0 flex-col">
          {href ? (
            <Link href={href} className="font-medium hover:underline">
              {e.name}
            </Link>
          ) : (
            <span className="font-medium">{e.name}</span>
          )}
          <span className="text-muted-foreground">
            {attendanceLine(e)}
            {e.retreat && " · retreat"}
            {e.imported && " · imported"}
            {e.chapter && ` · ${e.chapter}`}
          </span>
        </span>
      </li>
    );
  };

  const address = [
    str("address_line1"),
    str("address_line2"),
    [str("city"), [str("state"), str("postal_code")].filter(Boolean).join(" ")].filter(Boolean).join(", "),
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-6">
      {/* ---- Who they are and how to reach them ---- */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <ProfilePhotoEditor
          userId={userId}
          name={name}
          initials={initialsOf(firstName || null, lastName || null, name)}
          photoUrl={photos.get(userId) ?? null}
          mode="leader"
          size={80}
        />
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold">{name}</h1>
            {member && <MemberBandBadge band={member.band} />}
            {chapter && <ChapterTag chapter={chapter} />}
            {badges}
          </div>
          <ContactActions memberId={userId} name={name} phone={phone} email={email} today={today} />
          {member && (
            <p className="text-sm">
              {attendanceSummary(member, today)} · <LastOutreach member={member} today={today} />
            </p>
          )}
        </div>
      </div>

      {beforeOutreach}

      {/* ---- Outreach ---- */}
      <Card id="outreach" className="scroll-mt-24">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Outreach</CardTitle>
        </CardHeader>
        <CardContent>
          <PersonOutreach memberId={userId} today={today} entries={outreach} />
        </CardContent>
      </Card>

      {/* ---- Attendance ---- */}
      <Card id="history" className="scroll-mt-24">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Attendance</CardTitle>
          <p className="text-sm text-muted-foreground">{attendanceSummaryLine}</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          {attendance.length === 0 && <p className="text-muted-foreground">No events attended yet.</p>}
          {upcoming.length > 0 && (
            <div className="flex flex-col">
              <h3 className="font-semibold">Coming up</h3>
              <ul className="flex flex-col divide-y">{upcoming.map(eventItem)}</ul>
            </div>
          )}
          {past.length > 0 && (
            <div className="flex flex-col">
              {upcoming.length > 0 && <h3 className="font-semibold">Attended</h3>}
              <ShowMoreList initial={5} className="flex flex-col divide-y" items={past.map(eventItem)} />
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---- Details on file ---- */}
      <Card id="details" className="scroll-mt-24">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Details</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <DetailBlock
            title="Contact"
            editor={
              canEdit ? (
                <div className="flex flex-col gap-6">
                  <ContactDetailsForm
                    userId={userId}
                    email={email}
                    chapters={chapters}
                    initial={{
                      first_name: firstName,
                      last_name: lastName,
                      phone,
                      chapter: homeChapterOption(chapter, chapters),
                      address_line1: str("address_line1"),
                      address_line2: str("address_line2"),
                      city: str("city"),
                      state: str("state"),
                      postal_code: str("postal_code"),
                    }}
                  />
                  <div className="flex flex-col gap-2">
                    <span className="text-sm font-medium">Member directory</span>
                    <DirectorySettingsForm userId={userId} initial={directorySettingsFrom(profile)} />
                  </div>
                </div>
              ) : undefined
            }
          >
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
              <Detail label="Phone" value={phone} />
              <Detail label="Email" value={email} />
              <Detail label="Mailing address" value={address.length > 0 ? address.join(", ") : ""} />
              <Detail label="Home chapter" value={chapter ?? ""} />
              {canEdit && (
                <Detail
                  label="Member directory"
                  value={fields.directory_opt_in === "true" ? "Included" : "Not included"}
                />
              )}
            </dl>
          </DetailBlock>

          <DetailBlock title="Emergency contacts" editor={sectionEditor(canEdit, userId, "emergency_contact", fields)}>
            {fields.emergency_contact || fields.emergency_contact_2 ? (
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
                <EmergencyContact
                  label="First contact"
                  name={fields.emergency_contact}
                  relationship={fields.emergency_contact_relationship}
                  phone={fields.emergency_phone}
                />
                {fields.emergency_contact_2 && (
                  <EmergencyContact
                    label="Second contact"
                    name={fields.emergency_contact_2}
                    relationship={fields.emergency_contact_2_relationship}
                    phone={fields.emergency_phone_2}
                  />
                )}
              </dl>
            ) : (
              <p className="text-muted-foreground">None on file.</p>
            )}
          </DetailBlock>

          <DetailBlock title="Dietary" editor={sectionEditor(canEdit, userId, "dietary", fields)}>
            <p className={fields.dietary_notes ? "whitespace-pre-line" : "text-muted-foreground"}>
              {fields.dietary_notes === DIETARY_NONE
                ? "No dietary restrictions"
                : fields.dietary_notes || "Not answered yet."}
            </p>
          </DetailBlock>

          <DetailBlock title="Fly fishing & gear" editor={sectionEditor(canEdit, userId, "fly_fishing_sizing", fields)}>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
              <Detail label="Experience" value={fields.fly_fishing_experience} />
              <Detail
                label="Casting hand"
                value={fields.casting_hand === "left" ? "Left" : fields.casting_hand === "right" ? "Right" : ""}
              />
              <Detail label="Boots" value={gearValue(fields.needs_boots, fields.boot_size)} />
              <Detail label="Waders" value={gearValue(fields.needs_waders, fields.wader_size)} />
              <Detail label="Rod & reel" value={gearValue(fields.needs_rod_reel, "")} />
            </dl>
          </DetailBlock>
        </CardContent>
      </Card>

      {children}
    </div>
  );
}

function sectionEditor(canEdit: boolean, userId: string, sectionId: string, fields: Record<string, string>) {
  return canEdit ? <ProfileSectionForm userId={userId} sectionId={sectionId} initial={fields} /> : undefined;
}

/** "Borrowing, size 10", "Has their own", or nothing if not answered. */
function gearValue(needs: string, size: string): string {
  if (needs === "true") return size ? `Borrowing, size ${size}` : "Borrowing";
  if (needs === "false") return "Has their own";
  return "";
}

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="[overflow-wrap:anywhere]">{value || "—"}</dd>
    </div>
  );
}

function EmergencyContact({
  label,
  name,
  relationship,
  phone,
}: {
  label: string;
  name: string;
  relationship: string;
  phone: string;
}) {
  const e164 = phone ? toE164(phone) : null;
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        {name || "—"}
        {relationship && <span className="text-muted-foreground"> ({relationship})</span>}
        {phone && (
          <>
            {" · "}
            <a href={`tel:${e164 ?? phone.replace(/\D/g, "")}`} className="hover:underline">
              {phone}
            </a>
          </>
        )}
      </dd>
    </div>
  );
}

/** Admin-only sections below the details, under one heading. */
export function AdminSections({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 border-t pt-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Admin</h2>
      {children}
    </div>
  );
}
