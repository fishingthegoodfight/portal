-- schema-changes.sql
--
-- Running log of every schema change made to the Supabase database after the
-- initial Phase 0 schema (the 5 tables — profiles, events, rsvps,
-- volunteer_opportunities, volunteer_signups — plus their RLS policies and
-- the atomic capacity-check function). Entries are in chronological order,
-- each one exactly as run in the Supabase SQL editor, so the schema can be
-- rebuilt from scratch by applying Phase 0 followed by every entry below in
-- order.
--
-- When adding a new entry: append it at the end, dated the day it was run.

-- =============================================================================
-- 2026-08-18 — Add mailing address columns to profiles
-- =============================================================================
alter table public.profiles
  add column if not exists address_line1 text,
  add column if not exists address_line2 text,
  add column if not exists city text,
  add column if not exists state text,
  add column if not exists postal_code text;

-- =============================================================================
-- 2026-08-18 — Fix rsvp_to_event: upsert instead of plain insert
-- =============================================================================
-- Two bugs in the original version:
--   1. A plain INSERT into rsvps has no conflict handling. cancel_rsvp only
--      soft-cancels (sets status = 'cancelled', never deletes the row), so
--      re-RSVPing after a cancel hit the unique (event_id, user_id)
--      constraint.
--   2. Calling this again while already 'confirmed' or 'waitlisted' (e.g. the
--      portal's "Update RSVP" button, used to edit dietary notes) re-ran the
--      capacity check and incremented events.spots_taken a second time for a
--      spot the user already held.
-- Fix: short-circuit to a notes-only update when an active RSVP already
-- exists, and upsert (ON CONFLICT ... DO UPDATE) for the fresh/re-signup
-- case instead of a bare INSERT. cancel_rsvp is unchanged — it was correct.
create or replace function public.rsvp_to_event(p_event_id bigint, p_dietary text default null::text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_existing_status text;
begin
  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = auth.uid();

  if v_existing_status in ('confirmed', 'waitlisted') then
    -- Already holding a spot (or a place in line) — just update the
    -- dietary notes, don't touch capacity.
    update public.rsvps
       set dietary_notes = p_dietary, updated_at = now()
     where event_id = p_event_id and user_id = auth.uid();
    return v_existing_status;
  end if;

  -- No active RSVP yet (first-time signup, or re-signing up after a
  -- cancel): attempt the capacity-checked update; the row lock it takes is
  -- what makes simultaneous signups safe.
  update public.events
     set spots_taken = spots_taken + 1, updated_at = now()
   where id = p_event_id
     and is_published
     and spots_taken < capacity;

  v_status := case when found then 'confirmed' else 'waitlisted' end;

  insert into public.rsvps (event_id, user_id, status, dietary_notes)
  values (p_event_id, auth.uid(), v_status, p_dietary)
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                dietary_notes = excluded.dietary_notes,
                updated_at = now();

  return v_status;
end $function$;

-- =============================================================================
-- 2026-08-21 — Add per-event timezone
-- =============================================================================
-- starts_at/ends_at are timestamptz, so they already store a correct
-- absolute instant no matter who reads or writes them. But nothing recorded
-- which IANA zone that instant's wall-clock time belongs to for a given
-- event's venue, so the portal's date formatting had no choice but to fall
-- back to whatever timezone happened to be rendering it — wrong for an
-- in-person event, which should read the same venue-local time to every
-- viewer regardless of where they are, and it also caused an SSR/hydration
-- mismatch on the RSVP page whenever the server and browser disagreed.
--
-- Default of 'America/Denver' covers the org's Colorado chapters; the
-- update below corrects the Georgia chapters. Adjust the default and/or the
-- backfill if the actual chapter mix in the table differs from
-- lib/chapters.ts at the time this is run.
alter table public.events
  add column if not exists timezone text not null default 'America/Denver';

update public.events
   set timezone = 'America/New_York'
 where chapter in ('Atlanta', 'Rome');

-- =============================================================================
-- 2026-09-01 — Registration sections: per-event array + profile-backed fields
-- =============================================================================
-- Replaces a one-off per-section boolean column on events with a general
-- registration_sections array, so future sections (sizing, a waiver, etc.)
-- don't each need their own events column. See lib/registration-sections.ts
-- for the catalog of section ids and the profile columns backing each one.
alter table public.events
  add column if not exists registration_sections text[] not null default '{}'::text[];

-- The dietary section is profile-backed like emergency contact: collected
-- once on an RSVP, then reused on every future one instead of being asked
-- again.
alter table public.profiles
  add column if not exists dietary_notes text;

-- =============================================================================
-- 2026-09-03 — cancel_rsvp: delete the row instead of soft-cancelling
-- =============================================================================
-- Reported bug: after cancelling, submitting a new RSVP for the same event
-- left the "Submitting..." button stuck. Root cause: cancel_rsvp only ever
-- soft-cancelled (status = 'cancelled', row kept), which left a row sitting
-- on the (event_id, user_id) unique slot forever and never gave back the
-- capacity it held. That should have been harmless — rsvp_to_event's upsert
-- (below, re-created unchanged from the 2026-08-18 fix) is written to update
-- that row back to confirmed/waitlisted rather than conflict on it — but it
-- also meant a cancelled-then-never-reclaimed spot stayed counted against
-- capacity forever. Deleting on cancel fixes both: a fresh RSVP is a plain
-- insert with nothing to conflict against, and a freed confirmed spot goes
-- back into circulation immediately for the next signup or waitlist promotion.
--
-- rsvp_to_event is included here too (create-or-replace, safe to re-run) just
-- to guarantee the 2026-08-18 upsert fix is actually live — its ON CONFLICT
-- branch now mainly serves as a safety net for two concurrent RSVP submits,
-- since cancel_rsvp no longer leaves a row behind for a resubmit to find.
create or replace function public.cancel_rsvp(p_event_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
begin
  delete from public.rsvps
   where event_id = p_event_id and user_id = auth.uid()
  returning status into v_status;

  if v_status = 'confirmed' then
    update public.events
       set spots_taken = greatest(spots_taken - 1, 0), updated_at = now()
     where id = p_event_id;
  end if;
end $function$;

create or replace function public.rsvp_to_event(p_event_id bigint, p_dietary text default null::text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_existing_status text;
begin
  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = auth.uid();

  if v_existing_status in ('confirmed', 'waitlisted') then
    -- Already holding a spot (or a place in line) — just update the
    -- dietary notes, don't touch capacity.
    update public.rsvps
       set dietary_notes = p_dietary, updated_at = now()
     where event_id = p_event_id and user_id = auth.uid();
    return v_existing_status;
  end if;

  -- No active RSVP yet (first-time signup, or re-signing up after a
  -- cancel, which now deletes rather than leaves a row): attempt the
  -- capacity-checked update; the row lock it takes is what makes
  -- simultaneous signups safe.
  update public.events
     set spots_taken = spots_taken + 1, updated_at = now()
   where id = p_event_id
     and is_published
     and spots_taken < capacity;

  v_status := case when found then 'confirmed' else 'waitlisted' end;

  insert into public.rsvps (event_id, user_id, status, dietary_notes)
  values (p_event_id, auth.uid(), v_status, p_dietary)
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                dietary_notes = excluded.dietary_notes,
                updated_at = now();

  return v_status;
end $function$;

-- =============================================================================
-- 2026-09-18 — Add RSVP email lead contact + custom note to events
-- =============================================================================
-- Backs the RSVP confirmation/cancellation emails (Resend): lead_name and
-- lead_phone give attendees a day-of contact, custom_email_note is optional
-- per-event copy appended to the confirmation email. All nullable — the
-- email omits a section entirely when its column is unset.
alter table public.events
  add column if not exists lead_name text,
  add column if not exists lead_phone text,
  add column if not exists custom_email_note text;

-- =============================================================================
-- 2026-09-18 — Admin event page: is_admin, check-in, walk-up capacity helper
-- =============================================================================
-- Backs the new /protected/admin/events/[id] roster/check-in page.
alter table public.profiles
  add column if not exists is_admin boolean not null default false;

alter table public.rsvps
  add column if not exists checked_in_at timestamptz;

-- SECURITY DEFINER so the RLS policies below can call it from a `profiles`
-- policy without recursing into `profiles` under RLS — it reads the row
-- directly, the same way rsvp_to_event/cancel_rsvp already bypass RLS to
-- update `events`.
create or replace function public.is_admin(p_user_id uuid default auth.uid())
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select is_admin from public.profiles where id = p_user_id),
    false
  );
$function$;

-- Extracted out of rsvp_to_event so the admin walk-up flow (below) claims
-- capacity through the exact same atomic check-and-increment instead of a
-- second copy of this logic that could drift out of sync.
create or replace function public.try_claim_event_spot(p_event_id bigint)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.events
     set spots_taken = spots_taken + 1, updated_at = now()
   where id = p_event_id
     and is_published
     and spots_taken < capacity;
  return found;
end $function$;

-- Same behavior as before, now calling try_claim_event_spot instead of
-- inlining its own copy of the UPDATE ... WHERE spots_taken < capacity check.
create or replace function public.rsvp_to_event(p_event_id bigint, p_dietary text default null::text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_existing_status text;
begin
  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = auth.uid();

  if v_existing_status in ('confirmed', 'waitlisted') then
    update public.rsvps
       set dietary_notes = p_dietary, updated_at = now()
     where event_id = p_event_id and user_id = auth.uid();
    return v_existing_status;
  end if;

  v_status := case when public.try_claim_event_spot(p_event_id) then 'confirmed' else 'waitlisted' end;

  insert into public.rsvps (event_id, user_id, status, dietary_notes)
  values (p_event_id, auth.uid(), v_status, p_dietary)
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                dietary_notes = excluded.dietary_notes,
                updated_at = now();

  return v_status;
end $function$;

-- Called by the "Add walk-up" server action (lib/actions/admin-walkup.ts)
-- after it has already resolved p_profile_id to an existing or
-- freshly-created profile — profile creation needs the Supabase Admin API
-- (to create the backing auth user), which plain SQL/RLS can't do, so that
-- step happens in JS before this function runs.
--
-- p_force lets an admin confirm past capacity: called with p_force false
-- against a full event, this returns 'capacity_exceeded' and changes
-- nothing, so the UI can ask "add anyway?" before a second call with
-- p_force true forces spots_taken over capacity and confirms them.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.is_admin() then
    raise exception 'Only admins can add walk-up RSVPs';
  end if;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  if v_existing_status in ('confirmed', 'waitlisted') then
    -- Already RSVP'd (e.g. pre-registered, or a retry after a capacity
    -- confirmation) — just check them in, don't touch capacity again.
    update public.rsvps
       set status = 'confirmed', checked_in_at = now(), updated_at = now()
     where event_id = p_event_id and user_id = p_profile_id;
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_event_spot(p_event_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.events
       set spots_taken = spots_taken + 1, updated_at = now()
     where id = p_event_id;
  end if;

  insert into public.rsvps (event_id, user_id, status, checked_in_at)
  values (p_event_id, p_profile_id, 'confirmed', now())
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                checked_in_at = excluded.checked_in_at,
                updated_at = now();

  return 'confirmed';
end $function$;

-- Admin read access for the roster page: everyone's rsvps and profiles for
-- any event, not just the caller's own row. Additive (permissive) policies —
-- Postgres ORs multiple permissive policies together, so these don't replace
-- each table's existing "read your own row" policy, just add a second way to
-- satisfy SELECT.
create policy admin_select_all_profiles on public.profiles
  for select
  using (public.is_admin());

create policy admin_select_all_rsvps on public.rsvps
  for select
  using (public.is_admin());

-- Lets the check-in toggle update checked_in_at directly from the browser
-- client (RLS-protected), without a server round trip, so it feels instant.
create policy admin_update_rsvps on public.rsvps
  for update
  using (public.is_admin())
  with check (public.is_admin());

-- =============================================================================
-- 2026-09-18 — Event edit/cancel: status, cancellation, .ics sequence tracking
-- =============================================================================
-- Backs admin event editing and cancellation (/protected/admin/events/[id]/edit,
-- the "Cancel event" flow) and RFC 5546-correct calendar updates for both.
alter table public.events
  add column if not exists status text not null default 'scheduled'
    check (status in ('scheduled', 'cancelled')),
  add column if not exists cancellation_reason text,
  add column if not exists cancelled_at timestamptz,
  -- The iCalendar SEQUENCE for this event's VEVENT (see lib/email/ics.ts).
  -- Bumped whenever the calendar entry itself changes — date, time,
  -- location, or a cancellation — so a calendar client that's already seen
  -- an earlier SEQUENCE for this UID accepts the update instead of ignoring
  -- it as stale. A plain new RSVP confirmation reads this as-is, unbumped.
  add column if not exists ics_sequence integer not null default 0;

-- A cancelled event can no longer take RSVPs (regular signups or admin
-- walk-ups both go through this), on top of the existing is_published gate.
create or replace function public.try_claim_event_spot(p_event_id bigint)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.events
     set spots_taken = spots_taken + 1, updated_at = now()
   where id = p_event_id
     and is_published
     and status = 'scheduled'
     and spots_taken < capacity;
  return found;
end $function$;

-- Admin write access for the edit/cancel flows — both go through a plain
-- UPDATE on events (see lib/actions/admin-event.ts), not a RPC, so this is
-- needed the same way admin_update_rsvps already is for check-in.
create policy admin_update_events on public.events
  for update
  using (public.is_admin())
  with check (public.is_admin());

-- =============================================================================
-- 2026-09-18 — Add lead_email to events
-- =============================================================================
-- Alongside lead_name/lead_phone — shown in the confirmation email's day-of
-- contact block and editable from the admin event editor.
alter table public.events
  add column if not exists lead_email text;

-- =============================================================================
-- 2026-09-18 — admin_upsert_walkup_rsvp: block walk-ups on a cancelled event
-- =============================================================================
-- p_force is meant to bypass capacity only — it never should have been able
-- to add someone to an event that's actually cancelled. try_claim_event_spot
-- already refuses non-scheduled events, but the p_force branch skips that
-- function entirely, so it needs its own check.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.is_admin() then
    raise exception 'Only admins can add walk-up RSVPs';
  end if;

  if not exists (
    select 1 from public.events where id = p_event_id and status = 'scheduled'
  ) then
    raise exception 'Event is not scheduled';
  end if;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  if v_existing_status in ('confirmed', 'waitlisted') then
    update public.rsvps
       set status = 'confirmed', checked_in_at = now(), updated_at = now()
     where event_id = p_event_id and user_id = p_profile_id;
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_event_spot(p_event_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.events
       set spots_taken = spots_taken + 1, updated_at = now()
     where id = p_event_id;
  end if;

  insert into public.rsvps (event_id, user_id, status, checked_in_at)
  values (p_event_id, p_profile_id, 'confirmed', now())
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                checked_in_at = excluded.checked_in_at,
                updated_at = now();

  return 'confirmed';
end $function$;

-- =============================================================================
-- 2026-09-18 — Admin event creation: location fields, recurrence, volunteers
-- =============================================================================
-- Backs /protected/admin/events/new. event_type already existed (free text,
-- read since Phase 1) — left unconstrained rather than adding a CHECK, since
-- existing rows' values aren't known here; the create/edit forms are the
-- only things that need to agree on the catalog (lib/event-types.ts).
--
-- marketing_tier: added per request but intentionally left unwired — no
-- form field sets it, no code reads it. Nullable so that's safe.
alter table public.events
  add column if not exists venue_name text,
  add column if not exists street_address text,
  add column if not exists city text,
  add column if not exists state text,
  add column if not exists marketing_tier text,
  -- Shared across every row generated from one "repeat weekly/biweekly/
  -- monthly" submission, null for a one-off event — lets a future edit
  -- offer "this event" vs. "this and all future". recurrence_frequency and
  -- recurrence_end_date describe the pattern that produced the series;
  -- stored on every row in it (simple, if redundant) rather than a separate
  -- series table, since nothing here needs to edit the pattern itself yet.
  add column if not exists series_id uuid,
  add column if not exists recurrence_frequency text
    check (recurrence_frequency in ('weekly', 'biweekly', 'monthly')),
  add column if not exists recurrence_end_date date;

create policy admin_insert_events on public.events
  for insert
  with check (public.is_admin());

-- New registration sections (lib/registration-sections.ts): "sizing" for
-- Fish A-Long gear/shirt sizing, "waiver" as a lightweight typed-signature
-- liability acknowledgment. Profile-backed like the existing sections.
alter table public.profiles
  add column if not exists sizing_notes text,
  add column if not exists waiver_signature text;

-- shift_start/shift_end/what_to_bring didn't exist on the Phase 0 table —
-- role, description, slots, is_published, created_at already did.
alter table public.volunteer_opportunities
  add column if not exists shift_start timestamptz,
  add column if not exists shift_end timestamptz,
  add column if not exists what_to_bring text;

create policy admin_insert_volunteer_opportunities on public.volunteer_opportunities
  for insert
  with check (public.is_admin());

create policy admin_select_volunteer_opportunities on public.volunteer_opportunities
  for select
  using (public.is_admin());

-- Directory participation (lib/registration-sections.ts "directory" section).
-- Opt-in, so existing and new members default to not listed.
alter table public.profiles
  add column if not exists directory_opt_in boolean not null default false;

-- handle_new_user now also copies the sign-up form's directory choice
-- (auth user_metadata.directory_opt_in, a JSON boolean) onto the new profile.
-- Missing/null (e.g. admin-created walk-up users) falls back to false.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, directory_opt_in)
  values (
    new.id,
    new.email,
    coalesce((new.raw_user_meta_data->>'directory_opt_in')::boolean, false)
  );
  return new;
end;
$$;

-- =============================================================================
-- Pre-event reminder emails (/api/cron/reminders)
-- =============================================================================
-- Set when the 1-week / 1-day reminder goes out, so it never sends twice.
alter table public.rsvps
  add column if not exists sent_1week_at timestamptz,
  add column if not exists sent_1day_at timestamptz;

-- =============================================================================
-- 2026-09-21 — Participant waitlist: ordering, 24-hour offers, expiry
-- =============================================================================
-- Status lifecycle for rsvps.status:
--   waitlisted -> offered (spot opened; offer_expires_at = +24h)
--   offered    -> confirmed (claim_offered_spot) | expired (lapsed, cron)
--                 | row deleted (participant declines / admin removes)
--   expired    -> waitlisted again only by re-joining via rsvp_to_event
--
-- Capacity model: events.spots_taken still counts CONFIRMED rsvps only. An
-- open offer holds a spot without touching spots_taken; every capacity check
-- (try_claim_event_spot, offer_waitlisted_spots) subtracts the number of
-- rows in status 'offered'. Claiming an offer moves the row to 'confirmed'
-- and bumps spots_taken through try_claim_event_spot, so it is the single
-- capacity gate and can never overbook.
--
-- Concurrency rule used by every function below: lock the events row FIRST
-- (a separate statement, so the next statement gets a fresh snapshot that
-- sees other transactions' committed offers), and only then touch rsvps.
-- Same lock order everywhere avoids deadlocks.

alter table public.rsvps
  add column if not exists joined_at timestamptz,
  add column if not exists offer_expires_at timestamptz;

-- Existing waitlisted rows: order by when they last changed, the best
-- approximation available.
update public.rsvps
   set joined_at = coalesce(updated_at, now())
 where status = 'waitlisted' and joined_at is null;

-- Allow the two new statuses. Drops whatever CHECK on rsvps mentions
-- "status" (its name isn't known here) and re-adds one with the full set.
do $$
declare
  c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.rsvps'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.rsvps drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.rsvps
  add constraint rsvps_status_check
  check (status in ('confirmed', 'waitlisted', 'offered', 'expired', 'cancelled'));

create index if not exists rsvps_waitlist_order_idx
  on public.rsvps (event_id, joined_at, id)
  where status in ('waitlisted', 'offered');

create index if not exists rsvps_offer_expiry_idx
  on public.rsvps (offer_expires_at)
  where status = 'offered';

-- The existing capacity function, now (a) locking the event row up front so
-- it sees committed offers, and (b) subtracting open offers held by anyone
-- other than p_holder. p_holder is the offered person claiming their own
-- spot, whose offer must not count against themselves. Replaces the
-- one-argument version (dropped first: a new default parameter would
-- otherwise create an ambiguous overload).
drop function if exists public.try_claim_event_spot(bigint);

create or replace function public.try_claim_event_spot(
  p_event_id bigint,
  p_holder uuid default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform 1 from public.events where id = p_event_id for update;

  update public.events e
     set spots_taken = e.spots_taken + 1, updated_at = now()
   where e.id = p_event_id
     and e.is_published
     and e.status = 'scheduled'
     and e.spots_taken + (
           select count(*)
             from public.rsvps r
            where r.event_id = e.id
              and r.status = 'offered'
              and r.user_id is distinct from p_holder
         ) < e.capacity;
  return found;
end $function$;

-- rsvp_to_event: 'offered' counts as an existing active RSVP (notes-only
-- update — claiming goes through claim_offered_spot), waitlisting stamps
-- joined_at, and re-joining after a lapsed offer resets it (back of the
-- line) and clears the old expiry.
create or replace function public.rsvp_to_event(p_event_id bigint, p_dietary text default null::text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_existing_status text;
begin
  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = auth.uid();

  if v_existing_status in ('confirmed', 'waitlisted', 'offered') then
    update public.rsvps
       set dietary_notes = p_dietary, updated_at = now()
     where event_id = p_event_id and user_id = auth.uid();
    return v_existing_status;
  end if;

  v_status := case when public.try_claim_event_spot(p_event_id) then 'confirmed' else 'waitlisted' end;

  insert into public.rsvps (event_id, user_id, status, dietary_notes, joined_at)
  values (
    p_event_id, auth.uid(), v_status, p_dietary,
    case when v_status = 'waitlisted' then now() end
  )
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                dietary_notes = excluded.dietary_notes,
                joined_at = excluded.joined_at,
                offer_expires_at = null,
                updated_at = now();

  return v_status;
end $function$;

-- Offers every open spot on an event to the next waitlisted people, oldest
-- joined_at first. Returns who was offered and when it expires. Offers as
-- many people as there are free spots (capacity - confirmed - open offers),
-- so it is also safe to call after a capacity increase. Does nothing for an
-- unpublished/cancelled/already-started event or one with no capacity limit.
-- p_now exists so the expiry cron can be tested with a fake clock.
--
-- Internal: not callable from the client (see the grants below). Everything
-- user-facing reaches it through cancel_rsvp / admin_remove_rsvp /
-- process_waitlist_expiry, which decide when an offer is appropriate.
create or replace function public.offer_waitlisted_spots(
  p_event_id bigint,
  p_now timestamptz default now()
)
returns table (o_user_id uuid, o_expires_at timestamptz)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_free integer;
begin
  perform 1 from public.events where id = p_event_id for update;
  select * into v_event from public.events where id = p_event_id;

  if not found
     or not v_event.is_published
     or v_event.status <> 'scheduled'
     or v_event.capacity is null
     or v_event.starts_at <= p_now then
    return;
  end if;

  v_free := v_event.capacity - v_event.spots_taken - (
    select count(*) from public.rsvps
     where event_id = p_event_id and status = 'offered'
  );
  if v_free <= 0 then
    return;
  end if;

  return query
  with next_up as (
    select r.id
      from public.rsvps r
     where r.event_id = p_event_id and r.status = 'waitlisted'
     order by coalesce(r.joined_at, 'infinity'::timestamptz), r.id
     limit v_free
       for update
  )
  update public.rsvps r
     set status = 'offered',
         offer_expires_at = p_now + interval '24 hours',
         updated_at = now()
    from next_up
   where r.id = next_up.id
  returning r.user_id, r.offer_expires_at;
end $function$;

revoke all on function public.offer_waitlisted_spots(bigint, timestamptz)
  from public, anon, authenticated;
grant execute on function public.offer_waitlisted_spots(bigint, timestamptz) to service_role;

-- cancel_rsvp: same behavior (delete the caller's row, give back a confirmed
-- spot) plus: cancelling a confirmed RSVP or declining an offer immediately
-- offers the freed spot to the next waitlisted person. Now returns jsonb
-- (was void) so the server action knows who to email:
--   { previous_status: text|null, offered: [{ user_id, expires_at }] }
-- previous_status is null when the caller had no RSVP (nothing happened).
drop function if exists public.cancel_rsvp(bigint);

create or replace function public.cancel_rsvp(p_event_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_offered jsonb := '[]'::jsonb;
begin
  perform 1 from public.events where id = p_event_id for update;

  delete from public.rsvps
   where event_id = p_event_id and user_id = auth.uid()
  returning status into v_status;

  if v_status is null then
    return jsonb_build_object('previous_status', null, 'offered', v_offered);
  end if;

  if v_status = 'confirmed' then
    update public.events
       set spots_taken = greatest(spots_taken - 1, 0), updated_at = now()
     where id = p_event_id;
  end if;

  if v_status in ('confirmed', 'offered') then
    select coalesce(jsonb_agg(jsonb_build_object('user_id', o_user_id, 'expires_at', o_expires_at)), '[]'::jsonb)
      into v_offered
      from public.offer_waitlisted_spots(p_event_id);
  end if;

  return jsonb_build_object('previous_status', v_status, 'offered', v_offered);
end $function$;

-- The offered person's "Claim your spot" button. Goes through
-- try_claim_event_spot (the one capacity gate), excluding their own offer
-- from the count. Returns 'confirmed', 'not_offered', 'expired' (offer
-- lapsed; the cron will process it) or 'capacity_exceeded' (e.g. the event
-- was cancelled or its capacity lowered since the offer).
create or replace function public.claim_offered_spot(p_event_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_rsvp public.rsvps%rowtype;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  perform 1 from public.events where id = p_event_id for update;

  select * into v_rsvp
    from public.rsvps
   where event_id = p_event_id and user_id = v_uid
     for update;

  if not found or v_rsvp.status <> 'offered' then
    return 'not_offered';
  end if;
  if v_rsvp.offer_expires_at is null or v_rsvp.offer_expires_at <= now() then
    return 'expired';
  end if;

  if not public.try_claim_event_spot(p_event_id, v_uid) then
    return 'capacity_exceeded';
  end if;

  update public.rsvps
     set status = 'confirmed', offer_expires_at = null, updated_at = now()
   where id = v_rsvp.id;

  return 'confirmed';
end $function$;

-- 1-based place in line among currently 'waitlisted' rsvps (offered people
-- are ahead of the line, not in it), or null if the caller isn't waitlisted.
-- SECURITY DEFINER because RLS only lets a participant see their own row.
create or replace function public.waitlist_position(p_event_id bigint)
returns integer
language sql
security definer
stable
set search_path to 'public'
as $function$
  select nullif(count(*), 0)::integer
    from public.rsvps me
    join public.rsvps r
      on r.event_id = me.event_id
     and r.status = 'waitlisted'
     and (coalesce(r.joined_at, 'infinity'::timestamptz), r.id)
         <= (coalesce(me.joined_at, 'infinity'::timestamptz), me.id)
   where me.event_id = p_event_id
     and me.user_id = auth.uid()
     and me.status = 'waitlisted';
$function$;

-- Open offers per event, so pages can show "full" when confirmed + offered
-- has reached capacity. SECURITY DEFINER for the same RLS reason.
create or replace function public.event_offered_counts(p_event_ids bigint[])
returns table (event_id bigint, offered_count integer)
language sql
security definer
stable
set search_path to 'public'
as $function$
  select r.event_id, count(*)::integer
    from public.rsvps r
   where r.event_id = any(p_event_ids) and r.status = 'offered'
   group by r.event_id;
$function$;

-- Admin: offer a spot to one specific waitlisted (or lapsed) person right
-- now, out of order if the admin chooses. Only when a spot is genuinely free
-- (capacity - confirmed - open offers > 0) — otherwise the offer could never
-- be claimed. Returns jsonb: { ok, reason?, event_id, user_id, expires_at }.
create or replace function public.admin_offer_spot(p_rsvp_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_rsvp public.rsvps%rowtype;
  v_event public.events%rowtype;
  v_free integer;
begin
  if not public.is_admin() then
    raise exception 'Only admins can offer spots';
  end if;

  select event_id into v_event_id from public.rsvps where id = p_rsvp_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform 1 from public.events where id = v_event_id for update;
  select * into v_event from public.events where id = v_event_id;
  select * into v_rsvp from public.rsvps where id = p_rsvp_id for update;

  if not found or v_rsvp.status not in ('waitlisted', 'expired') then
    return jsonb_build_object('ok', false, 'reason', 'not_waitlisted');
  end if;
  if v_event.status <> 'scheduled' or not v_event.is_published or v_event.capacity is null then
    return jsonb_build_object('ok', false, 'reason', 'event_unavailable');
  end if;

  v_free := v_event.capacity - v_event.spots_taken - (
    select count(*) from public.rsvps where event_id = v_event_id and status = 'offered'
  );
  if v_free <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_capacity');
  end if;

  update public.rsvps
     set status = 'offered',
         offer_expires_at = now() + interval '24 hours',
         updated_at = now()
   where id = p_rsvp_id;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'user_id', v_rsvp.user_id,
    'expires_at', now() + interval '24 hours'
  );
end $function$;

-- Admin: remove anyone from an event, whatever their status. Frees a
-- confirmed spot (and offers it to the next person, like a cancellation), and
-- voids an open offer (same). Returns jsonb:
--   { removed, previous_status, user_id, offered: [{ user_id, expires_at }] }
create or replace function public.admin_remove_rsvp(p_rsvp_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_user_id uuid;
  v_status text;
  v_offered jsonb := '[]'::jsonb;
begin
  if not public.is_admin() then
    raise exception 'Only admins can remove RSVPs';
  end if;

  select event_id into v_event_id from public.rsvps where id = p_rsvp_id;
  if not found then
    return jsonb_build_object('removed', false, 'offered', v_offered);
  end if;

  perform 1 from public.events where id = v_event_id for update;

  delete from public.rsvps
   where id = p_rsvp_id
  returning status, user_id into v_status, v_user_id;

  if v_status is null then
    return jsonb_build_object('removed', false, 'offered', v_offered);
  end if;

  if v_status = 'confirmed' then
    update public.events
       set spots_taken = greatest(spots_taken - 1, 0), updated_at = now()
     where id = v_event_id;
  end if;

  if v_status in ('confirmed', 'offered') then
    select coalesce(jsonb_agg(jsonb_build_object('user_id', o_user_id, 'expires_at', o_expires_at)), '[]'::jsonb)
      into v_offered
      from public.offer_waitlisted_spots(v_event_id);
  end if;

  return jsonb_build_object(
    'removed', true,
    'previous_status', v_status,
    'user_id', v_user_id,
    'offered', v_offered
  );
end $function$;

-- The hourly expiry job's workhorse (called by /api/cron/waitlist with the
-- service-role key). For every event with a lapsed offer or a waiting line:
-- lock the event, mark lapsed offers 'expired', then offer any free spots to
-- the next waitlisted people. Idempotent: a second run finds nothing lapsed
-- and (with the spots now held by open offers) nothing free, so it changes
-- nothing and returns empty lists. Concurrent runs serialize on the event
-- lock, and the loser re-reads committed state. Sweeping events that merely
-- have a line + a free spot also self-heals anything that slipped past the
-- immediate offer (e.g. a capacity increase). Returns jsonb:
--   { expired: [{ event_id, user_id }], offered: [{ event_id, user_id, expires_at }] }
-- p_now is the fake-clock hook for testing.
create or replace function public.process_waitlist_expiry(p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_expired jsonb := '[]'::jsonb;
  v_offered jsonb := '[]'::jsonb;
  v_chunk jsonb;
begin
  for v_event_id in
    select event_id from public.rsvps
     where status = 'offered' and offer_expires_at <= p_now
    union
    select event_id from public.rsvps
     where status = 'waitlisted'
    order by 1
  loop
    perform 1 from public.events where id = v_event_id for update;

    with lapsed as (
      update public.rsvps
         set status = 'expired', updated_at = now()
       where event_id = v_event_id
         and status = 'offered'
         and offer_expires_at <= p_now
      returning user_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('event_id', v_event_id, 'user_id', user_id)), '[]'::jsonb)
      into v_chunk
      from lapsed;
    v_expired := v_expired || v_chunk;

    select coalesce(jsonb_agg(jsonb_build_object('event_id', v_event_id, 'user_id', o_user_id, 'expires_at', o_expires_at)), '[]'::jsonb)
      into v_chunk
      from public.offer_waitlisted_spots(v_event_id, p_now);
    v_offered := v_offered || v_chunk;
  end loop;

  return jsonb_build_object('expired', v_expired, 'offered', v_offered);
end $function$;

revoke all on function public.process_waitlist_expiry(timestamptz)
  from public, anon, authenticated;
grant execute on function public.process_waitlist_expiry(timestamptz) to service_role;

-- Admin walk-up: a waitlisted or offered person walking up is confirmed and
-- checked in, and now actually takes a spot. The previous version flipped
-- their status to 'confirmed' WITHOUT incrementing spots_taken (only
-- already-confirmed people should skip the capacity claim). Waitlisted/offered
-- people now claim capacity (their own offer excluded), or need p_force to go
-- over capacity, same as a brand-new walk-up.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.is_admin() then
    raise exception 'Only admins can add walk-up RSVPs';
  end if;

  if not exists (
    select 1 from public.events where id = p_event_id and status = 'scheduled'
  ) then
    raise exception 'Event is not scheduled';
  end if;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  if v_existing_status = 'confirmed' then
    update public.rsvps
       set checked_in_at = now(), updated_at = now()
     where event_id = p_event_id and user_id = p_profile_id;
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_event_spot(p_event_id, p_profile_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.events
       set spots_taken = spots_taken + 1, updated_at = now()
     where id = p_event_id;
  end if;

  insert into public.rsvps (event_id, user_id, status, checked_in_at)
  values (p_event_id, p_profile_id, 'confirmed', now())
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                checked_in_at = excluded.checked_in_at,
                offer_expires_at = null,
                updated_at = now();

  return 'confirmed';
end $function$;

-- -----------------------------------------------------------------------------
-- Hourly expiry job: pg_cron + pg_net -> /api/cron/waitlist, secret in Vault
-- -----------------------------------------------------------------------------
-- Run these steps in order in the Supabase SQL editor.
--
-- Step 1 — enable the extensions (or Dashboard > Database > Extensions):
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Step 2 — store the shared secret in Vault. It must be EXACTLY the same
-- value as the CRON_SECRET env var in Vercel (Project > Settings >
-- Environment Variables), which is what the route checks. Run this ONCE with
-- the real value pasted in, and do not commit the real value anywhere:
--
--   select vault.create_secret(
--     'PASTE-THE-CRON_SECRET-VALUE-HERE',
--     'cron_secret',
--     'Bearer secret for /api/cron/* routes'
--   );
--
-- To rotate it later (after changing CRON_SECRET in Vercel and redeploying):
--
--   select vault.update_secret(
--     (select id from vault.secrets where name = 'cron_secret'),
--     'NEW-VALUE'
--   );
--
-- Check it's stored (shows the name, never prints the value here):
--
--   select name, created_at from vault.secrets where name = 'cron_secret';

-- Step 3 — schedule it hourly, on the hour. The secret is read from Vault at
-- each run; nothing sensitive is stored in the job definition. Re-running
-- this statement replaces the job of the same name rather than duplicating.
select cron.schedule(
  'waitlist-expiry-hourly',
  '0 * * * *',
  $$
  select net.http_get(
    url := 'https://portal-ftgf.vercel.app/api/cron/waitlist',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (
        select decrypted_secret
          from vault.decrypted_secrets
         where name = 'cron_secret'
      )
    ),
    timeout_milliseconds := 30000
  );
  $$
);

-- Verify (after the top of the next hour, or trigger one immediately with the
-- select below):
--   select * from cron.job where jobname = 'waitlist-expiry-hourly';
--   select * from cron.job_run_details order by start_time desc limit 5;
--   select id, status_code, content, created
--     from net._http_response order by created desc limit 5;   -- expect 200
--
-- Run it once right now without waiting for the schedule:
--   select net.http_get(
--     url := 'https://portal-ftgf.vercel.app/api/cron/waitlist',
--     headers := jsonb_build_object('Authorization', 'Bearer ' || (
--       select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'))
--   );
--
-- Turn it off:
--   select cron.unschedule('waitlist-expiry-hourly');

-- =============================================================================
-- 2026-09-21 — Unlimited events (capacity null) never waitlist anyone
-- =============================================================================
-- try_claim_event_spot compared spots_taken + offers < capacity, which is
-- NULL (not true) when capacity is null, so every RSVP to an "Unlimited"
-- event was waitlisted. Null capacity now means no limit: a claim always
-- succeeds (still counting spots_taken, still requiring a published,
-- scheduled event). The offer functions treat null the same way, so any
-- people already stuck on an unlimited event's waitlist are offered a spot on
-- the next cron run (or immediately when an admin switches an event to
-- unlimited).
create or replace function public.try_claim_event_spot(
  p_event_id bigint,
  p_holder uuid default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform 1 from public.events where id = p_event_id for update;

  update public.events e
     set spots_taken = e.spots_taken + 1, updated_at = now()
   where e.id = p_event_id
     and e.is_published
     and e.status = 'scheduled'
     and (
       e.capacity is null
       or e.spots_taken + (
            select count(*)
              from public.rsvps r
             where r.event_id = e.id
               and r.status = 'offered'
               and r.user_id is distinct from p_holder
          ) < e.capacity
     );
  return found;
end $function$;

-- Same as before except null capacity = unlimited (v_free stays null, and
-- LIMIT NULL means no limit, so everyone waiting is offered).
create or replace function public.offer_waitlisted_spots(
  p_event_id bigint,
  p_now timestamptz default now()
)
returns table (o_user_id uuid, o_expires_at timestamptz)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_free integer;
begin
  perform 1 from public.events where id = p_event_id for update;
  select * into v_event from public.events where id = p_event_id;

  if not found
     or not v_event.is_published
     or v_event.status <> 'scheduled'
     or v_event.starts_at <= p_now then
    return;
  end if;

  if v_event.capacity is not null then
    v_free := v_event.capacity - v_event.spots_taken - (
      select count(*) from public.rsvps
       where event_id = p_event_id and status = 'offered'
    );
    if v_free <= 0 then
      return;
    end if;
  end if;

  return query
  with next_up as (
    select r.id
      from public.rsvps r
     where r.event_id = p_event_id and r.status = 'waitlisted'
     order by coalesce(r.joined_at, 'infinity'::timestamptz), r.id
     limit v_free
       for update
  )
  update public.rsvps r
     set status = 'offered',
         offer_expires_at = p_now + interval '24 hours',
         updated_at = now()
    from next_up
   where r.id = next_up.id
  returning r.user_id, r.offer_expires_at;
end $function$;

-- Same as before except an unlimited event always has a free spot to offer.
create or replace function public.admin_offer_spot(p_rsvp_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_rsvp public.rsvps%rowtype;
  v_event public.events%rowtype;
  v_free integer;
begin
  if not public.is_admin() then
    raise exception 'Only admins can offer spots';
  end if;

  select event_id into v_event_id from public.rsvps where id = p_rsvp_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform 1 from public.events where id = v_event_id for update;
  select * into v_event from public.events where id = v_event_id;
  select * into v_rsvp from public.rsvps where id = p_rsvp_id for update;

  if not found or v_rsvp.status not in ('waitlisted', 'expired') then
    return jsonb_build_object('ok', false, 'reason', 'not_waitlisted');
  end if;
  if v_event.status <> 'scheduled' or not v_event.is_published then
    return jsonb_build_object('ok', false, 'reason', 'event_unavailable');
  end if;

  if v_event.capacity is not null then
    v_free := v_event.capacity - v_event.spots_taken - (
      select count(*) from public.rsvps where event_id = v_event_id and status = 'offered'
    );
    if v_free <= 0 then
      return jsonb_build_object('ok', false, 'reason', 'no_capacity');
    end if;
  end if;

  update public.rsvps
     set status = 'offered',
         offer_expires_at = now() + interval '24 hours',
         updated_at = now()
   where id = p_rsvp_id;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'user_id', v_rsvp.user_id,
    'expires_at', now() + interval '24 hours'
  );
end $function$;

-- =============================================================================
-- 2026-09-21 — Null-safe capacity checks + spots_taken reconciliation
-- =============================================================================
-- Events created by hand in the Table Editor (before the creation form) can
-- carry NULL or stale values in the columns the waitlist functions check.
-- SQL three-valued logic makes that dangerous in both directions: a NULL
-- is_published/spots_taken made try_claim_event_spot's UPDATE match nothing
-- (so everyone was waitlisted), while the same NULLs made offer_waitlisted_spots
-- and admin_offer_spot's "unavailable" guards evaluate to NULL, i.e. NOT
-- return — offering spots on an unpublished event. Every check below is now
-- explicit: NULL is_published = unpublished, NULL status = 'scheduled', NULL
-- spots_taken = 0, NULL starts_at = not started, NULL capacity = unlimited.

create or replace function public.try_claim_event_spot(
  p_event_id bigint,
  p_holder uuid default null
)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform 1 from public.events where id = p_event_id for update;

  update public.events e
     set spots_taken = coalesce(e.spots_taken, 0) + 1, updated_at = now()
   where e.id = p_event_id
     and coalesce(e.is_published, false)
     and coalesce(e.status, 'scheduled') = 'scheduled'
     and (
       e.capacity is null
       or coalesce(e.spots_taken, 0) + (
            select count(*)
              from public.rsvps r
             where r.event_id = e.id
               and r.status = 'offered'
               and r.user_id is distinct from p_holder
          ) < e.capacity
     );
  return found;
end $function$;

create or replace function public.offer_waitlisted_spots(
  p_event_id bigint,
  p_now timestamptz default now()
)
returns table (o_user_id uuid, o_expires_at timestamptz)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_free integer;
begin
  perform 1 from public.events where id = p_event_id for update;
  select * into v_event from public.events where id = p_event_id;

  if not found
     or not coalesce(v_event.is_published, false)
     or coalesce(v_event.status, 'scheduled') <> 'scheduled'
     or not coalesce(v_event.starts_at > p_now, true) then
    return;
  end if;

  if v_event.capacity is not null then
    v_free := v_event.capacity - coalesce(v_event.spots_taken, 0) - (
      select count(*) from public.rsvps
       where event_id = p_event_id and status = 'offered'
    );
    if v_free <= 0 then
      return;
    end if;
  end if;

  return query
  with next_up as (
    select r.id
      from public.rsvps r
     where r.event_id = p_event_id and r.status = 'waitlisted'
     order by coalesce(r.joined_at, 'infinity'::timestamptz), r.id
     limit v_free
       for update
  )
  update public.rsvps r
     set status = 'offered',
         offer_expires_at = p_now + interval '24 hours',
         updated_at = now()
    from next_up
   where r.id = next_up.id
  returning r.user_id, r.offer_expires_at;
end $function$;

create or replace function public.admin_offer_spot(p_rsvp_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_rsvp public.rsvps%rowtype;
  v_event public.events%rowtype;
  v_free integer;
begin
  if not public.is_admin() then
    raise exception 'Only admins can offer spots';
  end if;

  select event_id into v_event_id from public.rsvps where id = p_rsvp_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform 1 from public.events where id = v_event_id for update;
  select * into v_event from public.events where id = v_event_id;
  select * into v_rsvp from public.rsvps where id = p_rsvp_id for update;

  if not found or v_rsvp.status not in ('waitlisted', 'expired') then
    return jsonb_build_object('ok', false, 'reason', 'not_waitlisted');
  end if;
  if coalesce(v_event.status, 'scheduled') <> 'scheduled'
     or not coalesce(v_event.is_published, false) then
    return jsonb_build_object('ok', false, 'reason', 'event_unavailable');
  end if;

  if v_event.capacity is not null then
    v_free := v_event.capacity - coalesce(v_event.spots_taken, 0) - (
      select count(*) from public.rsvps where event_id = v_event_id and status = 'offered'
    );
    if v_free <= 0 then
      return jsonb_build_object('ok', false, 'reason', 'no_capacity');
    end if;
  end if;

  update public.rsvps
     set status = 'offered',
         offer_expires_at = now() + interval '24 hours',
         updated_at = now()
   where id = p_rsvp_id;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'user_id', v_rsvp.user_id,
    'expires_at', now() + interval '24 hours'
  );
end $function$;

-- One-time correction of the counter itself. spots_taken is meant to equal
-- the number of 'confirmed' rsvps, but hand-made and older events drifted
-- (e.g. one event showed capacity 1, spots_taken 3, with a single confirmed
-- RSVP — from earlier forced walk-ups and the walk-up/waitlist bug fixed
-- above). Recomputes it for every event where it's wrong or NULL; safe to
-- re-run. Admin-forced walk-ups over capacity are still 'confirmed' rows, so
-- they stay counted.
update public.events e
   set spots_taken = c.n
  from (
    select ev.id, count(r.id) filter (where r.status = 'confirmed')::integer as n
      from public.events ev
      left join public.rsvps r on r.event_id = ev.id
     group by ev.id
  ) c
 where e.id = c.id
   and e.spots_taken is distinct from c.n;

-- =============================================================================
-- 2026-09-21 — Fly fishing sizing + liability waivers (per state, per year)
-- =============================================================================

-- ---- Fly fishing sizing (registration section "fly_fishing_sizing") ---------
-- Profile-backed like the other sections: asked once, then pre-filled. The
-- needs_* booleans are NULL until answered (that's how the form tells "not
-- answered yet" from "No"). boot_size / wader_size only apply when the
-- matching needs_* is true, and the app clears them when it flips to false.
-- Replaces the old free-text "sizing" section (profiles.sizing_notes stays in
-- place, untouched, just no longer collected).
alter table public.profiles
  add column if not exists fly_fishing_experience text
    check (fly_fishing_experience in ('None', 'Beginner', 'Intermediate', 'Advanced')),
  add column if not exists needs_boots boolean,
  add column if not exists boot_size text,
  add column if not exists needs_waders boolean,
  add column if not exists wader_size text
    check (wader_size in ('S', 'M', 'L', 'XL', 'XXL')),
  add column if not exists needs_rod_reel boolean;

-- Events that had the old "sizing" section now get the new one.
update public.events
   set registration_sections = array_replace(registration_sections, 'sizing', 'fly_fishing_sizing')
 where 'sizing' = any(registration_sections);

-- ---- Waivers ------------------------------------------------------------
create table public.waivers (
  id bigserial primary key,
  state text not null,              -- 'CO' or 'GA'
  year int not null,
  version int not null,
  title text not null,
  body_markdown text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (state, version)
);

create table public.waiver_signatures (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  waiver_id bigint not null references public.waivers(id),
  signed_name text not null,
  signed_at timestamptz not null default now(),
  unique (user_id, waiver_id)
);

-- "The active waiver" for a state + year is the highest-version row with
-- is_active = true. Adding a version never edits or deactivates an older row
-- (people have signed it) — the newer version simply supersedes it, and
-- everyone re-signs at their next RSVP.
create index waivers_state_year_idx
  on public.waivers (state, year, version desc)
  where is_active;

create index waiver_signatures_waiver_idx
  on public.waiver_signatures (waiver_id);

alter table public.waivers enable row level security;
alter table public.waiver_signatures enable row level security;

-- Anyone signed in can read active waivers; admins can also see inactive ones
-- and are the only ones who can add a version.
create policy waivers_read_active on public.waivers
  for select to authenticated
  using (is_active);

create policy waivers_admin_read_all on public.waivers
  for select to authenticated
  using (public.is_admin());

create policy waivers_admin_insert on public.waivers
  for insert to authenticated
  with check (public.is_admin());

-- A user reads and inserts only their own signatures; admins read all.
create policy waiver_signatures_read_own on public.waiver_signatures
  for select to authenticated
  using (user_id = auth.uid());

create policy waiver_signatures_admin_read_all on public.waiver_signatures
  for select to authenticated
  using (public.is_admin());

create policy waiver_signatures_insert_own on public.waiver_signatures
  for insert to authenticated
  with check (user_id = auth.uid() and length(btrim(signed_name)) > 0);

-- Immutability: no UPDATE or DELETE policies exist, and the privileges are
-- revoked too so a future permissive policy can't reopen it by accident.
-- (Deleting an auth user still cascades to their signatures, by design.)
revoke all on public.waivers, public.waiver_signatures from anon;
revoke update, delete, truncate on public.waivers, public.waiver_signatures from authenticated;
grant select, insert on public.waivers, public.waiver_signatures to authenticated;
grant usage, select on sequence public.waivers_id_seq, public.waiver_signatures_id_seq to authenticated;
grant all on public.waivers, public.waiver_signatures to service_role;
grant usage, select on sequence public.waivers_id_seq, public.waiver_signatures_id_seq to service_role;

-- ---- Which waiver an event uses ---------------------------------------------
-- 'CO' or 'GA', defaulted from the chapter and overridable on the event forms.
alter table public.events
  add column if not exists waiver_state text
    check (waiver_state in ('CO', 'GA'));

create or replace function public.default_event_waiver_state()
returns trigger
language plpgsql
as $function$
begin
  if new.waiver_state is null then
    new.waiver_state := case
      when new.chapter in ('Denver', 'CO Springs', 'Colorado Springs') then 'CO'
      when new.chapter in ('Atlanta', 'Rome') then 'GA'
    end;
  end if;
  return new;
end $function$;

create trigger events_default_waiver_state
  before insert or update on public.events
  for each row execute function public.default_event_waiver_state();

-- Backfill existing events (the trigger only covers writes from now on).
update public.events
   set waiver_state = case
     when chapter in ('Denver', 'CO Springs', 'Colorado Springs') then 'CO'
     when chapter in ('Atlanta', 'Rome') then 'GA'
   end
 where waiver_state is null;

-- =============================================================================
-- 2026-09-21 — Waiver state always follows the chapter; directory is not an event section
-- =============================================================================
-- Waiver state is no longer a per-event choice. The trigger now derives it
-- from the chapter on every insert and update (Denver, CO Springs → CO;
-- Atlanta, Rome → GA), overriding whatever was passed. A chapter it doesn't
-- recognise leaves the column as it was.
create or replace function public.default_event_waiver_state()
returns trigger
language plpgsql
as $function$
declare
  v_state text;
begin
  v_state := case
    when new.chapter in ('Denver', 'CO Springs', 'Colorado Springs') then 'CO'
    when new.chapter in ('Atlanta', 'Rome') then 'GA'
  end;
  if v_state is not null then
    new.waiver_state := v_state;
  end if;
  return new;
end $function$;

-- Correct any event where an earlier per-event override no longer matches.
update public.events
   set waiver_state = case
     when chapter in ('Denver', 'CO Springs', 'Colorado Springs') then 'CO'
     when chapter in ('Atlanta', 'Rome') then 'GA'
   end
 where chapter in ('Denver', 'CO Springs', 'Colorado Springs', 'Atlanta', 'Rome')
   and waiver_state is distinct from case
     when chapter in ('Denver', 'CO Springs', 'Colorado Springs') then 'CO'
     when chapter in ('Atlanta', 'Rome') then 'GA'
   end;

-- Participant directory opt-in is a standing preference on the profile and
-- sign-up flow (profiles.directory_opt_in, untouched), not something an event
-- asks for. Remove it from every event's registration_sections.
update public.events
   set registration_sections = array_remove(registration_sections, 'directory')
 where 'directory' = any(registration_sections);

-- =============================================================================
-- 2026-09-21 — Waiver is universal: every event requires it
-- =============================================================================
-- The waiver is no longer a per-event registration section (like the
-- emergency contact, it applies to every event), so remove the id from every
-- event's registration_sections.
update public.events
   set registration_sections = array_remove(registration_sections, 'waiver')
 where 'waiver' = any(registration_sections);

-- Since every event needs a waiver, waiver_state can never be blank. The
-- trigger from the previous entry fills it from the chapter on every write
-- (BEFORE triggers run ahead of NOT NULL checks), so this only rejects an
-- event whose chapter isn't one of Denver, CO Springs, Atlanta, Rome. If any
-- existing event is still NULL this stops first and names them — fix their
-- chapter (or set waiver_state by hand) and re-run.
do $$
declare
  v_ids text;
begin
  select string_agg(id::text, ', ' order by id)
    into v_ids
    from public.events
   where waiver_state is null;
  if v_ids is not null then
    raise exception 'events with no waiver_state (unrecognised chapter?): %', v_ids;
  end if;
end $$;

alter table public.events
  alter column waiver_state set not null;

-- =============================================================================
-- 2026-09-21 — Lowering capacity expires offers that no longer fit; update-my-registration
-- =============================================================================

-- When an admin lowers an event's capacity, open waitlist offers can end up
-- holding more spots than exist (spots_taken + open offers > capacity), and
-- those people would hit "spot no longer available" on Claim. This expires the
-- offers that no longer fit — the people who joined the waitlist LAST lose
-- theirs first, so earlier joiners keep theirs — and returns who was expired
-- so the app can send the usual "offer lapsed" email. Changes nothing when
-- everything still fits or the event is unlimited (capacity null).
-- Internal: service-role only, like offer_waitlisted_spots.
create or replace function public.expire_excess_offers(p_event_id bigint)
returns table (o_user_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_room integer;
  v_offered integer;
begin
  perform 1 from public.events where id = p_event_id for update;
  select * into v_event from public.events where id = p_event_id;

  if not found or v_event.capacity is null then
    return;
  end if;

  v_room := greatest(v_event.capacity - coalesce(v_event.spots_taken, 0), 0);
  select count(*) into v_offered
    from public.rsvps
   where event_id = p_event_id and status = 'offered';

  if v_offered <= v_room then
    return;
  end if;

  return query
  with excess as (
    select r.id
      from public.rsvps r
     where r.event_id = p_event_id and r.status = 'offered'
     order by coalesce(r.joined_at, 'infinity'::timestamptz) desc, r.id desc
     limit v_offered - v_room
       for update
  )
  update public.rsvps r
     set status = 'expired', updated_at = now()
    from excess
   where r.id = excess.id
  returning r.user_id;
end $function$;

revoke all on function public.expire_excess_offers(bigint) from public, anon, authenticated;
grant execute on function public.expire_excess_offers(bigint) to service_role;

-- "Update my registration": saves a participant's answers to an RSVP they
-- already hold. Unlike rsvp_to_event it can never create a row or touch
-- capacity — if the caller has no active RSVP (say they cancelled in another
-- tab) it does nothing and returns NULL, instead of quietly re-registering
-- them. p_update_dietary says whether this event collects the dietary answer
-- (if not, the existing note is left alone). Returns their unchanged status.
create or replace function public.update_rsvp_answers(
  p_event_id bigint,
  p_dietary text default null,
  p_update_dietary boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
begin
  update public.rsvps
     set dietary_notes = case when p_update_dietary then p_dietary else dietary_notes end,
         updated_at = now()
   where event_id = p_event_id
     and user_id = auth.uid()
     and status in ('confirmed', 'waitlisted', 'offered')
  returning status into v_status;

  return v_status;
end $function$;

-- =============================================================================
-- 2026-09-21 — Capacity-displaced offers go back on the waitlist, not "expired"
-- =============================================================================
-- Replaces the body of expire_excess_offers (name kept so existing callers
-- keep working). When an admin lowers capacity and an open offer no longer
-- fits, the person hasn't done anything wrong — the spot just doesn't exist —
-- so instead of marking the offer 'expired' (which drops them off the list)
-- it returns them to 'waitlisted' with their ORIGINAL joined_at, i.e. their
-- old place in line. Same choice of who: the latest joiners lose their offer
-- first. Still never offers a spot to anyone: with no room, the next person
-- in line stays waiting. Cron-lapsed offers are unchanged (still 'expired').
create or replace function public.expire_excess_offers(p_event_id bigint)
returns table (o_user_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_room integer;
  v_offered integer;
begin
  perform 1 from public.events where id = p_event_id for update;
  select * into v_event from public.events where id = p_event_id;

  if not found or v_event.capacity is null then
    return;
  end if;

  v_room := greatest(v_event.capacity - coalesce(v_event.spots_taken, 0), 0);
  select count(*) into v_offered
    from public.rsvps
   where event_id = p_event_id and status = 'offered';

  if v_offered <= v_room then
    return;
  end if;

  return query
  with excess as (
    select r.id
      from public.rsvps r
     where r.event_id = p_event_id and r.status = 'offered'
     order by coalesce(r.joined_at, 'infinity'::timestamptz) desc, r.id desc
     limit v_offered - v_room
       for update
  )
  update public.rsvps r
     set status = 'waitlisted', offer_expires_at = null, updated_at = now()
    from excess
   where r.id = excess.id
  returning r.user_id;
end $function$;

-- =============================================================================
-- 2026-09-21 — Keep the roster's dietary note in sync with the profile answer
-- =============================================================================
-- rsvps.dietary_notes is a copy of the person's profiles.dietary_notes for
-- events that collect dietary (the roster and print sheet read the copy). The
-- copy used to be written only by the RSVP form, from the form's own state —
-- so if the profile changed elsewhere first (profile page, another event, an
-- earlier "Update my registration"), the form could write the OLD answer over
-- it and the roster showed a stale value. The app now sends the profile's
-- value, and this makes the copy correct by construction: whenever a profile's
-- dietary answer changes, every active RSVP of theirs for an upcoming,
-- scheduled event that collects dietary is updated to match. "No" / blank
-- become no note, same as the RSVP form.
create or replace function public.dietary_note_from_profile(p_value text)
returns text
language sql
immutable
as $function$
  select case
    when p_value is null or btrim(p_value) = '' or btrim(p_value) = 'None' then null
    else btrim(p_value)
  end;
$function$;

create or replace function public.sync_profile_dietary_to_rsvps()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.rsvps r
     set dietary_notes = public.dietary_note_from_profile(new.dietary_notes),
         updated_at = now()
    from public.events e
   where r.user_id = new.id
     and e.id = r.event_id
     and r.status in ('confirmed', 'waitlisted', 'offered')
     and 'dietary' = any(e.registration_sections)
     and e.status = 'scheduled'
     and e.starts_at > now()
     and r.dietary_notes is distinct from public.dietary_note_from_profile(new.dietary_notes);
  return new;
end $function$;

drop trigger if exists profiles_sync_dietary_to_rsvps on public.profiles;
create trigger profiles_sync_dietary_to_rsvps
  after update of dietary_notes on public.profiles
  for each row
  when (old.dietary_notes is distinct from new.dietary_notes)
  execute function public.sync_profile_dietary_to_rsvps();

-- One-time repair of copies that are already stale (same rule as the trigger).
update public.rsvps r
   set dietary_notes = public.dietary_note_from_profile(p.dietary_notes),
       updated_at = now()
  from public.profiles p, public.events e
 where p.id = r.user_id
   and e.id = r.event_id
   and r.status in ('confirmed', 'waitlisted', 'offered')
   and 'dietary' = any(e.registration_sections)
   and e.status = 'scheduled'
   and e.starts_at > now()
   and r.dietary_notes is distinct from public.dietary_note_from_profile(p.dietary_notes);

-- =============================================================================
-- 2026-09-21 — Dietary copy: "answered No" is stored, distinct from "never answered"
-- =============================================================================
-- rsvps.dietary_notes now has three distinct states instead of two:
--   NULL      never answered (the roster shows a "not answered" marker)
--   'None'    answered "No" — no restrictions (the roster shows "No restrictions")
--   any text  the restrictions
-- Before, "No" was dropped to NULL, so it looked the same as never answering.
-- The sync trigger already calls dietary_note_from_profile for the value, so
-- changing that one function changes the trigger too: a profile answer of
-- 'None' now lands on the RSVP row as 'None'. A blank/NULL profile answer stays
-- NULL. (The app's RSVP form, "Update my registration" and the walk-up path
-- send the same three-state value.)
create or replace function public.dietary_note_from_profile(p_value text)
returns text
language sql
immutable
as $function$
  select case
    when p_value is null or btrim(p_value) = '' then null
    else btrim(p_value)
  end;
$function$;

-- Repair: bring every active RSVP for an upcoming, scheduled event that
-- collects dietary in line with its person's profile — this is what turns the
-- earlier "answered No" rows (stored as NULL) into 'None'. "Is distinct from"
-- compares NULLs correctly, so a NULL copy IS filled when the profile has an
-- answer, and a NULL copy for someone who never answered stays NULL.
update public.rsvps r
   set dietary_notes = public.dietary_note_from_profile(p.dietary_notes),
       updated_at = now()
  from public.profiles p, public.events e
 where p.id = r.user_id
   and e.id = r.event_id
   and r.status in ('confirmed', 'waitlisted', 'offered')
   and 'dietary' = any(e.registration_sections)
   and e.status = 'scheduled'
   and e.starts_at > now()
   and r.dietary_notes is distinct from public.dietary_note_from_profile(p.dietary_notes);

-- =============================================================================
-- 2026-09-22 — Volunteer registry: role types, approvals, registration
-- =============================================================================
-- Builds the volunteer registry (volunteers, volunteer_role_types,
-- volunteer_role_approvals, volunteer_certifications), the invite +
-- registration flow, and the admin screens for all of it. Does NOT build
-- event volunteer signups (the existing volunteer_opportunities /
-- volunteer_signups tables are untouched beyond a new role_type_id column)
-- or the health history form (volunteers.health_history_outstanding is set
-- true at registration as a placeholder; the form itself is a future entry).
--
-- Design note on admin_notes: the brief calls for an `admin_notes` column on
-- `volunteers`, readable/writable only by admins with
-- profiles.can_view_volunteer_screening, "enforced in RLS, not just the UI".
-- Postgres RLS policies are row-scoped, not column-scoped — a SELECT policy
-- either returns a whole row or none of it, so a flag-gated column can't be
-- hidden from *some* admins on the same row via a table-level policy (and
-- Supabase's shared `authenticated` role rules out column GRANTs, which are
-- role-scoped, not per-user). admin_notes is therefore split into its own
-- one-row-per-volunteer table, `volunteer_screening_notes`, with its own RLS
-- policy gated on can_view_volunteer_screening() — the only way this is
-- actually enforced at the database layer rather than trusted to the UI.

-- ---- Waivers: participant vs. volunteer -------------------------------------
-- Existing rows default to 'participant' (unchanged behavior). The prior
-- unique (state, version) constraint is replaced with (state, audience,
-- version) so a state can have independent version sequences per audience —
-- e.g. CO participant v3 and CO volunteer v1 coexisting.
alter table public.waivers
  add column if not exists audience text not null default 'participant'
    check (audience in ('participant', 'volunteer'));

alter table public.waivers drop constraint if exists waivers_state_version_key;
alter table public.waivers
  add constraint waivers_state_audience_version_key unique (state, audience, version);

drop index if exists waivers_state_year_idx;
create index waivers_state_year_idx
  on public.waivers (state, audience, year, version desc)
  where is_active;

-- ---- Profile columns for the volunteer registration form --------------------
alter table public.profiles
  add column if not exists tshirt_size text,
  add column if not exists favorite_snack text,
  add column if not exists favorite_na_beverage text,
  add column if not exists skill_interests text[] not null default '{}'::text[],
  add column if not exists skill_interests_other text,
  add column if not exists program_interests text[] not null default '{}'::text[],
  add column if not exists can_view_volunteer_screening boolean not null default false;

-- Mirrors is_admin(): SECURITY DEFINER so RLS policies (below) can call it
-- from a `volunteer_screening_notes` policy without recursing into
-- `profiles` under RLS.
create or replace function public.can_view_volunteer_screening(p_user_id uuid default auth.uid())
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select can_view_volunteer_screening from public.profiles where id = p_user_id),
    false
  );
$function$;

-- ---- Role types ---------------------------------------------------------
create table public.volunteer_role_types (
  id bigserial primary key,
  key text not null unique,
  name text not null,
  description text,
  for_retreats boolean not null default false,
  for_chapter_events boolean not null default false,
  requires_cert boolean not null default false,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.volunteer_role_types
  (key, name, for_retreats, for_chapter_events, requires_cert, sort_order)
values
  ('retreat_lead', 'Retreat Lead', true, false, true, 10),
  ('logistics_coordinator', 'Logistics Coordinator', true, false, true, 20),
  ('lead_fly_fishing_instructor', 'Lead Fly Fishing Instructor', true, false, true, 30),
  ('fishing_instructor', 'Fishing Instructor', true, true, false, 40),
  ('mens_night_lead', 'Men''s Night Lead', false, true, false, 50),
  ('fish_a_long_lead', 'Fish A-Long Lead', false, true, false, 60),
  ('fly_tying_lead', 'Fly Tying Lead', false, true, false, 70),
  ('community_engagement_event_lead', 'Community Engagement Event Lead', false, true, false, 80),
  ('other_chapter_program_lead', 'Other Chapter Program Lead', false, true, false, 90),
  ('program_community_engagement_support', 'Program/Community Engagement Support', false, true, false, 100)
on conflict (key) do nothing;

alter table public.volunteer_role_types enable row level security;

-- Reference data used by the event builder and the registry — readable and
-- writable by any admin (deactivating/reordering isn't screening-sensitive).
-- No DELETE policy or grant anywhere: the admin UI only ever offers
-- add/edit/reorder/deactivate, never delete, since a role type with
-- approvals or opportunities attached must never lose its row.
create policy volunteer_role_types_admin_all on public.volunteer_role_types
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.volunteer_role_types from anon;
grant select, insert, update on public.volunteer_role_types to authenticated;
grant usage, select on sequence public.volunteer_role_types_id_seq to authenticated;
grant all on public.volunteer_role_types to service_role;
grant usage, select on sequence public.volunteer_role_types_id_seq to service_role;

-- ---- Volunteers -----------------------------------------------------------
create table public.volunteers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'invited'
    check (status in ('invited', 'registered', 'approved', 'inactive', 'declined')),
  invited_at timestamptz,
  registered_at timestamptz,
  approved_at timestamptz,
  health_history_outstanding boolean not null default false,
  is_18_plus boolean,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.volunteers enable row level security;

create policy volunteers_select_own on public.volunteers
  for select to authenticated
  using (user_id = auth.uid());

create policy volunteers_select_admin on public.volunteers
  for select to authenticated
  using (public.is_admin());

-- Deliberately NO "volunteer can update their own row" policy: status,
-- approved_at etc. carry meaning (an approval) that must never be settable
-- by a direct client UPDATE on an arbitrary column — RLS is row-scoped, so a
-- blanket "own row" UPDATE policy would let a volunteer PATCH their own
-- status straight to 'approved'. The registration form's own transition
-- (invited/registered -> registered) instead goes through the
-- SECURITY DEFINER function below, the same reasoning rsvp_to_event /
-- cancel_rsvp already apply to rsvps. Any admin can still update any row
-- directly (status changes, backfill) — that data isn't screening-sensitive.
create policy volunteers_update_admin on public.volunteers
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

create policy volunteers_insert_admin on public.volunteers
  for insert to authenticated
  with check (public.is_admin());

revoke all on public.volunteers from anon;
grant select, insert, update on public.volunteers to authenticated;
grant all on public.volunteers to service_role;

-- The volunteer registration form's only write to `volunteers`: moves an
-- invited (or already-registered, for a resubmit) row to 'registered'.
-- Refuses if p_is_18_plus is false or the row isn't in a state that should
-- transition (e.g. 'approved', 'inactive', 'declined') — the caller's own
-- validation should never let either happen, this is the DB-enforced
-- backstop.
create or replace function public.complete_volunteer_registration(p_is_18_plus boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not p_is_18_plus then
    raise exception 'Must confirm 18 years of age or older';
  end if;

  update public.volunteers
     set status = 'registered',
         registered_at = coalesce(registered_at, now()),
         is_18_plus = true,
         health_history_outstanding = true,
         updated_at = now()
   where user_id = auth.uid()
     and status in ('invited', 'registered');

  if not found then
    raise exception 'No volunteer invitation found for this account';
  end if;
end $function$;

revoke all on function public.complete_volunteer_registration(boolean) from public, anon;
grant execute on function public.complete_volunteer_registration(boolean) to authenticated;

-- ---- Screening-only notes (see the design note at the top of this entry) ----
create table public.volunteer_screening_notes (
  volunteer_id uuid primary key references public.volunteers(user_id) on delete cascade,
  admin_notes text,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

alter table public.volunteer_screening_notes enable row level security;

create policy volunteer_screening_notes_admin on public.volunteer_screening_notes
  for all to authenticated
  using (public.is_admin() and public.can_view_volunteer_screening())
  with check (public.is_admin() and public.can_view_volunteer_screening());

revoke all on public.volunteer_screening_notes from anon;
grant select, insert, update on public.volunteer_screening_notes to authenticated;
grant all on public.volunteer_screening_notes to service_role;

-- ---- Role approvals -------------------------------------------------------
create table public.volunteer_role_approvals (
  id bigserial primary key,
  volunteer_id uuid not null references public.volunteers(user_id) on delete cascade,
  role_type_id bigint not null references public.volunteer_role_types(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz not null default now(),
  revoked_by uuid references auth.users(id),
  revoked_at timestamptz
);

-- At most one ACTIVE (unrevoked) approval per (volunteer, role type) — a
-- revoke-then-reapprove is a fresh row, which this partial index allows
-- since the earlier row's revoked_at is no longer null.
create unique index volunteer_role_approvals_active_idx
  on public.volunteer_role_approvals (volunteer_id, role_type_id)
  where revoked_at is null;

create index volunteer_role_approvals_volunteer_idx
  on public.volunteer_role_approvals (volunteer_id);

alter table public.volunteer_role_approvals enable row level security;

-- Admin-only both ways — revoking sets revoked_by/revoked_at (UPDATE), the
-- row itself is never deleted (no DELETE policy or grant).
create policy volunteer_role_approvals_admin_select on public.volunteer_role_approvals
  for select to authenticated
  using (public.is_admin());

create policy volunteer_role_approvals_admin_insert on public.volunteer_role_approvals
  for insert to authenticated
  with check (public.is_admin());

create policy volunteer_role_approvals_admin_update on public.volunteer_role_approvals
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.volunteer_role_approvals from anon;
grant select, insert, update on public.volunteer_role_approvals to authenticated;
grant usage, select on sequence public.volunteer_role_approvals_id_seq to authenticated;
grant all on public.volunteer_role_approvals to service_role;
grant usage, select on sequence public.volunteer_role_approvals_id_seq to service_role;

-- ---- Certifications -------------------------------------------------------
create table public.volunteer_certifications (
  id bigserial primary key,
  volunteer_id uuid not null references public.volunteers(user_id) on delete cascade,
  kind text not null default 'first_aid_cpr_aed',
  file_path text,
  issued_on date,
  expires_on date,
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create index volunteer_certifications_volunteer_idx
  on public.volunteer_certifications (volunteer_id);

alter table public.volunteer_certifications enable row level security;

create policy volunteer_certifications_select_own on public.volunteer_certifications
  for select to authenticated
  using (volunteer_id = auth.uid());

create policy volunteer_certifications_select_admin on public.volunteer_certifications
  for select to authenticated
  using (public.is_admin());

-- verified_by/verified_at must stay null on a volunteer's own insert — those
-- are only ever set by an admin (the separate admin policy below has no such
-- restriction), so a volunteer can never self-verify their own upload.
create policy volunteer_certifications_insert_own on public.volunteer_certifications
  for insert to authenticated
  with check (volunteer_id = auth.uid() and verified_by is null and verified_at is null);

create policy volunteer_certifications_insert_admin on public.volunteer_certifications
  for insert to authenticated
  with check (public.is_admin());

-- Own UPDATE lets a volunteer fix a typo before it's verified; admin UPDATE
-- is how verified_by/verified_at get set.
-- Same guard as the insert policy above: a volunteer's own update can never
-- leave verified_by/verified_at set (so they can't self-verify by editing an
-- existing row either); the admin policy below is the only path that sets them.
create policy volunteer_certifications_update_own on public.volunteer_certifications
  for update to authenticated
  using (volunteer_id = auth.uid())
  with check (volunteer_id = auth.uid() and verified_by is null and verified_at is null);

create policy volunteer_certifications_update_admin on public.volunteer_certifications
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.volunteer_certifications from anon;
grant select, insert, update on public.volunteer_certifications to authenticated;
grant usage, select on sequence public.volunteer_certifications_id_seq to authenticated;
grant all on public.volunteer_certifications to service_role;
grant usage, select on sequence public.volunteer_certifications_id_seq to service_role;

-- Private bucket: a volunteer can upload/read only their own files (path
-- convention `${volunteer_id}/...`), admins can read all. No update/delete
-- policy — re-uploading is a new object/row, matching "optional at
-- registration" rather than an editable one.
insert into storage.buckets (id, name, public)
values ('volunteer-certifications', 'volunteer-certifications', false)
on conflict (id) do nothing;

create policy volunteer_certifications_storage_own_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'volunteer-certifications'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy volunteer_certifications_storage_own_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'volunteer-certifications'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

create policy volunteer_certifications_storage_admin_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'volunteer-certifications'
    and public.is_admin()
  );

-- ---- Event volunteer roles: link to a role type ------------------------
-- Nullable, and existing free-text rows are left alone — the event builder's
-- volunteer step now also offers picking a role type (filtered to
-- for_chapter_events + active), but a role can still be pure free text.
alter table public.volunteer_opportunities
  add column if not exists role_type_id bigint references public.volunteer_role_types(id);

-- =============================================================================
-- 2026-09-22 — Virtual events, no-local-chapter rename, event Zoom details,
-- Outreach -> Community Engagement rename
-- =============================================================================
-- Four small, independent changes bundled together since they touched the
-- same review pass:
--  - events.virtual_link / events.virtual_access_notes: per-event Zoom/
--    meeting details, shown on the event page only to someone with a
--    confirmed RSVP and included in the confirmation/reminder emails and the
--    .ics (see lib/email/ics.ts, lib/email/send.ts). Kept as plain columns
--    on `events` rather than a new table — see the comment on IcsEventInput
--    in lib/email/ics.ts for where a reusable per-event-type default would
--    plug in later without reworking this.
--  - The "Virtual" event chapter and "No local chapter" participant chapter
--    both resolve to the Colorado waiver by app-level default (the
--    deliberate-default comment on waiverStateForChapter in lib/waivers.ts
--    explains why) — the trigger below is the matching DB-level backstop for
--    a direct/bulk insert that skips the app.
--  - profiles.chapter's existing "not local to any chapter" sentinel is
--    renamed from 'Not local to a chapter' to 'No local chapter' (same
--    column, same concept — just a clearer label going forward).
--  - "Outreach Events" (a volunteer program-interest value) and any
--    'Outreach' events.event_type rows are renamed to their "Community
--    Engagement" equivalents, matching the event-type rename already in
--    lib/event-types.ts.

alter table public.events
  add column if not exists virtual_link text,
  add column if not exists virtual_access_notes text;

-- Matches waiverStateForChapter's deliberate CO default in lib/waivers.ts —
-- keep the two in sync if that default ever changes.
create or replace function public.default_event_waiver_state()
returns trigger
language plpgsql
as $function$
begin
  if new.waiver_state is null then
    new.waiver_state := case
      when new.chapter in ('Denver', 'CO Springs', 'Colorado Springs', 'Virtual') then 'CO'
      when new.chapter in ('Atlanta', 'Rome') then 'GA'
    end;
  end if;
  return new;
end $function$;

update public.profiles
  set chapter = 'No local chapter'
  where chapter = 'Not local to a chapter';

update public.events
  set event_type = 'Community Engagement'
  where event_type = 'Outreach';

update public.profiles
  set program_interests = array_replace(program_interests, 'Outreach Events', 'Community Engagement Events')
  where 'Outreach Events' = any(program_interests);

-- =============================================================================
-- 2026-09-22 — Event types as data, event templates, per-occurrence note
-- =============================================================================
-- Three independent additions:
--  - event_types replaces the hardcoded EVENT_TYPES list (lib/event-types.ts)
--    as the single source of truth for the "Event type" picker, with its own
--    admin screen (add/rename/reorder/deactivate) at /protected/admin/event-types.
--    events.event_type stays a plain text column, exactly like events.chapter
--    stays plain text against the hardcoded CHAPTERS list — no FK, so a type
--    that's later renamed or deactivated never breaks an event that already
--    used it. Deactivating only removes it from new events' picker (still
--    shown, unselectable-as-new, on an existing event that already has it);
--    there is deliberately no DELETE policy or grant on this table, mirroring
--    volunteer_role_types below it, so "a type in use can't be deleted" is
--    true by construction rather than a check the app has to enforce.
--  - event_templates / event_template_roles: a reusable starting point for
--    the create wizard (description, capacity, registration sections,
--    virtual details, and a set of volunteer roles with shift times stored
--    as minute offsets from the event's start, so they move with whatever
--    time is entered). Applying a template only ever copies values onto a
--    new event at creation time — there is no link stored back from events
--    to the template that seeded them, so editing or deactivating a template
--    can never change an event already created from it.
--  - events.occurrence_note: a short public note for one specific occurrence
--    (e.g. "Tonight we're tying a Pat's Rubber Legs"), distinct from the
--    existing custom_email_note (email-only, never shown on the site) and
--    never pre-filled by a template.

-- ---- Event types -----------------------------------------------------------
create table public.event_types (
  id bigserial primary key,
  key text not null unique,
  name text not null unique,
  default_registration_sections text[] not null default '{}'::text[],
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.event_types (key, name, default_registration_sections, sort_order)
values
  ('community_engagement', 'Community Engagement', '{}', 10),
  ('fly_tying', 'Fly Tying', '{}', 20),
  ('fish_a_long', 'Fish A-Long', '{fly_fishing_sizing}', 30),
  ('fly_fishing_education', 'Fly Fishing Education', '{}', 40),
  ('mens_night', 'Men''s Night', '{}', 50),
  ('virtual_mens_night', 'Virtual Men''s Night', '{}', 60),
  ('off_the_water', 'Off the Water', '{}', 70),
  ('social_event', 'Social Event', '{dietary}', 80),
  ('other', 'Other', '{}', 90)
on conflict (key) do nothing;

alter table public.event_types enable row level security;

create policy event_types_admin_all on public.event_types
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.event_types from anon;
grant select, insert, update on public.event_types to authenticated;
grant usage, select on sequence public.event_types_id_seq to authenticated;
grant all on public.event_types to service_role;
grant usage, select on sequence public.event_types_id_seq to service_role;

-- ---- Event templates --------------------------------------------------------
create table public.event_templates (
  id bigserial primary key,
  name text not null,
  -- Free text, matching events.event_type — not an FK, same reasoning as
  -- event_types above (a renamed/deactivated type never breaks a template
  -- that referenced it; applying it just carries the text over).
  event_type text not null,
  -- Null = available to every chapter's create wizard; set = only shown when
  -- that chapter is selected.
  chapter text,
  description text,
  default_capacity integer,
  default_registration_sections text[] not null default '{}'::text[],
  default_virtual_link text,
  default_virtual_access_notes text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.event_templates enable row level security;

create policy event_templates_admin_all on public.event_templates
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.event_templates from anon;
grant select, insert, update on public.event_templates to authenticated;
grant usage, select on sequence public.event_templates_id_seq to authenticated;
grant all on public.event_templates to service_role;
grant usage, select on sequence public.event_templates_id_seq to service_role;

create table public.event_template_roles (
  id bigserial primary key,
  template_id bigint not null references public.event_templates(id) on delete cascade,
  -- The title comes from the catalog (role_type_id); description and
  -- what_to_bring are the parts that are standard per PROGRAM rather than
  -- per role type (e.g. what to bring to a Fly Tying Night applies to every
  -- role at it, not to "Fly Tying Lead" as a role type in general), so they
  -- live on the template role, not on volunteer_role_types.
  role_type_id bigint not null references public.volunteer_role_types(id),
  description text,
  what_to_bring text,
  -- Minutes relative to the event's start (can be negative, e.g. a setup
  -- role starting 60 minutes before the event itself) — applying the
  -- template computes actual HH:MM shift times from these once the create
  -- wizard has a date and time to apply them to.
  shift_start_offset integer not null,
  shift_end_offset integer not null,
  number_needed integer not null default 1,
  sort_order integer not null default 0
);

create index event_template_roles_template_idx on public.event_template_roles (template_id);

alter table public.event_template_roles enable row level security;

create policy event_template_roles_admin_all on public.event_template_roles
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.event_template_roles from anon;
grant select, insert, update, delete on public.event_template_roles to authenticated;
grant usage, select on sequence public.event_template_roles_id_seq to authenticated;
grant all on public.event_template_roles to service_role;
grant usage, select on sequence public.event_template_roles_id_seq to service_role;

-- ---- Per-occurrence note -----------------------------------------------------
alter table public.events
  add column if not exists occurrence_note text;

-- =============================================================================
-- 2026-09-22 — Template role shift times: independent start/end anchors
-- =============================================================================
-- event_template_roles.shift_start_offset / shift_end_offset (see the
-- "event templates" entry above) were both minutes relative to the event's
-- START, which made an end-of-event role (e.g. cleanup) drift whenever the
-- event's own length changed. Each boundary now anchors independently to
-- either the event's start or its end:
--   shift_start_anchor / shift_end_anchor: 'event_start' | 'event_end'
-- defaulting to start-anchored/end-anchored respectively — setup begins
-- before doors (event_start), cleanup ends after the event (event_end),
-- which is the common case. The offset columns are unchanged in shape, just
-- now read relative to their own anchor instead of always the start.
--
-- No real template rows exist yet (confirmed with the user before writing
-- this), so there's no value-preserving conversion to do — the reset below
-- is defensive only, in case a row was created between then and now.

alter table public.event_template_roles
  add column if not exists shift_start_anchor text not null default 'event_start'
    check (shift_start_anchor in ('event_start', 'event_end')),
  add column if not exists shift_end_anchor text not null default 'event_end'
    check (shift_end_anchor in ('event_start', 'event_end'));

update public.event_template_roles
  set shift_end_offset = 0
  where shift_end_anchor = 'event_end';

-- =============================================================================
-- 2026-09-22 — Volunteer signups for events
-- =============================================================================
-- volunteer_signups was one of the 5 Phase 0 tables, but had 0 rows and a
-- shape ('pending' status, notes, no cancelled_at/checked_in_at) nothing in
-- the app ever wrote to — confirmed empty before dropping and recreating it
-- to the shape this feature actually needs. volunteer_opportunities has real
-- rows, so it's altered in place, not recreated; capacity uses its existing
-- slots / slots_taken columns (not a new "number needed" column), following
-- the exact same atomic claim pattern as try_claim_event_spot for RSVPs.
--
-- No volunteer waitlist or shift swaps yet — a full shift is just "full",
-- same message either way, no queue.
--
-- Eligibility (volunteers.status = 'approved', an active
-- volunteer_role_approvals row for the role's role_type_id — or, for a
-- role_type_id-less "Custom / other" opportunity, any approved volunteer —
-- and a signed volunteer waiver for the EVENT's state/year) is enforced in
-- the server action layer (lib/actions/volunteer-signup.ts), the same way
-- the RSVP waiver check already is — see confirmRsvpAction in
-- lib/actions/rsvp.ts. The RPCs below only own the atomic capacity claim,
-- same division of responsibility as rsvp_to_event / try_claim_event_spot.
--
-- volunteer_opportunities.is_published is never set true by any code path
-- (confirmed unused before writing this) — deliberately NOT gated on here,
-- same as the rest of the app already treats it.

drop table if exists public.volunteer_signups;

create table public.volunteer_signups (
  id bigserial primary key,
  opportunity_id bigint not null references public.volunteer_opportunities(id) on delete cascade,
  -- References profiles(id), not auth.users(id) — matches the rest of the
  -- volunteer registry (volunteers.user_id, volunteer_role_approvals.volunteer_id).
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'confirmed' check (status in ('confirmed', 'cancelled')),
  signed_up_at timestamptz not null default now(),
  cancelled_at timestamptz,
  checked_in_at timestamptz,
  -- Reminder dedup, same purpose as rsvps.sent_1week_at/sent_1day_at — a
  -- volunteer reminder rides the same cron pass and event-level day-out
  -- window as the participant one, just with the shift's own content.
  sent_1week_at timestamptz,
  sent_1day_at timestamptz,
  unique (opportunity_id, user_id)
);

create index volunteer_signups_opportunity_idx on public.volunteer_signups (opportunity_id);
create index volunteer_signups_user_idx on public.volunteer_signups (user_id);

alter table public.volunteer_signups enable row level security;

create policy volunteer_signups_select_own on public.volunteer_signups
  for select to authenticated
  using (user_id = auth.uid());

create policy volunteer_signups_select_admin on public.volunteer_signups
  for select to authenticated
  using (public.is_admin());

-- Lets the check-in toggle update checked_in_at directly from the browser
-- client, same instant-feeling pattern as admin_update_rsvps.
create policy volunteer_signups_update_admin on public.volunteer_signups
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.volunteer_signups from anon;
grant select, update on public.volunteer_signups to authenticated;
grant usage, select on sequence public.volunteer_signups_id_seq to authenticated;
grant all on public.volunteer_signups to service_role;
grant usage, select on sequence public.volunteer_signups_id_seq to service_role;

-- Atomic capacity claim on volunteer_opportunities.slots_taken — same shape
-- as try_claim_event_spot on events.spots_taken. Internal only (called from
-- the two functions below, not directly by the client).
create or replace function public.try_claim_volunteer_slot(p_opportunity_id bigint)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.volunteer_opportunities vo
     set slots_taken = vo.slots_taken + 1
    from public.events e
   where vo.id = p_opportunity_id
     and vo.event_id = e.id
     and coalesce(e.is_published, false)
     and coalesce(e.status, 'scheduled') = 'scheduled'
     and vo.slots_taken < vo.slots;
  return found;
end $function$;

revoke all on function public.try_claim_volunteer_slot(bigint) from public, anon, authenticated;
grant execute on function public.try_claim_volunteer_slot(bigint) to service_role;

-- The "Sign up" button on the event page. Eligibility is already checked by
-- the caller (see lib/actions/volunteer-signup.ts) — this only owns the
-- atomic capacity claim and the upsert, same shape as rsvp_to_event.
-- Re-signing up after cancelling reclaims a slot and clears checked_in_at
-- (a fresh signup, not still checked in from before).
create or replace function public.sign_up_for_volunteer_shift(p_opportunity_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_existing_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select status into v_existing_status
    from public.volunteer_signups
   where opportunity_id = p_opportunity_id and user_id = v_uid;

  if v_existing_status = 'confirmed' then
    return 'confirmed';
  end if;

  if not public.try_claim_volunteer_slot(p_opportunity_id) then
    return 'full';
  end if;

  insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, cancelled_at, checked_in_at)
  values (p_opportunity_id, v_uid, 'confirmed', now(), null, null)
  on conflict (opportunity_id, user_id)
  do update set status = 'confirmed',
                signed_up_at = now(),
                cancelled_at = null,
                checked_in_at = null;

  return 'confirmed';
end $function$;

revoke all on function public.sign_up_for_volunteer_shift(bigint) from public, anon;
grant execute on function public.sign_up_for_volunteer_shift(bigint) to authenticated;

-- The "Cancel" button — frees the slot back. Returns 'cancelled' or
-- 'not_signed_up' (nothing to cancel, e.g. a double-click).
create or replace function public.cancel_volunteer_signup(p_opportunity_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select status into v_status
    from public.volunteer_signups
   where opportunity_id = p_opportunity_id and user_id = v_uid;

  if v_status is distinct from 'confirmed' then
    return 'not_signed_up';
  end if;

  update public.volunteer_signups
     set status = 'cancelled', cancelled_at = now()
   where opportunity_id = p_opportunity_id and user_id = v_uid;

  update public.volunteer_opportunities
     set slots_taken = greatest(slots_taken - 1, 0)
   where id = p_opportunity_id;

  return 'cancelled';
end $function$;

revoke all on function public.cancel_volunteer_signup(bigint) from public, anon;
grant execute on function public.cancel_volunteer_signup(bigint) to authenticated;

-- Admin "add a volunteer" (the walk-up equivalent) — approval eligibility is
-- checked by the caller, same as the participant path; p_force overrides
-- capacity only (mirrors admin_upsert_walkup_rsvp's p_force), returning
-- 'capacity_exceeded' without writing anything until the admin confirms.
create or replace function public.admin_add_volunteer_signup(
  p_opportunity_id bigint,
  p_user_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.is_admin() then
    raise exception 'Only admins can add a volunteer signup';
  end if;

  select status into v_existing_status
    from public.volunteer_signups
   where opportunity_id = p_opportunity_id and user_id = p_user_id;

  if v_existing_status = 'confirmed' then
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_volunteer_slot(p_opportunity_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.volunteer_opportunities
       set slots_taken = slots_taken + 1
     where id = p_opportunity_id;
  end if;

  insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, cancelled_at, checked_in_at)
  values (p_opportunity_id, p_user_id, 'confirmed', now(), null, null)
  on conflict (opportunity_id, user_id)
  do update set status = 'confirmed',
                signed_up_at = now(),
                cancelled_at = null,
                checked_in_at = null;

  return 'confirmed';
end $function$;

revoke all on function public.admin_add_volunteer_signup(bigint, uuid, boolean) from public, anon;
grant execute on function public.admin_add_volunteer_signup(bigint, uuid, boolean) to authenticated;

-- =============================================================================
-- 2026-09-22 — Volunteers can read their own role approvals (+ role types,
-- + opportunities for published events / their own shifts)
-- =============================================================================
-- volunteer_role_approvals and volunteer_role_types were admin-only for
-- SELECT, so every volunteer-facing read of them through the user's own
-- (RLS-bound) client came back empty: the /protected/volunteer "Approved
-- roles" card, the event page's eligible-roles filter (approvedRoleTypeIds),
-- and — because eligibility is checked in the server action with that same
-- client, not inside the SECURITY DEFINER RPC — the signup action itself,
-- which rejected every role-typed shift with "not approved for this role".
--
-- Additive SELECT policies only; the admin policies are unchanged and still
-- the only INSERT/UPDATE path. No recursion: the role-types policy reads
-- volunteer_role_approvals, whose policies never read volunteer_role_types.

create policy volunteer_role_approvals_select_own on public.volunteer_role_approvals
  for select to authenticated
  using (volunteer_id = auth.uid());

-- Only the role types this volunteer holds (or held) an approval for — the
-- rest of the catalog stays admin-only.
create policy volunteer_role_types_select_own_approved on public.volunteer_role_types
  for select to authenticated
  using (
    exists (
      select 1 from public.volunteer_role_approvals a
       where a.role_type_id = volunteer_role_types.id
         and a.volunteer_id = auth.uid()
    )
  );

-- volunteer_opportunities' only SELECT policy added after Phase 0 is
-- admin_select_volunteer_opportunities; the Phase 0 one isn't in this log.
-- The event page's Volunteer section, the signup/cancel actions, and the
-- volunteer home page's "Your shifts" join all read this table with the
-- user's client. Any signed-in user may see the roles on a published event
-- (the event page shows them the section either way), and a volunteer can
-- always see an opportunity they've signed up for, even after its event is
-- unpublished. Permissive, so harmless if Phase 0 already allows this.
create policy volunteer_opportunities_select_published_or_own on public.volunteer_opportunities
  for select to authenticated
  using (
    exists (
      select 1 from public.events e
       where e.id = volunteer_opportunities.event_id
         and coalesce(e.is_published, false)
    )
    or exists (
      select 1 from public.volunteer_signups s
       where s.opportunity_id = volunteer_opportunities.id
         and s.user_id = auth.uid()
    )
  );

-- =============================================================================
-- 2026-09-22 — Editable volunteer roles, cancelled roles, series trimming
-- =============================================================================
-- 1. Volunteer roles are now editable after an event is created (admin event
--    edit form). Until now volunteer_opportunities only had admin INSERT and
--    SELECT policies — editing a role's text/shift/slots is a plain admin
--    UPDATE, so it gets the same is_admin() policy as events. Deleting and
--    cancelling a role go through the SECURITY DEFINER functions below
--    instead, so the "no signups" check and the write can't race a signup.
--
-- 2. A role with signups is never deleted — it's CANCELLED: cancelled_at is
--    set, its confirmed signups move to 'cancelled' (row kept, like a
--    volunteer's own cancel), and slots_taken drops to 0. A cancelled role
--    stays on the event for history but is hidden from signup, the roster,
--    and reminders, and try_claim_volunteer_slot refuses it.
--
-- 3. Deleting events (series trimming): only occurrences nobody is on. "On"
--    means an ACTIVE rsvp (confirmed / waitlisted / offered) or a confirmed
--    volunteer signup. Inactive history rows (cancelled/expired RSVPs,
--    cancelled volunteer signups) go with the event — there's nothing left
--    for them to point at. Anything with people goes through Cancel instead.

alter table public.volunteer_opportunities
  add column if not exists cancelled_at timestamptz;

create policy admin_update_volunteer_opportunities on public.volunteer_opportunities
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant update on public.volunteer_opportunities to authenticated;

-- Same as the 2026-09-22 version plus "and vo.cancelled_at is null".
create or replace function public.try_claim_volunteer_slot(p_opportunity_id bigint)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.volunteer_opportunities vo
     set slots_taken = vo.slots_taken + 1
    from public.events e
   where vo.id = p_opportunity_id
     and vo.event_id = e.id
     and vo.cancelled_at is null
     and coalesce(e.is_published, false)
     and coalesce(e.status, 'scheduled') = 'scheduled'
     and vo.slots_taken < vo.slots;
  return found;
end $function$;

revoke all on function public.try_claim_volunteer_slot(bigint) from public, anon, authenticated;
grant execute on function public.try_claim_volunteer_slot(bigint) to service_role;

-- Deletes a role only if nobody is signed up. The row lock serializes this
-- against a concurrent sign_up_for_volunteer_shift (which updates the same
-- row via try_claim_volunteer_slot). Returns 'deleted', 'has_signups', or
-- 'not_found'. Cancelled signup rows go with it (on delete cascade).
create or replace function public.admin_delete_volunteer_opportunity(p_opportunity_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Only admins can delete a volunteer role';
  end if;

  perform 1 from public.volunteer_opportunities where id = p_opportunity_id for update;
  if not found then
    return 'not_found';
  end if;

  if exists (
    select 1 from public.volunteer_signups
     where opportunity_id = p_opportunity_id and status = 'confirmed'
  ) then
    return 'has_signups';
  end if;

  delete from public.volunteer_opportunities where id = p_opportunity_id;
  return 'deleted';
end $function$;

revoke all on function public.admin_delete_volunteer_opportunity(bigint) from public, anon;
grant execute on function public.admin_delete_volunteer_opportunity(bigint) to authenticated;

-- Cancels a role: every confirmed signup -> 'cancelled', slots_taken -> 0,
-- cancelled_at set. Returns the user_ids whose signup it cancelled, so the
-- caller can email exactly those people. Idempotent: an already-cancelled
-- role returns no rows.
create or replace function public.admin_cancel_volunteer_opportunity(p_opportunity_id bigint)
returns table (user_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Only admins can cancel a volunteer role';
  end if;

  perform 1 from public.volunteer_opportunities
   where id = p_opportunity_id and cancelled_at is null
   for update;
  if not found then
    return;
  end if;

  return query
    with cancelled as (
      update public.volunteer_signups s
         set status = 'cancelled', cancelled_at = now()
       where s.opportunity_id = p_opportunity_id and s.status = 'confirmed'
      returning s.user_id as cancelled_user_id
    )
    select c.cancelled_user_id from cancelled c;

  update public.volunteer_opportunities
     set cancelled_at = now(), slots_taken = 0
   where id = p_opportunity_id;
end $function$;

revoke all on function public.admin_cancel_volunteer_opportunity(bigint) from public, anon;
grant execute on function public.admin_cancel_volunteer_opportunity(bigint) to authenticated;

-- Deletes whichever of p_event_ids nobody is on (see 3. above) and returns
-- the ids it actually deleted; any with people are skipped, not errored, so
-- "delete all future empty occurrences" can pass the whole candidate list.
-- Locks each event row first so an RSVP arriving mid-delete (rsvp_to_event
-- updates events.spots_taken) waits and then fails on the missing row
-- rather than being silently deleted with it.
create or replace function public.admin_delete_empty_events(p_event_ids bigint[])
returns setof bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id bigint;
begin
  if not public.is_admin() then
    raise exception 'Only admins can delete events';
  end if;

  for v_id in
    select id from public.events where id = any(p_event_ids) order by id for update
  loop
    if exists (
      select 1 from public.rsvps
       where event_id = v_id and status in ('confirmed', 'waitlisted', 'offered')
    ) or exists (
      select 1 from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
       where vo.event_id = v_id and s.status = 'confirmed'
    ) then
      continue;
    end if;

    delete from public.rsvps where event_id = v_id;
    delete from public.volunteer_opportunities where event_id = v_id;
    delete from public.events where id = v_id;
    return next v_id;
  end loop;
end $function$;

revoke all on function public.admin_delete_empty_events(bigint[]) from public, anon;
grant execute on function public.admin_delete_empty_events(bigint[]) to authenticated;

-- =============================================================================
-- 2026-09-23 — Volunteer signup gates in the database; attend OR volunteer,
-- never both; one-step switching between the two
-- =============================================================================
-- 1. sign_up_for_volunteer_shift is granted to every signed-in user and, until
--    now, trusted its caller to have checked eligibility (approved volunteer,
--    approved for the role, signed volunteer waiver for the event's state and
--    year). The app always did, but calling the RPC directly skipped all
--    three. It now checks them itself via volunteer_signup_blocker, a SQL
--    mirror of checkVolunteerSignupEligibility (lib/volunteer-signups.ts) —
--    keep the two in sync. The server action still checks first, for the
--    friendly messages and the inline waiver step.
--
-- 2. A person is either a participant or a volunteer at an event, not both.
--    "Participant" = an ACTIVE rsvp (confirmed / waitlisted / offered);
--    "volunteer" = a confirmed volunteer_signups row on any of the event's
--    roles. rsvp_to_event returns 'is_volunteer' and
--    sign_up_for_volunteer_shift returns 'has_rsvp' instead of writing. Both
--    lock the event row first (same lock order as everything else: events,
--    then rsvps / volunteer_opportunities), so two tabs can't slip past each
--    other's check. Admin paths (walk-up, "Add volunteer") are NOT blocked —
--    the app warns and the admin decides.
--
-- 3. switch_rsvp_to_volunteer / switch_volunteer_to_rsvp do the cancel and
--    the new signup in one transaction, in that order. If the target is full
--    (the shift has no slot / the event would only waitlist them) the whole
--    switch is rolled back and 'full' is returned — nobody loses what they
--    had. Cancelling an RSVP goes through cancel_rsvp, so a freed spot is
--    offered to the waitlist exactly as a normal cancellation would.
--
-- Existing rows aren't touched: anyone already both an attendee and a
-- volunteer at an event stays that way. To find them:
--
--   select r.event_id, r.user_id, r.status as rsvp_status, vo.role
--     from public.rsvps r
--     join public.volunteer_opportunities vo on vo.event_id = r.event_id
--     join public.volunteer_signups s
--       on s.opportunity_id = vo.id and s.user_id = r.user_id and s.status = 'confirmed'
--    where r.status in ('confirmed', 'waitlisted', 'offered');

-- Why this person can't sign up for this shift, or null if they can.
-- Internal (called by the functions below, not by the client).
create or replace function public.volunteer_signup_blocker(p_user_id uuid, p_opportunity_id bigint)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_role_type_id bigint;
  v_state text;
  v_year int;
  v_waiver_id bigint;
begin
  if not exists (
    select 1 from public.volunteers where user_id = p_user_id and status = 'approved'
  ) then
    return 'not_approved';
  end if;

  -- Waiver state: events.waiver_state, falling back to the chapter's state
  -- like waiverStateForEvent (same mapping as default_event_waiver_state).
  -- Year: the event's calendar year in its own timezone, like eventYear.
  select vo.role_type_id,
         coalesce(
           e.waiver_state,
           case
             when e.chapter in ('Denver', 'CO Springs', 'Colorado Springs', 'Virtual') then 'CO'
             when e.chapter in ('Atlanta', 'Rome') then 'GA'
           end
         ),
         extract(year from (e.starts_at at time zone e.timezone))::int
    into v_role_type_id, v_state, v_year
    from public.volunteer_opportunities vo
    join public.events e on e.id = vo.event_id
   where vo.id = p_opportunity_id;

  if not found then
    return 'not_found';
  end if;

  -- A role with no role_type_id ("Custom / other") is open to any approved
  -- volunteer, same as isRoleEligible.
  if v_role_type_id is not null and not exists (
    select 1 from public.volunteer_role_approvals
     where volunteer_id = p_user_id
       and role_type_id = v_role_type_id
       and revoked_at is null
  ) then
    return 'role_not_approved';
  end if;

  select id into v_waiver_id
    from public.waivers
   where state = v_state
     and year = v_year
     and audience = 'volunteer'
     and is_active
   order by version desc
   limit 1;

  if v_waiver_id is null or not exists (
    select 1 from public.waiver_signatures
     where user_id = p_user_id and waiver_id = v_waiver_id
  ) then
    return 'waiver_unsigned';
  end if;

  return null;
end $function$;

revoke all on function public.volunteer_signup_blocker(uuid, bigint) from public, anon, authenticated;
grant execute on function public.volunteer_signup_blocker(uuid, bigint) to service_role;

-- Same as the 2026-09-22 version plus: the eligibility gate (returns the
-- volunteer_signup_blocker code), and 'has_rsvp' when the caller is
-- registered to attend this event. Returns 'confirmed', 'full', 'has_rsvp',
-- 'not_found', 'not_approved', 'role_not_approved' or 'waiver_unsigned'.
create or replace function public.sign_up_for_volunteer_shift(p_opportunity_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_event_id bigint;
  v_existing_status text;
  v_blocker text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select event_id into v_event_id
    from public.volunteer_opportunities
   where id = p_opportunity_id;
  if not found then
    return 'not_found';
  end if;

  perform 1 from public.events where id = v_event_id for update;

  select status into v_existing_status
    from public.volunteer_signups
   where opportunity_id = p_opportunity_id and user_id = v_uid;

  if v_existing_status = 'confirmed' then
    return 'confirmed';
  end if;

  v_blocker := public.volunteer_signup_blocker(v_uid, p_opportunity_id);
  if v_blocker is not null then
    return v_blocker;
  end if;

  if exists (
    select 1 from public.rsvps
     where event_id = v_event_id
       and user_id = v_uid
       and status in ('confirmed', 'waitlisted', 'offered')
  ) then
    return 'has_rsvp';
  end if;

  if not public.try_claim_volunteer_slot(p_opportunity_id) then
    return 'full';
  end if;

  insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, cancelled_at, checked_in_at)
  values (p_opportunity_id, v_uid, 'confirmed', now(), null, null)
  on conflict (opportunity_id, user_id)
  do update set status = 'confirmed',
                signed_up_at = now(),
                cancelled_at = null,
                checked_in_at = null;

  return 'confirmed';
end $function$;

revoke all on function public.sign_up_for_volunteer_shift(bigint) from public, anon;
grant execute on function public.sign_up_for_volunteer_shift(bigint) to authenticated;

-- Same as the 2026-09-21 (waitlist) version plus: locks the event row up front, and
-- returns 'is_volunteer' (writing nothing) when the caller has a confirmed
-- volunteer shift at this event and no RSVP yet. Someone who already holds
-- an RSVP can still update its notes, as before.
create or replace function public.rsvp_to_event(p_event_id bigint, p_dietary text default null::text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
  v_existing_status text;
begin
  perform 1 from public.events where id = p_event_id for update;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = auth.uid();

  if v_existing_status in ('confirmed', 'waitlisted', 'offered') then
    update public.rsvps
       set dietary_notes = p_dietary, updated_at = now()
     where event_id = p_event_id and user_id = auth.uid();
    return v_existing_status;
  end if;

  if exists (
    select 1
      from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id
       and s.user_id = auth.uid()
       and s.status = 'confirmed'
  ) then
    return 'is_volunteer';
  end if;

  v_status := case when public.try_claim_event_spot(p_event_id) then 'confirmed' else 'waitlisted' end;

  insert into public.rsvps (event_id, user_id, status, dietary_notes, joined_at)
  values (
    p_event_id, auth.uid(), v_status, p_dietary,
    case when v_status = 'waitlisted' then now() end
  )
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                dietary_notes = excluded.dietary_notes,
                joined_at = excluded.joined_at,
                offer_expires_at = null,
                updated_at = now();

  return v_status;
end $function$;

-- "Switch to volunteering": cancels the caller's RSVP at the shift's event
-- (through cancel_rsvp, so the freed spot is offered to the waitlist), then
-- signs them up for the shift. Returns jsonb:
--   { status, previous_status, offered: [{ user_id, expires_at }] }
-- status is 'confirmed', or 'full' (shift had no slot — nothing changed), or
-- a volunteer_signup_blocker code (nothing changed). previous_status is the
-- RSVP status that was cancelled, or null if there was none.
create or replace function public.switch_rsvp_to_volunteer(p_opportunity_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_event_id bigint;
  v_blocker text;
  v_cancel jsonb := jsonb_build_object('previous_status', null, 'offered', '[]'::jsonb);
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select event_id into v_event_id
    from public.volunteer_opportunities
   where id = p_opportunity_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  perform 1 from public.events where id = v_event_id for update;

  v_blocker := public.volunteer_signup_blocker(v_uid, p_opportunity_id);
  if v_blocker is not null then
    return jsonb_build_object('status', v_blocker);
  end if;

  -- An exception raised inside this block rolls back everything done in it
  -- (the RSVP cancel and any waitlist offers it made) before the handler runs.
  begin
    if exists (
      select 1 from public.rsvps
       where event_id = v_event_id
         and user_id = v_uid
         and status in ('confirmed', 'waitlisted', 'offered')
    ) then
      v_cancel := public.cancel_rsvp(v_event_id);
    end if;

    if not exists (
      select 1 from public.volunteer_signups
       where opportunity_id = p_opportunity_id and user_id = v_uid and status = 'confirmed'
    ) then
      if not public.try_claim_volunteer_slot(p_opportunity_id) then
        raise exception 'shift full' using errcode = 'FTGF1';
      end if;

      insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, cancelled_at, checked_in_at)
      values (p_opportunity_id, v_uid, 'confirmed', now(), null, null)
      on conflict (opportunity_id, user_id)
      do update set status = 'confirmed',
                    signed_up_at = now(),
                    cancelled_at = null,
                    checked_in_at = null;
    end if;
  exception when sqlstate 'FTGF1' then
    return jsonb_build_object('status', 'full');
  end;

  return jsonb_build_object(
    'status', 'confirmed',
    'previous_status', v_cancel->'previous_status',
    'offered', v_cancel->'offered'
  );
end $function$;

revoke all on function public.switch_rsvp_to_volunteer(bigint) from public, anon;
grant execute on function public.switch_rsvp_to_volunteer(bigint) to authenticated;

-- "Switch to attending": cancels every confirmed volunteer shift the caller
-- has at this event (freeing each slot), then RSVPs them through
-- rsvp_to_event. Only a CONFIRMED spot counts as a switch — if the event
-- would only waitlist them, everything is rolled back and 'full' returned,
-- so nobody gives up a shift for a place in line. Returns jsonb:
--   { status: 'confirmed' | 'full', cancelled_opportunity_ids: [bigint] }
-- The participant waiver is checked by the caller, same as rsvp_to_event.
create or replace function public.switch_volunteer_to_rsvp(p_event_id bigint, p_dietary text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_cancelled bigint[] := '{}';
  v_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  perform 1 from public.events where id = p_event_id for update;

  begin
    with cancelled as (
      update public.volunteer_signups s
         set status = 'cancelled', cancelled_at = now()
        from public.volunteer_opportunities vo
       where vo.id = s.opportunity_id
         and vo.event_id = p_event_id
         and s.user_id = v_uid
         and s.status = 'confirmed'
      returning s.opportunity_id
    )
    select coalesce(array_agg(opportunity_id), '{}') into v_cancelled from cancelled;

    update public.volunteer_opportunities
       set slots_taken = greatest(slots_taken - 1, 0)
     where id = any(v_cancelled);

    v_status := public.rsvp_to_event(p_event_id, p_dietary);
    if v_status is distinct from 'confirmed' then
      raise exception 'event full' using errcode = 'FTGF1';
    end if;
  exception when sqlstate 'FTGF1' then
    return jsonb_build_object('status', 'full', 'cancelled_opportunity_ids', '[]'::jsonb);
  end;

  return jsonb_build_object('status', v_status, 'cancelled_opportunity_ids', to_jsonb(v_cancelled));
end $function$;

revoke all on function public.switch_volunteer_to_rsvp(bigint, text) from public, anon;
grant execute on function public.switch_volunteer_to_rsvp(bigint, text) to authenticated;

-- =============================================================================
-- 2026-09-23 — Every user-callable function checks its own preconditions
-- =============================================================================
-- An audit of every SECURITY DEFINER function, following the volunteer
-- signup fix above: which ones trusted the app to have checked something
-- before calling them? (Supabase grants EXECUTE on new public functions to
-- anon and authenticated by default, so anything not explicitly revoked can
-- be called straight from the browser with the public key — no app code in
-- between, and for anon, no login either.)
--
-- Trusting the caller, fixed here:
--   * try_claim_event_spot — an internal helper, never revoked: ANYONE, even
--     logged out, could call it repeatedly to push an event's spots_taken up
--     to capacity and waitlist every real RSVP. Now internal-only.
--   * rsvp_to_event — trusted the app for the participant waiver (state +
--     year), the event being published and scheduled (an unpublished or
--     cancelled event got a 'waitlisted' row), required registration
--     sections, and a signed-in caller. It now checks all of them.
--   * switch_volunteer_to_rsvp — inherits rsvp_to_event's checks; now
--     reports why (not just 'full') when one refuses.
--   * sign_up_for_volunteer_shift / switch_rsvp_to_volunteer (via
--     volunteer_signup_blocker) — didn't check the registration sections the
--     app now requires of volunteers.
--   * admin_upsert_walkup_rsvp — admin-only, but trusted the walk-up action
--     for the waiver signature and registration sections. Now checked here
--     too (the action records both before calling, so nothing changes for it).
--   * complete_volunteer_registration — trusted the app for the volunteer
--     waiver (home chapter's state, current year) and the required profile
--     answers; only the 18+ flag was checked. Now checks all of them.
--
-- Checked and fine (own row only, or is_admin() first): cancel_rsvp,
-- update_rsvp_answers, waitlist_position, claim_offered_spot (re-checks the
-- offer, its expiry and capacity itself), cancel_volunteer_signup,
-- admin_offer_spot, admin_remove_rsvp, admin_add_volunteer_signup,
-- admin_delete_volunteer_opportunity, admin_cancel_volunteer_opportunity,
-- admin_delete_empty_events. Internal and already revoked:
-- offer_waitlisted_spots, expire_excess_offers, process_waitlist_expiry,
-- try_claim_volunteer_slot, volunteer_signup_blocker.
--
-- Grants: every user-facing function below is revoked from anon (none of
-- them do anything useful without a login). is_admin and
-- can_view_volunteer_screening stay callable — RLS policies call them as
-- the querying role.

-- The waiver state for an event: events.waiver_state, else the chapter's
-- state (same mapping as default_event_waiver_state / waiverStateForEvent).
create or replace function public.event_waiver_state(p_waiver_state text, p_chapter text)
returns text
language sql
immutable
set search_path to 'public'
as $function$
  select coalesce(
    p_waiver_state,
    case
      when p_chapter in ('Denver', 'CO Springs', 'Colorado Springs', 'Virtual', 'No local chapter') then 'CO'
      when p_chapter in ('Atlanta', 'Rome') then 'GA'
    end
  );
$function$;

-- Whether this person has signed the ACTIVE waiver (highest active version)
-- for this state, year and audience. Mirrors loadActiveWaiver + loadSignature.
create or replace function public.has_signed_active_waiver(
  p_user_id uuid,
  p_state text,
  p_year int,
  p_audience text
)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
      from public.waiver_signatures s
     where s.user_id = p_user_id
       and s.waiver_id = (
         select w.id from public.waivers w
          where w.state = p_state and w.year = p_year and w.audience = p_audience and w.is_active
          order by w.version desc
          limit 1
       )
  );
$function$;

-- Whether this person has signed the event's own waiver for an audience
-- ('participant' for RSVPs and walk-ups, 'volunteer' for shifts): the
-- event's waiver state, in the event's calendar year in its own timezone.
create or replace function public.has_signed_event_waiver(
  p_user_id uuid,
  p_event_id bigint,
  p_audience text
)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select coalesce((
    select public.has_signed_active_waiver(
      p_user_id,
      public.event_waiver_state(e.waiver_state, e.chapter),
      extract(year from (e.starts_at at time zone e.timezone))::int,
      p_audience
    )
      from public.events e
     where e.id = p_event_id
  ), false);
$function$;

-- The id of the first registration section this person hasn't completed for
-- this event, or null. A SQL mirror of sectionsForEvent + isSectionComplete
-- over REGISTRATION_SECTIONS (lib/registration-sections.ts) — KEEP IN SYNC:
-- adding a section there means adding its required fields here. Unknown ids
-- in events.registration_sections are ignored, as in the app. The waiver
-- section is checked separately (has_signed_event_waiver); the directory
-- section is profile-only and never required.
create or replace function public.registration_incomplete_section(p_user_id uuid, p_event_id bigint)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_sections text[];
  p public.profiles%rowtype;
  blank constant text := '';
begin
  select coalesce(registration_sections, '{}') into v_sections
    from public.events where id = p_event_id;
  select * into p from public.profiles where id = p_user_id;
  if not found then
    return 'emergency_contact';
  end if;

  -- Always required.
  if coalesce(btrim(p.emergency_contact), blank) = blank
     or coalesce(btrim(p.emergency_phone), blank) = blank then
    return 'emergency_contact';
  end if;

  if 'dietary' = any(v_sections)
     and coalesce(btrim(p.dietary_notes), blank) = blank then
    return 'dietary';
  end if;

  if 'fly_fishing_sizing' = any(v_sections) and (
       coalesce(btrim(p.fly_fishing_experience), blank) = blank
       or p.needs_boots is null
       or (p.needs_boots and coalesce(btrim(p.boot_size), blank) = blank)
       or p.needs_waders is null
       or (p.needs_waders and coalesce(btrim(p.wader_size), blank) = blank)
       or p.needs_rod_reel is null
     ) then
    return 'fly_fishing_sizing';
  end if;

  return null;
end $function$;

revoke all on function public.event_waiver_state(text, text) from public, anon, authenticated;
revoke all on function public.has_signed_active_waiver(uuid, text, int, text) from public, anon, authenticated;
revoke all on function public.has_signed_event_waiver(uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.registration_incomplete_section(uuid, bigint) from public, anon, authenticated;
grant execute on function public.event_waiver_state(text, text) to service_role;
grant execute on function public.has_signed_active_waiver(uuid, text, int, text) to service_role;
grant execute on function public.has_signed_event_waiver(uuid, bigint, text) to service_role;
grant execute on function public.registration_incomplete_section(uuid, bigint) to service_role;

-- Same as the earlier 2026-09-23 version, now built on the shared waiver
-- helpers, plus 'registration_incomplete' (checked last, so a volunteer who
-- isn't eligible at all is told that first).
create or replace function public.volunteer_signup_blocker(p_user_id uuid, p_opportunity_id bigint)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_role_type_id bigint;
  v_event_id bigint;
begin
  if not exists (
    select 1 from public.volunteers where user_id = p_user_id and status = 'approved'
  ) then
    return 'not_approved';
  end if;

  select vo.role_type_id, vo.event_id into v_role_type_id, v_event_id
    from public.volunteer_opportunities vo
   where vo.id = p_opportunity_id;
  if not found then
    return 'not_found';
  end if;

  -- A role with no role_type_id ("Custom / other") is open to any approved
  -- volunteer, same as isRoleEligible.
  if v_role_type_id is not null and not exists (
    select 1 from public.volunteer_role_approvals
     where volunteer_id = p_user_id
       and role_type_id = v_role_type_id
       and revoked_at is null
  ) then
    return 'role_not_approved';
  end if;

  if not public.has_signed_event_waiver(p_user_id, v_event_id, 'volunteer') then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_user_id, v_event_id) is not null then
    return 'registration_incomplete';
  end if;

  return null;
end $function$;

-- rsvp_to_event, now checking everything the RSVP page and action check
-- instead of trusting them. Returns 'confirmed' / 'waitlisted' (or an
-- existing active status, for a notes-only update), else — writing nothing —
-- 'unavailable' (no such event, unpublished, or not scheduled),
-- 'waiver_unsigned' (no signature on the event's active participant waiver),
-- 'registration_incomplete' (a required section isn't on the profile), or
-- 'is_volunteer'. Someone who already holds an active RSVP can still update
-- its notes without re-passing the checks, as before (e.g. after the event
-- moved states and they owe a new signature — their spot is still theirs).
create or replace function public.rsvp_to_event(p_event_id bigint, p_dietary text default null::text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_status text;
  v_existing_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  perform 1 from public.events where id = p_event_id for update;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = v_uid;

  if v_existing_status in ('confirmed', 'waitlisted', 'offered') then
    update public.rsvps
       set dietary_notes = p_dietary, updated_at = now()
     where event_id = p_event_id and user_id = v_uid;
    return v_existing_status;
  end if;

  if not exists (
    select 1 from public.events
     where id = p_event_id
       and coalesce(is_published, false)
       and coalesce(status, 'scheduled') = 'scheduled'
  ) then
    return 'unavailable';
  end if;

  if not public.has_signed_event_waiver(v_uid, p_event_id, 'participant') then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(v_uid, p_event_id) is not null then
    return 'registration_incomplete';
  end if;

  if exists (
    select 1
      from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id
       and s.user_id = v_uid
       and s.status = 'confirmed'
  ) then
    return 'is_volunteer';
  end if;

  v_status := case when public.try_claim_event_spot(p_event_id) then 'confirmed' else 'waitlisted' end;

  insert into public.rsvps (event_id, user_id, status, dietary_notes, joined_at)
  values (
    p_event_id, v_uid, v_status, p_dietary,
    case when v_status = 'waitlisted' then now() end
  )
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                dietary_notes = excluded.dietary_notes,
                joined_at = excluded.joined_at,
                offer_expires_at = null,
                updated_at = now();

  return v_status;
end $function$;

-- Same as the earlier 2026-09-23 version, but when rsvp_to_event refuses
-- for a reason other than capacity (waiver, sections, event unavailable),
-- that reason is returned instead of 'full'. Still all-or-nothing: the
-- shift cancellations are rolled back either way. (PL/pgSQL variables
-- aren't rolled back with the block, so v_status survives into the handler.)
create or replace function public.switch_volunteer_to_rsvp(p_event_id bigint, p_dietary text default null::text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_cancelled bigint[] := '{}';
  v_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  perform 1 from public.events where id = p_event_id for update;

  begin
    with cancelled as (
      update public.volunteer_signups s
         set status = 'cancelled', cancelled_at = now()
        from public.volunteer_opportunities vo
       where vo.id = s.opportunity_id
         and vo.event_id = p_event_id
         and s.user_id = v_uid
         and s.status = 'confirmed'
      returning s.opportunity_id
    )
    select coalesce(array_agg(opportunity_id), '{}') into v_cancelled from cancelled;

    update public.volunteer_opportunities
       set slots_taken = greatest(slots_taken - 1, 0)
     where id = any(v_cancelled);

    v_status := public.rsvp_to_event(p_event_id, p_dietary);
    if v_status is distinct from 'confirmed' then
      raise exception 'switch refused' using errcode = 'FTGF1';
    end if;
  exception when sqlstate 'FTGF1' then
    return jsonb_build_object(
      'status', case when v_status = 'waitlisted' then 'full' else coalesce(v_status, 'full') end,
      'cancelled_opportunity_ids', '[]'::jsonb
    );
  end;

  return jsonb_build_object('status', v_status, 'cancelled_opportunity_ids', to_jsonb(v_cancelled));
end $function$;

-- Same as the 2026-09-21 version plus the participant waiver and required
-- registration sections, checked right after the admin check (before the
-- already-confirmed check-in shortcut too). The walk-up action records the
-- signature and saves the sections before calling this, so for it nothing
-- changes; it just can't be skipped. Returns 'waiver_unsigned' /
-- 'registration_incomplete' in those cases, writing nothing.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.is_admin() then
    raise exception 'Only admins can add walk-up RSVPs';
  end if;

  if not exists (
    select 1 from public.events where id = p_event_id and status = 'scheduled'
  ) then
    raise exception 'Event is not scheduled';
  end if;

  if not public.has_signed_event_waiver(p_profile_id, p_event_id, 'participant') then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_profile_id, p_event_id) is not null then
    return 'registration_incomplete';
  end if;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  if v_existing_status = 'confirmed' then
    update public.rsvps
       set checked_in_at = now(), updated_at = now()
     where event_id = p_event_id and user_id = p_profile_id;
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_event_spot(p_event_id, p_profile_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.events
       set spots_taken = spots_taken + 1, updated_at = now()
     where id = p_event_id;
  end if;

  insert into public.rsvps (event_id, user_id, status, checked_in_at)
  values (p_event_id, p_profile_id, 'confirmed', now())
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                checked_in_at = excluded.checked_in_at,
                offer_expires_at = null,
                updated_at = now();

  return 'confirmed';
end $function$;

-- Same as the 2026-09-22 version plus what submitVolunteerRegistrationAction
-- (lib/actions/volunteer-register.ts) validates — KEEP IN SYNC: the required
-- profile answers, a recognized home chapter, and a signature on the active
-- VOLUNTEER waiver for the home chapter's state, current year in that
-- chapter's timezone (resolveVolunteerWaiver + timezoneForChapter).
create or replace function public.complete_volunteer_registration(p_is_18_plus boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  p public.profiles%rowtype;
  blank constant text := '';
  v_state text;
  v_zone text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;
  if not p_is_18_plus then
    raise exception 'Must confirm 18 years of age or older';
  end if;

  select * into p from public.profiles where id = v_uid;
  if not found
     or coalesce(btrim(p.first_name), blank) = blank
     or coalesce(btrim(p.last_name), blank) = blank
     or coalesce(btrim(p.phone), blank) = blank
     or coalesce(btrim(p.email), blank) = blank
     or coalesce(btrim(p.address_line1), blank) = blank
     or coalesce(btrim(p.city), blank) = blank
     or coalesce(btrim(p.state), blank) = blank
     or coalesce(btrim(p.postal_code), blank) = blank
     or coalesce(btrim(p.emergency_contact), blank) = blank
     or coalesce(btrim(p.emergency_phone), blank) = blank
     or coalesce(btrim(p.tshirt_size), blank) = blank
     or coalesce(btrim(p.favorite_snack), blank) = blank
     or coalesce(btrim(p.favorite_na_beverage), blank) = blank then
    raise exception 'Complete every required registration answer first';
  end if;

  if p.chapter not in ('Atlanta', 'CO Springs', 'Denver', 'Rome', 'No local chapter') then
    raise exception 'Choose a home chapter';
  end if;
  v_state := public.event_waiver_state(null, p.chapter);
  v_zone := case when v_state = 'GA' then 'America/New_York' else 'America/Denver' end;
  if not public.has_signed_active_waiver(
       v_uid, v_state, extract(year from (now() at time zone v_zone))::int, 'volunteer'
     ) then
    raise exception 'Sign the volunteer waiver first';
  end if;

  update public.volunteers
     set status = 'registered',
         registered_at = coalesce(registered_at, now()),
         is_18_plus = true,
         health_history_outstanding = true,
         updated_at = now()
   where user_id = v_uid
     and status in ('invited', 'registered');

  if not found then
    raise exception 'No volunteer invitation found for this account';
  end if;
end $function$;

-- ---- Grants -----------------------------------------------------------------
-- Internal: only ever called from inside the functions above/below (which
-- run as their owner), never by the app directly.
revoke all on function public.try_claim_event_spot(bigint, uuid) from public, anon, authenticated;
grant execute on function public.try_claim_event_spot(bigint, uuid) to service_role;

-- User-facing: signed-in users only.
revoke all on function public.rsvp_to_event(bigint, text) from public, anon;
revoke all on function public.cancel_rsvp(bigint) from public, anon;
revoke all on function public.claim_offered_spot(bigint) from public, anon;
revoke all on function public.update_rsvp_answers(bigint, text, boolean) from public, anon;
revoke all on function public.waitlist_position(bigint) from public, anon;
revoke all on function public.event_offered_counts(bigint[]) from public, anon;
revoke all on function public.admin_upsert_walkup_rsvp(bigint, uuid, boolean) from public, anon;
revoke all on function public.admin_offer_spot(bigint) from public, anon;
revoke all on function public.admin_remove_rsvp(bigint) from public, anon;
grant execute on function public.rsvp_to_event(bigint, text) to authenticated;
grant execute on function public.cancel_rsvp(bigint) to authenticated;
grant execute on function public.claim_offered_spot(bigint) to authenticated;
grant execute on function public.update_rsvp_answers(bigint, text, boolean) to authenticated;
grant execute on function public.waitlist_position(bigint) to authenticated;
grant execute on function public.event_offered_counts(bigint[]) to authenticated;
grant execute on function public.admin_upsert_walkup_rsvp(bigint, uuid, boolean) to authenticated;
grant execute on function public.admin_offer_spot(bigint) to authenticated;
grant execute on function public.admin_remove_rsvp(bigint) to authenticated;

-- =============================================================================
-- 2026-09-23 — Public event pages: anonymous read access, URL slugs
-- =============================================================================
-- /events/[slug] is readable without logging in, so anon needs to read
-- events — but only published ones, and never the meeting link.
--
-- 1. Rows: a new SELECT policy for the anon role only, limited to published
--    events that are scheduled or cancelled (a cancelled event's page shows
--    the cancellation). Unpublished events stay invisible, so their public
--    page 404s. The existing authenticated/admin policies are untouched.
--
-- 2. Columns: anon loses table-wide SELECT on events and gets it back on an
--    explicit column list instead (column-level privileges). virtual_link,
--    virtual_access_notes, the lead's contact details, the email-only note,
--    series/waiver internals and every column added in future are simply
--    not granted — Postgres refuses the query ("permission denied for table
--    events") if anon asks for them, including via select=* through the
--    API. This doesn't depend on the app selecting the right columns: it
--    holds for anyone with the public key. (Signed-in users are unaffected;
--    the public page itself always reads as anon — lib/public-events.ts.)
--    Anon also loses any write privilege on events it may have had by
--    default (RLS already blocked writes; this is belt and braces).
--
-- 3. Slugs: events.slug, e.g. "knot-just-fly-tying-night-oct-2-a1b2" —
--    title + the date in the event's own time zone + 4 random hex chars.
--    Set by a trigger on insert when not given (every creation path — the
--    wizard, series, anything future — gets one), backfilled for existing
--    rows, and NEVER regenerated: renaming or moving an event keeps its
--    link. An admin can change it on the edit form; the previous slug is
--    kept in event_slug_aliases so printed links still resolve (the page
--    redirects to the current slug), and no event can take a slug another
--    event has used. It always contains a letter, so /events/123 is always
--    unambiguously an old numeric-id URL (still supported, redirecting).
--
-- 4. event_offered_counts goes back to anon (revoked earlier today): the
--    public page's "spots remaining" subtracts open waitlist offers, same as
--    the signed-in pages. It returns only counts per event.
--
-- To check the column lock after running this (in the SQL editor):
--   set role anon;
--   select id, name, slug from public.events limit 1;   -- works
--   select virtual_link from public.events limit 1;     -- permission denied
--   reset role;

-- ---- Slugs --------------------------------------------------------------------

alter table public.events add column if not exists slug text;

create table if not exists public.event_slug_aliases (
  slug text primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  retired_at timestamptz not null default now()
);
create index if not exists event_slug_aliases_event_idx on public.event_slug_aliases (event_id);

-- "Knot Just Fly-Tying Night!" -> "knot-just-fly-tying-night"
create or replace function public.slugify_event_title(p_title text)
returns text
language sql
immutable
set search_path to 'public'
as $function$
  select btrim(regexp_replace(lower(coalesce(p_title, '')), '[^a-z0-9]+', '-', 'g'), '-');
$function$;

-- A fresh, unused slug: title (cut at a word boundary to ~48 chars) + the
-- event's local date ("oct-2") + 4 random hex chars, retried until it's
-- used by no event and no retired alias.
create or replace function public.generate_event_slug(p_name text, p_starts_at timestamptz, p_timezone text)
returns text
language plpgsql
volatile
security definer
set search_path to 'public'
as $function$
declare
  v_title text := public.slugify_event_title(p_name);
  v_base text;
  v_candidate text;
begin
  if length(v_title) > 48 then
    v_title := btrim(regexp_replace(left(v_title, 49), '-[^-]*$', ''), '-');
  end if;
  v_base := concat_ws(
    '-',
    nullif(v_title, ''),
    lower(to_char(p_starts_at at time zone coalesce(p_timezone, 'America/Denver'), 'Mon-FMDD'))
  );
  loop
    v_candidate := v_base || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 4);
    exit when not exists (select 1 from public.events where slug = v_candidate)
          and not exists (select 1 from public.event_slug_aliases where slug = v_candidate);
  end loop;
  return v_candidate;
end $function$;

-- Insert: generate one if none given. Update: a slug is never cleared
-- (null/blank keeps the old one), and a change retires the old slug into
-- event_slug_aliases. SECURITY DEFINER so it can write the alias table,
-- which nobody else can. Unique-violation errcode for a slug another event
-- has used, so the app reports it the same way as the unique index.
create or replace function public.events_slug_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    if new.slug is null or btrim(new.slug) = '' then
      new.slug := public.generate_event_slug(new.name, new.starts_at, new.timezone);
    end if;
  else
    if new.slug is null or btrim(new.slug) = '' then
      new.slug := old.slug;
    end if;
  end if;

  if tg_op = 'UPDATE' and new.slug is not distinct from old.slug then
    return new;
  end if;

  if exists (
    select 1 from public.event_slug_aliases
     where slug = new.slug and event_id is distinct from new.id
  ) then
    raise exception 'That link was used by another event' using errcode = '23505';
  end if;

  if tg_op = 'UPDATE' then
    -- Taking back one of its own old slugs: it's current again, not an alias.
    delete from public.event_slug_aliases where slug = new.slug and event_id = new.id;
    if old.slug is not null then
      insert into public.event_slug_aliases (slug, event_id)
      values (old.slug, new.id)
      on conflict (slug) do nothing;
    end if;
  end if;
  return new;
end $function$;

drop trigger if exists events_slug_guard on public.events;
create trigger events_slug_guard
  before insert or update of slug on public.events
  for each row execute function public.events_slug_guard();

-- Backfill (the trigger sees old.slug null here, so nothing is aliased).
update public.events
   set slug = public.generate_event_slug(name, starts_at, timezone)
 where slug is null;

alter table public.events alter column slug set not null;
create unique index if not exists events_slug_key on public.events (slug);
alter table public.events drop constraint if exists events_slug_format;
alter table public.events
  add constraint events_slug_format check (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and slug ~ '[a-z]'
    and length(slug) between 3 and 80
  );

revoke all on function public.slugify_event_title(text) from public, anon, authenticated;
revoke all on function public.generate_event_slug(text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.events_slug_guard() from public, anon, authenticated;
grant execute on function public.slugify_event_title(text) to service_role;
grant execute on function public.generate_event_slug(text, timestamptz, text) to service_role;

-- Anyone may look up a retired slug of a published event (it only maps to an
-- event id; the event itself is then subject to the policies below). Admins
-- see all. Written only by events_slug_guard.
alter table public.event_slug_aliases enable row level security;

drop policy if exists event_slug_aliases_select_published on public.event_slug_aliases;
create policy event_slug_aliases_select_published on public.event_slug_aliases
  for select to anon, authenticated
  using (
    exists (
      select 1 from public.events e
       where e.id = event_slug_aliases.event_id
         and coalesce(e.is_published, false)
    )
  );

drop policy if exists event_slug_aliases_select_admin on public.event_slug_aliases;
create policy event_slug_aliases_select_admin on public.event_slug_aliases
  for select to authenticated
  using (public.is_admin());

revoke all on public.event_slug_aliases from anon, authenticated;
grant select on public.event_slug_aliases to anon, authenticated;
grant all on public.event_slug_aliases to service_role;

-- ---- Anonymous read access to events -------------------------------------------

drop policy if exists events_select_public on public.events;
create policy events_select_public on public.events
  for select to anon
  using (
    coalesce(is_published, false)
    and coalesce(status, 'scheduled') in ('scheduled', 'cancelled')
  );

revoke all on public.events from anon;
grant select (
  id,
  slug,
  name,
  chapter,
  event_type,
  starts_at,
  ends_at,
  timezone,
  location,
  venue_name,
  street_address,
  city,
  state,
  description,
  occurrence_note,
  capacity,
  spots_taken,
  is_published,
  status,
  cancellation_reason
) on public.events to anon;

grant execute on function public.event_offered_counts(bigint[]) to anon;

-- =============================================================================
-- 2026-09-23 — Slug suffix always contains a letter
-- =============================================================================
-- The 4-character random suffix was plain hex, so about 15% of slugs ended in
-- four digits and read as a year: "...-dec-31-2071". The suffix now starts
-- with a random letter a–z followed by 3 hex characters ("...-dec-31-k07b"),
-- so it can't be mistaken for a date. Same length, same uniqueness retry.
-- Existing slugs are untouched — they're stable by design (printed links).
create or replace function public.generate_event_slug(p_name text, p_starts_at timestamptz, p_timezone text)
returns text
language plpgsql
volatile
security definer
set search_path to 'public'
as $function$
declare
  v_title text := public.slugify_event_title(p_name);
  v_base text;
  v_candidate text;
begin
  if length(v_title) > 48 then
    v_title := btrim(regexp_replace(left(v_title, 49), '-[^-]*$', ''), '-');
  end if;
  v_base := concat_ws(
    '-',
    nullif(v_title, ''),
    lower(to_char(p_starts_at at time zone coalesce(p_timezone, 'America/Denver'), 'Mon-FMDD'))
  );
  loop
    v_candidate := v_base || '-'
      || chr(97 + floor(random() * 26)::int)
      || substr(md5(random()::text || clock_timestamp()::text), 1, 3);
    exit when not exists (select 1 from public.events where slug = v_candidate)
          and not exists (select 1 from public.event_slug_aliases where slug = v_candidate);
  end loop;
  return v_candidate;
end $function$;

revoke all on function public.generate_event_slug(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.generate_event_slug(text, timestamptz, text) to service_role;

-- =============================================================================
-- 2026-09-24 — Deleting unused role types / event types / templates,
-- template provenance on events, Fishing Instructor retreat-only
-- =============================================================================
-- Volunteer role types, event types, and event templates can now be deleted
-- from their admin screens — but only when nothing references them; anything
-- in use can still only be deactivated. The app checks first so it can say
-- exactly what's using it, and the database enforces the same rule on its
-- own:
--  - volunteer_role_types: already referenced by plain (NO ACTION) FKs from
--    volunteer_role_approvals (active and revoked), volunteer_opportunities,
--    and event_template_roles, so a delete of one in use fails with 23503.
--    The existing volunteer_role_types_admin_all policy already covers
--    DELETE; only the grant was missing.
--  - event_types: events.event_type and event_templates.event_type are plain
--    text with no FK (see the 2026-09-22 entry), so a BEFORE DELETE trigger
--    refuses the delete while any event or template still carries the
--    type's name.
--  - event_templates: events.created_from_template_id (new) records which
--    template seeded an event, with a NO ACTION FK so a template that has
--    created events can't be deleted. Events created before this change have
--    no record of their template, so they don't count. The link is
--    provenance only — editing a template still never changes an event.

-- ---- Template provenance ------------------------------------------------------
alter table public.events
  add column if not exists created_from_template_id bigint
    references public.event_templates(id);

create index if not exists events_created_from_template_idx
  on public.events (created_from_template_id)
  where created_from_template_id is not null;

-- ---- Delete grants --------------------------------------------------------------
-- Each table's existing "*_admin_all" policy (for all, is_admin()) already
-- covers DELETE for admins.
grant delete on public.volunteer_role_types to authenticated;
grant delete on public.event_types to authenticated;
grant delete on public.event_templates to authenticated;

-- ---- Event types: refuse deleting one still in use ---------------------------
create or replace function public.event_types_delete_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if exists (select 1 from public.events where event_type = old.name)
     or exists (select 1 from public.event_templates where event_type = old.name) then
    raise exception 'Event type "%" is still used by an event or template', old.name
      using errcode = '23503';
  end if;
  return old;
end $function$;

drop trigger if exists event_types_delete_guard on public.event_types;
create trigger event_types_delete_guard
  before delete on public.event_types
  for each row execute function public.event_types_delete_guard();

revoke all on function public.event_types_delete_guard() from public, anon, authenticated;

-- ---- Fishing Instructor: retreats only ----------------------------------------
-- A separate chapter-program role will be added later. Existing event roles
-- and approvals that use it are untouched; it just stops being offered for
-- new chapter events and templates.
update public.volunteer_role_types
  set for_chapter_events = false
  where key = 'fishing_instructor';

-- =============================================================================
-- 2026-09-24 — Optional title on event template roles
-- =============================================================================
-- A display-only label for a template's role (e.g. "Vise wrangler" for a
-- Fly Tying Lead role type). Null = use the role type's name. Applying the
-- template fills the new event role's title (volunteer_opportunities.role)
-- from it, falling back to the role type's name; "Save as template" carries
-- an event role's title over when it differs from its role type's name. The
-- role type alone still decides who's eligible to sign up.
alter table public.event_template_roles
  add column if not exists title text;

-- =============================================================================
-- 2026-09-24 — Chapter lead privileges: profiles.role, led chapters, event
-- lead accounts, can_manage_event()
-- =============================================================================
-- A middle tier between participant and admin.
--
-- Roles: profiles.role ('participant' | 'chapter_lead' | 'admin') replaces
-- profiles.is_admin as the source of truth. is_admin stays as a column, kept
-- equal to (role = 'admin') by profiles_role_guard, so anything that still
-- reads it keeps working; setting it directly (e.g. from the Table Editor)
-- maps back onto role. is_admin() now reads role, so every existing
-- admin-only policy and function (setup tables, volunteer registry, role
-- approvals, invites, screening notes, waivers) stays admin-only without
-- being rewritten. can_view_volunteer_screening stays a separate flag, now
-- only honoured for admins.
--
-- profiles.led_chapters: the chapters a chapter lead is responsible for
-- (events.chapter names). Always empty unless role = 'chapter_lead'.
--
-- events.lead_user_id: the event's lead as an account (nullable). The
-- free-text lead_name / lead_email / lead_phone stay for display and for
-- leads without an account.
--
-- Who can manage an event — ONE definition, can_manage_event(event_id),
-- used by the RLS policies below, the SECURITY DEFINER RPCs, and the app's
-- server actions (via rpc): an admin, OR a chapter lead whose led_chapters
-- includes the event's chapter, OR the event's lead_user_id. The logic sits
-- in can_manage_event_row(chapter, lead_user_id), which can_manage_event
-- looks up and calls, and the events table's own policies call directly
-- (see there). The chapter half is can_manage_chapter(chapter), which also
-- decides where an event may be CREATED (there's no event id yet then).
-- Nothing else re-implements any of them.
--
-- Chapter leads get, for events they manage (all via new, additive
-- permissive policies — the admin ones are untouched): read/insert/update
-- the event, its volunteer roles, RSVPs and volunteer signups (check-in),
-- the profiles and waiver signatures of people on those events (roster
-- contact details, emergency contacts, registration answers), slug aliases;
-- plus read-only access to event types, templates and volunteer role types
-- so the create/edit forms work. Everything else stays admin-only because
-- its policy is is_admin(): the setup tables' writes, volunteers,
-- volunteer_role_approvals, volunteer_certifications,
-- volunteer_screening_notes, waivers' writes. Role changes are admin-only,
-- enforced by profiles_role_guard (and admin_set_user_role).
--
-- Also closes a gap: nothing previously stopped a user from setting
-- is_admin = true on their own profile row (the profile form updates it
-- from the browser). profiles_role_guard now rejects any non-admin change
-- to role / led_chapters / is_admin / can_view_volunteer_screening.
--
-- Wrapped in one transaction: if any statement fails, nothing is applied.

begin;

-- ---- Roles ---------------------------------------------------------------------
alter table public.profiles
  add column if not exists role text not null default 'participant'
    check (role in ('participant', 'chapter_lead', 'admin')),
  add column if not exists led_chapters text[] not null default '{}'::text[];

update public.profiles set role = 'admin' where is_admin and role <> 'admin';

create or replace function public.is_admin(p_user_id uuid default auth.uid())
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select role = 'admin' from public.profiles where id = p_user_id),
    false
  );
$function$;

-- The flag only counts for an admin — a demoted admin who still has it set
-- sees nothing (and it comes back if they're made admin again).
create or replace function public.can_view_volunteer_screening(p_user_id uuid default auth.uid())
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select role = 'admin' and can_view_volunteer_screening
       from public.profiles where id = p_user_id),
    false
  );
$function$;

-- Only an admin (or a trusted server context with no signed-in user: the
-- service role, the SQL editor, the signup trigger) may change role,
-- led_chapters, is_admin or can_view_volunteer_screening. Keeps is_admin =
-- (role = 'admin') and led_chapters empty for anyone who isn't a lead.
create or replace function public.profiles_role_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_privileged boolean := auth.uid() is null or public.is_admin();
begin
  if tg_op = 'INSERT' then
    if not v_privileged then
      new.role := 'participant';
      new.led_chapters := '{}'::text[];
      new.can_view_volunteer_screening := false;
    end if;
  else
    if not v_privileged and (
      new.role is distinct from old.role
      or new.led_chapters is distinct from old.led_chapters
      or new.is_admin is distinct from old.is_admin
      or new.can_view_volunteer_screening is distinct from old.can_view_volunteer_screening
    ) then
      raise exception 'Only admins can change roles' using errcode = '42501';
    end if;
    -- Back-compat: a trusted write that flips is_admin alone (the old way of
    -- making someone an admin) is mapped onto role.
    if new.is_admin is distinct from old.is_admin and new.role is not distinct from old.role then
      new.role := case
        when new.is_admin then 'admin'
        when old.role = 'admin' then 'participant'
        else old.role
      end;
    end if;
  end if;

  if new.role is distinct from 'chapter_lead' then
    new.led_chapters := '{}'::text[];
  end if;
  new.is_admin := (new.role = 'admin');
  return new;
end $function$;

drop trigger if exists profiles_role_guard on public.profiles;
create trigger profiles_role_guard
  before insert or update on public.profiles
  for each row execute function public.profiles_role_guard();

revoke all on function public.profiles_role_guard() from public, anon, authenticated;

-- ---- Event lead account ----------------------------------------------------------
alter table public.events
  add column if not exists lead_user_id uuid references public.profiles(id) on delete set null;

create index if not exists events_lead_user_idx
  on public.events (lead_user_id)
  where lead_user_id is not null;

-- ---- Who can manage what -----------------------------------------------------------
-- The chapter half of the rule: an admin, or a chapter lead who leads it.
create or replace function public.can_manage_chapter(p_chapter text)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select p.role = 'admin'
            or (p.role = 'chapter_lead' and p_chapter is not null and p_chapter = any(p.led_chapters))
       from public.profiles p
      where p.id = auth.uid()),
    false
  );
$function$;

-- THE rule, on an event's values: admin, or chapter lead for its chapter,
-- or its own lead_user_id. The events policies call this form directly on
-- the row's columns — a policy that looked the event up by id couldn't see
-- a row the same INSERT ... RETURNING is creating.
create or replace function public.can_manage_event_row(p_chapter text, p_lead_user_id uuid)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_manage_chapter(p_chapter)
      or coalesce(p_lead_user_id is not null and p_lead_user_id = auth.uid(), false);
$function$;

-- The same rule by event id — what everything else calls (other tables'
-- policies, the RPCs, the app's server actions).
create or replace function public.can_manage_event(p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select public.can_manage_event_row(e.chapter, e.lead_user_id)
       from public.events e
      where e.id = p_event_id),
    false
  );
$function$;

-- can_manage_event for a volunteer role's event. SECURITY DEFINER so the
-- volunteer_signups policies can use it without recursing through
-- volunteer_opportunities' own policies (which read volunteer_signups).
create or replace function public.can_manage_opportunity(p_opportunity_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select public.can_manage_event(vo.event_id)
       from public.volunteer_opportunities vo
      where vo.id = p_opportunity_id),
    false
  );
$function$;

-- Every event the caller can manage (can_manage_event, row by row).
create or replace function public.managed_event_ids()
returns setof bigint
language sql
security definer
set search_path to 'public'
stable
as $function$
  select e.id from public.events e where public.can_manage_event(e.id);
$function$;

-- Which of p_chapters the caller may create events in (can_manage_chapter
-- for each) — the create wizard's chapter options. The chapter list itself
-- lives in the app (lib/chapters.ts), so it's passed in.
create or replace function public.manageable_chapters(p_chapters text[])
returns text[]
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(array_agg(c order by ord), '{}'::text[])
    from unnest(p_chapters) with ordinality as t(c, ord)
   where public.can_manage_chapter(c);
$function$;

-- Whether the caller gets the event-management area at all: an admin or
-- chapter lead, or anyone who manages at least one event. For anyone else
-- that can only be an event they're the lead_user_id of, so only those rows
-- are put through can_manage_event (this runs inside per-row policies, so
-- it mustn't scan every event for every plain participant).
create or replace function public.has_event_admin_access()
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select p.role in ('admin', 'chapter_lead') from public.profiles p where p.id = auth.uid()),
    false
  ) or exists (
    select 1 from public.events e
     where e.lead_user_id = auth.uid() and public.can_manage_event(e.id)
  );
$function$;

-- A person the caller may see the profile (and waiver signatures) of:
-- themselves, or anyone with an RSVP or volunteer signup — any status — on
-- an event the caller manages. Admins already read every profile through
-- admin_select_all_profiles.
create or replace function public.can_view_person(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if auth.uid() is null then
    return false;
  end if;
  if p_user_id = auth.uid() or public.is_admin() then
    return true;
  end if;
  -- Cheap exit for the common case: a plain participant who leads nothing.
  if not exists (
    select 1 from public.profiles where id = auth.uid() and role in ('admin', 'chapter_lead')
  ) and not exists (
    select 1 from public.events where lead_user_id = auth.uid()
  ) then
    return false;
  end if;
  return exists (
    select 1 from public.rsvps r
     where r.user_id = p_user_id and public.can_manage_event(r.event_id)
  ) or exists (
    select 1 from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where s.user_id = p_user_id and public.can_manage_event(vo.event_id)
  );
end $function$;

-- Events can only be created in, or moved to, a chapter the caller manages
-- (can_manage_chapter). Covers what an UPDATE policy can't: a WITH CHECK
-- can't compare against the old row. Trusted contexts (no signed-in user)
-- are exempt.
create or replace function public.events_chapter_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null then
    return new;
  end if;
  if (tg_op = 'INSERT' or new.chapter is distinct from old.chapter)
     and not public.can_manage_chapter(new.chapter) then
    raise exception 'You can only put events in a chapter you manage' using errcode = '42501';
  end if;
  return new;
end $function$;

drop trigger if exists events_chapter_guard on public.events;
create trigger events_chapter_guard
  before insert or update of chapter on public.events
  for each row execute function public.events_chapter_guard();

revoke all on function public.events_chapter_guard() from public, anon, authenticated;

-- ---- Policies for event managers (additive; admin policies unchanged) -------------
drop policy if exists events_select_managed on public.events;
create policy events_select_managed on public.events
  for select to authenticated
  using (public.can_manage_event_row(chapter, lead_user_id));

drop policy if exists events_update_managed on public.events;
-- WITH CHECK on the new values: whoever saves must still manage the event
-- afterwards. (Moving it to another chapter is checked separately by
-- events_chapter_guard, since an event's lead could otherwise move it
-- anywhere while staying its lead.)
create policy events_update_managed on public.events
  for update to authenticated
  using (public.can_manage_event_row(chapter, lead_user_id))
  with check (public.can_manage_event_row(chapter, lead_user_id));

drop policy if exists events_insert_chapter_manager on public.events;
create policy events_insert_chapter_manager on public.events
  for insert to authenticated
  with check (public.can_manage_chapter(chapter));

drop policy if exists rsvps_select_managed on public.rsvps;
create policy rsvps_select_managed on public.rsvps
  for select to authenticated
  using (public.can_manage_event(event_id));

-- The roster's check-in toggle writes checked_in_at from the browser.
drop policy if exists rsvps_update_managed on public.rsvps;
create policy rsvps_update_managed on public.rsvps
  for update to authenticated
  using (public.can_manage_event(event_id))
  with check (public.can_manage_event(event_id));

drop policy if exists profiles_select_managed_people on public.profiles;
create policy profiles_select_managed_people on public.profiles
  for select to authenticated
  using (public.can_view_person(id));

drop policy if exists waiver_signatures_select_managed_people on public.waiver_signatures;
create policy waiver_signatures_select_managed_people on public.waiver_signatures
  for select to authenticated
  using (public.can_view_person(user_id));

drop policy if exists volunteer_opportunities_select_managed on public.volunteer_opportunities;
create policy volunteer_opportunities_select_managed on public.volunteer_opportunities
  for select to authenticated
  using (public.can_manage_event(event_id));

drop policy if exists volunteer_opportunities_insert_managed on public.volunteer_opportunities;
create policy volunteer_opportunities_insert_managed on public.volunteer_opportunities
  for insert to authenticated
  with check (public.can_manage_event(event_id));

drop policy if exists volunteer_opportunities_update_managed on public.volunteer_opportunities;
create policy volunteer_opportunities_update_managed on public.volunteer_opportunities
  for update to authenticated
  using (public.can_manage_event(event_id))
  with check (public.can_manage_event(event_id));

drop policy if exists volunteer_signups_select_managed on public.volunteer_signups;
create policy volunteer_signups_select_managed on public.volunteer_signups
  for select to authenticated
  using (public.can_manage_opportunity(opportunity_id));

-- Volunteer check-in from the roster.
drop policy if exists volunteer_signups_update_managed on public.volunteer_signups;
create policy volunteer_signups_update_managed on public.volunteer_signups
  for update to authenticated
  using (public.can_manage_opportunity(opportunity_id))
  with check (public.can_manage_opportunity(opportunity_id));

drop policy if exists event_slug_aliases_select_managed on public.event_slug_aliases;
create policy event_slug_aliases_select_managed on public.event_slug_aliases
  for select to authenticated
  using (public.can_manage_event(event_id));

-- Read-only catalog access for chapter leads, so the create/edit forms can
-- offer event types, templates and volunteer role types. Writes stay on the
-- admin-only *_admin_all policies.
drop policy if exists event_types_select_chapter_lead on public.event_types;
create policy event_types_select_chapter_lead on public.event_types
  for select to authenticated
  using (public.has_event_admin_access());

drop policy if exists event_templates_select_chapter_lead on public.event_templates;
create policy event_templates_select_chapter_lead on public.event_templates
  for select to authenticated
  using (public.has_event_admin_access());

drop policy if exists event_template_roles_select_chapter_lead on public.event_template_roles;
create policy event_template_roles_select_chapter_lead on public.event_template_roles
  for select to authenticated
  using (public.has_event_admin_access());

drop policy if exists volunteer_role_types_select_chapter_lead on public.volunteer_role_types;
create policy volunteer_role_types_select_chapter_lead on public.volunteer_role_types
  for select to authenticated
  using (public.has_event_admin_access());

-- ---- Event-scoped RPCs: is_admin() -> can_manage_event() --------------------------
-- Bodies unchanged apart from the gate (and, where the event id has to be
-- looked up first, the lookup moving above it).

-- Same as the 2026-09-23 version; gate is can_manage_event.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'Only someone who manages this event can add walk-ups';
  end if;

  if not exists (
    select 1 from public.events where id = p_event_id and status = 'scheduled'
  ) then
    raise exception 'Event is not scheduled';
  end if;

  if not public.has_signed_event_waiver(p_profile_id, p_event_id, 'participant') then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_profile_id, p_event_id) is not null then
    return 'registration_incomplete';
  end if;

  select status into v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  if v_existing_status = 'confirmed' then
    update public.rsvps
       set checked_in_at = now(), updated_at = now()
     where event_id = p_event_id and user_id = p_profile_id;
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_event_spot(p_event_id, p_profile_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.events
       set spots_taken = spots_taken + 1, updated_at = now()
     where id = p_event_id;
  end if;

  insert into public.rsvps (event_id, user_id, status, checked_in_at)
  values (p_event_id, p_profile_id, 'confirmed', now())
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                checked_in_at = excluded.checked_in_at,
                offer_expires_at = null,
                updated_at = now();

  return 'confirmed';
end $function$;

-- Same as the 2026-09-21 null-safe version; gate is can_manage_event.
create or replace function public.admin_offer_spot(p_rsvp_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_rsvp public.rsvps%rowtype;
  v_event public.events%rowtype;
  v_free integer;
begin
  select event_id into v_event_id from public.rsvps where id = p_rsvp_id;
  if not found then
    if not public.has_event_admin_access() then
      raise exception 'Only someone who manages this event can offer spots';
    end if;
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if not public.can_manage_event(v_event_id) then
    raise exception 'Only someone who manages this event can offer spots';
  end if;

  perform 1 from public.events where id = v_event_id for update;
  select * into v_event from public.events where id = v_event_id;
  select * into v_rsvp from public.rsvps where id = p_rsvp_id for update;

  if not found or v_rsvp.status not in ('waitlisted', 'expired') then
    return jsonb_build_object('ok', false, 'reason', 'not_waitlisted');
  end if;
  if coalesce(v_event.status, 'scheduled') <> 'scheduled'
     or not coalesce(v_event.is_published, false) then
    return jsonb_build_object('ok', false, 'reason', 'event_unavailable');
  end if;

  if v_event.capacity is not null then
    v_free := v_event.capacity - coalesce(v_event.spots_taken, 0) - (
      select count(*) from public.rsvps where event_id = v_event_id and status = 'offered'
    );
    if v_free <= 0 then
      return jsonb_build_object('ok', false, 'reason', 'no_capacity');
    end if;
  end if;

  update public.rsvps
     set status = 'offered',
         offer_expires_at = now() + interval '24 hours',
         updated_at = now()
   where id = p_rsvp_id;

  return jsonb_build_object(
    'ok', true,
    'event_id', v_event_id,
    'user_id', v_rsvp.user_id,
    'expires_at', now() + interval '24 hours'
  );
end $function$;

-- Same as the 2026-09-21 version; gate is can_manage_event.
create or replace function public.admin_remove_rsvp(p_rsvp_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_id bigint;
  v_user_id uuid;
  v_status text;
  v_offered jsonb := '[]'::jsonb;
begin
  select event_id into v_event_id from public.rsvps where id = p_rsvp_id;
  if not found then
    if not public.has_event_admin_access() then
      raise exception 'Only someone who manages this event can remove RSVPs';
    end if;
    return jsonb_build_object('removed', false, 'offered', v_offered);
  end if;

  if not public.can_manage_event(v_event_id) then
    raise exception 'Only someone who manages this event can remove RSVPs';
  end if;

  perform 1 from public.events where id = v_event_id for update;

  delete from public.rsvps
   where id = p_rsvp_id
  returning status, user_id into v_status, v_user_id;

  if v_status is null then
    return jsonb_build_object('removed', false, 'offered', v_offered);
  end if;

  if v_status = 'confirmed' then
    update public.events
       set spots_taken = greatest(spots_taken - 1, 0), updated_at = now()
     where id = v_event_id;
  end if;

  if v_status in ('confirmed', 'offered') then
    select coalesce(jsonb_agg(jsonb_build_object('user_id', o_user_id, 'expires_at', o_expires_at)), '[]'::jsonb)
      into v_offered
      from public.offer_waitlisted_spots(v_event_id);
  end if;

  return jsonb_build_object(
    'removed', true,
    'previous_status', v_status,
    'user_id', v_user_id,
    'offered', v_offered
  );
end $function$;

-- Same as the 2026-09-22 version; gate is can_manage_opportunity, and only
-- an admin may add someone who isn't approved for the role (a chapter lead
-- can add approved volunteers only — approving is admin-only).
create or replace function public.admin_add_volunteer_signup(
  p_opportunity_id bigint,
  p_user_id uuid,
  p_force boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_existing_status text;
  v_claimed boolean;
begin
  if not public.can_manage_opportunity(p_opportunity_id) then
    raise exception 'Only someone who manages this event can add a volunteer signup';
  end if;

  if not public.is_admin()
     and public.volunteer_signup_blocker(p_user_id, p_opportunity_id) in ('not_approved', 'role_not_approved') then
    raise exception 'Only an admin can add someone who isn''t approved for this role';
  end if;

  select status into v_existing_status
    from public.volunteer_signups
   where opportunity_id = p_opportunity_id and user_id = p_user_id;

  if v_existing_status = 'confirmed' then
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_volunteer_slot(p_opportunity_id);

  if not v_claimed and not p_force then
    return 'capacity_exceeded';
  end if;

  if not v_claimed and p_force then
    update public.volunteer_opportunities
       set slots_taken = slots_taken + 1
     where id = p_opportunity_id;
  end if;

  insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, cancelled_at, checked_in_at)
  values (p_opportunity_id, p_user_id, 'confirmed', now(), null, null)
  on conflict (opportunity_id, user_id)
  do update set status = 'confirmed',
                signed_up_at = now(),
                cancelled_at = null,
                checked_in_at = null;

  return 'confirmed';
end $function$;

-- Same as the 2026-09-22 version; gate is can_manage_opportunity.
create or replace function public.admin_delete_volunteer_opportunity(p_opportunity_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.can_manage_opportunity(p_opportunity_id) then
    if exists (select 1 from public.volunteer_opportunities where id = p_opportunity_id)
       or not public.has_event_admin_access() then
      raise exception 'Only someone who manages this event can delete a volunteer role';
    end if;
    return 'not_found';
  end if;

  perform 1 from public.volunteer_opportunities where id = p_opportunity_id for update;
  if not found then
    return 'not_found';
  end if;

  if exists (
    select 1 from public.volunteer_signups
     where opportunity_id = p_opportunity_id and status = 'confirmed'
  ) then
    return 'has_signups';
  end if;

  delete from public.volunteer_opportunities where id = p_opportunity_id;
  return 'deleted';
end $function$;

-- Same as the 2026-09-22 version; gate is can_manage_opportunity.
create or replace function public.admin_cancel_volunteer_opportunity(p_opportunity_id bigint)
returns table (user_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.can_manage_opportunity(p_opportunity_id) then
    if exists (select 1 from public.volunteer_opportunities where id = p_opportunity_id)
       or not public.has_event_admin_access() then
      raise exception 'Only someone who manages this event can cancel a volunteer role';
    end if;
    return;
  end if;

  perform 1 from public.volunteer_opportunities
   where id = p_opportunity_id and cancelled_at is null
   for update;
  if not found then
    return;
  end if;

  return query
    with cancelled as (
      update public.volunteer_signups s
         set status = 'cancelled', cancelled_at = now()
       where s.opportunity_id = p_opportunity_id and s.status = 'confirmed'
      returning s.user_id as cancelled_user_id
    )
    select c.cancelled_user_id from cancelled c;

  update public.volunteer_opportunities
     set cancelled_at = now(), slots_taken = 0
   where id = p_opportunity_id;
end $function$;

-- Same as the 2026-09-22 version; every id passed must be manageable.
create or replace function public.admin_delete_empty_events(p_event_ids bigint[])
returns setof bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id bigint;
begin
  if not public.has_event_admin_access() or exists (
    select 1 from unnest(p_event_ids) as t(id)
     where exists (select 1 from public.events e where e.id = t.id)
       and not public.can_manage_event(t.id)
  ) then
    raise exception 'Only someone who manages these events can delete them';
  end if;

  for v_id in
    select id from public.events where id = any(p_event_ids) order by id for update
  loop
    if exists (
      select 1 from public.rsvps
       where event_id = v_id and status in ('confirmed', 'waitlisted', 'offered')
    ) or exists (
      select 1 from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
       where vo.event_id = v_id and s.status = 'confirmed'
    ) then
      continue;
    end if;

    delete from public.rsvps where event_id = v_id;
    delete from public.volunteer_opportunities where event_id = v_id;
    delete from public.events where id = v_id;
    return next v_id;
  end loop;
end $function$;

-- ---- New RPCs --------------------------------------------------------------------

-- The event lead person-picker. Admins can pick anyone; chapter leads and
-- event leads can pick admins, chapter leads, themselves, and members whose
-- home chapter they lead — so the picker can't be used to list every
-- member's contact details.
create or replace function public.event_lead_candidates(p_query text)
returns table (
  id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  role text,
  chapter text
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_q text := btrim(coalesce(p_query, ''));
  v_pattern text;
  v_is_admin boolean := public.is_admin();
  v_led text[];
begin
  if not public.has_event_admin_access() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if length(v_q) < 2 then
    return;
  end if;
  v_pattern := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select p.led_chapters into v_led from public.profiles p where p.id = auth.uid();

  return query
    select p.id, p.first_name, p.last_name, p.email, p.phone, p.role, p.chapter
      from public.profiles p
     where (
             p.first_name ilike v_pattern
             or p.last_name ilike v_pattern
             or p.email ilike v_pattern
             or concat_ws(' ', p.first_name, p.last_name) ilike v_pattern
           )
       and (
             v_is_admin
             or p.role in ('admin', 'chapter_lead')
             or p.id = auth.uid()
             or p.chapter = any(coalesce(v_led, '{}'::text[]))
           )
     order by p.first_name nulls last, p.last_name nulls last
     limit 10;
end $function$;

-- "Add a volunteer" on the roster: looks a person up by email for one
-- volunteer role, with whether they're approved (and approved for this
-- role). Lets a chapter lead add approved volunteers without reading the
-- volunteer registry itself.
create or replace function public.volunteer_for_shift(p_opportunity_id bigint, p_email text)
returns table (
  user_id uuid,
  first_name text,
  last_name text,
  email text,
  approved boolean,
  approved_for_role boolean
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_blocker text;
  v_profile public.profiles%rowtype;
begin
  if not public.can_manage_opportunity(p_opportunity_id) then
    raise exception 'Only someone who manages this event can add volunteers' using errcode = '42501';
  end if;

  select * into v_profile from public.profiles p
   where lower(p.email) = lower(btrim(coalesce(p_email, '')))
   limit 1;
  if not found then
    return;
  end if;

  v_blocker := public.volunteer_signup_blocker(v_profile.id, p_opportunity_id);
  return query select
    v_profile.id,
    v_profile.first_name,
    v_profile.last_name,
    v_profile.email,
    coalesce(v_blocker, '') <> 'not_approved',
    coalesce(v_blocker, '') not in ('not_approved', 'role_not_approved');
end $function$;

-- Admin-only role change. Refuses to demote the last admin; clears
-- led_chapters for anyone who isn't a chapter lead (profiles_role_guard).
create or replace function public.admin_set_user_role(
  p_user_id uuid,
  p_role text,
  p_led_chapters text[] default '{}'::text[]
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old_role text;
begin
  if not public.is_admin() then
    raise exception 'Only admins can change roles' using errcode = '42501';
  end if;
  if p_role not in ('participant', 'chapter_lead', 'admin') then
    raise exception 'Unknown role %', p_role;
  end if;

  -- Serializes concurrent demotions so two admins can't each remove the
  -- other and leave nobody.
  perform 1 from public.profiles where role = 'admin' for update;
  select role into v_old_role from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'Person not found';
  end if;

  if v_old_role = 'admin' and p_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'There has to be at least one admin' using errcode = '42501';
  end if;

  update public.profiles
     set role = p_role,
         led_chapters = case
           when p_role = 'chapter_lead' then coalesce(p_led_chapters, '{}'::text[])
           else '{}'::text[]
         end
   where id = p_user_id;
end $function$;

-- ---- Grants ----------------------------------------------------------------------
-- The helpers are called from RLS policies as the querying role, and from
-- the app via rpc, so authenticated needs EXECUTE; anon never does.
revoke all on function public.can_manage_chapter(text) from public, anon;
grant execute on function public.can_manage_chapter(text) to authenticated, service_role;
revoke all on function public.can_manage_event_row(text, uuid) from public, anon;
grant execute on function public.can_manage_event_row(text, uuid) to authenticated, service_role;
revoke all on function public.can_manage_event(bigint) from public, anon;
grant execute on function public.can_manage_event(bigint) to authenticated, service_role;
revoke all on function public.can_manage_opportunity(bigint) from public, anon;
grant execute on function public.can_manage_opportunity(bigint) to authenticated, service_role;
revoke all on function public.managed_event_ids() from public, anon;
grant execute on function public.managed_event_ids() to authenticated, service_role;
revoke all on function public.manageable_chapters(text[]) from public, anon;
grant execute on function public.manageable_chapters(text[]) to authenticated, service_role;
revoke all on function public.has_event_admin_access() from public, anon;
grant execute on function public.has_event_admin_access() to authenticated, service_role;
revoke all on function public.can_view_person(uuid) from public, anon;
grant execute on function public.can_view_person(uuid) to authenticated, service_role;
revoke all on function public.event_lead_candidates(text) from public, anon;
grant execute on function public.event_lead_candidates(text) to authenticated;
revoke all on function public.volunteer_for_shift(bigint, text) from public, anon;
grant execute on function public.volunteer_for_shift(bigint, text) to authenticated;
revoke all on function public.admin_set_user_role(uuid, text, text[]) from public, anon;
grant execute on function public.admin_set_user_role(uuid, text, text[]) to authenticated;

commit;

-- =============================================================================
-- 2026-09-24 — Event ZIP codes, template title + location, saved venues
-- =============================================================================
-- 1. events.postal_code: optional ZIP next to state. The composed
--    events.location string (cards, emails, .ics LOCATION) now ends
--    "City, ST 80202" when one is given; existing rows are untouched until
--    edited. Granted to anon alongside the other address columns so the
--    public event page can show it (see the 2026-09-23 "Public event pages"
--    entry — anon only ever gets an explicit column list).
--
-- 2. event_templates.default_title: pre-fills the new event's title (null =
--    the title starts blank; the template's own `name` is never copied).
--    event_templates.default_venue_name / _street_address / _city / _state /
--    _postal_code: an optional default location. Like everything else on a
--    template, applying it copies values — nothing links back.
--
-- 3. venues: saved places the event forms' venue picker offers. Picking one
--    COPIES its address onto the event (events keep their own venue_name,
--    street_address, city, state, postal_code), so editing, retiring
--    (active = false) or deleting a venue never changes any event or
--    template. chapter null = offered to every chapter.
--    - read: anyone with the event-management area (has_event_admin_access)
--    - add: admins, and chapter leads for a chapter they lead
--      (can_manage_chapter) — the forms' "Save this venue for next time";
--      an all-chapter venue (chapter null) is admin-only
--    - edit / retire / delete: admins only
--    One venue per name per chapter (case-insensitive).
--
-- Wrapped in one transaction: if any statement fails, nothing is applied.

begin;

-- ---- 1. Event ZIP code ----------------------------------------------------------
alter table public.events add column if not exists postal_code text;

grant select (postal_code) on public.events to anon;

-- ---- 2. Template title + default location ---------------------------------------
alter table public.event_templates
  add column if not exists default_title text,
  add column if not exists default_venue_name text,
  add column if not exists default_street_address text,
  add column if not exists default_city text,
  add column if not exists default_state text,
  add column if not exists default_postal_code text;

-- ---- 3. Saved venues ------------------------------------------------------------
create table if not exists public.venues (
  id bigserial primary key,
  name text not null check (btrim(name) <> ''),
  street_address text,
  city text,
  state text,
  postal_code text,
  -- Null = offered to every chapter; otherwise an events.chapter name.
  chapter text,
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index if not exists venues_chapter_name_key
  on public.venues (coalesce(chapter, ''), lower(btrim(name)));

alter table public.venues enable row level security;

drop policy if exists venues_select on public.venues;
create policy venues_select on public.venues
  for select to authenticated
  using (public.has_event_admin_access());

-- can_manage_chapter is true for admins in any chapter; a null chapter
-- (all chapters) only passes the is_admin() half. A lead can only add an
-- active venue.
drop policy if exists venues_insert on public.venues;
create policy venues_insert on public.venues
  for insert to authenticated
  with check (
    public.is_admin()
    or (active and chapter is not null and public.can_manage_chapter(chapter))
  );

drop policy if exists venues_update_admin on public.venues;
create policy venues_update_admin on public.venues
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists venues_delete_admin on public.venues;
create policy venues_delete_admin on public.venues
  for delete to authenticated
  using (public.is_admin());

revoke all on public.venues from anon;
grant select, insert, update, delete on public.venues to authenticated;
grant usage, select on sequence public.venues_id_seq to authenticated;
grant all on public.venues to service_role;
grant usage, select on sequence public.venues_id_seq to service_role;

commit;

-- =============================================================================
-- 2026-09-24 — Deleting an event nobody ever registered for
-- =============================================================================
-- "Delete event" on an event's Manage page, for events that were never really
-- going to happen (typically surplus occurrences of a bulk-created series) —
-- cancelling one leaves it in the admin list and on its public page as
-- "cancelled".
--
-- The rule: an event can be deleted only if NOBODY has ever registered or
-- signed up for it — no rsvps row in any status (confirmed, waitlisted,
-- offered, cancelled, walk-up) and no volunteer_signups row in any status.
-- (The series page's admin_delete_empty_events ignored cancelled rows at
-- this point; the next entry moves it onto this same rule.) A cancelled
-- event whose attendees were all emailed a cancellation still has their
-- cancelled RSVPs, and deleting it would break the link in that email. Past
-- events follow the same rule.
--
-- 1. event_has_registrations(event_id): the rule, in one place (internal —
--    not callable from the app).
--
-- 2. admin_delete_event(event_id, include_later): deletes the event and
--    everything hanging off it, in one transaction:
--      rsvps (registrations, the waitlist and open offers are all rsvps rows)
--      volunteer_signups -> volunteer_opportunities
--      event_slug_aliases (also on delete cascade)
--    Refuses with a clear error if the caller doesn't manage it
--    (can_manage_event — admins, the chapter's lead, the event's own lead)
--    or it has registrations. With include_later, also deletes every LATER
--    occurrence of its series (any status) that the caller manages and that
--    has no registrations; the rest are left alone. Returns the deleted ids.
--    Nothing else in a series changes — a series left with one event is fine.
--
-- 3. events_delete_guard: a BEFORE DELETE trigger enforcing the same rule on
--    ANY delete of an events row (the table editor, the SQL editor, a future
--    code path) — delete an event's registrations deliberately first if you
--    ever really mean to. admin_delete_event and admin_delete_empty_events
--    remove the rows they're allowed to remove before the event, so they
--    pass it.
--
-- There's no audit-log table in this schema. Who deleted what and when is
-- recorded the same way as every other event change: the admin change
-- notification email (ADMIN_NOTIFICATION_EMAILS), sent by the app after a
-- delete.
--
-- Step 0 checks the live database for any foreign key pointing at events
-- (or at the tables deleted along with it) beyond the ones listed above.
-- events, rsvps and volunteer_opportunities were created in the dashboard
-- before this file existed, so their constraints aren't recorded here. If
-- anything unexpected references them, the whole script stops with the
-- list and nothing is applied — send it over rather than editing around it.
--
-- Wrapped in one transaction: if any statement fails, nothing is applied.

begin;

-- ---- 0. Every foreign key into events (and its child tables) is accounted for -----
do $check$
declare
  v_unexpected text;
begin
  select string_agg(
           format('%s.%s -> %s (%s)', src.relname, a.attname, tgt.relname, c.conname),
           E'\n' order by src.relname, c.conname
         )
    into v_unexpected
    from pg_constraint c
    join pg_class src on src.oid = c.conrelid
    join pg_namespace srcns on srcns.oid = src.relnamespace
    join pg_class tgt on tgt.oid = c.confrelid
    join pg_namespace tgtns on tgtns.oid = tgt.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f'
     and tgtns.nspname = 'public'
     and tgt.relname in ('events', 'rsvps', 'volunteer_opportunities', 'volunteer_signups')
     and not (srcns.nspname = 'public' and (src.relname, tgt.relname) in (
       ('rsvps', 'events'),
       ('volunteer_opportunities', 'events'),
       ('event_slug_aliases', 'events'),
       ('volunteer_signups', 'volunteer_opportunities')
     ));
  if v_unexpected is not null then
    raise exception E'Unexpected foreign keys reference events or its child tables — nothing was applied:\n%', v_unexpected;
  end if;
end $check$;

-- ---- 1. The rule -------------------------------------------------------------------
create or replace function public.event_has_registrations(p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select exists (select 1 from public.rsvps r where r.event_id = p_event_id)
      or exists (
           select 1 from public.volunteer_signups s
             join public.volunteer_opportunities vo on vo.id = s.opportunity_id
            where vo.event_id = p_event_id
         );
$function$;

-- ---- 2. Delete ---------------------------------------------------------------------
create or replace function public.admin_delete_event(
  p_event_id bigint,
  p_include_later boolean default false
)
returns setof bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_ids bigint[];
  v_id bigint;
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'Only someone who manages this event can delete it' using errcode = '42501';
  end if;

  select * into v_event from public.events where id = p_event_id;
  if not found then
    raise exception 'Event not found';
  end if;

  -- This event plus, if asked, the later occurrences of its series the
  -- caller manages. Locked in id order (as admin_delete_empty_events does)
  -- so a registration can't land between the check and the delete.
  v_ids := array[p_event_id];
  if p_include_later and v_event.series_id is not null then
    v_ids := v_ids || coalesce((
      select array_agg(e.id)
        from public.events e
       where e.series_id = v_event.series_id
         and e.starts_at > v_event.starts_at
         and public.can_manage_event(e.id)
    ), '{}'::bigint[]);
  end if;
  perform 1 from public.events where id = any(v_ids) order by id for update;

  if public.event_has_registrations(p_event_id) then
    raise exception 'This event has registrations or volunteer signups, so it can''t be deleted — cancel it instead'
      using errcode = '23503';
  end if;

  foreach v_id in array v_ids loop
    -- The event asked for was checked above; a later occurrence with people
    -- on it is simply left alone.
    if v_id <> p_event_id and public.event_has_registrations(v_id) then
      continue;
    end if;
    delete from public.rsvps where event_id = v_id;
    delete from public.volunteer_signups
     where opportunity_id in (select id from public.volunteer_opportunities where event_id = v_id);
    delete from public.volunteer_opportunities where event_id = v_id;
    delete from public.event_slug_aliases where event_id = v_id;
    delete from public.events where id = v_id;
    return next v_id;
  end loop;
end $function$;

-- ---- 3. Any delete, however it's made, follows the rule --------------------------
create or replace function public.events_delete_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if public.event_has_registrations(old.id) then
    raise exception 'Event % has registrations or volunteer signups, so it can''t be deleted — cancel it instead', old.id
      using errcode = '23503';
  end if;
  return old;
end $function$;

drop trigger if exists events_delete_guard on public.events;
create trigger events_delete_guard
  before delete on public.events
  for each row execute function public.events_delete_guard();

-- ---- Grants ------------------------------------------------------------------------
-- Internal only (the app counts through RLS): granted to signed-in users it
-- would say whether ANY event has registrations.
revoke all on function public.event_has_registrations(bigint) from public, anon, authenticated;
grant execute on function public.event_has_registrations(bigint) to service_role;
revoke all on function public.admin_delete_event(bigint, boolean) from public, anon;
grant execute on function public.admin_delete_event(bigint, boolean) to authenticated;
revoke all on function public.events_delete_guard() from public, anon, authenticated;

commit;

-- =============================================================================
-- 2026-09-24 — One definition of an "empty" event
-- =============================================================================
-- The series page's "Delete" / "Delete all future empty occurrences"
-- (admin_delete_empty_events) now uses the same rule as the Manage page's
-- "Delete event" (admin_delete_event): an event is empty only if NOBODY has
-- ever registered or signed up — no rsvps row and no volunteer_signups row
-- in ANY status, cancelled included. Before, it counted only confirmed /
-- waitlisted / offered RSVPs and confirmed volunteer signups, so an
-- occurrence whose people had all cancelled (or that was cancelled with
-- attendees on it) could be deleted from the series page but not from its
-- own Manage page. Both now call event_has_registrations(), and the
-- events_delete_guard trigger enforces the same thing on any delete.
--
-- Otherwise unchanged: same signature and permission check (every id must
-- be one the caller manages), rows locked in id order, anything with people
-- on it is skipped rather than failing the whole call, returns the deleted
-- ids. It now also clears volunteer_signups and event_slug_aliases
-- explicitly, same as admin_delete_event (both would cascade anyway).
--
-- Needs event_has_registrations() from the "Deleting an event nobody ever
-- registered for" entry just above — run that first.

begin;

do $check$
begin
  if to_regprocedure('public.event_has_registrations(bigint)') is null then
    raise exception 'Run the "Deleting an event nobody ever registered for" SQL first — event_has_registrations() is missing. Nothing was applied.';
  end if;
end $check$;

create or replace function public.admin_delete_empty_events(p_event_ids bigint[])
returns setof bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id bigint;
begin
  if not public.has_event_admin_access() or exists (
    select 1 from unnest(p_event_ids) as t(id)
     where exists (select 1 from public.events e where e.id = t.id)
       and not public.can_manage_event(t.id)
  ) then
    raise exception 'Only someone who manages these events can delete them';
  end if;

  for v_id in
    select id from public.events where id = any(p_event_ids) order by id for update
  loop
    if public.event_has_registrations(v_id) then
      continue;
    end if;

    delete from public.rsvps where event_id = v_id;
    delete from public.volunteer_signups
     where opportunity_id in (select id from public.volunteer_opportunities where event_id = v_id);
    delete from public.volunteer_opportunities where event_id = v_id;
    delete from public.event_slug_aliases where event_id = v_id;
    delete from public.events where id = v_id;
    return next v_id;
  end loop;
end $function$;

revoke all on function public.admin_delete_empty_events(bigint[]) from public, anon;
grant execute on function public.admin_delete_empty_events(bigint[]) to authenticated;

commit;

-- =============================================================================
-- 2026-09-24 — Unlimited capacity: events.capacity nullable, null = no limit
-- =============================================================================
-- Creating an event with capacity left blank ("unlimited") failed with
-- 'null value in column "capacity" of relation "events" violates not-null
-- constraint'. The app has always meant NULL = unlimited (lib/event-capacity.ts,
-- and every capacity function since the 2026-09-21 "Unlimited events" and
-- "Null-safe capacity checks" entries: try_claim_event_spot,
-- offer_waitlisted_spots, admin_offer_spot, expire_excess_offers — an
-- unlimited event never waitlists anyone), but events was created in the
-- dashboard with capacity NOT NULL, so no event could actually be unlimited.
--
-- 1. events.capacity: drop NOT NULL and any default, so a missing value is
--    NULL = unlimited too — one convention, no "0 means unlimited".
--
-- 2. One rule for a capacity that IS set: at least 1 (the forms' rule,
--    capacityError). Added as events_capacity_check and
--    event_templates_default_capacity_check — but only when no existing row
--    breaks it; a row with capacity 0 or less would otherwise make every
--    later update of that event fail (even a spots_taken change from someone
--    cancelling). Any such rows are listed by the report at the end instead,
--    to be fixed by hand (set to NULL for unlimited, or a real number), after
--    which re-running this script adds the check.
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied. The report after COMMIT only reads.

begin;

-- ---- 1. Nullable, no default -----------------------------------------------------
alter table public.events alter column capacity drop not null;
alter table public.events alter column capacity drop default;

-- ---- 2. A set capacity is at least 1 ---------------------------------------------
do $capacity$
begin
  if exists (select 1 from public.events where capacity < 1) then
    raise notice 'events_capacity_check not added: some events have capacity < 1 (see the report below)';
  else
    alter table public.events drop constraint if exists events_capacity_check;
    alter table public.events
      add constraint events_capacity_check check (capacity is null or capacity >= 1);
  end if;

  if exists (select 1 from public.event_templates where default_capacity < 1) then
    raise notice 'event_templates_default_capacity_check not added: some templates have default_capacity < 1';
  else
    alter table public.event_templates drop constraint if exists event_templates_default_capacity_check;
    alter table public.event_templates
      add constraint event_templates_default_capacity_check
      check (default_capacity is null or default_capacity >= 1);
  end if;
end $capacity$;

commit;

-- ---- Report (read-only) ------------------------------------------------------------
-- Everything the event forms have to satisfy on events and
-- volunteer_opportunities, plus any capacity values still outside the rule.
-- Please paste this result back — events and volunteer_opportunities were
-- created in the dashboard, so this is the only record of their constraints.
select 'capacity < 1' as kind, format('event %s "%s": capacity %s', id, name, capacity) as detail
  from public.events where capacity < 1
union all
select 'template capacity < 1', format('template %s "%s": default_capacity %s', id, name, default_capacity)
  from public.event_templates where default_capacity < 1
union all
select 'not null', format('%s.%s%s', c.table_name, c.column_name,
         case when c.column_default is not null then ' (default ' || c.column_default || ')' else '' end)
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.table_name in ('events', 'volunteer_opportunities')
   and c.is_nullable = 'NO'
union all
select 'check', format('%s: %s', con.conname, pg_get_constraintdef(con.oid))
  from pg_constraint con
 where con.conrelid in ('public.events'::regclass, 'public.volunteer_opportunities'::regclass)
   and con.contype = 'c'
union all
select 'unique', format('%s: %s', con.conname, pg_get_constraintdef(con.oid))
  from pg_constraint con
 where con.conrelid in ('public.events'::regclass, 'public.volunteer_opportunities'::regclass)
   and con.contype in ('u', 'x')
order by 1, 2;

-- =============================================================================
-- 2026-09-24 — Rename spots_within_capacity to what it checks
-- =============================================================================
-- events.spots_within_capacity (created in the dashboard, not in this file)
-- is CHECK (spots_taken >= 0): a lower bound only, despite the name. The
-- 2026-09-24 capacity change didn't alter it — that only dropped NOT NULL and
-- the default on capacity and added events_capacity_check.
--
-- It deliberately does NOT also check spots_taken <= capacity. Two things go
-- over capacity on purpose, and that check would make both fail:
--   - Walk-ups: admin_upsert_walkup_rsvp(p_force => true) — the roster's
--     "This event is at capacity. Add them anyway?" — confirms the person
--     and raises spots_taken past capacity.
--   - Lowering capacity below the people already confirmed: the edit form
--     warns and saves anyway ("Nobody is removed") — capacity ends up below
--     spots_taken.
-- Overselling through normal RSVPs is prevented by try_claim_event_spot, the
-- one capacity gate every RSVP / offer-claim / switch path goes through.
--
-- So this only renames it, to events_spots_taken_not_negative. Guarded: it
-- renames only if the old constraint exists with exactly that definition,
-- and does nothing if it's already been renamed. Safe to re-run; one
-- transaction.

begin;

do $rename$
declare
  v_def text;
begin
  select pg_get_constraintdef(oid) into v_def
    from pg_constraint
   where conrelid = 'public.events'::regclass and conname = 'spots_within_capacity';

  if v_def is null then
    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.events'::regclass and conname = 'events_spots_taken_not_negative'
    ) then
      raise exception 'Neither spots_within_capacity nor events_spots_taken_not_negative exists on events — nothing was changed';
    end if;
    raise notice 'Already renamed — nothing to do';
  elsif v_def <> 'CHECK ((spots_taken >= 0))' then
    raise exception 'spots_within_capacity is now "%", not the lower-bound-only check this expects — nothing was changed', v_def;
  else
    alter table public.events
      rename constraint spots_within_capacity to events_spots_taken_not_negative;
  end if;
end $rename$;

commit;

-- =============================================================================
-- 2026-09-25 — Sensitive-data flags, health access log, Tier 1 marketing
--              boost, posted-to-website tracking
-- =============================================================================
-- 1. profiles.can_view_health_history — a sensitivity flag, next to
--    can_view_volunteer_screening. Default false; only an admin (or a trusted
--    server context) can set it — profiles_role_guard is extended to cover it
--    (it only knew about the screening flag), and admin_set_data_access sets
--    both flags from the People & roles screen.
--
--    Differs from the screening flag on purpose: can_view_volunteer_screening
--    is only honoured for admins, because what it unlocks (screening notes on
--    the volunteer registry) is admin-only scope. The health flag is honoured
--    for ANYONE, but never grants scope of its own — it only applies within
--    the events can_manage_event() already gives that person. So a retreat's
--    own lead (events.lead_user_id) with the flag sees that retreat's roster
--    and nothing else; an admin with it sees every event's, because admin
--    scope is everything.
--
--    The rule lives in ONE place:
--      can_view_event_health_history(event_id) — flag AND can_manage_event.
--      can_view_health_history(subject, event) — that, AND the subject is on
--        the event's roster (an active RSVP or a confirmed volunteer shift).
--    Everything that ever reads health data calls the second one (from the
--    app: lib/health-access.ts). No health data exists yet; this is only the
--    gate.
--
-- 2. health_access_log — append-only record of every read or print of health
--    data: who, which subject, which event, what action, when. Nothing
--    writes to it yet. The only insert path is log_health_access(), which
--    re-checks can_view_health_history and stamps who/when itself, so an
--    entry can't be forged or written for access that wasn't allowed.
--    Admins can read it. Nobody can update, delete or truncate it —
--    including admins and the service role: no UPDATE/DELETE policy, no
--    UPDATE/DELETE/TRUNCATE grant to any API role, and a trigger that
--    refuses them for everyone else (the table owner included).
--    Deliberately NOT "grant all to service_role" (the CLAUDE.md default) —
--    it gets select + insert only, since "nobody, including admins" is the
--    point of this table.
--    No foreign keys: a log entry must never block deleting a person or an
--    event, and must never be rewritten (set null / cascade) when one is.
--
-- 3. events.marketing_tier: 1 (most) / 2 / 3 (least), null = not set. The
--    column already existed as unused TEXT (2026-09-18 entry); it's converted
--    to smallint with a check. Guarded: refuses if any row holds something
--    other than '1', '2' or '3'.
--
--    One Tier 1 event per chapter per calendar month, by the event's start
--    date in its own timezone. Enforced by:
--      - events.marketing_month: a STORED generated column holding the first
--        day of that local month. date_trunc('month', starts_at at time zone
--        timezone) can't be declared immutable by Postgres's own rules for
--        every form of the expression, so it's wrapped in
--        event_local_month(), declared IMMUTABLE. (Strictly, a tz-database
--        update could shift a zone's offset — that would only move an event
--        between months if it starts within an hour of local midnight on the
--        1st, and the next write to the row recomputes it.)
--      - events_tier1_per_chapter_month: a partial UNIQUE index on
--        (chapter, marketing_month) where marketing_tier = 1 and the event
--        isn't cancelled. This is the real guarantee — two people boosting
--        at the same moment can't both succeed.
--      - events_marketing_guard: a BEFORE trigger that gives the readable
--        refusal first, naming the event that's already boosted and its
--        date (tier1_boost_conflict_internal — the app checks the same
--        thing before saving, through tier1_boost_conflict_message). It
--        never un-boosts the other event. It also enforces who may change the tier: an admin or a
--        chapter lead for the event's chapter (can_manage_chapter) — an
--        event's own lead can edit the event but not its boost.
--    Cancelled events don't count toward the limit. Restoring a cancelled
--    event that's still boosted is refused the same way if its month has
--    been taken meanwhile.
--
-- 4. event_marketing_posts — "posted to <channel>" ticks, keyed by
--    (event_id, channel), with who ticked it and when. 'website' is the only
--    channel for now; adding one later is a change to the check constraint,
--    nothing else. Unticking deletes the row. Admin-only (the marketing
--    page is admin-only).
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied.

begin;

-- ---- 1. Health-history flag ----------------------------------------------------
alter table public.profiles
  add column if not exists can_view_health_history boolean not null default false;

-- Same as the 2026-09-24 version, plus can_view_health_history everywhere
-- can_view_volunteer_screening appears.
create or replace function public.profiles_role_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_privileged boolean := auth.uid() is null or public.is_admin();
begin
  if tg_op = 'INSERT' then
    if not v_privileged then
      new.role := 'participant';
      new.led_chapters := '{}'::text[];
      new.can_view_volunteer_screening := false;
      new.can_view_health_history := false;
    end if;
  else
    if not v_privileged and (
      new.role is distinct from old.role
      or new.led_chapters is distinct from old.led_chapters
      or new.is_admin is distinct from old.is_admin
      or new.can_view_volunteer_screening is distinct from old.can_view_volunteer_screening
      or new.can_view_health_history is distinct from old.can_view_health_history
    ) then
      raise exception 'Only admins can change roles or sensitive-data access' using errcode = '42501';
    end if;
    -- Back-compat: a trusted write that flips is_admin alone (the old way of
    -- making someone an admin) is mapped onto role.
    if new.is_admin is distinct from old.is_admin and new.role is not distinct from old.role then
      new.role := case
        when new.is_admin then 'admin'
        when old.role = 'admin' then 'participant'
        else old.role
      end;
    end if;
  end if;

  if new.role is distinct from 'chapter_lead' then
    new.led_chapters := '{}'::text[];
  end if;
  new.is_admin := (new.role = 'admin');
  return new;
end $function$;

-- THE health rule, at event level: the flag, within can_manage_event scope.
-- Never true for an event the caller doesn't already manage.
create or replace function public.can_view_event_health_history(p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select auth.uid() is not null
     and coalesce(
       (select can_view_health_history from public.profiles where id = auth.uid()),
       false
     )
     and public.can_manage_event(p_event_id);
$function$;

-- The check every health-data read goes through: the event-level rule, and
-- the subject is on that event's roster — an RSVP that's confirmed,
-- waitlisted or offered, or a confirmed volunteer shift.
create or replace function public.can_view_health_history(p_subject_user_id uuid, p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_view_event_health_history(p_event_id)
     and (
       exists (
         select 1 from public.rsvps r
          where r.event_id = p_event_id
            and r.user_id = p_subject_user_id
            and r.status in ('confirmed', 'waitlisted', 'offered')
       )
       or exists (
         select 1 from public.volunteer_signups s
           join public.volunteer_opportunities vo on vo.id = s.opportunity_id
          where vo.event_id = p_event_id
            and s.user_id = p_subject_user_id
            and s.status = 'confirmed'
       )
     );
$function$;

-- Admin-only: set both sensitive-data flags at once (the People & roles
-- screen sends the row's current value for the one it isn't changing).
create or replace function public.admin_set_data_access(
  p_user_id uuid,
  p_can_view_volunteer_screening boolean,
  p_can_view_health_history boolean
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Only admins can change sensitive-data access' using errcode = '42501';
  end if;
  update public.profiles
     set can_view_volunteer_screening = coalesce(p_can_view_volunteer_screening, false),
         can_view_health_history = coalesce(p_can_view_health_history, false)
   where id = p_user_id;
  if not found then
    raise exception 'Person not found';
  end if;
end $function$;

-- ---- 2. Health access log ------------------------------------------------------
create table if not exists public.health_access_log (
  id bigserial primary key,
  accessed_by uuid not null,
  subject_user_id uuid not null,
  event_id bigint not null,
  action text not null check (action in ('view', 'print')),
  accessed_at timestamptz not null default now()
);

create index if not exists health_access_log_subject_idx
  on public.health_access_log (subject_user_id, accessed_at desc);
create index if not exists health_access_log_event_idx
  on public.health_access_log (event_id, accessed_at desc);

alter table public.health_access_log enable row level security;

drop policy if exists health_access_log_select_admin on public.health_access_log;
create policy health_access_log_select_admin on public.health_access_log
  for select to authenticated
  using (public.is_admin());
-- No insert policy (log_health_access is the only way in), and no update or
-- delete policy for anyone.

revoke all on public.health_access_log from anon;
revoke all on public.health_access_log from authenticated;
grant select on public.health_access_log to authenticated;
revoke all on public.health_access_log from service_role;
grant select, insert on public.health_access_log to service_role;
revoke all on sequence public.health_access_log_id_seq from anon, authenticated;
grant usage, select on sequence public.health_access_log_id_seq to service_role;

-- Append-only for everyone, the table owner and SQL editor included.
create or replace function public.health_access_log_immutable()
returns trigger
language plpgsql
as $function$
begin
  raise exception 'The health access log is append-only — entries can''t be changed or removed'
    using errcode = '42501';
end $function$;

drop trigger if exists health_access_log_no_update_delete on public.health_access_log;
create trigger health_access_log_no_update_delete
  before update or delete on public.health_access_log
  for each row execute function public.health_access_log_immutable();

drop trigger if exists health_access_log_no_truncate on public.health_access_log;
create trigger health_access_log_no_truncate
  before truncate on public.health_access_log
  for each statement execute function public.health_access_log_immutable();

revoke all on function public.health_access_log_immutable() from public, anon, authenticated;

-- The one write path: refuses unless the caller may see this subject's
-- health data for this event right now, and records who/when itself.
create or replace function public.log_health_access(
  p_subject_user_id uuid,
  p_event_id bigint,
  p_action text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if p_action not in ('view', 'print') then
    raise exception 'Unknown health access action %', p_action;
  end if;
  if not public.can_view_health_history(p_subject_user_id, p_event_id) then
    raise exception 'You can''t see this person''s health history for this event' using errcode = '42501';
  end if;
  insert into public.health_access_log (accessed_by, subject_user_id, event_id, action)
  values (auth.uid(), p_subject_user_id, p_event_id, p_action);
end $function$;

-- ---- 3. Tier 1 marketing boost -------------------------------------------------
do $tier$
declare
  v_type text;
  v_bad bigint;
begin
  select data_type into v_type
    from information_schema.columns
   where table_schema = 'public' and table_name = 'events' and column_name = 'marketing_tier';

  if v_type is null then
    alter table public.events add column marketing_tier smallint;
  elsif v_type = 'text' then
    select count(*) into v_bad
      from public.events
     where marketing_tier is not null and btrim(marketing_tier) not in ('1', '2', '3');
    if v_bad > 0 then
      raise exception '% event(s) have a marketing_tier other than 1, 2 or 3 — nothing was changed. Check: select id, name, marketing_tier from events where marketing_tier is not null;', v_bad;
    end if;
    alter table public.events
      alter column marketing_tier type smallint using nullif(btrim(marketing_tier), '')::smallint;
  elsif v_type <> 'smallint' then
    raise exception 'events.marketing_tier is %, expected text or smallint — nothing was changed', v_type;
  end if;
end $tier$;

alter table public.events drop constraint if exists events_marketing_tier_check;
alter table public.events
  add constraint events_marketing_tier_check check (marketing_tier in (1, 2, 3));

-- First day of the month an instant falls in, in the given zone.
create or replace function public.event_local_month(p_starts_at timestamptz, p_timezone text)
returns date
language sql
immutable
parallel safe
set search_path to 'public'
as $function$
  select date_trunc('month', p_starts_at at time zone p_timezone)::date;
$function$;

alter table public.events
  add column if not exists marketing_month date
    generated always as (public.event_local_month(starts_at, timezone)) stored;

create unique index if not exists events_tier1_per_chapter_month
  on public.events (chapter, marketing_month)
  where marketing_tier = 1 and status <> 'cancelled';

-- The readable refusal: null when an event with these values could be Tier 1,
-- otherwise which event already holds that chapter's month. Internal — the
-- trigger below calls it whoever is saving.
create or replace function public.tier1_boost_conflict_internal(
  p_event_id bigint,
  p_chapter text,
  p_starts_at timestamptz,
  p_timezone text
)
returns text
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_month date := public.event_local_month(p_starts_at, p_timezone);
  v_other record;
begin
  select e.id, e.name, e.starts_at, e.timezone into v_other
    from public.events e
   where e.chapter = p_chapter
     and e.marketing_month = v_month
     and e.marketing_tier = 1
     and e.status <> 'cancelled'
     and e.id is distinct from p_event_id
   limit 1;
  if not found then
    return null;
  end if;
  return format(
    '%s already has a Tier 1 event in %s: "%s" on %s. Only one event per chapter per month can be boosted — un-boost that one first.',
    p_chapter,
    to_char(v_month, 'FMMonth YYYY'),
    v_other.name,
    to_char(v_other.starts_at at time zone v_other.timezone, 'Dy, Mon FMDD')
  );
end $function$;

-- The same, for the app to check before saving — answers only for a chapter
-- the caller manages (the only people who can boost there).
create or replace function public.tier1_boost_conflict_message(
  p_event_id bigint,
  p_chapter text,
  p_starts_at timestamptz,
  p_timezone text
)
returns text
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case
    when auth.uid() is null or public.can_manage_chapter(p_chapter)
      then public.tier1_boost_conflict_internal(p_event_id, p_chapter, p_starts_at, p_timezone)
  end;
$function$;

create or replace function public.events_marketing_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_message text;
begin
  if (tg_op = 'INSERT' and new.marketing_tier is not null)
     or (tg_op = 'UPDATE' and new.marketing_tier is distinct from old.marketing_tier) then
    if auth.uid() is not null and not public.can_manage_chapter(new.chapter) then
      raise exception 'Only an admin or a chapter lead for % can change this event''s marketing boost', coalesce(new.chapter, 'this chapter')
        using errcode = '42501';
    end if;
  end if;

  if new.marketing_tier = 1 and new.status <> 'cancelled' and (
    tg_op = 'INSERT'
    or old.marketing_tier is distinct from 1
    or old.status = 'cancelled'
    or new.chapter is distinct from old.chapter
    or new.starts_at is distinct from old.starts_at
    or new.timezone is distinct from old.timezone
  ) then
    v_message := public.tier1_boost_conflict_internal(new.id, new.chapter, new.starts_at, new.timezone);
    if v_message is not null then
      raise exception '%', v_message using errcode = 'P0001';
    end if;
  end if;
  return new;
end $function$;

drop trigger if exists events_marketing_guard on public.events;
create trigger events_marketing_guard
  before insert or update of marketing_tier, chapter, starts_at, timezone, status on public.events
  for each row execute function public.events_marketing_guard();

revoke all on function public.events_marketing_guard() from public, anon, authenticated;

-- ---- 4. Posted-to-channel ticks ------------------------------------------------
create table if not exists public.event_marketing_posts (
  event_id bigint not null references public.events(id) on delete cascade,
  channel text not null check (channel in ('website')),
  posted_by uuid references auth.users(id) on delete set null,
  posted_at timestamptz not null default now(),
  primary key (event_id, channel)
);

alter table public.event_marketing_posts enable row level security;

drop policy if exists event_marketing_posts_select_admin on public.event_marketing_posts;
create policy event_marketing_posts_select_admin on public.event_marketing_posts
  for select to authenticated
  using (public.is_admin());

drop policy if exists event_marketing_posts_insert_admin on public.event_marketing_posts;
create policy event_marketing_posts_insert_admin on public.event_marketing_posts
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists event_marketing_posts_delete_admin on public.event_marketing_posts;
create policy event_marketing_posts_delete_admin on public.event_marketing_posts
  for delete to authenticated
  using (public.is_admin());

revoke all on public.event_marketing_posts from anon;
revoke all on public.event_marketing_posts from authenticated;
grant select, insert, delete on public.event_marketing_posts to authenticated;
grant all on public.event_marketing_posts to service_role;

-- Who and when are always the caller and now, whatever the insert says.
create or replace function public.event_marketing_posts_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is not null then
    new.posted_by := auth.uid();
  end if;
  new.posted_at := now();
  return new;
end $function$;

drop trigger if exists event_marketing_posts_stamp on public.event_marketing_posts;
create trigger event_marketing_posts_stamp
  before insert on public.event_marketing_posts
  for each row execute function public.event_marketing_posts_stamp();

revoke all on function public.event_marketing_posts_stamp() from public, anon, authenticated;

-- ---- Function grants -------------------------------------------------------------
revoke all on function public.can_view_event_health_history(bigint) from public, anon;
grant execute on function public.can_view_event_health_history(bigint) to authenticated, service_role;
revoke all on function public.can_view_health_history(uuid, bigint) from public, anon;
grant execute on function public.can_view_health_history(uuid, bigint) to authenticated, service_role;
revoke all on function public.admin_set_data_access(uuid, boolean, boolean) from public, anon;
grant execute on function public.admin_set_data_access(uuid, boolean, boolean) to authenticated;
revoke all on function public.log_health_access(uuid, bigint, text) from public, anon;
grant execute on function public.log_health_access(uuid, bigint, text) to authenticated;
revoke all on function public.tier1_boost_conflict_internal(bigint, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.tier1_boost_conflict_message(bigint, text, timestamptz, text) from public, anon;
grant execute on function public.tier1_boost_conflict_message(bigint, text, timestamptz, text) to authenticated, service_role;

commit;

-- =============================================================================
-- 2026-09-25 — Health history form
-- =============================================================================
-- The annual health history form, on the access machinery added in the
-- "Sensitive-data flags, health access log" entry (can_view_health_history /
-- can_view_event_health_history / log_health_access). No new staff access
-- path: every staff read and print goes through can_view_health_history and
-- is logged in the same statement that returns the data.
--
-- 1. Who needs it: events.requires_health_history (pre-ticked from
--    event_types.requires_health_history — add a "Retreat" type with it on),
--    for anyone with an active RSVP there; and every confirmed volunteer, at
--    any event. A submission covers the calendar year it was signed in and
--    must match the event's year (like waivers) — a December form doesn't
--    cover a January retreat.
--
-- 2. health_histories: one row per submission, never edited — a correction
--    or a new year is a new row (the latest in a year is the current one),
--    so what was on file at any event stays visible. The subject inserts
--    their own; nobody updates. There is NO select grant to any API role:
--    reads only go through the functions below, which check access and log
--    in the same call. Deleting a person removes their submissions (FK
--    cascade) — nothing else can.
--    needs_review (generated): any "no" / "with some help" mobility answer,
--    or "cannot swim".
--    Emergency contacts are copied in at signing; the live ones stay on
--    profiles (which gains relationship + a second contact), because check-in
--    staff need them without the health flag.
--
-- 3. health_checkin_answers: "Anything changed since you filled out your
--    health form?" recorded at check-in by whoever checks the person in (any
--    event manager). Insert-only for them; only people who pass the health
--    check see the answer (as a follow-up marker). Check-in staff can see
--    that it was answered, not what.
--
-- 4. health_access_log gains two action types and a record_id:
--      view / print  — staff, per person (event + subject), unchanged.
--      self_view     — someone opening their own submission. Kept apart from
--                      staff access: the log's job is who ELSE looked.
--      roster_view   — one entry per roster load that shows health-derived
--                      markers (event + viewer, no subject), not one per
--                      person, so routine roster loads don't bury the rest.
--    subject_user_id and event_id become nullable; a check constraint pins
--    down which are set for each action.
--
-- 5. Reads (all SECURITY DEFINER, all logging where they return health data):
--      event_health_history_status(event)   — any event manager: per person
--        on the roster, required? current? check-in answered? No health
--        content, not logged.
--      event_health_markers(event)          — health check: needs review /
--        changed at check-in. Logs one roster_view.
--      health_history_for_staff(subject, event) — health check: the
--        submission covering the event's year. Logs view.
--      health_histories_for_print(event)    — health check: every roster
--        person's covering submission. Logs print, per person.
--      my_health_history_list()             — own submissions' year/date
--        only, not logged.
--      my_health_history(id)                — own submission. Logs self_view.
--      health_history_latest_years(users)   — admins (or self): latest year
--        on file, for the volunteer registry. Not logged.
--
-- 6. Grants: CLAUDE.md exception, like health_access_log — service_role gets
--    NO access to health_histories or health_checkin_answers (it would
--    bypass the checks and the log); authenticated gets INSERT only.
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied.

begin;

-- ---- 1. Which events need it --------------------------------------------------
alter table public.event_types
  add column if not exists requires_health_history boolean not null default false;
alter table public.events
  add column if not exists requires_health_history boolean not null default false;

-- ---- Emergency contacts on the profile ----------------------------------------
alter table public.profiles
  add column if not exists emergency_contact_relationship text,
  add column if not exists emergency_contact_2 text,
  add column if not exists emergency_phone_2 text,
  add column if not exists emergency_contact_2_relationship text;

-- ---- 2. Submissions ------------------------------------------------------------
create table if not exists public.health_histories (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  year integer not null,
  signed_at timestamptz not null default now(),

  -- 1. Identity and emergency contacts (contacts as on file when signed)
  date_of_birth date not null,
  emergency_contact_name text not null check (btrim(emergency_contact_name) <> ''),
  emergency_contact_phone text not null check (btrim(emergency_contact_phone) <> ''),
  emergency_contact_relationship text not null check (btrim(emergency_contact_relationship) <> ''),
  emergency_contact_2_name text not null check (btrim(emergency_contact_2_name) <> ''),
  emergency_contact_2_phone text not null check (btrim(emergency_contact_2_phone) <> ''),
  emergency_contact_2_relationship text not null check (btrim(emergency_contact_2_relationship) <> ''),

  -- 2. Insurance
  insurance_carrier text not null check (btrim(insurance_carrier) <> ''),
  insurance_policy_number text not null check (btrim(insurance_policy_number) <> ''),

  -- 3. Conditions (keys from lib/health-history.ts)
  conditions text[] not null default '{}'::text[],
  no_conditions boolean not null default false,
  conditions_other text,

  -- 4. Follow-ups (only when the matching box is checked)
  cardiac_physician_cleared boolean,
  cardiac_details text,
  seizure_most_recent text,
  diabetes_uses_insulin boolean,
  diabetes_low_plan text,
  surgery_details text,
  surgery_physician_cleared boolean,
  sleep_apnea_travels_with_cpap boolean,
  conditions_explanation text,

  -- 5. Medications and critical items
  medications text not null check (btrim(medications) <> ''),
  on_blood_thinners boolean not null,
  carries_epipen_or_inhaler boolean not null,
  will_bring_epipen_or_inhaler boolean,
  medication_storage_needed boolean not null,
  medication_storage_details text,

  -- 6. Medical allergies only (food preferences stay in dietary_notes)
  medical_allergies text not null check (btrim(medical_allergies) <> ''),

  -- 7. Getting around on the water
  walk_uneven_ground text not null check (walk_uneven_ground in ('yes', 'with_help', 'no')),
  stand_in_moving_water text not null check (stand_in_moving_water in ('yes', 'with_help', 'no')),
  recover_footing text not null check (recover_footing in ('yes', 'with_help', 'no')),
  mobility_aid_or_fall boolean not null,
  mobility_aid_details text,
  swimming text not null check (swimming in ('confident', 'not_confident', 'cannot_swim')),

  -- 8. Anything else
  anything_else text,

  -- 9. Consent and signature
  consent_emergency_treatment boolean not null check (consent_emergency_treatment),
  consent_share_with_ems boolean not null check (consent_share_with_ems),
  signed_name text not null check (btrim(signed_name) <> ''),

  needs_review boolean generated always as (
    walk_uneven_ground <> 'yes'
    or stand_in_moving_water <> 'yes'
    or recover_footing <> 'yes'
    or swimming = 'cannot_swim'
  ) stored,

  -- Either "None of the above" alone, or at least one condition / an "Other".
  constraint health_histories_conditions_answered check (
    (no_conditions and cardinality(conditions) = 0 and coalesce(btrim(conditions_other), '') = '')
    or (not no_conditions and (cardinality(conditions) > 0 or coalesce(btrim(conditions_other), '') <> ''))
  ),
  constraint health_histories_epipen_answered check (
    not carries_epipen_or_inhaler or will_bring_epipen_or_inhaler is not null
  )
);

create index if not exists health_histories_user_year_idx
  on public.health_histories (user_id, year, signed_at desc);

alter table public.health_histories enable row level security;

drop policy if exists health_histories_insert_own on public.health_histories;
create policy health_histories_insert_own on public.health_histories
  for insert to authenticated
  with check (user_id = auth.uid());
-- No select, update or delete policy for anyone.

revoke all on public.health_histories from anon;
revoke all on public.health_histories from authenticated;
revoke all on public.health_histories from service_role;
grant insert on public.health_histories to authenticated;
revoke all on sequence public.health_histories_id_seq from anon, authenticated, service_role;
grant usage, select on sequence public.health_histories_id_seq to authenticated;

-- Who and when come from the session, never the insert; the year must be
-- the current calendar year somewhere on Earth (the app sends the year in
-- the person's own chapter timezone).
create or replace function public.health_histories_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
  end if;
  new.signed_at := now();
  if new.year not in (
    extract(year from now() at time zone 'Etc/GMT+12')::int,
    extract(year from now() at time zone 'Etc/GMT-14')::int
  ) then
    raise exception 'A health form can only be signed for the current year' using errcode = '22023';
  end if;
  return new;
end $function$;

drop trigger if exists health_histories_stamp on public.health_histories;
create trigger health_histories_stamp
  before insert on public.health_histories
  for each row execute function public.health_histories_stamp();

create or replace function public.health_histories_immutable()
returns trigger
language plpgsql
as $function$
begin
  raise exception 'Health forms can''t be edited — submit a new one instead' using errcode = '42501';
end $function$;

drop trigger if exists health_histories_no_update on public.health_histories;
create trigger health_histories_no_update
  before update on public.health_histories
  for each row execute function public.health_histories_immutable();

revoke all on function public.health_histories_stamp() from public, anon, authenticated;
revoke all on function public.health_histories_immutable() from public, anon, authenticated;

-- ---- 3. Check-in answers -------------------------------------------------------
create table if not exists public.health_checkin_answers (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  something_changed boolean not null,
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now()
);

create index if not exists health_checkin_answers_event_idx
  on public.health_checkin_answers (event_id, user_id, recorded_at desc);

alter table public.health_checkin_answers enable row level security;

-- The same people who can check someone in: whoever manages the event, for
-- someone on its roster. Answers false for an event the caller doesn't
-- manage, so it can't be used to find out who's going to a retreat.
create or replace function public.is_on_event_roster(p_user_id uuid, p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_manage_event(p_event_id) and (exists (
    select 1 from public.rsvps r
     where r.event_id = p_event_id
       and r.user_id = p_user_id
       and r.status in ('confirmed', 'waitlisted', 'offered')
  ) or exists (
    select 1 from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id
       and s.user_id = p_user_id
       and s.status = 'confirmed'
  ));
$function$;

drop policy if exists health_checkin_answers_insert_manager on public.health_checkin_answers;
create policy health_checkin_answers_insert_manager on public.health_checkin_answers
  for insert to authenticated
  with check (public.can_manage_event(event_id) and public.is_on_event_roster(user_id, event_id));
-- No select, update or delete policy for anyone.

revoke all on public.health_checkin_answers from anon;
revoke all on public.health_checkin_answers from authenticated;
revoke all on public.health_checkin_answers from service_role;
grant insert on public.health_checkin_answers to authenticated;
revoke all on sequence public.health_checkin_answers_id_seq from anon, authenticated, service_role;
grant usage, select on sequence public.health_checkin_answers_id_seq to authenticated;

create or replace function public.health_checkin_answers_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is not null then
    new.recorded_by := auth.uid();
  end if;
  new.recorded_at := now();
  return new;
end $function$;

drop trigger if exists health_checkin_answers_stamp on public.health_checkin_answers;
create trigger health_checkin_answers_stamp
  before insert on public.health_checkin_answers
  for each row execute function public.health_checkin_answers_stamp();

revoke all on function public.health_checkin_answers_stamp() from public, anon, authenticated;

-- ---- 4. Log: self_view, roster_view, record_id ---------------------------------
-- ALTER TABLE doesn't touch existing rows' values, so the append-only
-- triggers don't come into it.
alter table public.health_access_log
  alter column subject_user_id drop not null,
  alter column event_id drop not null,
  add column if not exists record_id bigint;

alter table public.health_access_log drop constraint if exists health_access_log_action_check;
alter table public.health_access_log drop constraint if exists health_access_log_action_shape;
alter table public.health_access_log
  add constraint health_access_log_action_shape check (
    (action in ('view', 'print') and subject_user_id is not null and event_id is not null)
    or (action = 'self_view' and subject_user_id = accessed_by and event_id is null)
    or (action = 'roster_view' and subject_user_id is null and event_id is not null)
  );

-- ---- 5. Reads ------------------------------------------------------------------
-- The event's calendar year in its own timezone.
create or replace function public.event_year(p_event_id bigint)
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select extract(year from e.starts_at at time zone e.timezone)::int
    from public.events e where e.id = p_event_id;
$function$;

-- The submission covering an event for a person: their latest in the
-- event's year, or null.
create or replace function public.health_history_covering(p_user_id uuid, p_event_id bigint)
returns bigint
language sql
security definer
set search_path to 'public'
stable
as $function$
  select h.id from public.health_histories h
   where h.user_id = p_user_id and h.year = public.event_year(p_event_id)
   order by h.signed_at desc
   limit 1;
$function$;

-- Per person on the roster: whether they need a form for this event (active
-- RSVP to an event that requires one, or a confirmed volunteer shift),
-- whether one covers it, and whether the check-in question was answered.
-- Any event manager; no health content.
create or replace function public.event_health_history_status(p_event_id bigint)
returns table (user_id uuid, required boolean, has_current boolean, checkin_answered boolean)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
#variable_conflict use_column
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'You don''t manage this event' using errcode = '42501';
  end if;
  return query
  with people as (
    select r.user_id, (select e.requires_health_history from public.events e where e.id = p_event_id) as needed
      from public.rsvps r
     where r.event_id = p_event_id and r.status in ('confirmed', 'waitlisted', 'offered')
    union all
    select s.user_id, true
      from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id and s.status = 'confirmed'
  ), merged as (
    select p.user_id, bool_or(p.needed) as needed from people p group by p.user_id
  )
  select m.user_id,
         m.needed,
         public.health_history_covering(m.user_id, p_event_id) is not null,
         exists (select 1 from public.health_checkin_answers a
                  where a.event_id = p_event_id and a.user_id = m.user_id)
    from merged m;
end $function$;

-- Health-derived roster markers. Logs ONE roster_view per call.
create or replace function public.event_health_markers(p_event_id bigint)
returns table (user_id uuid, needs_review boolean, changed_at_checkin boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  if not public.can_view_event_health_history(p_event_id) then
    raise exception 'You can''t see health information for this event' using errcode = '42501';
  end if;
  insert into public.health_access_log (accessed_by, subject_user_id, event_id, action)
  values (auth.uid(), null, p_event_id, 'roster_view');
  return query
  with people as (
    select r.user_id from public.rsvps r
     where r.event_id = p_event_id and r.status in ('confirmed', 'waitlisted', 'offered')
    union
    select s.user_id from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id and s.status = 'confirmed'
  )
  select p.user_id,
         coalesce((select h.needs_review from public.health_histories h
                    where h.id = public.health_history_covering(p.user_id, p_event_id)), false),
         coalesce((select a.something_changed from public.health_checkin_answers a
                    where a.event_id = p_event_id and a.user_id = p.user_id
                    order by a.recorded_at desc limit 1), false)
    from people p;
end $function$;

-- One person's submission for an event, for staff. Logs view.
create or replace function public.health_history_for_staff(p_subject_user_id uuid, p_event_id bigint)
returns setof public.health_histories
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id bigint;
begin
  if not public.can_view_health_history(p_subject_user_id, p_event_id) then
    raise exception 'You can''t see this person''s health history for this event' using errcode = '42501';
  end if;
  v_id := public.health_history_covering(p_subject_user_id, p_event_id);
  if v_id is null then
    return;
  end if;
  insert into public.health_access_log (accessed_by, subject_user_id, event_id, action, record_id)
  values (auth.uid(), p_subject_user_id, p_event_id, 'view', v_id);
  return query select * from public.health_histories where id = v_id;
end $function$;

-- Every covering submission for the people the printed roster lists —
-- confirmed participants and confirmed volunteers. Logs print, once per
-- person whose form is returned (a data-modifying CTE always
-- runs, so the log and the returned rows can't disagree).
create or replace function public.health_histories_for_print(p_event_id bigint)
returns setof public.health_histories
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.can_view_event_health_history(p_event_id) then
    raise exception 'You can''t see health information for this event' using errcode = '42501';
  end if;
  return query
  with people as (
    select r.user_id from public.rsvps r
     where r.event_id = p_event_id and r.status = 'confirmed'
    union
    select s.user_id from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id and s.status = 'confirmed'
  ), covering as (
    select p.user_id, public.health_history_covering(p.user_id, p_event_id) as history_id
      from people p
  ), logged as (
    insert into public.health_access_log (accessed_by, subject_user_id, event_id, action, record_id)
    select auth.uid(), c.user_id, p_event_id, 'print', c.history_id
      from covering c where c.history_id is not null
    returning 1
  )
  select h.* from public.health_histories h
   where h.id in (select c.history_id from covering c where c.history_id is not null);
end $function$;

-- The caller's own submissions: year and when signed only. Not logged.
create or replace function public.my_health_history_list()
returns table (id bigint, year integer, signed_at timestamptz)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select h.id, h.year, h.signed_at from public.health_histories h
   where h.user_id = auth.uid()
   order by h.signed_at desc;
$function$;

-- One of the caller's own submissions. Logs self_view.
create or replace function public.my_health_history(p_id bigint)
returns setof public.health_histories
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null or not exists (
    select 1 from public.health_histories where id = p_id and user_id = auth.uid()
  ) then
    return;
  end if;
  insert into public.health_access_log (accessed_by, subject_user_id, event_id, action, record_id)
  values (auth.uid(), auth.uid(), null, 'self_view', p_id);
  return query select * from public.health_histories where id = p_id;
end $function$;

-- Latest year on file per person — admins (the volunteer registry), or
-- yourself. Not health content; not logged.
create or replace function public.health_history_latest_years(p_user_ids uuid[])
returns table (user_id uuid, latest_year integer)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select h.user_id, max(h.year)
    from public.health_histories h
   where h.user_id = any(p_user_ids)
     and (public.is_admin() or h.user_id = auth.uid())
   group by h.user_id;
$function$;

-- ---- Function grants -------------------------------------------------------------
revoke all on function public.is_on_event_roster(uuid, bigint) from public, anon;
grant execute on function public.is_on_event_roster(uuid, bigint) to authenticated;
revoke all on function public.event_year(bigint) from public, anon, authenticated;
revoke all on function public.health_history_covering(uuid, bigint) from public, anon, authenticated;
revoke all on function public.event_health_history_status(bigint) from public, anon;
grant execute on function public.event_health_history_status(bigint) to authenticated;
revoke all on function public.event_health_markers(bigint) from public, anon;
grant execute on function public.event_health_markers(bigint) to authenticated;
revoke all on function public.health_history_for_staff(uuid, bigint) from public, anon;
grant execute on function public.health_history_for_staff(uuid, bigint) to authenticated;
revoke all on function public.health_histories_for_print(bigint) from public, anon;
grant execute on function public.health_histories_for_print(bigint) to authenticated;
revoke all on function public.my_health_history_list() from public, anon;
grant execute on function public.my_health_history_list() to authenticated;
revoke all on function public.my_health_history(bigint) from public, anon;
grant execute on function public.my_health_history(bigint) to authenticated;
revoke all on function public.health_history_latest_years(uuid[]) from public, anon;
grant execute on function public.health_history_latest_years(uuid[]) to authenticated;

commit;

-- =============================================================================
-- 2026-09-25 — Health form: one rule for participants and volunteers
-- =============================================================================
-- Who needs a health form is now decided by the event alone: everyone on an
-- event with requires_health_history on — participants (active RSVP) and
-- volunteers (confirmed shift) alike — and nobody at an event without it.
-- The risk is the activity, not the role: a volunteer wading a river needs
-- one as much as a participant, and one tying flies in a brewery doesn't.
-- Replaces the "Health history form" entry's rule, where volunteers needed
-- one at every event.
--
-- Only event_health_history_status encoded the old rule (it marked every
-- volunteer required); it's replaced here with the same signature. Access
-- (can_view_health_history), logging, and the print/marker functions are
-- unchanged — they never depended on who's required.
--
-- Safe to re-run. One transaction.

begin;

create or replace function public.event_health_history_status(p_event_id bigint)
returns table (user_id uuid, required boolean, has_current boolean, checkin_answered boolean)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
#variable_conflict use_column
declare
  v_required boolean;
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'You don''t manage this event' using errcode = '42501';
  end if;
  select e.requires_health_history into v_required from public.events e where e.id = p_event_id;
  return query
  with people as (
    select r.user_id
      from public.rsvps r
     where r.event_id = p_event_id and r.status in ('confirmed', 'waitlisted', 'offered')
    union
    select s.user_id
      from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id and s.status = 'confirmed'
  )
  select p.user_id,
         coalesce(v_required, false),
         public.health_history_covering(p.user_id, p_event_id) is not null,
         exists (select 1 from public.health_checkin_answers a
                  where a.event_id = p_event_id and a.user_id = p.user_id)
    from people p;
end $function$;

commit;

-- =============================================================================
-- 2026-09-25 — Volunteer applications, phase 1: apply, attendance, review
-- =============================================================================
-- The main path onto the volunteer team becomes: a participant applies, we
-- review, screen them on a call (phase 2), check references (phase 3),
-- approve them for roles (phase 4), and they complete the existing volunteer
-- registration form. Admin invites (inviteVolunteerAction) are unchanged.
--
-- 1. app_settings — one row of admin-editable settings (Setup → Volunteer
--    applications): the minimum events attended before a screening call
--    (default 2) and the call-scheduling link (a Google Calendar
--    appointment-schedule URL, pasted in; no calendar integration).
--    Readable by any signed-in user (neither is secret: the link is emailed
--    to applicants), writable by admins.
--
-- 2. attendance_credits — "events attended before the portal": an admin's
--    judgment, per person, with a required one-line note and who/when. The
--    portal has no attendance history before check-in started being used.
--
-- 3. Attendance = distinct events someone was checked in at (rsvps
--    .checked_in_at), plus their credit. attendance_total(user) is the one
--    definition.
--
-- 4. volunteer_applications — one row per application. The applicant
--    inserts their own (a trigger stamps who/when, works out attendance and
--    the starting status, and checks reference 1 against approved
--    volunteers); every change after that goes through the functions below,
--    which record who did what in volunteer_application_events.
--    The applicant can't select their own row directly — only through
--    my_volunteer_applications(), which leaves out reviewer-only fields
--    (reference 1's match, which would reveal who's on the roster).
--
--    Statuses: waiting_on_attendance, ready_to_screen, invited_to_schedule,
--    screening_scheduled, screened, references_out, references_in,
--    approved, declined, withdrawn. An application that meets its
--    attendance target is ready_to_screen — that's the review queue; there's
--    no separate "submitted". Phase 1 uses the first three plus declined and
--    withdrawn; phases 2–4 fill in the rest.
--
--    A declined applicant can't apply again until an admin chooses "Allow
--    re-application" on the declined application (reapplication_allowed) —
--    inviting someone back is deliberate, never the default.
--
--    attendance_target: null = the Setup minimum. "Ask them to attend a few
--    events first" sets it to greatest(minimum, current attendance + 2), so
--    someone already over the minimum doesn't bounce straight back.
--
-- 5. Waiting on attendance → Ready to screen happens by itself: a trigger on
--    check-ins, on attendance credits, and on the Setup minimum re-checks
--    waiting applications (promote_ready_applications). ready_since records
--    when; digest_notified_at is set once the daily admin digest has listed
--    it.
--
-- 6. Who sees what: admins, all applications; a chapter lead, applications
--    that picked any chapter they lead. Admins and those chapter leads can
--    invite to a call and ask them to attend more events; only admins
--    decline and allow re-application. The applicant or an admin can
--    withdraw.
--    Nothing here is behind can_view_volunteer_screening (that's phase 2).
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied.

begin;

-- ---- 1. Settings -----------------------------------------------------------------
create table if not exists public.app_settings (
  id boolean primary key default true check (id),
  min_events_before_screening integer not null default 2 check (min_events_before_screening >= 0),
  screening_scheduling_url text check (screening_scheduling_url is null or screening_scheduling_url ~* '^https?://'),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.app_settings (id) values (true) on conflict (id) do nothing;

alter table public.app_settings enable row level security;

drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select to authenticated
  using (true);

drop policy if exists app_settings_update_admin on public.app_settings;
create policy app_settings_update_admin on public.app_settings
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.app_settings from anon;
revoke all on public.app_settings from authenticated;
grant select, update on public.app_settings to authenticated;
grant all on public.app_settings to service_role;

create or replace function public.app_settings_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  return new;
end $function$;

drop trigger if exists app_settings_stamp on public.app_settings;
create trigger app_settings_stamp
  before update on public.app_settings
  for each row execute function public.app_settings_stamp();

revoke all on function public.app_settings_stamp() from public, anon, authenticated;

-- ---- 2. Attendance credits -------------------------------------------------------
create table if not exists public.attendance_credits (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  events integer not null check (events >= 0),
  note text not null check (btrim(note) <> ''),
  set_by uuid references auth.users(id) on delete set null,
  set_at timestamptz not null default now()
);

alter table public.attendance_credits enable row level security;

-- ---- 4 (table first, so the credit policies can refer to it). Applications ---------
create table if not exists public.volunteer_applications (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  status text not null check (status in (
    'waiting_on_attendance', 'ready_to_screen', 'invited_to_schedule',
    'screening_scheduled', 'screened', 'references_out', 'references_in',
    'approved', 'declined', 'withdrawn'
  )),
  -- Declined only: an admin has chosen to let them apply again.
  reapplication_allowed boolean not null default false,
  submitted_at timestamptz not null default now(),
  status_changed_at timestamptz not null default now(),
  attendance_at_submission integer not null default 0,
  attendance_target integer check (attendance_target is null or attendance_target >= 0),
  ready_since timestamptz,
  digest_notified_at timestamptz,

  -- Contact, as given on the form (the profile isn't changed)
  full_name text not null check (btrim(full_name) <> ''),
  email text not null check (btrim(email) <> ''),
  phone text not null check (btrim(phone) <> ''),

  -- About you
  chapters text[] not null check (cardinality(chapters) > 0),
  how_connected text not null check (btrim(how_connected) <> ''),
  how_long_attending text not null check (btrim(how_long_attending) <> ''),

  -- Why
  why_volunteer text not null check (btrim(why_volunteer) <> ''),
  hope_to_get text not null check (btrim(hope_to_get) <> ''),
  mission_connection text,

  -- Roles
  role_type_ids bigint[] not null default '{}'::bigint[],
  interested_in_retreats boolean not null,

  -- Fly fishing
  years_fly_fishing text not null check (btrim(years_fly_fishing) <> ''),
  water_fished text not null check (btrim(water_fished) <> ''),
  has_taught_or_guided boolean not null,
  taught_details text,
  beginner_comfort smallint not null check (beginner_comfort between 1 and 5),

  -- Certifications (self-reported)
  cert_first_aid_cpr boolean not null,
  cert_first_aid_cpr_expires date,
  cert_wfa_wfr boolean not null,
  cert_ffi_casting boolean not null,
  cert_guide_license boolean not null,
  cert_other text,

  -- Availability
  availability text[] not null check (
    cardinality(availability) > 0
    and availability <@ array['weeknights', 'weekend_mornings', 'weekend_days', 'multi_day_retreats']
  ),
  frequency text not null check (btrim(frequency) <> ''),

  -- References
  ref1_name text not null check (btrim(ref1_name) <> ''),
  ref1_email text not null check (btrim(ref1_email) <> ''),
  ref1_phone text not null check (btrim(ref1_phone) <> ''),
  ref1_how_know text not null check (btrim(ref1_how_know) <> ''),
  ref1_chapter text not null check (btrim(ref1_chapter) <> ''),
  ref1_matched_volunteer boolean not null default false,
  ref2_name text not null check (btrim(ref2_name) <> ''),
  ref2_email text not null check (btrim(ref2_email) <> ''),
  ref2_phone text not null check (btrim(ref2_phone) <> ''),
  ref2_relationship text not null check (btrim(ref2_relationship) <> ''),
  ref2_known_for text not null check (btrim(ref2_known_for) <> ''),
  references_acknowledged boolean not null check (references_acknowledged),

  anything_else text
);

-- One open application per person; after declined/withdrawn they can apply again.
create unique index if not exists volunteer_applications_one_open
  on public.volunteer_applications (user_id)
  where status not in ('approved', 'declined', 'withdrawn');
create index if not exists volunteer_applications_status_idx
  on public.volunteer_applications (status, submitted_at desc);

create table if not exists public.volunteer_application_events (
  id bigserial primary key,
  application_id bigint not null references public.volunteer_applications(id) on delete cascade,
  action text not null check (action in (
    'submitted', 'attendance_reached', 'invited_to_schedule',
    'asked_to_attend_more', 'declined', 'reapplication_allowed', 'withdrawn'
  )),
  from_status text,
  to_status text,
  -- The internal decline reason, or an email's recipient — never shown to
  -- the applicant.
  note text,
  actor uuid references auth.users(id) on delete set null,
  emailed boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists volunteer_application_events_app_idx
  on public.volunteer_application_events (application_id, created_at);

-- ---- Who may see / act on an application ------------------------------------------
-- An admin, or a chapter lead who leads any of the application's chapters.
create or replace function public.can_review_application_chapters(p_chapters text[])
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select p.role = 'admin'
            or (p.role = 'chapter_lead' and p.led_chapters && coalesce(p_chapters, '{}'::text[]))
       from public.profiles p where p.id = auth.uid()),
    false
  );
$function$;

create or replace function public.can_review_application(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select public.can_review_application_chapters(a.chapters)
       from public.volunteer_applications a where a.id = p_application_id),
    false
  );
$function$;

-- Reviewers see the application; the applicant only through
-- my_volunteer_applications() (no direct select).
alter table public.volunteer_applications enable row level security;

drop policy if exists volunteer_applications_select_reviewer on public.volunteer_applications;
create policy volunteer_applications_select_reviewer on public.volunteer_applications
  for select to authenticated
  using (public.can_review_application_chapters(chapters));

drop policy if exists volunteer_applications_insert_own on public.volunteer_applications;
create policy volunteer_applications_insert_own on public.volunteer_applications
  for insert to authenticated
  with check (user_id = auth.uid());
-- No update or delete policy: changes go through the functions below.

revoke all on public.volunteer_applications from anon;
revoke all on public.volunteer_applications from authenticated;
grant select, insert on public.volunteer_applications to authenticated;
grant all on public.volunteer_applications to service_role;
revoke all on sequence public.volunteer_applications_id_seq from anon;
grant usage, select on sequence public.volunteer_applications_id_seq to authenticated, service_role;

alter table public.volunteer_application_events enable row level security;

drop policy if exists volunteer_application_events_select_reviewer on public.volunteer_application_events;
create policy volunteer_application_events_select_reviewer on public.volunteer_application_events
  for select to authenticated
  using (public.can_review_application(application_id));
-- Written only by the functions below.

revoke all on public.volunteer_application_events from anon;
revoke all on public.volunteer_application_events from authenticated;
grant select on public.volunteer_application_events to authenticated;
grant all on public.volunteer_application_events to service_role;
revoke all on sequence public.volunteer_application_events_id_seq from anon, authenticated;
grant usage, select on sequence public.volunteer_application_events_id_seq to service_role;

-- Credits: admins set them; reviewers of that person's application (and
-- admins) can read them. The person themselves sees only their total.
drop policy if exists attendance_credits_select_reviewer on public.attendance_credits;
create policy attendance_credits_select_reviewer on public.attendance_credits
  for select to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.volunteer_applications a
       where a.user_id = attendance_credits.user_id
         and public.can_review_application_chapters(a.chapters)
    )
  );

drop policy if exists attendance_credits_insert_admin on public.attendance_credits;
create policy attendance_credits_insert_admin on public.attendance_credits
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists attendance_credits_update_admin on public.attendance_credits;
create policy attendance_credits_update_admin on public.attendance_credits
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists attendance_credits_delete_admin on public.attendance_credits;
create policy attendance_credits_delete_admin on public.attendance_credits
  for delete to authenticated
  using (public.is_admin());

revoke all on public.attendance_credits from anon;
revoke all on public.attendance_credits from authenticated;
grant select, insert, update, delete on public.attendance_credits to authenticated;
grant all on public.attendance_credits to service_role;

create or replace function public.attendance_credits_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  new.set_by := coalesce(auth.uid(), new.set_by);
  new.set_at := now();
  return new;
end $function$;

drop trigger if exists attendance_credits_stamp on public.attendance_credits;
create trigger attendance_credits_stamp
  before insert or update on public.attendance_credits
  for each row execute function public.attendance_credits_stamp();

revoke all on function public.attendance_credits_stamp() from public, anon, authenticated;

-- ---- 3. Attendance ---------------------------------------------------------------
-- THE definition: distinct events checked in at, plus the admin's credit.
create or replace function public.attendance_total(p_user_id uuid)
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select (
    select count(distinct r.event_id)::int from public.rsvps r
     where r.user_id = p_user_id and r.checked_in_at is not null
  ) + coalesce(
    (select c.events from public.attendance_credits c where c.user_id = p_user_id),
    0
  );
$function$;

create or replace function public.min_events_before_screening()
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce((select s.min_events_before_screening from public.app_settings s where s.id), 2);
$function$;

-- The caller's own attendance total (the apply page shows it).
create or replace function public.my_attendance_total()
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case when auth.uid() is null then 0 else public.attendance_total(auth.uid()) end;
$function$;

-- Waiting applications whose attendance has reached their target move to
-- Ready to screen. p_user_id null = everyone (a Setup change). Never moves anything
-- back.
create or replace function public.promote_ready_applications(p_user_id uuid default null)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_count integer := 0;
  v_app record;
begin
  for v_app in
    select a.id from public.volunteer_applications a
     where a.status = 'waiting_on_attendance'
       and (p_user_id is null or a.user_id = p_user_id)
       and public.attendance_total(a.user_id)
           >= coalesce(a.attendance_target, public.min_events_before_screening())
     for update
  loop
    update public.volunteer_applications
       set status = 'ready_to_screen', status_changed_at = now(), ready_since = now(), digest_notified_at = null
     where id = v_app.id;
    insert into public.volunteer_application_events (application_id, action, from_status, to_status)
    values (v_app.id, 'attendance_reached', 'waiting_on_attendance', 'ready_to_screen');
    v_count := v_count + 1;
  end loop;
  return v_count;
end $function$;

create or replace function public.rsvps_promote_applications()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.checked_in_at is not null and (tg_op = 'INSERT' or old.checked_in_at is null) then
    perform public.promote_ready_applications(new.user_id);
  end if;
  return new;
end $function$;

drop trigger if exists rsvps_promote_applications on public.rsvps;
create trigger rsvps_promote_applications
  after insert or update of checked_in_at on public.rsvps
  for each row execute function public.rsvps_promote_applications();

create or replace function public.attendance_credits_promote_applications()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.promote_ready_applications(new.user_id);
  return new;
end $function$;

drop trigger if exists attendance_credits_promote_applications on public.attendance_credits;
create trigger attendance_credits_promote_applications
  after insert or update on public.attendance_credits
  for each row execute function public.attendance_credits_promote_applications();

create or replace function public.app_settings_promote_applications()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.min_events_before_screening is distinct from old.min_events_before_screening then
    perform public.promote_ready_applications(null);
  end if;
  return new;
end $function$;

drop trigger if exists app_settings_promote_applications on public.app_settings;
create trigger app_settings_promote_applications
  after update on public.app_settings
  for each row execute function public.app_settings_promote_applications();

revoke all on function public.rsvps_promote_applications() from public, anon, authenticated;
revoke all on function public.attendance_credits_promote_applications() from public, anon, authenticated;
revoke all on function public.app_settings_promote_applications() from public, anon, authenticated;

-- ---- Submitting ------------------------------------------------------------------
-- Who, when, attendance, starting status and reference 1's match come from
-- the database, never the insert.
create or replace function public.volunteer_applications_before_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_attended integer;
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
  end if;

  if exists (
    select 1 from public.volunteers v
     where v.user_id = new.user_id and v.status in ('invited', 'registered', 'approved')
  ) then
    raise exception 'You''re already on the volunteer team' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.volunteer_applications a
     where a.user_id = new.user_id and a.status not in ('approved', 'declined', 'withdrawn')
  ) then
    raise exception 'You already have an application in progress' using errcode = 'P0001';
  end if;
  -- A decline stands until an admin allows re-application.
  if exists (
    select 1 from public.volunteer_applications a
     where a.user_id = new.user_id and a.status = 'declined' and not a.reapplication_allowed
  ) then
    raise exception 'You can''t apply right now' using errcode = 'P0001';
  end if;

  new.ref1_email := lower(btrim(new.ref1_email));
  new.ref2_email := lower(btrim(new.ref2_email));
  if new.ref1_email = lower(btrim(new.email)) or new.ref2_email = lower(btrim(new.email))
     or new.ref1_email = lower((select p.email from public.profiles p where p.id = new.user_id))
     or new.ref2_email = lower((select p.email from public.profiles p where p.id = new.user_id)) then
    raise exception 'A reference can''t be you — give someone else''s email' using errcode = 'P0001';
  end if;

  new.ref1_matched_volunteer := exists (
    select 1 from public.volunteers v
      join public.profiles p on p.id = v.user_id
     where v.status = 'approved' and lower(p.email) = new.ref1_email
  );

  v_attended := public.attendance_total(new.user_id);
  new.attendance_at_submission := v_attended;
  new.attendance_target := null;
  new.submitted_at := now();
  new.status_changed_at := now();
  new.digest_notified_at := null;
  new.reapplication_allowed := false;
  if v_attended >= public.min_events_before_screening() then
    new.status := 'ready_to_screen';
    new.ready_since := now();
  else
    new.status := 'waiting_on_attendance';
    new.ready_since := null;
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_applications_before_insert on public.volunteer_applications;
create trigger volunteer_applications_before_insert
  before insert on public.volunteer_applications
  for each row execute function public.volunteer_applications_before_insert();

create or replace function public.volunteer_applications_after_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  insert into public.volunteer_application_events (application_id, action, to_status, actor)
  values (new.id, 'submitted', new.status, auth.uid());
  return new;
end $function$;

drop trigger if exists volunteer_applications_after_insert on public.volunteer_applications;
create trigger volunteer_applications_after_insert
  after insert on public.volunteer_applications
  for each row execute function public.volunteer_applications_after_insert();

revoke all on function public.volunteer_applications_before_insert() from public, anon, authenticated;
revoke all on function public.volunteer_applications_after_insert() from public, anon, authenticated;

-- ---- Reading -------------------------------------------------------------------------
-- The applicant's own applications — status, dates, and whether a decline
-- has been lifted; no reviewer fields (reference 1's match would reveal
-- who's an approved volunteer).
create or replace function public.my_volunteer_applications()
returns table (
  id bigint,
  status text,
  submitted_at timestamptz,
  status_changed_at timestamptz,
  reapplication_allowed boolean
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.status, a.submitted_at, a.status_changed_at, a.reapplication_allowed
    from public.volunteer_applications a
   where a.user_id = auth.uid()
   order by a.submitted_at desc;
$function$;

-- Active role types for the application form (participants can't read the
-- volunteer_role_types table itself).
create or replace function public.volunteer_application_role_options()
returns table (id bigint, name text, description text, for_retreats boolean, for_chapter_events boolean)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select rt.id, rt.name, rt.description, rt.for_retreats, rt.for_chapter_events
    from public.volunteer_role_types rt
   where rt.active and auth.uid() is not null
   order by rt.sort_order, rt.name;
$function$;

-- Attendance for applications the caller can review: total, and the credit
-- part of it.
create or replace function public.volunteer_application_attendance(p_application_ids bigint[])
returns table (application_id bigint, attended integer, credit integer)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id,
         public.attendance_total(a.user_id),
         coalesce((select c.events from public.attendance_credits c where c.user_id = a.user_id), 0)
    from public.volunteer_applications a
   where a.id = any(p_application_ids)
     and public.can_review_application_chapters(a.chapters);
$function$;

-- The events an applicant was checked in at, for a reviewer of their
-- application (a chapter lead can't otherwise read RSVPs outside their
-- chapters).
create or replace function public.volunteer_application_attended_events(p_application_id bigint)
returns table (event_id bigint, name text, chapter text, starts_at timestamptz, timezone text)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select distinct on (e.id) e.id, e.name, e.chapter, e.starts_at, e.timezone
    from public.volunteer_applications a
    join public.rsvps r on r.user_id = a.user_id and r.checked_in_at is not null
    join public.events e on e.id = r.event_id
   where a.id = p_application_id
     and public.can_review_application_chapters(a.chapters)
   order by e.id, e.starts_at;
$function$;

-- ---- Acting ----------------------------------------------------------------------------
-- One function per action: checks who may, changes the status, records it.
-- Emails are sent by the app (lib/actions/volunteer-applications.ts) BEFORE
-- the action is recorded, so "emailed" is only ever true for an email that
-- actually went out.
create or replace function public.volunteer_application_act(
  p_application_id bigint,
  p_action text,
  p_note text default null,
  p_emailed boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_app public.volunteer_applications%rowtype;
  v_to text;
  v_target integer;
  v_is_admin boolean := public.is_admin();
begin
  select * into v_app from public.volunteer_applications where id = p_application_id for update;
  if not found then
    raise exception 'Application not found';
  end if;

  if p_action = 'withdrawn' then
    if not (v_app.user_id = auth.uid() or v_is_admin) then
      raise exception 'Only the applicant or an admin can withdraw this application' using errcode = '42501';
    end if;
  elsif p_action in ('declined', 'reapplication_allowed') then
    if not v_is_admin then
      raise exception 'Only an admin can do that' using errcode = '42501';
    end if;
  elsif p_action in ('invited_to_schedule', 'asked_to_attend_more') then
    if not public.can_review_application_chapters(v_app.chapters) then
      raise exception 'You can''t act on this application' using errcode = '42501';
    end if;
  else
    raise exception 'Unknown action %', p_action;
  end if;

  -- Allowing re-application is the one thing done to a closed application:
  -- it stays declined, and the applicant may apply again.
  if p_action = 'reapplication_allowed' then
    if v_app.status <> 'declined' then
      raise exception 'Only a declined application can be reopened for re-application' using errcode = 'P0001';
    end if;
    if v_app.reapplication_allowed then
      return v_app.status;
    end if;
    update public.volunteer_applications set reapplication_allowed = true where id = p_application_id;
    insert into public.volunteer_application_events
      (application_id, action, from_status, to_status, note, actor)
    values (p_application_id, 'reapplication_allowed', v_app.status, v_app.status,
            nullif(btrim(coalesce(p_note, '')), ''), auth.uid());
    return v_app.status;
  end if;

  if v_app.status in ('approved', 'declined', 'withdrawn') then
    raise exception 'This application is already closed (%)', v_app.status using errcode = 'P0001';
  end if;
  -- Phase 1's actions only apply before screening; later stages are phases 2–4.
  if p_action in ('invited_to_schedule', 'asked_to_attend_more')
     and v_app.status not in ('waiting_on_attendance', 'ready_to_screen', 'invited_to_schedule') then
    raise exception 'This application is past that stage' using errcode = 'P0001';
  end if;

  v_to := case p_action
    when 'withdrawn' then 'withdrawn'
    when 'declined' then 'declined'
    when 'invited_to_schedule' then 'invited_to_schedule'
    when 'asked_to_attend_more' then 'waiting_on_attendance'
  end;

  if p_action = 'asked_to_attend_more' then
    v_target := greatest(public.min_events_before_screening(), public.attendance_total(v_app.user_id) + 2);
  else
    v_target := v_app.attendance_target;
  end if;

  update public.volunteer_applications
     set status = v_to,
         status_changed_at = now(),
         attendance_target = v_target,
         ready_since = case when p_action = 'asked_to_attend_more' then null else ready_since end,
         digest_notified_at = case when p_action = 'asked_to_attend_more' then null else digest_notified_at end
   where id = p_application_id;

  insert into public.volunteer_application_events
    (application_id, action, from_status, to_status, note, actor, emailed)
  values (p_application_id, p_action, v_app.status, v_to, nullif(btrim(coalesce(p_note, '')), ''), auth.uid(), coalesce(p_emailed, false));

  return v_to;
end $function$;

-- ---- Daily admin digest -----------------------------------------------------------
-- Applications that became ready (attendance reached) and haven't been in a
-- digest yet. Service role only (the cron route); marking them is separate,
-- after the email has gone out.
create or replace function public.digest_ready_applications()
returns table (id bigint, full_name text, chapters text[], ready_since timestamptz, attended integer)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.full_name, a.chapters, a.ready_since, public.attendance_total(a.user_id)
    from public.volunteer_applications a
   where a.status = 'ready_to_screen'
     and a.ready_since is not null
     and a.digest_notified_at is null
     and exists (select 1 from public.volunteer_application_events ev
                  where ev.application_id = a.id and ev.action = 'attendance_reached')
   order by a.ready_since;
$function$;

-- ---- Function grants -------------------------------------------------------------
revoke all on function public.can_review_application_chapters(text[]) from public, anon;
grant execute on function public.can_review_application_chapters(text[]) to authenticated, service_role;
revoke all on function public.can_review_application(bigint) from public, anon;
grant execute on function public.can_review_application(bigint) to authenticated, service_role;
revoke all on function public.attendance_total(uuid) from public, anon, authenticated;
grant execute on function public.attendance_total(uuid) to service_role;
revoke all on function public.min_events_before_screening() from public, anon;
grant execute on function public.min_events_before_screening() to authenticated, service_role;
revoke all on function public.my_attendance_total() from public, anon;
grant execute on function public.my_attendance_total() to authenticated;
revoke all on function public.promote_ready_applications(uuid) from public, anon, authenticated;
grant execute on function public.promote_ready_applications(uuid) to service_role;
revoke all on function public.my_volunteer_applications() from public, anon;
grant execute on function public.my_volunteer_applications() to authenticated;
revoke all on function public.volunteer_application_role_options() from public, anon;
grant execute on function public.volunteer_application_role_options() to authenticated;
revoke all on function public.volunteer_application_attendance(bigint[]) from public, anon;
grant execute on function public.volunteer_application_attendance(bigint[]) to authenticated;
revoke all on function public.volunteer_application_attended_events(bigint) from public, anon;
grant execute on function public.volunteer_application_attended_events(bigint) to authenticated;
revoke all on function public.volunteer_application_act(bigint, text, text, boolean) from public, anon;
grant execute on function public.volunteer_application_act(bigint, text, text, boolean) to authenticated;
revoke all on function public.digest_ready_applications() from public, anon, authenticated;
grant execute on function public.digest_ready_applications() to service_role;

commit;

-- =============================================================================
-- 2026-09-25 — Volunteer applications: interest areas, the applicant's own
--              view, and phase 2 (screening calls)
-- =============================================================================
-- Runs on top of "Volunteer applications, phase 1".
--
-- 1. Interest areas replace role types on the application. Applicants pick
--    plain-language "What are you interested in helping with?" areas from
--    volunteer_interest_areas — its own admin-editable list (Setup → Interest
--    areas), deliberately separate from volunteer_role_types, so rewording an
--    area never touches a role and adding a role type never changes the form.
--    Roles are picked at approval (phase 4); interest areas are what carry
--    over to prefill the volunteer registration form then.
--
--    Existing applications: role_type_ids is renamed legacy_role_type_ids
--    and kept as-is (the review screen shows it as "Roles picked on the
--    earlier form"), and each application's interest_area_ids is filled in
--    from those roles:
--      fishing_instructor, lead_fly_fishing_instructor -> teaching_on_water
--      logistics_coordinator                           -> behind_the_scenes
--      any role with for_chapter_events                 -> chapter_events
--      retreat_lead (and anything else)                 -> nothing (the
--        separate retreats question already covers it)
--    At the time of writing that's one test application: Fishing Instructor
--    + Chapter Program Support -> teaching_on_water + chapter_events.
--
-- 2. my_volunteer_application(id): the applicant's read-only view of their
--    own application — everything they submitted, both references as typed,
--    status and date. Leaves out reference 1's match, reapplication
--    details, the history and anything from screening. Not logged (not
--    health data).
--
-- 3. volunteer_screenings (phase 2): the screening call record. Several per
--    application; editable working notes (the recorder or any admin can
--    edit; who last edited and when is stamped). Ratings are 1–5 guides —
--    nothing totals them.
--
--    Access: can_record_screening(application) = the raw
--    can_view_volunteer_screening flag AND can see the application (admin,
--    or chapter lead for one of its chapters). The flag alone grants
--    nothing. Note this is NOT the existing can_view_volunteer_screening()
--    function, which stays admin-only and still gates the volunteer
--    registry's screening notes, unchanged. The applicant never sees any
--    screening.
--
--    Status: saving a screening while the application is at
--    invited_to_schedule, screening_scheduled or screened sets it:
--      advance / hold             -> screened
--      decline, saved by an admin -> declined (the existing decline rules;
--                                    no email)
--      decline, by a chapter lead -> screened, as a recommendation for an
--                                    admin to action
--    At a later stage (references out onward) a screening is recorded but
--    the status doesn't move backwards.
--
-- 4. The daily digest gains two sections (lib/admin-digest.ts), listed every
--    day for as long as they apply:
--      "Screening calls needing an admin decision" — latest screening
--        recommends declining, application not declined yet. Names the
--        applicant, never the outcome (digest recipients may not have the
--        screening flag).
--      "Screened, references not sent yet" — everything else sitting in
--        screened. Phase 3 extends this pattern.
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied.

begin;

-- ---- 1. Interest areas ---------------------------------------------------------------
create table if not exists public.volunteer_interest_areas (
  id bigserial primary key,
  key text not null unique,
  label text not null check (btrim(label) <> ''),
  description text,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.volunteer_interest_areas (key, label, description, sort_order) values
  ('chapter_events', 'Helping run chapter events', 'Men''s Night, fly tying nights, community events', 10),
  ('teaching_on_water', 'Teaching fly fishing on the water', null, 20),
  ('lead_program', 'Leading a chapter program of my own, eventually', null, 30),
  ('behind_the_scenes', 'Behind the scenes', 'Logistics, gear, transport, food', 40),
  ('outreach', 'Outreach and community partnerships', null, 50)
on conflict (key) do nothing;

alter table public.volunteer_interest_areas enable row level security;

drop policy if exists volunteer_interest_areas_select on public.volunteer_interest_areas;
create policy volunteer_interest_areas_select on public.volunteer_interest_areas
  for select to authenticated
  using (true);

drop policy if exists volunteer_interest_areas_insert_admin on public.volunteer_interest_areas;
create policy volunteer_interest_areas_insert_admin on public.volunteer_interest_areas
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists volunteer_interest_areas_update_admin on public.volunteer_interest_areas;
create policy volunteer_interest_areas_update_admin on public.volunteer_interest_areas
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
-- No delete: deactivate instead, so past applications keep their wording.

revoke all on public.volunteer_interest_areas from anon;
revoke all on public.volunteer_interest_areas from authenticated;
grant select, insert, update on public.volunteer_interest_areas to authenticated;
grant all on public.volunteer_interest_areas to service_role;
revoke all on sequence public.volunteer_interest_areas_id_seq from anon;
grant usage, select on sequence public.volunteer_interest_areas_id_seq to authenticated, service_role;

-- ---- Applications: interest areas in, role types out ------------------------------
alter table public.volunteer_applications
  add column if not exists interest_area_ids bigint[] not null default '{}'::bigint[];

do $migrate$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'volunteer_applications' and column_name = 'role_type_ids'
  ) then
    update public.volunteer_applications a
       set interest_area_ids = coalesce((
         select array_agg(distinct ia.id order by ia.id)
           from unnest(a.role_type_ids) as picked(role_type_id)
           join public.volunteer_role_types rt on rt.id = picked.role_type_id
           join public.volunteer_interest_areas ia on ia.key = case
             when rt.key in ('fishing_instructor', 'lead_fly_fishing_instructor') then 'teaching_on_water'
             when rt.key = 'logistics_coordinator' then 'behind_the_scenes'
             when rt.for_chapter_events then 'chapter_events'
           end
       ), '{}'::bigint[])
     where cardinality(a.interest_area_ids) = 0;

    alter table public.volunteer_applications rename column role_type_ids to legacy_role_type_ids;
  end if;
end $migrate$;

comment on column public.volunteer_applications.legacy_role_type_ids is
  'Role types picked on the phase 1 form, before interest areas replaced them. Kept for reference; nothing writes it.';

drop function if exists public.volunteer_application_role_options();

-- ---- 2. The applicant's own view ----------------------------------------------------
create or replace function public.my_volunteer_application(p_id bigint)
returns table (
  id bigint,
  status text,
  submitted_at timestamptz,
  full_name text,
  email text,
  phone text,
  chapters text[],
  how_connected text,
  how_long_attending text,
  why_volunteer text,
  hope_to_get text,
  mission_connection text,
  interest_area_ids bigint[],
  interested_in_retreats boolean,
  years_fly_fishing text,
  water_fished text,
  has_taught_or_guided boolean,
  taught_details text,
  beginner_comfort smallint,
  cert_first_aid_cpr boolean,
  cert_first_aid_cpr_expires date,
  cert_wfa_wfr boolean,
  cert_ffi_casting boolean,
  cert_guide_license boolean,
  cert_other text,
  availability text[],
  frequency text,
  ref1_name text,
  ref1_email text,
  ref1_phone text,
  ref1_how_know text,
  ref1_chapter text,
  ref2_name text,
  ref2_email text,
  ref2_phone text,
  ref2_relationship text,
  ref2_known_for text,
  anything_else text
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.status, a.submitted_at, a.full_name, a.email, a.phone, a.chapters,
         a.how_connected, a.how_long_attending, a.why_volunteer, a.hope_to_get,
         a.mission_connection, a.interest_area_ids, a.interested_in_retreats,
         a.years_fly_fishing, a.water_fished, a.has_taught_or_guided, a.taught_details,
         a.beginner_comfort, a.cert_first_aid_cpr, a.cert_first_aid_cpr_expires,
         a.cert_wfa_wfr, a.cert_ffi_casting, a.cert_guide_license, a.cert_other,
         a.availability, a.frequency,
         a.ref1_name, a.ref1_email, a.ref1_phone, a.ref1_how_know, a.ref1_chapter,
         a.ref2_name, a.ref2_email, a.ref2_phone, a.ref2_relationship, a.ref2_known_for,
         a.anything_else
    from public.volunteer_applications a
   where a.id = p_id and a.user_id = auth.uid();
$function$;

-- ---- 3. Screening calls --------------------------------------------------------------
-- The raw flag (not can_view_volunteer_screening(), which is admin-only for
-- the registry notes) AND being able to see the application.
create or replace function public.can_record_screening(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select p.can_view_volunteer_screening from public.profiles p where p.id = auth.uid()),
    false
  ) and public.can_review_application(p_application_id);
$function$;

create table if not exists public.volunteer_screenings (
  id bigserial primary key,
  application_id bigint not null references public.volunteer_applications(id) on delete cascade,

  -- Call record
  call_date date not null,
  interviewer_name text not null check (btrim(interviewer_name) <> ''),
  length_minutes integer check (length_minutes is null or length_minutes between 1 and 600),

  -- General (always)
  why_rating smallint check (why_rating between 1 and 5),
  why_notes text,
  understanding_rating smallint check (understanding_rating between 1 and 5),
  understanding_notes text,
  listening_rating smallint check (listening_rating between 1 and 5),
  listening_notes text,
  scenario_rating smallint check (scenario_rating between 1 and 5),
  scenario_notes text,
  realism_rating smallint check (realism_rating between 1 and 5),
  realism_notes text,
  concerns text,

  -- Retreat volunteering (only when they said yes to retreats)
  retreat_section boolean not null default false,
  on_three_days_rating smallint check (on_three_days_rating between 1 and 5),
  on_three_days_notes text,
  emotional_weight_rating smallint check (emotional_weight_rating between 1 and 5),
  emotional_weight_notes text,
  physical_water_day_rating smallint check (physical_water_day_rating between 1 and 5),
  physical_water_day_notes text,
  been_on_retreat boolean,
  been_on_retreat_notes text,

  -- Fishing instruction (same trigger)
  casting_teach_rating smallint check (casting_teach_rating between 1 and 5),
  casting_teach_notes text,
  rigging_knots_rating smallint check (rigging_knots_rating between 1 and 5),
  rigging_knots_notes text,
  reading_water_rating smallint check (reading_water_rating between 1 and 5),
  reading_water_notes text,
  wading_safety_rating smallint check (wading_safety_rating between 1 and 5),
  wading_safety_notes text,
  taught_beginners text,
  two_participants_rating smallint check (two_participants_rating between 1 and 5),
  two_participants_notes text,

  -- Outcome
  outcome text not null check (outcome in ('advance', 'hold', 'decline')),
  -- Set when a decline was saved by someone who can't decline (a chapter
  -- lead): it stands as a recommendation for an admin.
  decline_is_recommendation boolean not null default false,
  summary text,

  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index if not exists volunteer_screenings_application_idx
  on public.volunteer_screenings (application_id, call_date desc, recorded_at desc);

alter table public.volunteer_screenings enable row level security;

drop policy if exists volunteer_screenings_select on public.volunteer_screenings;
create policy volunteer_screenings_select on public.volunteer_screenings
  for select to authenticated
  using (public.can_record_screening(application_id));

drop policy if exists volunteer_screenings_insert on public.volunteer_screenings;
create policy volunteer_screenings_insert on public.volunteer_screenings
  for insert to authenticated
  with check (public.can_record_screening(application_id));

-- The person who recorded it, or any admin — and either way still someone
-- who can see screenings for this application.
drop policy if exists volunteer_screenings_update on public.volunteer_screenings;
create policy volunteer_screenings_update on public.volunteer_screenings
  for update to authenticated
  using (public.can_record_screening(application_id) and (recorded_by = auth.uid() or public.is_admin()))
  with check (public.can_record_screening(application_id) and (recorded_by = auth.uid() or public.is_admin()));
-- No delete.

revoke all on public.volunteer_screenings from anon;
revoke all on public.volunteer_screenings from authenticated;
grant select, insert, update on public.volunteer_screenings to authenticated;
grant all on public.volunteer_screenings to service_role;
revoke all on sequence public.volunteer_screenings_id_seq from anon;
grant usage, select on sequence public.volunteer_screenings_id_seq to authenticated, service_role;

-- Who/when from the session; the application can't be switched; a decline
-- from a non-admin is marked as a recommendation.
create or replace function public.volunteer_screenings_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    new.recorded_by := coalesce(auth.uid(), new.recorded_by);
    new.recorded_at := now();
  else
    new.application_id := old.application_id;
    new.recorded_by := old.recorded_by;
    new.recorded_at := old.recorded_at;
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  -- Worked out when the outcome is set; an edit that leaves the outcome alone
  -- (an admin tidying a lead's notes) doesn't turn a recommendation into a
  -- decline — the admin uses Decline for that.
  if tg_op = 'INSERT' or new.outcome is distinct from old.outcome then
    new.decline_is_recommendation := new.outcome = 'decline' and auth.uid() is not null and not public.is_admin();
  else
    new.decline_is_recommendation := old.decline_is_recommendation;
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_screenings_stamp on public.volunteer_screenings;
create trigger volunteer_screenings_stamp
  before insert or update on public.volunteer_screenings
  for each row execute function public.volunteer_screenings_stamp();

-- History: "screening call recorded" (never the outcome — reviewers without
-- the flag can read the history).
alter table public.volunteer_application_events drop constraint if exists volunteer_application_events_action_check;
alter table public.volunteer_application_events
  add constraint volunteer_application_events_action_check check (action in (
    'submitted', 'attendance_reached', 'invited_to_schedule', 'asked_to_attend_more',
    'screening_recorded', 'screened', 'declined', 'reapplication_allowed', 'withdrawn'
  ));

-- Status from a screening's outcome (see the header), on save and when the
-- outcome is edited.
create or replace function public.volunteer_screenings_apply_outcome()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
begin
  if tg_op = 'INSERT' then
    insert into public.volunteer_application_events (application_id, action, actor)
    values (new.application_id, 'screening_recorded', auth.uid());
  elsif new.outcome is not distinct from old.outcome then
    return new;
  end if;

  select a.status into v_status from public.volunteer_applications a where a.id = new.application_id for update;
  if v_status not in ('invited_to_schedule', 'screening_scheduled', 'screened') then
    return new;
  end if;

  if new.outcome = 'decline' and not new.decline_is_recommendation then
    -- An admin's decline, by the same route as the Decline button.
    perform public.volunteer_application_act(new.application_id, 'declined', 'Declined after a screening call', false);
  elsif v_status <> 'screened' then
    update public.volunteer_applications
       set status = 'screened', status_changed_at = now()
     where id = new.application_id;
    insert into public.volunteer_application_events (application_id, action, from_status, to_status, actor)
    values (new.application_id, 'screened', v_status, 'screened', auth.uid());
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_screenings_apply_outcome on public.volunteer_screenings;
create trigger volunteer_screenings_apply_outcome
  after insert or update of outcome on public.volunteer_screenings
  for each row execute function public.volunteer_screenings_apply_outcome();

revoke all on function public.volunteer_screenings_stamp() from public, anon, authenticated;
revoke all on function public.volunteer_screenings_apply_outcome() from public, anon, authenticated;

-- Whether the latest screening recommends declining (for the review screen's
-- Decline button) — only answered for someone who can see screenings.
create or replace function public.application_decline_recommended(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_record_screening(p_application_id) and coalesce((
    select s.outcome = 'decline'
      from public.volunteer_screenings s
     where s.application_id = p_application_id
     order by s.call_date desc, s.recorded_at desc
     limit 1
  ), false);
$function$;

-- ---- 4. Digest sections (service role only) ---------------------------------------
create or replace function public.digest_screened_applications()
returns table (id bigint, full_name text, chapters text[], screened_since timestamptz, decline_recommended boolean)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.full_name, a.chapters, a.status_changed_at,
         coalesce((
           select s.outcome = 'decline'
             from public.volunteer_screenings s
            where s.application_id = a.id
            order by s.call_date desc, s.recorded_at desc
            limit 1
         ), false)
    from public.volunteer_applications a
   where a.status = 'screened'
   order by a.status_changed_at;
$function$;

-- ---- Function grants -------------------------------------------------------------
revoke all on function public.my_volunteer_application(bigint) from public, anon;
grant execute on function public.my_volunteer_application(bigint) to authenticated;
revoke all on function public.can_record_screening(bigint) from public, anon;
grant execute on function public.can_record_screening(bigint) to authenticated, service_role;
revoke all on function public.application_decline_recommended(bigint) from public, anon;
grant execute on function public.application_decline_recommended(bigint) to authenticated;
revoke all on function public.digest_screened_applications() from public, anon, authenticated;
grant execute on function public.digest_screened_applications() to service_role;

commit;

-- =============================================================================
-- 2026-09-25 — Screening call form v2, retreat commitments on the
--              application, practical instruction checks
-- =============================================================================
-- Run 2026-09-26, together with the two 2026-09-26 entries below, the same
-- day volunteer-phase-2 was merged to main (which also fixed the live apply
-- form, broken while the phase 2 SQL above was run but its code not deployed).
--
-- Runs on top of "interest areas, the applicant's own view, and phase 2".
-- Access rules, statuses, digest sections and permissions for screening
-- calls are unchanged; only the form's content and rating mechanism are
-- replaced.
--
-- 1. volunteer_screenings is rebuilt (it was empty when this was written —
--    no screening had been recorded): each rated section gets a level
--    (needs_improvement / meets / excellent), an independent Concern
--    checkbox and notes. No total, score or average anywhere. Sections:
--      why_here, struggling (everyone); fishing_skill + water_safety
--      (retreat applicants: retreat_track); chapter_help (chapter-only);
--      working_with_us (everyone). Then the assessment: four yes/maybe/no
--    reads, recommended role types (prefills phase 4's approval), next step
--    (outcome: advance / hold / decline — same status behaviour as before,
--    including a chapter lead's decline being a recommendation) and a
--    required "why".
--
-- 2. Applications gain fishing_frequency ("How often do you fish now?") and
--    four retreat-commitment acknowledgments, required on new applications
--    when they answer yes to retreats (volunteer_applications_require_new_fields).
--    Existing applications keep nulls — shown as "not asked".
--    my_volunteer_application() returns them too.
--
-- 3. practical_instruction_checks: 45 minutes on the water with an
--    experienced instructor. Tied to the person (profiles), not a volunteers
--    row, so it can be recorded before approval. Outcome passed / needs_work
--    / not_ready; the LATEST check is the one that counts; no expiry (every
--    display shows the date and assessor so a reviewer can judge).
--    Recordable (can_record_practical_check) by: admins, for anyone; a
--    chapter lead, for anyone with an application in one of their chapters
--    or on a roster (an RSVP or a volunteer shift, any status) of one of
--    their chapters' events. Insert-only; a correction is a new check.
--
-- 4. The shift block: confirming someone onto a volunteer shift whose role
--    type is an instructor (fishing_instructor, lead_fly_fishing_instructor)
--    at an event with requires_health_history, without a latest check of
--    passed, is refused — by a trigger on volunteer_signups, so every route
--    (self signup, switching from attending, the roster's Add volunteer,
--    re-confirming) is covered. An admin can override with a reason through
--    admin_add_volunteer_signup_with_override(); the reason, admin and time
--    are recorded on the signup. Chapter leads can't override.
--
-- 5. Volunteer roles at an event with requires_health_history must have a
--    role type (a free-text role there would slip past the block). Enforced
--    on volunteer_opportunities; turning the event setting on with untyped
--    roles already there is caught by the event forms. At the time of
--    writing no flagged event had an untyped role.
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied.

begin;

-- ---- 2. Application: fishing frequency and retreat commitments ------------------
alter table public.volunteer_applications
  add column if not exists fishing_frequency text,
  add column if not exists ack_retreat_commitment boolean,
  add column if not exists ack_stay_onsite boolean,
  add column if not exists ack_shared_rooms boolean,
  add column if not exists ack_weather boolean;

-- Only for new applications: rows from before these existed keep nulls.
create or replace function public.volunteer_applications_require_new_fields()
returns trigger
language plpgsql
as $function$
begin
  if coalesce(btrim(new.fishing_frequency), '') = '' then
    raise exception 'Tell us how often you fish now' using errcode = 'P0001';
  end if;
  if new.interested_in_retreats and not (
    coalesce(new.ack_retreat_commitment, false) and coalesce(new.ack_stay_onsite, false)
    and coalesce(new.ack_shared_rooms, false) and coalesce(new.ack_weather, false)
  ) then
    raise exception 'Tick each retreat commitment to apply for retreat volunteering' using errcode = 'P0001';
  end if;
  if not new.interested_in_retreats then
    new.ack_retreat_commitment := null;
    new.ack_stay_onsite := null;
    new.ack_shared_rooms := null;
    new.ack_weather := null;
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_applications_require_new_fields on public.volunteer_applications;
create trigger volunteer_applications_require_new_fields
  before insert on public.volunteer_applications
  for each row execute function public.volunteer_applications_require_new_fields();

revoke all on function public.volunteer_applications_require_new_fields() from public, anon, authenticated;

-- The return type changes, so it's dropped and recreated.
drop function if exists public.my_volunteer_application(bigint);
create function public.my_volunteer_application(p_id bigint)
returns table (
  id bigint,
  status text,
  submitted_at timestamptz,
  full_name text,
  email text,
  phone text,
  chapters text[],
  how_connected text,
  how_long_attending text,
  why_volunteer text,
  hope_to_get text,
  mission_connection text,
  interest_area_ids bigint[],
  interested_in_retreats boolean,
  ack_retreat_commitment boolean,
  ack_stay_onsite boolean,
  ack_shared_rooms boolean,
  ack_weather boolean,
  years_fly_fishing text,
  fishing_frequency text,
  water_fished text,
  has_taught_or_guided boolean,
  taught_details text,
  beginner_comfort smallint,
  cert_first_aid_cpr boolean,
  cert_first_aid_cpr_expires date,
  cert_wfa_wfr boolean,
  cert_ffi_casting boolean,
  cert_guide_license boolean,
  cert_other text,
  availability text[],
  frequency text,
  ref1_name text,
  ref1_email text,
  ref1_phone text,
  ref1_how_know text,
  ref1_chapter text,
  ref2_name text,
  ref2_email text,
  ref2_phone text,
  ref2_relationship text,
  ref2_known_for text,
  anything_else text
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.status, a.submitted_at, a.full_name, a.email, a.phone, a.chapters,
         a.how_connected, a.how_long_attending, a.why_volunteer, a.hope_to_get,
         a.mission_connection, a.interest_area_ids, a.interested_in_retreats,
         a.ack_retreat_commitment, a.ack_stay_onsite, a.ack_shared_rooms, a.ack_weather,
         a.years_fly_fishing, a.fishing_frequency, a.water_fished, a.has_taught_or_guided,
         a.taught_details, a.beginner_comfort, a.cert_first_aid_cpr, a.cert_first_aid_cpr_expires,
         a.cert_wfa_wfr, a.cert_ffi_casting, a.cert_guide_license, a.cert_other,
         a.availability, a.frequency,
         a.ref1_name, a.ref1_email, a.ref1_phone, a.ref1_how_know, a.ref1_chapter,
         a.ref2_name, a.ref2_email, a.ref2_phone, a.ref2_relationship, a.ref2_known_for,
         a.anything_else
    from public.volunteer_applications a
   where a.id = p_id and a.user_id = auth.uid();
$function$;

revoke all on function public.my_volunteer_application(bigint) from public, anon;
grant execute on function public.my_volunteer_application(bigint) to authenticated;

-- ---- 1. Screening calls, rebuilt ------------------------------------------------------
-- The one row recorded with the earlier form: a test call (2026-09-26, on
-- the admin's own test application 2, outcome advance). Removed by id so any
-- other row still stops the rebuild below. The status it set (screened)
-- stays.
delete from public.volunteer_screenings where id = 1 and application_id = 2;

do $guard$
begin
  if exists (select 1 from public.volunteer_screenings) then
    raise exception 'volunteer_screenings has rows — this rebuild assumed it was empty. Nothing was changed.';
  end if;
end $guard$;

drop table public.volunteer_screenings;

create table public.volunteer_screenings (
  id bigserial primary key,
  application_id bigint not null references public.volunteer_applications(id) on delete cascade,

  call_date date not null,
  interviewer_name text not null check (btrim(interviewer_name) <> ''),
  length_minutes integer check (length_minutes is null or length_minutes between 1 and 600),

  -- Which of section 3 (retreat) or 2b (chapter-only) the call covered.
  retreat_track boolean not null,

  -- Each rated section: level, an independent concern, notes.
  why_here_level text check (why_here_level in ('needs_improvement', 'meets', 'excellent')),
  why_here_concern boolean not null default false,
  why_here_notes text,
  struggling_level text check (struggling_level in ('needs_improvement', 'meets', 'excellent')),
  struggling_concern boolean not null default false,
  struggling_notes text,
  fishing_skill_level text check (fishing_skill_level in ('needs_improvement', 'meets', 'excellent')),
  fishing_skill_concern boolean not null default false,
  fishing_skill_notes text,
  water_safety_level text check (water_safety_level in ('needs_improvement', 'meets', 'excellent')),
  water_safety_concern boolean not null default false,
  water_safety_notes text,
  chapter_help_level text check (chapter_help_level in ('needs_improvement', 'meets', 'excellent')),
  chapter_help_concern boolean not null default false,
  chapter_help_notes text,
  working_with_us_level text check (working_with_us_level in ('needs_improvement', 'meets', 'excellent')),
  working_with_us_concern boolean not null default false,
  working_with_us_notes text,

  -- Assessment
  read_mission_aligned text not null check (read_mission_aligned in ('yes', 'maybe', 'no')),
  read_emotionally_grounded text not null check (read_emotionally_grounded in ('yes', 'maybe', 'no')),
  read_coachable text not null check (read_coachable in ('yes', 'maybe', 'no')),
  read_right_fit_now text not null check (read_right_fit_now in ('yes', 'maybe', 'no')),
  recommended_role_type_ids bigint[] not null default '{}'::bigint[],
  outcome text not null check (outcome in ('advance', 'hold', 'decline')),
  decline_is_recommendation boolean not null default false,
  summary text not null check (btrim(summary) <> ''),

  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),

  -- The sections the call covered are rated; the other track's aren't.
  constraint volunteer_screenings_levels_by_track check (
    why_here_level is not null and struggling_level is not null and working_with_us_level is not null
    and (
      (retreat_track and fishing_skill_level is not null and water_safety_level is not null and chapter_help_level is null)
      or (not retreat_track and chapter_help_level is not null and fishing_skill_level is null and water_safety_level is null)
    )
  )
);

create index volunteer_screenings_application_idx
  on public.volunteer_screenings (application_id, call_date desc, recorded_at desc);

alter table public.volunteer_screenings enable row level security;

create policy volunteer_screenings_select on public.volunteer_screenings
  for select to authenticated
  using (public.can_record_screening(application_id));

create policy volunteer_screenings_insert on public.volunteer_screenings
  for insert to authenticated
  with check (public.can_record_screening(application_id));

create policy volunteer_screenings_update on public.volunteer_screenings
  for update to authenticated
  using (public.can_record_screening(application_id) and (recorded_by = auth.uid() or public.is_admin()))
  with check (public.can_record_screening(application_id) and (recorded_by = auth.uid() or public.is_admin()));

revoke all on public.volunteer_screenings from anon;
revoke all on public.volunteer_screenings from authenticated;
grant select, insert, update on public.volunteer_screenings to authenticated;
grant all on public.volunteer_screenings to service_role;
revoke all on sequence public.volunteer_screenings_id_seq from anon;
grant usage, select on sequence public.volunteer_screenings_id_seq to authenticated, service_role;

-- Same stamping and status behaviour as phase 2 (the functions are
-- unchanged; the triggers went with the old table).
create trigger volunteer_screenings_stamp
  before insert or update on public.volunteer_screenings
  for each row execute function public.volunteer_screenings_stamp();

create trigger volunteer_screenings_apply_outcome
  after insert or update of outcome on public.volunteer_screenings
  for each row execute function public.volunteer_screenings_apply_outcome();

-- Recreated so they're compiled against the new table.
create or replace function public.application_decline_recommended(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_record_screening(p_application_id) and coalesce((
    select s.outcome = 'decline'
      from public.volunteer_screenings s
     where s.application_id = p_application_id
     order by s.call_date desc, s.recorded_at desc
     limit 1
  ), false);
$function$;

create or replace function public.digest_screened_applications()
returns table (id bigint, full_name text, chapters text[], screened_since timestamptz, decline_recommended boolean)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.full_name, a.chapters, a.status_changed_at,
         coalesce((
           select s.outcome = 'decline'
             from public.volunteer_screenings s
            where s.application_id = a.id
            order by s.call_date desc, s.recorded_at desc
            limit 1
         ), false)
    from public.volunteer_applications a
   where a.status = 'screened'
   order by a.status_changed_at;
$function$;

-- ---- 3. Practical instruction checks -------------------------------------------
create or replace function public.can_record_practical_check(p_user_id uuid)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.is_admin() or coalesce((
    select p.role = 'chapter_lead' and (
      exists (
        select 1 from public.volunteer_applications a
         where a.user_id = p_user_id and a.chapters && p.led_chapters
      )
      or exists (
        select 1 from public.rsvps r
          join public.events e on e.id = r.event_id
         where r.user_id = p_user_id and e.chapter = any(p.led_chapters)
      )
      or exists (
        select 1 from public.volunteer_signups s
          join public.volunteer_opportunities vo on vo.id = s.opportunity_id
          join public.events e on e.id = vo.event_id
         where s.user_id = p_user_id and e.chapter = any(p.led_chapters)
      )
    )
      from public.profiles p where p.id = auth.uid()
  ), false);
$function$;

create table if not exists public.practical_instruction_checks (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  checked_on date not null,
  assessor_name text not null check (btrim(assessor_name) <> ''),
  outcome text not null check (outcome in ('passed', 'needs_work', 'not_ready')),
  notes text,
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now()
);

create index if not exists practical_instruction_checks_user_idx
  on public.practical_instruction_checks (user_id, checked_on desc, recorded_at desc);

alter table public.practical_instruction_checks enable row level security;

drop policy if exists practical_instruction_checks_select on public.practical_instruction_checks;
create policy practical_instruction_checks_select on public.practical_instruction_checks
  for select to authenticated
  using (public.can_record_practical_check(user_id));

drop policy if exists practical_instruction_checks_insert on public.practical_instruction_checks;
create policy practical_instruction_checks_insert on public.practical_instruction_checks
  for insert to authenticated
  with check (public.can_record_practical_check(user_id));
-- No update or delete: a correction is a new check (the latest counts).

revoke all on public.practical_instruction_checks from anon;
revoke all on public.practical_instruction_checks from authenticated;
grant select, insert on public.practical_instruction_checks to authenticated;
grant all on public.practical_instruction_checks to service_role;
revoke all on sequence public.practical_instruction_checks_id_seq from anon;
grant usage, select on sequence public.practical_instruction_checks_id_seq to authenticated, service_role;

create or replace function public.practical_instruction_checks_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  new.recorded_by := coalesce(auth.uid(), new.recorded_by);
  new.recorded_at := now();
  return new;
end $function$;

drop trigger if exists practical_instruction_checks_stamp on public.practical_instruction_checks;
create trigger practical_instruction_checks_stamp
  before insert on public.practical_instruction_checks
  for each row execute function public.practical_instruction_checks_stamp();

revoke all on function public.practical_instruction_checks_stamp() from public, anon, authenticated;

-- The latest check's outcome, or null for none. Internal.
create or replace function public.latest_practical_check_outcome(p_user_id uuid)
returns text
language sql
security definer
set search_path to 'public'
stable
as $function$
  select c.outcome from public.practical_instruction_checks c
   where c.user_id = p_user_id
   order by c.checked_on desc, c.recorded_at desc
   limit 1;
$function$;

-- ---- 4. The shift block ------------------------------------------------------------
alter table public.volunteer_signups
  add column if not exists practical_check_override_reason text,
  add column if not exists practical_check_override_by uuid references auth.users(id) on delete set null,
  add column if not exists practical_check_override_at timestamptz;

create or replace function public.volunteer_signups_practical_check_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_needs_check boolean;
  v_outcome text;
  v_override text := nullif(btrim(coalesce(current_setting('ftgf.practical_check_override', true), '')), '');
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;

  select e.requires_health_history and rt.key in ('fishing_instructor', 'lead_fly_fishing_instructor')
    into v_needs_check
    from public.volunteer_opportunities vo
    join public.events e on e.id = vo.event_id
    left join public.volunteer_role_types rt on rt.id = vo.role_type_id
   where vo.id = new.opportunity_id;
  if not coalesce(v_needs_check, false) then
    return new;
  end if;

  v_outcome := public.latest_practical_check_outcome(new.user_id);
  if v_outcome = 'passed' then
    return new;
  end if;

  if v_override is not null and public.is_admin() then
    new.practical_check_override_reason := v_override;
    new.practical_check_override_by := auth.uid();
    new.practical_check_override_at := now();
    return new;
  end if;

  raise exception '%', case
    when auth.uid() is not null and new.user_id = auth.uid() then
      'This shift is fishing instruction at a retreat or on-the-water event, which needs a practical instruction check first — 45 minutes on the water with an experienced instructor. Contact your chapter lead to set one up.'
    when public.is_admin() then
      'This person hasn''t passed a practical instruction check' ||
        case when v_outcome is null then '' else ' (their latest check wasn''t a pass)' end ||
        ', which instructor shifts at this event need. You can add them anyway with a reason.'
    else
      'This person hasn''t passed a practical instruction check' ||
        case when v_outcome is null then '' else ' (their latest check wasn''t a pass)' end ||
        ', which instructor shifts at this event need. Only an admin can override that.'
  end
  using errcode = 'P0001', hint = 'practical_check_required';
end $function$;

drop trigger if exists volunteer_signups_practical_check_guard on public.volunteer_signups;
create trigger volunteer_signups_practical_check_guard
  before insert or update of status on public.volunteer_signups
  for each row execute function public.volunteer_signups_practical_check_guard();

revoke all on function public.volunteer_signups_practical_check_guard() from public, anon, authenticated;

-- Admin-only: the roster's Add volunteer, past the practical check, with a
-- recorded reason. Everything else is admin_add_volunteer_signup as-is.
create or replace function public.admin_add_volunteer_signup_with_override(
  p_opportunity_id bigint,
  p_user_id uuid,
  p_force boolean,
  p_reason text
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can override the practical instruction check' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'Give a reason for adding them without a passed practical check' using errcode = 'P0001';
  end if;
  perform set_config('ftgf.practical_check_override', btrim(p_reason), true);
  return public.admin_add_volunteer_signup(p_opportunity_id, p_user_id, p_force);
end $function$;

-- ---- 5. Role types required at health-history events --------------------------------
create or replace function public.volunteer_opportunities_role_type_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.role_type_id is null and new.cancelled_at is null and exists (
    select 1 from public.events e where e.id = new.event_id and e.requires_health_history
  ) then
    raise exception 'Volunteer roles at an event that requires health history need a role type — choose one for "%"', new.role
      using errcode = 'P0001';
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_opportunities_role_type_guard on public.volunteer_opportunities;
create trigger volunteer_opportunities_role_type_guard
  before insert or update of role_type_id, event_id, cancelled_at on public.volunteer_opportunities
  for each row execute function public.volunteer_opportunities_role_type_guard();

revoke all on function public.volunteer_opportunities_role_type_guard() from public, anon, authenticated;

-- ---- Function grants -------------------------------------------------------------
revoke all on function public.can_record_practical_check(uuid) from public, anon;
grant execute on function public.can_record_practical_check(uuid) to authenticated, service_role;
revoke all on function public.latest_practical_check_outcome(uuid) from public, anon, authenticated;
revoke all on function public.admin_add_volunteer_signup_with_override(bigint, uuid, boolean, text) from public, anon;
grant execute on function public.admin_add_volunteer_signup_with_override(bigint, uuid, boolean, text) to authenticated;

commit;

-- =============================================================================
-- 2026-09-26 — Screening call: revisit date for "Pause", no call length
-- =============================================================================
-- Run 2026-09-26, after the 2026-09-25 "Screening call form v2 …" entry
-- above (it alters the table that entry rebuilds).
--
-- - volunteer_screenings.revisit_on: required when the outcome is "Pause,
--   revisit later" (hold), after the call date; null otherwise.
-- - volunteer_screenings.length_minutes is dropped (the form no longer asks).
-- - digest_screened_applications() also returns the latest call's
--   revisit_on and whether that date has arrived (Denver date), so the digest
--   lists paused applications from that date ("Paused applications to
--   revisit") and leaves them out of "Screened, references not sent yet".
--   The return type changes, so it's dropped and recreated.
--
-- No new table, so no new grants: authenticated's existing insert/update on
-- volunteer_screenings covers the new column.
--
-- Safe to re-run. One transaction.

begin;

alter table public.volunteer_screenings
  drop column if exists length_minutes,
  add column if not exists revisit_on date;

alter table public.volunteer_screenings
  drop constraint if exists volunteer_screenings_revisit_on_hold;
alter table public.volunteer_screenings
  add constraint volunteer_screenings_revisit_on_hold check (
    (outcome = 'hold' and revisit_on is not null and revisit_on > call_date)
    or (outcome <> 'hold' and revisit_on is null)
  );

drop function if exists public.digest_screened_applications();
create function public.digest_screened_applications()
returns table (
  id bigint,
  full_name text,
  chapters text[],
  screened_since timestamptz,
  decline_recommended boolean,
  revisit_on date,
  revisit_due boolean
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.full_name, a.chapters, a.status_changed_at,
         coalesce(latest.outcome = 'decline', false),
         latest.revisit_on,
         coalesce(latest.revisit_on <= (now() at time zone 'America/Denver')::date, false)
    from public.volunteer_applications a
    left join lateral (
      select s.outcome, s.revisit_on
        from public.volunteer_screenings s
       where s.application_id = a.id
       order by s.call_date desc, s.recorded_at desc
       limit 1
    ) latest on true
   where a.status = 'screened'
   order by a.status_changed_at;
$function$;

revoke all on function public.digest_screened_applications() from public, anon, authenticated;
grant execute on function public.digest_screened_applications() to service_role;

commit;

-- =============================================================================
-- 2026-09-26 — Application form: one chapter, registration's skills and
--              programs lists, new availability, no reference 1 chapter
-- =============================================================================
-- Run 2026-09-26, after the 2026-09-25 "Screening call form v2 …" entry (it
-- recreates my_volunteer_application, which that entry also recreates).
--
-- 1. Interest areas become the volunteer registration form's two lists
--    (lib/volunteers.ts): volunteer_interest_areas.kind 'skill' (SKILL_INTERESTS)
--    or 'program' (PROGRAM_INTERESTS minus "Retreats", which the separate
--    retreat question covers). Labels are the registration form's strings
--    exactly, so phase 4 can prefill registration by label. Still editable
--    in Setup. The five earlier areas are turned off (not deleted — no delete
--    policy, and past applications keep their wording).
--    Applications gain interest_other: the skills list's "Other", described,
--    as on the registration form. my_volunteer_application() returns it.
--
-- 2. Chapter is a single choice, still stored in chapters (one element):
--    Denver / CO Springs / Atlanta / Rome / 'No local chapter' (the same
--    sentinel profiles.chapter uses). No chapter lead's led_chapters holds
--    'No local chapter', so can_review_application_chapters lets only admins
--    see those — no access change needed.
--
-- 3. Availability: weekday_evenings, weekday_daytime, weekend_mornings,
--    weekend_afternoons_evenings, weekend_days (full weekend days),
--    multi_day_retreats. The constraint is replaced.
--
-- 4. ref1_chapter is no longer asked: nullable, its non-blank check dropped.
--
-- The four new dropdowns (how long attending, how often could help, years
-- fly fishing, how often fish now) store their wording in the existing text
-- columns — no schema change.
--
-- Existing applications (two, both test data): 'weeknights' -> weekday
-- evenings; chapter 'Virtual' -> 'No local chapter'; "Teaching fly fishing
-- on the water" -> "Fly fishing education / instruction". Everything else
-- stays as entered (older free-text answers, turned-off interest areas,
-- reference 1's chapter).
--
-- No new table, so no new grants: the existing grants on
-- volunteer_interest_areas and volunteer_applications cover the new columns.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Interest areas: two lists ---------------------------------------------------
alter table public.volunteer_interest_areas
  add column if not exists kind text not null default 'skill';
alter table public.volunteer_interest_areas
  drop constraint if exists volunteer_interest_areas_kind_check;
alter table public.volunteer_interest_areas
  add constraint volunteer_interest_areas_kind_check check (kind in ('skill', 'program'));

insert into public.volunteer_interest_areas (key, kind, label, sort_order) values
  ('fly_fishing_instruction', 'skill', 'Fly fishing education / instruction', 110),
  ('mental_health_programming', 'skill', 'Mental health programming / facilitation', 120),
  ('peer_mentoring', 'skill', 'Peer mentoring / support', 130),
  ('event_planning', 'skill', 'Event planning / hosting', 140),
  ('photography_videography', 'skill', 'Photography / videography', 150),
  ('fundraising', 'skill', 'Fundraising / donor outreach', 160),
  ('administrative_support', 'skill', 'Administrative support', 170),
  ('social_media', 'skill', 'Social media', 180),
  ('fish_a_longs', 'program', 'Fish A-Longs', 210),
  ('fly_tying_nights', 'program', 'Fly Tying Nights', 220),
  ('mens_nights', 'program', 'Men''s Nights', 230),
  ('social_events', 'program', 'Social Events', 240),
  ('community_engagement_events', 'program', 'Community Engagement Events', 250)
on conflict (key) do nothing;

-- Existing picks: the one that maps cleanly, before the old areas go off.
update public.volunteer_applications a
   set interest_area_ids = array(
         select distinct case when x = old.id then new.id else x end
           from unnest(a.interest_area_ids) as x
       )
  from public.volunteer_interest_areas old, public.volunteer_interest_areas new
 where old.key = 'teaching_on_water' and new.key = 'fly_fishing_instruction'
   and old.id = any(a.interest_area_ids);

update public.volunteer_interest_areas
   set active = false
 where key in ('chapter_events', 'teaching_on_water', 'lead_program', 'behind_the_scenes', 'outreach');

alter table public.volunteer_applications
  add column if not exists interest_other text;

-- ---- 2. One chapter -------------------------------------------------------------------
update public.volunteer_applications
   set chapters = array_replace(chapters, 'Virtual', 'No local chapter')
 where 'Virtual' = any(chapters);

-- ---- 3. Availability ------------------------------------------------------------------
-- The old constraint goes first: it would refuse the renamed value.
alter table public.volunteer_applications
  drop constraint if exists volunteer_applications_availability_check;

update public.volunteer_applications
   set availability = array_replace(availability, 'weeknights', 'weekday_evenings')
 where 'weeknights' = any(availability);

alter table public.volunteer_applications
  add constraint volunteer_applications_availability_check check (
    cardinality(availability) > 0
    and availability <@ array[
      'weekday_evenings', 'weekday_daytime', 'weekend_mornings',
      'weekend_afternoons_evenings', 'weekend_days', 'multi_day_retreats'
    ]
  );

-- ---- 4. Reference 1's chapter no longer asked -----------------------------------------
alter table public.volunteer_applications
  drop constraint if exists volunteer_applications_ref1_chapter_check;
alter table public.volunteer_applications
  alter column ref1_chapter drop not null;

-- ---- my_volunteer_application: + interest_other ---------------------------------------
-- The return type changes, so it's dropped and recreated.
drop function if exists public.my_volunteer_application(bigint);
create function public.my_volunteer_application(p_id bigint)
returns table (
  id bigint,
  status text,
  submitted_at timestamptz,
  full_name text,
  email text,
  phone text,
  chapters text[],
  how_connected text,
  how_long_attending text,
  why_volunteer text,
  hope_to_get text,
  mission_connection text,
  interest_area_ids bigint[],
  interest_other text,
  interested_in_retreats boolean,
  ack_retreat_commitment boolean,
  ack_stay_onsite boolean,
  ack_shared_rooms boolean,
  ack_weather boolean,
  years_fly_fishing text,
  fishing_frequency text,
  water_fished text,
  has_taught_or_guided boolean,
  taught_details text,
  beginner_comfort smallint,
  cert_first_aid_cpr boolean,
  cert_first_aid_cpr_expires date,
  cert_wfa_wfr boolean,
  cert_ffi_casting boolean,
  cert_guide_license boolean,
  cert_other text,
  availability text[],
  frequency text,
  ref1_name text,
  ref1_email text,
  ref1_phone text,
  ref1_how_know text,
  ref1_chapter text,
  ref2_name text,
  ref2_email text,
  ref2_phone text,
  ref2_relationship text,
  ref2_known_for text,
  anything_else text
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.status, a.submitted_at, a.full_name, a.email, a.phone, a.chapters,
         a.how_connected, a.how_long_attending, a.why_volunteer, a.hope_to_get,
         a.mission_connection, a.interest_area_ids, a.interest_other, a.interested_in_retreats,
         a.ack_retreat_commitment, a.ack_stay_onsite, a.ack_shared_rooms, a.ack_weather,
         a.years_fly_fishing, a.fishing_frequency, a.water_fished, a.has_taught_or_guided,
         a.taught_details, a.beginner_comfort, a.cert_first_aid_cpr, a.cert_first_aid_cpr_expires,
         a.cert_wfa_wfr, a.cert_ffi_casting, a.cert_guide_license, a.cert_other,
         a.availability, a.frequency,
         a.ref1_name, a.ref1_email, a.ref1_phone, a.ref1_how_know, a.ref1_chapter,
         a.ref2_name, a.ref2_email, a.ref2_phone, a.ref2_relationship, a.ref2_known_for,
         a.anything_else
    from public.volunteer_applications a
   where a.id = p_id and a.user_id = auth.uid();
$function$;

revoke all on function public.my_volunteer_application(bigint) from public, anon;
grant execute on function public.my_volunteer_application(bigint) to authenticated;

commit;

-- =============================================================================
-- 2026-09-26 — Volunteer roster import, portal invites, general volunteer notes
-- =============================================================================
-- Backs the "Import volunteers" screen (/protected/admin/volunteers/import)
-- and the account-state column + "Send portal invite" on the Volunteers list.
--
-- An imported volunteer still has an auth user — volunteers.user_id
-- references auth.users, so a volunteer record can't exist without one. The
-- import creates it with no password, unconfirmed, and sends nothing
-- (auth.admin.createUser never emails). "No account" in the app means "has
-- never signed in": auth.users.last_sign_in_at is null. Until they accept a
-- portal invite they can't sign in, so they can't sign up for events, sign a
-- waiver, fill in the health form or register themselves. Admins can still
-- approve roles, add them to rosters, and they count for the reference-1
-- check.
--
-- 1. volunteers.joined_on: "date joined" from the roster. Not approved_at,
--    which is rewritten every time status is set back to Approved.
--
-- 2. volunteer_notes: general operational notes, one row per volunteer.
--    Separate from volunteer_screening_notes (screening-only, unchanged).
--    A table rather than a volunteers column because chapter leads read these
--    for volunteers whose home chapter (profiles.chapter) they lead, and
--    chapter leads can't — and shouldn't — read volunteers rows (status,
--    is_18_plus, health_history_outstanding). Admins read and write; chapter
--    leads read only. No delete policy or grant: clearing the notes saves an
--    empty string.
--
-- 3. complete_volunteer_registration accepts an APPROVED volunteer (a
--    backfilled or imported one, invited to the portal afterwards) and keeps
--    them approved. Previously it only accepted invited/registered and raised
--    "No volunteer invitation found for this account" at the very end of the
--    form. Otherwise identical to the 2026-09-23 version — KEEP IN SYNC with
--    submitVolunteerRegistrationAction.
--
-- 4. refresh_ref1_matches(): re-computes volunteer_applications.
--    ref1_matched_volunteer for applications still in progress (not approved,
--    declined or withdrawn), with the same rule as the before-insert trigger.
--    Called at the end of each import. Admin-only. Returns rows changed.
--
-- 5. admin_volunteer_account_states(uuid[]): each user's last_sign_in_at from
--    auth.users, for the list's account-state column and the invite action.
--    Admin-only.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Date joined -------------------------------------------------------------------
alter table public.volunteers
  add column if not exists joined_on date;

-- ---- 2. General volunteer notes -------------------------------------------------------
create table if not exists public.volunteer_notes (
  volunteer_id uuid primary key references public.volunteers(user_id) on delete cascade,
  notes text not null default '',
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

-- Admin, or a chapter lead for the volunteer's home chapter
-- (can_manage_chapter is true for any admin). SECURITY DEFINER so the
-- profile lookup isn't itself filtered by the caller's profiles RLS.
create or replace function public.can_read_volunteer_notes(p_volunteer_id uuid)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select public.can_manage_chapter(p.chapter) from public.profiles p where p.id = p_volunteer_id),
    false
  ) or public.is_admin();
$function$;

revoke all on function public.can_read_volunteer_notes(uuid) from public, anon;
grant execute on function public.can_read_volunteer_notes(uuid) to authenticated;

alter table public.volunteer_notes enable row level security;

drop policy if exists volunteer_notes_select on public.volunteer_notes;
create policy volunteer_notes_select on public.volunteer_notes
  for select to authenticated
  using (public.can_read_volunteer_notes(volunteer_id));

drop policy if exists volunteer_notes_insert_admin on public.volunteer_notes;
create policy volunteer_notes_insert_admin on public.volunteer_notes
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists volunteer_notes_update_admin on public.volunteer_notes;
create policy volunteer_notes_update_admin on public.volunteer_notes
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.volunteer_notes from anon;
revoke all on public.volunteer_notes from authenticated;
grant select, insert, update on public.volunteer_notes to authenticated;
grant all on public.volunteer_notes to service_role;

-- ---- 3. Registration accepts an approved volunteer ------------------------------------
create or replace function public.complete_volunteer_registration(p_is_18_plus boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  p public.profiles%rowtype;
  blank constant text := '';
  v_state text;
  v_zone text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;
  if not p_is_18_plus then
    raise exception 'Must confirm 18 years of age or older';
  end if;

  select * into p from public.profiles where id = v_uid;
  if not found
     or coalesce(btrim(p.first_name), blank) = blank
     or coalesce(btrim(p.last_name), blank) = blank
     or coalesce(btrim(p.phone), blank) = blank
     or coalesce(btrim(p.email), blank) = blank
     or coalesce(btrim(p.address_line1), blank) = blank
     or coalesce(btrim(p.city), blank) = blank
     or coalesce(btrim(p.state), blank) = blank
     or coalesce(btrim(p.postal_code), blank) = blank
     or coalesce(btrim(p.emergency_contact), blank) = blank
     or coalesce(btrim(p.emergency_phone), blank) = blank
     or coalesce(btrim(p.tshirt_size), blank) = blank
     or coalesce(btrim(p.favorite_snack), blank) = blank
     or coalesce(btrim(p.favorite_na_beverage), blank) = blank then
    raise exception 'Complete every required registration answer first';
  end if;

  if p.chapter not in ('Atlanta', 'CO Springs', 'Denver', 'Rome', 'No local chapter') then
    raise exception 'Choose a home chapter';
  end if;
  v_state := public.event_waiver_state(null, p.chapter);
  v_zone := case when v_state = 'GA' then 'America/New_York' else 'America/Denver' end;
  if not public.has_signed_active_waiver(
       v_uid, v_state, extract(year from (now() at time zone v_zone))::int, 'volunteer'
     ) then
    raise exception 'Sign the volunteer waiver first';
  end if;

  -- An approved volunteer stays approved; invited/registered become registered.
  update public.volunteers
     set status = case when status = 'approved' then 'approved' else 'registered' end,
         registered_at = coalesce(registered_at, now()),
         is_18_plus = true,
         health_history_outstanding = true,
         updated_at = now()
   where user_id = v_uid
     and status in ('invited', 'registered', 'approved');

  if not found then
    raise exception 'No volunteer invitation found for this account';
  end if;
end $function$;

revoke all on function public.complete_volunteer_registration(boolean) from public, anon;
grant execute on function public.complete_volunteer_registration(boolean) to authenticated;

-- ---- 4. Re-check reference 1 against the (now imported) roster ------------------------
-- Same rule as volunteer_applications_before_insert.
create or replace function public.refresh_ref1_matches()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;

  update public.volunteer_applications a
     set ref1_matched_volunteer = m.matched
    from (
      select a2.id,
             exists (
               select 1 from public.volunteers v
                 join public.profiles p on p.id = v.user_id
                where v.status = 'approved' and lower(p.email) = lower(btrim(a2.ref1_email))
             ) as matched
        from public.volunteer_applications a2
       where a2.status not in ('approved', 'declined', 'withdrawn')
    ) m
   where a.id = m.id
     and a.ref1_matched_volunteer is distinct from m.matched;

  get diagnostics v_count = row_count;
  return v_count;
end $function$;

revoke all on function public.refresh_ref1_matches() from public, anon;
grant execute on function public.refresh_ref1_matches() to authenticated;

-- ---- 5. Account state for the Volunteers list ----------------------------------------
create or replace function public.admin_volunteer_account_states(p_user_ids uuid[])
returns table (user_id uuid, last_sign_in_at timestamptz)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  return query
    select u.id, u.last_sign_in_at
      from auth.users u
     where u.id = any(p_user_ids);
end $function$;

revoke all on function public.admin_volunteer_account_states(uuid[]) from public, anon;
grant execute on function public.admin_volunteer_account_states(uuid[]) to authenticated;

commit;

-- =============================================================================
-- 2026-09-28 — Event slugs follow the date
-- =============================================================================
-- A generated slug carries the event's local date ("knot-just-fly-tying-
-- oct-5-cb72"). Until now a slug never changed on its own, so a rescheduled
-- event kept saying "oct-5". Now, when an event moves to a different local
-- day, events_slug_guard swaps the date in its slug for the new one:
--
--   knot-just-fly-tying-oct-5-cb72  ->  knot-just-fly-tying-oct-12-cb72
--
-- The old slug goes into event_slug_aliases, as it already does when an admin
-- edits the link, so /events/knot-just-fly-tying-oct-5-cb72 (a flyer, a QR
-- code, an email) keeps redirecting to the new one.
--
-- What changes and what doesn't:
--   * Only the date part is replaced. The title part and the 4-character
--     suffix stay, so moving the event back to its original day gives back
--     exactly its original slug (the trigger already treats taking back one
--     of its own old slugs as "current again, not an alias").
--   * Only slugs in the generated shape "...-<mon>-<day>-<4 chars>" are
--     re-dated. A link an admin typed by hand ("spring-retreat") is left
--     alone.
--   * Only a change of local DAY counts. A new start time on the same day, or
--     a time zone change that keeps the same local date, changes nothing.
--   * If an admin changes the link by hand in the same save as the date,
--     their link wins.
--   * A rename doesn't touch the slug, same as before.
--   * If the re-dated slug is taken by another event (or another event's old
--     slug), it gets a fresh suffix.
--   * Every path that moves an event goes through the trigger: the edit form,
--     "this and later occurrences" series edits, anything added later.
--
-- No new tables, so no new grants.
--
-- STEP 1 is the change. STEP 2 (optional) fixes upcoming events that were
-- already rescheduled before this and still carry their old date. Run the
-- STEP 2 preview first and check what it lists.

-- ---- STEP 1 -----------------------------------------------------------------

begin;

-- "oct-5": the date part of a generated slug, in the event's own time zone.
-- Same format as generate_event_slug.
create or replace function public.event_slug_date(p_starts_at timestamptz, p_timezone text)
returns text
language sql
stable
set search_path to 'public'
as $function$
  select lower(to_char(p_starts_at at time zone coalesce(p_timezone, 'America/Denver'), 'Mon-FMDD'));
$function$;

-- The slug with its date replaced by the event's current one, or the slug
-- unchanged when it isn't in the generated shape (a hand-typed link) or the
-- result would be too long.
create or replace function public.redate_event_slug(
  p_slug text,
  p_event_id bigint,
  p_starts_at timestamptz,
  p_timezone text
)
returns text
language plpgsql
volatile
security definer
set search_path to 'public'
as $function$
declare
  v_shape constant text :=
    '(^|-)(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)-([1-9]|[12][0-9]|3[01])-([a-z0-9]{4})$';
  v_match text[] := regexp_match(p_slug, v_shape);
  v_prefix text;
  v_date text := public.event_slug_date(p_starts_at, p_timezone);
  v_candidate text;
begin
  if v_match is null then
    return p_slug;
  end if;
  v_prefix := nullif(regexp_replace(p_slug, v_shape, ''), '');
  v_candidate := concat_ws('-', v_prefix, v_date, v_match[4]);
  while exists (select 1 from public.events where slug = v_candidate and id <> p_event_id)
     or exists (select 1 from public.event_slug_aliases where slug = v_candidate and event_id <> p_event_id)
  loop
    v_candidate := concat_ws(
      '-',
      v_prefix,
      v_date,
      chr(97 + floor(random() * 26)::int) || substr(md5(random()::text || clock_timestamp()::text), 1, 3)
    );
  end loop;
  if length(v_candidate) > 80 then
    return p_slug;
  end if;
  return v_candidate;
end $function$;

-- Same as the 2026-09-23 version, plus the re-dating on UPDATE.
create or replace function public.events_slug_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    if new.slug is null or btrim(new.slug) = '' then
      new.slug := public.generate_event_slug(new.name, new.starts_at, new.timezone);
    end if;
  else
    if new.slug is null or btrim(new.slug) = '' then
      new.slug := old.slug;
    end if;
    -- Moved to another local day, and the link wasn't changed by hand in the
    -- same update: move the date in the link too.
    if new.slug = old.slug
       and public.event_slug_date(new.starts_at, new.timezone)
           is distinct from public.event_slug_date(old.starts_at, old.timezone) then
      new.slug := public.redate_event_slug(old.slug, new.id, new.starts_at, new.timezone);
    end if;
  end if;

  if tg_op = 'UPDATE' and new.slug is not distinct from old.slug then
    return new;
  end if;

  if exists (
    select 1 from public.event_slug_aliases
     where slug = new.slug and event_id is distinct from new.id
  ) then
    raise exception 'That link was used by another event' using errcode = '23505';
  end if;

  if tg_op = 'UPDATE' then
    -- Taking back one of its own old slugs: it's current again, not an alias.
    delete from public.event_slug_aliases where slug = new.slug and event_id = new.id;
    if old.slug is not null then
      insert into public.event_slug_aliases (slug, event_id)
      values (old.slug, new.id)
      on conflict (slug) do nothing;
    end if;
  end if;
  return new;
end $function$;

-- Now also fires when the date or time zone is written.
drop trigger if exists events_slug_guard on public.events;
create trigger events_slug_guard
  before insert or update of slug, starts_at, timezone on public.events
  for each row execute function public.events_slug_guard();

revoke all on function public.event_slug_date(timestamptz, text) from public, anon, authenticated;
revoke all on function public.redate_event_slug(text, bigint, timestamptz, text) from public, anon, authenticated;
revoke all on function public.events_slug_guard() from public, anon, authenticated;
grant execute on function public.event_slug_date(timestamptz, text) to service_role;
grant execute on function public.redate_event_slug(text, bigint, timestamptz, text) to service_role;

commit;

-- ---- STEP 2 (optional): upcoming events whose slug has an old date -----------
-- Preview. Lists upcoming events whose generated slug names a different day
-- from the one they're on now, and the slug each would get:

select id,
       name,
       (starts_at at time zone timezone)::date as local_date,
       slug as current_slug,
       public.redate_event_slug(slug, id, starts_at, timezone) as new_slug
  from public.events
 where starts_at >= now()
   and slug ~ '(^|-)(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)-([1-9]|[12][0-9]|3[01])-[a-z0-9]{4}$'
   and slug !~ ('(^|-)' || public.event_slug_date(starts_at, timezone) || '-[a-z0-9]{4}$')
 order by starts_at;

-- Then, to re-date them (each old slug becomes a redirecting alias), remove
-- the leading "-- " from these lines and run them:

-- update public.events
--    set slug = public.redate_event_slug(slug, id, starts_at, timezone)
--  where starts_at >= now()
--    and slug ~ '(^|-)(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)-([1-9]|[12][0-9]|3[01])-[a-z0-9]{4}$'
--    and slug !~ ('(^|-)' || public.event_slug_date(starts_at, timezone) || '-[a-z0-9]{4}$');

-- =============================================================================
-- 2026-09-28 — Volunteer applications, phase 3: reference checks
-- =============================================================================
-- After a screening call lands on "Move forward to references", a reviewer
-- (an admin, or a chapter lead for the application's chapter) sends both
-- references a request. Each gets a tokenised link to a short public form —
-- no login. The application goes Screened -> References out, and to
-- References in once both have answered; an admin then marks them reviewed
-- (the step before approval, phase 4).
--
-- Reminders: weekly, up to three, on a fixed schedule counted from when that
-- reference's request went out (days 7, 14, 21, Denver dates). A week after
-- the third (day 28) with still no answer, the reference is flagged "gave up"
-- — the admin chases the applicant for a replacement. "Replace this
-- reference" retires it and starts a fresh request and schedule for the new
-- person. "Send a reminder now" doesn't count toward the three or move the
-- schedule. The job runs daily inside the admin-digest cron.
--
-- 1. volunteer_reference_requests: one row per request sent, answers on the
--    same row once received. A replaced request is kept (replaced_at set) for
--    the record; at most one live request per (application, reference slot).
--    Reviewers (can_review_application) can read every column: the answers
--    are for anyone who can see the application, not screening-flag
--    material. Nobody but the service role writes.
--
-- 2. volunteer_reference_tokens: the link token for each live request, in a
--    table of its own that ONLY the service role can read. Tokens never
--    reach a reviewer's browser — otherwise a chapter lead could open a
--    link and answer as the reference. They're minted and emailed by the
--    server, and deleted when a request is replaced or its application
--    closes. On submission the token is kept but marked used, so revisiting
--    the link shows "thanks, already received" and nothing else.
--
-- 3. ANON CAN REACH NOTHING NEW. The reference form is for logged-out
--    visitors, but it's served and submitted by the app's server with the
--    service role, after checking the token (reference_form_lookup /
--    reference_form_submit below, both service-role only). Anon gets no
--    grant on either table and no execute on any function here, so the
--    public API key can't read or write a reference, or even probe tokens.
--    What a token holder sees is the applicant's name and their own name,
--    nothing else about the applicant.
--
-- 4. Sending checks, in the database: status Screened AND the latest
--    screening call's outcome is "Move forward to references" (not a pause,
--    not a recommended decline). can_send_reference_requests answers that
--    for the review screen without revealing the outcome itself — it only
--    says whether Send applies.
--
-- 5. A replacement for reference 1 must be a current FTGF volunteer
--    (approved, matched by email — the same rule as on the application).
--    refresh_ref1_matches now checks the current reference 1 (a replacement,
--    if any) rather than the one on the original application.
--
-- 6. volunteer_applications gets references_reviewed_at / _by (admin's
--    "Mark references reviewed"); status stays References in until phase 4.
--
-- Nothing here satisfies the practical instruction check: reference answers
-- are stored only in these tables, and nothing reads them for that.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Requests and answers -----------------------------------------------------

create table if not exists public.volunteer_reference_requests (
  id bigserial primary key,
  application_id bigint not null references public.volunteer_applications(id) on delete cascade,
  -- 1 = the current-volunteer reference, 2 = anyone.
  slot smallint not null check (slot in (1, 2)),
  name text not null check (btrim(name) <> ''),
  email text not null check (btrim(email) <> ''),
  -- How the applicant said they know them (application), or what the admin
  -- entered for a replacement. Optional for a replacement.
  relationship text,
  -- Slot 1: an approved volunteer's email when requested.
  matched_volunteer boolean not null default false,

  requested_at timestamptz not null default now(),
  requested_by uuid references auth.users(id) on delete set null,
  -- Automatic weekly reminders sent (0–3) and when the last went.
  reminders_sent smallint not null default 0 check (reminders_sent between 0 and 3),
  last_reminder_at timestamptz,
  -- "Send a reminder now" — counted separately, never toward the three.
  manual_reminders_sent integer not null default 0,
  last_manual_reminder_at timestamptz,
  -- A week after the third reminder with no answer: needs a replacement.
  gave_up_at timestamptz,
  replaced_at timestamptz,
  replaced_by uuid references auth.users(id) on delete set null,

  -- The answers.
  submitted_at timestamptz,
  answer_name text,
  answer_how_know text,
  answer_known_for text,
  -- Slot 1 only.
  answer_chapter text,
  answer_seen_at_events text,
  rating_hard_time smallint check (rating_hard_time between 1 and 5),
  rating_reliable smallint check (rating_reliable between 1 and 5),
  rating_judgment smallint check (rating_judgment between 1 and 5),
  answer_gives_pause text,
  answer_recommend text check (answer_recommend in ('yes', 'yes_with_reservations', 'no')),
  answer_anything_else text,
  answer_not_immediate_family boolean,
  -- Slot 1, retreat applicants only. Reference signal — never a practical check.
  fished_with text check (fished_with in ('yes', 'no', 'briefly')),
  fishing_ability text check (fishing_ability in ('beginner', 'competent', 'strong', 'expert')),
  answer_seen_teaching text,
  comfortable_two_participants text check (comfortable_two_participants in ('yes', 'not_sure', 'no')),
  comfortable_two_participants_why text,

  constraint volunteer_reference_requests_answered check (
    submitted_at is null or (
      btrim(coalesce(answer_name, '')) <> ''
      and btrim(coalesce(answer_how_know, '')) <> ''
      and btrim(coalesce(answer_known_for, '')) <> ''
      and rating_hard_time is not null and rating_reliable is not null and rating_judgment is not null
      and answer_recommend is not null
      and answer_not_immediate_family is true
    )
  ),
  constraint volunteer_reference_requests_fishing check (
    (fished_with is null or slot = 1)
    and (coalesce(fished_with in ('yes', 'briefly'), false) or (fishing_ability is null and answer_seen_teaching is null
         and comfortable_two_participants is null and comfortable_two_participants_why is null))
  )
);

-- One live request per reference slot.
create unique index if not exists volunteer_reference_requests_live
  on public.volunteer_reference_requests (application_id, slot)
  where replaced_at is null;
create index if not exists volunteer_reference_requests_app_idx
  on public.volunteer_reference_requests (application_id);

alter table public.volunteer_reference_requests enable row level security;

drop policy if exists volunteer_reference_requests_select_reviewer on public.volunteer_reference_requests;
create policy volunteer_reference_requests_select_reviewer on public.volunteer_reference_requests
  for select to authenticated
  using (public.can_review_application(application_id));
-- No insert/update/delete policies: written only by the service role
-- (server actions, after checking the caller, and the functions below).

revoke all on public.volunteer_reference_requests from anon;
revoke all on public.volunteer_reference_requests from authenticated;
grant select on public.volunteer_reference_requests to authenticated;
grant all on public.volunteer_reference_requests to service_role;
revoke all on sequence public.volunteer_reference_requests_id_seq from anon, authenticated;
grant usage, select on sequence public.volunteer_reference_requests_id_seq to service_role;

-- ---- 2. Link tokens (service role only) ------------------------------------------

create table if not exists public.volunteer_reference_tokens (
  token text primary key check (length(token) >= 40),
  request_id bigint not null unique references public.volunteer_reference_requests(id) on delete cascade,
  created_at timestamptz not null default now(),
  -- Set on submission: the link then only says "already received".
  used_at timestamptz
);

-- RLS on with no policies, and no grants below service_role: nobody else
-- can see that a token exists.
alter table public.volunteer_reference_tokens enable row level security;
revoke all on public.volunteer_reference_tokens from anon;
revoke all on public.volunteer_reference_tokens from authenticated;
grant all on public.volunteer_reference_tokens to service_role;

-- 64 hex characters from two random UUIDs (gen_random_uuid is built in and
-- uses a strong random source): about 244 random bits.
create or replace function public.new_reference_token()
returns text
language sql
volatile
set search_path to 'public'
as $function$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
$function$;

-- ---- 3. Application columns and history actions ---------------------------------

alter table public.volunteer_applications
  add column if not exists references_reviewed_at timestamptz,
  add column if not exists references_reviewed_by uuid references auth.users(id) on delete set null;

alter table public.volunteer_application_events drop constraint if exists volunteer_application_events_action_check;
alter table public.volunteer_application_events
  add constraint volunteer_application_events_action_check check (action in (
    'submitted', 'attendance_reached', 'invited_to_schedule', 'asked_to_attend_more',
    'screening_recorded', 'screened', 'declined', 'reapplication_allowed', 'withdrawn',
    'references_requested', 'reference_replaced', 'reference_reminder_sent',
    'reference_received', 'references_received', 'references_reviewed'
  ));

-- An approved volunteer's email? The application's rule for reference 1.
create or replace function public.is_current_volunteer_email(p_email text)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select exists (
    select 1 from public.volunteers v
      join public.profiles p on p.id = v.user_id
     where v.status = 'approved' and lower(p.email) = lower(btrim(p_email))
  );
$function$;

-- The latest screening call's outcome is "Move forward to references".
create or replace function public.latest_screening_advances(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce((
    select s.outcome = 'advance'
      from public.volunteer_screenings s
     where s.application_id = p_application_id
     order by s.call_date desc, s.recorded_at desc
     limit 1
  ), false);
$function$;

-- For the review screen: may the caller send reference requests now? Only
-- "yes"/"no" — never the screening outcome behind it.
create or replace function public.can_send_reference_requests(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_review_application(p_application_id)
     and exists (
       select 1 from public.volunteer_applications a
        where a.id = p_application_id and a.status = 'screened'
     )
     and public.latest_screening_advances(p_application_id)
     and not exists (
       select 1 from public.volunteer_reference_requests r
        where r.application_id = p_application_id and r.replaced_at is null
     );
$function$;

-- ---- 4. Sending, replacing, submitting (service role only) ---------------------
-- The caller (a server action) has already checked the signed-in user may act
-- on the application; these re-check the application's state and pass the
-- user through as p_actor for the record.

-- Both requests, their tokens, Screened -> References out. Returns what the
-- server needs to email them.
create or replace function public.reference_requests_send(p_application_id bigint, p_actor uuid)
returns table (request_id bigint, slot smallint, name text, email text, token text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_app public.volunteer_applications%rowtype;
  v_id1 bigint;
  v_id2 bigint;
begin
  select * into v_app from public.volunteer_applications where id = p_application_id for update;
  if not found then
    raise exception 'Application not found';
  end if;
  if v_app.status <> 'screened' or not public.latest_screening_advances(p_application_id) then
    raise exception 'References can be sent once the latest screening call moves this application forward to references'
      using errcode = 'P0001';
  end if;
  if exists (select 1 from public.volunteer_reference_requests r
              where r.application_id = p_application_id and r.replaced_at is null) then
    raise exception 'Reference requests have already been sent' using errcode = 'P0001';
  end if;

  insert into public.volunteer_reference_requests
    (application_id, slot, name, email, relationship, matched_volunteer, requested_by)
  values (p_application_id, 1, btrim(v_app.ref1_name), lower(btrim(v_app.ref1_email)),
          nullif(btrim(v_app.ref1_how_know), ''), v_app.ref1_matched_volunteer, p_actor)
  returning id into v_id1;
  insert into public.volunteer_reference_requests
    (application_id, slot, name, email, relationship, requested_by)
  values (p_application_id, 2, btrim(v_app.ref2_name), lower(btrim(v_app.ref2_email)),
          -- "Friend · 10 years": relationship and how long, as they gave them.
          nullif(concat_ws(' · ', nullif(btrim(v_app.ref2_relationship), ''), nullif(btrim(v_app.ref2_known_for), '')), ''),
          p_actor)
  returning id into v_id2;

  insert into public.volunteer_reference_tokens (token, request_id)
  values (public.new_reference_token(), v_id1), (public.new_reference_token(), v_id2);

  update public.volunteer_applications
     set status = 'references_out', status_changed_at = now()
   where id = p_application_id;
  insert into public.volunteer_application_events (application_id, action, from_status, to_status, actor)
  values (p_application_id, 'references_requested', 'screened', 'references_out', p_actor);

  return query
    select r.id, r.slot, r.name, r.email, t.token
      from public.volunteer_reference_requests r
      join public.volunteer_reference_tokens t on t.request_id = r.id
     where r.id in (v_id1, v_id2)
     order by r.slot;
end $function$;

-- Retire one unanswered request and start a fresh one (new token, new
-- schedule) for someone else in the same slot.
create or replace function public.reference_request_replace(
  p_request_id bigint,
  p_name text,
  p_email text,
  p_relationship text,
  p_actor uuid
)
returns table (request_id bigint, slot smallint, name text, email text, token text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old public.volunteer_reference_requests%rowtype;
  v_app public.volunteer_applications%rowtype;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_matched boolean;
  v_new bigint;
begin
  select * into v_old from public.volunteer_reference_requests where id = p_request_id for update;
  if not found or v_old.replaced_at is not null then
    raise exception 'That reference request isn''t current' using errcode = 'P0001';
  end if;
  if v_old.submitted_at is not null then
    raise exception 'That reference has already answered' using errcode = 'P0001';
  end if;
  select * into v_app from public.volunteer_applications where id = v_old.application_id for update;
  if v_app.status <> 'references_out' then
    raise exception 'References can only be replaced while they''re out' using errcode = 'P0001';
  end if;
  if btrim(coalesce(p_name, '')) = '' or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Give the new reference''s name and a valid email' using errcode = 'P0001';
  end if;
  if v_email = lower(btrim(v_app.email))
     or v_email = lower((select p.email from public.profiles p where p.id = v_app.user_id)) then
    raise exception 'A reference can''t be the applicant' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.volunteer_reference_requests r
              where r.application_id = v_old.application_id and r.replaced_at is null
                and r.id <> v_old.id and r.email = v_email) then
    raise exception 'That''s already their other reference' using errcode = 'P0001';
  end if;
  v_matched := public.is_current_volunteer_email(v_email);
  if v_old.slot = 1 and not v_matched then
    raise exception 'Reference 1 must be a current FTGF volunteer — that email doesn''t match an approved volunteer'
      using errcode = 'P0001';
  end if;

  update public.volunteer_reference_requests
     set replaced_at = now(), replaced_by = p_actor
   where id = v_old.id;
  delete from public.volunteer_reference_tokens t where t.request_id = v_old.id;

  insert into public.volunteer_reference_requests
    (application_id, slot, name, email, relationship, matched_volunteer, requested_by)
  values (v_old.application_id, v_old.slot, btrim(p_name), v_email,
          nullif(btrim(coalesce(p_relationship, '')), ''), v_old.slot = 1 and v_matched, p_actor)
  returning id into v_new;
  insert into public.volunteer_reference_tokens (token, request_id) values (public.new_reference_token(), v_new);

  if v_old.slot = 1 then
    update public.volunteer_applications set ref1_matched_volunteer = true where id = v_old.application_id;
  end if;
  insert into public.volunteer_application_events (application_id, action, note, actor)
  values (v_old.application_id, 'reference_replaced',
          format('Reference %s: %s replaced by %s', v_old.slot, v_old.name, btrim(p_name)), p_actor);

  return query
    select r.id, r.slot, r.name, r.email, t.token
      from public.volunteer_reference_requests r
      join public.volunteer_reference_tokens t on t.request_id = r.id
     where r.id = v_new;
end $function$;

-- What the public form may know about a token. 'open' comes with the two
-- names and which questions apply; every other state comes with nothing.
create or replace function public.reference_form_lookup(p_token text)
returns table (
  state text,
  applicant_name text,
  reference_name text,
  slot smallint,
  fishing_questions boolean,
  requested_at timestamptz
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_tok public.volunteer_reference_tokens%rowtype;
  v_req public.volunteer_reference_requests%rowtype;
  v_app public.volunteer_applications%rowtype;
begin
  select * into v_tok from public.volunteer_reference_tokens where token = p_token;
  if not found then
    return query select 'not_found'::text, null::text, null::text, null::smallint, null::boolean, null::timestamptz;
    return;
  end if;
  if v_tok.used_at is not null then
    return query select 'submitted'::text, null::text, null::text, null::smallint, null::boolean, null::timestamptz;
    return;
  end if;
  select * into v_req from public.volunteer_reference_requests where id = v_tok.request_id;
  select * into v_app from public.volunteer_applications where id = v_req.application_id;
  if v_req.replaced_at is not null or v_app.status <> 'references_out' then
    return query select 'closed'::text, null::text, null::text, null::smallint, null::boolean, null::timestamptz;
    return;
  end if;
  return query select 'open'::text, v_app.full_name, v_req.name, v_req.slot,
                      v_req.slot = 1 and v_app.interested_in_retreats, v_req.requested_at;
end $function$;

-- Save a reference's answers: once, through a live token, while the
-- application is waiting on references. The last of the two moves it to
-- References in. Fields that don't apply to this reference are dropped
-- whatever was sent. Returns 'submitted', or the lookup's state when it
-- can't be saved.
create or replace function public.reference_form_submit(p_token text, p_answers jsonb)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_tok public.volunteer_reference_tokens%rowtype;
  v_req public.volunteer_reference_requests%rowtype;
  v_app public.volunteer_applications%rowtype;
  v_fishing boolean;
  v_fished text;
  v_fished_yes boolean;
  v_other_done boolean;
begin
  select * into v_tok from public.volunteer_reference_tokens where token = p_token for update;
  if not found then
    return 'not_found';
  end if;
  if v_tok.used_at is not null then
    return 'submitted_already';
  end if;
  select * into v_req from public.volunteer_reference_requests where id = v_tok.request_id for update;
  select * into v_app from public.volunteer_applications where id = v_req.application_id for update;
  if v_req.replaced_at is not null or v_req.submitted_at is not null or v_app.status <> 'references_out' then
    return 'closed';
  end if;

  v_fishing := v_req.slot = 1 and v_app.interested_in_retreats;
  v_fished := case when v_fishing then nullif(p_answers->>'fished_with', '') end;
  v_fished_yes := v_fished in ('yes', 'briefly');

  update public.volunteer_reference_requests
     set submitted_at = now(),
         answer_name = nullif(btrim(p_answers->>'name'), ''),
         answer_how_know = nullif(btrim(p_answers->>'how_know'), ''),
         answer_known_for = nullif(btrim(p_answers->>'known_for'), ''),
         answer_chapter = case when v_req.slot = 1 then nullif(btrim(p_answers->>'chapter'), '') end,
         answer_seen_at_events = case when v_req.slot = 1 then nullif(btrim(p_answers->>'seen_at_events'), '') end,
         rating_hard_time = (p_answers->>'rating_hard_time')::smallint,
         rating_reliable = (p_answers->>'rating_reliable')::smallint,
         rating_judgment = (p_answers->>'rating_judgment')::smallint,
         answer_gives_pause = nullif(btrim(p_answers->>'gives_pause'), ''),
         answer_recommend = nullif(p_answers->>'recommend', ''),
         answer_anything_else = nullif(btrim(p_answers->>'anything_else'), ''),
         answer_not_immediate_family = (p_answers->>'not_immediate_family')::boolean,
         fished_with = v_fished,
         fishing_ability = case when v_fished_yes then nullif(p_answers->>'fishing_ability', '') end,
         answer_seen_teaching = case when v_fished_yes then nullif(btrim(p_answers->>'seen_teaching'), '') end,
         comfortable_two_participants = case when v_fished_yes then nullif(p_answers->>'comfortable_two_participants', '') end,
         comfortable_two_participants_why = case when v_fished_yes then nullif(btrim(p_answers->>'comfortable_two_participants_why'), '') end
   where id = v_req.id;

  update public.volunteer_reference_tokens set used_at = now() where token = p_token;

  insert into public.volunteer_application_events (application_id, action, note)
  values (v_app.id, 'reference_received', format('Reference %s: %s', v_req.slot, v_req.name));

  select exists (
    select 1 from public.volunteer_reference_requests r
     where r.application_id = v_app.id and r.replaced_at is null and r.slot <> v_req.slot
       and r.submitted_at is not null
  ) into v_other_done;
  if v_other_done then
    update public.volunteer_applications
       set status = 'references_in', status_changed_at = now()
     where id = v_app.id;
    insert into public.volunteer_application_events (application_id, action, from_status, to_status)
    values (v_app.id, 'references_received', 'references_out', 'references_in');
  end if;
  return 'submitted';
end $function$;

-- ---- 5. Marking reviewed (admins, from the review screen) ------------------------

create or replace function public.references_mark_reviewed(p_application_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_app public.volunteer_applications%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can mark references reviewed' using errcode = '42501';
  end if;
  select * into v_app from public.volunteer_applications where id = p_application_id for update;
  if not found then
    raise exception 'Application not found';
  end if;
  if v_app.status <> 'references_in' then
    raise exception 'Both references need to be in first' using errcode = 'P0001';
  end if;
  if v_app.references_reviewed_at is not null then
    return;
  end if;
  update public.volunteer_applications
     set references_reviewed_at = now(), references_reviewed_by = auth.uid()
   where id = p_application_id;
  insert into public.volunteer_application_events (application_id, action, actor)
  values (p_application_id, 'references_reviewed', auth.uid());
end $function$;

-- ---- 6. A closed application's links stop working --------------------------------

create or replace function public.volunteer_applications_close_reference_links()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.status in ('approved', 'declined', 'withdrawn') and old.status is distinct from new.status then
    delete from public.volunteer_reference_tokens t
     using public.volunteer_reference_requests r
     where t.request_id = r.id and r.application_id = new.id and t.used_at is null;
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_applications_close_reference_links on public.volunteer_applications;
create trigger volunteer_applications_close_reference_links
  after update of status on public.volunteer_applications
  for each row execute function public.volunteer_applications_close_reference_links();

-- ---- 7. Reference 1 matching follows a replacement --------------------------------
-- Same as the 2026-09-26 version, but against the current reference 1: a
-- live replacement request's email if there is one, else the application's.
create or replace function public.refresh_ref1_matches()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;

  update public.volunteer_applications a
     set ref1_matched_volunteer = m.matched
    from (
      select a2.id,
             public.is_current_volunteer_email(coalesce(
               (select r.email from public.volunteer_reference_requests r
                 where r.application_id = a2.id and r.slot = 1 and r.replaced_at is null),
               a2.ref1_email
             )) as matched
        from public.volunteer_applications a2
       where a2.status not in ('approved', 'declined', 'withdrawn')
    ) m
   where a.id = m.id
     and a.ref1_matched_volunteer is distinct from m.matched;

  get diagnostics v_count = row_count;
  return v_count;
end $function$;

-- ---- Function grants --------------------------------------------------------------
-- Service role only: everything that touches tokens, and the public form.
revoke all on function public.new_reference_token() from public, anon, authenticated;
revoke all on function public.reference_requests_send(bigint, uuid) from public, anon, authenticated;
revoke all on function public.reference_request_replace(bigint, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.reference_form_lookup(text) from public, anon, authenticated;
revoke all on function public.reference_form_submit(text, jsonb) from public, anon, authenticated;
revoke all on function public.volunteer_applications_close_reference_links() from public, anon, authenticated;
grant execute on function public.new_reference_token() to service_role;
grant execute on function public.reference_requests_send(bigint, uuid) to service_role;
grant execute on function public.reference_request_replace(bigint, text, text, text, uuid) to service_role;
grant execute on function public.reference_form_lookup(text) to service_role;
grant execute on function public.reference_form_submit(text, jsonb) to service_role;

-- Signed-in reviewers (each checks the caller itself).
revoke all on function public.is_current_volunteer_email(text) from public, anon, authenticated;
revoke all on function public.latest_screening_advances(bigint) from public, anon, authenticated;
revoke all on function public.can_send_reference_requests(bigint) from public, anon;
revoke all on function public.references_mark_reviewed(bigint) from public, anon;
grant execute on function public.is_current_volunteer_email(text) to service_role;
grant execute on function public.latest_screening_advances(bigint) to service_role;
grant execute on function public.can_send_reference_requests(bigint) to authenticated, service_role;
grant execute on function public.references_mark_reviewed(bigint) to authenticated;

revoke all on function public.refresh_ref1_matches() from public, anon;
grant execute on function public.refresh_ref1_matches() to authenticated;

commit;

-- =============================================================================
-- 2026-09-28 — Core profile: name and phone saved at sign-up
-- =============================================================================
-- Sign-up now asks for first name, last name and phone (lib/core-profile.ts).
-- With email confirmation there's no session at sign-up, so the form can't
-- write the profile itself: it puts them on the account (auth user_metadata)
-- and handle_new_user copies them onto the new profile, as it already does
-- for the directory choice. Blank or missing values are left null. The
-- chapter and emergency contact come later, on the RSVP form's "Your
-- details" card and its emergency-contact section.
--
-- Accounts created by admins (walk-up, invites, the volunteer import) already
-- pass first_name/last_name the same way and then write the profile
-- themselves; this now fills them in a step earlier. Nothing else changes.
--
-- No new tables, so no new grants. Safe to re-run.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, first_name, last_name, phone, directory_opt_in)
  values (
    new.id,
    new.email,
    nullif(btrim(left(new.raw_user_meta_data->>'first_name', 100)), ''),
    nullif(btrim(left(new.raw_user_meta_data->>'last_name', 100)), ''),
    nullif(btrim(left(new.raw_user_meta_data->>'phone', 20)), ''),
    coalesce((new.raw_user_meta_data->>'directory_opt_in')::boolean, false)
  );
  return new;
end;
$$;

-- =============================================================================
-- 2026-09-28 — Volunteer applications, phase 4: approval and registration
-- =============================================================================
-- Run 2026-09-28, together with the digest entry below, after phase 4 and
-- the digest change were pushed to main.
--
-- After both references are in and an admin has marked them reviewed, an
-- ADMIN approves the application (chapter leads recommend, through the
-- screening call's recommended roles, but can't approve). Approving, in one
-- transaction (volunteer_application_approve):
--   - creates or updates their volunteers row as Approved, recording who
--     approved it (new volunteers.approved_by) and when (approved_at); a
--     first approval also sets joined_on (Denver date) if it's blank;
--   - adds a role approval for each chosen role (skipping any already
--     active), approved_by the same admin;
--   - sets the application to Approved, with an 'approved' history entry
--     naming the roles.
-- The server then emails them the registration form and records that with
-- application_record_registration_email ('registration_emailed' in the
-- history). If the email fails, the approval stands and the review screen
-- offers "Resend registration email".
--
-- First-time volunteers: among retreat roles, only Fishing Instructor
-- (key fishing_instructor). "First time" = no role approval on record
-- (revoked ones count) and no approved_at on a volunteers row. Enforced here
-- as well as on the screen. Later additions go through the existing role
-- approvals screen, which this doesn't touch.
--
-- Registration gains a "Fly fishing, certifications and availability"
-- section, the application's own questions and options, stored in a new
-- table: volunteer_registration_details, one row per volunteer. It's where
-- those answers are confirmed at registration rather than carried forward
-- from an application that may be months old. The volunteer reads and
-- writes their own row; admins read every row. Nobody else. Registration
-- now requires the row (complete_volunteer_registration, below).
--
-- Declining at references_in is unchanged: admins only, internal reason, no
-- email (volunteer_application_act).
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Who approved a volunteer ------------------------------------------------
alter table public.volunteers
  add column if not exists approved_by uuid references auth.users(id) on delete set null;

-- ---- 2. History actions ------------------------------------------------------------
alter table public.volunteer_application_events drop constraint if exists volunteer_application_events_action_check;
alter table public.volunteer_application_events
  add constraint volunteer_application_events_action_check check (action in (
    'submitted', 'attendance_reached', 'invited_to_schedule', 'asked_to_attend_more',
    'screening_recorded', 'screened', 'declined', 'reapplication_allowed', 'withdrawn',
    'references_requested', 'reference_replaced', 'reference_reminder_sent',
    'reference_received', 'references_received', 'references_reviewed',
    'approved', 'registration_emailed'
  ));

-- ---- 3. Registration: fly fishing, certifications, availability ----------------
-- Same questions and options as the application (lib/volunteer-applications.ts
-- — the form and the application form share one component). The dropdown
-- answers are stored as the chosen wording, as on the application.
create table if not exists public.volunteer_registration_details (
  volunteer_id uuid primary key references public.volunteers(user_id) on delete cascade,
  years_fly_fishing text not null check (btrim(years_fly_fishing) <> ''),
  fishing_frequency text not null check (btrim(fishing_frequency) <> ''),
  water_fished text not null check (btrim(water_fished) <> ''),
  has_taught_or_guided boolean not null,
  taught_details text,
  beginner_comfort smallint not null check (beginner_comfort between 1 and 5),
  cert_first_aid_cpr boolean not null,
  cert_first_aid_cpr_expires date,
  cert_wfa_wfr boolean not null,
  cert_ffi_casting boolean not null,
  cert_guide_license boolean not null,
  cert_other text,
  availability text[] not null,
  frequency text not null check (btrim(frequency) <> ''),
  -- When they last saved (confirmed) these answers. Set by the trigger below.
  confirmed_at timestamptz not null default now(),

  constraint volunteer_registration_details_availability_check check (
    cardinality(availability) > 0
    and availability <@ array[
      'weekday_evenings', 'weekday_daytime', 'weekend_mornings',
      'weekend_afternoons_evenings', 'weekend_days', 'multi_day_retreats'
    ]
  ),
  constraint volunteer_registration_details_first_aid check (
    cert_first_aid_cpr = (cert_first_aid_cpr_expires is not null)
  ),
  constraint volunteer_registration_details_taught check (
    has_taught_or_guided or taught_details is null
  )
);

create or replace function public.volunteer_registration_details_stamp()
returns trigger
language plpgsql
as $function$
begin
  new.confirmed_at := now();
  return new;
end $function$;

drop trigger if exists volunteer_registration_details_stamp on public.volunteer_registration_details;
create trigger volunteer_registration_details_stamp
  before insert or update on public.volunteer_registration_details
  for each row execute function public.volunteer_registration_details_stamp();

revoke all on function public.volunteer_registration_details_stamp() from public, anon, authenticated;

alter table public.volunteer_registration_details enable row level security;

drop policy if exists volunteer_registration_details_select_own on public.volunteer_registration_details;
create policy volunteer_registration_details_select_own on public.volunteer_registration_details
  for select to authenticated
  using (volunteer_id = auth.uid());

drop policy if exists volunteer_registration_details_select_admin on public.volunteer_registration_details;
create policy volunteer_registration_details_select_admin on public.volunteer_registration_details
  for select to authenticated
  using (public.is_admin());

-- Own row only, and only with a volunteers row (the foreign key).
drop policy if exists volunteer_registration_details_insert_own on public.volunteer_registration_details;
create policy volunteer_registration_details_insert_own on public.volunteer_registration_details
  for insert to authenticated
  with check (volunteer_id = auth.uid());

drop policy if exists volunteer_registration_details_update_own on public.volunteer_registration_details;
create policy volunteer_registration_details_update_own on public.volunteer_registration_details
  for update to authenticated
  using (volunteer_id = auth.uid())
  with check (volunteer_id = auth.uid());
-- No delete policy: answers are updated, never removed.

revoke all on public.volunteer_registration_details from anon;
revoke all on public.volunteer_registration_details from authenticated;
grant select, insert, update on public.volunteer_registration_details to authenticated;
grant all on public.volunteer_registration_details to service_role;
-- No sequence: the key is the volunteer's user id.

-- ---- 4. Registration requires those answers ---------------------------------------
-- As the 2026-09-26 version, plus the volunteer_registration_details check.
-- KEEP IN SYNC with submitVolunteerRegistrationAction.
create or replace function public.complete_volunteer_registration(p_is_18_plus boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  p public.profiles%rowtype;
  blank constant text := '';
  v_state text;
  v_zone text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;
  if not p_is_18_plus then
    raise exception 'Must confirm 18 years of age or older';
  end if;

  select * into p from public.profiles where id = v_uid;
  if not found
     or coalesce(btrim(p.first_name), blank) = blank
     or coalesce(btrim(p.last_name), blank) = blank
     or coalesce(btrim(p.phone), blank) = blank
     or coalesce(btrim(p.email), blank) = blank
     or coalesce(btrim(p.address_line1), blank) = blank
     or coalesce(btrim(p.city), blank) = blank
     or coalesce(btrim(p.state), blank) = blank
     or coalesce(btrim(p.postal_code), blank) = blank
     or coalesce(btrim(p.emergency_contact), blank) = blank
     or coalesce(btrim(p.emergency_phone), blank) = blank
     or coalesce(btrim(p.tshirt_size), blank) = blank
     or coalesce(btrim(p.favorite_snack), blank) = blank
     or coalesce(btrim(p.favorite_na_beverage), blank) = blank then
    raise exception 'Complete every required registration answer first';
  end if;

  if not exists (select 1 from public.volunteer_registration_details d where d.volunteer_id = v_uid) then
    raise exception 'Answer the fly fishing, certification and availability questions first';
  end if;

  if p.chapter not in ('Atlanta', 'CO Springs', 'Denver', 'Rome', 'No local chapter') then
    raise exception 'Choose a home chapter';
  end if;
  v_state := public.event_waiver_state(null, p.chapter);
  v_zone := case when v_state = 'GA' then 'America/New_York' else 'America/Denver' end;
  if not public.has_signed_active_waiver(
       v_uid, v_state, extract(year from (now() at time zone v_zone))::int, 'volunteer'
     ) then
    raise exception 'Sign the volunteer waiver first';
  end if;

  -- An approved volunteer stays approved; invited/registered become registered.
  update public.volunteers
     set status = case when status = 'approved' then 'approved' else 'registered' end,
         registered_at = coalesce(registered_at, now()),
         is_18_plus = true,
         health_history_outstanding = true,
         updated_at = now()
   where user_id = v_uid
     and status in ('invited', 'registered', 'approved');

  if not found then
    raise exception 'No volunteer invitation found for this account';
  end if;
end $function$;

revoke all on function public.complete_volunteer_registration(boolean) from public, anon;
grant execute on function public.complete_volunteer_registration(boolean) to authenticated;

-- ---- 5. First-time volunteers -----------------------------------------------------
-- Never approved for anything: no role approval on record (revoked ones
-- count) and no approved_at. Internal; the approval function uses it.
create or replace function public.volunteer_is_first_timer(p_user_id uuid)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select not exists (select 1 from public.volunteer_role_approvals a where a.volunteer_id = p_user_id)
     and not exists (select 1 from public.volunteers v where v.user_id = p_user_id and v.approved_at is not null);
$function$;

-- For the review screen: admins get the answer, anyone else null.
create or replace function public.application_applicant_is_first_timer(p_application_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case when public.is_admin() then
    (select public.volunteer_is_first_timer(a.user_id) from public.volunteer_applications a where a.id = p_application_id)
  end;
$function$;

-- ---- 6. Approving -----------------------------------------------------------------
-- Admins only. Returns the approved roles' names, in role-type order, for
-- the registration email.
create or replace function public.volunteer_application_approve(p_application_id bigint, p_role_type_ids bigint[])
returns text[]
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_app public.volunteer_applications%rowtype;
  v_ids bigint[];
  v_not_allowed text;
  v_names text[];
begin
  if not public.is_admin() then
    raise exception 'Only an admin can approve a volunteer application' using errcode = '42501';
  end if;
  select * into v_app from public.volunteer_applications where id = p_application_id for update;
  if not found then
    raise exception 'Application not found';
  end if;
  if v_app.status <> 'references_in' or v_app.references_reviewed_at is null then
    raise exception 'An application can be approved once both references are in and marked reviewed'
      using errcode = 'P0001';
  end if;

  v_ids := array(select distinct i from unnest(coalesce(p_role_type_ids, '{}'::bigint[])) i where i is not null);
  if cardinality(v_ids) = 0 then
    raise exception 'Choose at least one role' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from unnest(v_ids) i
     where not exists (select 1 from public.volunteer_role_types rt where rt.id = i and rt.active)
  ) then
    raise exception 'One of those roles no longer exists or is turned off — reload and choose again'
      using errcode = 'P0001';
  end if;

  if public.volunteer_is_first_timer(v_app.user_id) then
    select string_agg(rt.name, ', ' order by rt.sort_order, rt.name) into v_not_allowed
      from public.volunteer_role_types rt
     where rt.id = any(v_ids) and rt.for_retreats and rt.key <> 'fishing_instructor';
    if v_not_allowed is not null then
      raise exception 'First-time volunteers can only be approved for Fishing Instructor among retreat roles, not %', v_not_allowed
        using errcode = 'P0001';
    end if;
  end if;

  insert into public.volunteers (user_id, status, approved_at, approved_by, joined_on)
  values (v_app.user_id, 'approved', now(), v_uid, (now() at time zone 'America/Denver')::date)
  on conflict (user_id) do update
     set status = 'approved',
         approved_at = now(),
         approved_by = v_uid,
         joined_on = coalesce(public.volunteers.joined_on, excluded.joined_on),
         updated_at = now();

  insert into public.volunteer_role_approvals (volunteer_id, role_type_id, approved_by)
  select v_app.user_id, i, v_uid
    from unnest(v_ids) i
   where not exists (
     select 1 from public.volunteer_role_approvals a
      where a.volunteer_id = v_app.user_id and a.role_type_id = i and a.revoked_at is null
   );

  select array_agg(rt.name order by rt.sort_order, rt.name) into v_names
    from public.volunteer_role_types rt
   where rt.id = any(v_ids);

  update public.volunteer_applications
     set status = 'approved', status_changed_at = now()
   where id = p_application_id;
  insert into public.volunteer_application_events (application_id, action, from_status, to_status, note, actor)
  values (p_application_id, 'approved', 'references_in', 'approved',
          'Roles: ' || array_to_string(v_names, ', '), v_uid);

  return v_names;
end $function$;

-- After the registration email goes out (first send or a resend). Admins only.
create or replace function public.application_record_registration_email(p_application_id bigint, p_email text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  if not exists (select 1 from public.volunteer_applications a where a.id = p_application_id and a.status = 'approved') then
    raise exception 'The application isn''t approved' using errcode = 'P0001';
  end if;
  insert into public.volunteer_application_events (application_id, action, note, actor, emailed)
  values (p_application_id, 'registration_emailed', 'Emailed ' || p_email, auth.uid(), true);
end $function$;

-- ---- Function grants --------------------------------------------------------------
revoke all on function public.volunteer_is_first_timer(uuid) from public, anon, authenticated;
grant execute on function public.volunteer_is_first_timer(uuid) to service_role;
revoke all on function public.application_applicant_is_first_timer(bigint) from public, anon;
grant execute on function public.application_applicant_is_first_timer(bigint) to authenticated;
revoke all on function public.volunteer_application_approve(bigint, bigint[]) from public, anon;
grant execute on function public.volunteer_application_approve(bigint, bigint[]) to authenticated;
revoke all on function public.application_record_registration_email(bigint, text) from public, anon;
grant execute on function public.application_record_registration_email(bigint, text) to authenticated;

commit;

-- =============================================================================
-- 2026-09-28 — Admin digest: "Ready to screen" repeats until actioned
-- =============================================================================
-- Run 2026-09-28, together with phase 4 above.
--
-- digest_ready_applications() used to return only applications that became
-- ready after applying (an 'attendance_reached' event) and hadn't been in a
-- digest yet (digest_notified_at null), and the digest then marked them. So
-- an application was listed once, and one that arrived already Ready to
-- screen was never listed at all.
--
-- Now it returns every application still at Ready to screen, however it got
-- there, every day, until it's actioned (invited to schedule, asked to
-- attend more, declined or withdrawn all move it on). ready_since is when it
-- became ready (set at submission for one that arrived ready). The digest no
-- longer writes digest_notified_at; the column stays, unused, so nothing
-- that still sets it breaks.
--
-- New arrivals are covered separately: an immediate email to
-- ADMIN_NOTIFICATION_EMAILS on every submission (app code, no SQL).
--
-- The new "Waiting on attendance for over 30 days" section reads
-- volunteer_applications directly with the service role, so it needs no SQL.
--
-- No new tables, so no new grants. Same signature, so the existing grant
-- (service_role only) stands. Safe to re-run.

create or replace function public.digest_ready_applications()
returns table (id bigint, full_name text, chapters text[], ready_since timestamptz, attended integer)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select a.id, a.full_name, a.chapters, coalesce(a.ready_since, a.status_changed_at), public.attendance_total(a.user_id)
    from public.volunteer_applications a
   where a.status = 'ready_to_screen'
   order by coalesce(a.ready_since, a.status_changed_at);
$function$;

revoke all on function public.digest_ready_applications() from public, anon, authenticated;
grant execute on function public.digest_ready_applications() to service_role;

-- =============================================================================
-- 2026-09-29 — Removing a person from People & roles
-- =============================================================================
-- "Remove person…" on each row of People & roles (admins only). Three
-- actions, each one database function doing all of its work in one
-- transaction:
--
-- 1. admin_remove_person_access(user_id): for someone with history. Their
--    login is disabled (auth.users.banned_until, far future) and every
--    session is ended (auth.sessions deleted, so refresh tokens stop working;
--    an access token already issued runs out within the hour). Their
--    profile gets access_removed_at, which takes them out of the volunteer
--    registry and the event-lead picker. Also, so they don't linger in
--    anything current:
--      - they're made a participant with no sensitive-data access (an admin
--        or chapter lead loses those powers at once, not when their token
--        expires; the previous role is kept in the log);
--      - their RSVPs to events that haven't started are removed the way a
--        cancel removes them, and the freed spots are offered to the
--        waitlist (the app emails the offers);
--      - their volunteer shifts at events that haven't started are
--        cancelled and the slots freed;
--      - an open volunteer application is withdrawn (volunteer_application_act,
--        with a history note).
--    Everything from events that have started stays exactly as it was:
--    RSVPs, check-ins, shifts, waivers, health forms, applications, the
--    volunteer record. Past rosters and attendance counts don't change.
--
-- 2. admin_restore_person_access(user_id): undoes the login part — clears
--    access_removed_at and the ban. It doesn't bring back cancelled RSVPs or
--    the old role; an admin sets the role again if needed.
--
-- 3. admin_delete_person(user_id, typed_email): deletes the person entirely:
--    RSVPs (with the same spot bookkeeping and waitlist offers), volunteer
--    shifts, waiver signatures, health forms and check-in answers, attendance
--    credits, practical checks, volunteer applications (with their history,
--    screenings and references), the volunteer record (notes, role
--    approvals, certifications, registration answers), the profile, and the
--    login (auth.users — its identities and sessions go with it). Anything
--    else that names them as the person who did something (recorded a
--    screening, approved a role, created a venue…) is kept with the name
--    cleared, and they're taken off as lead of any event. The typed email
--    must match theirs. The app then removes their certification files from
--    storage (the storage API is the only way to delete those).
--    health_access_log is untouched — it has no foreign keys and is
--    append-only, so entries about them (or by them) stay.
--
-- All three refuse: a non-admin caller, the caller themselves, and the last
-- remaining admin (locked the same way admin_set_user_role locks, so two
-- admins can't remove each other at once).
--
-- admin_person_removal_preview(user_id) returns what's attached to someone,
-- for the screen: the counts, whether it's the caller, whether they're the
-- last admin, and whether access is already removed.
--
-- Who removed whom, when and why: new table person_removal_log, one row per
-- action (access_removed, access_restored, deleted), with the subject's
-- email and name and the admin's name copied in at the time, so it still
-- reads after either is deleted, plus the counts. Remove access and delete
-- each take an optional reason (p_reason, trimmed, up to 1000 characters),
-- stored in person_removal_log.reason. Admins can read it (the
-- screen shows the latest); only the functions above write to it.
--
-- Also:
--   - profiles_access_guard: only an admin (or a trusted server context) can
--     change access_removed_at, so a removed person with a still-valid token
--     can't clear it on their own profile.
--   - admin_set_user_role refuses to give a role to someone whose access is
--     removed (restore them first), so the admin count only ever counts
--     people who can sign in.
--   - event_lead_candidates leaves out removed people.
--   - The stamp triggers on volunteer_screenings, attendance_credits and
--     app_settings, which rewrite "who changed this" on every update, stand
--     aside while a person is being deleted (ftgf.deleting_person). Without
--     that, the foreign keys' own ON DELETE SET NULL would re-stamp those
--     rows with the deleting admin's id — or, for a screening's recorded_by,
--     put the deleted person's id straight back and fail.
--
-- Step 0 checks the live database: that this role can change auth.users and
-- auth.sessions, and that every foreign key into auth.users or profiles is
-- one of the person's own tables handled below or a nullable "who did it"
-- column. profiles, rsvps, events and volunteer_opportunities were created in
-- the dashboard before this file existed, so their constraints aren't
-- recorded here. If anything unexpected turns up, the whole script stops with
-- the list and nothing is applied — send it over rather than editing around
-- it.
--
-- New table person_removal_log ships with its grants: RLS on, admins may
-- select; authenticated gets select only (no write policy exists); anon
-- nothing; service_role all.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Columns and the log table --------------------------------------------------
alter table public.profiles
  add column if not exists access_removed_at timestamptz;

create table if not exists public.person_removal_log (
  id bigserial primary key,
  action text not null check (action in ('access_removed', 'access_restored', 'deleted')),
  -- No foreign keys: the row has to outlive both people.
  subject_user_id uuid not null,
  subject_email text,
  subject_name text,
  actor_user_id uuid,
  actor_label text,
  -- Optional, from the admin: why they were removed.
  reason text check (reason is null or length(reason) <= 1000),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- For a database where an earlier version of this entry was already run.
alter table public.person_removal_log
  add column if not exists reason text check (reason is null or length(reason) <= 1000);

create index if not exists person_removal_log_created_idx
  on public.person_removal_log (created_at desc);
create index if not exists person_removal_log_subject_idx
  on public.person_removal_log (subject_user_id, created_at desc);

alter table public.person_removal_log enable row level security;

drop policy if exists person_removal_log_select_admin on public.person_removal_log;
create policy person_removal_log_select_admin on public.person_removal_log
  for select to authenticated
  using (public.is_admin());
-- No insert, update or delete policy: only the functions below write to it.

revoke all on public.person_removal_log from anon;
revoke all on public.person_removal_log from authenticated;
grant select on public.person_removal_log to authenticated;
grant all on public.person_removal_log to service_role;
revoke all on sequence public.person_removal_log_id_seq from anon, authenticated;
grant usage, select on sequence public.person_removal_log_id_seq to service_role;

-- ---- 2. Every other foreign key that can name a person -----------------------------
-- Foreign keys from public tables into auth.users or profiles, apart from the
-- person's own rows (deleted outright by admin_delete_person) and
-- events.lead_user_id (counted separately). These are "who did it" columns.
create or replace function public.person_other_references()
returns table (src regclass, col name, on_delete "char", not_null boolean, columns integer)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select c.conrelid::regclass, a.attname, c.confdeltype, a.attnotnull, cardinality(c.conkey)
    from pg_constraint c
    join pg_class s on s.oid = c.conrelid
    join pg_namespace n on n.oid = s.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f'
     and c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass)
     and n.nspname = 'public'
     and (s.relname::text, a.attname::text) not in (
       ('profiles', 'id'),
       ('rsvps', 'user_id'),
       ('volunteer_signups', 'user_id'),
       ('waiver_signatures', 'user_id'),
       ('health_histories', 'user_id'),
       ('health_checkin_answers', 'user_id'),
       ('attendance_credits', 'user_id'),
       ('practical_instruction_checks', 'user_id'),
       ('volunteer_applications', 'user_id'),
       ('volunteers', 'user_id'),
       ('events', 'lead_user_id')
     );
$function$;

-- ---- 0. Checks (run here, once the helper above exists) --------------------------
do $check$
declare
  v_unexpected text;
begin
  if not (has_table_privilege('auth.users', 'UPDATE')
          and has_table_privilege('auth.users', 'DELETE')
          and has_table_privilege('auth.sessions', 'DELETE')) then
    raise exception 'This role can''t update/delete auth.users or delete auth.sessions — nothing was applied';
  end if;

  -- Anything that would be deleted along with a person without being listed,
  -- or that can't be cleared.
  select string_agg(format('%s.%s (on delete %s, not null %s, %s columns)', src, col, on_delete, not_null, columns), E'\n')
    into v_unexpected
    from public.person_other_references()
   where on_delete = 'c' or columns > 1 or (not_null and on_delete not in ('n', 'd'));

  -- Foreign keys from any other schema (auth's own are fine) that would
  -- block the delete.
  select concat_ws(E'\n', v_unexpected, string_agg(
           format('%s.%s -> %s (%s)', c.conrelid::regclass, a.attname, c.confrelid::regclass, c.conname), E'\n'))
    into v_unexpected
    from pg_constraint c
    join pg_class s on s.oid = c.conrelid
    join pg_namespace n on n.oid = s.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f'
     and c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass)
     and n.nspname not in ('public', 'auth')
     and c.confdeltype not in ('c', 'n', 'd');

  if nullif(v_unexpected, '') is not null then
    raise exception E'Unexpected foreign keys reference people — nothing was applied:\n%', v_unexpected;
  end if;
end $check$;

-- ---- 3. What's attached to someone ------------------------------------------------
create or replace function public.person_removal_counts(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  r record;
  v_n bigint;
  v_other bigint := 0;
begin
  for r in select * from public.person_other_references() loop
    execute format('select count(*) from %s where %I = $1', r.src, r.col) into v_n using p_user_id;
    v_other := v_other + v_n;
  end loop;

  return jsonb_build_object(
    'rsvps', (select count(*) from public.rsvps where user_id = p_user_id),
    'rsvps_checked_in', (select count(*) from public.rsvps where user_id = p_user_id and checked_in_at is not null),
    'rsvps_upcoming', (
      select count(*) from public.rsvps r join public.events e on e.id = r.event_id
       where r.user_id = p_user_id and r.status in ('confirmed', 'waitlisted', 'offered') and e.starts_at > now()
    ),
    'volunteer_signups', (select count(*) from public.volunteer_signups where user_id = p_user_id),
    'volunteer_signups_upcoming', (
      select count(*) from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.events e on e.id = vo.event_id
       where s.user_id = p_user_id and s.status = 'confirmed' and e.starts_at > now()
    ),
    'waiver_signatures', (select count(*) from public.waiver_signatures where user_id = p_user_id),
    'health_histories', (select count(*) from public.health_histories where user_id = p_user_id),
    'health_checkin_answers', (select count(*) from public.health_checkin_answers where user_id = p_user_id),
    'volunteer_applications', (select count(*) from public.volunteer_applications where user_id = p_user_id),
    'volunteer_applications_open', (
      select count(*) from public.volunteer_applications
       where user_id = p_user_id and status not in ('approved', 'declined', 'withdrawn')
    ),
    'volunteer_record', (select count(*) from public.volunteers where user_id = p_user_id),
    'certification_files', (
      select count(*) from storage.objects o
       where o.bucket_id = 'volunteer-certifications'
         and (storage.foldername(o.name))[1] = p_user_id::text
    ),
    'attendance_credits', (select count(*) from public.attendance_credits where user_id = p_user_id),
    'practical_checks', (select count(*) from public.practical_instruction_checks where user_id = p_user_id),
    'events_led', (select count(*) from public.events where lead_user_id = p_user_id),
    'events_led_upcoming', (
      select count(*) from public.events
       where lead_user_id = p_user_id and starts_at > now() and coalesce(status, 'scheduled') <> 'cancelled'
    ),
    'other_references', v_other,
    'health_access_log', (
      select count(*) from public.health_access_log
       where subject_user_id = p_user_id or accessed_by = p_user_id
    )
  );
end $function$;

create or replace function public.admin_person_removal_preview(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_profile public.profiles%rowtype;
  v_email text;
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = p_user_id;
  if not found then
    raise exception 'Person not found';
  end if;
  select u.email into v_email from auth.users u where u.id = p_user_id;

  return jsonb_build_object(
    'email', coalesce(v_profile.email, v_email),
    'name', nullif(concat_ws(' ', v_profile.first_name, v_profile.last_name), ''),
    'role', v_profile.role,
    'is_self', p_user_id = auth.uid(),
    'is_last_admin', v_profile.role = 'admin'
                     and (select count(*) from public.profiles where role = 'admin') <= 1,
    'access_removed_at', v_profile.access_removed_at,
    'counts', public.person_removal_counts(p_user_id)
  );
end $function$;

-- ---- 4. Shared steps --------------------------------------------------------------
-- Removes their RSVPs (all, or only active ones to events that haven't
-- started) with cancel_rsvp's bookkeeping: a confirmed spot is given back,
-- and a freed spot or voided offer goes to the waitlist. Returns the new
-- offers ({event_id, user_id, expires_at}) for the app to email.
create or replace function public.person_drop_rsvps(p_user_id uuid, p_upcoming_only boolean)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r record;
  v_status text;
  v_offered jsonb := '[]'::jsonb;
begin
  for r in
    select rs.event_id
      from public.rsvps rs
      join public.events e on e.id = rs.event_id
     where rs.user_id = p_user_id
       and (not p_upcoming_only
            or (rs.status in ('confirmed', 'waitlisted', 'offered') and e.starts_at > now()))
     order by rs.event_id
  loop
    perform 1 from public.events where id = r.event_id for update;
    v_status := null;
    delete from public.rsvps
     where event_id = r.event_id and user_id = p_user_id
    returning status into v_status;

    if v_status = 'confirmed' then
      update public.events
         set spots_taken = greatest(spots_taken - 1, 0), updated_at = now()
       where id = r.event_id;
    end if;
    if v_status in ('confirmed', 'offered') then
      v_offered := v_offered || coalesce((
        select jsonb_agg(jsonb_build_object('event_id', r.event_id, 'user_id', o.o_user_id, 'expires_at', o.o_expires_at))
          from public.offer_waitlisted_spots(r.event_id) o
      ), '[]'::jsonb);
    end if;
  end loop;
  return v_offered;
end $function$;

-- Volunteer shifts: confirmed ones give their slot back. Upcoming only:
-- cancelled like cancel_volunteer_signup (the row stays, as it does there).
-- Otherwise every signup row is deleted. Returns how many rows changed.
create or replace function public.person_drop_volunteer_signups(p_user_id uuid, p_upcoming_only boolean)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_count integer;
begin
  update public.volunteer_opportunities vo
     set slots_taken = greatest(vo.slots_taken - 1, 0)
    from public.volunteer_signups s
   where s.opportunity_id = vo.id
     and s.user_id = p_user_id
     and s.status = 'confirmed'
     and (not p_upcoming_only
          or exists (select 1 from public.events e where e.id = vo.event_id and e.starts_at > now()));

  if p_upcoming_only then
    update public.volunteer_signups s
       set status = 'cancelled', cancelled_at = now()
      from public.volunteer_opportunities vo
      join public.events e on e.id = vo.event_id
     where vo.id = s.opportunity_id
       and s.user_id = p_user_id
       and s.status = 'confirmed'
       and e.starts_at > now();
  else
    delete from public.volunteer_signups where user_id = p_user_id;
  end if;
  get diagnostics v_count = row_count;
  return v_count;
end $function$;

-- Earlier signatures, without the reason (a re-run would otherwise leave
-- them alongside the new ones).
drop function if exists public.log_person_removal(text, uuid, text, text, jsonb);
drop function if exists public.admin_remove_person_access(uuid);
drop function if exists public.admin_delete_person(uuid, text);

create or replace function public.log_person_removal(
  p_action text,
  p_user_id uuid,
  p_email text,
  p_name text,
  p_details jsonb,
  p_reason text default null
)
returns void
language sql
security definer
set search_path to 'public'
as $function$
  insert into public.person_removal_log
    (action, subject_user_id, subject_email, subject_name, actor_user_id, actor_label, reason, details)
  values (
    p_action, p_user_id, p_email, p_name, auth.uid(),
    (select case
              when nullif(concat_ws(' ', a.first_name, a.last_name), '') is null then a.email
              else concat_ws(' ', a.first_name, a.last_name) || coalesce(' <' || a.email || '>', '')
            end
       from public.profiles a where a.id = auth.uid()),
    nullif(btrim(coalesce(p_reason, '')), ''),
    coalesce(p_details, '{}'::jsonb)
  );
$function$;

-- ---- 5. Remove access ---------------------------------------------------------------
create or replace function public.admin_remove_person_access(p_user_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_profile public.profiles%rowtype;
  v_email text;
  v_counts jsonb;
  v_offered jsonb;
  v_shifts integer;
  v_apps integer := 0;
  r record;
begin
  if not public.is_admin() then
    raise exception 'Only admins can remove someone''s access' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You can''t remove your own access' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) > 1000 then
    raise exception 'Keep the reason under 1000 characters' using errcode = '22023';
  end if;

  -- Same lock as admin_set_user_role: two admins can't remove each other.
  perform 1 from public.profiles where role = 'admin' for update;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'Person not found';
  end if;
  if v_profile.access_removed_at is not null then
    raise exception 'Their access has already been removed' using errcode = 'P0001';
  end if;
  if v_profile.role = 'admin' and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'They''re the only admin — make someone else an admin first' using errcode = '42501';
  end if;

  select coalesce(v_profile.email, u.email) into v_email from auth.users u where u.id = p_user_id;
  v_counts := public.person_removal_counts(p_user_id);

  update public.profiles
     set role = 'participant',
         led_chapters = '{}'::text[],
         can_view_volunteer_screening = false,
         can_view_health_history = false,
         access_removed_at = now()
   where id = p_user_id;

  v_offered := public.person_drop_rsvps(p_user_id, true);
  v_shifts := public.person_drop_volunteer_signups(p_user_id, true);

  for r in
    select id from public.volunteer_applications
     where user_id = p_user_id and status not in ('approved', 'declined', 'withdrawn')
  loop
    perform public.volunteer_application_act(r.id, 'withdrawn', 'Withdrawn when an admin removed their access');
    v_apps := v_apps + 1;
  end loop;

  update auth.users set banned_until = now() + interval '100 years' where id = p_user_id;
  delete from auth.sessions where user_id = p_user_id;

  perform public.log_person_removal(
    'access_removed', p_user_id, coalesce(v_email, v_profile.email),
    nullif(concat_ws(' ', v_profile.first_name, v_profile.last_name), ''),
    jsonb_build_object(
      'counts', v_counts,
      'previous_role', v_profile.role,
      'previous_led_chapters', to_jsonb(v_profile.led_chapters),
      'had_screening_access', v_profile.can_view_volunteer_screening,
      'had_health_access', v_profile.can_view_health_history,
      'rsvps_removed', v_counts->'rsvps_upcoming',
      'shifts_cancelled', v_shifts,
      'applications_withdrawn', v_apps
    ),
    p_reason
  );

  return jsonb_build_object(
    'offered', v_offered,
    'rsvps_removed', v_counts->'rsvps_upcoming',
    'shifts_cancelled', v_shifts,
    'applications_withdrawn', v_apps
  );
end $function$;

-- ---- 6. Restore access -----------------------------------------------------------------
create or replace function public.admin_restore_person_access(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_profile public.profiles%rowtype;
  v_email text;
begin
  if not public.is_admin() then
    raise exception 'Only admins can restore someone''s access' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'Person not found';
  end if;
  if v_profile.access_removed_at is null then
    raise exception 'They already have access' using errcode = 'P0001';
  end if;
  select coalesce(v_profile.email, u.email) into v_email from auth.users u where u.id = p_user_id;

  update public.profiles set access_removed_at = null where id = p_user_id;
  update auth.users set banned_until = null where id = p_user_id;

  perform public.log_person_removal(
    'access_restored', p_user_id, coalesce(v_email, v_profile.email),
    nullif(concat_ws(' ', v_profile.first_name, v_profile.last_name), ''),
    jsonb_build_object('access_removed_at', v_profile.access_removed_at)
  );
end $function$;

-- ---- 7. Delete ---------------------------------------------------------------------------
create or replace function public.admin_delete_person(
  p_user_id uuid,
  p_confirm_email text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_profile public.profiles%rowtype;
  v_email text;
  v_counts jsonb;
  v_offered jsonb;
  r record;
begin
  if not public.is_admin() then
    raise exception 'Only admins can delete people' using errcode = '42501';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'You can''t delete yourself' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) > 1000 then
    raise exception 'Keep the reason under 1000 characters' using errcode = '22023';
  end if;

  perform 1 from public.profiles where role = 'admin' for update;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'Person not found';
  end if;
  select coalesce(v_profile.email, u.email) into v_email from auth.users u where u.id = p_user_id;
  v_email := coalesce(v_email, v_profile.email);
  if v_email is null or lower(btrim(coalesce(p_confirm_email, ''))) <> lower(btrim(v_email)) then
    raise exception 'Type their email exactly to confirm' using errcode = '22023';
  end if;
  if v_profile.role = 'admin' and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'They''re the only admin — make someone else an admin first' using errcode = '42501';
  end if;

  v_counts := public.person_removal_counts(p_user_id);

  -- The stamp triggers stand aside for the foreign keys' SET NULL (see the
  -- header). Transaction-local; cleared again below.
  perform set_config('ftgf.deleting_person', 'on', true);

  v_offered := public.person_drop_rsvps(p_user_id, false);
  perform public.person_drop_volunteer_signups(p_user_id, false);

  delete from public.health_checkin_answers where user_id = p_user_id;
  delete from public.health_histories where user_id = p_user_id;
  delete from public.waiver_signatures where user_id = p_user_id;
  delete from public.attendance_credits where user_id = p_user_id;
  delete from public.practical_instruction_checks where user_id = p_user_id;
  -- History, screenings, reference requests and links go with them.
  delete from public.volunteer_applications where user_id = p_user_id;
  -- Notes, role approvals, certifications, registration answers go with it.
  delete from public.volunteers where user_id = p_user_id;

  -- "Who did it" columns without ON DELETE SET NULL are cleared here; the
  -- rest (and events.lead_user_id) clear themselves when the rows go.
  for r in select * from public.person_other_references() where on_delete in ('a', 'r') loop
    execute format('update %s set %I = null where %I = $1', r.src, r.col, r.col) using p_user_id;
  end loop;

  perform public.log_person_removal(
    'deleted', p_user_id, v_email,
    nullif(concat_ws(' ', v_profile.first_name, v_profile.last_name), ''),
    jsonb_build_object(
      'counts', v_counts,
      'previous_role', v_profile.role,
      'access_removed_at', v_profile.access_removed_at
    ),
    p_reason
  );

  delete from public.profiles where id = p_user_id;
  delete from auth.users where id = p_user_id;

  perform set_config('ftgf.deleting_person', '', true);

  return jsonb_build_object('counts', v_counts, 'offered', v_offered, 'email', v_email);
end $function$;

-- ---- 8. Stamp triggers stand aside during a delete -------------------------------------
create or replace function public.volunteer_screenings_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- admin_delete_person: only the foreign key's SET NULL is changing.
  if tg_op = 'UPDATE' and current_setting('ftgf.deleting_person', true) = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.recorded_by := coalesce(auth.uid(), new.recorded_by);
    new.recorded_at := now();
  else
    new.application_id := old.application_id;
    new.recorded_by := old.recorded_by;
    new.recorded_at := old.recorded_at;
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  -- Worked out when the outcome is set; an edit that leaves the outcome alone
  -- (an admin tidying a lead's notes) doesn't turn a recommendation into a
  -- decline — the admin uses Decline for that.
  if tg_op = 'INSERT' or new.outcome is distinct from old.outcome then
    new.decline_is_recommendation := new.outcome = 'decline' and auth.uid() is not null and not public.is_admin();
  else
    new.decline_is_recommendation := old.decline_is_recommendation;
  end if;
  return new;
end $function$;

create or replace function public.attendance_credits_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- admin_delete_person: only the foreign key's SET NULL is changing.
  if tg_op = 'UPDATE' and current_setting('ftgf.deleting_person', true) = 'on' then
    return new;
  end if;
  new.set_by := coalesce(auth.uid(), new.set_by);
  new.set_at := now();
  return new;
end $function$;

create or replace function public.app_settings_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- admin_delete_person: only the foreign key's SET NULL is changing.
  if current_setting('ftgf.deleting_person', true) = 'on' then
    return new;
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  return new;
end $function$;

-- ---- 9. Only admins change access_removed_at ------------------------------------------
create or replace function public.profiles_access_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.access_removed_at := null;
  elsif new.access_removed_at is distinct from old.access_removed_at then
    raise exception 'Only admins can change whether someone has access' using errcode = '42501';
  end if;
  return new;
end $function$;

drop trigger if exists profiles_access_guard on public.profiles;
create trigger profiles_access_guard
  before insert or update of access_removed_at on public.profiles
  for each row execute function public.profiles_access_guard();

-- ---- 10. No role for someone without access ----------------------------------------------
create or replace function public.admin_set_user_role(
  p_user_id uuid,
  p_role text,
  p_led_chapters text[] default '{}'::text[]
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old_role text;
  v_access_removed_at timestamptz;
begin
  if not public.is_admin() then
    raise exception 'Only admins can change roles' using errcode = '42501';
  end if;
  if p_role not in ('participant', 'chapter_lead', 'admin') then
    raise exception 'Unknown role %', p_role;
  end if;

  -- Serializes concurrent demotions so two admins can't each remove the
  -- other and leave nobody.
  perform 1 from public.profiles where role = 'admin' for update;
  select role, access_removed_at into v_old_role, v_access_removed_at
    from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'Person not found';
  end if;

  if v_access_removed_at is not null and p_role <> 'participant' then
    raise exception 'Their access has been removed — restore it before giving them a role' using errcode = '42501';
  end if;

  if v_old_role = 'admin' and p_role <> 'admin'
     and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception 'There has to be at least one admin' using errcode = '42501';
  end if;

  update public.profiles
     set role = p_role,
         led_chapters = case
           when p_role = 'chapter_lead' then coalesce(p_led_chapters, '{}'::text[])
           else '{}'::text[]
         end
   where id = p_user_id;
end $function$;

-- ---- 11. The event-lead picker leaves out removed people -------------------------------
create or replace function public.event_lead_candidates(p_query text)
returns table (
  id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  role text,
  chapter text
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_q text := btrim(coalesce(p_query, ''));
  v_pattern text;
  v_is_admin boolean := public.is_admin();
  v_led text[];
begin
  if not public.has_event_admin_access() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if length(v_q) < 2 then
    return;
  end if;
  v_pattern := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select p.led_chapters into v_led from public.profiles p where p.id = auth.uid();

  return query
    select p.id, p.first_name, p.last_name, p.email, p.phone, p.role, p.chapter
      from public.profiles p
     where (
             p.first_name ilike v_pattern
             or p.last_name ilike v_pattern
             or p.email ilike v_pattern
             or concat_ws(' ', p.first_name, p.last_name) ilike v_pattern
           )
       and p.access_removed_at is null
       and (
             v_is_admin
             or p.role in ('admin', 'chapter_lead')
             or p.id = auth.uid()
             or p.chapter = any(coalesce(v_led, '{}'::text[]))
           )
     order by p.first_name nulls last, p.last_name nulls last
     limit 10;
end $function$;

-- ---- Grants --------------------------------------------------------------------------------
-- Internal helpers: nobody calls these directly.
revoke all on function public.person_other_references() from public, anon, authenticated;
revoke all on function public.person_removal_counts(uuid) from public, anon, authenticated;
revoke all on function public.person_drop_rsvps(uuid, boolean) from public, anon, authenticated;
revoke all on function public.person_drop_volunteer_signups(uuid, boolean) from public, anon, authenticated;
revoke all on function public.log_person_removal(text, uuid, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.profiles_access_guard() from public, anon, authenticated;

-- Admin-only (each re-checks is_admin()).
revoke all on function public.admin_person_removal_preview(uuid) from public, anon;
grant execute on function public.admin_person_removal_preview(uuid) to authenticated;
revoke all on function public.admin_remove_person_access(uuid, text) from public, anon;
grant execute on function public.admin_remove_person_access(uuid, text) to authenticated;
revoke all on function public.admin_restore_person_access(uuid) from public, anon;
grant execute on function public.admin_restore_person_access(uuid) to authenticated;
revoke all on function public.admin_delete_person(uuid, text, text) from public, anon;
grant execute on function public.admin_delete_person(uuid, text, text) to authenticated;

-- Same signatures as before, so their existing grants stand.

commit;

-- =============================================================================
-- 2026-09-29 — Fix: person_removal_counts alias clash
-- =============================================================================
-- "Remove person…" failed straight away with: record "r" has no field
-- "event_id". In person_removal_counts (the "Removing a person" entry
-- above), the upcoming-RSVPs count aliased rsvps as r, the same name as the
-- function's loop variable r. PL/pgSQL resolves r.event_id to the variable,
-- which by then holds a person_other_references() row. Now aliased rs.
-- The preview, Remove access and delete all call this function, so all three
-- failed; this fixes all three.
--
-- No other function in that entry has a table alias matching one of its
-- variables. Same signature, so the existing grants (none — internal only)
-- stand. Safe to re-run.

create or replace function public.person_removal_counts(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  r record;
  v_n bigint;
  v_other bigint := 0;
begin
  for r in select * from public.person_other_references() loop
    execute format('select count(*) from %s where %I = $1', r.src, r.col) into v_n using p_user_id;
    v_other := v_other + v_n;
  end loop;

  return jsonb_build_object(
    'rsvps', (select count(*) from public.rsvps where user_id = p_user_id),
    'rsvps_checked_in', (select count(*) from public.rsvps where user_id = p_user_id and checked_in_at is not null),
    'rsvps_upcoming', (
      -- Aliased rs, not r: inside PL/pgSQL, r.event_id would read the loop
      -- variable r above instead of this table.
      select count(*) from public.rsvps rs join public.events e on e.id = rs.event_id
       where rs.user_id = p_user_id and rs.status in ('confirmed', 'waitlisted', 'offered') and e.starts_at > now()
    ),
    'volunteer_signups', (select count(*) from public.volunteer_signups where user_id = p_user_id),
    'volunteer_signups_upcoming', (
      select count(*) from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.events e on e.id = vo.event_id
       where s.user_id = p_user_id and s.status = 'confirmed' and e.starts_at > now()
    ),
    'waiver_signatures', (select count(*) from public.waiver_signatures where user_id = p_user_id),
    'health_histories', (select count(*) from public.health_histories where user_id = p_user_id),
    'health_checkin_answers', (select count(*) from public.health_checkin_answers where user_id = p_user_id),
    'volunteer_applications', (select count(*) from public.volunteer_applications where user_id = p_user_id),
    'volunteer_applications_open', (
      select count(*) from public.volunteer_applications
       where user_id = p_user_id and status not in ('approved', 'declined', 'withdrawn')
    ),
    'volunteer_record', (select count(*) from public.volunteers where user_id = p_user_id),
    'certification_files', (
      select count(*) from storage.objects o
       where o.bucket_id = 'volunteer-certifications'
         and (storage.foldername(o.name))[1] = p_user_id::text
    ),
    'attendance_credits', (select count(*) from public.attendance_credits where user_id = p_user_id),
    'practical_checks', (select count(*) from public.practical_instruction_checks where user_id = p_user_id),
    'events_led', (select count(*) from public.events where lead_user_id = p_user_id),
    'events_led_upcoming', (
      select count(*) from public.events
       where lead_user_id = p_user_id and starts_at > now() and coalesce(status, 'scheduled') <> 'cancelled'
    ),
    'other_references', v_other,
    'health_access_log', (
      select count(*) from public.health_access_log
       where subject_user_id = p_user_id or accessed_by = p_user_id
    )
  );
end $function$;

-- =============================================================================
-- 2026-09-29 — Regions and chapters as data; volunteer registration gate;
--              biweekly volunteer opportunities email
-- =============================================================================
-- Run 2026-09-29, before the matching code was pushed to main: the code
-- reads public.chapters and fails without it. Everything here is additive
-- or kept the same behaviour for the code deployed before it.
--
-- 1. regions and chapters: the chapter list moves out of lib/chapters.ts
--    (and out of the SQL functions that listed 'Denver', 'CO Springs',
--    'Atlanta', 'Rome' inline) into two tables managed in Setup. Seeded
--    with Colorado (Denver, CO Springs) and Georgia (Atlanta, Rome).
--    events.chapter, profiles.chapter, led_chapters, templates, venues,
--    applications and reference answers still hold the chapter NAME as
--    plain text, as before. So renaming goes through admin_rename_chapter(),
--    which rewrites every stored copy in one transaction; authenticated has
--    no UPDATE grant on chapters.name, so a plain update can't skip that.
--    Regions are for internal grouping and the opportunities email only.
--    The participant chapter filter is unchanged.
--
-- 2. Waiver state now comes from the chapter's own state (chapters.state)
--    instead of a hard-coded CO/GA mapping, so a chapter in a new state
--    works once that state has a published waiver. events.waiver_state's
--    CHECK (in ('CO', 'GA')) becomes "two capital letters". Virtual events
--    and "No local chapter" keep the deliberate CO default.
--
-- 3. Volunteer registration gate. volunteer_signup_blocker now also returns
--    'not_registered' for an approved volunteer with no registered_at, so
--    they can't sign themselves up (registration is where the current
--    year's volunteer waiver is signed). A trigger on volunteer_signups
--    refuses every other route to a confirmed shift (the roster's Add
--    volunteer, re-confirming) for someone not registered. An admin can
--    override it with a recorded reason, the same way as the practical
--    check (admin_add_volunteer_signup_with_overrides). Chapter leads can't.
--    Shifts already confirmed are untouched: the trigger only fires on a
--    change TO confirmed.
--    event_unregistered_volunteer_ids(event) lets the roster flag
--    confirmed volunteers who aren't registered (chapter leads can't read
--    public.volunteers directly).
--
-- 4. Opportunities email: settings on app_settings (on/off, anchor date,
--    weekday), volunteers.opportunities_email_cycle (the send day of the
--    cycle this person was last handled for — emailed, or checked and had
--    nothing — so a run cut off part way resumes with whoever's left on the
--    following days instead of skipping them), the profile preference
--    profiles.volunteer_opportunities_email (on by default), and
--    email_preference_tokens: one random token per person for the
--    no-sign-in unsubscribe link, readable by the service role only.
--
-- Safe to re-run. One transaction: if any statement fails, nothing is
-- applied.

begin;

-- ---- 1a. Regions -------------------------------------------------------------------
create table if not exists public.regions (
  id bigserial primary key,
  name text not null check (btrim(name) <> '' and name = btrim(name)),
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists regions_name_key on public.regions (lower(name));

alter table public.regions enable row level security;

-- Everyone signed in can read the list (chapters are grouped by it). Only
-- admins add or change regions. No delete: deactivate instead.
drop policy if exists regions_select on public.regions;
create policy regions_select on public.regions
  for select to authenticated
  using (true);

drop policy if exists regions_insert_admin on public.regions;
create policy regions_insert_admin on public.regions
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists regions_update_admin on public.regions;
create policy regions_update_admin on public.regions
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.regions from anon;
revoke all on public.regions from authenticated;
grant select, insert, update on public.regions to authenticated;
grant all on public.regions to service_role;
revoke all on sequence public.regions_id_seq from anon, authenticated;
grant usage, select on sequence public.regions_id_seq to authenticated, service_role;

-- ---- 1b. Chapters ------------------------------------------------------------------
create table if not exists public.chapters (
  id bigserial primary key,
  -- What events.chapter, profiles.chapter etc. store. No commas (the
  -- events filter carries chapters comma-separated in the URL), and never
  -- one of the special values the app uses alongside real chapters.
  name text not null check (
    btrim(name) <> ''
    and name = btrim(name)
    and position(',' in name) = 0
    and lower(name) not in ('virtual', 'no local chapter', 'not local to a chapter', 'all')
  ),
  -- A longer label where the name is abbreviated, e.g. "Colorado Springs"
  -- for "CO Springs" — the events filter pills and the application form.
  -- Null = the name.
  display_name text check (display_name is null or btrim(display_name) <> ''),
  region_id bigint not null references public.regions(id) on delete restrict,
  -- USPS code. Also the chapter's waiver state.
  state text not null check (state ~ '^[A-Z]{2}$'),
  -- IANA zone its events run in by default (checked by chapters_validate).
  timezone text not null,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists chapters_name_key on public.chapters (lower(name));
-- Same slug the events filter derives from the name (lib/chapters.ts
-- chapterSlug), so two chapters can't share a filter pill.
create unique index if not exists chapters_slug_key
  on public.chapters (regexp_replace(lower(name), '\s+', '-', 'g'));
create index if not exists chapters_region_idx on public.chapters (region_id);

create or replace function public.chapters_validate()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown timezone "%"', new.timezone using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end $function$;

drop trigger if exists chapters_validate on public.chapters;
create trigger chapters_validate
  before insert or update on public.chapters
  for each row execute function public.chapters_validate();

revoke all on function public.chapters_validate() from public, anon, authenticated;

alter table public.chapters enable row level security;

drop policy if exists chapters_select on public.chapters;
create policy chapters_select on public.chapters
  for select to authenticated
  using (true);

drop policy if exists chapters_insert_admin on public.chapters;
create policy chapters_insert_admin on public.chapters
  for insert to authenticated
  with check (public.is_admin());

drop policy if exists chapters_update_admin on public.chapters;
create policy chapters_update_admin on public.chapters
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.chapters from anon;
revoke all on public.chapters from authenticated;
grant select, insert on public.chapters to authenticated;
-- Every column but name: a rename has to go through admin_rename_chapter.
grant update (display_name, region_id, state, timezone, sort_order, active, updated_at)
  on public.chapters to authenticated;
grant all on public.chapters to service_role;
revoke all on sequence public.chapters_id_seq from anon, authenticated;
grant usage, select on sequence public.chapters_id_seq to authenticated, service_role;

-- ---- 1c. Seed: the chapters lib/chapters.ts listed --------------------------------
insert into public.regions (name, sort_order)
values ('Colorado', 10), ('Georgia', 20)
on conflict ((lower(name))) do nothing;

insert into public.chapters (name, display_name, region_id, state, timezone, sort_order)
select c.name, c.display_name, r.id, c.state, c.timezone, c.sort_order
  from (values
    ('Denver', null, 'Colorado', 'CO', 'America/Denver', 10),
    ('CO Springs', 'Colorado Springs', 'Colorado', 'CO', 'America/Denver', 20),
    ('Atlanta', null, 'Georgia', 'GA', 'America/New_York', 10),
    ('Rome', null, 'Georgia', 'GA', 'America/New_York', 20)
  ) as c(name, display_name, region, state, timezone, sort_order)
  join public.regions r on lower(r.name) = lower(c.region)
on conflict ((lower(name))) do nothing;

-- ---- 1d. Renaming a chapter --------------------------------------------------------
-- Admin only. Renames the chapter and every stored copy of its name, in one
-- transaction. The table constraints above check the new name.
create or replace function public.admin_rename_chapter(p_chapter_id bigint, p_name text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old text;
  v_new text := btrim(coalesce(p_name, ''));
begin
  if not public.is_admin() then
    raise exception 'Only admins can rename a chapter' using errcode = '42501';
  end if;

  select name into v_old from public.chapters where id = p_chapter_id for update;
  if not found then
    raise exception 'Chapter not found' using errcode = 'P0001';
  end if;
  if v_new = v_old then
    return;
  end if;

  update public.chapters set name = v_new where id = p_chapter_id;

  update public.events set chapter = v_new where chapter = v_old;
  update public.event_templates set chapter = v_new where chapter = v_old;
  update public.venues set chapter = v_new where chapter = v_old;
  update public.profiles set chapter = v_new where chapter = v_old;
  update public.profiles
     set led_chapters = array_replace(led_chapters, v_old, v_new)
   where v_old = any(led_chapters);
  update public.volunteer_applications
     set chapters = array_replace(chapters, v_old, v_new)
   where v_old = any(chapters);
  update public.volunteer_reference_requests
     set answer_chapter = v_new
   where answer_chapter = v_old;
end $function$;

revoke all on function public.admin_rename_chapter(bigint, text) from public, anon;
grant execute on function public.admin_rename_chapter(bigint, text) to authenticated;

-- ---- 2. Waiver state from the chapter ----------------------------------------------
alter table public.events drop constraint if exists events_waiver_state_check;
alter table public.events
  add constraint events_waiver_state_check check (waiver_state ~ '^[A-Z]{2}$');

-- The waiver state for an event: events.waiver_state, else the chapter's
-- state. Virtual and "No local chapter" deliberately default to CO (same
-- as waiverStateForChapter in lib/waivers.ts). 'Colorado Springs' is an
-- older spelling of CO Springs still on some rows. Was immutable; it now
-- reads chapters, so stable. Same signature, so its grants stand.
create or replace function public.event_waiver_state(p_waiver_state text, p_chapter text)
returns text
language sql
stable
set search_path to 'public'
as $function$
  select coalesce(
    p_waiver_state,
    case when p_chapter in ('Virtual', 'No local chapter', 'Colorado Springs') then 'CO' end,
    (select c.state from public.chapters c where c.name = p_chapter)
  );
$function$;

-- Same rule, inline: this trigger runs as the signed-in user, who can read
-- chapters but can't execute event_waiver_state.
create or replace function public.default_event_waiver_state()
returns trigger
language plpgsql
as $function$
begin
  if new.waiver_state is null then
    new.waiver_state := coalesce(
      case when new.chapter in ('Virtual', 'No local chapter', 'Colorado Springs') then 'CO' end,
      (select c.state from public.chapters c where c.name = new.chapter)
    );
  end if;
  return new;
end $function$;

-- Same as the 2026-09-28 "phase 4" version, except the home chapter is
-- checked against public.chapters instead of a fixed list, and the waiver
-- year uses the chapter's own timezone (Denver for "No local chapter").
create or replace function public.complete_volunteer_registration(p_is_18_plus boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  p public.profiles%rowtype;
  blank constant text := '';
  v_state text;
  v_zone text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;
  if not p_is_18_plus then
    raise exception 'Must confirm 18 years of age or older';
  end if;

  select * into p from public.profiles where id = v_uid;
  if not found
     or coalesce(btrim(p.first_name), blank) = blank
     or coalesce(btrim(p.last_name), blank) = blank
     or coalesce(btrim(p.phone), blank) = blank
     or coalesce(btrim(p.email), blank) = blank
     or coalesce(btrim(p.address_line1), blank) = blank
     or coalesce(btrim(p.city), blank) = blank
     or coalesce(btrim(p.state), blank) = blank
     or coalesce(btrim(p.postal_code), blank) = blank
     or coalesce(btrim(p.emergency_contact), blank) = blank
     or coalesce(btrim(p.emergency_phone), blank) = blank
     or coalesce(btrim(p.tshirt_size), blank) = blank
     or coalesce(btrim(p.favorite_snack), blank) = blank
     or coalesce(btrim(p.favorite_na_beverage), blank) = blank then
    raise exception 'Complete every required registration answer first';
  end if;

  if not exists (select 1 from public.volunteer_registration_details d where d.volunteer_id = v_uid) then
    raise exception 'Answer the fly fishing, certification and availability questions first';
  end if;

  if p.chapter is distinct from 'No local chapter'
     and not exists (select 1 from public.chapters c where c.name = p.chapter) then
    raise exception 'Choose a home chapter';
  end if;
  v_state := public.event_waiver_state(null, p.chapter);
  v_zone := coalesce((select c.timezone from public.chapters c where c.name = p.chapter), 'America/Denver');
  if not public.has_signed_active_waiver(
       v_uid, v_state, extract(year from (now() at time zone v_zone))::int, 'volunteer'
     ) then
    raise exception 'Sign the volunteer waiver first';
  end if;

  -- An approved volunteer stays approved; invited/registered become registered.
  update public.volunteers
     set status = case when status = 'approved' then 'approved' else 'registered' end,
         registered_at = coalesce(registered_at, now()),
         is_18_plus = true,
         health_history_outstanding = true,
         updated_at = now()
   where user_id = v_uid
     and status in ('invited', 'registered', 'approved');

  if not found then
    raise exception 'No volunteer invitation found for this account';
  end if;
end $function$;

-- ---- 3a. Registration gate in the signup blocker ------------------------------------
-- Same as the 2026-09-23 version, plus 'not_registered' straight after the
-- role check (so the roster's lookup, which reads the approval codes, is
-- unchanged).
create or replace function public.volunteer_signup_blocker(p_user_id uuid, p_opportunity_id bigint)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_role_type_id bigint;
  v_event_id bigint;
begin
  if not exists (
    select 1 from public.volunteers where user_id = p_user_id and status = 'approved'
  ) then
    return 'not_approved';
  end if;

  select vo.role_type_id, vo.event_id into v_role_type_id, v_event_id
    from public.volunteer_opportunities vo
   where vo.id = p_opportunity_id;
  if not found then
    return 'not_found';
  end if;

  -- A role with no role_type_id ("Custom / other") is open to any approved
  -- volunteer, same as isRoleEligible.
  if v_role_type_id is not null and not exists (
    select 1 from public.volunteer_role_approvals
     where volunteer_id = p_user_id
       and role_type_id = v_role_type_id
       and revoked_at is null
  ) then
    return 'role_not_approved';
  end if;

  if not exists (
    select 1 from public.volunteers where user_id = p_user_id and registered_at is not null
  ) then
    return 'not_registered';
  end if;

  if not public.has_signed_event_waiver(p_user_id, v_event_id, 'volunteer') then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_user_id, v_event_id) is not null then
    return 'registration_incomplete';
  end if;

  return null;
end $function$;

-- ---- 3b. The same gate on every route to a confirmed shift --------------------------
alter table public.volunteer_signups
  add column if not exists registration_override_reason text,
  add column if not exists registration_override_by uuid references auth.users(id) on delete set null,
  add column if not exists registration_override_at timestamptz;

create or replace function public.volunteer_signups_registration_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_override text := nullif(btrim(coalesce(current_setting('ftgf.registration_override', true), '')), '');
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;

  if exists (
    select 1 from public.volunteers where user_id = new.user_id and registered_at is not null
  ) then
    return new;
  end if;

  if v_override is not null and public.is_admin() then
    new.registration_override_reason := v_override;
    new.registration_override_by := auth.uid();
    new.registration_override_at := now();
    return new;
  end if;

  raise exception '%', case
    when auth.uid() is not null and new.user_id = auth.uid() then
      'Complete your volunteer registration before signing up for a shift — it''s where this year''s volunteer waiver is signed.'
    when public.is_admin() then
      'This person hasn''t completed volunteer registration, where this year''s volunteer waiver is signed. You can add them anyway with a reason.'
    else
      'This person hasn''t completed volunteer registration, where this year''s volunteer waiver is signed. Only an admin can add them anyway.'
  end
  using errcode = 'P0001', hint = 'registration_required';
end $function$;

drop trigger if exists volunteer_signups_registration_guard on public.volunteer_signups;
create trigger volunteer_signups_registration_guard
  before insert or update of status on public.volunteer_signups
  for each row execute function public.volunteer_signups_registration_guard();

revoke all on function public.volunteer_signups_registration_guard() from public, anon, authenticated;

-- Admin only: the roster's Add volunteer past the practical check and/or
-- the registration gate, each with its own recorded reason (null = not
-- overriding that one). Everything else is admin_add_volunteer_signup
-- as-is. admin_add_volunteer_signup_with_override (practical check only)
-- stays for the code deployed before this.
create or replace function public.admin_add_volunteer_signup_with_overrides(
  p_opportunity_id bigint,
  p_user_id uuid,
  p_force boolean,
  p_practical_check_reason text,
  p_registration_reason text
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can add someone past these checks' using errcode = '42501';
  end if;
  if p_practical_check_reason is not null and btrim(p_practical_check_reason) = '' then
    raise exception 'Give a reason for adding them without a passed practical check' using errcode = 'P0001';
  end if;
  if p_registration_reason is not null and btrim(p_registration_reason) = '' then
    raise exception 'Give a reason for adding them before they''ve registered' using errcode = 'P0001';
  end if;
  if p_practical_check_reason is not null then
    perform set_config('ftgf.practical_check_override', btrim(p_practical_check_reason), true);
  end if;
  if p_registration_reason is not null then
    perform set_config('ftgf.registration_override', btrim(p_registration_reason), true);
  end if;
  return public.admin_add_volunteer_signup(p_opportunity_id, p_user_id, p_force);
end $function$;

revoke all on function public.admin_add_volunteer_signup_with_overrides(bigint, uuid, boolean, text, text) from public, anon;
grant execute on function public.admin_add_volunteer_signup_with_overrides(bigint, uuid, boolean, text, text) to authenticated;

-- ---- 3c. Who on an event's volunteer roster isn't registered ------------------------
-- For anyone who manages the event (chapter leads can't read public.volunteers).
create or replace function public.event_unregistered_volunteer_ids(p_event_id bigint)
returns setof uuid
language sql
security definer
set search_path to 'public'
stable
as $function$
  select distinct s.user_id
    from public.volunteer_signups s
    join public.volunteer_opportunities vo on vo.id = s.opportunity_id
    left join public.volunteers v on v.user_id = s.user_id
   where public.can_manage_event(p_event_id)
     and vo.event_id = p_event_id
     and s.status = 'confirmed'
     and v.registered_at is null;
$function$;

revoke all on function public.event_unregistered_volunteer_ids(bigint) from public, anon;
grant execute on function public.event_unregistered_volunteer_ids(bigint) to authenticated;

-- ---- 4a. Opportunities email settings ---------------------------------------------
-- Sent on `weekday` (0 = Sunday … 6 = Saturday) in the week (Sunday to
-- Saturday) containing the anchor date, and every 14 days from then — see
-- lib/volunteer-opportunities-email.ts. Off until an admin turns it on.
alter table public.app_settings
  add column if not exists opportunities_email_enabled boolean not null default false,
  add column if not exists opportunities_email_anchor date not null default date '2026-10-06',
  add column if not exists opportunities_email_weekday smallint not null default 2
    check (opportunities_email_weekday between 0 and 6);

-- ---- 4b. One send per volunteer per cycle ----------------------------------------------
-- The send day (Denver date) of the cycle this person was last handled for:
-- sent the opportunities email or the finish-registration nudge, or checked
-- and had nothing to get. A run skips anyone already handled this cycle, so
-- a run cut off part way (the function's time limit, the daily sending cap)
-- carries on with the rest over the next few days. Claimed before sending,
-- put back if the email fails.
alter table public.volunteers
  add column if not exists opportunities_email_cycle date;

-- ---- 4c. The profile preference ----------------------------------------------------
alter table public.profiles
  add column if not exists volunteer_opportunities_email boolean not null default true;

-- ---- 4d. Unsubscribe tokens ----------------------------------------------------------
-- One per person, created the first time they're sent the email. The token
-- is the only key the unsubscribe link carries, so nobody but the service
-- role can read it: no policies, no grants to anon or authenticated.
-- Deliberately no foreign key to the person: one would count as a
-- reference in "Remove person" (person_other_references). A token left
-- behind by a deleted person matches no profile, so its link just says it
-- isn't active.
create table if not exists public.email_preference_tokens (
  user_id uuid primary key,
  token text not null unique
    default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);

alter table public.email_preference_tokens enable row level security;

revoke all on public.email_preference_tokens from anon;
revoke all on public.email_preference_tokens from authenticated;
grant all on public.email_preference_tokens to service_role;

commit;

-- =============================================================================
-- 2026-09-30 — Paper waivers (one event only), server-side check-in clock,
--              walk-ups on an unpublished event
-- =============================================================================
-- Run 2026-09-30, before the matching code was pushed to main. Safe against
-- the code deployed before it: that code calls admin_upsert_walkup_rsvp
-- with its first three arguments, which still works (the fourth has a
-- default), and it keeps sending a check-in time from the browser, which is
-- now simply replaced.
--
-- 1. event_paper_waivers: a lead's record that someone signed a PAPER waiver
--    for one event — the fallback for when signing on the lead's phone
--    fails. One row per RSVP. It is NOT a waiver signature: nothing is
--    written to waiver_signatures, has_signed_event_waiver() is unchanged,
--    and at their next event they're asked to sign in the portal exactly as
--    if they'd never signed anything. It only lets the walk-up function
--    accept them at THIS event, and the roster show them as covered for it.
--    Who recorded it and when are stamped by the database, never sent by
--    the app. Written only by admin_upsert_walkup_rsvp (below):
--    authenticated has SELECT and nothing else. Hangs off the RSVP row
--    (on delete cascade), so deleting a person or an event takes it with
--    the RSVP and the Remove person functions need no change.
--
--    Undo: admin_remove_paper_waiver(rsvp_id), ADMINS ONLY (a chapter lead
--    can record one but not remove it). The record moves to
--    event_paper_waiver_removals — what it said, who removed it and when —
--    and the person goes back to "waiver not signed" on the roster. Their
--    RSVP and check-in are left as they are.
--
-- 2. admin_upsert_walkup_rsvp gains p_paper_waiver (default false). The old
--    three-argument version is dropped so the two can't be ambiguous.
--    Also fixes the false "This event is at capacity": try_claim_event_spot
--    refuses an unpublished event as well as a full one, and the walk-up
--    function reported both as 'capacity_exceeded'. It now works out
--    whether the event is actually full; an unpublished event with room
--    takes the walk-up straight away. try_claim_event_spot itself is
--    unchanged — every public RSVP path still needs a published event.
--
-- 3. checked_in_at is stamped by the database on rsvps and
--    volunteer_signups: whenever it changes to a non-null value it becomes
--    now(), whatever the browser sent. Clearing it (undo) still clears it,
--    and checking in again stamps the new time — a re-check is a
--    correction. To backfill a historical time by hand, disable the
--    trigger for that statement.
--
-- Two new tables, with their grants below. Safe to re-run. One transaction:
-- if any statement fails, nothing is applied.

begin;

-- ---- 1. Paper waivers -------------------------------------------------------------
create table if not exists public.event_paper_waivers (
  rsvp_id bigint primary key references public.rsvps(id) on delete cascade,
  event_id bigint not null references public.events(id) on delete cascade,
  -- Who ticked "I hold their signed paper waiver". The name is kept as it
  -- was then, so the roster still says who after that person is removed.
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_by_name text not null,
  recorded_at timestamptz not null default now()
);

create index if not exists event_paper_waivers_event_idx
  on public.event_paper_waivers (event_id);

alter table public.event_paper_waivers enable row level security;

-- Whoever manages the event sees its paper waivers on the roster. No
-- insert, update or delete policy: only admin_upsert_walkup_rsvp writes.
drop policy if exists event_paper_waivers_select_managed on public.event_paper_waivers;
create policy event_paper_waivers_select_managed on public.event_paper_waivers
  for select to authenticated
  using (public.can_manage_event(event_id));

revoke all on public.event_paper_waivers from anon;
revoke all on public.event_paper_waivers from authenticated;
grant select on public.event_paper_waivers to authenticated;
-- The daily digest counts them with the service role.
grant all on public.event_paper_waivers to service_role;

-- ---- 1b. Removing one recorded by mistake ------------------------------------------
-- The removed record, kept: what it said, who removed it and when. Rows are
-- only ever added, by admin_remove_paper_waiver.
create table if not exists public.event_paper_waiver_removals (
  id bigserial primary key,
  rsvp_id bigint not null references public.rsvps(id) on delete cascade,
  event_id bigint not null references public.events(id) on delete cascade,
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_by_name text not null,
  recorded_at timestamptz not null,
  removed_by uuid references auth.users(id) on delete set null,
  removed_by_name text not null,
  removed_at timestamptz not null default now()
);

create index if not exists event_paper_waiver_removals_event_idx
  on public.event_paper_waiver_removals (event_id);

alter table public.event_paper_waiver_removals enable row level security;

-- Whoever manages the event can see that one was removed (the roster says
-- so under "waiver not signed"). No insert, update or delete policy.
drop policy if exists event_paper_waiver_removals_select_managed on public.event_paper_waiver_removals;
create policy event_paper_waiver_removals_select_managed on public.event_paper_waiver_removals
  for select to authenticated
  using (public.can_manage_event(event_id));

revoke all on public.event_paper_waiver_removals from anon;
revoke all on public.event_paper_waiver_removals from authenticated;
grant select on public.event_paper_waiver_removals to authenticated;
grant all on public.event_paper_waiver_removals to service_role;
-- Only the function below inserts, as the table's owner.
revoke all on sequence public.event_paper_waiver_removals_id_seq from anon, authenticated;
grant usage, select on sequence public.event_paper_waiver_removals_id_seq to service_role;

-- Admins only. True when a record was removed, false when there was none.
create or replace function public.admin_remove_paper_waiver(p_rsvp_id bigint)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_waiver public.event_paper_waivers%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can remove a paper waiver record' using errcode = '42501';
  end if;

  delete from public.event_paper_waivers
   where rsvp_id = p_rsvp_id
  returning * into v_waiver;
  if not found then
    return false;
  end if;

  insert into public.event_paper_waiver_removals
    (rsvp_id, event_id, recorded_by, recorded_by_name, recorded_at, removed_by, removed_by_name)
  values (
    v_waiver.rsvp_id,
    v_waiver.event_id,
    v_waiver.recorded_by,
    v_waiver.recorded_by_name,
    v_waiver.recorded_at,
    auth.uid(),
    coalesce(
      (select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email)
         from public.profiles p
        where p.id = auth.uid()),
      'Unknown'
    )
  );
  return true;
end $function$;

revoke all on function public.admin_remove_paper_waiver(bigint) from public, anon;
grant execute on function public.admin_remove_paper_waiver(bigint) to authenticated;

-- ---- 2. Walk-ups: paper waiver, and "full" only when it is full -------------------
drop function if exists public.admin_upsert_walkup_rsvp(bigint, uuid, boolean);

-- Same as the previous version (gate: can_manage_event) apart from the
-- paper waiver and the capacity check.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false,
  p_paper_waiver boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rsvp_id bigint;
  v_existing_status text;
  v_signed boolean;
  v_claimed boolean;
  v_full boolean;
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'Only someone who manages this event can add walk-ups';
  end if;

  if not exists (
    select 1 from public.events where id = p_event_id and status = 'scheduled'
  ) then
    raise exception 'Event is not scheduled';
  end if;

  select id, status into v_rsvp_id, v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  -- A signature in the portal, a paper waiver being recorded now, or one
  -- already recorded for this RSVP.
  v_signed := public.has_signed_event_waiver(p_profile_id, p_event_id, 'participant');
  if not v_signed
     and not coalesce(p_paper_waiver, false)
     and not exists (select 1 from public.event_paper_waivers w where w.rsvp_id = v_rsvp_id) then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_profile_id, p_event_id) is not null then
    return 'registration_incomplete';
  end if;

  if v_existing_status = 'confirmed' then
    update public.rsvps
       set checked_in_at = now(), updated_at = now()
     where id = v_rsvp_id;
  else
    v_claimed := public.try_claim_event_spot(p_event_id, p_profile_id);

    if not v_claimed then
      -- try_claim_event_spot refuses an unpublished event as well as a full
      -- one (it still holds the event's row lock). Only a full one is
      -- 'capacity_exceeded'; same sum as its own check.
      select e.capacity is not null
             and coalesce(e.spots_taken, 0) + (
                   select count(*)
                     from public.rsvps r
                    where r.event_id = e.id
                      and r.status = 'offered'
                      and r.user_id is distinct from p_profile_id
                 ) >= e.capacity
        into v_full
        from public.events e
       where e.id = p_event_id;

      if v_full and not p_force then
        return 'capacity_exceeded';
      end if;

      update public.events
         set spots_taken = coalesce(spots_taken, 0) + 1, updated_at = now()
       where id = p_event_id;
    end if;

    insert into public.rsvps (event_id, user_id, status, checked_in_at)
    values (p_event_id, p_profile_id, 'confirmed', now())
    on conflict (event_id, user_id)
    do update set status = excluded.status,
                  checked_in_at = excluded.checked_in_at,
                  offer_expires_at = null,
                  updated_at = now()
    returning id into v_rsvp_id;
  end if;

  -- Recorded only when it's what let them in: someone with a portal
  -- signature has no use for a paper note. The first record stands.
  if coalesce(p_paper_waiver, false) and not v_signed then
    insert into public.event_paper_waivers (rsvp_id, event_id, recorded_by, recorded_by_name)
    values (
      v_rsvp_id,
      p_event_id,
      auth.uid(),
      coalesce(
        (select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email)
           from public.profiles p
          where p.id = auth.uid()),
        'Unknown'
      )
    )
    on conflict (rsvp_id) do nothing;
  end if;

  return 'confirmed';
end $function$;

revoke all on function public.admin_upsert_walkup_rsvp(bigint, uuid, boolean, boolean) from public, anon;
grant execute on function public.admin_upsert_walkup_rsvp(bigint, uuid, boolean, boolean) to authenticated;

-- ---- 3. Check-in time comes from the database -------------------------------------
create or replace function public.stamp_checked_in_at()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if new.checked_in_at is not null
     and (tg_op = 'INSERT' or new.checked_in_at is distinct from old.checked_in_at) then
    new.checked_in_at := now();
  end if;
  return new;
end $function$;

revoke all on function public.stamp_checked_in_at() from public, anon, authenticated;

drop trigger if exists rsvps_stamp_checked_in_at on public.rsvps;
create trigger rsvps_stamp_checked_in_at
  before insert or update of checked_in_at on public.rsvps
  for each row execute function public.stamp_checked_in_at();

drop trigger if exists volunteer_signups_stamp_checked_in_at on public.volunteer_signups;
create trigger volunteer_signups_stamp_checked_in_at
  before insert or update of checked_in_at on public.volunteer_signups
  for each row execute function public.stamp_checked_in_at();

commit;

-- =============================================================================
-- 2026-09-30 — Cancelling or restoring an event: admins and the chapter's
--              lead only
-- =============================================================================
-- Someone who only leads an event (events.lead_user_id) keeps the rest of
-- can_manage_event — roster, check-in, walk-ups, volunteers, editing,
-- removing people, waitlist offers, printing — but can no longer cancel it
-- or restore it once cancelled: both email everyone registered.
-- can_manage_event itself and every policy built on it are unchanged; this
-- is one trigger on the status column, the same shape as
-- events_chapter_guard.
--
-- Run 2026-09-30, before the matching code was pushed to main. The code
-- also hides Cancel and Restore from an event's own lead and refuses them
-- in the actions; this is the database's own refusal. Trusted contexts (no signed-in user) are exempt.
-- No new tables, so no new grants. Safe to re-run.

begin;

create or replace function public.events_cancel_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null then
    return new;
  end if;
  -- Into 'cancelled' (cancel) or out of it (restore).
  if (new.status = 'cancelled') is distinct from (old.status = 'cancelled')
     and not public.can_manage_chapter(old.chapter) then
    raise exception 'Only an admin or the chapter''s lead can cancel or restore an event' using errcode = '42501';
  end if;
  return new;
end $function$;

drop trigger if exists events_cancel_guard on public.events;
create trigger events_cancel_guard
  before update of status on public.events
  for each row execute function public.events_cancel_guard();

revoke all on function public.events_cancel_guard() from public, anon, authenticated;

commit;

-- =============================================================================
-- 2026-09-30 — Leads named before they have an account are assigned when
--              the account arrives
-- =============================================================================
-- Events are created months ahead with a lead's name and email typed in,
-- often before that person has a portal account — so lead_user_id stays
-- null and they have no access. assign_lead_events(user) closes that gap:
-- it assigns the account to every event where
--   * lead_email is EXACTLY the account's email (case and surrounding spaces
--     aside — no partial or name matching),
--   * nobody is assigned yet (an existing assignment is never overwritten),
--   * the event is upcoming and not cancelled.
-- It runs at two moments (app code):
--   * when an admin-side action creates the account — an invite, a walk-up,
--     the volunteer import (service role);
--   * the first time an account signs in through an emailed link
--     (/auth/confirm) — a self sign-up's confirmation, or an account made
--     earlier that was never used. "First time" is
--     profiles.lead_events_checked_at, stamped by that run. Accounts that
--     have already signed in are stamped here, so they are never swept up
--     later: for them the event form's "has an account — assign" is the way.
-- The email has to be trustworthy: an account an admin-side action made
-- for that address (the service-role run), or one whose own sign-in through
-- an emailed link proved it. A self sign-up that hasn't confirmed its email
-- gets nothing until it does. Someone whose access was removed gets
-- nothing.
--
-- Every assignment is kept in event_lead_auto_assignments (who, which
-- event, when) — shown on the event page beside the lead and listed in the
-- daily digest's "For information" lines.
--
-- Run 2026-09-30, before the matching code was pushed to main. One new
-- table, with its grants below. Safe to re-run.

begin;

alter table public.profiles
  add column if not exists lead_events_checked_at timestamptz;

-- Accounts already in use: not "signing in for the first time" ever again.
update public.profiles p
   set lead_events_checked_at = now()
  from auth.users u
 where u.id = p.id
   and u.last_sign_in_at is not null
   and p.lead_events_checked_at is null;

create table if not exists public.event_lead_auto_assignments (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  -- Kept as text too, so the record still reads after the person is removed.
  user_id uuid references auth.users(id) on delete set null,
  person_name text not null,
  email text not null,
  assigned_at timestamptz not null default now()
);

create index if not exists event_lead_auto_assignments_event_idx
  on public.event_lead_auto_assignments (event_id);

alter table public.event_lead_auto_assignments enable row level security;

-- Whoever manages the event sees how its lead came to be assigned. No
-- insert, update or delete policy: only assign_lead_events writes.
drop policy if exists event_lead_auto_assignments_select_managed on public.event_lead_auto_assignments;
create policy event_lead_auto_assignments_select_managed on public.event_lead_auto_assignments
  for select to authenticated
  using (public.can_manage_event(event_id));

revoke all on public.event_lead_auto_assignments from anon;
revoke all on public.event_lead_auto_assignments from authenticated;
grant select on public.event_lead_auto_assignments to authenticated;
-- The daily digest reads them with the service role.
grant all on public.event_lead_auto_assignments to service_role;
-- Only the function below inserts, as the table's owner.
revoke all on sequence public.event_lead_auto_assignments_id_seq from anon, authenticated;
grant usage, select on sequence public.event_lead_auto_assignments_id_seq to service_role;

-- Returns how many events were assigned. A signed-in caller can only run it
-- for themselves, and only their first run does anything; the service role
-- (account creation) can run it for anyone, any number of times.
create or replace function public.assign_lead_events(p_user_id uuid default auth.uid())
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_email text;
  v_name text;
  v_count integer := 0;
begin
  if p_user_id is null then
    return 0;
  end if;
  if auth.uid() is not null then
    if auth.uid() <> p_user_id then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
    -- First sign-in only: claim the stamp, or stop.
    update public.profiles
       set lead_events_checked_at = now()
     where id = p_user_id and lead_events_checked_at is null;
    if not found then
      return 0;
    end if;
  end if;

  select lower(btrim(u.email)),
         coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), btrim(u.email))
    into v_email, v_name
    from auth.users u
    join public.profiles p on p.id = u.id
   where u.id = p_user_id
     and p.access_removed_at is null
     -- The service role only runs this for accounts admins created; a
     -- signed-in caller's email must be confirmed.
     and (auth.uid() is null or u.email_confirmed_at is not null);
  if coalesce(v_email, '') = '' then
    return 0;
  end if;

  with assigned as (
    update public.events e
       set lead_user_id = p_user_id, updated_at = now()
     where e.lead_user_id is null
       and lower(btrim(e.lead_email)) = v_email
       and coalesce(e.ends_at, e.starts_at) >= now()
       and coalesce(e.status, 'scheduled') <> 'cancelled'
    returning e.id
  )
  insert into public.event_lead_auto_assignments (event_id, user_id, person_name, email)
  select a.id, p_user_id, v_name, v_email from assigned a;
  get diagnostics v_count = row_count;
  return v_count;
end $function$;

revoke all on function public.assign_lead_events(uuid) from public, anon;
grant execute on function public.assign_lead_events(uuid) to authenticated, service_role;

commit;

-- =============================================================================
-- 2026-10-06 — One profile per email: profiles.email stored normalized,
--              unique on lower(btrim(email))
-- =============================================================================
-- Run 2026-10-06, after the matching code was pushed to main.
--
-- profiles.email had no uniqueness of its own: one account per email was
-- only true because profiles.id is the auth user's id and Supabase Auth
-- allows one account per email. Nothing stopped a profile's email from
-- matching another profile's in a different case or with stray spaces.
-- Checked on 2026-10-06 before this was written: no duplicates, no profile
-- whose email differs from its login email, and no index on email at all
-- (profiles_pkey only).
--
-- 1. profiles_normalize_email (BEFORE INSERT OR UPDATE OF email): stores
--    lower(btrim(email)), and a blank email as null so blanks can't collide.
-- 2. Existing rows rewritten the same way (a no-op for rows already
--    normalized).
-- 3. profiles_email_normalized_key: unique on lower(btrim(email)) where
--    email is not null. On the expression, not the column, so it holds even
--    if the trigger is ever dropped.
--
-- 4. auth_user_id_by_email(email): the auth user id for a login email, for
--    the service role only. The walk-up uses it when no profile has the
--    email, so someone whose profile email drifted from their login email
--    is linked, not refused by Supabase Auth as "already registered"
--    (lib/profile-lookup.ts).
--
-- Every lookup by email in the app now escapes LIKE wildcards
-- (lib/profile-email.ts), and the profile page no longer lets people edit
-- their email (it's their login email).
--
-- Can be run before or after the matching code: without 4, the walk-up
-- just doesn't find drifted accounts, as before.
--
-- Existing table, no new tables, so no new table grants. Safe to re-run. One
-- transaction: if step 3 finds a duplicate, nothing is applied.

begin;

-- ---- 1. Store it normalized ----------------------------------------------------
create or replace function public.profiles_normalize_email()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  new.email := nullif(lower(btrim(new.email)), '');
  return new;
end $function$;

revoke all on function public.profiles_normalize_email() from public, anon, authenticated;

drop trigger if exists profiles_normalize_email on public.profiles;
create trigger profiles_normalize_email
  before insert or update of email on public.profiles
  for each row execute function public.profiles_normalize_email();

-- ---- 2. Existing rows ----------------------------------------------------------
update public.profiles
   set email = nullif(lower(btrim(email)), '')
 where email is distinct from nullif(lower(btrim(email)), '');

-- ---- 3. One profile per email --------------------------------------------------
create unique index if not exists profiles_email_normalized_key
  on public.profiles (lower(btrim(email)))
  where email is not null;

-- ---- 4. Login email -> auth user id (service role only) -----------------------
create or replace function public.auth_user_id_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path to ''
as $function$
  select u.id
    from auth.users u
   where lower(btrim(u.email)) = lower(btrim(p_email))
   order by u.created_at
   limit 1
$function$;

revoke all on function public.auth_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.auth_user_id_by_email(text) to service_role;

commit;

-- =============================================================================
-- 2026-10-06 — Finding people already in the system from an event's roster
-- =============================================================================
-- Run 2026-10-06, after the matching code was pushed to main.
--
-- The roster's Add walk-up and Add volunteer forms can search existing
-- people by name or email instead of retyping their details: mostly for
-- adding someone to a past event who was missed at check-in. Picking a
-- person fills the form's email; everything after that (waiver, missing
-- details, approval, registration and practical-check gates, capacity) is
-- the forms' existing flow, unchanged.
--
-- event_person_candidates(event, query): for whoever manages the event
-- (can_manage_event). At most 10, 2+ characters, LIKE wildcards escaped.
-- The same limit as the event lead picker (event_lead_candidates), so it
-- can't be used to list every member's contact details: an admin finds
-- anyone; anyone else finds people whose home chapter is the event's or
-- one they lead, and people who have attended or volunteered at one of the
-- event's chapter's events. Anyone else can still be added by typing their
-- exact email, as before. People whose access was removed aren't found.
-- Returns name, email and chapter only, plus their RSVP status for this
-- event if they have one.
--
-- A function, no new tables, so no new table grants. Safe to re-run.

create or replace function public.event_person_candidates(p_event_id bigint, p_query text)
returns table (
  id uuid,
  first_name text,
  last_name text,
  email text,
  chapter text,
  rsvp_status text
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_q text := btrim(coalesce(p_query, ''));
  v_pattern text;
  v_is_admin boolean := public.is_admin();
  v_event_chapter text;
  v_led text[];
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if length(v_q) < 2 then
    return;
  end if;
  v_pattern := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  select e.chapter into v_event_chapter from public.events e where e.id = p_event_id;
  select p.led_chapters into v_led from public.profiles p where p.id = auth.uid();

  return query
    select p.id, p.first_name, p.last_name, p.email, p.chapter,
           (select r.status from public.rsvps r where r.event_id = p_event_id and r.user_id = p.id)
      from public.profiles p
     where p.access_removed_at is null
       and (
             p.first_name ilike v_pattern
             or p.last_name ilike v_pattern
             or p.email ilike v_pattern
             or concat_ws(' ', p.first_name, p.last_name) ilike v_pattern
           )
       and (
             v_is_admin
             or p.chapter = v_event_chapter
             or p.chapter = any(coalesce(v_led, '{}'::text[]))
             or exists (
               select 1 from public.rsvps r join public.events e on e.id = r.event_id
                where r.user_id = p.id and r.status = 'confirmed' and e.chapter = v_event_chapter
             )
             or exists (
               select 1 from public.volunteer_signups s
                 join public.volunteer_opportunities vo on vo.id = s.opportunity_id
                 join public.events e on e.id = vo.event_id
                where s.user_id = p.id and s.status = 'confirmed' and e.chapter = v_event_chapter
             )
           )
     order by p.first_name nulls last, p.last_name nulls last
     limit 10;
end $function$;

revoke all on function public.event_person_candidates(bigint, text) from public, anon;
grant execute on function public.event_person_candidates(bigint, text) to authenticated;

-- =============================================================================
-- 2026-10-06 — Recording a past event: gates judged as of the shift's date,
--              no signing after the event, "No waiver on file"
-- =============================================================================
-- Run 2026-10-06, after the matching code was pushed to main.
--
-- Adding people to an event after it happened (someone missed at check-in)
-- exposed three things written with upcoming events in mind:
--
-- 1. Practical instruction check, as of the shift's date. The shift block
--    (volunteer_signups_practical_check_guard) read the person's latest
--    check as of TODAY. For a past shift that accepted someone who only
--    passed after instructing, and refused someone who had passed then but
--    failed a later check. It now reads the latest check dated on or before
--    the shift's date (event time zone): latest_practical_check_outcome
--    (user, as_of). For an upcoming shift that's the same answer as before.
--    The admin override with a recorded reason is unchanged.
--
-- 2. Volunteer registration, as of the shift's date. The registration gate
--    (volunteer_signups_registration_guard), the signup blocker's
--    'not_registered' and the roster's "Not registered" flag
--    (event_unregistered_volunteer_ids) asked whether they're registered
--    NOW. They now ask whether they had registered on or before the shift's
--    date (volunteer_registered_by): someone registered since needs the
--    admin override and its reason, like anyone unregistered. The override
--    never signs a waiver or marks anyone registered. For an upcoming shift
--    nothing changes. The shift's date rather than the event's first day, so
--    a volunteer registering on day 2 of a retreat can still take a day-3
--    shift.
--
-- 3. No waiver on file. Once an event has ended (event_has_ended: past
--    ends_at; with no end time, a later day than it started, in its time
--    zone — the same line the roster's "after the event" uses), the walk-up
--    form no longer offers signing in the portal: the person isn't there,
--    and a signature typed then would count as their waiver for the whole
--    year. (Enforced in addWalkupRsvpAction, which is what records walk-up
--    signatures.) Their options are a waiver already signed, a paper waiver
--    the lead holds (event_paper_waivers, this event only), or, new, "No
--    waiver on file": admin_upsert_walkup_rsvp(p_no_waiver) records the
--    attendance and an event_no_waiver_records row (who recorded it, when).
--    That row is not a signature and satisfies nothing: has_signed_event_
--    waiver, the RSVP and shift gates and the annual waiver all ignore it.
--    The roster flags the person and the daily digest lists them.
--    Refused for an event that hasn't ended.
--
-- One new table (event_no_waiver_records): RLS, one select policy for
-- whoever manages the event, grants to match; no sequence. Safe to re-run.
-- One transaction.

begin;

-- ---- 1. Practical check as of the shift's date ---------------------------------------
-- The latest check dated on or before p_as_of, or null for none. Internal.
create or replace function public.latest_practical_check_outcome(p_user_id uuid, p_as_of date)
returns text
language sql
security definer
set search_path to 'public'
stable
as $function$
  select c.outcome from public.practical_instruction_checks c
   where c.user_id = p_user_id
     and c.checked_on <= p_as_of
   order by c.checked_on desc, c.recorded_at desc
   limit 1;
$function$;

revoke all on function public.latest_practical_check_outcome(uuid, date) from public, anon, authenticated;

-- The day a shift falls on, in its event's time zone. Internal.
create or replace function public.opportunity_shift_date(p_opportunity_id bigint)
returns date
language sql
security definer
set search_path to 'public'
stable
as $function$
  select (vo.shift_start at time zone e.timezone)::date
    from public.volunteer_opportunities vo
    join public.events e on e.id = vo.event_id
   where vo.id = p_opportunity_id;
$function$;

revoke all on function public.opportunity_shift_date(bigint) from public, anon, authenticated;

-- Same as the 2026-09-25 version apart from the check being read as of the
-- shift's date, and saying so when they only passed later.
create or replace function public.volunteer_signups_practical_check_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_needs_check boolean;
  v_shift_date date;
  v_outcome text;
  v_passed_later boolean;
  v_override text := nullif(btrim(coalesce(current_setting('ftgf.practical_check_override', true), '')), '');
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;

  select e.requires_health_history and rt.key in ('fishing_instructor', 'lead_fly_fishing_instructor')
    into v_needs_check
    from public.volunteer_opportunities vo
    join public.events e on e.id = vo.event_id
    left join public.volunteer_role_types rt on rt.id = vo.role_type_id
   where vo.id = new.opportunity_id;
  if not coalesce(v_needs_check, false) then
    return new;
  end if;

  v_shift_date := public.opportunity_shift_date(new.opportunity_id);
  v_outcome := public.latest_practical_check_outcome(new.user_id, v_shift_date);
  if v_outcome = 'passed' then
    return new;
  end if;
  v_passed_later := public.latest_practical_check_outcome(new.user_id) = 'passed';

  if v_override is not null and public.is_admin() then
    new.practical_check_override_reason := v_override;
    new.practical_check_override_by := auth.uid();
    new.practical_check_override_at := now();
    return new;
  end if;

  raise exception '%', case
    when auth.uid() is not null and new.user_id = auth.uid() then
      'This shift is fishing instruction at a retreat or on-the-water event, which needs a practical instruction check first — 45 minutes on the water with an experienced instructor. Contact your chapter lead to set one up.'
    else
      'This person hadn''t passed a practical instruction check by this shift''s date' ||
        case
          when v_passed_later then ' (they passed one later)'
          when v_outcome is not null then ' (their latest check by then wasn''t a pass)'
          else ''
        end ||
        ', which instructor shifts at this event need.' ||
        case when public.is_admin() then ' You can add them anyway with a reason.'
             else ' Only an admin can override that.' end
  end
  using errcode = 'P0001', hint = 'practical_check_required';
end $function$;

-- ---- 2. Registration as of the shift's date ------------------------------------------
-- Had they completed volunteer registration on or before the shift's date
-- (event time zone)? Internal.
create or replace function public.volunteer_registered_by(p_user_id uuid, p_opportunity_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select exists (
    select 1
      from public.volunteers v
      join public.volunteer_opportunities vo on vo.id = p_opportunity_id
      join public.events e on e.id = vo.event_id
     where v.user_id = p_user_id
       and v.registered_at is not null
       and (v.registered_at at time zone e.timezone)::date <= (vo.shift_start at time zone e.timezone)::date
  );
$function$;

revoke all on function public.volunteer_registered_by(uuid, bigint) from public, anon, authenticated;

-- Same as the 2026-09-29 version apart from registration being judged as of
-- the shift's date.
create or replace function public.volunteer_signups_registration_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_override text := nullif(btrim(coalesce(current_setting('ftgf.registration_override', true), '')), '');
  v_registered_now boolean;
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;

  if public.volunteer_registered_by(new.user_id, new.opportunity_id) then
    return new;
  end if;

  if v_override is not null and public.is_admin() then
    new.registration_override_reason := v_override;
    new.registration_override_by := auth.uid();
    new.registration_override_at := now();
    return new;
  end if;

  v_registered_now := exists (
    select 1 from public.volunteers where user_id = new.user_id and registered_at is not null
  );

  raise exception '%', case
    when auth.uid() is not null and new.user_id = auth.uid() then
      'Complete your volunteer registration before signing up for a shift — it''s where this year''s volunteer waiver is signed.'
    else
      case when v_registered_now
        then 'This person completed volunteer registration (where this year''s volunteer waiver is signed) only after this shift''s date.'
        else 'This person hasn''t completed volunteer registration, where this year''s volunteer waiver is signed.'
      end ||
      case when public.is_admin() then ' You can add them anyway with a reason.'
           else ' Only an admin can add them anyway.' end
  end
  using errcode = 'P0001', hint = 'registration_required';
end $function$;

-- Same as the 2026-09-29 version apart from 'not_registered' being judged as
-- of the shift's date.
create or replace function public.volunteer_signup_blocker(p_user_id uuid, p_opportunity_id bigint)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_role_type_id bigint;
  v_event_id bigint;
begin
  if not exists (
    select 1 from public.volunteers where user_id = p_user_id and status = 'approved'
  ) then
    return 'not_approved';
  end if;

  select vo.role_type_id, vo.event_id into v_role_type_id, v_event_id
    from public.volunteer_opportunities vo
   where vo.id = p_opportunity_id;
  if not found then
    return 'not_found';
  end if;

  -- A role with no role_type_id ("Custom / other") is open to any approved
  -- volunteer, same as isRoleEligible.
  if v_role_type_id is not null and not exists (
    select 1 from public.volunteer_role_approvals
     where volunteer_id = p_user_id
       and role_type_id = v_role_type_id
       and revoked_at is null
  ) then
    return 'role_not_approved';
  end if;

  if not public.volunteer_registered_by(p_user_id, p_opportunity_id) then
    return 'not_registered';
  end if;

  if not public.has_signed_event_waiver(p_user_id, v_event_id, 'volunteer') then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_user_id, v_event_id) is not null then
    return 'registration_incomplete';
  end if;

  return null;
end $function$;

-- Same as the 2026-09-29 version apart from "registered" meaning by the
-- shift's date.
create or replace function public.event_unregistered_volunteer_ids(p_event_id bigint)
returns setof uuid
language sql
security definer
set search_path to 'public'
stable
as $function$
  select distinct s.user_id
    from public.volunteer_signups s
    join public.volunteer_opportunities vo on vo.id = s.opportunity_id
   where public.can_manage_event(p_event_id)
     and vo.event_id = p_event_id
     and s.status = 'confirmed'
     and not public.volunteer_registered_by(s.user_id, s.opportunity_id);
$function$;

revoke all on function public.event_unregistered_volunteer_ids(bigint) from public, anon;
grant execute on function public.event_unregistered_volunteer_ids(bigint) to authenticated;

-- ---- 3a. Has the event ended? ---------------------------------------------------------
-- Past its ends_at; with no end time, a later day (event time zone) than it
-- started. The roster's "after the event" label draws the same line.
create or replace function public.event_has_ended(p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case
           when e.ends_at is not null then e.ends_at < now()
           else (now() at time zone e.timezone)::date > (e.starts_at at time zone e.timezone)::date
         end
    from public.events e
   where e.id = p_event_id;
$function$;

revoke all on function public.event_has_ended(bigint) from public, anon, authenticated;

-- ---- 3b. No waiver on file --------------------------------------------------------------
create table if not exists public.event_no_waiver_records (
  rsvp_id bigint primary key references public.rsvps(id) on delete cascade,
  event_id bigint not null references public.events(id) on delete cascade,
  -- Who recorded the attendance without a waiver. The name is kept as it
  -- was then, so the roster still says who after that person is removed.
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_by_name text not null,
  recorded_at timestamptz not null default now()
);

create index if not exists event_no_waiver_records_event_idx
  on public.event_no_waiver_records (event_id);
create index if not exists event_no_waiver_records_recorded_idx
  on public.event_no_waiver_records (recorded_at);

alter table public.event_no_waiver_records enable row level security;

-- Whoever manages the event sees them on the roster. No insert, update or
-- delete policy: only admin_upsert_walkup_rsvp writes.
drop policy if exists event_no_waiver_records_select_managed on public.event_no_waiver_records;
create policy event_no_waiver_records_select_managed on public.event_no_waiver_records
  for select to authenticated
  using (public.can_manage_event(event_id));

revoke all on public.event_no_waiver_records from anon;
revoke all on public.event_no_waiver_records from authenticated;
grant select on public.event_no_waiver_records to authenticated;
-- The daily digest lists them with the service role.
grant all on public.event_no_waiver_records to service_role;

-- ---- 3c. Walk-ups: "No waiver on file" on an ended event ------------------------------
drop function if exists public.admin_upsert_walkup_rsvp(bigint, uuid, boolean, boolean);

-- Same as the 2026-09-30 version apart from p_no_waiver.
create or replace function public.admin_upsert_walkup_rsvp(
  p_event_id bigint,
  p_profile_id uuid,
  p_force boolean default false,
  p_paper_waiver boolean default false,
  p_no_waiver boolean default false
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rsvp_id bigint;
  v_existing_status text;
  v_signed boolean;
  v_claimed boolean;
  v_full boolean;
  v_recorder_name text;
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'Only someone who manages this event can add walk-ups';
  end if;

  if not exists (
    select 1 from public.events where id = p_event_id and status = 'scheduled'
  ) then
    raise exception 'Event is not scheduled';
  end if;

  if coalesce(p_no_waiver, false) and not public.event_has_ended(p_event_id) then
    raise exception '"No waiver on file" is only for an event that has ended';
  end if;

  select id, status into v_rsvp_id, v_existing_status
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  -- A signature in the portal, a paper waiver or a no-waiver record being
  -- recorded now, or one already recorded for this RSVP.
  v_signed := public.has_signed_event_waiver(p_profile_id, p_event_id, 'participant');
  if not v_signed
     and not coalesce(p_paper_waiver, false)
     and not coalesce(p_no_waiver, false)
     and not exists (select 1 from public.event_paper_waivers w where w.rsvp_id = v_rsvp_id)
     and not exists (select 1 from public.event_no_waiver_records w where w.rsvp_id = v_rsvp_id) then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_profile_id, p_event_id) is not null then
    return 'registration_incomplete';
  end if;

  if v_existing_status = 'confirmed' then
    update public.rsvps
       set checked_in_at = now(), updated_at = now()
     where id = v_rsvp_id;
  else
    v_claimed := public.try_claim_event_spot(p_event_id, p_profile_id);

    if not v_claimed then
      -- try_claim_event_spot refuses an unpublished event as well as a full
      -- one (it still holds the event's row lock). Only a full one is
      -- 'capacity_exceeded'; same sum as its own check.
      select e.capacity is not null
             and coalesce(e.spots_taken, 0) + (
                   select count(*)
                     from public.rsvps r
                    where r.event_id = e.id
                      and r.status = 'offered'
                      and r.user_id is distinct from p_profile_id
                 ) >= e.capacity
        into v_full
        from public.events e
       where e.id = p_event_id;

      if v_full and not p_force then
        return 'capacity_exceeded';
      end if;

      update public.events
         set spots_taken = coalesce(spots_taken, 0) + 1, updated_at = now()
       where id = p_event_id;
    end if;

    insert into public.rsvps (event_id, user_id, status, checked_in_at)
    values (p_event_id, p_profile_id, 'confirmed', now())
    on conflict (event_id, user_id)
    do update set status = excluded.status,
                  checked_in_at = excluded.checked_in_at,
                  offer_expires_at = null,
                  updated_at = now()
    returning id into v_rsvp_id;
  end if;

  v_recorder_name := coalesce(
    (select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email)
       from public.profiles p
      where p.id = auth.uid()),
    'Unknown'
  );

  -- Recorded only when it's what let them in: someone with a portal
  -- signature has no use for a paper note. The first record stands. A paper
  -- waiver wins over "no waiver on file" if both are sent.
  if coalesce(p_paper_waiver, false) and not v_signed then
    insert into public.event_paper_waivers (rsvp_id, event_id, recorded_by, recorded_by_name)
    values (v_rsvp_id, p_event_id, auth.uid(), v_recorder_name)
    on conflict (rsvp_id) do nothing;
  elsif coalesce(p_no_waiver, false) and not v_signed
        and not exists (select 1 from public.event_paper_waivers w where w.rsvp_id = v_rsvp_id) then
    insert into public.event_no_waiver_records (rsvp_id, event_id, recorded_by, recorded_by_name)
    values (v_rsvp_id, p_event_id, auth.uid(), v_recorder_name)
    on conflict (rsvp_id) do nothing;
  end if;

  return 'confirmed';
end $function$;

revoke all on function public.admin_upsert_walkup_rsvp(bigint, uuid, boolean, boolean, boolean) from public, anon;
grant execute on function public.admin_upsert_walkup_rsvp(bigint, uuid, boolean, boolean, boolean) to authenticated;

commit;

-- =============================================================================
-- 2026-10-06 — profiles.email is the login email: only trusted roles change it
-- =============================================================================
-- Run 2026-10-06, after the matching code was pushed to main.
--
-- profiles.email is the email someone logs in with. The profile page and
-- the volunteer registration form now show it read-only and never send it,
-- but the Data API still let a signed-in user change their own row's email,
-- so it could drift from their login email. Walk-ups and invites look
-- people up by it, so a drifted email links the wrong person, or nobody.
--
-- profiles_protect_login_email (BEFORE UPDATE): raises when email changes
-- and current_user is neither service_role nor postgres. Allowed, as before:
--   * the service-role paths that write it: a new walk-up's account
--     (addWalkupRsvpAction), the volunteer backfill (volunteer-admin.ts) and
--     the volunteer import (volunteer-import.ts);
--   * SECURITY DEFINER functions owned by postgres (current_user is the
--     owner inside them) and the SQL editor.
-- handle_new_user INSERTs the row, so it never reaches this UPDATE trigger.
--
-- Deliberately a trigger, not a column-level grant: revoking UPDATE (email)
-- does nothing while authenticated holds table-wide UPDATE, and replacing
-- that with per-column grants would make every column added to profiles
-- later silently uneditable until someone remembered to grant it.
--
-- Order against profiles_normalize_email (2026-10-06 "One profile per
-- email"): BEFORE row triggers fire in name order, and
-- profiles_normalize_email < profiles_protect_login_email, so this one
-- compares the already-normalized value. Re-sending the same email in a
-- different case or with spaces is no change and passes. The two never
-- fight: one rewrites NEW.email, the other only reads it.
--
-- Changing someone's login email properly (auth.updateUser with
-- confirmation) is in BACKLOG.md.
--
-- No new tables, so no new grants. Safe to re-run.

create or replace function public.profiles_protect_login_email()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if new.email is distinct from old.email
     and current_user not in ('service_role', 'postgres') then
    raise exception 'The email on a profile is the email they log in with, so it can only be changed through the login (auth) flow, not by editing the profile.'
      using errcode = '42501', hint = 'login_email_protected';
  end if;
  return new;
end $function$;

revoke all on function public.profiles_protect_login_email() from public, anon, authenticated;

drop trigger if exists profiles_protect_login_email on public.profiles;
create trigger profiles_protect_login_email
  before update on public.profiles
  for each row execute function public.profiles_protect_login_email();

-- =============================================================================
-- 2026-10-06 — Welcome email for accounts created at a walk-up
-- =============================================================================
-- Run 2026-10-06, and the catch-up sent to the nine from Knot Just Fly
-- Tying the same day.
--
-- A walk-up for someone with no account creates one for them (confirmed,
-- with a random password nobody knows), so they have an account they don't
-- know about and can't use. They now get a short welcome from the chapter
-- with a one-time set-password link (lib/walkup-welcome.ts). An expired link
-- lands on /auth/error, which lets them send themselves a new one.
--
-- walkup_welcome_emails: one row per account, the record that it's been
-- sent (or is waiting to be).
--   * source 'walkup': added by addWalkupRsvpAction when it creates the
--     account. The daily 15:00 UTC reminders job sends these the morning
--     after the event's last day (event time zone), up to 7 days after it,
--     skipping anyone who has signed in since (setting a password signs you
--     in) or whose access was removed. A failed send is retried on the next
--     run, up to 3 attempts.
--   * source 'catch_up': written by an admin's send from Setup → Walk-up
--     welcome emails, for accounts made before this existed (or ones the
--     automatic send couldn't reach). Stamped sent_at on success; a failed
--     one keeps last_error and shows on the list again.
-- No foreign key on user_id, like email_preference_tokens: one would count
-- as a reference in "Remove person" (person_other_references). sent_by is a
-- "who did it" column and does reference auth.users.
--
-- walkup_welcome_candidates(): the catch-up list. Walk-up-created accounts
-- (email confirmed within seconds of being created, never sent a
-- confirmation, not invited, with an RSVP created within 10 minutes of the
-- account) that have never signed in, still have access, haven't been sent
-- the welcome, and aren't still waiting for their automatic send. A queued
-- walk-up that failed 3 times, or was added more than a week after its
-- event, shows here rather than falling through.
-- walkup_welcome_due(now): the automatic sends due at that moment.
-- Both service role only.
--
-- One new table: RLS on, no policies; nobody but the service role reads or
-- writes it. Safe to re-run.

begin;

create table if not exists public.walkup_welcome_emails (
  user_id uuid primary key,
  event_id bigint references public.events(id) on delete set null,
  source text not null check (source in ('walkup', 'catch_up')),
  queued_at timestamptz not null default now(),
  sent_at timestamptz,
  sent_by uuid references auth.users(id) on delete set null,
  attempts integer not null default 0,
  last_error text
);

create index if not exists walkup_welcome_emails_unsent_idx
  on public.walkup_welcome_emails (queued_at)
  where sent_at is null;

alter table public.walkup_welcome_emails enable row level security;

revoke all on public.walkup_welcome_emails from anon;
revoke all on public.walkup_welcome_emails from authenticated;
grant all on public.walkup_welcome_emails to service_role;

create or replace function public.walkup_welcome_candidates()
returns table (
  user_id uuid,
  email text,
  first_name text,
  last_name text,
  event_id bigint,
  event_name text,
  event_starts_at timestamptz,
  event_ends_at timestamptz,
  event_timezone text,
  lead_name text,
  chapter_name text,
  account_created_at timestamptz
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select u.id, p.email, p.first_name, p.last_name,
         e.id, e.name, e.starts_at, e.ends_at, e.timezone, e.lead_name,
         coalesce(c.display_name, c.name, e.chapter),
         u.created_at
    from auth.users u
    join public.profiles p on p.id = u.id
    join lateral (
      select r.event_id
        from public.rsvps r
       where r.user_id = u.id
         and r.created_at between u.created_at - interval '1 minute' and u.created_at + interval '10 minutes'
       order by r.created_at
       limit 1
    ) w on true
    join public.events e on e.id = w.event_id
    left join public.chapters c on c.name = e.chapter
   where u.last_sign_in_at is null
     and u.invited_at is null
     and u.confirmation_sent_at is null
     and u.email_confirmed_at is not null
     and u.email_confirmed_at - u.created_at < interval '10 seconds'
     and p.access_removed_at is null
     and coalesce(p.email, '') <> ''
     -- Not already sent, and not still waiting for its automatic send (a
     -- queued walk-up that failed 3 times or is past its week shows here).
     and not exists (
       select 1 from public.walkup_welcome_emails x
        where x.user_id = u.id
          and (
            x.sent_at is not null
            or (x.source = 'walkup'
                and x.attempts < 3
                and (now() at time zone e.timezone)::date
                    <= (coalesce(e.ends_at, e.starts_at) at time zone e.timezone)::date + 7)
          )
     )
   order by e.starts_at, p.first_name, p.last_name;
$function$;

revoke all on function public.walkup_welcome_candidates() from public, anon, authenticated;
grant execute on function public.walkup_welcome_candidates() to service_role;

create or replace function public.walkup_welcome_due(p_now timestamptz)
returns table (
  user_id uuid,
  email text,
  first_name text,
  last_name text,
  event_id bigint,
  event_name text,
  event_starts_at timestamptz,
  event_ends_at timestamptz,
  event_timezone text,
  lead_name text,
  chapter_name text,
  account_created_at timestamptz
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select u.id, p.email, p.first_name, p.last_name,
         e.id, e.name, e.starts_at, e.ends_at, e.timezone, e.lead_name,
         coalesce(c.display_name, c.name, e.chapter),
         u.created_at
    from public.walkup_welcome_emails x
    join auth.users u on u.id = x.user_id
    join public.profiles p on p.id = x.user_id
    join public.events e on e.id = x.event_id
    left join public.chapters c on c.name = e.chapter
   where x.source = 'walkup'
     and x.sent_at is null
     and x.attempts < 3
     and u.last_sign_in_at is null
     and p.access_removed_at is null
     and coalesce(p.email, '') <> ''
     -- The morning after the event's last day, in its own time zone, and
     -- no more than a week after it.
     and (p_now at time zone e.timezone)::date > (coalesce(e.ends_at, e.starts_at) at time zone e.timezone)::date
     and (p_now at time zone e.timezone)::date <= (coalesce(e.ends_at, e.starts_at) at time zone e.timezone)::date + 7
   order by x.queued_at;
$function$;

revoke all on function public.walkup_welcome_due(timestamptz) from public, anon, authenticated;
grant execute on function public.walkup_welcome_due(timestamptz) to service_role;

commit;

-- =============================================================================
-- 2026-10-08 — Certification uploads: images and PDFs only, 10 MB
-- =============================================================================
-- Run 2026-10-08, before the matching code was pushed to main.
--
-- Volunteers can now add a First Aid/CPR/AED certification from the
-- Volunteer page (not only inside registration), and admins open the file
-- and mark it verified from Volunteers → Certifications or a volunteer's
-- page (lib/certifications.ts). Nothing about who can read or write
-- changes: the existing volunteer_certifications policies (own and admin)
-- and the bucket's storage policies already cover it, and the verify step
-- uses the existing admin update policy.
--
-- The volunteer-certifications bucket was created with no limits, so the
-- browser's "images or PDF" filter was the only check. Now the bucket
-- itself refuses anything else, and anything over 10 MB (the forms check
-- the same, so the message is a clear one). Phone photos come as JPEG,
-- PNG, HEIC/HEIF or WebP.
--
-- No new tables, so no new grants. Safe to re-run.

update storage.buckets
   set file_size_limit = 10485760,
       allowed_mime_types = array[
         'application/pdf',
         'image/jpeg',
         'image/png',
         'image/webp',
         'image/heic',
         'image/heif',
         'image/gif'
       ]
 where id = 'volunteer-certifications';

-- =============================================================================
-- 2026-10-08 — Event leads: linked within 14 days after the event, and a
--              daily sweep
-- =============================================================================
-- Run 2026-10-08, before the matching code was pushed to main; the first
-- sweep was run by hand the same day.
--
-- assign_lead_events (2026-09-30 entry) only linked a lead to UPCOMING
-- events, and only when it ran: as an admin-side action created the
-- account, or on the account's first sign-in through an emailed link or
-- code. A lead who signed up the morning after their event, or who already
-- had an account when their email was typed on an event, stayed unlinked:
-- "not assigned — no access" on the roster, and no lead in reporting.
--
-- 1. assign_lead_events: same rules, but the window is now upcoming events
--    and ones that ended no more than 14 days ago. Two weeks is how long a
--    past event's roster is still being worked (late check-ins, missed
--    walk-ups, waiver follow-up) and covers a lead who signs up a week
--    late; older events are history, and an admin can still assign one by
--    hand.
-- 2. assign_lead_events_sweep(): the same match for EVERY unassigned event
--    in that window, whatever state the account is in. Run daily by the
--    14:00 UTC admin-digest job (before the digest is built, so its "Event
--    leads assigned automatically" line includes them). Same rules as the
--    single-account version: exact login email (case and spaces aside, no
--    name matching), never overwrites an assignment, not cancelled, access
--    not removed. The email has to be trustworthy: confirmed, or an account
--    an admin-side action made (an invite, a walk-up, the import). A self
--    sign-up that hasn't confirmed its email gets nothing until it does.
--    Each link is recorded in event_lead_auto_assignments, like the others.
--    Service role only.
--
-- No new tables, so no new grants. Safe to re-run. One transaction.

begin;

create or replace function public.assign_lead_events(p_user_id uuid default auth.uid())
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_email text;
  v_name text;
  v_count integer := 0;
begin
  if p_user_id is null then
    return 0;
  end if;
  if auth.uid() is not null then
    if auth.uid() <> p_user_id then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
    -- First sign-in only: claim the stamp, or stop.
    update public.profiles
       set lead_events_checked_at = now()
     where id = p_user_id and lead_events_checked_at is null;
    if not found then
      return 0;
    end if;
  end if;

  select lower(btrim(u.email)),
         coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), btrim(u.email))
    into v_email, v_name
    from auth.users u
    join public.profiles p on p.id = u.id
   where u.id = p_user_id
     and p.access_removed_at is null
     -- The service role only runs this for accounts admins created; a
     -- signed-in caller's email must be confirmed.
     and (auth.uid() is null or u.email_confirmed_at is not null);
  if coalesce(v_email, '') = '' then
    return 0;
  end if;

  with assigned as (
    update public.events e
       set lead_user_id = p_user_id, updated_at = now()
     where e.lead_user_id is null
       and lower(btrim(e.lead_email)) = v_email
       -- Upcoming, or ended no more than 14 days ago (the same window as
       -- assign_lead_events_sweep).
       and coalesce(e.ends_at, e.starts_at) >= now() - interval '14 days'
       and coalesce(e.status, 'scheduled') <> 'cancelled'
    returning e.id
  )
  insert into public.event_lead_auto_assignments (event_id, user_id, person_name, email)
  select a.id, p_user_id, v_name, v_email from assigned a;
  get diagnostics v_count = row_count;
  return v_count;
end $function$;

revoke all on function public.assign_lead_events(uuid) from public, anon;
grant execute on function public.assign_lead_events(uuid) to authenticated, service_role;

create or replace function public.assign_lead_events_sweep()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_count integer := 0;
begin
  with candidates as (
    select e.id as event_id,
           u.id as user_id,
           lower(btrim(u.email)) as email,
           coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), btrim(u.email)) as person_name
      from public.events e
      join auth.users u on lower(btrim(u.email)) = lower(btrim(e.lead_email))
      join public.profiles p on p.id = u.id
     where e.lead_user_id is null
       and nullif(btrim(e.lead_email), '') is not null
       and coalesce(e.status, 'scheduled') <> 'cancelled'
       and coalesce(e.ends_at, e.starts_at) >= now() - interval '14 days'
       and p.access_removed_at is null
       -- Confirmed, or made by an admin-side action (never sent a sign-up
       -- confirmation). Not a pending self sign-up.
       and (u.email_confirmed_at is not null or u.confirmation_sent_at is null)
  ),
  assigned as (
    update public.events e
       set lead_user_id = c.user_id, updated_at = now()
      from candidates c
     where e.id = c.event_id
       and e.lead_user_id is null
    returning e.id, c.user_id, c.person_name, c.email
  )
  insert into public.event_lead_auto_assignments (event_id, user_id, person_name, email)
  select a.id, a.user_id, a.person_name, a.email from assigned a;
  get diagnostics v_count = row_count;
  return v_count;
end $function$;

revoke all on function public.assign_lead_events_sweep() from public, anon, authenticated;
grant execute on function public.assign_lead_events_sweep() to service_role;

commit;

-- =============================================================================
-- 2026-10-08 — Fly fishing section asks right- or left-handed
-- =============================================================================
-- Run 2026-10-08, before the matching code was pushed to main.
--
-- "Are you right- or left-handed?" joins the "Fly fishing experience & gear
-- sizing" registration section (lib/registration-sections.ts), asked of
-- everyone whether or not they borrow gear: it's how a rod and reel are set
-- up for them and how casting is taught. Like the rest of the section it's
-- saved on the profile and filled in from then on.
--
-- 1. profiles.casting_hand: 'right' or 'left', null until answered. Its own
--    column with fixed values, so it can be counted and reported on
--    directly.
-- 2. registration_incomplete_section (the database's copy of the catalog's
--    required fields, checked by the RSVP and volunteer sign-up functions):
--    same as the 2026-09-23 version, plus casting_hand in the fly fishing
--    section. Someone whose section was already complete is asked this one
--    question on their next RSVP to an event with that section, then never
--    again. Existing RSVPs are untouched.
--
-- An existing table: authenticated already updates its own profile row, so
-- the new column needs no grant. Safe to re-run. One transaction.

begin;

alter table public.profiles
  add column if not exists casting_hand text
    check (casting_hand in ('right', 'left'));

create or replace function public.registration_incomplete_section(p_user_id uuid, p_event_id bigint)
returns text
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_sections text[];
  p public.profiles%rowtype;
  blank constant text := '';
begin
  select coalesce(registration_sections, '{}') into v_sections
    from public.events where id = p_event_id;
  select * into p from public.profiles where id = p_user_id;
  if not found then
    return 'emergency_contact';
  end if;

  -- Always required.
  if coalesce(btrim(p.emergency_contact), blank) = blank
     or coalesce(btrim(p.emergency_phone), blank) = blank then
    return 'emergency_contact';
  end if;

  if 'dietary' = any(v_sections)
     and coalesce(btrim(p.dietary_notes), blank) = blank then
    return 'dietary';
  end if;

  if 'fly_fishing_sizing' = any(v_sections) and (
       coalesce(btrim(p.fly_fishing_experience), blank) = blank
       or coalesce(btrim(p.casting_hand), blank) = blank
       or p.needs_boots is null
       or (p.needs_boots and coalesce(btrim(p.boot_size), blank) = blank)
       or p.needs_waders is null
       or (p.needs_waders and coalesce(btrim(p.wader_size), blank) = blank)
       or p.needs_rod_reel is null
     ) then
    return 'fly_fishing_sizing';
  end if;

  return null;
end $function$;

revoke all on function public.registration_incomplete_section(uuid, bigint) from public, anon, authenticated;
grant execute on function public.registration_incomplete_section(uuid, bigint) to service_role;

commit;

-- =============================================================================
-- 2026-10-08 — Attendance import (historical attendance from a CSV)
-- =============================================================================
-- Run 2026-10-08, before the matching code was pushed to main.
--
-- Setup → Import attendance brings past attendance in from a spreadsheet,
-- so engagement and the volunteer application threshold start from real
-- history (lib/actions/attendance-import.ts). Preview first; nothing is
-- written until an admin confirms.
--
-- 1. imported_at on events, rsvps and volunteer_signups: when the import
--    created it. An imported event is a minimal past event (name, chapter,
--    date; unpublished) made because no event matched; an imported RSVP or
--    shift is shown on the roster as "Imported". No waiver is implied: the
--    import never creates a signature.
-- 2. import_attendance_row(event, person, 'attended' | 'volunteered'),
--    service role only. Attended: a confirmed RSVP checked in at the
--    event's start (an existing RSVP for the event is confirmed and checked
--    in instead). Volunteered: a served shift on the event's "Volunteer
--    (imported)" role, created the first time it's needed. Running the same
--    row again changes nothing ('already'). A checked-in RSVP counts toward
--    attendance_total (engagement, the application threshold) exactly like
--    a live check-in, and its insert fires the same promotion trigger.
-- 3. stamp_checked_in_at and volunteer_signups_registration_guard: while
--    the import is writing (a transaction-local setting only that function
--    sets, honored only for postgres/service_role), a check-in keeps the
--    event's date instead of now(), and an unregistered volunteer's past
--    shift is recorded with registration_override_reason "Imported
--    attendance (historical)" instead of being refused.
-- 4. walkup_welcome_candidates: same as the 2026-10-06 version, but an
--    account whose first RSVP was imported isn't a walk-up, so it's never
--    offered the walk-up welcome.
--
-- No new tables (columns on existing ones), so no new grants. Safe to
-- re-run. One transaction.

begin;

alter table public.events add column if not exists imported_at timestamptz;
alter table public.rsvps add column if not exists imported_at timestamptz;
alter table public.volunteer_signups add column if not exists imported_at timestamptz;

create or replace function public.stamp_checked_in_at()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if new.checked_in_at is not null
     and (tg_op = 'INSERT' or new.checked_in_at is distinct from old.checked_in_at) then
    -- The attendance import dates a check-in to its event, not to today.
    if coalesce(current_setting('ftgf.attendance_import', true), '') = 'on'
       and current_user in ('postgres', 'service_role') then
      return new;
    end if;
    new.checked_in_at := now();
  end if;
  return new;
end $function$;

create or replace function public.volunteer_signups_registration_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_override text := nullif(btrim(coalesce(current_setting('ftgf.registration_override', true), '')), '');
  v_registered_now boolean;
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;

  -- The attendance import (import_attendance_row) records shifts already
  -- served; registration then is a fact to note, not a gate.
  if coalesce(current_setting('ftgf.attendance_import', true), '') = 'on'
     and current_user in ('postgres', 'service_role') then
    if not public.volunteer_registered_by(new.user_id, new.opportunity_id) then
      new.registration_override_reason := 'Imported attendance (historical)';
      new.registration_override_at := now();
    end if;
    return new;
  end if;

  if public.volunteer_registered_by(new.user_id, new.opportunity_id) then
    return new;
  end if;

  if v_override is not null and public.is_admin() then
    new.registration_override_reason := v_override;
    new.registration_override_by := auth.uid();
    new.registration_override_at := now();
    return new;
  end if;

  v_registered_now := exists (
    select 1 from public.volunteers where user_id = new.user_id and registered_at is not null
  );

  raise exception '%', case
    when auth.uid() is not null and new.user_id = auth.uid() then
      'Complete your volunteer registration before signing up for a shift — it''s where this year''s volunteer waiver is signed.'
    else
      case when v_registered_now
        then 'This person completed volunteer registration (where this year''s volunteer waiver is signed) only after this shift''s date.'
        else 'This person hasn''t completed volunteer registration, where this year''s volunteer waiver is signed.'
      end ||
      case when public.is_admin() then ' You can add them anyway with a reason.'
           else ' Only an admin can add them anyway.' end
  end
  using errcode = 'P0001', hint = 'registration_required';
end $function$;

create or replace function public.walkup_welcome_candidates()
returns table (
  user_id uuid,
  email text,
  first_name text,
  last_name text,
  event_id bigint,
  event_name text,
  event_starts_at timestamptz,
  event_ends_at timestamptz,
  event_timezone text,
  lead_name text,
  chapter_name text,
  account_created_at timestamptz
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select u.id, p.email, p.first_name, p.last_name,
         e.id, e.name, e.starts_at, e.ends_at, e.timezone, e.lead_name,
         coalesce(c.display_name, c.name, e.chapter),
         u.created_at
    from auth.users u
    join public.profiles p on p.id = u.id
    join lateral (
      select r.event_id
        from public.rsvps r
       where r.user_id = u.id
         and r.created_at between u.created_at - interval '1 minute' and u.created_at + interval '10 minutes'
         -- Not an account the attendance import made.
         and r.imported_at is null
       order by r.created_at
       limit 1
    ) w on true
    join public.events e on e.id = w.event_id
    left join public.chapters c on c.name = e.chapter
   where u.last_sign_in_at is null
     and u.invited_at is null
     and u.confirmation_sent_at is null
     and u.email_confirmed_at is not null
     and u.email_confirmed_at - u.created_at < interval '10 seconds'
     and p.access_removed_at is null
     and coalesce(p.email, '') <> ''
     -- Not already sent, and not still waiting for its automatic send (a
     -- queued walk-up that failed 3 times or is past its week shows here).
     and not exists (
       select 1 from public.walkup_welcome_emails x
        where x.user_id = u.id
          and (
            x.sent_at is not null
            or (x.source = 'walkup'
                and x.attempts < 3
                and (now() at time zone e.timezone)::date
                    <= (coalesce(e.ends_at, e.starts_at) at time zone e.timezone)::date + 7)
          )
     )
   order by e.starts_at, p.first_name, p.last_name;
$function$;

revoke all on function public.walkup_welcome_candidates() from public, anon, authenticated;
grant execute on function public.walkup_welcome_candidates() to service_role;

create or replace function public.import_attendance_row(p_event_id bigint, p_user_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event public.events%rowtype;
  v_rsvp public.rsvps%rowtype;
  v_opp_id bigint;
  v_taken integer;
begin
  select * into v_event from public.events where id = p_event_id;
  if not found then
    return 'skipped: the event no longer exists';
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return 'skipped: the person no longer exists';
  end if;

  perform set_config('ftgf.attendance_import', 'on', true);

  if p_role = 'attended' then
    select * into v_rsvp from public.rsvps where event_id = p_event_id and user_id = p_user_id;
    if found and v_rsvp.status = 'confirmed' and v_rsvp.checked_in_at is not null then
      return 'already';
    end if;
    if found then
      update public.rsvps
         set status = 'confirmed',
             checked_in_at = v_event.starts_at,
             offer_expires_at = null,
             imported_at = now(),
             updated_at = now()
       where id = v_rsvp.id;
      if v_rsvp.status <> 'confirmed' then
        update public.events set spots_taken = coalesce(spots_taken, 0) + 1 where id = p_event_id;
      end if;
      perform set_config('ftgf.attendance_import', '', true);
      return 'checked in their existing RSVP';
    end if;
    insert into public.rsvps (event_id, user_id, status, checked_in_at, imported_at)
    values (p_event_id, p_user_id, 'confirmed', v_event.starts_at, now());
    update public.events set spots_taken = coalesce(spots_taken, 0) + 1 where id = p_event_id;
    perform set_config('ftgf.attendance_import', '', true);
    return 'created';
  end if;

  if p_role = 'volunteered' then
    if exists (
      select 1 from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
       where vo.event_id = p_event_id and s.user_id = p_user_id
         and s.status = 'confirmed' and s.checked_in_at is not null
    ) then
      return 'already';
    end if;

    select id into v_opp_id
      from public.volunteer_opportunities
     where event_id = p_event_id and role = 'Volunteer (imported)' and cancelled_at is null
     order by id
     limit 1;
    if v_opp_id is null then
      insert into public.volunteer_opportunities (event_id, role, description, slots, slots_taken, shift_start, shift_end)
      values (
        p_event_id,
        'Volunteer (imported)',
        'Added by the attendance import for people recorded as having volunteered at this event.',
        1,
        0,
        v_event.starts_at,
        coalesce(v_event.ends_at, v_event.starts_at + interval '2 hours')
      )
      returning id into v_opp_id;
    end if;

    insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, checked_in_at, imported_at)
    values (v_opp_id, p_user_id, 'confirmed', v_event.starts_at, v_event.starts_at, now())
    on conflict (opportunity_id, user_id)
    do update set status = 'confirmed',
                  cancelled_at = null,
                  checked_in_at = excluded.checked_in_at,
                  imported_at = excluded.imported_at;

    select count(*)::int into v_taken
      from public.volunteer_signups where opportunity_id = v_opp_id and status = 'confirmed';
    update public.volunteer_opportunities
       set slots_taken = v_taken, slots = greatest(slots, v_taken)
     where id = v_opp_id;
    perform set_config('ftgf.attendance_import', '', true);
    return 'created';
  end if;

  return 'skipped: role must be attended or volunteered';
exception when others then
  return 'skipped: ' || sqlerrm;
end $function$;

revoke all on function public.import_attendance_row(bigint, uuid, text) from public, anon, authenticated;
grant execute on function public.import_attendance_row(bigint, uuid, text) to service_role;

commit;

-- =============================================================================
-- 2026-10-08 — Members: each chapter's people, engagement and touches
-- =============================================================================
-- Run 2026-10-08, before the matching code was pushed to main.
--
-- Members (/protected/members, backlog item 4) lists every profile whose
-- home chapter is a chapter, with first/last seen, check-ins in the last 6
-- months, an engagement band, the last touch, and drop alerts. Bands, due
-- dates and alerts are worked out from activity each time
-- (lib/members.ts), never stored. "Members" is the leaders' page; the
-- word "directory" stays reserved for the future opt-in participant
-- directory (profiles.directory_opt_in, which this doesn't read).
--
-- Who sees it, enforced here (not just in the page):
--   * admins: every chapter, plus everyone with no home chapter;
--   * chapter leads: the chapters they lead (profiles.led_chapters);
--   * the chapter leadership team: anyone approved for a role whose role
--     type has the new "Chapter leadership team" tick sees their own home
--     chapter.
-- Participants see nothing. No health information is read.
--
-- 1. volunteer_role_types.leadership_team: the tick.
-- 2. app_settings: the band and touch thresholds (Setup → Members), in days.
-- 3. my_member_chapters() / can_view_member(person): the access rule above.
-- 4. members_list(chapter, all): one row per person in scope, with their
--    attendance (distinct events they were checked in at — a checked-in
--    RSVP or a served shift, imported ones included; an RSVP without a
--    check-in doesn't count; dated by the event) and their latest touch.
--    all = true (admins): every profile, including those with no chapter.
-- 5. member_touches: a logged call, text, in-person conversation or email.
--    Anyone who can see the person can log one (who and the chapter are
--    stamped by a trigger); nobody edits or deletes them. No foreign key to
--    the person, like email_preference_tokens: one would count as a
--    reference in "Remove person". logged_by is a "who did it" column.
-- 6. admin_set_member_chapter(person, chapter): an admin sets the home
--    chapter of someone listed under "No chapter".
--
-- One new table (member_touches): RLS on, select and insert policies, grants
-- to match, sequence grants. Safe to re-run. One transaction.

begin;

-- ---- 1. Chapter leadership team ---------------------------------------------------
alter table public.volunteer_role_types
  add column if not exists leadership_team boolean not null default false;

-- ---- 2. Thresholds ------------------------------------------------------------------
alter table public.app_settings
  add column if not exists members_new_days integer not null default 14 check (members_new_days > 0),
  add column if not exists members_active_days integer not null default 60 check (members_active_days > 0),
  add column if not exists members_dropped_days integer not null default 120 check (members_dropped_days > 0),
  add column if not exists members_touch_new_days integer not null default 14 check (members_touch_new_days > 0),
  add column if not exists members_touch_active_days integer not null default 90 check (members_touch_active_days > 0),
  add column if not exists members_touch_quiet_first_days integer not null default 14 check (members_touch_quiet_first_days > 0),
  add column if not exists members_touch_quiet_repeat_days integer not null default 30 check (members_touch_quiet_repeat_days > 0),
  add column if not exists members_touch_dropped_days integer not null default 60 check (members_touch_dropped_days > 0),
  add column if not exists members_drop_alert_days integer not null default 45 check (members_drop_alert_days > 0),
  add column if not exists members_regular_checkins integer not null default 3 check (members_regular_checkins > 0);

-- ---- 3. Access ------------------------------------------------------------------------
create or replace function public.my_member_chapters()
returns text[]
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(array_agg(distinct c) filter (where nullif(btrim(c), '') is not null), '{}'::text[])
    from (
      select unnest(p.led_chapters) as c
        from public.profiles p
       where p.id = auth.uid() and p.role = 'chapter_lead' and p.access_removed_at is null
      union
      select p.chapter
        from public.profiles p
       where p.id = auth.uid()
         and p.access_removed_at is null
         and exists (
           select 1
             from public.volunteer_role_approvals a
             join public.volunteer_role_types rt on rt.id = a.role_type_id
             join public.volunteers v on v.user_id = a.volunteer_id
            where a.volunteer_id = p.id
              and a.revoked_at is null
              and rt.leadership_team
              and v.status = 'approved'
         )
    ) x;
$function$;

revoke all on function public.my_member_chapters() from public, anon;
grant execute on function public.my_member_chapters() to authenticated;

create or replace function public.can_view_member(p_user_id uuid)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.is_admin()
      or exists (
        select 1 from public.profiles p
         where p.id = p_user_id
           and nullif(btrim(p.chapter), '') is not null
           and p.chapter = any(public.my_member_chapters())
      );
$function$;

revoke all on function public.can_view_member(uuid) from public, anon;
grant execute on function public.can_view_member(uuid) to authenticated;

-- ---- 5. Touches (before members_list, which reads them) -----------------------------
create table if not exists public.member_touches (
  id bigserial primary key,
  member_id uuid not null,
  touch_type text not null check (touch_type in ('call', 'text', 'in_person', 'email')),
  touched_on date not null default (now() at time zone 'America/Denver')::date,
  note text check (note is null or char_length(note) <= 280),
  -- The member's home chapter when it was logged, for the record.
  chapter text,
  logged_by uuid references auth.users(id) on delete set null,
  -- Kept as text too, so it still reads after that person is removed.
  logged_by_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists member_touches_member_idx
  on public.member_touches (member_id, touched_on desc);

create or replace function public.member_touches_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  new.logged_by := auth.uid();
  new.logged_by_name := coalesce(
    (select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email)
       from public.profiles p where p.id = auth.uid()),
    'Unknown'
  );
  new.chapter := (select p.chapter from public.profiles p where p.id = new.member_id);
  new.note := nullif(btrim(new.note), '');
  if new.touched_on > (now() at time zone 'America/Denver')::date then
    raise exception 'A touch can''t be dated in the future' using errcode = 'P0001';
  end if;
  return new;
end $function$;

revoke all on function public.member_touches_stamp() from public, anon, authenticated;

drop trigger if exists member_touches_stamp on public.member_touches;
create trigger member_touches_stamp
  before insert on public.member_touches
  for each row execute function public.member_touches_stamp();

alter table public.member_touches enable row level security;

drop policy if exists member_touches_select on public.member_touches;
create policy member_touches_select on public.member_touches
  for select to authenticated
  using (public.can_view_member(member_id));

drop policy if exists member_touches_insert on public.member_touches;
create policy member_touches_insert on public.member_touches
  for insert to authenticated
  with check (public.can_view_member(member_id));

revoke all on public.member_touches from anon;
revoke all on public.member_touches from authenticated;
grant select, insert on public.member_touches to authenticated;
grant usage, select on sequence public.member_touches_id_seq to authenticated;
grant all on public.member_touches to service_role;
grant usage, select on sequence public.member_touches_id_seq to service_role;

-- ---- 4. The list ----------------------------------------------------------------------
create or replace function public.members_list(p_chapter text, p_all boolean default false)
returns table (
  user_id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  chapter text,
  first_seen date,
  last_seen date,
  last_seen_event text,
  total_checkins integer,
  checkins_6mo integer,
  checkins_6mo_before_last integer,
  last_touch_on date,
  last_touch_type text,
  last_touch_by text,
  last_touch_note text
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if p_all then
    if not public.is_admin() then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
  elsif not (public.is_admin() or p_chapter = any(public.my_member_chapters())) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  return query
    with scope as (
      select p.*
        from public.profiles p
       where p.access_removed_at is null
         and (p_all or p.chapter = p_chapter)
    ),
    att as (
      select r.user_id, e.id as event_id, e.name, (e.starts_at at time zone e.timezone)::date as on_date
        from public.rsvps r
        join public.events e on e.id = r.event_id
       where r.user_id in (select s.id from scope s)
         and r.status = 'confirmed' and r.checked_in_at is not null
         and e.starts_at <= now() and coalesce(e.status, 'scheduled') <> 'cancelled'
      union
      select s.user_id, e.id, e.name, (e.starts_at at time zone e.timezone)::date
        from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.events e on e.id = vo.event_id
       where s.user_id in (select sc.id from scope sc)
         and s.status = 'confirmed' and s.checked_in_at is not null
         and e.starts_at <= now() and coalesce(e.status, 'scheduled') <> 'cancelled'
    ),
    per_event as (
      select a.user_id, a.event_id, min(a.name) as name, min(a.on_date) as on_date
        from att a group by a.user_id, a.event_id
    ),
    stats as (
      select pe.user_id,
             min(pe.on_date) as first_seen,
             max(pe.on_date) as last_seen,
             count(*)::int as total,
             count(*) filter (where pe.on_date > (now() at time zone 'America/Denver')::date - 182)::int as six_months
        from per_event pe group by pe.user_id
    )
    select sc.id,
           sc.first_name,
           sc.last_name,
           sc.email,
           sc.phone,
           sc.chapter,
           st.first_seen,
           st.last_seen,
           (select pe.name from per_event pe where pe.user_id = sc.id order by pe.on_date desc, pe.event_id desc limit 1),
           coalesce(st.total, 0),
           coalesce(st.six_months, 0),
           coalesce((select count(*)::int from per_event pe
                      where pe.user_id = sc.id and pe.on_date > st.last_seen - 182), 0),
           t.touched_on,
           t.touch_type,
           t.logged_by_name,
           t.note
      from scope sc
      left join stats st on st.user_id = sc.id
      left join lateral (
        select mt.touched_on, mt.touch_type, mt.logged_by_name, mt.note
          from public.member_touches mt
         where mt.member_id = sc.id
         order by mt.touched_on desc, mt.created_at desc
         limit 1
      ) t on true;
end $function$;

revoke all on function public.members_list(text, boolean) from public, anon;
grant execute on function public.members_list(text, boolean) to authenticated;

-- ---- 6. Setting a home chapter from the list (admins) -------------------------------
create or replace function public.admin_set_member_chapter(p_user_id uuid, p_chapter text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can set someone''s home chapter here' using errcode = '42501';
  end if;
  if not exists (select 1 from public.chapters c where c.name = p_chapter) then
    raise exception 'That isn''t a chapter' using errcode = 'P0001';
  end if;
  update public.profiles set chapter = p_chapter where id = p_user_id;
end $function$;

revoke all on function public.admin_set_member_chapter(uuid, text) from public, anon;
grant execute on function public.admin_set_member_chapter(uuid, text) to authenticated;

commit;

-- =============================================================================
-- 2026-10-09 — Members: outreach caps for Dropped, and the old CO Springs spelling
-- =============================================================================
-- Run 2026-10-09, before the matching code was pushed to main.
--
-- Three changes to Members (2026-10-08 "Members" entry):
--
-- 1. Dropped people are due for outreach every 90 days (was 60), and after
--    3 attempts with no check-in they stop coming back to "Needs outreach".
--    The attempts limit is a new Setup -> Members setting,
--    members_dropped_max_attempts. An attempt is outreach logged on or
--    after the day they became Dropped (worked out in lib/members.ts).
-- 2. members_list returns touches_since_seen: the dates of every touch on or
--    after their last check-in, newest first, so the page can count
--    attempts. A new output column changes the return type, so the
--    function is dropped and created again, with its grants.
-- 3. Profiles still on the older spelling "Colorado Springs" move to
--    "CO Springs". Members matches the home chapter exactly, so until now
--    they weren't on the CO Springs list. The same for chapter leads'
--    led_chapters, which decide what Members shows them. Events keep
--    their spelling: the waiver rules already treat both the same.
--
-- No new tables. Safe to re-run. One transaction.

begin;

-- ---- 1. Dropped: every 90 days, at most 3 attempts --------------------------------
alter table public.app_settings
  alter column members_touch_dropped_days set default 90,
  add column if not exists members_dropped_max_attempts integer not null default 3
    check (members_dropped_max_attempts > 0);

update public.app_settings set members_touch_dropped_days = 90 where members_touch_dropped_days = 60;

-- ---- 2. members_list: touch dates since their last check-in ----------------------

drop function if exists public.members_list(text, boolean);

create function public.members_list(p_chapter text, p_all boolean default false)
returns table (
  user_id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  chapter text,
  first_seen date,
  last_seen date,
  last_seen_event text,
  total_checkins integer,
  checkins_6mo integer,
  checkins_6mo_before_last integer,
  last_touch_on date,
  last_touch_type text,
  last_touch_by text,
  last_touch_note text,
  touches_since_seen date[]
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if p_all then
    if not public.is_admin() then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
  elsif not (public.is_admin() or p_chapter = any(public.my_member_chapters())) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  return query
    with scope as (
      select p.*
        from public.profiles p
       where p.access_removed_at is null
         and (p_all or p.chapter = p_chapter)
    ),
    att as (
      select r.user_id, e.id as event_id, e.name, (e.starts_at at time zone e.timezone)::date as on_date
        from public.rsvps r
        join public.events e on e.id = r.event_id
       where r.user_id in (select s.id from scope s)
         and r.status = 'confirmed' and r.checked_in_at is not null
         and e.starts_at <= now() and coalesce(e.status, 'scheduled') <> 'cancelled'
      union
      select s.user_id, e.id, e.name, (e.starts_at at time zone e.timezone)::date
        from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.events e on e.id = vo.event_id
       where s.user_id in (select sc.id from scope sc)
         and s.status = 'confirmed' and s.checked_in_at is not null
         and e.starts_at <= now() and coalesce(e.status, 'scheduled') <> 'cancelled'
    ),
    per_event as (
      select a.user_id, a.event_id, min(a.name) as name, min(a.on_date) as on_date
        from att a group by a.user_id, a.event_id
    ),
    stats as (
      select pe.user_id,
             min(pe.on_date) as first_seen,
             max(pe.on_date) as last_seen,
             count(*)::int as total,
             count(*) filter (where pe.on_date > (now() at time zone 'America/Denver')::date - 182)::int as six_months
        from per_event pe group by pe.user_id
    )
    select sc.id,
           sc.first_name,
           sc.last_name,
           sc.email,
           sc.phone,
           sc.chapter,
           st.first_seen,
           st.last_seen,
           (select pe.name from per_event pe where pe.user_id = sc.id order by pe.on_date desc, pe.event_id desc limit 1),
           coalesce(st.total, 0),
           coalesce(st.six_months, 0),
           coalesce((select count(*)::int from per_event pe
                      where pe.user_id = sc.id and pe.on_date > st.last_seen - 182), 0),
           t.touched_on,
           t.touch_type,
           t.logged_by_name,
           t.note,
           coalesce((select array_agg(mt.touched_on order by mt.touched_on desc)
                       from public.member_touches mt
                      where mt.member_id = sc.id and mt.touched_on >= st.last_seen), '{}'::date[])
      from scope sc
      left join stats st on st.user_id = sc.id
      left join lateral (
        select mt.touched_on, mt.touch_type, mt.logged_by_name, mt.note
          from public.member_touches mt
         where mt.member_id = sc.id
         order by mt.touched_on desc, mt.created_at desc
         limit 1
      ) t on true;
end $function$;

revoke all on function public.members_list(text, boolean) from public, anon;
grant execute on function public.members_list(text, boolean) to authenticated;

-- ---- 3. The old "Colorado Springs" spelling -------------------------------------
update public.profiles set chapter = 'CO Springs' where btrim(chapter) = 'Colorado Springs';

update public.profiles
   set led_chapters = array(select distinct case when c = 'Colorado Springs' then 'CO Springs' else c end
                              from unnest(led_chapters) c)
 where 'Colorado Springs' = any(led_chapters);

commit;

-- =============================================================================
-- 2026-10-09 — Members: the weekly outreach email
-- =============================================================================
-- Run 2026-10-09, before the matching code was pushed to main.
--
-- Part 2 of Members (backlog item 4). Once a week, each chapter's member
-- engagement lead gets "who to reach out to this week" for their chapter:
-- the same "Needs outreach" sections as the Members page
-- (lib/members-outreach-email.ts). The admins (ADMIN_NOTIFICATION_EMAILS)
-- get one combined email: every chapter's count, who it went to, and the
-- full list for any chapter with nobody to send it to. Nothing is sent
-- when nobody needs outreach. It runs inside the daily 15:00 UTC reminders
-- job, on the chosen weekday (or a later day that week, if a run was missed).
--
-- 1. app_settings: members_email_enabled (off by default),
--    members_email_weekday (0 = Sunday; Monday by default), and
--    members_email_role_type_id: the role type whose holders get their
--    home chapter's email. Setup only offers role types ticked "Chapter
--    leadership team", which is also what lets them open Members.
-- 2. member_outreach_emails: one row per recipient per week, so nobody gets
--    the same week's email twice and a failed send is retried the next day
--    (up to 3 tries). Server-only: RLS on with no policies, nothing granted
--    to anon or authenticated, all to service_role.
-- 3. members_list: the service role may read any chapter (it was admins and
--    each chapter's own team only). Same signature and output, so
--    create or replace; its grants are restated.
--
-- One new table, with its grants. Safe to re-run. One transaction.

begin;

-- ---- 1. Settings ------------------------------------------------------------------------
alter table public.app_settings
  add column if not exists members_email_enabled boolean not null default false,
  add column if not exists members_email_weekday integer not null default 1
    check (members_email_weekday between 0 and 6),
  add column if not exists members_email_role_type_id bigint
    references public.volunteer_role_types(id) on delete set null;

-- ---- 2. Who was sent which week ------------------------------------------------------------
create table if not exists public.member_outreach_emails (
  -- The send day of the week it belongs to (Denver date).
  week_of date not null,
  -- A recipient's profile id, or 'admins' for the combined admin email.
  recipient text not null,
  chapter text,
  sent_at timestamptz,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  primary key (week_of, recipient)
);

alter table public.member_outreach_emails enable row level security;

revoke all on public.member_outreach_emails from anon;
revoke all on public.member_outreach_emails from authenticated;
grant all on public.member_outreach_emails to service_role;

-- ---- 3. members_list for the service role ----------------------------------------------
create or replace function public.members_list(p_chapter text, p_all boolean default false)
returns table (
  user_id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  chapter text,
  first_seen date,
  last_seen date,
  last_seen_event text,
  total_checkins integer,
  checkins_6mo integer,
  checkins_6mo_before_last integer,
  last_touch_on date,
  last_touch_type text,
  last_touch_by text,
  last_touch_note text,
  touches_since_seen date[]
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  -- The service role (the weekly outreach email, run by the daily cron) may
  -- read any chapter. The role comes from the signed JWT, so it can't be
  -- claimed by a signed-in user.
  if coalesce(auth.jwt() ->> 'role', '') = 'service_role' then
    null;
  elsif p_all then
    if not public.is_admin() then
      raise exception 'Not allowed' using errcode = '42501';
    end if;
  elsif not (public.is_admin() or p_chapter = any(public.my_member_chapters())) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  return query
    with scope as (
      select p.*
        from public.profiles p
       where p.access_removed_at is null
         and (p_all or p.chapter = p_chapter)
    ),
    att as (
      select r.user_id, e.id as event_id, e.name, (e.starts_at at time zone e.timezone)::date as on_date
        from public.rsvps r
        join public.events e on e.id = r.event_id
       where r.user_id in (select s.id from scope s)
         and r.status = 'confirmed' and r.checked_in_at is not null
         and e.starts_at <= now() and coalesce(e.status, 'scheduled') <> 'cancelled'
      union
      select s.user_id, e.id, e.name, (e.starts_at at time zone e.timezone)::date
        from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.events e on e.id = vo.event_id
       where s.user_id in (select sc.id from scope sc)
         and s.status = 'confirmed' and s.checked_in_at is not null
         and e.starts_at <= now() and coalesce(e.status, 'scheduled') <> 'cancelled'
    ),
    per_event as (
      select a.user_id, a.event_id, min(a.name) as name, min(a.on_date) as on_date
        from att a group by a.user_id, a.event_id
    ),
    stats as (
      select pe.user_id,
             min(pe.on_date) as first_seen,
             max(pe.on_date) as last_seen,
             count(*)::int as total,
             count(*) filter (where pe.on_date > (now() at time zone 'America/Denver')::date - 182)::int as six_months
        from per_event pe group by pe.user_id
    )
    select sc.id,
           sc.first_name,
           sc.last_name,
           sc.email,
           sc.phone,
           sc.chapter,
           st.first_seen,
           st.last_seen,
           (select pe.name from per_event pe where pe.user_id = sc.id order by pe.on_date desc, pe.event_id desc limit 1),
           coalesce(st.total, 0),
           coalesce(st.six_months, 0),
           coalesce((select count(*)::int from per_event pe
                      where pe.user_id = sc.id and pe.on_date > st.last_seen - 182), 0),
           t.touched_on,
           t.touch_type,
           t.logged_by_name,
           t.note,
           coalesce((select array_agg(mt.touched_on order by mt.touched_on desc)
                       from public.member_touches mt
                      where mt.member_id = sc.id and mt.touched_on >= st.last_seen), '{}'::date[])
      from scope sc
      left join stats st on st.user_id = sc.id
      left join lateral (
        select mt.touched_on, mt.touch_type, mt.logged_by_name, mt.note
          from public.member_touches mt
         where mt.member_id = sc.id
         order by mt.touched_on desc, mt.created_at desc
         limit 1
      ) t on true;
end $function$;

revoke all on function public.members_list(text, boolean) from public, anon;
grant execute on function public.members_list(text, boolean) to authenticated;
grant execute on function public.members_list(text, boolean) to service_role;

commit;

-- =============================================================================
-- 2026-10-09 — Members: pick each chapter's outreach email recipient directly
-- =============================================================================
-- Run 2026-10-09, before the matching code was pushed to main.
--
-- Replaces the role-type setting from "Members: the weekly outreach email"
-- (same day). Instead of everyone approved for a volunteer role type, an
-- admin picks one person per chapter in Setup → Members, from those who
-- can open that chapter on Members: its chapter leads, and anyone on its
-- leadership team. No volunteer role type is involved, so nothing shows
-- up for approval or on event volunteer roles.
--
-- 1. chapters.outreach_email_to: who gets the chapter's weekly email; null
--    = nobody (the admins' summary then carries its list). Cleared if that
--    profile is deleted. On chapters, so it survives a rename. chapters
--    grants UPDATE column by column, so this column is added to that grant
--    (admins only, by the existing chapters_update_admin policy).
-- 2. app_settings.members_email_role_type_id is dropped: nothing reads it.
--
-- No new tables. Safe to re-run. One transaction.

begin;

alter table public.chapters
  add column if not exists outreach_email_to uuid references public.profiles(id) on delete set null;

grant update (outreach_email_to) on public.chapters to authenticated;

alter table public.app_settings drop column if exists members_email_role_type_id;

commit;


-- =============================================================================
-- 2026-10-12 — Email from Members and event rosters
-- =============================================================================
-- Steps 1 and 2 (this entry and "Texting" below) run 2026-10-12, before the
-- matching code was pushed to main. Step 3 (the every-5-minutes job) run
-- 2026-10-12 after the deploy (cron job id 2).
--
-- Backlog item 7, sections 1–3: a lead (or admin) writes one message and the
-- portal sends each recipient their own copy in the background, from the
-- portal address with reply-to the sender's own email.
--
-- 1. profiles.chapter_emails: "stop chapter emails" (default on). Off =
--    left out of every Members and roster email. Event logistics emails
--    (cancellations, time changes, reminders) don't read it.
-- 2. app_settings.email_daily_limit / email_daily_reserve: the shared daily
--    cap (Gmail allows 2,000 per rolling 24 hours) and how much of it a
--    Members or roster email may never use, so RSVP confirmations,
--    cancellations and the other automatic emails always have room.
-- 3. email_send_log: one row per email the portal sends, of any kind
--    (lib/email/send.ts deliverEmail), counted over the last 24 hours.
--    Service role only.
-- 4. email_headroom(): how many more Members/roster emails can go out now:
--    limit − reserve − sent in the last 24 hours − already queued.
-- 5. email_templates: saved messages. chapter = that chapter's (anyone who
--    can open it on Members can use, edit or delete them); chapter null =
--    every chapter's (admins only to create, edit or delete).
-- 6. bulk_emails + bulk_email_recipients: each send (the history on a
--    chapter or event: who, when, audience, count, message) and one row per
--    recipient with its outcome. Readable by the sender, admins, anyone who
--    can open that chapter on Members (Members sends) and anyone who can
--    manage that event (roster sends). Nobody writes them directly: a send
--    is created by create_bulk_email, and only the service role (the
--    background sender) updates them. No foreign key from a recipient to
--    the person, like member_touches: it would count as a reference in
--    "Remove person".
-- 7. bulk_email_check(source, event, people): the access rule, in the
--    database. Members: people the caller can see on Members
--    (can_view_member). Roster: the caller can manage the event
--    (can_manage_event: admins, the chapter's leads, the event's lead) and
--    each person is on it (an RSVP or a volunteer shift). Each row says why
--    someone is left out: not allowed, removed, no email, or turned chapter
--    emails off.
-- 8. create_bulk_email(...): checks the above and the daily headroom, then
--    queues the send. Refuses the whole send, before anything goes out, if
--    it would go over. A roster email counts as outreach (a touch) only for
--    recipients whose home chapter is the event's chapter; a Members email
--    always does.
-- 9. claim_bulk_email_recipient(): the background sender takes the next
--    queued recipient (skip locked, so two runs never send the same one).
--    One stuck mid-send for 15 minutes is marked failed, not retried, in
--    case it went out.
-- 10. member_touches_stamp: still stamps who logged a touch from the
--    signed-in user, but when there's none (the background sender, as the
--    service role) it keeps the sender it was given rather than "Unknown".
--
-- Four new tables (email_send_log, email_templates, bulk_emails,
-- bulk_email_recipients), each with RLS on, policies, and grants that match
-- them (none to anon). Safe to re-run. One transaction.
--
-- Then STEP 2 below (texting), and STEP 3 (separately, after deploying):
-- the every-5-minutes job that finishes any send too big for one go.

begin;

-- ---- 1. Opt-out ------------------------------------------------------------------
alter table public.profiles
  add column if not exists chapter_emails boolean not null default true;

-- ---- 2. Daily limit --------------------------------------------------------------
alter table public.app_settings
  add column if not exists email_daily_limit integer not null default 2000 check (email_daily_limit > 0),
  add column if not exists email_daily_reserve integer not null default 200 check (email_daily_reserve >= 0);

-- ---- 3. Send log -----------------------------------------------------------------
create table if not exists public.email_send_log (
  id bigserial primary key,
  sent_at timestamptz not null default now(),
  -- What kind of email: 'bulk' for Members/roster sends, else 'other'.
  kind text not null default 'other'
);

create index if not exists email_send_log_sent_at_idx on public.email_send_log (sent_at);

alter table public.email_send_log enable row level security;

revoke all on public.email_send_log from anon;
revoke all on public.email_send_log from authenticated;
grant all on public.email_send_log to service_role;
grant usage, select on sequence public.email_send_log_id_seq to service_role;

-- ---- 5. Templates ----------------------------------------------------------------
create table if not exists public.email_templates (
  id bigserial primary key,
  -- Null = available to every chapter (admins only).
  chapter text,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  subject text not null check (char_length(subject) <= 200),
  body text not null check (char_length(body) <= 10000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create or replace function public.email_templates_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.created_at := now();
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  new.name := btrim(new.name);
  new.chapter := nullif(btrim(new.chapter), '');
  return new;
end $function$;

revoke all on function public.email_templates_stamp() from public, anon, authenticated;

drop trigger if exists email_templates_stamp on public.email_templates;
create trigger email_templates_stamp
  before insert or update on public.email_templates
  for each row execute function public.email_templates_stamp();

alter table public.email_templates enable row level security;

drop policy if exists email_templates_select on public.email_templates;
create policy email_templates_select on public.email_templates
  for select to authenticated
  using (chapter is null or public.is_admin() or chapter = any(public.my_member_chapters()));

drop policy if exists email_templates_insert on public.email_templates;
create policy email_templates_insert on public.email_templates
  for insert to authenticated
  with check (public.is_admin() or (chapter is not null and chapter = any(public.my_member_chapters())));

drop policy if exists email_templates_update on public.email_templates;
create policy email_templates_update on public.email_templates
  for update to authenticated
  using (public.is_admin() or (chapter is not null and chapter = any(public.my_member_chapters())))
  with check (public.is_admin() or (chapter is not null and chapter = any(public.my_member_chapters())));

drop policy if exists email_templates_delete on public.email_templates;
create policy email_templates_delete on public.email_templates
  for delete to authenticated
  using (public.is_admin() or (chapter is not null and chapter = any(public.my_member_chapters())));

revoke all on public.email_templates from anon;
revoke all on public.email_templates from authenticated;
grant select, insert, update, delete on public.email_templates to authenticated;
grant usage, select on sequence public.email_templates_id_seq to authenticated;
grant all on public.email_templates to service_role;
grant usage, select on sequence public.email_templates_id_seq to service_role;

-- ---- 6. Sends and their recipients ----------------------------------------------
create table if not exists public.bulk_emails (
  id bigserial primary key,
  source text not null check (source in ('members', 'roster')),
  -- Members: the chapter being viewed (null = all chapters / no chapter).
  -- Roster: the event's chapter. Also the signature's chapter.
  chapter text,
  event_id bigint references public.events(id) on delete set null,
  -- Who it was for, in words: "12 selected", "Checked in", …
  audience text not null check (char_length(audience) <= 200),
  subject text not null,
  body text not null,
  sender_id uuid references auth.users(id) on delete set null,
  -- Kept as text, so the history still reads after that person is removed.
  sender_name text not null,
  -- Reply-to on every copy.
  sender_email text not null,
  recipient_count integer not null default 0,
  created_at timestamptz not null default now(),
  -- Set once nothing is left queued or sending.
  finished_at timestamptz
);

create index if not exists bulk_emails_chapter_idx on public.bulk_emails (chapter, created_at desc);
create index if not exists bulk_emails_event_idx on public.bulk_emails (event_id, created_at desc);

create table if not exists public.bulk_email_recipients (
  id bigserial primary key,
  bulk_email_id bigint not null references public.bulk_emails(id) on delete cascade,
  user_id uuid not null,
  email text not null,
  first_name text,
  -- Their home chapter when it was queued, for {chapter}.
  chapter text,
  -- Record an "email" touch once sent.
  count_touch boolean not null default false,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  error text,
  claimed_at timestamptz,
  sent_at timestamptz,
  unique (bulk_email_id, user_id)
);

create index if not exists bulk_email_recipients_pending_idx
  on public.bulk_email_recipients (id) where status in ('queued', 'sending');

create or replace function public.can_view_bulk_email(p_bulk_email_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select exists (
    select 1 from public.bulk_emails b
     where b.id = p_bulk_email_id
       and (
         public.is_admin()
         or b.sender_id = auth.uid()
         or (b.source = 'members' and b.chapter is not null and b.chapter = any(public.my_member_chapters()))
         or (b.event_id is not null and public.can_manage_event(b.event_id))
       )
  );
$function$;

revoke all on function public.can_view_bulk_email(bigint) from public, anon;
grant execute on function public.can_view_bulk_email(bigint) to authenticated;

alter table public.bulk_emails enable row level security;
alter table public.bulk_email_recipients enable row level security;

drop policy if exists bulk_emails_select on public.bulk_emails;
create policy bulk_emails_select on public.bulk_emails
  for select to authenticated
  using (public.can_view_bulk_email(id));

drop policy if exists bulk_email_recipients_select on public.bulk_email_recipients;
create policy bulk_email_recipients_select on public.bulk_email_recipients
  for select to authenticated
  using (public.can_view_bulk_email(bulk_email_id));

revoke all on public.bulk_emails from anon;
revoke all on public.bulk_emails from authenticated;
grant select on public.bulk_emails to authenticated;
grant all on public.bulk_emails to service_role;
grant usage, select on sequence public.bulk_emails_id_seq to service_role;

revoke all on public.bulk_email_recipients from anon;
revoke all on public.bulk_email_recipients from authenticated;
grant select on public.bulk_email_recipients to authenticated;
grant all on public.bulk_email_recipients to service_role;
grant usage, select on sequence public.bulk_email_recipients_id_seq to service_role;

-- ---- 4. Headroom ----------------------------------------------------------------
create or replace function public.email_headroom()
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select greatest(
    s.email_daily_limit - s.email_daily_reserve
      - (select count(*) from public.email_send_log l where l.sent_at > now() - interval '24 hours')::integer
      - (select count(*) from public.bulk_email_recipients r where r.status in ('queued', 'sending'))::integer,
    0
  )
  from public.app_settings s;
$function$;

revoke all on function public.email_headroom() from public, anon;
grant execute on function public.email_headroom() to authenticated;
grant execute on function public.email_headroom() to service_role;

-- ---- 7. The access rule -----------------------------------------------------------
create or replace function public.bulk_email_check(p_source text, p_event_id bigint, p_user_ids uuid[])
returns table (
  user_id uuid,
  first_name text,
  last_name text,
  email text,
  chapter text,
  -- Why they're left out; null = they'll get it.
  excluded text
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if auth.uid() is null
     or exists (select 1 from public.profiles me where me.id = auth.uid() and me.access_removed_at is not null) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_source = 'roster' then
    if p_event_id is null or not public.can_manage_event(p_event_id) then
      raise exception 'You can''t email this event''s roster' using errcode = '42501';
    end if;
  elsif p_source <> 'members' then
    raise exception 'Unknown source' using errcode = '22023';
  end if;

  return query
    select p.id,
           p.first_name,
           p.last_name,
           nullif(btrim(p.email), ''),
           p.chapter,
           case
             when p_source = 'members' and not public.can_view_member(p.id) then 'Not in your chapters'
             when p_source = 'roster'
                  and not exists (select 1 from public.rsvps r where r.event_id = p_event_id and r.user_id = p.id)
                  and not exists (
                    select 1 from public.volunteer_signups s
                      join public.volunteer_opportunities o on o.id = s.opportunity_id
                     where o.event_id = p_event_id and s.user_id = p.id
                  ) then 'Not on this event'
             when p.access_removed_at is not null then 'Removed from the portal'
             when nullif(btrim(p.email), '') is null then 'No email address'
             when not p.chapter_emails then 'Turned off chapter emails'
             else null
           end
      from public.profiles p
     where p.id = any(p_user_ids);
end $function$;

revoke all on function public.bulk_email_check(text, bigint, uuid[]) from public, anon;
grant execute on function public.bulk_email_check(text, bigint, uuid[]) to authenticated;

-- ---- 8. Queue a send -----------------------------------------------------------------
create or replace function public.create_bulk_email(
  p_source text,
  p_chapter text,
  p_event_id bigint,
  p_audience text,
  p_subject text,
  p_body text,
  p_user_ids uuid[]
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id bigint;
  v_count integer;
  v_headroom integer;
  v_chapter text;
  v_event_chapter text;
  v_name text;
  v_email text;
begin
  if nullif(btrim(p_subject), '') is null or char_length(p_subject) > 200 then
    raise exception 'Add a subject (up to 200 characters)' using errcode = '22023';
  end if;
  if nullif(btrim(p_body), '') is null or char_length(p_body) > 10000 then
    raise exception 'Write a message (up to 10,000 characters)' using errcode = '22023';
  end if;

  if p_source = 'members' then
    v_chapter := nullif(btrim(p_chapter), '');
    if v_chapter is not null and not (public.is_admin() or v_chapter = any(public.my_member_chapters())) then
      raise exception 'You can''t email this chapter' using errcode = '42501';
    end if;
  else
    select e.chapter into v_event_chapter from public.events e where e.id = p_event_id;
    v_chapter := v_event_chapter;
  end if;

  select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email), nullif(btrim(p.email), '')
    into v_name, v_email
    from public.profiles p where p.id = auth.uid();
  if v_email is null then
    raise exception 'Your profile has no email address to reply to' using errcode = '22023';
  end if;

  -- One send at a time checks and claims the headroom.
  perform pg_advisory_xact_lock(hashtext('create_bulk_email'));

  -- bulk_email_check also raises if the caller can't send this at all.
  select count(*) into v_count
    from public.bulk_email_check(p_source, p_event_id, p_user_ids) c
   where c.excluded is null;
  if v_count = 0 then
    raise exception 'Nobody on the list can be emailed' using errcode = '22023';
  end if;

  v_headroom := public.email_headroom();
  if v_count > v_headroom then
    raise exception 'This would send % emails, but only % more can go out in the next 24 hours (the shared daily limit). Send to fewer people, or try again later.',
      v_count, v_headroom using errcode = 'P0001';
  end if;

  insert into public.bulk_emails
    (source, chapter, event_id, audience, subject, body, sender_id, sender_name, sender_email, recipient_count)
  values
    (p_source, v_chapter, case when p_source = 'roster' then p_event_id end, left(coalesce(p_audience, ''), 200),
     btrim(p_subject), p_body, auth.uid(), coalesce(v_name, 'Unknown'), v_email, v_count)
  returning id into v_id;

  insert into public.bulk_email_recipients (bulk_email_id, user_id, email, first_name, chapter, count_touch)
  select v_id, c.user_id, c.email, c.first_name, c.chapter,
         p_source = 'members' or (c.chapter is not null and c.chapter = v_event_chapter)
    from public.bulk_email_check(p_source, p_event_id, p_user_ids) c
   where c.excluded is null;

  return v_id;
end $function$;

revoke all on function public.create_bulk_email(text, text, bigint, text, text, text, uuid[]) from public, anon;
grant execute on function public.create_bulk_email(text, text, bigint, text, text, text, uuid[]) to authenticated;

-- ---- 9. The background sender takes one at a time ----------------------------------
create or replace function public.claim_bulk_email_recipient()
returns setof public.bulk_email_recipients
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  update public.bulk_email_recipients
     set status = 'failed',
         error = 'Interrupted while sending, so not retried in case it went out'
   where status = 'sending' and claimed_at < now() - interval '15 minutes';

  return query
    update public.bulk_email_recipients r
       set status = 'sending', claimed_at = now()
     where r.id = (
       select q.id from public.bulk_email_recipients q
        where q.status = 'queued'
        order by q.id
        limit 1
        for update skip locked
     )
    returning r.*;
end $function$;

revoke all on function public.claim_bulk_email_recipient() from public, anon, authenticated;
grant execute on function public.claim_bulk_email_recipient() to service_role;

-- ---- 10. Touches logged by the background sender ------------------------------------
create or replace function public.member_touches_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  -- A signed-in person is always stamped as themselves. With nobody signed
  -- in (the service role: the background email sender), keep the sender it
  -- was given.
  if auth.uid() is not null or new.logged_by is null then
    new.logged_by := auth.uid();
  end if;
  new.logged_by_name := coalesce(
    (select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email)
       from public.profiles p where p.id = new.logged_by),
    'Unknown'
  );
  new.chapter := (select p.chapter from public.profiles p where p.id = new.member_id);
  new.note := nullif(btrim(new.note), '');
  if new.touched_on > (now() at time zone 'America/Denver')::date then
    raise exception 'A touch can''t be dated in the future' using errcode = 'P0001';
  end if;
  return new;
end $function$;

commit;

-- =============================================================================
-- 2026-10-12 — Texting: log texts from rosters, SMS consent, Twilio groundwork
-- =============================================================================
-- Run 2026-10-12, before the matching code was pushed to main.
--
-- Backlog item 7, sections 4–5. No bulk texting yet (backlog).
--
-- 1. log_roster_text(event, person): "Log text" on an event roster. The
--    caller must manage the event and the person must be on it. It's a
--    "text" touch, like a roster email only for someone whose home chapter
--    is the event's, or whom the caller can see on Members anyway; returns
--    'logged' or 'other_chapter'.
-- 2. profiles.sms_consent (off by default), sms_consent_at, sms_consent_text
--    (the exact wording shown, lib/sms-consent.ts), sms_opted_out_at. A
--    trigger keeps these honest: consent_at and the wording are only set
--    when consent turns on (and a wording is required then), opted_out_at
--    when it turns off; otherwise they can't be edited. Twilio's STOP and
--    START (the inbound webhook) turn it off and on.
-- 3. sms_messages: every send attempt — recipient, number, body, sender,
--    status (refused / sending / Twilio's queued, sent, delivered,
--    undelivered, failed), Twilio's message SID, error. Admins can read it;
--    only the service role writes it. No foreign key to the person, as with
--    member_touches.
--
-- One new table (sms_messages): RLS on, an admin select policy, grants to
-- match. Safe to re-run. One transaction.

begin;

-- ---- 1. Log a text from a roster ---------------------------------------------------
create or replace function public.log_roster_text(p_event_id bigint, p_member_id uuid)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event_chapter text;
  v_member_chapter text;
begin
  if p_event_id is null or not public.can_manage_event(p_event_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.rsvps r where r.event_id = p_event_id and r.user_id = p_member_id)
     and not exists (
       select 1 from public.volunteer_signups s
         join public.volunteer_opportunities o on o.id = s.opportunity_id
        where o.event_id = p_event_id and s.user_id = p_member_id
     ) then
    raise exception 'Not on this event' using errcode = '42501';
  end if;
  select e.chapter into v_event_chapter from public.events e where e.id = p_event_id;
  select p.chapter into v_member_chapter from public.profiles p where p.id = p_member_id;
  if not public.can_view_member(p_member_id)
     and (v_member_chapter is null or v_member_chapter is distinct from v_event_chapter) then
    return 'other_chapter';
  end if;
  -- member_touches_stamp records the caller as who logged it.
  insert into public.member_touches (member_id, touch_type, logged_by_name)
  values (p_member_id, 'text', '');
  return 'logged';
end $function$;

revoke all on function public.log_roster_text(bigint, uuid) from public, anon;
grant execute on function public.log_roster_text(bigint, uuid) to authenticated;

-- ---- 2. SMS consent -----------------------------------------------------------------
alter table public.profiles
  add column if not exists sms_consent boolean not null default false,
  add column if not exists sms_consent_at timestamptz,
  add column if not exists sms_consent_text text,
  add column if not exists sms_opted_out_at timestamptz;

create or replace function public.profiles_sms_consent_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'UPDATE' and new.sms_consent = old.sms_consent then
    new.sms_consent_at := old.sms_consent_at;
    new.sms_consent_text := old.sms_consent_text;
    new.sms_opted_out_at := old.sms_opted_out_at;
  elsif new.sms_consent then
    if nullif(btrim(new.sms_consent_text), '') is null then
      raise exception 'SMS consent needs the wording that was shown' using errcode = '22023';
    end if;
    new.sms_consent_at := now();
    new.sms_opted_out_at := null;
  elsif tg_op = 'UPDATE' then
    new.sms_opted_out_at := now();
    new.sms_consent_text := old.sms_consent_text;
    new.sms_consent_at := old.sms_consent_at;
  end if;
  return new;
end $function$;

revoke all on function public.profiles_sms_consent_stamp() from public, anon, authenticated;

drop trigger if exists profiles_sms_consent_stamp on public.profiles;
create trigger profiles_sms_consent_stamp
  before insert or update on public.profiles
  for each row execute function public.profiles_sms_consent_stamp();

-- ---- 3. Every text sent ------------------------------------------------------------------
create table if not exists public.sms_messages (
  id bigserial primary key,
  user_id uuid,
  to_phone text,
  body text not null,
  sender_id uuid references auth.users(id) on delete set null,
  status text not null,
  twilio_sid text unique,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sms_messages_user_idx on public.sms_messages (user_id, created_at desc);

alter table public.sms_messages enable row level security;

drop policy if exists sms_messages_select_admin on public.sms_messages;
create policy sms_messages_select_admin on public.sms_messages
  for select to authenticated
  using (public.is_admin());

revoke all on public.sms_messages from anon;
revoke all on public.sms_messages from authenticated;
grant select on public.sms_messages to authenticated;
grant all on public.sms_messages to service_role;
grant usage, select on sequence public.sms_messages_id_seq to service_role;

commit;

-- =============================================================================
-- STEP 3 — run separately, after the code is deployed: every 5 minutes,
-- finish any send too big to go out in one go. Same pattern as the hourly
-- waitlist job (the cron_secret is already in Vault). Re-running replaces
-- the job of the same name.
-- =============================================================================
select cron.schedule(
  'bulk-email-every-5-min',
  '*/5 * * * *',
  $$
  select net.http_get(
    url := 'https://portal-ftgf.vercel.app/api/cron/bulk-email',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (
        select decrypted_secret
          from vault.decrypted_secrets
         where name = 'cron_secret'
      )
    ),
    timeout_milliseconds := 30000
  );
  $$
);

-- Check it (after the next 5-minute mark):
--   select * from cron.job where jobname = 'bulk-email-every-5-min';
--   select status_code, content, created from net._http_response order by created desc limit 3;  -- expect 200

-- =============================================================================
-- 2026-10-14 — Make the admin account (tcramer@fishingthegoodfight.org) a volunteer
-- =============================================================================
-- Data only, no schema change. Gives the account the same volunteers row an
-- approved application creates (approve_volunteer_application), plus an
-- active approval for every active role type, so the Volunteer tab shows
-- and every open shift is offered. The last step is the volunteer
-- registration form (/protected/volunteer → "Complete your registration"),
-- which signs this year's volunteer waiver; complete_volunteer_registration
-- accepts an already-approved row. Safe to re-run.
begin;

insert into public.volunteers (user_id, status, approved_at, approved_by, joined_on)
select u.id, 'approved', now(), u.id, (now() at time zone 'America/Denver')::date
  from auth.users u
 where lower(u.email) = 'tcramer@fishingthegoodfight.org'
on conflict (user_id) do update
   set status = 'approved',
       approved_at = coalesce(public.volunteers.approved_at, now()),
       joined_on = coalesce(public.volunteers.joined_on, excluded.joined_on),
       updated_at = now();

insert into public.volunteer_role_approvals (volunteer_id, role_type_id, approved_by)
select u.id, rt.id, u.id
  from auth.users u
  cross join public.volunteer_role_types rt
 where lower(u.email) = 'tcramer@fishingthegoodfight.org'
   and rt.active
   and not exists (
     select 1 from public.volunteer_role_approvals a
      where a.volunteer_id = u.id and a.role_type_id = rt.id and a.revoked_at is null
   );

commit;

-- Check it: expect status 'approved' and one row per active role type.
--   select v.status, v.registered_at, rt.name
--     from public.volunteers v
--     join auth.users u on u.id = v.user_id
--     left join public.volunteer_role_approvals a on a.volunteer_id = v.user_id and a.revoked_at is null
--     left join public.volunteer_role_types rt on rt.id = a.role_type_id
--    where lower(u.email) = 'tcramer@fishingthegoodfight.org';


-- =============================================================================
-- 2026-10-22 — Drop volunteers who never registered
-- =============================================================================
-- Run 2026-10-22: step 2 dropped 14 (all approved, imported 2026-09-28,
-- never registered); the four with shifts were kept.
--
-- Data only: no schema change, no new tables.
--
-- The Volunteers page is going away (its work moves to Members and the
-- person page), along with bulk import. Volunteers who never completed the
-- registration form have had invites and fortnightly "finish your
-- registration" nudges for weeks; drop their volunteer record. They keep
-- their account, profile, RSVPs and attendance. An admin can invite any of
-- them again from Members.
--
-- Dropped: status 'invited' or 'approved' with registered_at null.
-- Kept anyway:
--   - tcramer@fishingthegoodfight.org (made a volunteer in the 2026-10-14 entry to test
--     the volunteer pages; never registered by design)
--   - anyone with an approved volunteer application: approved through the
--     real process and due to register next, not a stale import.
--   - anyone with a volunteer shift on record: they're actively volunteering
--     and just never filled in the form (step 1 on 2026-10-22 showed four:
--     Cooper Jacobs, Charlie Sanady, Kevin Bolinsky, Justin Chambers).
-- The volunteers row's children (role approvals, notes, screening notes,
-- certifications, registration details) go with it (on delete cascade).
--
-- Step 1 is read-only. Step 2 deletes. Run step 1 first and check the list.

-- Step 1 (read-only): everyone in scope, and whether they'd be kept.
select p.first_name, p.last_name, p.email, v.status,
       v.invited_at::date as invited, v.approved_at::date as approved,
       (select count(*) from public.volunteer_role_approvals a
         where a.volunteer_id = v.user_id and a.revoked_at is null) as role_approvals,
       (select count(*) from public.volunteer_certifications c
         where c.volunteer_id = v.user_id) as certificates,
       (select count(*) from public.volunteer_signups s
         where s.user_id = v.user_id) as shifts,
       case
         when lower(p.email) = 'tcramer@fishingthegoodfight.org' then 'KEEP: admin account'
         when exists (select 1 from public.volunteer_applications va
                       where va.user_id = v.user_id and va.status = 'approved') then 'KEEP: approved application'
         when exists (select 1 from public.volunteer_signups s
                       where s.user_id = v.user_id) then 'KEEP: has volunteered'
         else 'drop'
       end as outcome
  from public.volunteers v
  join public.profiles p on p.id = v.user_id
 where v.registered_at is null
   and v.status in ('invited', 'approved')
 order by outcome desc, v.status, p.last_name, p.first_name;

-- Step 2: delete. Returns who was dropped.
begin;

delete from public.volunteers v
 using public.profiles p
 where p.id = v.user_id
   and v.registered_at is null
   and v.status in ('invited', 'approved')
   and lower(coalesce(p.email, '')) <> 'tcramer@fishingthegoodfight.org'
   and not exists (
     select 1 from public.volunteer_applications va
      where va.user_id = v.user_id and va.status = 'approved'
   )
   and not exists (
     select 1 from public.volunteer_signups s
      where s.user_id = v.user_id
   )
returning p.first_name, p.last_name, p.email, v.status;

commit;

-- =============================================================================
-- 2026-10-22 — Trim authenticated's leftover automatic grants to match RLS
-- =============================================================================
-- Run 2026-10-22: step 1 returned no rows; step 3 showed all 12 as below.
-- Grants only: no new tables, no policy changes, anon untouched.
--
-- These 12 tables were created while Supabase still auto-granted everything
-- to anon, authenticated and service_role. Their entries revoked anon and
-- granted authenticated what its policies allow, but never revoked
-- authenticated first, so it kept the rest of the automatic grant: DELETE
-- (and on volunteer_signups INSERT) with no policy allowing it, plus
-- TRUNCATE, TRIGGER, REFERENCES and MAINTAIN on all 12. RLS already blocked
-- the INSERT/DELETE and the Data API can't send the others, so nothing was
-- reachable; this brings them in line with CLAUDE.md (grants match policies).
--
-- Each table: revoke all from authenticated, then grant back exactly what it
-- had in its own entry. volunteer_screening_notes has an ALL policy but its
-- entry granted select/insert/update only, and nothing deletes from it, so it
-- stays at those three. service_role and anon are not touched, and nor are
-- sequence grants. Every app write to these tables is an insert, update or
-- upsert that stays granted; deletes go through the service role or
-- SECURITY DEFINER functions (step 1 checks for any that don't).

-- Step 1 (read-only): functions that run as the caller and need a privilege
-- this removes. Expect no rows. If any come back, stop and paste them.
select p.proname
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and not p.prosecdef
  and (
    p.prosrc ~* 'delete\s+from\s+(public\.)?(volunteers|volunteer_role_approvals|volunteer_certifications|volunteer_signups|volunteer_screening_notes|waivers|waiver_signatures)\M'
    or p.prosrc ~* 'insert\s+into\s+(public\.)?volunteer_signups\M'
    or p.prosrc ~* '\mtruncate\M'
  );

-- Step 2: the trim.
begin;

revoke all on public.volunteers, public.volunteer_role_approvals, public.volunteer_certifications
  from authenticated;
grant select, insert, update on public.volunteers, public.volunteer_role_approvals, public.volunteer_certifications
  to authenticated;

revoke all on public.volunteer_signups from authenticated;
grant select, update on public.volunteer_signups to authenticated;

revoke all on public.volunteer_screening_notes from authenticated;
grant select, insert, update on public.volunteer_screening_notes to authenticated;

revoke all on public.waivers, public.waiver_signatures from authenticated;
grant select, insert on public.waivers, public.waiver_signatures to authenticated;

revoke all on public.event_types, public.event_templates, public.event_template_roles,
  public.volunteer_role_types, public.venues
  from authenticated;
grant select, insert, update, delete on public.event_types, public.event_templates, public.event_template_roles,
  public.volunteer_role_types, public.venues
  to authenticated;

commit;

-- Step 3 (read-only): what authenticated has on the 12 now.
select c.relname, string_agg(a.privilege_type, ', ' order by a.privilege_type) as authenticated
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
cross join lateral aclexplode(c.relacl) a
where n.nspname = 'public'
  and a.grantee = 'authenticated'::regrole
  and c.relname in ('volunteers', 'volunteer_role_approvals', 'volunteer_certifications', 'volunteer_signups',
                    'volunteer_screening_notes', 'waivers', 'waiver_signatures', 'event_types', 'event_templates',
                    'event_template_roles', 'volunteer_role_types', 'venues')
group by c.relname
order by c.relname;

-- =============================================================================
-- 2026-10-23 — Duplicate profiles: suggestions, "not a duplicate", and merging
-- =============================================================================
-- Run 2026-10-23.
--
-- Someone who signed in with two different emails has two profiles, each
-- with part of their history. This finds likely pairs and merges one
-- profile (the "merged" one) into the other (the "kept" one).
--
-- 1. admin_possible_duplicates(): pairs of profiles with the same first and
--    last name (case and spacing ignored), or the same phone number (last 10
--    digits), minus pairs an admin has marked "not a duplicate". Each side
--    comes with its email, phone, chapter, when it was created, last sign-in
--    and how many RSVPs and shifts it has, for Setup → Duplicate profiles.
--
-- 2. person_duplicate_dismissals: "these two aren't the same person", one
--    row per pair (user_a < user_b). No foreign keys on the pair, like
--    email_preference_tokens: one would count as a reference in "Remove
--    person". A row for a deleted person simply never matches again.
--
-- 3. admin_merge_people(keep, merge, typed email, fields, login, volunteer):
--    everything of the merged profile moves to the kept one, then the merged
--    profile and its login are deleted. One transaction; nothing is
--    half-done.
--      - Profile fields: the kept profile's values stay, except the columns
--        named in p_fields_from_merged, copied from the merged one. Two
--        names stand for groups: 'access' (role, led chapters, the two
--        sensitive-data flags) and 'sms_consent' (consent, when, the wording,
--        opted out). id, email, created_at/updated_at, access_removed_at and
--        lead_events_checked_at are never copied.
--      - Login (p_login_from_merged): false keeps the kept profile's email
--        and password. true gives the kept login the merged one's email AND
--        password, so they sign in exactly as they did with that email.
--      - RSVPs and shifts: where both have one for the same event or role,
--        the further-along one stays (checked in > confirmed > offered >
--        waitlisted > anything else; a tie keeps the kept profile's). The
--        other is removed with cancel's bookkeeping: a confirmed spot or
--        slot is given back and a freed spot goes to the waitlist (returned
--        as `offered` for the app to email). A paper-waiver or no-waiver
--        record on the removed RSVP moves to the one that stays.
--      - Waivers: where both signed the same waiver, the earlier signature
--        stays.
--      - Health forms, check-in answers, practical checks, applications:
--        all moved. health_histories_immutable lets this one change through
--        (the owner changes; nothing in the form does). Refused if both
--        have an open volunteer application: withdraw one first.
--      - Attendance credit: both → added together, notes joined.
--      - Volunteer record: only the merged one has it → it moves. Both →
--        the kept record's status and dates stay unless
--        p_volunteer_from_merged, and its registration answers likewise.
--        Role approvals, certifications and notes from both are kept (notes
--        joined; a role approved on both stays approved once).
--      - Leading events, "who did it" columns, outreach touches, texts and
--        bulk-email recipients all point at the kept profile afterwards.
--        health_access_log isn't touched (it can't be): entries about the
--        merged profile keep its old id.
--      - Certification files stay in the merged profile's storage folder
--        until the app moves them; the function returns their rows.
--    Before deleting anything it checks that nothing in public still points
--    at the merged profile or its volunteer record, so a table added later
--    and not handled here stops the merge instead of being cascaded away.
--    Recorded in person_removal_log as action 'merged' (new), subject the
--    merged profile, with the kept profile in details.
--    Refuses: a non-admin caller, merging yourself away, the same profile
--    twice, a typed email that isn't the merged profile's, and a merge that
--    would leave no admin.
--
-- Also: the stamp triggers that rewrite timestamps (SMS consent,
-- registration answers' confirmed_at) stand aside while a merge moves rows
-- (ftgf.merging_person, transaction-local, set only inside the function; the
-- SMS one also requires an admin caller). ftgf.deleting_person is set too,
-- so the three stamp triggers from the "Removing a person" entry keep "who
-- did it" columns as the merge rewrites them.
--
-- Step 0 checks this role can change auth.users and auth.identities, and
-- that every foreign key into auth.users, profiles or volunteers is one this
-- entry handles. If not, nothing is applied: send the list over.
--
-- New table person_duplicate_dismissals ships with its grants: RLS on,
-- admin-only select/insert/delete policies; authenticated gets exactly
-- those three; anon nothing; service_role all. No sequence.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 0. Checks --------------------------------------------------------------------
do $check$
declare
  v_unexpected text;
begin
  if not (has_table_privilege('auth.users', 'UPDATE')
          and has_table_privilege('auth.users', 'DELETE')
          and has_table_privilege('auth.identities', 'UPDATE')) then
    raise exception 'This role can''t update/delete auth.users or update auth.identities — nothing was applied';
  end if;

  -- Cascading or multi-column foreign keys that admin_merge_people doesn't
  -- know about (the "who did it" columns are handled generically).
  select string_agg(format('%s.%s -> %s (on delete %s, %s columns)',
                           c.conrelid::regclass, a.attname, c.confrelid::regclass, c.confdeltype,
                           cardinality(c.conkey)), E'\n')
    into v_unexpected
    from pg_constraint c
    join pg_class s on s.oid = c.conrelid
    join pg_namespace n on n.oid = s.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f'
     and c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass, 'public.volunteers'::regclass)
     and n.nspname = 'public'
     and (c.confdeltype = 'c' or cardinality(c.conkey) > 1)
     and (s.relname::text, a.attname::text) not in (
       ('profiles', 'id'),
       ('rsvps', 'user_id'),
       ('volunteer_signups', 'user_id'),
       ('waiver_signatures', 'user_id'),
       ('health_histories', 'user_id'),
       ('health_checkin_answers', 'user_id'),
       ('attendance_credits', 'user_id'),
       ('practical_instruction_checks', 'user_id'),
       ('volunteer_applications', 'user_id'),
       ('volunteers', 'user_id'),
       ('volunteer_screening_notes', 'volunteer_id'),
       ('volunteer_role_approvals', 'volunteer_id'),
       ('volunteer_certifications', 'volunteer_id'),
       ('volunteer_notes', 'volunteer_id'),
       ('volunteer_registration_details', 'volunteer_id')
     );

  if nullif(v_unexpected, '') is not null then
    raise exception E'Unexpected foreign keys reference people — nothing was applied:\n%', v_unexpected;
  end if;
end $check$;

-- ---- 1. "Not a duplicate" ----------------------------------------------------------
create table if not exists public.person_duplicate_dismissals (
  user_a uuid not null,
  user_b uuid not null,
  dismissed_by uuid references auth.users(id) on delete set null,
  dismissed_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);

alter table public.person_duplicate_dismissals enable row level security;

drop policy if exists person_duplicate_dismissals_select_admin on public.person_duplicate_dismissals;
create policy person_duplicate_dismissals_select_admin on public.person_duplicate_dismissals
  for select to authenticated
  using (public.is_admin());

drop policy if exists person_duplicate_dismissals_insert_admin on public.person_duplicate_dismissals;
create policy person_duplicate_dismissals_insert_admin on public.person_duplicate_dismissals
  for insert to authenticated
  with check (public.is_admin() and dismissed_by = auth.uid());

drop policy if exists person_duplicate_dismissals_delete_admin on public.person_duplicate_dismissals;
create policy person_duplicate_dismissals_delete_admin on public.person_duplicate_dismissals
  for delete to authenticated
  using (public.is_admin());

revoke all on public.person_duplicate_dismissals from anon;
revoke all on public.person_duplicate_dismissals from authenticated;
grant select, insert, delete on public.person_duplicate_dismissals to authenticated;
grant all on public.person_duplicate_dismissals to service_role;
-- No sequence: the key is the pair.

-- ---- 2. Likely duplicates ------------------------------------------------------------
create or replace function public.admin_possible_duplicates()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;

  return coalesce((
    with p as (
      select pr.id,
             case
               when nullif(btrim(pr.first_name), '') is not null and nullif(btrim(pr.last_name), '') is not null
               then lower(regexp_replace(btrim(pr.first_name) || ' ' || btrim(pr.last_name), '\s+', ' ', 'g'))
             end as name_key,
             nullif(right(regexp_replace(coalesce(pr.phone, ''), '\D', '', 'g'), 10), '') as phone_key
        from public.profiles pr
    ),
    pairs as (
      select a.id as a_id, b.id as b_id,
             array_remove(array[
               case when a.name_key = b.name_key then 'name' end,
               case when length(a.phone_key) = 10 and a.phone_key = b.phone_key then 'phone' end
             ], null) as reasons
        from p a
        join p b on a.id < b.id
                and (a.name_key = b.name_key or (length(a.phone_key) = 10 and a.phone_key = b.phone_key))
       where not exists (
         select 1 from public.person_duplicate_dismissals d where d.user_a = a.id and d.user_b = b.id
       )
    ),
    side as (
      select pr.id,
             jsonb_build_object(
               'id', pr.id,
               'name', nullif(concat_ws(' ', pr.first_name, pr.last_name), ''),
               'email', pr.email,
               'phone', pr.phone,
               'chapter', pr.chapter,
               'role', pr.role,
               'access_removed_at', pr.access_removed_at,
               'created_at', u.created_at,
               'last_sign_in_at', u.last_sign_in_at,
               'rsvps', (select count(*) from public.rsvps r where r.user_id = pr.id),
               'shifts', (select count(*) from public.volunteer_signups s where s.user_id = pr.id),
               'volunteer_status', (select v.status from public.volunteers v where v.user_id = pr.id)
             ) as info
        from public.profiles pr
        left join auth.users u on u.id = pr.id
       where pr.id in (select a_id from pairs union select b_id from pairs)
    )
    select jsonb_agg(
             jsonb_build_object('reasons', to_jsonb(pairs.reasons), 'a', sa.info, 'b', sb.info)
             order by sa.info->>'name' nulls last, pairs.a_id, pairs.b_id
           )
      from pairs
      join side sa on sa.id = pairs.a_id
      join side sb on sb.id = pairs.b_id
  ), '[]'::jsonb);
end $function$;

-- ---- 3. Merges are logged with removals --------------------------------------------
alter table public.person_removal_log
  drop constraint if exists person_removal_log_action_check;
alter table public.person_removal_log
  add constraint person_removal_log_action_check
  check (action in ('access_removed', 'access_restored', 'deleted', 'merged'));

-- ---- 4. Stamp triggers stand aside while a merge moves rows ------------------------
-- As the 2026-09-25 version, plus: admin_merge_people may change the owner
-- (only the owner) of a form.
create or replace function public.health_histories_immutable()
returns trigger
language plpgsql
as $function$
begin
  if current_setting('ftgf.merging_person', true) = 'on'
     and (to_jsonb(new) - 'user_id') = (to_jsonb(old) - 'user_id') then
    return new;
  end if;
  raise exception 'Health forms can''t be edited — submit a new one instead' using errcode = '42501';
end $function$;

-- As the 2026-09-28 version, plus: moving the answers to the kept profile
-- keeps when they were confirmed.
create or replace function public.volunteer_registration_details_stamp()
returns trigger
language plpgsql
as $function$
begin
  if tg_op = 'UPDATE'
     and current_setting('ftgf.merging_person', true) = 'on'
     and new.volunteer_id is distinct from old.volunteer_id then
    return new;
  end if;
  new.confirmed_at := now();
  return new;
end $function$;

-- As the 2026-10-12 version, plus: copying consent from the merged profile
-- keeps its date and wording instead of restamping them.
create or replace function public.profiles_sms_consent_stamp()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if tg_op = 'UPDATE' and current_setting('ftgf.merging_person', true) = 'on' and public.is_admin() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.sms_consent = old.sms_consent then
    new.sms_consent_at := old.sms_consent_at;
    new.sms_consent_text := old.sms_consent_text;
    new.sms_opted_out_at := old.sms_opted_out_at;
  elsif new.sms_consent then
    if nullif(btrim(new.sms_consent_text), '') is null then
      raise exception 'SMS consent needs the wording that was shown' using errcode = '22023';
    end if;
    new.sms_consent_at := now();
    new.sms_opted_out_at := null;
  elsif tg_op = 'UPDATE' then
    new.sms_opted_out_at := now();
    new.sms_consent_text := old.sms_consent_text;
    new.sms_consent_at := old.sms_consent_at;
  end if;
  return new;
end $function$;

-- ---- 5. The merge ----------------------------------------------------------------------
create or replace function public.admin_merge_people(
  p_keep_id uuid,
  p_merge_id uuid,
  p_confirm_email text,
  p_fields_from_merged text[] default '{}'::text[],
  p_login_from_merged boolean default false,
  p_volunteer_from_merged boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_keep public.profiles%rowtype;
  v_merge public.profiles%rowtype;
  v_merge_email text;
  v_keep_email text;
  v_login record;
  v_allowed text[];
  v_cols text[] := '{}'::text[];
  v_field text;
  v_counts jsonb;
  v_offered jsonb := '[]'::jsonb;
  v_status text;
  v_opportunity bigint;
  v_winner bigint;
  v_loser bigint;
  v_keep_vol boolean;
  v_merge_vol boolean;
  v_left boolean;
  v_certs jsonb;
  r record;
begin
  if not public.is_admin() then
    raise exception 'Only admins can merge profiles' using errcode = '42501';
  end if;
  if p_keep_id is null or p_merge_id is null or p_keep_id = p_merge_id then
    raise exception 'Pick two different profiles' using errcode = '22023';
  end if;
  if p_merge_id = auth.uid() then
    raise exception 'You can''t merge your own profile away — keep yours, or ask another admin' using errcode = '42501';
  end if;

  -- Same lock as admin_set_user_role, so the admin count holds.
  perform 1 from public.profiles where role = 'admin' for update;
  select * into v_keep from public.profiles where id = p_keep_id for update;
  if not found then
    raise exception 'The profile to keep wasn''t found';
  end if;
  select * into v_merge from public.profiles where id = p_merge_id for update;
  if not found then
    raise exception 'The profile to merge wasn''t found';
  end if;
  select coalesce(v_merge.email, u.email) into v_merge_email from auth.users u where u.id = p_merge_id;
  v_merge_email := coalesce(v_merge_email, v_merge.email);
  select coalesce(v_keep.email, u.email) into v_keep_email from auth.users u where u.id = p_keep_id;
  v_keep_email := coalesce(v_keep_email, v_keep.email);
  if v_merge_email is null or lower(btrim(coalesce(p_confirm_email, ''))) <> lower(btrim(v_merge_email)) then
    raise exception 'Type the merged profile''s email exactly to confirm' using errcode = '22023';
  end if;
  if exists (
       select 1 from public.volunteer_applications
        where user_id = p_keep_id and status not in ('approved', 'declined', 'withdrawn')
     ) and exists (
       select 1 from public.volunteer_applications
        where user_id = p_merge_id and status not in ('approved', 'declined', 'withdrawn')
     ) then
    raise exception 'Both have an open volunteer application. Withdraw one first, then merge.' using errcode = '22023';
  end if;

  -- Profile columns that can be copied, and the two groups.
  select array_agg(c.column_name::text) into v_allowed
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = 'profiles'
     and c.is_generated = 'NEVER'
     and c.column_name not in (
       'id', 'email', 'created_at', 'updated_at', 'access_removed_at', 'lead_events_checked_at',
       'role', 'led_chapters', 'is_admin', 'can_view_volunteer_screening', 'can_view_health_history',
       'sms_consent', 'sms_consent_at', 'sms_consent_text', 'sms_opted_out_at'
     );
  foreach v_field in array coalesce(p_fields_from_merged, '{}'::text[]) loop
    if v_field = 'access' then
      v_cols := v_cols || array['role', 'led_chapters', 'can_view_volunteer_screening', 'can_view_health_history'];
    elsif v_field = 'sms_consent' then
      v_cols := v_cols || array['sms_consent', 'sms_consent_at', 'sms_consent_text', 'sms_opted_out_at'];
    elsif v_field = any(v_allowed) then
      v_cols := v_cols || v_field;
    else
      raise exception 'Unknown profile field %', v_field using errcode = '22023';
    end if;
  end loop;
  select coalesce(array_agg(distinct c), '{}'::text[]) into v_cols from unnest(v_cols) c;

  v_counts := public.person_removal_counts(p_merge_id);

  -- Transaction-local; cleared again below. See the header.
  perform set_config('ftgf.merging_person', 'on', true);
  perform set_config('ftgf.deleting_person', 'on', true);

  -- ---- Profile fields
  if cardinality(v_cols) > 0 then
    execute format(
      'update public.profiles k set (%s) = (select %s from public.profiles d where d.id = $2) where k.id = $1',
      (select string_agg(format('%I', c), ', ') from unnest(v_cols) c),
      (select string_agg(format('d.%I', c), ', ') from unnest(v_cols) c)
    ) using p_keep_id, p_merge_id;
  end if;

  -- ---- RSVPs: one per event; the further-along one stays
  for r in
    select k.event_id, k.id as k_id, d.id as d_id,
           case when k.status = 'confirmed' and k.checked_in_at is not null then 5
                when k.status = 'confirmed' then 4 when k.status = 'offered' then 3
                when k.status = 'waitlisted' then 2 else 1 end as k_rank,
           case when d.status = 'confirmed' and d.checked_in_at is not null then 5
                when d.status = 'confirmed' then 4 when d.status = 'offered' then 3
                when d.status = 'waitlisted' then 2 else 1 end as d_rank
      from public.rsvps k
      join public.rsvps d on d.event_id = k.event_id
     where k.user_id = p_keep_id and d.user_id = p_merge_id
     order by k.event_id
  loop
    perform 1 from public.events where id = r.event_id for update;
    if r.d_rank > r.k_rank then
      v_winner := r.d_id; v_loser := r.k_id;
    else
      v_winner := r.k_id; v_loser := r.d_id;
    end if;
    update public.event_paper_waivers set rsvp_id = v_winner
     where rsvp_id = v_loser and not exists (select 1 from public.event_paper_waivers where rsvp_id = v_winner);
    update public.event_no_waiver_records set rsvp_id = v_winner
     where rsvp_id = v_loser and not exists (select 1 from public.event_no_waiver_records where rsvp_id = v_winner);
    update public.event_paper_waiver_removals set rsvp_id = v_winner where rsvp_id = v_loser;

    v_status := null;
    delete from public.rsvps where id = v_loser returning status into v_status;
    if v_status = 'confirmed' then
      update public.events
         set spots_taken = greatest(spots_taken - 1, 0), updated_at = now()
       where id = r.event_id;
    end if;
    if v_status in ('confirmed', 'offered') then
      v_offered := v_offered || coalesce((
        select jsonb_agg(jsonb_build_object('event_id', r.event_id, 'user_id', o.o_user_id, 'expires_at', o.o_expires_at))
          from public.offer_waitlisted_spots(r.event_id) o
      ), '[]'::jsonb);
    end if;
  end loop;
  update public.rsvps set user_id = p_keep_id where user_id = p_merge_id;

  -- ---- Volunteer shifts: one per role; the further-along one stays
  for r in
    select k.opportunity_id, k.id as k_id, d.id as d_id,
           case when k.status = 'confirmed' and k.checked_in_at is not null then 3
                when k.status = 'confirmed' then 2 else 1 end as k_rank,
           case when d.status = 'confirmed' and d.checked_in_at is not null then 3
                when d.status = 'confirmed' then 2 else 1 end as d_rank
      from public.volunteer_signups k
      join public.volunteer_signups d on d.opportunity_id = k.opportunity_id
     where k.user_id = p_keep_id and d.user_id = p_merge_id
     order by k.opportunity_id
  loop
    perform 1 from public.volunteer_opportunities where id = r.opportunity_id for update;
    v_loser := case when r.d_rank > r.k_rank then r.k_id else r.d_id end;
    v_status := null;
    delete from public.volunteer_signups where id = v_loser returning status, opportunity_id into v_status, v_opportunity;
    if v_status = 'confirmed' then
      update public.volunteer_opportunities
         set slots_taken = greatest(slots_taken - 1, 0)
       where id = v_opportunity;
    end if;
  end loop;
  update public.volunteer_signups set user_id = p_keep_id where user_id = p_merge_id;

  -- ---- Waivers: the earlier signature of the same waiver stays
  delete from public.waiver_signatures d
   using public.waiver_signatures k
   where d.user_id = p_merge_id and k.user_id = p_keep_id
     and k.waiver_id = d.waiver_id and d.signed_at >= k.signed_at;
  delete from public.waiver_signatures k
   using public.waiver_signatures d
   where k.user_id = p_keep_id and d.user_id = p_merge_id and k.waiver_id = d.waiver_id;
  update public.waiver_signatures set user_id = p_keep_id where user_id = p_merge_id;

  -- ---- Forms, checks and applications: all moved
  update public.health_histories set user_id = p_keep_id where user_id = p_merge_id;
  update public.health_checkin_answers set user_id = p_keep_id where user_id = p_merge_id;
  update public.practical_instruction_checks set user_id = p_keep_id where user_id = p_merge_id;
  update public.volunteer_applications set user_id = p_keep_id where user_id = p_merge_id;

  -- ---- Attendance credit: one per person
  if exists (select 1 from public.attendance_credits where user_id = p_keep_id) then
    update public.attendance_credits k
       set events = k.events + d.events,
           note = k.note || '; ' || d.note
      from public.attendance_credits d
     where k.user_id = p_keep_id and d.user_id = p_merge_id;
    delete from public.attendance_credits where user_id = p_merge_id;
  else
    update public.attendance_credits set user_id = p_keep_id where user_id = p_merge_id;
  end if;

  -- ---- Volunteer record
  v_keep_vol := exists (select 1 from public.volunteers where user_id = p_keep_id);
  v_merge_vol := exists (select 1 from public.volunteers where user_id = p_merge_id);
  if v_merge_vol then
    if not v_keep_vol then
      insert into public.volunteers
      select (jsonb_populate_record(null::public.volunteers, to_jsonb(v) || jsonb_build_object('user_id', p_keep_id))).*
        from public.volunteers v
       where v.user_id = p_merge_id;
    elsif p_volunteer_from_merged then
      execute format(
        'update public.volunteers k set (%s) = (select %s from public.volunteers d where d.user_id = $2) where k.user_id = $1',
        (select string_agg(format('%I', c.column_name), ', ')
           from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = 'volunteers' and c.column_name <> 'user_id'),
        (select string_agg(format('d.%I', c.column_name), ', ')
           from information_schema.columns c
          where c.table_schema = 'public' and c.table_name = 'volunteers' and c.column_name <> 'user_id')
      ) using p_keep_id, p_merge_id;
    end if;

    -- A role approved on both stays approved once (the kept one's).
    delete from public.volunteer_role_approvals d
     where d.volunteer_id = p_merge_id and d.revoked_at is null
       and exists (
         select 1 from public.volunteer_role_approvals k
          where k.volunteer_id = p_keep_id and k.role_type_id = d.role_type_id and k.revoked_at is null
       );
    update public.volunteer_role_approvals set volunteer_id = p_keep_id where volunteer_id = p_merge_id;
    update public.volunteer_certifications set volunteer_id = p_keep_id where volunteer_id = p_merge_id;

    if exists (select 1 from public.volunteer_notes where volunteer_id = p_keep_id) then
      update public.volunteer_notes k
         set notes = concat_ws(E'\n\n', nullif(btrim(k.notes), ''), nullif(btrim(d.notes), ''))
        from public.volunteer_notes d
       where k.volunteer_id = p_keep_id and d.volunteer_id = p_merge_id;
      delete from public.volunteer_notes where volunteer_id = p_merge_id;
    else
      update public.volunteer_notes set volunteer_id = p_keep_id where volunteer_id = p_merge_id;
    end if;

    if exists (select 1 from public.volunteer_screening_notes where volunteer_id = p_keep_id) then
      update public.volunteer_screening_notes k
         set admin_notes = nullif(concat_ws(E'\n\n', nullif(btrim(k.admin_notes), ''), nullif(btrim(d.admin_notes), '')), '')
        from public.volunteer_screening_notes d
       where k.volunteer_id = p_keep_id and d.volunteer_id = p_merge_id;
      delete from public.volunteer_screening_notes where volunteer_id = p_merge_id;
    else
      update public.volunteer_screening_notes set volunteer_id = p_keep_id where volunteer_id = p_merge_id;
    end if;

    if exists (select 1 from public.volunteer_registration_details where volunteer_id = p_keep_id)
       and exists (select 1 from public.volunteer_registration_details where volunteer_id = p_merge_id) then
      if p_volunteer_from_merged then
        delete from public.volunteer_registration_details where volunteer_id = p_keep_id;
      else
        delete from public.volunteer_registration_details where volunteer_id = p_merge_id;
      end if;
    end if;
    update public.volunteer_registration_details set volunteer_id = p_keep_id where volunteer_id = p_merge_id;
    -- The merged volunteers row itself goes after the check below.
  end if;

  -- ---- Everything else that names them
  update public.events set lead_user_id = p_keep_id where lead_user_id = p_merge_id;
  for r in select * from public.person_other_references() loop
    execute format('update %s set %I = $1 where %I = $2', r.src, r.col, r.col) using p_keep_id, p_merge_id;
  end loop;

  -- Columns with no foreign key.
  update public.member_touches set member_id = p_keep_id where member_id = p_merge_id;
  update public.sms_messages set user_id = p_keep_id where user_id = p_merge_id;
  delete from public.bulk_email_recipients d
   where d.user_id = p_merge_id
     and exists (select 1 from public.bulk_email_recipients k where k.bulk_email_id = d.bulk_email_id and k.user_id = p_keep_id);
  update public.bulk_email_recipients set user_id = p_keep_id where user_id = p_merge_id;
  if exists (select 1 from public.email_preference_tokens where user_id = p_keep_id) then
    delete from public.email_preference_tokens where user_id = p_merge_id;
  else
    update public.email_preference_tokens set user_id = p_keep_id where user_id = p_merge_id;
  end if;
  if exists (select 1 from public.walkup_welcome_emails where user_id = p_keep_id) then
    delete from public.walkup_welcome_emails where user_id = p_merge_id;
  else
    update public.walkup_welcome_emails set user_id = p_keep_id where user_id = p_merge_id;
  end if;
  delete from public.person_duplicate_dismissals where p_merge_id in (user_a, user_b);

  -- ---- Nothing may be left pointing at them (it would be cascaded away).
  -- Their own profile and volunteers rows are deleted just after.
  for r in
    select c.conrelid::regclass as src, a.attname as col
      from pg_constraint c
      join pg_class s on s.oid = c.conrelid
      join pg_namespace n on n.oid = s.relnamespace
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f'
       and c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass, 'public.volunteers'::regclass)
       and n.nspname = 'public'
       and (s.relname::text, a.attname::text) not in (('profiles', 'id'), ('volunteers', 'user_id'))
  loop
    execute format('select exists (select 1 from %s where %I = $1)', r.src, r.col) into v_left using p_merge_id;
    if v_left then
      raise exception 'Something still points at the merged profile (%.%) — nothing was changed', r.src, r.col;
    end if;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'file_path', c.file_path)), '[]'::jsonb)
    into v_certs
    from public.volunteer_certifications c
   where c.volunteer_id = p_keep_id and c.file_path like p_merge_id::text || '/%';

  perform public.log_person_removal(
    'merged', p_merge_id, v_merge_email,
    nullif(concat_ws(' ', v_merge.first_name, v_merge.last_name), ''),
    jsonb_build_object(
      'counts', v_counts,
      'kept_user_id', p_keep_id,
      'kept_email', v_keep_email,
      'login_from_merged', p_login_from_merged,
      'fields_from_merged', to_jsonb(v_cols),
      'volunteer_from_merged', p_volunteer_from_merged,
      'previous_role', v_merge.role
    ),
    'Duplicate of ' || coalesce(nullif(concat_ws(' ', v_keep.first_name, v_keep.last_name), '') || ' <' || v_keep_email || '>', v_keep_email)
  );

  -- ---- The merged profile and its login go; the kept login may take its email
  if p_login_from_merged then
    select u.email, u.encrypted_password, u.email_confirmed_at into v_login
      from auth.users u where u.id = p_merge_id;
  end if;

  delete from public.volunteers where user_id = p_merge_id;
  delete from public.profiles where id = p_merge_id;
  delete from auth.users where id = p_merge_id;

  if p_login_from_merged then
    update auth.users
       set email = v_login.email,
           encrypted_password = v_login.encrypted_password,
           email_confirmed_at = coalesce(v_login.email_confirmed_at, email_confirmed_at, now()),
           updated_at = now()
     where id = p_keep_id;
    update auth.identities
       set identity_data = identity_data || jsonb_build_object('email', v_login.email),
           updated_at = now()
     where user_id = p_keep_id and provider = 'email';
    update public.profiles set email = v_login.email where id = p_keep_id;
    v_keep_email := v_login.email;
  end if;

  if not exists (select 1 from public.profiles where role = 'admin') then
    raise exception 'That would leave no admin. Keep the admin''s access in the merge, or make someone else an admin first.'
      using errcode = '42501';
  end if;

  perform set_config('ftgf.merging_person', '', true);
  perform set_config('ftgf.deleting_person', '', true);

  return jsonb_build_object('offered', v_offered, 'certifications', v_certs, 'email', v_keep_email);
end $function$;

-- ---- Grants --------------------------------------------------------------------------------
-- Admin-only (each re-checks is_admin()).
revoke all on function public.admin_possible_duplicates() from public, anon;
grant execute on function public.admin_possible_duplicates() to authenticated;
revoke all on function public.admin_merge_people(uuid, uuid, text, text[], boolean, boolean) from public, anon;
grant execute on function public.admin_merge_people(uuid, uuid, text, text[], boolean, boolean) to authenticated;
-- Trigger functions: as before.
revoke all on function public.health_histories_immutable() from public, anon, authenticated;
revoke all on function public.volunteer_registration_details_stamp() from public, anon, authenticated;
revoke all on function public.profiles_sms_consent_stamp() from public, anon, authenticated;

commit;

-- =============================================================================
-- 2026-10-26 — Waiving the practical instruction check
-- =============================================================================
-- For instructors an admin already knows well and can vouch for: an admin
-- can record a practical check with outcome 'waived' instead of running the
-- 45 minutes on the water. It's a row in practical_instruction_checks like
-- any other check, so the existing rules carry over: the LATEST check counts
-- (a later needs_work / not_ready replaces a waiver), it's insert-only, and
-- every display shows the date and who recorded it.
--
-- 1. outcome accepts 'waived'. A waiver must say why (notes, non-blank);
--    assessor_name holds who is vouching for them.
-- 2. Only an admin can record a waiver (the insert policy). Chapter leads
--    record passed / needs_work / not_ready as before.
-- 3. The shift block (volunteer_signups_practical_check_guard) treats
--    'waived' the same as 'passed', still as of the shift's date, so a
--    waiver dated today covers upcoming shifts, not past ones.
--
-- Approving someone for Fishing Instructor still doesn't clear the check on
-- its own; the waiver is the explicit step (also offered on the approval
-- screen). No new table, so no new grants. Safe to re-run. One transaction.

begin;

-- ---- 1. 'waived', with a reason ----------------------------------------------------------
alter table public.practical_instruction_checks
  drop constraint if exists practical_instruction_checks_outcome_check;
alter table public.practical_instruction_checks
  add constraint practical_instruction_checks_outcome_check
  check (outcome in ('passed', 'needs_work', 'not_ready', 'waived'));

alter table public.practical_instruction_checks
  drop constraint if exists practical_instruction_checks_waiver_reason;
alter table public.practical_instruction_checks
  add constraint practical_instruction_checks_waiver_reason
  check (outcome <> 'waived' or btrim(coalesce(notes, '')) <> '');

-- ---- 2. Admins only for a waiver --------------------------------------------------------
drop policy if exists practical_instruction_checks_insert on public.practical_instruction_checks;
create policy practical_instruction_checks_insert on public.practical_instruction_checks
  for insert to authenticated
  with check (
    public.can_record_practical_check(user_id)
    and (outcome <> 'waived' or public.is_admin())
  );

-- ---- 3. The shift block: waived counts as passed ------------------------------------------
-- Same as the 2026-10-06 version apart from accepting 'waived'.
create or replace function public.volunteer_signups_practical_check_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_needs_check boolean;
  v_shift_date date;
  v_outcome text;
  v_passed_later boolean;
  v_override text := nullif(btrim(coalesce(current_setting('ftgf.practical_check_override', true), '')), '');
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;

  select e.requires_health_history and rt.key in ('fishing_instructor', 'lead_fly_fishing_instructor')
    into v_needs_check
    from public.volunteer_opportunities vo
    join public.events e on e.id = vo.event_id
    left join public.volunteer_role_types rt on rt.id = vo.role_type_id
   where vo.id = new.opportunity_id;
  if not coalesce(v_needs_check, false) then
    return new;
  end if;

  v_shift_date := public.opportunity_shift_date(new.opportunity_id);
  v_outcome := public.latest_practical_check_outcome(new.user_id, v_shift_date);
  if v_outcome in ('passed', 'waived') then
    return new;
  end if;
  v_passed_later := public.latest_practical_check_outcome(new.user_id) in ('passed', 'waived');

  if v_override is not null and public.is_admin() then
    new.practical_check_override_reason := v_override;
    new.practical_check_override_by := auth.uid();
    new.practical_check_override_at := now();
    return new;
  end if;

  raise exception '%', case
    when auth.uid() is not null and new.user_id = auth.uid() then
      'This shift is fishing instruction at a retreat or on-the-water event, which needs a practical instruction check first — 45 minutes on the water with an experienced instructor. Contact your chapter lead to set one up.'
    else
      'This person hadn''t passed a practical instruction check by this shift''s date' ||
        case
          when v_passed_later then ' (they passed one later)'
          when v_outcome is not null then ' (their latest check by then wasn''t a pass)'
          else ''
        end ||
        ', which instructor shifts at this event need.' ||
        case when public.is_admin() then ' You can add them anyway with a reason, or waive the check on their page.'
             else ' Only an admin can override that.' end
  end
  using errcode = 'P0001', hint = 'practical_check_required';
end $function$;

revoke all on function public.volunteer_signups_practical_check_guard() from public, anon, authenticated;

commit;

-- Check it: expect both constraints, and the policy's check mentioning 'waived'.
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conrelid = 'public.practical_instruction_checks'::regclass and contype = 'c';
--   select with_check from pg_policies
--    where tablename = 'practical_instruction_checks' and policyname = 'practical_instruction_checks_insert';

-- =============================================================================
-- 2026-10-28 — Therapy Support, part 1: requests and review
-- =============================================================================
-- Run 2026-10-28.
--
-- Two programs, one system:
--   - Scholarship: a participant who already has a therapist asks FTGF to
--     help pay; FTGF pays the therapist a flat rate per session.
--   - Partner office: for someone without a therapist; a partner office
--     gives FTGF a number of free sessions a month and FTGF refers people.
-- Both cap at 12 sessions per approval; after that, a renewal (linked to
-- the approval it follows) goes through the same review.
--
-- PRIVACY FIRST. Only an ADMIN who ALSO has profiles.can_manage_therapy_support
-- can see anything here. Being an admin isn't enough. The rule lives in ONE
-- place, can_manage_therapy_support(), and everything reads and writes
-- through SECURITY DEFINER functions that call it. No API role has any
-- grant on any table below: not anon, not authenticated, and not
-- service_role either (the stricter health_histories precedent in
-- CLAUDE.md, taken one step further: even a participant's own submission
-- goes through submit_support_request(), not a table insert). So Members,
-- rosters, the digests (service role) and every existing admin view can't
-- reach this data even by mistake; a query from any of them fails with
-- "permission denied" instead of returning rows.
--
-- No clinical information is stored: names, dates, counts, dollar amounts,
-- and one optional "anything you'd like us to know" note.
--
-- 1. profiles.can_manage_therapy_support. Default false. Only honoured for
--    an admin, and cleared automatically whenever someone stops being an
--    admin (demoted, access removed). It's changed ONLY through
--    therapy_admin_set_manager(), which only someone who already has it can
--    call, or from the SQL editor. An admin without the flag can't give it
--    to themselves: profiles_therapy_flag_guard refuses every other route,
--    admin_set_data_access included. The merge's 'access' group doesn't
--    include it, so merging profiles never grants it.
--    BOOTSTRAP: after running this, turn it on for yourself in the SQL
--    editor (last statement of this script, commented out).
--
-- 2. therapy_settings (one row): the scholarship flat rate per session and
--    the partner office's free sessions per month. Managed from Therapy
--    Support → Settings, not the shared Setup page: app_settings is
--    readable by every signed-in person.
--
-- 3. therapy_therapists: reusable therapist records (several participants
--    may share one).
--
-- 4. therapy_requests: one row per request or renewal (renewal_of → the
--    approval it follows; one renewal per approval). The participant's
--    chapter and its region are copied in at submission, so reports don't
--    move when someone changes chapter. user_id is a nullable foreign key
--    with ON DELETE SET NULL, so:
--      - deleting a person keeps their requests as anonymous counts; a
--        trigger then clears the free-text note and their availability;
--      - merging two profiles moves the requests to the kept one (the
--        merge's generic loop over set-null references), with no change to
--        admin_merge_people or admin_delete_person.
--    No unique index on user_id (one open request at a time is enforced in
--    submit_support_request instead), so a merge can never fail on a
--    therapy constraint and name it to an admin without the flag.
--
-- 5. therapy_sessions: one row per session against an approved request. No
--    screen records them yet (part 2), but sessions used out of 12 and the
--    partner office's monthly count read from it already.
--
-- 6. therapy_access_log: append-only, following health_access_log. Every
--    view of one participant's record ('view') and every load of the
--    request list ('list', which shows names) is logged by the function that
--    reads it, in the same call. Nobody can update, delete or truncate it,
--    the table owner included. Only flag holders can read it (through
--    therapy_admin_access_log()); plain admins can't, unlike
--    health_access_log, since knowing whose record was opened would show
--    who is in the program. No foreign keys.
--
-- 7. person_removal_counts (the Remove person preview) no longer counts
--    therapy_* rows among "records that name them", which would otherwise
--    hint at a request to an admin without access. Deleting still keeps the
--    requests as anonymous counts (point 4).

-- Eligibility: check-ins ever = distinct events checked in at as a
-- participant or on a volunteer shift, plus attendance credits (events
-- before the portal). Zero → flagged; an approval then needs an override
-- reason (enforced here, not just on the page).
--
-- Partner office slots: "this month" = partner-office sessions logged with
-- a date in the current month (America/Denver). Referring someone when
-- that's at or over the monthly number waitlists them for next month
-- instead.
--
-- New tables ship with their grants: RLS on with no policies, and all
-- privileges revoked from anon, authenticated and service_role (none is
-- needed: only the SECURITY DEFINER functions below, owned by postgres,
-- touch the tables). Sequences likewise.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. The flag ----------------------------------------------------------------------
alter table public.profiles
  add column if not exists can_manage_therapy_support boolean not null default false;

-- THE rule: an admin with the flag. Nothing else ever decides access.
create or replace function public.can_manage_therapy_support()
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select auth.uid() is not null
     and coalesce(
       (select role = 'admin' and can_manage_therapy_support from public.profiles where id = auth.uid()),
       false
     );
$function$;

-- Refuses unless the caller passes the rule. Every function below starts
-- with it.
create or replace function public.therapy_require_manager()
returns void
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if not public.can_manage_therapy_support() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
end $function$;

-- Runs after profiles_role_guard (name order), so it sees the final role.
-- Clearing is always allowed (and forced for a non-admin); setting or
-- clearing it by any API route other than therapy_admin_set_manager is
-- refused. auth.uid() null = SQL editor or another trusted context.
create or replace function public.profiles_therapy_flag_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_was boolean := case when tg_op = 'UPDATE' then old.can_manage_therapy_support else false end;
begin
  if new.role is distinct from 'admin' then
    new.can_manage_therapy_support := false;
    return new;
  end if;
  if new.can_manage_therapy_support is distinct from v_was
     and auth.uid() is not null
     and coalesce(current_setting('ftgf.setting_therapy_access', true), '') <> 'on' then
    raise exception 'This access is changed only from its own settings page' using errcode = '42501';
  end if;
  return new;
end $function$;

drop trigger if exists profiles_therapy_flag_guard on public.profiles;
create trigger profiles_therapy_flag_guard
  before insert or update on public.profiles
  for each row execute function public.profiles_therapy_flag_guard();

revoke all on function public.profiles_therapy_flag_guard() from public, anon, authenticated;

-- ---- 2. Settings ------------------------------------------------------------------------
create table if not exists public.therapy_settings (
  id boolean primary key default true check (id),
  -- What FTGF pays a therapist per scholarship session. Null = not set yet
  -- (scholarship approvals are refused until it is).
  scholarship_rate_cents integer check (scholarship_rate_cents is null or scholarship_rate_cents > 0),
  -- Free sessions the partner office gives FTGF each month.
  partner_monthly_sessions integer not null default 10 check (partner_monthly_sessions >= 0),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.therapy_settings (id) values (true) on conflict (id) do nothing;

alter table public.therapy_settings enable row level security;
-- No policies: no API role has a grant.
revoke all on public.therapy_settings from anon, authenticated, service_role;

-- ---- 3. Therapists ----------------------------------------------------------------------
create table if not exists public.therapy_therapists (
  id bigserial primary key,
  name text not null check (btrim(name) <> '' and char_length(name) <= 200),
  practice text check (char_length(practice) <= 200),
  email text check (char_length(email) <= 200),
  phone text check (char_length(phone) <= 50),
  license_type text check (char_length(license_type) <= 100),
  license_state text check (license_state is null or license_state ~ '^[A-Z]{2}$'),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.therapy_therapists enable row level security;
revoke all on public.therapy_therapists from anon, authenticated, service_role;
revoke all on sequence public.therapy_therapists_id_seq from anon, authenticated, service_role;

-- ---- 4. Requests --------------------------------------------------------------------------
create table if not exists public.therapy_requests (
  id bigserial primary key,
  -- Null once the person is deleted: the row stays as an anonymous count.
  user_id uuid references public.profiles(id) on delete set null,
  program text not null check (program in ('scholarship', 'partner')),
  status text not null default 'submitted'
    check (status in ('submitted', 'approved', 'declined', 'waitlisted', 'complete')),
  renewal_of bigint references public.therapy_requests(id) on delete restrict,
  -- Copied from the profile at submission.
  chapter text,
  region text,
  submitted_at timestamptz not null default now(),

  -- Scholarship: their therapist, as they gave it.
  therapist_name text check (char_length(therapist_name) <= 200),
  therapist_practice text check (char_length(therapist_practice) <= 200),
  therapist_email text check (char_length(therapist_email) <= 200),
  therapist_phone text check (char_length(therapist_phone) <= 50),
  therapist_license_type text check (char_length(therapist_license_type) <= 100),
  therapist_license_state text check (therapist_license_state is null or therapist_license_state ~ '^[A-Z]{2}$'),
  has_insurance text check (has_insurance in ('yes', 'no', 'not_sure')),

  -- Partner office.
  contact_preference text check (contact_preference in ('email', 'phone', 'text')),
  availability text check (char_length(availability) <= 500),

  -- "Anything you'd like us to know" (optional).
  note text check (char_length(note) <= 2000),

  -- Review.
  therapist_id bigint references public.therapy_therapists(id) on delete restrict,
  rate_cents integer check (rate_cents is null or rate_cents > 0),
  rate_agreed_at timestamptz,
  sessions_approved integer check (sessions_approved is null or sessions_approved > 0),
  approved_at timestamptz,
  approved_by uuid references public.profiles(id) on delete set null,
  referred_at timestamptz,
  waitlist_month date,
  eligibility_override_reason text check (char_length(eligibility_override_reason) <= 1000),
  status_changed_at timestamptz not null default now(),
  status_changed_by uuid references public.profiles(id) on delete set null,

  constraint therapy_requests_program_fields check (
    (program = 'scholarship' and therapist_name is not null and has_insurance is not null)
    -- A deleted person's partner request loses its contact preference.
    or (program = 'partner' and (contact_preference is not null or user_id is null))
  ),
  constraint therapy_requests_approved_fields check (
    status not in ('approved', 'complete')
    or (approved_at is not null
        and sessions_approved is not null
        and (program = 'partner' or (therapist_id is not null and rate_cents is not null and rate_agreed_at is not null)))
  )
);

create index if not exists therapy_requests_user_idx on public.therapy_requests (user_id);
create unique index if not exists therapy_requests_one_renewal on public.therapy_requests (renewal_of)
  where renewal_of is not null;

alter table public.therapy_requests enable row level security;
revoke all on public.therapy_requests from anon, authenticated, service_role;
revoke all on sequence public.therapy_requests_id_seq from anon, authenticated, service_role;

-- Deleting the person (user_id → null via the foreign key) also clears
-- what they wrote about themselves.
create or replace function public.therapy_requests_anonymize()
returns trigger
language plpgsql
as $function$
begin
  if old.user_id is not null and new.user_id is null then
    new.note := null;
    new.availability := null;
    new.contact_preference := null;
  end if;
  return new;
end $function$;

drop trigger if exists therapy_requests_anonymize on public.therapy_requests;
create trigger therapy_requests_anonymize
  before update on public.therapy_requests
  for each row execute function public.therapy_requests_anonymize();

revoke all on function public.therapy_requests_anonymize() from public, anon, authenticated;

-- ---- 5. Sessions --------------------------------------------------------------------------
create table if not exists public.therapy_sessions (
  id bigserial primary key,
  request_id bigint not null references public.therapy_requests(id) on delete restrict,
  session_date date not null,
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_at timestamptz not null default now()
);

create index if not exists therapy_sessions_request_idx on public.therapy_sessions (request_id);
create index if not exists therapy_sessions_date_idx on public.therapy_sessions (session_date);

alter table public.therapy_sessions enable row level security;
revoke all on public.therapy_sessions from anon, authenticated, service_role;
revoke all on sequence public.therapy_sessions_id_seq from anon, authenticated, service_role;

-- ---- 6. Access log ------------------------------------------------------------------------
create table if not exists public.therapy_access_log (
  id bigserial primary key,
  accessed_by uuid not null,
  -- Null for a 'list' (many people at once).
  subject_user_id uuid,
  request_id bigint,
  action text not null check (action in ('view', 'list')),
  accessed_at timestamptz not null default now(),
  constraint therapy_access_log_subject check (action = 'list' or request_id is not null)
);

create index if not exists therapy_access_log_subject_idx
  on public.therapy_access_log (subject_user_id, accessed_at desc);
create index if not exists therapy_access_log_time_idx
  on public.therapy_access_log (accessed_at desc);

alter table public.therapy_access_log enable row level security;
revoke all on public.therapy_access_log from anon, authenticated, service_role;
revoke all on sequence public.therapy_access_log_id_seq from anon, authenticated, service_role;

create or replace function public.therapy_access_log_immutable()
returns trigger
language plpgsql
as $function$
begin
  raise exception 'The access log is append-only — entries can''t be changed or removed'
    using errcode = '42501';
end $function$;

drop trigger if exists therapy_access_log_no_update_delete on public.therapy_access_log;
create trigger therapy_access_log_no_update_delete
  before update or delete on public.therapy_access_log
  for each row execute function public.therapy_access_log_immutable();

drop trigger if exists therapy_access_log_no_truncate on public.therapy_access_log;
create trigger therapy_access_log_no_truncate
  before truncate on public.therapy_access_log
  for each statement execute function public.therapy_access_log_immutable();

revoke all on function public.therapy_access_log_immutable() from public, anon, authenticated;

-- Internal: re-checks the rule, stamps who/when itself.
create or replace function public.therapy_log_access(p_subject_user_id uuid, p_request_id bigint, p_action text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  insert into public.therapy_access_log (accessed_by, subject_user_id, request_id, action)
  values (auth.uid(), p_subject_user_id, p_request_id, p_action);
end $function$;

-- ---- 7. Helpers ---------------------------------------------------------------------------
-- Check-ins ever: distinct events checked in at (attending or on a shift),
-- plus attendance credits. The last date is from the portal only (a credit
-- has no event date).
create or replace function public.therapy_checkin_history(p_user_id uuid)
returns table (checkins integer, last_checkin timestamptz)
language sql
security definer
set search_path to 'public'
stable
as $function$
  with ev as (
    select r.event_id, r.checked_in_at
      from public.rsvps r
     where r.user_id = p_user_id and r.checked_in_at is not null
    union all
    select vo.event_id, s.checked_in_at
      from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where s.user_id = p_user_id and s.checked_in_at is not null
  )
  select (select count(distinct event_id) from ev)::integer
         + coalesce((select c.events from public.attendance_credits c where c.user_id = p_user_id), 0),
         (select max(checked_in_at) from ev);
$function$;

create or replace function public.therapy_sessions_used(p_request_id bigint)
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select count(*)::integer from public.therapy_sessions where request_id = p_request_id;
$function$;

create or replace function public.therapy_current_month()
returns date
language sql
stable
as $function$
  select date_trunc('month', now() at time zone 'America/Denver')::date;
$function$;

-- The partner office this month: sessions logged, the monthly number, and
-- who's waitlisted for next month.
create or replace function public.therapy_partner_usage()
returns table (month date, used integer, slots integer, waitlisted_next_month integer)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_month date := public.therapy_current_month();
begin
  perform public.therapy_require_manager();
  return query
  select v_month,
         (select count(*)::integer
            from public.therapy_sessions s
            join public.therapy_requests q on q.id = s.request_id
           where q.program = 'partner'
             and s.session_date >= v_month
             and s.session_date < (v_month + interval '1 month')::date),
         (select partner_monthly_sessions from public.therapy_settings where id),
         (select count(*)::integer
            from public.therapy_requests q
           where q.program = 'partner' and q.status = 'waitlisted'
             and q.waitlist_month <= (v_month + interval '1 month')::date);
end $function$;

-- ---- 8. Participant ------------------------------------------------------------------------
create or replace function public.submit_support_request(
  p_program text,
  p_therapist_name text default null,
  p_therapist_practice text default null,
  p_therapist_email text default null,
  p_therapist_phone text default null,
  p_therapist_license_type text default null,
  p_therapist_license_state text default null,
  p_has_insurance text default null,
  p_contact_preference text default null,
  p_availability text default null,
  p_note text default null
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_chapter text;
  v_region text;
  v_id bigint;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if p_program not in ('scholarship', 'partner') then
    raise exception 'Choose whether you currently have a therapist' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.therapy_requests
     where user_id = v_uid and status in ('submitted', 'approved', 'waitlisted')
  ) then
    raise exception 'You already have a request open. We''ll be in touch about it.' using errcode = '22023';
  end if;
  if p_program = 'scholarship' then
    if nullif(btrim(p_therapist_name), '') is null then
      raise exception 'Add your therapist''s name' using errcode = '22023';
    end if;
    if p_has_insurance is null or p_has_insurance not in ('yes', 'no', 'not_sure') then
      raise exception 'Let us know whether you have insurance that could help' using errcode = '22023';
    end if;
  else
    if p_contact_preference is null or p_contact_preference not in ('email', 'phone', 'text') then
      raise exception 'Choose how you''d like to be contacted' using errcode = '22023';
    end if;
  end if;

  select p.chapter, rg.name into v_chapter, v_region
    from public.profiles p
    left join public.chapters c on c.name = p.chapter
    left join public.regions rg on rg.id = c.region_id
   where p.id = v_uid;

  insert into public.therapy_requests (
    user_id, program, chapter, region,
    therapist_name, therapist_practice, therapist_email, therapist_phone,
    therapist_license_type, therapist_license_state, has_insurance,
    contact_preference, availability, note
  ) values (
    v_uid, p_program, v_chapter, v_region,
    case when p_program = 'scholarship' then btrim(p_therapist_name) end,
    case when p_program = 'scholarship' then nullif(btrim(p_therapist_practice), '') end,
    case when p_program = 'scholarship' then nullif(btrim(p_therapist_email), '') end,
    case when p_program = 'scholarship' then nullif(btrim(p_therapist_phone), '') end,
    case when p_program = 'scholarship' then nullif(btrim(p_therapist_license_type), '') end,
    case when p_program = 'scholarship' then nullif(upper(btrim(p_therapist_license_state)), '') end,
    case when p_program = 'scholarship' then p_has_insurance end,
    case when p_program = 'partner' then p_contact_preference end,
    case when p_program = 'partner' then nullif(btrim(p_availability), '') end,
    nullif(btrim(p_note), '')
  )
  returning id into v_id;
  return v_id;
end $function$;

-- A renewal of one of the caller's approvals that has used all its
-- sessions: same program and details, linked to it, back to 'submitted'.
create or replace function public.request_support_renewal(p_previous_id bigint, p_note text default null)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_prev public.therapy_requests%rowtype;
  v_chapter text;
  v_region text;
  v_id bigint;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into v_prev from public.therapy_requests where id = p_previous_id and user_id = v_uid for update;
  if not found then
    raise exception 'Request not found' using errcode = '22023';
  end if;
  if v_prev.sessions_approved is null
     or public.therapy_sessions_used(v_prev.id) < v_prev.sessions_approved
     or v_prev.status not in ('approved', 'complete') then
    raise exception 'A renewal can be requested once all approved sessions are used' using errcode = '22023';
  end if;
  if exists (select 1 from public.therapy_requests where renewal_of = v_prev.id) then
    raise exception 'A renewal has already been requested' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.therapy_requests
     where user_id = v_uid and status in ('submitted', 'waitlisted') and id <> v_prev.id
  ) then
    raise exception 'You already have a request open. We''ll be in touch about it.' using errcode = '22023';
  end if;

  -- The approval it renews is finished.
  update public.therapy_requests
     set status = 'complete', status_changed_at = now(), status_changed_by = v_uid
   where id = v_prev.id and status <> 'complete';

  select p.chapter, rg.name into v_chapter, v_region
    from public.profiles p
    left join public.chapters c on c.name = p.chapter
    left join public.regions rg on rg.id = c.region_id
   where p.id = v_uid;

  insert into public.therapy_requests (
    user_id, program, renewal_of, chapter, region,
    therapist_name, therapist_practice, therapist_email, therapist_phone,
    therapist_license_type, therapist_license_state, has_insurance,
    contact_preference, availability, note, therapist_id
  ) values (
    v_uid, v_prev.program, v_prev.id, v_chapter, v_region,
    v_prev.therapist_name, v_prev.therapist_practice, v_prev.therapist_email, v_prev.therapist_phone,
    v_prev.therapist_license_type, v_prev.therapist_license_state, v_prev.has_insurance,
    v_prev.contact_preference, v_prev.availability, nullif(btrim(p_note), ''), v_prev.therapist_id
  )
  returning id into v_id;
  return v_id;
end $function$;

-- The caller's own requests: status and sessions only. Nothing else.
create or replace function public.my_support_requests()
returns table (
  id bigint,
  program text,
  status text,
  submitted_at timestamptz,
  is_renewal boolean,
  sessions_approved integer,
  sessions_used integer,
  can_renew boolean
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select q.id, q.program, q.status, q.submitted_at, q.renewal_of is not null,
         q.sessions_approved, public.therapy_sessions_used(q.id),
         q.status in ('approved', 'complete')
           and q.sessions_approved is not null
           and public.therapy_sessions_used(q.id) >= q.sessions_approved
           and not exists (select 1 from public.therapy_requests r where r.renewal_of = q.id)
    from public.therapy_requests q
   where auth.uid() is not null and q.user_id = auth.uid()
   order by q.submitted_at desc;
$function$;

-- ---- 9. Review ----------------------------------------------------------------------------
-- Every request, with eligibility, prior approvals and sessions used.
-- Logs one 'list'.
create or replace function public.therapy_admin_requests()
returns table (
  id bigint,
  user_id uuid,
  full_name text,
  chapter text,
  region text,
  program text,
  status text,
  submitted_at timestamptz,
  renewal_of bigint,
  sessions_approved integer,
  sessions_used integer,
  checkins integer,
  last_checkin timestamptz,
  prior_approvals integer,
  waitlist_month date
)
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  perform public.therapy_log_access(null, null, 'list');
  return query
  select q.id, q.user_id,
         coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email, '(deleted person)'),
         q.chapter, q.region, q.program, q.status, q.submitted_at, q.renewal_of,
         q.sessions_approved, public.therapy_sessions_used(q.id),
         coalesce(h.checkins, 0), h.last_checkin,
         (select count(*)::integer from public.therapy_requests o
           where o.user_id = q.user_id and o.id <> q.id and o.approved_at is not null),
         q.waitlist_month
    from public.therapy_requests q
    left join public.profiles p on p.id = q.user_id
    left join lateral public.therapy_checkin_history(q.user_id) h on q.user_id is not null
   order by q.submitted_at desc;
end $function$;

-- One request in full, with the person's contact details, eligibility,
-- the therapist record, and every other request of theirs. Logs 'view'.
create or replace function public.therapy_admin_request(p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_q public.therapy_requests%rowtype;
  v_result jsonb;
begin
  perform public.therapy_require_manager();
  select * into v_q from public.therapy_requests where id = p_id;
  if not found then
    return null;
  end if;
  perform public.therapy_log_access(v_q.user_id, v_q.id, 'view');

  select to_jsonb(v_q) || jsonb_build_object(
    'sessions_used', public.therapy_sessions_used(v_q.id),
    'person', (
      select jsonb_build_object(
        'first_name', p.first_name, 'last_name', p.last_name,
        'email', p.email, 'phone', p.phone, 'chapter', p.chapter)
        from public.profiles p where p.id = v_q.user_id),
    'checkins', coalesce((select h.checkins from public.therapy_checkin_history(v_q.user_id) h), 0),
    'last_checkin', (select h.last_checkin from public.therapy_checkin_history(v_q.user_id) h),
    'therapist', (select to_jsonb(t) from public.therapy_therapists t where t.id = v_q.therapist_id),
    'approved_by_name', (
      select nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), '')
        from public.profiles p where p.id = v_q.approved_by),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'program', o.program, 'status', o.status,
               'submitted_at', o.submitted_at, 'approved_at', o.approved_at,
               'renewal_of', o.renewal_of, 'sessions_approved', o.sessions_approved,
               'sessions_used', public.therapy_sessions_used(o.id),
               'therapist_name', (select t.name from public.therapy_therapists t where t.id = o.therapist_id))
             order by o.submitted_at)
        from public.therapy_requests o
       where o.id <> v_q.id and o.user_id = v_q.user_id and v_q.user_id is not null), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $function$;

create or replace function public.therapy_admin_therapists()
returns setof public.therapy_therapists
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  perform public.therapy_require_manager();
  return query select * from public.therapy_therapists order by lower(name), id;
end $function$;

-- Create (p_id null) or update a therapist record.
create or replace function public.therapy_admin_save_therapist(
  p_id bigint,
  p_name text,
  p_practice text,
  p_email text,
  p_phone text,
  p_license_type text,
  p_license_state text
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id bigint;
begin
  perform public.therapy_require_manager();
  if nullif(btrim(p_name), '') is null then
    raise exception 'Add the therapist''s name' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.therapy_therapists (name, practice, email, phone, license_type, license_state, created_by)
    values (btrim(p_name), nullif(btrim(p_practice), ''), nullif(btrim(p_email), ''), nullif(btrim(p_phone), ''),
            nullif(btrim(p_license_type), ''), nullif(upper(btrim(p_license_state)), ''), auth.uid())
    returning id into v_id;
  else
    update public.therapy_therapists
       set name = btrim(p_name),
           practice = nullif(btrim(p_practice), ''),
           email = nullif(btrim(p_email), ''),
           phone = nullif(btrim(p_phone), ''),
           license_type = nullif(btrim(p_license_type), ''),
           license_state = nullif(upper(btrim(p_license_state)), ''),
           updated_at = now()
     where id = p_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Therapist not found' using errcode = '22023';
    end if;
  end if;
  return v_id;
end $function$;

-- Internal: what a status-change function hands back for the email.
create or replace function public.therapy_status_result(p_id bigint)
returns jsonb
language sql
security definer
set search_path to 'public'
stable
as $function$
  select jsonb_build_object('status', q.status, 'email', p.email, 'first_name', p.first_name)
    from public.therapy_requests q
    left join public.profiles p on p.id = q.user_id
   where q.id = p_id;
$function$;

-- Internal: locks the request, checks it can be decided, and checks
-- eligibility (zero check-ins needs a reason). Returns the trimmed reason.
create or replace function public.therapy_check_approvable(
  p_q public.therapy_requests,
  p_program text,
  p_override_reason text
)
returns text
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_reason text := nullif(btrim(p_override_reason), '');
begin
  if p_q.program <> p_program then
    raise exception 'This is a % request', case p_q.program when 'partner' then 'partner office' else 'scholarship' end
      using errcode = '22023';
  end if;
  if p_q.status not in ('submitted', 'waitlisted') then
    raise exception 'Only a submitted or waitlisted request can be approved' using errcode = '22023';
  end if;
  if p_q.user_id is null then
    raise exception 'This person has been deleted' using errcode = '22023';
  end if;
  if coalesce((select h.checkins from public.therapy_checkin_history(p_q.user_id) h), 0) = 0
     and v_reason is null then
    raise exception 'They haven''t checked in at any event yet. Give a reason to approve anyway.'
      using errcode = '22023';
  end if;
  return coalesce(v_reason, p_q.eligibility_override_reason);
end $function$;

create or replace function public.therapy_admin_approve_scholarship(
  p_id bigint,
  p_therapist_id bigint,
  p_rate_agreed boolean,
  p_override_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_q public.therapy_requests%rowtype;
  v_reason text;
  v_rate integer;
begin
  perform public.therapy_require_manager();
  select * into v_q from public.therapy_requests where id = p_id for update;
  if not found then
    raise exception 'Request not found' using errcode = '22023';
  end if;
  v_reason := public.therapy_check_approvable(v_q, 'scholarship', p_override_reason);
  if not exists (select 1 from public.therapy_therapists where id = p_therapist_id) then
    raise exception 'Pick or add the therapist' using errcode = '22023';
  end if;
  if not coalesce(p_rate_agreed, false) then
    raise exception 'Confirm the therapist has agreed to the flat rate' using errcode = '22023';
  end if;
  select scholarship_rate_cents into v_rate from public.therapy_settings where id;
  if v_rate is null then
    raise exception 'Set the scholarship rate in Therapy Support settings first' using errcode = '22023';
  end if;

  update public.therapy_requests
     set status = 'approved',
         therapist_id = p_therapist_id,
         rate_cents = v_rate,
         rate_agreed_at = now(),
         sessions_approved = 12,
         approved_at = now(),
         approved_by = auth.uid(),
         waitlist_month = null,
         eligibility_override_reason = v_reason,
         status_changed_at = now(),
         status_changed_by = auth.uid()
   where id = p_id;
  return public.therapy_status_result(p_id);
end $function$;

-- Refers them to the partner office, or, if this month's sessions are used
-- up, waitlists them for next month instead.
create or replace function public.therapy_admin_refer_partner(p_id bigint, p_override_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_q public.therapy_requests%rowtype;
  v_reason text;
  v_usage record;
begin
  perform public.therapy_require_manager();
  select * into v_q from public.therapy_requests where id = p_id for update;
  if not found then
    raise exception 'Request not found' using errcode = '22023';
  end if;
  v_reason := public.therapy_check_approvable(v_q, 'partner', p_override_reason);
  select * into v_usage from public.therapy_partner_usage();

  if v_usage.used >= v_usage.slots then
    update public.therapy_requests
       set status = 'waitlisted',
           waitlist_month = (v_usage.month + interval '1 month')::date,
           eligibility_override_reason = v_reason,
           status_changed_at = case when status <> 'waitlisted' then now() else status_changed_at end,
           status_changed_by = auth.uid()
     where id = p_id;
  else
    update public.therapy_requests
       set status = 'approved',
           sessions_approved = 12,
           approved_at = now(),
           approved_by = auth.uid(),
           referred_at = now(),
           waitlist_month = null,
           eligibility_override_reason = v_reason,
           status_changed_at = now(),
           status_changed_by = auth.uid()
     where id = p_id;
  end if;
  return public.therapy_status_result(p_id) || jsonb_build_object('changed', v_q.status <> (
    select status from public.therapy_requests where id = p_id));
end $function$;

-- Decline, waitlist (scholarship: e.g. no funds right now) or mark complete.
create or replace function public.therapy_admin_set_status(p_id bigint, p_status text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_q public.therapy_requests%rowtype;
begin
  perform public.therapy_require_manager();
  select * into v_q from public.therapy_requests where id = p_id for update;
  if not found then
    raise exception 'Request not found' using errcode = '22023';
  end if;
  if p_status = 'declined' and v_q.status not in ('submitted', 'waitlisted') then
    raise exception 'Only a submitted or waitlisted request can be declined' using errcode = '22023';
  elsif p_status = 'waitlisted' and v_q.status <> 'submitted' then
    raise exception 'Only a submitted request can be waitlisted' using errcode = '22023';
  elsif p_status = 'complete' and v_q.status <> 'approved' then
    raise exception 'Only an approved request can be marked complete' using errcode = '22023';
  elsif p_status not in ('declined', 'waitlisted', 'complete') then
    raise exception 'Unknown status %', p_status using errcode = '22023';
  end if;

  update public.therapy_requests
     set status = p_status,
         waitlist_month = case when p_status = 'waitlisted' then waitlist_month end,
         status_changed_at = now(),
         status_changed_by = auth.uid()
   where id = p_id;
  return public.therapy_status_result(p_id);
end $function$;

-- ---- 10. Settings, access, log -----------------------------------------------------------
create or replace function public.therapy_admin_settings()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  perform public.therapy_require_manager();
  return (select to_jsonb(s) - 'id' from public.therapy_settings s where s.id);
end $function$;

create or replace function public.therapy_admin_update_settings(
  p_scholarship_rate_cents integer,
  p_partner_monthly_sessions integer
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  update public.therapy_settings
     set scholarship_rate_cents = p_scholarship_rate_cents,
         partner_monthly_sessions = p_partner_monthly_sessions,
         updated_by = auth.uid(),
         updated_at = now()
   where id;
end $function$;

-- Every admin, and whether they have access (the only screen that shows
-- this flag).
create or replace function public.therapy_admin_managers()
returns table (id uuid, full_name text, email text, has_access boolean)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  perform public.therapy_require_manager();
  return query
  select p.id, nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email, p.can_manage_therapy_support
    from public.profiles p
   where p.role = 'admin' and p.access_removed_at is null
   order by p.can_manage_therapy_support desc, lower(p.first_name), lower(p.last_name);
end $function$;

-- Give or take away access. Only an admin can have it, and the last
-- person with it can't be removed (it would take the SQL editor to undo).
create or replace function public.therapy_admin_set_manager(p_user_id uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  if p_on and not exists (select 1 from public.profiles where id = p_user_id and role = 'admin') then
    raise exception 'Only an admin can be given this access' using errcode = '22023';
  end if;
  -- Serialise changes so two people can't remove each other at once.
  perform 1 from public.profiles where can_manage_therapy_support for update;
  if not p_on
     and (select count(*) from public.profiles where can_manage_therapy_support and role = 'admin') <= 1
     and exists (select 1 from public.profiles where id = p_user_id and can_manage_therapy_support) then
    raise exception 'Someone else needs this access before it can be removed from the last person' using errcode = '22023';
  end if;
  perform set_config('ftgf.setting_therapy_access', 'on', true);
  update public.profiles set can_manage_therapy_support = coalesce(p_on, false) where id = p_user_id;
  perform set_config('ftgf.setting_therapy_access', '', true);
end $function$;

create or replace function public.therapy_admin_access_log(p_limit integer default 100)
returns table (
  id bigint,
  accessed_at timestamptz,
  action text,
  accessed_by_name text,
  subject_name text,
  request_id bigint
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  perform public.therapy_require_manager();
  return query
  select l.id, l.accessed_at, l.action,
         coalesce(nullif(btrim(concat_ws(' ', a.first_name, a.last_name)), ''), a.email, '(deleted person)'),
         case when l.subject_user_id is null then null
              else coalesce(nullif(btrim(concat_ws(' ', s.first_name, s.last_name)), ''), s.email, '(deleted person)') end,
         l.request_id
    from public.therapy_access_log l
    left join public.profiles a on a.id = l.accessed_by
    left join public.profiles s on s.id = l.subject_user_id
   order by l.accessed_at desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500);
end $function$;

-- ---- 11. Remove person: no therapy hint ---------------------------------------------
-- Same as the 2026-09-29 "Fix: person_removal_counts alias clash" version,
-- except other_references leaves out therapy_* tables.
create or replace function public.person_removal_counts(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  r record;
  v_n bigint;
  v_other bigint := 0;
begin
  -- therapy_* left out: a count would hint at Therapy Support to an admin
  -- without access (it's the only "record" a participant can have here).
  for r in select * from public.person_other_references() where src::text not like '%therapy\_%' loop
    execute format('select count(*) from %s where %I = $1', r.src, r.col) into v_n using p_user_id;
    v_other := v_other + v_n;
  end loop;

  return jsonb_build_object(
    'rsvps', (select count(*) from public.rsvps where user_id = p_user_id),
    'rsvps_checked_in', (select count(*) from public.rsvps where user_id = p_user_id and checked_in_at is not null),
    'rsvps_upcoming', (
      -- Aliased rs, not r: inside PL/pgSQL, r.event_id would read the loop
      -- variable r above instead of this table.
      select count(*) from public.rsvps rs join public.events e on e.id = rs.event_id
       where rs.user_id = p_user_id and rs.status in ('confirmed', 'waitlisted', 'offered') and e.starts_at > now()
    ),
    'volunteer_signups', (select count(*) from public.volunteer_signups where user_id = p_user_id),
    'volunteer_signups_upcoming', (
      select count(*) from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.events e on e.id = vo.event_id
       where s.user_id = p_user_id and s.status = 'confirmed' and e.starts_at > now()
    ),
    'waiver_signatures', (select count(*) from public.waiver_signatures where user_id = p_user_id),
    'health_histories', (select count(*) from public.health_histories where user_id = p_user_id),
    'health_checkin_answers', (select count(*) from public.health_checkin_answers where user_id = p_user_id),
    'volunteer_applications', (select count(*) from public.volunteer_applications where user_id = p_user_id),
    'volunteer_applications_open', (
      select count(*) from public.volunteer_applications
       where user_id = p_user_id and status not in ('approved', 'declined', 'withdrawn')
    ),
    'volunteer_record', (select count(*) from public.volunteers where user_id = p_user_id),
    'certification_files', (
      select count(*) from storage.objects o
       where o.bucket_id = 'volunteer-certifications'
         and (storage.foldername(o.name))[1] = p_user_id::text
    ),
    'attendance_credits', (select count(*) from public.attendance_credits where user_id = p_user_id),
    'practical_checks', (select count(*) from public.practical_instruction_checks where user_id = p_user_id),
    'events_led', (select count(*) from public.events where lead_user_id = p_user_id),
    'events_led_upcoming', (
      select count(*) from public.events
       where lead_user_id = p_user_id and starts_at > now() and coalesce(status, 'scheduled') <> 'cancelled'
    ),
    'other_references', v_other,
    'health_access_log', (
      select count(*) from public.health_access_log
       where subject_user_id = p_user_id or accessed_by = p_user_id
    )
  );
end $function$;

-- ---- Grants -------------------------------------------------------------------------------
-- Internal helpers: nobody calls these directly.
revoke all on function public.therapy_require_manager() from public, anon, authenticated;
revoke all on function public.therapy_log_access(uuid, bigint, text) from public, anon, authenticated;
revoke all on function public.therapy_checkin_history(uuid) from public, anon, authenticated;
revoke all on function public.therapy_sessions_used(bigint) from public, anon, authenticated;
revoke all on function public.therapy_status_result(bigint) from public, anon, authenticated;
revoke all on function public.therapy_check_approvable(public.therapy_requests, text, text) from public, anon, authenticated;

-- Callable by any signed-in person (each checks its own rule).
revoke all on function public.therapy_current_month() from public, anon;
grant execute on function public.therapy_current_month() to authenticated;
revoke all on function public.can_manage_therapy_support() from public, anon;
grant execute on function public.can_manage_therapy_support() to authenticated;
revoke all on function public.submit_support_request(text, text, text, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.submit_support_request(text, text, text, text, text, text, text, text, text, text, text) to authenticated;
revoke all on function public.request_support_renewal(bigint, text) from public, anon;
grant execute on function public.request_support_renewal(bigint, text) to authenticated;
revoke all on function public.my_support_requests() from public, anon;
grant execute on function public.my_support_requests() to authenticated;

-- Flag holders only (each re-checks therapy_require_manager()).
revoke all on function public.therapy_partner_usage() from public, anon;
grant execute on function public.therapy_partner_usage() to authenticated;
revoke all on function public.therapy_admin_requests() from public, anon;
grant execute on function public.therapy_admin_requests() to authenticated;
revoke all on function public.therapy_admin_request(bigint) from public, anon;
grant execute on function public.therapy_admin_request(bigint) to authenticated;
revoke all on function public.therapy_admin_therapists() from public, anon;
grant execute on function public.therapy_admin_therapists() to authenticated;
revoke all on function public.therapy_admin_save_therapist(bigint, text, text, text, text, text, text) from public, anon;
grant execute on function public.therapy_admin_save_therapist(bigint, text, text, text, text, text, text) to authenticated;
revoke all on function public.therapy_admin_approve_scholarship(bigint, bigint, boolean, text) from public, anon;
grant execute on function public.therapy_admin_approve_scholarship(bigint, bigint, boolean, text) to authenticated;
revoke all on function public.therapy_admin_refer_partner(bigint, text) from public, anon;
grant execute on function public.therapy_admin_refer_partner(bigint, text) to authenticated;
revoke all on function public.therapy_admin_set_status(bigint, text) from public, anon;
grant execute on function public.therapy_admin_set_status(bigint, text) to authenticated;
revoke all on function public.therapy_admin_settings() from public, anon;
grant execute on function public.therapy_admin_settings() to authenticated;
revoke all on function public.therapy_admin_update_settings(integer, integer) from public, anon;
grant execute on function public.therapy_admin_update_settings(integer, integer) to authenticated;
revoke all on function public.therapy_admin_managers() from public, anon;
grant execute on function public.therapy_admin_managers() to authenticated;
revoke all on function public.therapy_admin_set_manager(uuid, boolean) from public, anon;
grant execute on function public.therapy_admin_set_manager(uuid, boolean) to authenticated;
revoke all on function public.therapy_admin_access_log(integer) from public, anon;
grant execute on function public.therapy_admin_access_log(integer) to authenticated;

commit;

-- ---- Bootstrap: give yourself access (run once, in the SQL editor) -------------------------
-- update public.profiles set can_manage_therapy_support = true
--  where email = 'tcramer@fishingthegoodfight.org';

-- ---- Check it (read-only) -------------------------------------------------------------------
-- Expect no rows: no API role has any privilege on the five tables.
--   select grantee, table_name, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name like 'therapy\_%'
--      and grantee in ('anon', 'authenticated', 'service_role');

-- =============================================================================
-- 2026-10-28 — Therapy Support, part 2: sessions, payments, budget, reporting
-- =============================================================================
-- Run 2026-11-04.
--
-- Builds on part 1 (the entry above). Same privacy rules: every table has RLS
-- on, no policies and no grants for any API role (service_role included);
-- every read and write is a SECURITY DEFINER function that starts with
-- therapy_require_manager() (an admin AND can_manage_therapy_support).
-- Functions that return participants' names write therapy_access_log.
--
-- 1. Sessions. therapy_admin_add_sessions(request, dates[], invoice ref)
--    records one date or a batch from one therapist invoice against an
--    APPROVED request. Refused if it would go past the approval's sessions
--    (12): more needs a renewal. Refused for a future date. Reaching the
--    last session marks the request complete (the app emails them; from
--    there they can ask for a renewal). therapy_admin_delete_session
--    removes an unpaid session; if that un-fills an approval that had
--    completed by filling up, it's approved again (refused if a renewal
--    already follows it).
--    New on therapy_sessions: invoice_ref, payment_id.
--
-- 2. Payments. therapy_payments: one row per payment to a therapist, with
--    the date paid, method and check/reference number. The amount is never
--    typed: therapy_admin_record_payment works it out as the sum of each
--    chosen session's agreed rate (sessions × flat rate), and links the
--    sessions to it. Only unpaid scholarship sessions of that therapist's
--    approvals can be paid. therapy_admin_delete_payment voids a payment
--    entered by mistake (its sessions become unpaid again).
--
-- 3. Therapists: w9_received (+ when it was ticked). Settings gain
--    w9_threshold_cents (default $600): a therapist paid that much or more
--    in a calendar year with no W-9 on file is flagged.
--
-- 4. Budget. therapy_budgets: one scholarship budget per calendar year. An
--    approval counts against the year it was approved in (America/Denver):
--      committed = sessions still to come on approvals that are still open
--                  × their rate
--      owed      = sessions logged but not yet paid × rate
--      spent     = sessions paid × rate
--      remaining = budget − committed − owed − spent
--    The approval screen warns when an approval would commit more than
--    remains (a warning, not a refusal).
--
-- 5. Partner office: therapy_admin_partner_overview(): the waitlist and
--    every active referral with its sessions. Logs 'list'.
--
-- 6. Reporting. therapy_admin_report(from, to, grain): counts only, by
--    month, quarter or year, for each program, overall and by region and
--    chapter (the chapter copied in at submission):
--      participants = distinct people with a session in the period
--      sessions     = sessions dated in the period
--      dollars      = sessions PAID in the period (by date paid) × rate
--      renewals     = renewals approved in the period
--    A deleted person still counts (once per request). No names, not
--    logged. therapy_admin_report_people(from, to) is the same per person,
--    with names, for the "include names" export; it logs 'export' (a new
--    access-log action).
--
-- New tables (therapy_payments, therapy_budgets) ship with their grants:
-- RLS on, everything revoked from anon, authenticated and service_role.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Columns and tables --------------------------------------------------------------
alter table public.therapy_settings
  add column if not exists w9_threshold_cents integer not null default 60000 check (w9_threshold_cents > 0);

alter table public.therapy_therapists
  add column if not exists w9_received boolean not null default false,
  add column if not exists w9_received_at timestamptz;

create table if not exists public.therapy_payments (
  id bigserial primary key,
  therapist_id bigint not null references public.therapy_therapists(id) on delete restrict,
  amount_cents integer not null check (amount_cents > 0),
  paid_on date not null,
  method text not null check (method in ('check', 'ach', 'zelle', 'card', 'other')),
  reference text check (char_length(reference) <= 100),
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_at timestamptz not null default now()
);

create index if not exists therapy_payments_therapist_idx on public.therapy_payments (therapist_id, paid_on desc);
create index if not exists therapy_payments_paid_on_idx on public.therapy_payments (paid_on);

alter table public.therapy_payments enable row level security;
revoke all on public.therapy_payments from anon, authenticated, service_role;
revoke all on sequence public.therapy_payments_id_seq from anon, authenticated, service_role;

alter table public.therapy_sessions
  add column if not exists invoice_ref text check (char_length(invoice_ref) <= 100),
  add column if not exists payment_id bigint references public.therapy_payments(id) on delete restrict;

create index if not exists therapy_sessions_payment_idx on public.therapy_sessions (payment_id);

create table if not exists public.therapy_budgets (
  year integer primary key check (year between 2000 and 2100),
  amount_cents bigint not null check (amount_cents >= 0),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.therapy_budgets enable row level security;
revoke all on public.therapy_budgets from anon, authenticated, service_role;

alter table public.therapy_access_log drop constraint if exists therapy_access_log_action_check;
alter table public.therapy_access_log
  add constraint therapy_access_log_action_check check (action in ('view', 'list', 'export'));
alter table public.therapy_access_log drop constraint if exists therapy_access_log_subject;
alter table public.therapy_access_log
  add constraint therapy_access_log_subject check (action in ('list', 'export') or request_id is not null);

-- ---- 2. Helpers ---------------------------------------------------------------------------
create or replace function public.therapy_today()
returns date
language sql
stable
as $function$
  select (now() at time zone 'America/Denver')::date;
$function$;

-- "First Last", or the email, or a stand-in once they're deleted.
create or replace function public.therapy_person_name(p_user_id uuid)
returns text
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(
    (select coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email)
       from public.profiles p where p.id = p_user_id),
    '(deleted person)');
$function$;

-- ---- 3. Settings (adds the W-9 threshold) ------------------------------------------------
drop function if exists public.therapy_admin_update_settings(integer, integer);
create or replace function public.therapy_admin_update_settings(
  p_scholarship_rate_cents integer,
  p_partner_monthly_sessions integer,
  p_w9_threshold_cents integer
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  update public.therapy_settings
     set scholarship_rate_cents = p_scholarship_rate_cents,
         partner_monthly_sessions = p_partner_monthly_sessions,
         w9_threshold_cents = p_w9_threshold_cents,
         updated_by = auth.uid(),
         updated_at = now()
   where id;
end $function$;

-- ---- 4. Sessions --------------------------------------------------------------------------
create or replace function public.therapy_admin_add_sessions(
  p_request_id bigint,
  p_dates date[],
  p_invoice_ref text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_q public.therapy_requests%rowtype;
  v_used integer;
  v_n integer := coalesce(cardinality(p_dates), 0);
  v_completed boolean := false;
begin
  perform public.therapy_require_manager();
  select * into v_q from public.therapy_requests where id = p_request_id for update;
  if not found then
    raise exception 'Request not found' using errcode = '22023';
  end if;
  if v_q.status <> 'approved' then
    raise exception 'Sessions can only be added to an approved request' using errcode = '22023';
  end if;
  if v_n = 0 or array_position(p_dates, null) is not null then
    raise exception 'Add at least one session date' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_dates) d where d > public.therapy_today()) then
    raise exception 'A session date can''t be in the future' using errcode = '22023';
  end if;
  v_used := public.therapy_sessions_used(v_q.id);
  if v_used + v_n > v_q.sessions_approved then
    raise exception 'That would take them past % sessions (% used, % to add). More needs a renewal.',
      v_q.sessions_approved, v_used, v_n using errcode = '22023';
  end if;

  insert into public.therapy_sessions (request_id, session_date, invoice_ref, recorded_by)
  select v_q.id, d, nullif(btrim(p_invoice_ref), ''), auth.uid() from unnest(p_dates) d;

  if v_used + v_n = v_q.sessions_approved then
    update public.therapy_requests
       set status = 'complete', status_changed_at = now(), status_changed_by = auth.uid()
     where id = v_q.id;
    v_completed := true;
  end if;

  return public.therapy_status_result(v_q.id)
    || jsonb_build_object('added', v_n, 'sessions_used', v_used + v_n, 'changed', v_completed);
end $function$;

create or replace function public.therapy_admin_delete_session(p_session_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_s public.therapy_sessions%rowtype;
  v_q public.therapy_requests%rowtype;
  v_was_full boolean;
begin
  perform public.therapy_require_manager();
  select * into v_s from public.therapy_sessions where id = p_session_id;
  if not found then
    raise exception 'Session not found' using errcode = '22023';
  end if;
  if v_s.payment_id is not null then
    raise exception 'This session has been paid. Void its payment first.' using errcode = '22023';
  end if;
  select * into v_q from public.therapy_requests where id = v_s.request_id for update;
  v_was_full := public.therapy_sessions_used(v_q.id) >= v_q.sessions_approved;
  if v_was_full and v_q.status = 'complete'
     and exists (select 1 from public.therapy_requests where renewal_of = v_q.id) then
    raise exception 'A renewal already follows this approval, so its sessions can''t be reduced' using errcode = '22023';
  end if;

  delete from public.therapy_sessions where id = p_session_id;

  -- It completed by filling up; with room again, it's open again.
  if v_was_full and v_q.status = 'complete' then
    update public.therapy_requests
       set status = 'approved', status_changed_at = now(), status_changed_by = auth.uid()
     where id = v_q.id;
  end if;
end $function$;

-- One request's sessions (shown on its page, already logged as a 'view').
create or replace function public.therapy_admin_request_sessions(p_request_id bigint)
returns table (id bigint, session_date date, invoice_ref text, payment_id bigint, paid_on date)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  perform public.therapy_require_manager();
  return query
  select s.id, s.session_date, s.invoice_ref, s.payment_id, p.paid_on
    from public.therapy_sessions s
    left join public.therapy_payments p on p.id = s.payment_id
   where s.request_id = p_request_id
   order by s.session_date, s.id;
end $function$;

-- ---- 5. Therapists and payments ---------------------------------------------------------
-- Every therapist with what's been paid them in the year, what's owed (all
-- unpaid sessions), and the W-9 flag. No participant names; not logged.
create or replace function public.therapy_admin_therapist_summary(p_year integer)
returns table (
  therapist_id bigint,
  name text,
  practice text,
  email text,
  phone text,
  license_type text,
  license_state text,
  w9_received boolean,
  paid_cents bigint,
  unpaid_sessions integer,
  unpaid_cents bigint,
  needs_w9 boolean
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_threshold integer := (select s.w9_threshold_cents from public.therapy_settings s where s.id);
begin
  perform public.therapy_require_manager();
  return query
  with paid as (
    select p.therapist_id as tid, sum(p.amount_cents)::bigint as cents
      from public.therapy_payments p
     where extract(year from p.paid_on) = p_year
     group by p.therapist_id
  ), owed as (
    select q.therapist_id as tid, count(*)::integer as n, sum(q.rate_cents)::bigint as cents
      from public.therapy_sessions s
      join public.therapy_requests q on q.id = s.request_id
     where s.payment_id is null and q.program = 'scholarship'
     group by q.therapist_id
  )
  select t.id, t.name, t.practice, t.email, t.phone, t.license_type, t.license_state, t.w9_received,
         coalesce(paid.cents, 0)::bigint, coalesce(owed.n, 0)::integer, coalesce(owed.cents, 0)::bigint,
         coalesce(paid.cents, 0) >= v_threshold and not t.w9_received
    from public.therapy_therapists t
    left join paid on paid.tid = t.id
    left join owed on owed.tid = t.id
   order by lower(t.name), t.id;
end $function$;

-- One therapist: the record, unpaid sessions (with names, to match the
-- invoice), payments and yearly totals. Logs 'list'.
create or replace function public.therapy_admin_therapist(p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_t public.therapy_therapists%rowtype;
begin
  perform public.therapy_require_manager();
  select * into v_t from public.therapy_therapists where id = p_id;
  if not found then
    return null;
  end if;
  perform public.therapy_log_access(null, null, 'list');
  return to_jsonb(v_t) || jsonb_build_object(
    'w9_threshold_cents', (select s.w9_threshold_cents from public.therapy_settings s where s.id),
    'unpaid', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id, 'session_date', s.session_date, 'invoice_ref', s.invoice_ref,
               'request_id', q.id, 'person', public.therapy_person_name(q.user_id),
               'rate_cents', q.rate_cents)
             order by s.session_date, s.id)
        from public.therapy_sessions s
        join public.therapy_requests q on q.id = s.request_id
       where q.therapist_id = v_t.id and q.program = 'scholarship' and s.payment_id is null), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'amount_cents', p.amount_cents, 'paid_on', p.paid_on,
               'method', p.method, 'reference', p.reference,
               'sessions', (select count(*) from public.therapy_sessions s where s.payment_id = p.id))
             order by p.paid_on desc, p.id desc)
        from public.therapy_payments p where p.therapist_id = v_t.id), '[]'::jsonb),
    'years', coalesce((
      select jsonb_agg(jsonb_build_object('year', y.year, 'paid_cents', y.cents) order by y.year desc)
        from (select extract(year from p.paid_on)::integer as year, sum(p.amount_cents)::bigint as cents
                from public.therapy_payments p where p.therapist_id = v_t.id
               group by 1) y), '[]'::jsonb),
    'participants', (
      select count(distinct coalesce(q.user_id::text, 'request-' || q.id))
        from public.therapy_requests q where q.therapist_id = v_t.id and q.approved_at is not null)
  );
end $function$;

create or replace function public.therapy_admin_set_w9(p_id bigint, p_received boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  update public.therapy_therapists
     set w9_received = coalesce(p_received, false),
         w9_received_at = case when coalesce(p_received, false) then coalesce(w9_received_at, now()) end,
         updated_at = now()
   where id = p_id;
  if not found then
    raise exception 'Therapist not found' using errcode = '22023';
  end if;
end $function$;

-- Pays the chosen sessions: amount = the sum of their agreed rates.
create or replace function public.therapy_admin_record_payment(
  p_therapist_id bigint,
  p_session_ids bigint[],
  p_paid_on date,
  p_method text,
  p_reference text default null
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_ids bigint[] := array(select distinct unnest(p_session_ids));
  v_ok integer;
  v_amount bigint;
  v_id bigint;
begin
  perform public.therapy_require_manager();
  if cardinality(v_ids) = 0 or array_position(v_ids, null) is not null then
    raise exception 'Choose the sessions this payment covers' using errcode = '22023';
  end if;
  if p_paid_on is null then
    raise exception 'Add the date paid' using errcode = '22023';
  end if;
  if p_method is null or p_method not in ('check', 'ach', 'zelle', 'card', 'other') then
    raise exception 'Choose how it was paid' using errcode = '22023';
  end if;

  -- Lock them, and check every one is this therapist's, unpaid, scholarship.
  perform 1 from public.therapy_sessions where id = any(v_ids) for update;
  select count(*), sum(q.rate_cents) into v_ok, v_amount
    from public.therapy_sessions s
    join public.therapy_requests q on q.id = s.request_id
   where s.id = any(v_ids)
     and s.payment_id is null
     and q.program = 'scholarship'
     and q.therapist_id = p_therapist_id
     and q.rate_cents is not null;
  if v_ok <> cardinality(v_ids) then
    raise exception 'Some of those sessions are already paid or aren''t this therapist''s — reload and try again'
      using errcode = '22023';
  end if;

  insert into public.therapy_payments (therapist_id, amount_cents, paid_on, method, reference, recorded_by)
  values (p_therapist_id, v_amount, p_paid_on, p_method, nullif(btrim(p_reference), ''), auth.uid())
  returning id into v_id;
  update public.therapy_sessions set payment_id = v_id where id = any(v_ids);
  return v_id;
end $function$;

-- Voids a payment entered by mistake: its sessions are unpaid again.
create or replace function public.therapy_admin_delete_payment(p_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  update public.therapy_sessions set payment_id = null where payment_id = p_id;
  delete from public.therapy_payments where id = p_id;
  if not found then
    raise exception 'Payment not found' using errcode = '22023';
  end if;
end $function$;

-- ---- 6. Budget ----------------------------------------------------------------------------
create or replace function public.therapy_admin_budget(p_year integer)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_result jsonb;
begin
  perform public.therapy_require_manager();
  with q as (
    select r.*, public.therapy_sessions_used(r.id) as used
      from public.therapy_requests r
     where r.program = 'scholarship'
       and r.approved_at is not null
       and extract(year from r.approved_at at time zone 'America/Denver') = p_year
  ), s as (
    select q.rate_cents, ts.payment_id
      from public.therapy_sessions ts join q on q.id = ts.request_id
  ), sums as (
    select
      (select coalesce(sum(greatest(q.sessions_approved - q.used, 0) * q.rate_cents), 0)
         from q where q.status = 'approved')::bigint as committed,
      (select coalesce(sum(s.rate_cents) filter (where s.payment_id is null), 0) from s)::bigint as owed,
      (select coalesce(sum(s.rate_cents) filter (where s.payment_id is not null), 0) from s)::bigint as spent,
      (select count(*) from q)::integer as approvals
  )
  select jsonb_build_object(
           'year', p_year,
           'budget_cents', b.amount_cents,
           'committed_cents', sums.committed,
           'owed_cents', sums.owed,
           'spent_cents', sums.spent,
           'remaining_cents', b.amount_cents - sums.committed - sums.owed - sums.spent,
           'approvals', sums.approvals)
    into v_result
    from sums
    left join public.therapy_budgets b on b.year = p_year;
  return v_result;
end $function$;

-- Null amount = no budget for that year.
create or replace function public.therapy_admin_set_budget(p_year integer, p_amount_cents bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  if p_amount_cents is null then
    delete from public.therapy_budgets where year = p_year;
    return;
  end if;
  insert into public.therapy_budgets (year, amount_cents, updated_by)
  values (p_year, p_amount_cents, auth.uid())
  on conflict (year) do update
    set amount_cents = excluded.amount_cents, updated_by = excluded.updated_by, updated_at = now();
end $function$;

-- ---- 7. Partner office ----------------------------------------------------------------------
create or replace function public.therapy_admin_partner_overview()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_month date := public.therapy_current_month();
begin
  perform public.therapy_require_manager();
  perform public.therapy_log_access(null, null, 'list');
  return jsonb_build_object(
    'waitlist', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id, 'person', public.therapy_person_name(q.user_id),
               'chapter', q.chapter, 'submitted_at', q.submitted_at, 'waitlist_month', q.waitlist_month)
             order by q.waitlist_month nulls last, q.submitted_at)
        from public.therapy_requests q
       where q.program = 'partner' and q.status = 'waitlisted'), '[]'::jsonb),
    'referrals', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', q.id, 'person', public.therapy_person_name(q.user_id),
               'chapter', q.chapter, 'referred_at', q.referred_at,
               'sessions_used', public.therapy_sessions_used(q.id),
               'sessions_approved', q.sessions_approved,
               'this_month', (select count(*) from public.therapy_sessions s
                               where s.request_id = q.id and s.session_date >= v_month
                                 and s.session_date < (v_month + interval '1 month')::date),
               'last_session', (select max(s.session_date) from public.therapy_sessions s where s.request_id = q.id))
             order by q.referred_at)
        from public.therapy_requests q
       where q.program = 'partner' and q.status = 'approved'), '[]'::jsonb)
  );
end $function$;

-- ---- 8. Reporting ---------------------------------------------------------------------------
-- What happened in [from, to), as items: a session (participant, count), a
-- paid session (dollars, by date paid), an approved renewal.
create or replace function public.therapy_report_items(p_from date, p_to date)
returns table (
  item_date date,
  request_id bigint,
  person text,
  program text,
  region text,
  chapter text,
  sessions integer,
  dollars_cents bigint,
  renewals integer
)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select s.session_date, q.id, coalesce(q.user_id::text, 'request-' || q.id), q.program,
         coalesce(q.region, '(no region)'), coalesce(q.chapter, '(no chapter)'), 1, 0::bigint, 0
    from public.therapy_sessions s
    join public.therapy_requests q on q.id = s.request_id
   where s.session_date >= p_from and s.session_date < p_to
  union all
  select p.paid_on, q.id, coalesce(q.user_id::text, 'request-' || q.id), q.program,
         coalesce(q.region, '(no region)'), coalesce(q.chapter, '(no chapter)'), 0, q.rate_cents::bigint, 0
    from public.therapy_sessions s
    join public.therapy_payments p on p.id = s.payment_id
    join public.therapy_requests q on q.id = s.request_id
   where p.paid_on >= p_from and p.paid_on < p_to
  union all
  select (q.approved_at at time zone 'America/Denver')::date, q.id, coalesce(q.user_id::text, 'request-' || q.id),
         q.program, coalesce(q.region, '(no region)'), coalesce(q.chapter, '(no chapter)'), 0, 0::bigint, 1
    from public.therapy_requests q
   where q.renewal_of is not null and q.approved_at is not null
     and (q.approved_at at time zone 'America/Denver')::date >= p_from
     and (q.approved_at at time zone 'America/Denver')::date < p_to;
$function$;

-- Counts only. level: 'total' (both programs), 'program', 'region', 'chapter'.
create or replace function public.therapy_admin_report(p_from date, p_to date, p_grain text)
returns table (
  level text,
  period date,
  program text,
  region text,
  chapter text,
  participants integer,
  sessions integer,
  dollars_cents bigint,
  renewals integer
)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  perform public.therapy_require_manager();
  if p_grain is null or p_grain not in ('month', 'quarter', 'year') then
    raise exception 'Choose month, quarter or year' using errcode = '22023';
  end if;
  return query
  with i as (
    select date_trunc(p_grain, r.item_date)::date as pd, r.program as prg, r.region as rgn, r.chapter as chp,
           r.person as who, r.sessions as n, r.dollars_cents as cents, r.renewals as ren
      from public.therapy_report_items(p_from, p_to) r
  )
  select case
           when grouping(i.prg) = 1 then 'total'
           when grouping(i.rgn) = 1 then 'program'
           when grouping(i.chp) = 1 then 'region'
           else 'chapter'
         end,
         i.pd, i.prg, i.rgn, i.chp,
         (count(distinct i.who) filter (where i.n > 0))::integer,
         sum(i.n)::integer,
         sum(i.cents)::bigint,
         sum(i.ren)::integer
    from i
   group by grouping sets ((i.pd), (i.pd, i.prg), (i.pd, i.prg, i.rgn), (i.pd, i.prg, i.rgn, i.chp))
   order by 2, 3 nulls first, 4 nulls first, 5 nulls first;
end $function$;

-- The same per person, WITH names: only for the "include names" export.
-- Logs 'export'.
create or replace function public.therapy_admin_report_people(p_from date, p_to date)
returns table (
  name text,
  program text,
  region text,
  chapter text,
  sessions integer,
  dollars_cents bigint,
  renewals integer
)
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  perform public.therapy_require_manager();
  perform public.therapy_log_access(null, null, 'export');
  return query
  select public.therapy_person_name(q.user_id), r.program, r.region, r.chapter,
         sum(r.sessions)::integer, sum(r.dollars_cents)::bigint, sum(r.renewals)::integer
    from public.therapy_report_items(p_from, p_to) r
    join public.therapy_requests q on q.id = r.request_id
   group by r.person, q.user_id, r.program, r.region, r.chapter
   order by 1, 2;
end $function$;

-- ---- Grants -------------------------------------------------------------------------------
revoke all on function public.therapy_person_name(uuid) from public, anon, authenticated;
revoke all on function public.therapy_report_items(date, date) from public, anon, authenticated;
revoke all on function public.therapy_today() from public, anon;
grant execute on function public.therapy_today() to authenticated;

revoke all on function public.therapy_admin_update_settings(integer, integer, integer) from public, anon;
grant execute on function public.therapy_admin_update_settings(integer, integer, integer) to authenticated;
revoke all on function public.therapy_admin_add_sessions(bigint, date[], text) from public, anon;
grant execute on function public.therapy_admin_add_sessions(bigint, date[], text) to authenticated;
revoke all on function public.therapy_admin_delete_session(bigint) from public, anon;
grant execute on function public.therapy_admin_delete_session(bigint) to authenticated;
revoke all on function public.therapy_admin_request_sessions(bigint) from public, anon;
grant execute on function public.therapy_admin_request_sessions(bigint) to authenticated;
revoke all on function public.therapy_admin_therapist_summary(integer) from public, anon;
grant execute on function public.therapy_admin_therapist_summary(integer) to authenticated;
revoke all on function public.therapy_admin_therapist(bigint) from public, anon;
grant execute on function public.therapy_admin_therapist(bigint) to authenticated;
revoke all on function public.therapy_admin_set_w9(bigint, boolean) from public, anon;
grant execute on function public.therapy_admin_set_w9(bigint, boolean) to authenticated;
revoke all on function public.therapy_admin_record_payment(bigint, bigint[], date, text, text) from public, anon;
grant execute on function public.therapy_admin_record_payment(bigint, bigint[], date, text, text) to authenticated;
revoke all on function public.therapy_admin_delete_payment(bigint) from public, anon;
grant execute on function public.therapy_admin_delete_payment(bigint) to authenticated;
revoke all on function public.therapy_admin_budget(integer) from public, anon;
grant execute on function public.therapy_admin_budget(integer) to authenticated;
revoke all on function public.therapy_admin_set_budget(integer, bigint) from public, anon;
grant execute on function public.therapy_admin_set_budget(integer, bigint) to authenticated;
revoke all on function public.therapy_admin_partner_overview() from public, anon;
grant execute on function public.therapy_admin_partner_overview() to authenticated;
revoke all on function public.therapy_admin_report(date, date, text) from public, anon;
grant execute on function public.therapy_admin_report(date, date, text) to authenticated;
revoke all on function public.therapy_admin_report_people(date, date) from public, anon;
grant execute on function public.therapy_admin_report_people(date, date) to authenticated;

commit;

-- ---- Check it (read-only) -------------------------------------------------------------------
-- Expect no rows: no API role has any privilege on the therapy tables.
--   select grantee, table_name, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name like 'therapy\_%'
--      and grantee in ('anon', 'authenticated', 'service_role');


-- =============================================================================
-- 2026-11-04 — Retreats, part 1: retreat structure
-- =============================================================================
-- Retreats replace RegFox for 2027. A retreat is an event (one row in
-- `events`, so the slug and public page, publishing, cancelling, the lead,
-- the roster, check-in, waivers and health history all carry over) with:
--
-- 1. events.kind = 'retreat' and events.region_id (required), with chapter
--    left empty: a retreat belongs to a region, not a chapter. Because the
--    manage rule is "admin, a chapter lead of the event's chapter, or its
--    own lead_user_id", an empty chapter means exactly admins plus the
--    retreat's own lead. Chapter leads get nothing by default.
--    Also on events, for retreats: deposit_cents, balance_due_date (null =
--    60 days before the start: retreat_balance_due_date()) and
--    refund_policy.
--    events_retreat_guard: only an admin can make an event a retreat, change
--    its region, or change a retreat's lead (a retreat lead can't hand the
--    retreat to someone else). kind and region_id are granted to anon, for
--    the public pages.
--    A retreat uses the new (inactive, so not in the regular create form)
--    event type 'retreat', with health history required.
--
-- 2. Private details, in their own tables. Every signed-in person can read
--    every column of a published event, so nothing private can live on
--    `events`. The tables below are readable only by:
--      - managers (admins and the retreat's lead): everything;
--      - confirmed participants (a confirmed RSVP);
--      - volunteers (a confirmed shift at the retreat);
--      - the leadership team: the retreat lead, and volunteers whose shift
--        is in a role marked retreat_leadership (Retreat Lead, Logistics
--        Coordinator, Lead Fly Fishing Instructor, Retreat Therapist).
--    retreat_viewer_audiences(event) says which of 'participants',
--    'volunteers', 'leadership' the caller is, in ONE place; the policies
--    use it.
--      retreat_details: lodging (name, address), fishing location (name,
--        and an address or coordinates), the shared photos link. Readable by
--        anyone in any audience.
--      retreat_sessions: virtual sessions (title, start, optional end,
--        meeting link, audience). A row is readable only by its audience
--        (and managers). 'leadership' sessions are a subset of volunteers.
--    Writes: managers only.
--
-- 3. retreat_price_options: the editable price list (label, amount,
--    optional description, sort order, one marked "true cost"). Public: anon
--    can read a published retreat's options (column-level grant), signed-in
--    people any event they can see. Writes: managers.
--
-- 4. volunteer_role_types.retreat_leadership, on for the four leadership
--    roles; 'Retreat Therapist' is added as a retreat role.
--
-- 5. rsvps_retreat_guard: nobody can RSVP to a retreat the ordinary way (the
--    RSVP page, walk-ups, adding from the roster). Part 2's registration is
--    the only way in; it sets a transaction-local flag this honours. The
--    service role (the attendance import) is let through.
--
-- New tables ship with their grants (CLAUDE.md): RLS on, one policy per
-- operation, anon revoked (except the price options' column grant),
-- authenticated granted exactly what the policies allow, sequences for
-- authenticated and service_role, all to service_role.
--
-- Run 2026-11-04. Safe to re-run. One transaction.

begin;

-- ---- 1. Retreats on events -------------------------------------------------------------
alter table public.events
  add column if not exists kind text not null default 'event',
  add column if not exists region_id bigint references public.regions(id) on delete restrict,
  add column if not exists deposit_cents integer,
  add column if not exists balance_due_date date,
  add column if not exists refund_policy text;

alter table public.events drop constraint if exists events_kind_check;
alter table public.events add constraint events_kind_check check (kind in ('event', 'retreat'));
alter table public.events drop constraint if exists events_retreat_shape;
alter table public.events add constraint events_retreat_shape check (
  (kind = 'event' and region_id is null)
  or (kind = 'retreat' and region_id is not null and chapter is null)
);
alter table public.events drop constraint if exists events_deposit_check;
alter table public.events add constraint events_deposit_check check (deposit_cents is null or deposit_cents >= 0);
alter table public.events drop constraint if exists events_refund_policy_length;
alter table public.events add constraint events_refund_policy_length check (char_length(refund_policy) <= 5000);

create index if not exists events_retreats_idx on public.events (region_id, starts_at) where kind = 'retreat';

-- For the public pages (the 2026-09-23 column grant, extended).
grant select (kind, region_id) on public.events to anon;

-- When the balance is due: the retreat's own date, else 60 days before it
-- starts (in its time zone).
create or replace function public.retreat_balance_due_date(p_event_id bigint)
returns date
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(e.balance_due_date, ((e.starts_at at time zone e.timezone)::date - 60))
    from public.events e
   where e.id = p_event_id and e.kind = 'retreat'
     and (coalesce(e.is_published, false) or public.can_manage_event(e.id));
$function$;

create or replace function public.events_retreat_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind = 'retreat' then
      raise exception 'Only an admin can create a retreat' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.kind is distinct from old.kind or new.region_id is distinct from old.region_id then
    raise exception 'Only an admin can change whether this is a retreat, or its region' using errcode = '42501';
  end if;
  if old.kind = 'retreat' and new.lead_user_id is distinct from old.lead_user_id then
    raise exception 'Only an admin can change a retreat''s lead' using errcode = '42501';
  end if;
  return new;
end $function$;

drop trigger if exists events_retreat_guard on public.events;
create trigger events_retreat_guard
  before insert or update on public.events
  for each row execute function public.events_retreat_guard();

revoke all on function public.events_retreat_guard() from public, anon, authenticated;

-- The event type retreats use. Inactive: it's not offered in the regular
-- create form (retreats have their own).
-- If a "Retreat" type was already added by hand, that one is used as is
-- (the app looks it up by key 'retreat', else by the name).
insert into public.event_types (key, name, default_registration_sections, sort_order, active, requires_health_history)
values ('retreat', 'Retreat', '{fly_fishing_sizing}', 100, false, true)
on conflict do nothing;

-- ---- 4. Leadership roles -------------------------------------------------------------------
alter table public.volunteer_role_types
  add column if not exists retreat_leadership boolean not null default false;

insert into public.volunteer_role_types (key, name, for_retreats, for_chapter_events, requires_cert, sort_order)
values ('retreat_therapist', 'Retreat Therapist', true, false, false, 35)
on conflict (key) do nothing;

update public.volunteer_role_types
   set retreat_leadership = true
 where key in ('retreat_lead', 'logistics_coordinator', 'lead_fly_fishing_instructor', 'retreat_therapist')
   and not retreat_leadership;

-- ---- 2. Who sees a retreat's private details ------------------------------------------------
-- THE rule: which audiences the caller belongs to at this retreat.
create or replace function public.retreat_viewer_audiences(p_event_id bigint)
returns text[]
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case when auth.uid() is null then '{}'::text[] else array_remove(array[
    case when exists (
      select 1 from public.rsvps r
       where r.event_id = p_event_id and r.user_id = auth.uid() and r.status = 'confirmed'
    ) then 'participants' end,
    case when exists (
      select 1 from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
       where vo.event_id = p_event_id and s.user_id = auth.uid() and s.status = 'confirmed'
    ) then 'volunteers' end,
    case when exists (
      select 1 from public.events e where e.id = p_event_id and e.lead_user_id = auth.uid()
    ) or exists (
      select 1 from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join public.volunteer_role_types rt on rt.id = vo.role_type_id
       where vo.event_id = p_event_id and s.user_id = auth.uid() and s.status = 'confirmed'
         and rt.retreat_leadership
    ) then 'leadership' end
  ], null) end;
$function$;

-- Managers, or anyone in any audience.
create or replace function public.can_see_retreat_details(p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_manage_event(p_event_id)
      or cardinality(public.retreat_viewer_audiences(p_event_id)) > 0;
$function$;

create table if not exists public.retreat_details (
  event_id bigint primary key references public.events(id) on delete cascade,
  lodging_name text check (char_length(lodging_name) <= 200),
  lodging_address text check (char_length(lodging_address) <= 500),
  fishing_name text check (char_length(fishing_name) <= 200),
  fishing_address text check (char_length(fishing_address) <= 500),
  fishing_latitude numeric(9, 6) check (fishing_latitude between -90 and 90),
  fishing_longitude numeric(9, 6) check (fishing_longitude between -180 and 180),
  photos_url text check (photos_url is null or photos_url ~* '^https://'),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  -- Coordinates come as a pair; an address or coordinates, not both.
  constraint retreat_details_coordinates check ((fishing_latitude is null) = (fishing_longitude is null)),
  constraint retreat_details_fishing_place check (fishing_address is null or fishing_latitude is null)
);

alter table public.retreat_details enable row level security;

drop policy if exists retreat_details_select on public.retreat_details;
create policy retreat_details_select on public.retreat_details
  for select to authenticated using (public.can_see_retreat_details(event_id));
drop policy if exists retreat_details_insert on public.retreat_details;
create policy retreat_details_insert on public.retreat_details
  for insert to authenticated with check (public.can_manage_event(event_id));
drop policy if exists retreat_details_update on public.retreat_details;
create policy retreat_details_update on public.retreat_details
  for update to authenticated using (public.can_manage_event(event_id)) with check (public.can_manage_event(event_id));
drop policy if exists retreat_details_delete on public.retreat_details;
create policy retreat_details_delete on public.retreat_details
  for delete to authenticated using (public.can_manage_event(event_id));

revoke all on public.retreat_details from anon;
revoke all on public.retreat_details from authenticated;
grant select, insert, update, delete on public.retreat_details to authenticated;
grant all on public.retreat_details to service_role;
-- No sequence: the key is the event.

create table if not exists public.retreat_sessions (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  title text not null check (btrim(title) <> '' and char_length(title) <= 200),
  starts_at timestamptz not null,
  ends_at timestamptz,
  meeting_url text check (meeting_url is null or meeting_url ~* '^https://'),
  audience text not null check (audience in ('participants', 'volunteers', 'leadership')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint retreat_sessions_times check (ends_at is null or ends_at > starts_at)
);

create index if not exists retreat_sessions_event_idx on public.retreat_sessions (event_id, starts_at);

alter table public.retreat_sessions enable row level security;

drop policy if exists retreat_sessions_select on public.retreat_sessions;
create policy retreat_sessions_select on public.retreat_sessions
  for select to authenticated
  using (public.can_manage_event(event_id) or audience = any(public.retreat_viewer_audiences(event_id)));
drop policy if exists retreat_sessions_insert on public.retreat_sessions;
create policy retreat_sessions_insert on public.retreat_sessions
  for insert to authenticated with check (public.can_manage_event(event_id));
drop policy if exists retreat_sessions_update on public.retreat_sessions;
create policy retreat_sessions_update on public.retreat_sessions
  for update to authenticated using (public.can_manage_event(event_id)) with check (public.can_manage_event(event_id));
drop policy if exists retreat_sessions_delete on public.retreat_sessions;
create policy retreat_sessions_delete on public.retreat_sessions
  for delete to authenticated using (public.can_manage_event(event_id));

revoke all on public.retreat_sessions from anon;
revoke all on public.retreat_sessions from authenticated;
grant select, insert, update, delete on public.retreat_sessions to authenticated;
grant all on public.retreat_sessions to service_role;
revoke all on sequence public.retreat_sessions_id_seq from anon;
grant usage, select on sequence public.retreat_sessions_id_seq to authenticated, service_role;

-- ---- 3. Price options ---------------------------------------------------------------------
create table if not exists public.retreat_price_options (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  label text not null check (btrim(label) <> '' and char_length(label) <= 100),
  amount_cents integer not null check (amount_cents >= 0),
  description text check (char_length(description) <= 500),
  is_true_cost boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists retreat_price_options_event_idx on public.retreat_price_options (event_id, sort_order);
create unique index if not exists retreat_price_options_one_true_cost
  on public.retreat_price_options (event_id) where is_true_cost;

alter table public.retreat_price_options enable row level security;

-- Readable wherever the event itself is (events' own policies decide:
-- published for anon; published or managed for signed-in people).
drop policy if exists retreat_price_options_select_public on public.retreat_price_options;
create policy retreat_price_options_select_public on public.retreat_price_options
  for select to anon
  using (exists (select 1 from public.events e where e.id = event_id and e.kind = 'retreat'));
drop policy if exists retreat_price_options_select on public.retreat_price_options;
create policy retreat_price_options_select on public.retreat_price_options
  for select to authenticated
  using (exists (select 1 from public.events e where e.id = event_id));
drop policy if exists retreat_price_options_insert on public.retreat_price_options;
create policy retreat_price_options_insert on public.retreat_price_options
  for insert to authenticated with check (public.can_manage_event(event_id));
drop policy if exists retreat_price_options_update on public.retreat_price_options;
create policy retreat_price_options_update on public.retreat_price_options
  for update to authenticated using (public.can_manage_event(event_id)) with check (public.can_manage_event(event_id));
drop policy if exists retreat_price_options_delete on public.retreat_price_options;
create policy retreat_price_options_delete on public.retreat_price_options
  for delete to authenticated using (public.can_manage_event(event_id));

revoke all on public.retreat_price_options from anon;
grant select (id, event_id, label, amount_cents, description, is_true_cost, sort_order)
  on public.retreat_price_options to anon;
revoke all on public.retreat_price_options from authenticated;
grant select, insert, update, delete on public.retreat_price_options to authenticated;
grant all on public.retreat_price_options to service_role;
revoke all on sequence public.retreat_price_options_id_seq from anon;
grant usage, select on sequence public.retreat_price_options_id_seq to authenticated, service_role;

-- ---- 5. No ordinary RSVPs to a retreat ----------------------------------------------------------
create or replace function public.rsvps_retreat_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null
     or coalesce(current_setting('ftgf.retreat_registration', true), '') = 'on'
     or new.status not in ('confirmed', 'waitlisted', 'offered') then
    return new;
  end if;
  if exists (select 1 from public.events e where e.id = new.event_id and e.kind = 'retreat') then
    raise exception 'Retreats are registered for from the retreat''s own page' using errcode = 'P0001';
  end if;
  return new;
end $function$;

drop trigger if exists rsvps_retreat_guard on public.rsvps;
create trigger rsvps_retreat_guard
  before insert or update of status on public.rsvps
  for each row execute function public.rsvps_retreat_guard();

revoke all on function public.rsvps_retreat_guard() from public, anon, authenticated;

-- ---- Function grants ---------------------------------------------------------------------------
revoke all on function public.retreat_viewer_audiences(bigint) from public, anon;
grant execute on function public.retreat_viewer_audiences(bigint) to authenticated, service_role;
revoke all on function public.can_see_retreat_details(bigint) from public, anon;
grant execute on function public.can_see_retreat_details(bigint) to authenticated, service_role;
revoke all on function public.retreat_balance_due_date(bigint) from public;
grant execute on function public.retreat_balance_due_date(bigint) to anon, authenticated, service_role;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
-- As anon: price options readable, details and sessions not.
--   set role anon;
--   select label, amount_cents from public.retreat_price_options limit 1;  -- works
--   select * from public.retreat_details limit 1;                         -- permission denied
--   reset role;


-- =============================================================================
-- 2026-11-04 — Retreats, part 2: registration, waitlist, room requests,
--              rolling health forms, pre-retreat check
-- =============================================================================
-- 1. Health forms cover a rolling 12 months (every event, not just
--    retreats). A form covers any event that starts within 12 months after
--    it was signed: health_history_covering() now picks the newest form
--    signed in (start − 12 months, end]. Before, a form covered the
--    calendar year it was signed in, so a 2027 event's form couldn't be
--    signed until 1 Jan 2027. health_histories.year is kept (still the
--    year signed in) but no longer decides anything. Existing forms count
--    from their own signing date.
--
-- 2. retreat_registrations: one row per person per retreat. Status:
--      pending_payment  form done, spot not yet theirs (no payments until
--                       part 3; a checkout will hold a spot 30 minutes)
--      confirmed        the spot is theirs. Also an ordinary confirmed
--                       RSVP, so the roster, check-in, waiver and health
--                       history all work as for any event
--      waitlisted       full when they registered (no payment)
--      offered          an admin offered them a spot; it's held until
--                       offer_expires_at (retreat_settings.offer_hours,
--                       default 72)
--      expired          the offer lapsed; the spot is free again. Nothing
--                       moves on automatically: an admin offers the next
--      cancelled
--    First come, first served: a spot is taken when the first payment
--    succeeds (part 3), or straight away when nothing is owed (a $0
--    custom price with no donation). retreat_spots_left = capacity −
--    confirmed − open offers − live checkout holds.
--    Each registration keeps the price option (or custom price) chosen, its
--    amount, the true cost at the time, an optional extra donation, and the
--    room request (checkbox + required explanation, status pending /
--    approved / declined).
--    Nobody writes the table directly: everything goes through the
--    functions below, which check who's asking. Readable by the person
--    themself and by whoever manages the retreat (admins, its lead).
--    user_id is ON DELETE SET NULL: removing a person keeps the
--    registration (payments will hang off it).
--
-- 3. retreat_custom_prices: a private link with its own price (any amount,
--    $0 included) for one person, single-use, revocable. Managers only.
--
-- 4. retreat_settings: how long a waitlist offer is held (hours, default
--    72). Admins change it.
--
-- 5. Pre-retreat check (participants, confirmed): opens 21 days before the
--    retreat starts, due 14 days before (local dates). Done when the health
--    form covering the retreat was signed on or after the opening day, or
--    the person has confirmed that form is still right
--    (retreat_health_confirmations: who, which form, when; no health
--    content). The wellness form will be the second step of the same check.
--    Reminder bookkeeping lives on the registration (precheck_* columns).
--
-- 6. Retreat registrants (not only confirmed RSVPs) count as "on the
--    event" for health history: the roster's status, the staff view and
--    the review markers — same rule, same access checks, same logging.
--
-- 7. An RSVP to a retreat removed some other way (the ordinary roster's
--    Remove) cancels the registration with it, so the two never disagree.
--
-- New tables ship with their grants (CLAUDE.md). The registrations,
-- custom prices and confirmations are read-only to authenticated (writes go
-- through SECURITY DEFINER functions), so authenticated gets SELECT only
-- and a select policy only; no sequence grants to authenticated (it never
-- inserts). anon gets nothing on any of them.
--
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Rolling 12-month health forms -------------------------------------------------
create or replace function public.health_history_covering(p_user_id uuid, p_event_id bigint)
returns bigint
language sql
security definer
set search_path to 'public'
stable
as $function$
  select h.id
    from public.health_histories h
    join public.events e on e.id = p_event_id
   where h.user_id = p_user_id
     and h.signed_at > e.starts_at - interval '12 months'
     and h.signed_at <= coalesce(e.ends_at, e.starts_at)
   order by h.signed_at desc
   limit 1;
$function$;

-- ---- 4. Settings ---------------------------------------------------------------------------
create table if not exists public.retreat_settings (
  id boolean primary key default true check (id),
  offer_hours integer not null default 72 check (offer_hours between 1 and 336),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.retreat_settings (id) values (true) on conflict (id) do nothing;

alter table public.retreat_settings enable row level security;
drop policy if exists retreat_settings_select on public.retreat_settings;
create policy retreat_settings_select on public.retreat_settings
  for select to authenticated using (true);
drop policy if exists retreat_settings_update on public.retreat_settings;
create policy retreat_settings_update on public.retreat_settings
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.retreat_settings from anon;
revoke all on public.retreat_settings from authenticated;
grant select, update on public.retreat_settings to authenticated;
grant all on public.retreat_settings to service_role;

-- ---- 3. Custom prices ----------------------------------------------------------------------
create table if not exists public.retreat_custom_prices (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  amount_cents integer not null check (amount_cents >= 0),
  -- Who it's for, for the admins' own reference.
  note text not null check (btrim(note) <> '' and char_length(note) <= 200),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  used_by_registration_id bigint,
  used_at timestamptz
);
create index if not exists retreat_custom_prices_event_idx on public.retreat_custom_prices (event_id);

alter table public.retreat_custom_prices enable row level security;
drop policy if exists retreat_custom_prices_select on public.retreat_custom_prices;
create policy retreat_custom_prices_select on public.retreat_custom_prices
  for select to authenticated using (public.can_manage_event(event_id));

revoke all on public.retreat_custom_prices from anon;
revoke all on public.retreat_custom_prices from authenticated;
grant select on public.retreat_custom_prices to authenticated;
grant all on public.retreat_custom_prices to service_role;
revoke all on sequence public.retreat_custom_prices_id_seq from anon, authenticated;
grant usage, select on sequence public.retreat_custom_prices_id_seq to service_role;

-- ---- 2. Registrations ----------------------------------------------------------------------
create table if not exists public.retreat_registrations (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  status text not null check (status in ('pending_payment', 'confirmed', 'waitlisted', 'offered', 'expired', 'cancelled')),
  -- What they chose: a price option, or a custom price link.
  price_option_id bigint references public.retreat_price_options(id) on delete set null,
  custom_price_id bigint references public.retreat_custom_prices(id) on delete set null,
  price_label text not null,
  price_cents integer not null check (price_cents >= 0),
  -- The retreat's true cost when they registered (null if none was set):
  -- anything paid above it is a donation (part 3's receipts).
  true_cost_cents integer check (true_cost_cents >= 0),
  donation_cents integer not null default 0 check (donation_cents between 0 and 10000000),
  room_request boolean not null default false,
  room_request_reason text check (char_length(room_request_reason) <= 2000),
  room_request_status text check (room_request_status in ('pending', 'approved', 'declined')),
  room_decided_by uuid references public.profiles(id) on delete set null,
  room_decided_at timestamptz,
  registered_at timestamptz not null default now(),
  joined_waitlist_at timestamptz,
  offered_at timestamptz,
  offer_expires_at timestamptz,
  offered_by uuid references public.profiles(id) on delete set null,
  -- A live checkout (part 3) holds a spot until this.
  hold_expires_at timestamptz,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles(id) on delete set null,
  cancel_note text check (char_length(cancel_note) <= 1000),
  -- Pre-retreat check emails (sent by the daily job).
  precheck_opened_email_at timestamptz,
  precheck_reminded_on date,
  precheck_due_tomorrow_email_at timestamptz,
  precheck_overdue_email_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint retreat_registrations_one_per_person unique (event_id, user_id),
  constraint retreat_registrations_room check (
    (room_request and room_request_status is not null and btrim(coalesce(room_request_reason, '')) <> '')
    or (not room_request and room_request_status is null)
  ),
  constraint retreat_registrations_offer check (status <> 'offered' or offer_expires_at is not null)
);

create index if not exists retreat_registrations_event_idx on public.retreat_registrations (event_id, status);
create index if not exists retreat_registrations_offers_idx on public.retreat_registrations (offer_expires_at) where status = 'offered';

alter table public.retreat_custom_prices drop constraint if exists retreat_custom_prices_used_by_fkey;
alter table public.retreat_custom_prices add constraint retreat_custom_prices_used_by_fkey
  foreign key (used_by_registration_id) references public.retreat_registrations(id) on delete set null;

alter table public.retreat_registrations enable row level security;
drop policy if exists retreat_registrations_select on public.retreat_registrations;
create policy retreat_registrations_select on public.retreat_registrations
  for select to authenticated
  using (user_id = auth.uid() or public.can_manage_event(event_id));

revoke all on public.retreat_registrations from anon;
revoke all on public.retreat_registrations from authenticated;
grant select on public.retreat_registrations to authenticated;
grant all on public.retreat_registrations to service_role;
revoke all on sequence public.retreat_registrations_id_seq from anon, authenticated;
grant usage, select on sequence public.retreat_registrations_id_seq to service_role;

-- ---- 5. Health form confirmations (pre-retreat check) ----------------------------------------
create table if not exists public.retreat_health_confirmations (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  health_history_id bigint not null,
  confirmed_at timestamptz not null default now(),
  constraint retreat_health_confirmations_one unique (event_id, user_id)
);

alter table public.retreat_health_confirmations enable row level security;
drop policy if exists retreat_health_confirmations_select on public.retreat_health_confirmations;
create policy retreat_health_confirmations_select on public.retreat_health_confirmations
  for select to authenticated
  using (user_id = auth.uid() or public.can_manage_event(event_id));

revoke all on public.retreat_health_confirmations from anon;
revoke all on public.retreat_health_confirmations from authenticated;
grant select on public.retreat_health_confirmations to authenticated;
grant all on public.retreat_health_confirmations to service_role;
revoke all on sequence public.retreat_health_confirmations_id_seq from anon, authenticated;
grant usage, select on sequence public.retreat_health_confirmations_id_seq to service_role;

-- ---- Capacity --------------------------------------------------------------------------------
-- Free spots: capacity − confirmed − open offers − live checkout holds,
-- leaving out `p_except` (the registration asking). Null = no limit.
create or replace function public.retreat_free_spots(p_event_id bigint, p_except bigint default null)
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case when e.capacity is null then null else
    e.capacity - coalesce(e.spots_taken, 0) - (
      select count(*)::int from public.retreat_registrations r
       where r.event_id = e.id
         and r.id is distinct from p_except
         and ((r.status = 'offered' and r.offer_expires_at > now())
              or (r.status = 'pending_payment' and r.hold_expires_at > now()))
    ) end
    from public.events e
   where e.id = p_event_id;
$function$;

-- Spots left, for the public pages: published retreats only, never below 0.
create or replace function public.retreat_spots_left(p_event_id bigint)
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select greatest(public.retreat_free_spots(e.id), 0)
    from public.events e
   where e.id = p_event_id and e.kind = 'retreat'
     and (coalesce(e.is_published, false) or public.can_manage_event(e.id));
$function$;

-- Makes a registration confirmed: takes the spot (unless p_force, refuses
-- when there's none), and adds the matching confirmed RSVP. Internal.
create or replace function public.retreat_take_spot(p_registration_id bigint, p_force boolean default false)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
  v_free integer;
begin
  select * into r from public.retreat_registrations where id = p_registration_id for update;
  if not found or r.user_id is null then
    return false;
  end if;
  if r.status = 'confirmed' then
    return true;
  end if;
  perform 1 from public.events where id = r.event_id for update;
  v_free := public.retreat_free_spots(r.event_id, r.id);
  if not p_force and v_free is not null and v_free <= 0 then
    return false;
  end if;

  update public.retreat_registrations
     set status = 'confirmed', confirmed_at = now(), hold_expires_at = null,
         offer_expires_at = null, updated_at = now()
   where id = r.id;

  perform set_config('ftgf.retreat_registration', 'on', true);
  insert into public.rsvps (event_id, user_id, status)
  values (r.event_id, r.user_id, 'confirmed')
  on conflict (event_id, user_id)
  do update set status = 'confirmed', joined_at = null, offer_expires_at = null, updated_at = now();
  perform set_config('ftgf.retreat_registration', '', true);

  update public.events
     set spots_taken = coalesce(spots_taken, 0) + 1, updated_at = now()
   where id = r.event_id;
  return true;
end $function$;

-- Undoes retreat_take_spot: removes the RSVP and frees the spot. Internal.
create or replace function public.retreat_release_spot(p_event_id bigint, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_status text;
begin
  perform set_config('ftgf.retreat_registration', 'on', true);
  delete from public.rsvps
   where event_id = p_event_id and user_id = p_user_id
  returning status into v_status;
  perform set_config('ftgf.retreat_registration', '', true);
  if v_status = 'confirmed' then
    update public.events
       set spots_taken = greatest(coalesce(spots_taken, 0) - 1, 0), updated_at = now()
     where id = p_event_id;
  end if;
end $function$;

-- ---- Registering -------------------------------------------------------------------------------
-- What the person can still be asked to fix before registering (null = ok).
create or replace function public.retreat_registration_blocker(p_user_id uuid, p_event_id bigint)
returns text
language sql
security definer
set search_path to 'public'
stable
as $function$
  select case
    when not exists (
      select 1 from public.events e
       where e.id = p_event_id and e.kind = 'retreat'
         and coalesce(e.is_published, false)
         and coalesce(e.status, 'scheduled') = 'scheduled'
         and e.starts_at > now()
    ) then 'unavailable'
    when not public.has_signed_event_waiver(p_user_id, p_event_id, 'participant') then 'waiver_unsigned'
    when public.registration_incomplete_section(p_user_id, p_event_id) is not null then 'registration_incomplete'
    when not exists (
      select 1 from public.health_histories h
       where h.user_id = p_user_id and h.signed_at > now() - interval '12 months'
    ) then 'health_form_missing'
    when exists (
      select 1 from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
       where vo.event_id = p_event_id and s.user_id = p_user_id and s.status = 'confirmed'
    ) then 'is_volunteer'
  end;
$function$;

-- Registers the caller. Returns {status, registration_id}.
create or replace function public.retreat_register(
  p_event_id bigint,
  p_price_option_id bigint,
  p_custom_token text,
  p_donation_cents integer,
  p_room_request boolean,
  p_room_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_blocker text;
  v_existing public.retreat_registrations%rowtype;
  v_custom public.retreat_custom_prices%rowtype;
  v_option public.retreat_price_options%rowtype;
  v_label text;
  v_price integer;
  v_true_cost integer;
  v_free integer;
  v_status text;
  v_id bigint;
  v_reason text := nullif(btrim(coalesce(p_room_reason, '')), '');
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  perform 1 from public.events where id = p_event_id for update;

  select * into v_existing from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  if found and v_existing.status in ('pending_payment', 'confirmed', 'waitlisted', 'offered') then
    raise exception 'You''re already registered for this retreat' using errcode = 'P0001';
  end if;

  v_blocker := public.retreat_registration_blocker(v_uid, p_event_id);
  if v_blocker is not null then
    raise exception '%', case v_blocker
      when 'unavailable' then 'Registration isn''t open for this retreat'
      when 'waiver_unsigned' then 'Please sign the waiver first'
      when 'registration_incomplete' then 'Please finish the registration questions first'
      when 'health_form_missing' then 'Please complete your health form first'
      when 'is_volunteer' then 'You''re volunteering at this retreat, so you can''t also register as a participant'
    end using errcode = 'P0001', hint = v_blocker;
  end if;

  if nullif(btrim(coalesce(p_custom_token, '')), '') is not null then
    select * into v_custom from public.retreat_custom_prices
     where token = btrim(p_custom_token) and event_id = p_event_id for update;
    if not found or v_custom.revoked_at is not null then
      raise exception 'That price link isn''t valid any more' using errcode = 'P0001';
    end if;
    if v_custom.used_by_registration_id is not null
       and v_custom.used_by_registration_id is distinct from v_existing.id then
      raise exception 'That price link has already been used' using errcode = 'P0001';
    end if;
    v_label := 'Custom price';
    v_price := v_custom.amount_cents;
  else
    select * into v_option from public.retreat_price_options
     where id = p_price_option_id and event_id = p_event_id;
    if not found then
      raise exception 'Choose a price option' using errcode = 'P0001';
    end if;
    v_label := v_option.label;
    v_price := v_option.amount_cents;
  end if;
  select amount_cents into v_true_cost from public.retreat_price_options
   where event_id = p_event_id and is_true_cost;

  if coalesce(p_donation_cents, 0) < 0 or coalesce(p_donation_cents, 0) > 10000000 then
    raise exception 'The donation isn''t a valid amount' using errcode = 'P0001';
  end if;
  if coalesce(p_room_request, false) and v_reason is null then
    raise exception 'Tell us why you need your own room' using errcode = 'P0001';
  end if;

  v_free := public.retreat_free_spots(p_event_id);
  v_status := case
    when v_free is not null and v_free <= 0 then 'waitlisted'
    else 'pending_payment' end;

  insert into public.retreat_registrations as rr (
    event_id, user_id, status, price_option_id, custom_price_id, price_label, price_cents,
    true_cost_cents, donation_cents, room_request, room_request_reason, room_request_status,
    registered_at, joined_waitlist_at
  ) values (
    p_event_id, v_uid, v_status, v_option.id, v_custom.id, v_label, v_price,
    v_true_cost, coalesce(p_donation_cents, 0), coalesce(p_room_request, false),
    case when coalesce(p_room_request, false) then v_reason end,
    case when coalesce(p_room_request, false) then 'pending' end,
    now(), case when v_status = 'waitlisted' then now() end
  )
  on conflict (event_id, user_id) do update set
    status = excluded.status, price_option_id = excluded.price_option_id,
    custom_price_id = excluded.custom_price_id, price_label = excluded.price_label,
    price_cents = excluded.price_cents, true_cost_cents = excluded.true_cost_cents,
    donation_cents = excluded.donation_cents, room_request = excluded.room_request,
    room_request_reason = excluded.room_request_reason,
    room_request_status = excluded.room_request_status,
    room_decided_by = null, room_decided_at = null,
    registered_at = excluded.registered_at, joined_waitlist_at = excluded.joined_waitlist_at,
    offered_at = null, offer_expires_at = null, offered_by = null, hold_expires_at = null,
    confirmed_at = null, cancelled_at = null, cancelled_by = null, cancel_note = null,
    precheck_opened_email_at = null, precheck_reminded_on = null,
    precheck_due_tomorrow_email_at = null, precheck_overdue_email_at = null,
    updated_at = now()
  returning rr.id into v_id;

  if v_custom.id is not null then
    update public.retreat_custom_prices
       set used_by_registration_id = v_id, used_at = coalesce(used_at, now())
     where id = v_custom.id;
  end if;

  -- Nothing owed: the spot is theirs now.
  if v_status = 'pending_payment' and v_price + coalesce(p_donation_cents, 0) = 0 then
    if public.retreat_take_spot(v_id) then
      v_status := 'confirmed';
    else
      update public.retreat_registrations
         set status = 'waitlisted', joined_waitlist_at = now(), updated_at = now()
       where id = v_id;
      v_status := 'waitlisted';
    end if;
  end if;

  return jsonb_build_object('status', v_status, 'registration_id', v_id);
end $function$;

-- Changes the caller's own answers: price option and donation while
-- nothing is paid (pending, waitlisted, offered), the room request any
-- time before the retreat (a changed request goes back to pending).
create or replace function public.retreat_update_registration(
  p_event_id bigint,
  p_price_option_id bigint,
  p_donation_cents integer,
  p_room_request boolean,
  p_room_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  r public.retreat_registrations%rowtype;
  v_option public.retreat_price_options%rowtype;
  v_reason text := nullif(btrim(coalesce(p_room_reason, '')), '');
  v_room_changed boolean;
  v_status text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  perform 1 from public.events where id = p_event_id for update;
  select * into r from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  if not found or r.status not in ('pending_payment', 'confirmed', 'waitlisted', 'offered') then
    raise exception 'You''re not registered for this retreat' using errcode = 'P0001';
  end if;
  if coalesce(p_room_request, false) and v_reason is null then
    raise exception 'Tell us why you need your own room' using errcode = 'P0001';
  end if;
  if coalesce(p_donation_cents, 0) < 0 or coalesce(p_donation_cents, 0) > 10000000 then
    raise exception 'The donation isn''t a valid amount' using errcode = 'P0001';
  end if;

  if r.status <> 'confirmed' then
    if r.custom_price_id is null then
      select * into v_option from public.retreat_price_options
       where id = p_price_option_id and event_id = p_event_id;
      if not found then
        raise exception 'Choose a price option' using errcode = 'P0001';
      end if;
      r.price_option_id := v_option.id;
      r.price_label := v_option.label;
      r.price_cents := v_option.amount_cents;
    end if;
    r.donation_cents := coalesce(p_donation_cents, 0);
  end if;

  v_room_changed := coalesce(p_room_request, false) <> r.room_request
                    or (coalesce(p_room_request, false) and v_reason is distinct from r.room_request_reason);

  update public.retreat_registrations
     set price_option_id = r.price_option_id, price_label = r.price_label,
         price_cents = r.price_cents, donation_cents = r.donation_cents,
         room_request = coalesce(p_room_request, false),
         room_request_reason = case when coalesce(p_room_request, false) then v_reason end,
         room_request_status = case
           when not coalesce(p_room_request, false) then null
           when v_room_changed then 'pending'
           else room_request_status end,
         room_decided_by = case when v_room_changed then null else room_decided_by end,
         room_decided_at = case when v_room_changed then null else room_decided_at end,
         updated_at = now()
   where id = r.id;

  v_status := r.status;
  -- Down to nothing owed with a spot to hand (or already offered one).
  if r.status in ('pending_payment', 'offered') and r.price_cents + r.donation_cents = 0 then
    if public.retreat_take_spot(r.id) then
      v_status := 'confirmed';
    end if;
  end if;
  return jsonb_build_object('status', v_status, 'registration_id', r.id);
end $function$;

-- Leaves the waitlist, declines an offer, or withdraws a registration that
-- isn't paid for. (Cancelling a confirmed spot is a request to the team:
-- part 3, with refunds.)
create or replace function public.retreat_withdraw(p_event_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  r public.retreat_registrations%rowtype;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  perform 1 from public.events where id = p_event_id for update;
  select * into r from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  if not found or r.status not in ('pending_payment', 'waitlisted', 'offered') then
    raise exception 'There''s nothing to withdraw' using errcode = 'P0001';
  end if;
  update public.retreat_registrations
     set status = 'cancelled', cancelled_at = now(), cancelled_by = v_uid,
         cancel_note = case r.status when 'offered' then 'Declined the offer'
                                     when 'waitlisted' then 'Left the waitlist'
                                     else 'Withdrew' end,
         hold_expires_at = null, offer_expires_at = null, updated_at = now()
   where id = r.id;
  return r.status;
end $function$;

-- The caller's place on the waitlist (1-based), or null.
create or replace function public.retreat_waitlist_position(p_event_id bigint)
returns integer
language sql
security definer
set search_path to 'public'
stable
as $function$
  select pos::int from (
    select r.user_id, row_number() over (order by r.joined_waitlist_at, r.id) as pos
      from public.retreat_registrations r
     where r.event_id = p_event_id and r.status = 'waitlisted'
  ) q where q.user_id = auth.uid();
$function$;

-- What a custom price link offers, for the registration form (any signed-in
-- person holding the link). Null when it's not valid for them.
create or replace function public.retreat_custom_price_lookup(p_event_id bigint, p_token text)
returns jsonb
language sql
security definer
set search_path to 'public'
stable
as $function$
  select jsonb_build_object('amount_cents', c.amount_cents)
    from public.retreat_custom_prices c
   where c.event_id = p_event_id and c.token = btrim(p_token)
     and c.revoked_at is null
     and auth.uid() is not null
     and (c.used_by_registration_id is null
          or exists (select 1 from public.retreat_registrations r
                      where r.id = c.used_by_registration_id and r.user_id = auth.uid()));
$function$;

-- Starts a checkout (part 3 calls this): holds a spot for 30 minutes, or
-- uses the open offer's. 'held', 'offer', or 'full' (they're moved to the
-- waitlist).
create or replace function public.retreat_start_checkout(p_event_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  r public.retreat_registrations%rowtype;
  v_free integer;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  perform 1 from public.events where id = p_event_id for update;
  select * into r from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  if not found then
    raise exception 'You''re not registered for this retreat' using errcode = 'P0001';
  end if;
  if r.status = 'offered' then
    if r.offer_expires_at <= now() then
      raise exception 'Your offer has expired' using errcode = 'P0001';
    end if;
    return 'offer';
  end if;
  if r.status <> 'pending_payment' then
    raise exception 'There''s nothing to pay for right now' using errcode = 'P0001';
  end if;
  v_free := public.retreat_free_spots(p_event_id, r.id);
  if v_free is not null and v_free <= 0 then
    update public.retreat_registrations
       set status = 'waitlisted', joined_waitlist_at = now(), hold_expires_at = null, updated_at = now()
     where id = r.id;
    return 'full';
  end if;
  update public.retreat_registrations
     set hold_expires_at = now() + interval '30 minutes', updated_at = now()
   where id = r.id;
  return 'held';
end $function$;

-- ---- Admin actions (whoever manages the retreat) ------------------------------------------------
create or replace function public.retreat_admin_offer(p_registration_id bigint)
returns timestamptz
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
  v_free integer;
  v_hours integer;
  v_expires timestamptz;
begin
  select * into r from public.retreat_registrations where id = p_registration_id;
  if not found or not public.can_manage_event(r.event_id) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  perform 1 from public.events where id = r.event_id for update;
  select * into r from public.retreat_registrations where id = p_registration_id for update;
  if r.status not in ('waitlisted', 'expired') or r.user_id is null then
    raise exception 'Only someone on the waitlist can be offered a spot' using errcode = 'P0001';
  end if;
  v_free := public.retreat_free_spots(r.event_id, r.id);
  if v_free is not null and v_free <= 0 then
    raise exception 'There''s no free spot to offer: every spot is confirmed, offered or in a checkout. Raise the capacity first, or wait for an offer to expire.' using errcode = 'P0001';
  end if;
  select offer_hours into v_hours from public.retreat_settings where id;
  v_expires := now() + make_interval(hours => coalesce(v_hours, 72));
  update public.retreat_registrations
     set status = 'offered', offered_at = now(), offer_expires_at = v_expires,
         offered_by = auth.uid(), updated_at = now()
   where id = r.id;
  return v_expires;
end $function$;

-- Back onto the waitlist: an expired or withdrawn offer, or a cancelled
-- registration. Keeps their original place.
create or replace function public.retreat_admin_return_to_waitlist(p_registration_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
begin
  select * into r from public.retreat_registrations where id = p_registration_id for update;
  if not found or not public.can_manage_event(r.event_id) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  if r.status not in ('offered', 'expired', 'cancelled') or r.user_id is null then
    raise exception 'Only an offer, an expired offer or a cancelled registration can go back on the waitlist' using errcode = 'P0001';
  end if;
  update public.retreat_registrations
     set status = 'waitlisted', joined_waitlist_at = coalesce(joined_waitlist_at, registered_at),
         offer_expires_at = null, hold_expires_at = null,
         cancelled_at = null, cancelled_by = null, cancel_note = null, updated_at = now()
   where id = r.id;
end $function$;

create or replace function public.retreat_admin_cancel(p_registration_id bigint, p_note text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
begin
  select * into r from public.retreat_registrations where id = p_registration_id;
  if not found or not public.can_manage_event(r.event_id) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  perform 1 from public.events where id = r.event_id for update;
  select * into r from public.retreat_registrations where id = p_registration_id for update;
  if r.status not in ('pending_payment', 'confirmed', 'waitlisted', 'offered', 'expired') then
    raise exception 'This registration is already cancelled' using errcode = 'P0001';
  end if;
  update public.retreat_registrations
     set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
         cancel_note = nullif(btrim(coalesce(p_note, '')), ''),
         hold_expires_at = null, offer_expires_at = null, updated_at = now()
   where id = r.id;
  if r.status = 'confirmed' and r.user_id is not null then
    perform public.retreat_release_spot(r.event_id, r.user_id);
  end if;
  return r.status;
end $function$;

create or replace function public.retreat_admin_set_room_status(p_registration_id bigint, p_status text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
begin
  select * into r from public.retreat_registrations where id = p_registration_id for update;
  if not found or not public.can_manage_event(r.event_id) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  if not r.room_request then
    raise exception 'This person didn''t ask for their own room' using errcode = 'P0001';
  end if;
  if p_status not in ('pending', 'approved', 'declined') then
    raise exception 'Unknown status' using errcode = '22023';
  end if;
  update public.retreat_registrations
     set room_request_status = p_status,
         room_decided_by = case when p_status = 'pending' then null else auth.uid() end,
         room_decided_at = case when p_status = 'pending' then null else now() end,
         updated_at = now()
   where id = r.id;
end $function$;

create or replace function public.retreat_admin_create_custom_price(p_event_id bigint, p_amount_cents integer, p_note text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_token text;
begin
  if not public.can_manage_event(p_event_id)
     or not exists (select 1 from public.events where id = p_event_id and kind = 'retreat') then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  insert into public.retreat_custom_prices (event_id, amount_cents, note, created_by)
  values (p_event_id, p_amount_cents, btrim(p_note), auth.uid())
  returning token into v_token;
  return v_token;
end $function$;

create or replace function public.retreat_admin_revoke_custom_price(p_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event bigint;
begin
  select event_id into v_event from public.retreat_custom_prices where id = p_id;
  if v_event is null or not public.can_manage_event(v_event) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  update public.retreat_custom_prices set revoked_at = coalesce(revoked_at, now()) where id = p_id;
end $function$;

-- Lapsed offers become 'expired' (the spot is free again). Run hourly by
-- /api/cron/waitlist; returns what lapsed, for the emails.
create or replace function public.retreat_expire_offers(p_now timestamptz default now())
returns table (registration_id bigint, event_id bigint, user_id uuid)
language sql
security definer
set search_path to 'public'
as $function$
  update public.retreat_registrations r
     set status = 'expired', updated_at = now()
   where r.status = 'offered' and r.offer_expires_at <= p_now
  returning r.id, r.event_id, r.user_id;
$function$;

-- ---- 5. Pre-retreat check ---------------------------------------------------------------------
-- Opens 21 days before the start, due 14 days before (local dates).
create or replace function public.retreat_precheck_dates(p_event_id bigint)
returns table (opens_on date, due_on date, opens_at timestamptz)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select (e.starts_at at time zone e.timezone)::date - 21,
         (e.starts_at at time zone e.timezone)::date - 14,
         (((e.starts_at at time zone e.timezone)::date - 21)::timestamp at time zone e.timezone)
    from public.events e where e.id = p_event_id and e.kind = 'retreat';
$function$;

-- 'done', 'needs_confirm' (a covering form, signed before the check
-- opened, not confirmed since) or 'missing' (no form covers the retreat).
create or replace function public.retreat_precheck_state(p_user_id uuid, p_event_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  v_form bigint;
  v_signed timestamptz;
  v_opens timestamptz;
begin
  v_form := public.health_history_covering(p_user_id, p_event_id);
  if v_form is null then
    return 'missing';
  end if;
  select signed_at into v_signed from public.health_histories where id = v_form;
  select opens_at into v_opens from public.retreat_precheck_dates(p_event_id);
  if v_signed >= v_opens or exists (
    select 1 from public.retreat_health_confirmations c
     where c.event_id = p_event_id and c.user_id = p_user_id and c.health_history_id = v_form
  ) then
    return 'done';
  end if;
  return 'needs_confirm';
end $function$;

-- The caller's own check: dates, state, and when their form was signed.
create or replace function public.my_retreat_precheck(p_event_id bigint)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
declare
  d record;
  v_form bigint;
begin
  if auth.uid() is null then
    return null;
  end if;
  select * into d from public.retreat_precheck_dates(p_event_id);
  if not found then
    return null;
  end if;
  v_form := public.health_history_covering(auth.uid(), p_event_id);
  return jsonb_build_object(
    'opens_on', d.opens_on,
    'due_on', d.due_on,
    'state', public.retreat_precheck_state(auth.uid(), p_event_id),
    'form_signed_at', (select signed_at from public.health_histories where id = v_form)
  );
end $function$;

-- "Nothing has changed": confirms the form covering the retreat. Confirmed
-- participants, once the check has opened.
create or replace function public.retreat_confirm_health_form(p_event_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_form bigint;
  v_opens date;
  v_zone text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.retreat_registrations
     where event_id = p_event_id and user_id = v_uid and status = 'confirmed'
  ) then
    raise exception 'You''re not confirmed for this retreat' using errcode = 'P0001';
  end if;
  select d.opens_on, e.timezone into v_opens, v_zone
    from public.retreat_precheck_dates(p_event_id) d, public.events e where e.id = p_event_id;
  if (now() at time zone v_zone)::date < v_opens then
    raise exception 'The pre-retreat check isn''t open yet' using errcode = 'P0001';
  end if;
  v_form := public.health_history_covering(v_uid, p_event_id);
  if v_form is null then
    raise exception 'Your health form doesn''t cover this retreat: please fill in a new one' using errcode = 'P0001';
  end if;
  insert into public.retreat_health_confirmations (event_id, user_id, health_history_id)
  values (p_event_id, v_uid, v_form)
  on conflict (event_id, user_id) do update
    set health_history_id = excluded.health_history_id, confirmed_at = now();
end $function$;

-- The roster's health columns for every registrant: no health content,
-- only whether a form covers the retreat and where the check stands.
create or replace function public.retreat_registration_health(p_event_id bigint)
returns table (user_id uuid, has_form boolean, precheck text)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
#variable_conflict use_column
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  return query
  select r.user_id,
         public.health_history_covering(r.user_id, p_event_id) is not null,
         public.retreat_precheck_state(r.user_id, p_event_id)
    from public.retreat_registrations r
   where r.event_id = p_event_id and r.user_id is not null
     and r.status in ('pending_payment', 'confirmed', 'waitlisted', 'offered');
end $function$;

-- ---- 6. Registrants count as on the event for health history ------------------------------------
create or replace function public.can_view_health_history(p_subject_user_id uuid, p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select public.can_view_event_health_history(p_event_id)
     and (
       exists (
         select 1 from public.rsvps r
          where r.event_id = p_event_id
            and r.user_id = p_subject_user_id
            and r.status in ('confirmed', 'waitlisted', 'offered')
       )
       or exists (
         select 1 from public.retreat_registrations rr
          where rr.event_id = p_event_id
            and rr.user_id = p_subject_user_id
            and rr.status in ('pending_payment', 'confirmed', 'waitlisted', 'offered')
       )
       or exists (
         select 1 from public.volunteer_signups s
           join public.volunteer_opportunities vo on vo.id = s.opportunity_id
          where vo.event_id = p_event_id
            and s.user_id = p_subject_user_id
            and s.status = 'confirmed'
       )
     );
$function$;

create or replace function public.event_health_history_status(p_event_id bigint)
returns table (user_id uuid, required boolean, has_current boolean, checkin_answered boolean)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
#variable_conflict use_column
declare
  v_required boolean;
begin
  if not public.can_manage_event(p_event_id) then
    raise exception 'You don''t manage this event' using errcode = '42501';
  end if;
  select e.requires_health_history into v_required from public.events e where e.id = p_event_id;
  return query
  with people as (
    select r.user_id
      from public.rsvps r
     where r.event_id = p_event_id and r.status in ('confirmed', 'waitlisted', 'offered')
    union
    select rr.user_id
      from public.retreat_registrations rr
     where rr.event_id = p_event_id and rr.user_id is not null
       and rr.status in ('pending_payment', 'confirmed', 'waitlisted', 'offered')
    union
    select s.user_id
      from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id and s.status = 'confirmed'
  )
  select p.user_id,
         coalesce(v_required, false),
         public.health_history_covering(p.user_id, p_event_id) is not null,
         exists (select 1 from public.health_checkin_answers a
                  where a.event_id = p_event_id and a.user_id = p.user_id)
    from people p;
end $function$;

create or replace function public.event_health_markers(p_event_id bigint)
returns table (user_id uuid, needs_review boolean, changed_at_checkin boolean)
language plpgsql
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
begin
  if not public.can_view_event_health_history(p_event_id) then
    raise exception 'You can''t see health information for this event' using errcode = '42501';
  end if;
  insert into public.health_access_log (accessed_by, subject_user_id, event_id, action)
  values (auth.uid(), null, p_event_id, 'roster_view');
  return query
  with people as (
    select r.user_id from public.rsvps r
     where r.event_id = p_event_id and r.status in ('confirmed', 'waitlisted', 'offered')
    union
    select rr.user_id from public.retreat_registrations rr
     where rr.event_id = p_event_id and rr.user_id is not null
       and rr.status in ('pending_payment', 'confirmed', 'waitlisted', 'offered')
    union
    select s.user_id from public.volunteer_signups s
      join public.volunteer_opportunities vo on vo.id = s.opportunity_id
     where vo.event_id = p_event_id and s.status = 'confirmed'
  )
  select p.user_id,
         coalesce((select h.needs_review from public.health_histories h
                    where h.id = public.health_history_covering(p.user_id, p_event_id)), false),
         coalesce((select a.something_changed from public.health_checkin_answers a
                    where a.event_id = p_event_id and a.user_id = p.user_id
                    order by a.recorded_at desc limit 1), false)
    from people p;
end $function$;

-- ---- 7. Keep the RSVP and the registration in step -----------------------------------------------
-- A retreat's confirmed RSVP removed (or moved off confirmed) other than by
-- the functions above cancels the registration.
create or replace function public.rsvps_retreat_sync()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(current_setting('ftgf.retreat_registration', true), '') = 'on' then
    return null;
  end if;
  if old.status = 'confirmed'
     and (tg_op = 'DELETE' or new.status is distinct from 'confirmed')
     and exists (select 1 from public.events e where e.id = old.event_id and e.kind = 'retreat') then
    update public.retreat_registrations
       set status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(),
           cancel_note = coalesce(cancel_note, 'Removed from the roster'), updated_at = now()
     where event_id = old.event_id and user_id = old.user_id and status = 'confirmed';
  end if;
  return null;
end $function$;

drop trigger if exists rsvps_retreat_sync on public.rsvps;
create trigger rsvps_retreat_sync
  after delete or update of status on public.rsvps
  for each row execute function public.rsvps_retreat_sync();

revoke all on function public.rsvps_retreat_sync() from public, anon, authenticated;

-- ---- Function grants ---------------------------------------------------------------------------
revoke all on function public.retreat_free_spots(bigint, bigint) from public, anon, authenticated;
grant execute on function public.retreat_free_spots(bigint, bigint) to service_role;
revoke all on function public.retreat_spots_left(bigint) from public;
grant execute on function public.retreat_spots_left(bigint) to anon, authenticated, service_role;
revoke all on function public.retreat_take_spot(bigint, boolean) from public, anon, authenticated;
grant execute on function public.retreat_take_spot(bigint, boolean) to service_role;
revoke all on function public.retreat_release_spot(bigint, uuid) from public, anon, authenticated;
grant execute on function public.retreat_release_spot(bigint, uuid) to service_role;
revoke all on function public.retreat_registration_blocker(uuid, bigint) from public, anon, authenticated;
grant execute on function public.retreat_registration_blocker(uuid, bigint) to service_role;
revoke all on function public.retreat_expire_offers(timestamptz) from public, anon, authenticated;
grant execute on function public.retreat_expire_offers(timestamptz) to service_role;
revoke all on function public.retreat_precheck_state(uuid, bigint) from public, anon, authenticated;
grant execute on function public.retreat_precheck_state(uuid, bigint) to service_role;

do $$
declare
  f text;
begin
  foreach f in array array[
    'retreat_register(bigint, bigint, text, integer, boolean, text)',
    'retreat_update_registration(bigint, bigint, integer, boolean, text)',
    'retreat_withdraw(bigint)',
    'retreat_waitlist_position(bigint)',
    'retreat_custom_price_lookup(bigint, text)',
    'retreat_start_checkout(bigint)',
    'retreat_admin_offer(bigint)',
    'retreat_admin_return_to_waitlist(bigint)',
    'retreat_admin_cancel(bigint, text)',
    'retreat_admin_set_room_status(bigint, text)',
    'retreat_admin_create_custom_price(bigint, integer, text)',
    'retreat_admin_revoke_custom_price(bigint)',
    'retreat_precheck_dates(bigint)',
    'my_retreat_precheck(bigint)',
    'retreat_confirm_health_form(bigint)',
    'retreat_registration_health(bigint)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
-- Expect: retreat_registrations, retreat_custom_prices,
-- retreat_health_confirmations with SELECT for authenticated only.
--   select table_name, grantee, string_agg(privilege_type, ', ') from information_schema.role_table_grants
--    where table_schema = 'public' and table_name like 'retreat\_%' and grantee in ('anon', 'authenticated')
--    group by 1, 2 order by 1, 2;


-- =============================================================================
-- 2026-11-04 — Retreats, part 3: payments (Stripe), scheduled charges,
--              refunds, cancellation requests
-- =============================================================================
-- Payments run through Stripe Checkout (cards and US bank accounts/ACH).
-- The app talks to Stripe; this records what happened and keeps the
-- registration in step. Every write here is the service role's (server
-- code after its own checks, and the Stripe webhook). Participants read
-- their own payments and schedule; the retreat's managers read everyone's.
--
-- 1. retreat_registrations gains:
--      payment_plan            'full' | 'deposit' | 'installments', set by
--                              the first successful payment
--      stripe_customer_id,     saved for later scheduled charges
--      stripe_payment_method_id
--      payment_processing_at   a bank (ACH) first payment is in flight. The
--                              spot is held (hold_expires_at, up to 14 days)
--                              until it clears or fails, and price, donation
--                              and status can't change meanwhile (trigger)
--      payment_problem(_at)    the roster flag: a failed charge, a failed
--                              bank payment, or money received after
--                              cancelling. Cleared once nothing is failing
--      cancel_requested_at,    the participant asked to cancel. It tells
--      cancel_request_note     the admins; nothing is refunded by itself
--
-- 2. retreat_scheduled_charges: the later payments of a deposit or
--    installment plan, made when the first payment succeeds. The daily job
--    emails a reminder 5 days before, charges the saved payment method on
--    the day, and on failure emails a link to pay and flags the
--    registration. Cancelling a registration cancels what's left.
--
-- 3. retreat_payments: every payment, one row per Stripe PaymentIntent
--    (unique), with its split: cost_cents (toward the retreat's true
--    cost) and donation_cents (anything above it, plus any extra
--    donation). Payments count toward the true cost first. refunded_cents
--    is kept in step with retreat_refunds.
--
-- 4. retreat_refunds: admin refunds (full or partial) with who and why, and
--    refunds made in the Stripe dashboard (picked up from the webhook).
--    Managers read them; participants see refunded_cents on the payment.
--
-- 5. retreat_checkout_sessions and stripe_webhook_events: bookkeeping for
--    the server only (no access for anyone signed in). A checkout session
--    remembers what it was for and the plan's schedule; webhook events are
--    recorded once each so a repeated delivery does nothing.
--
-- 6. Functions (service role): retreat_payment_record (idempotent per
--    PaymentIntent and status: confirms the registration on its first
--    successful payment, even if the retreat filled meanwhile, since they've
--    paid), retreat_refund_record. For participants:
--    retreat_request_cancellation. For managers:
--    retreat_admin_clear_payment_problem.
--
-- A payment's registration and payments can't be deleted (on delete
-- restrict): money records stay.
-- =============================================================================

begin;

-- ---- 1. Registration columns --------------------------------------------------------------------
alter table public.retreat_registrations
  add column if not exists payment_plan text check (payment_plan in ('full', 'deposit', 'installments')),
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_payment_method_id text,
  add column if not exists payment_processing_at timestamptz,
  add column if not exists payment_problem text check (char_length(payment_problem) <= 500),
  add column if not exists payment_problem_at timestamptz,
  add column if not exists cancel_requested_at timestamptz,
  add column if not exists cancel_request_note text check (char_length(cancel_request_note) <= 2000);

-- ---- 2. Scheduled charges -----------------------------------------------------------------------
create table if not exists public.retreat_scheduled_charges (
  id bigserial primary key,
  registration_id bigint not null references public.retreat_registrations(id) on delete restrict,
  event_id bigint not null references public.events(id) on delete restrict,
  user_id uuid references public.profiles(id) on delete set null,
  -- "Payment 2 of 3".
  seq integer not null check (seq >= 2),
  of_count integer not null check (of_count >= seq),
  due_on date not null,
  amount_cents integer not null check (amount_cents > 0),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'processing', 'paid', 'failed', 'cancelled')),
  reminder_sent_at timestamptz,
  attempted_at timestamptz,
  stripe_payment_intent_id text,
  failure_message text check (char_length(failure_message) <= 500),
  failed_email_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists retreat_scheduled_charges_due_idx
  on public.retreat_scheduled_charges (due_on) where status = 'scheduled';
create index if not exists retreat_scheduled_charges_registration_idx
  on public.retreat_scheduled_charges (registration_id);

alter table public.retreat_scheduled_charges enable row level security;
drop policy if exists retreat_scheduled_charges_select on public.retreat_scheduled_charges;
create policy retreat_scheduled_charges_select on public.retreat_scheduled_charges
  for select to authenticated
  using (user_id = auth.uid() or public.can_manage_event(event_id));

revoke all on public.retreat_scheduled_charges from anon;
revoke all on public.retreat_scheduled_charges from authenticated;
grant select on public.retreat_scheduled_charges to authenticated;
grant all on public.retreat_scheduled_charges to service_role;
grant usage, select on sequence public.retreat_scheduled_charges_id_seq to service_role;

-- ---- 3. Payments --------------------------------------------------------------------------------
create table if not exists public.retreat_payments (
  id bigserial primary key,
  registration_id bigint not null references public.retreat_registrations(id) on delete restrict,
  event_id bigint not null references public.events(id) on delete restrict,
  user_id uuid references public.profiles(id) on delete set null,
  scheduled_charge_id bigint references public.retreat_scheduled_charges(id) on delete set null,
  stripe_payment_intent_id text not null unique,
  stripe_checkout_session_id text,
  amount_cents integer not null check (amount_cents > 0),
  cost_cents integer not null check (cost_cents >= 0),
  donation_cents integer not null check (donation_cents >= 0),
  -- 'card', 'us_bank_account', ...
  method text,
  status text not null check (status in ('processing', 'succeeded', 'failed')),
  failure_message text check (char_length(failure_message) <= 500),
  receipt_url text,
  refunded_cents integer not null default 0,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint retreat_payments_split check (cost_cents + donation_cents = amount_cents),
  constraint retreat_payments_refunded check (refunded_cents between 0 and amount_cents)
);
create index if not exists retreat_payments_registration_idx on public.retreat_payments (registration_id);
create index if not exists retreat_payments_event_idx on public.retreat_payments (event_id);

alter table public.retreat_payments enable row level security;
drop policy if exists retreat_payments_select on public.retreat_payments;
create policy retreat_payments_select on public.retreat_payments
  for select to authenticated
  using (user_id = auth.uid() or public.can_manage_event(event_id));

revoke all on public.retreat_payments from anon;
revoke all on public.retreat_payments from authenticated;
grant select on public.retreat_payments to authenticated;
grant all on public.retreat_payments to service_role;
grant usage, select on sequence public.retreat_payments_id_seq to service_role;

-- ---- 4. Refunds ---------------------------------------------------------------------------------
create table if not exists public.retreat_refunds (
  id bigserial primary key,
  payment_id bigint not null references public.retreat_payments(id) on delete restrict,
  registration_id bigint not null references public.retreat_registrations(id) on delete restrict,
  event_id bigint not null references public.events(id) on delete restrict,
  amount_cents integer not null check (amount_cents > 0),
  reason text not null check (btrim(reason) <> '' and char_length(reason) <= 1000),
  -- Null for a refund made in the Stripe dashboard.
  refunded_by uuid references public.profiles(id) on delete set null,
  stripe_refund_id text not null unique,
  status text not null check (status in ('pending', 'requires_action', 'succeeded', 'failed', 'canceled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists retreat_refunds_payment_idx on public.retreat_refunds (payment_id);
create index if not exists retreat_refunds_event_idx on public.retreat_refunds (event_id);

alter table public.retreat_refunds enable row level security;
drop policy if exists retreat_refunds_select on public.retreat_refunds;
create policy retreat_refunds_select on public.retreat_refunds
  for select to authenticated
  using (public.can_manage_event(event_id));

revoke all on public.retreat_refunds from anon;
revoke all on public.retreat_refunds from authenticated;
grant select on public.retreat_refunds to authenticated;
grant all on public.retreat_refunds to service_role;
grant usage, select on sequence public.retreat_refunds_id_seq to service_role;

-- ---- 5. Server-only bookkeeping -----------------------------------------------------------------
create table if not exists public.retreat_checkout_sessions (
  -- Stripe's Checkout Session id.
  id text primary key,
  registration_id bigint not null references public.retreat_registrations(id) on delete cascade,
  -- 'initial' (the first payment, with the plan) or 'charge' (paying one
  -- scheduled charge now: early, or after it failed).
  purpose text not null check (purpose in ('initial', 'charge')),
  scheduled_charge_id bigint references public.retreat_scheduled_charges(id) on delete set null,
  plan text check (plan in ('full', 'deposit', 'installments')),
  amount_cents integer not null check (amount_cents > 0),
  cost_cents integer not null check (cost_cents >= 0),
  donation_cents integer not null check (donation_cents >= 0),
  -- The plan's later charges: [{"due_on": "2027-03-01", "amount_cents": 50000}, ...]
  schedule jsonb not null default '[]'::jsonb,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists retreat_checkout_sessions_registration_idx on public.retreat_checkout_sessions (registration_id);

alter table public.retreat_checkout_sessions enable row level security;
revoke all on public.retreat_checkout_sessions from anon;
revoke all on public.retreat_checkout_sessions from authenticated;
grant all on public.retreat_checkout_sessions to service_role;

create table if not exists public.stripe_webhook_events (
  -- Stripe's event id.
  id text primary key,
  type text not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text
);

alter table public.stripe_webhook_events enable row level security;
revoke all on public.stripe_webhook_events from anon;
revoke all on public.stripe_webhook_events from authenticated;
grant all on public.stripe_webhook_events to service_role;

-- ---- 6. Triggers on registrations ---------------------------------------------------------------
-- While a bank payment is in flight, the amount and status stay put
-- (retreat_payment_record sets ftgf.retreat_payment to settle it).
create or replace function public.retreat_registrations_payment_guard()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if old.payment_processing_at is not null
     and coalesce(current_setting('ftgf.retreat_payment', true), '') <> 'on'
     and (new.price_cents, new.donation_cents, new.price_option_id, new.status)
         is distinct from (old.price_cents, old.donation_cents, old.price_option_id, old.status) then
    raise exception 'A bank payment is still processing. Changes can wait until it clears (usually a few business days).'
      using errcode = 'P0001';
  end if;
  return new;
end $function$;

drop trigger if exists retreat_registrations_payment_guard on public.retreat_registrations;
create trigger retreat_registrations_payment_guard
  before update on public.retreat_registrations
  for each row execute function public.retreat_registrations_payment_guard();

-- Cancelling a registration (any path) cancels its remaining charges.
create or replace function public.retreat_registrations_cancel_charges()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    update public.retreat_scheduled_charges
       set status = 'cancelled', updated_at = now()
     where registration_id = new.id and status in ('scheduled', 'failed');
  end if;
  return null;
end $function$;

drop trigger if exists retreat_registrations_cancel_charges on public.retreat_registrations;
create trigger retreat_registrations_cancel_charges
  after update of status on public.retreat_registrations
  for each row execute function public.retreat_registrations_cancel_charges();

-- ---- 7. Recording payments ----------------------------------------------------------------------
-- Called for each thing Stripe says about a PaymentIntent: 'processing',
-- 'succeeded' or 'failed'. A repeat (same PaymentIntent, same or earlier
-- status) changes nothing and returns changed = false.
create or replace function public.retreat_payment_record(
  p_registration_id bigint,
  p_payment_intent_id text,
  p_status text,
  p_amount_cents integer,
  p_cost_cents integer,
  p_donation_cents integer,
  p_session_id text default null,
  p_scheduled_charge_id bigint default null,
  p_method text default null,
  p_receipt_url text default null,
  p_failure text default null,
  p_customer_id text default null,
  p_payment_method_id text default null,
  p_plan text default null,
  p_schedule jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
  v_pay public.retreat_payments%rowtype;
  v_confirmed boolean := false;
  v_count integer;
  v_failure text := left(nullif(btrim(coalesce(p_failure, '')), ''), 500);
begin
  if p_status not in ('processing', 'succeeded', 'failed') then
    raise exception 'Unknown payment status %', p_status;
  end if;
  select * into r from public.retreat_registrations where id = p_registration_id;
  if not found then
    raise exception 'Registration % not found', p_registration_id;
  end if;
  -- Same lock order as registering: the retreat, then the registration.
  perform 1 from public.events where id = r.event_id for update;
  select * into r from public.retreat_registrations where id = p_registration_id for update;

  select * into v_pay from public.retreat_payments where stripe_payment_intent_id = p_payment_intent_id for update;
  if found and (v_pay.status = p_status
                or v_pay.status = 'succeeded'
                or (v_pay.status = 'failed' and p_status = 'processing')) then
    return jsonb_build_object('changed', false, 'newly_confirmed', false, 'status', v_pay.status,
                              'registration_status', r.status, 'payment_id', v_pay.id);
  end if;

  insert into public.retreat_payments as p (
    registration_id, event_id, user_id, scheduled_charge_id, stripe_payment_intent_id,
    stripe_checkout_session_id, amount_cents, cost_cents, donation_cents, method, status,
    failure_message, receipt_url, paid_at
  ) values (
    r.id, r.event_id, r.user_id, p_scheduled_charge_id, p_payment_intent_id,
    p_session_id, p_amount_cents, p_cost_cents, p_donation_cents, p_method, p_status,
    case when p_status = 'failed' then v_failure end, p_receipt_url,
    case when p_status = 'succeeded' then now() end
  )
  on conflict (stripe_payment_intent_id) do update
    set status = excluded.status,
        failure_message = excluded.failure_message,
        receipt_url = coalesce(excluded.receipt_url, p.receipt_url),
        method = coalesce(excluded.method, p.method),
        paid_at = excluded.paid_at,
        updated_at = now()
  returning * into v_pay;

  perform set_config('ftgf.retreat_payment', 'on', true);

  if p_status = 'processing' then
    if p_scheduled_charge_id is not null then
      update public.retreat_scheduled_charges
         set status = 'processing', stripe_payment_intent_id = p_payment_intent_id, updated_at = now()
       where id = p_scheduled_charge_id and status in ('scheduled', 'processing', 'failed');
    elsif r.status in ('pending_payment', 'offered', 'expired', 'waitlisted') then
      -- Hold the spot while the bank payment clears.
      update public.retreat_registrations
         set status = 'pending_payment', offer_expires_at = null,
             hold_expires_at = now() + interval '14 days', payment_processing_at = now(),
             stripe_customer_id = coalesce(p_customer_id, stripe_customer_id),
             updated_at = now()
       where id = r.id;
    end if;

  elsif p_status = 'succeeded' then
    if p_scheduled_charge_id is not null then
      update public.retreat_scheduled_charges
         set status = 'paid', paid_at = now(), stripe_payment_intent_id = p_payment_intent_id,
             failure_message = null, updated_at = now()
       where id = p_scheduled_charge_id and status <> 'cancelled';
    end if;
    update public.retreat_registrations
       set payment_processing_at = null,
           stripe_customer_id = coalesce(p_customer_id, stripe_customer_id),
           stripe_payment_method_id = coalesce(p_payment_method_id, stripe_payment_method_id),
           payment_plan = coalesce(payment_plan, p_plan),
           updated_at = now()
     where id = r.id;

    if r.status = 'cancelled' then
      update public.retreat_registrations
         set payment_problem = 'Payment received after the registration was cancelled: refund it, or ask them what they''d like',
             payment_problem_at = now()
       where id = r.id;
    else
      if r.status <> 'confirmed' then
        -- They've paid: the spot is theirs even if the retreat filled meanwhile.
        v_confirmed := public.retreat_take_spot(r.id, true);
      end if;
      select count(*) into v_count from public.retreat_scheduled_charges
       where registration_id = r.id and status <> 'cancelled';
      if v_count = 0 and jsonb_array_length(coalesce(p_schedule, '[]'::jsonb)) > 0 then
        insert into public.retreat_scheduled_charges (registration_id, event_id, user_id, seq, of_count, due_on, amount_cents)
        select r.id, r.event_id, r.user_id,
               (e.ord + 1)::int,
               (jsonb_array_length(p_schedule) + 1)::int,
               (e.item->>'due_on')::date,
               (e.item->>'amount_cents')::int
          from jsonb_array_elements(p_schedule) with ordinality as e(item, ord);
      end if;
      -- Nothing failing any more: clear the flag.
      if not exists (select 1 from public.retreat_scheduled_charges
                      where registration_id = r.id and status = 'failed') then
        update public.retreat_registrations
           set payment_problem = null, payment_problem_at = null
         where id = r.id and payment_problem is not null;
      end if;
    end if;

  else -- failed
    if p_scheduled_charge_id is not null then
      update public.retreat_scheduled_charges
         set status = 'failed', failure_message = v_failure,
             stripe_payment_intent_id = p_payment_intent_id, updated_at = now()
       where id = p_scheduled_charge_id and status in ('scheduled', 'processing');
      if r.status <> 'cancelled' then
        update public.retreat_registrations
           set payment_problem = 'A scheduled payment failed', payment_problem_at = now(), updated_at = now()
         where id = r.id;
      end if;
    else
      -- A first payment by bank that didn't clear: the spot isn't held any more.
      update public.retreat_registrations
         set payment_processing_at = null,
             hold_expires_at = case when status = 'pending_payment' then null else hold_expires_at end,
             payment_problem = case when status <> 'cancelled' then 'Their bank payment didn''t go through' else payment_problem end,
             payment_problem_at = case when status <> 'cancelled' then now() else payment_problem_at end,
             updated_at = now()
       where id = r.id;
    end if;
  end if;

  perform set_config('ftgf.retreat_payment', '', true);

  if p_session_id is not null and p_status in ('processing', 'succeeded') then
    update public.retreat_checkout_sessions set completed_at = coalesce(completed_at, now()) where id = p_session_id;
  end if;

  select status into r.status from public.retreat_registrations where id = r.id;
  return jsonb_build_object('changed', true, 'newly_confirmed', v_confirmed, 'status', v_pay.status,
                            'registration_status', r.status, 'payment_id', v_pay.id);
end $function$;

-- A refund, by Stripe's refund id: inserted the first time, its status
-- updated after. Keeps the payment's refunded_cents in step.
create or replace function public.retreat_refund_record(
  p_stripe_refund_id text,
  p_payment_intent_id text,
  p_amount_cents integer,
  p_status text,
  p_reason text default null,
  p_refunded_by uuid default null
)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pay public.retreat_payments%rowtype;
  v_id bigint;
begin
  select * into v_pay from public.retreat_payments where stripe_payment_intent_id = p_payment_intent_id for update;
  if not found then
    return null; -- not a retreat payment
  end if;
  insert into public.retreat_refunds as f (payment_id, registration_id, event_id, amount_cents, reason, refunded_by, stripe_refund_id, status)
  values (v_pay.id, v_pay.registration_id, v_pay.event_id, p_amount_cents,
          coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Refunded in the Stripe dashboard'),
          p_refunded_by, p_stripe_refund_id, p_status)
  on conflict (stripe_refund_id) do update set status = excluded.status, updated_at = now()
  returning id into v_id;

  update public.retreat_payments
     set refunded_cents = least(amount_cents, (
           select coalesce(sum(amount_cents), 0) from public.retreat_refunds
            where payment_id = v_pay.id and status in ('pending', 'requires_action', 'succeeded'))),
         updated_at = now()
   where id = v_pay.id;
  return v_id;
end $function$;

-- ---- 8. Cancellation requests and the problem flag ----------------------------------------------
create or replace function public.retreat_request_cancellation(p_event_id bigint, p_note text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  r public.retreat_registrations%rowtype;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  select * into r from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  if not found or not (r.status = 'confirmed' or r.payment_processing_at is not null) then
    raise exception 'There''s no paid registration to cancel' using errcode = 'P0001';
  end if;
  if r.cancel_requested_at is not null then
    raise exception 'You''ve already asked to cancel. We''ll be in touch.' using errcode = 'P0001';
  end if;
  update public.retreat_registrations
     set cancel_requested_at = now(),
         cancel_request_note = left(nullif(btrim(coalesce(p_note, '')), ''), 2000),
         updated_at = now()
   where id = r.id;
end $function$;

create or replace function public.retreat_admin_clear_payment_problem(p_registration_id bigint)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_event bigint;
begin
  select event_id into v_event from public.retreat_registrations where id = p_registration_id;
  if v_event is null or not public.can_manage_event(v_event) then
    raise exception 'You don''t manage this retreat' using errcode = '42501';
  end if;
  update public.retreat_registrations
     set payment_problem = null, payment_problem_at = null, updated_at = now()
   where id = p_registration_id;
end $function$;

-- ---- 9. Function grants -------------------------------------------------------------------------
revoke all on function public.retreat_registrations_payment_guard() from public, anon, authenticated;
revoke all on function public.retreat_registrations_cancel_charges() from public, anon, authenticated;
revoke all on function public.retreat_payment_record(bigint, text, text, integer, integer, integer, text, bigint, text, text, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.retreat_payment_record(bigint, text, text, integer, integer, integer, text, bigint, text, text, text, text, text, text, jsonb) to service_role;
revoke all on function public.retreat_refund_record(text, text, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.retreat_refund_record(text, text, integer, text, text, uuid) to service_role;

revoke all on function public.retreat_request_cancellation(bigint, text) from public, anon;
grant execute on function public.retreat_request_cancellation(bigint, text) to authenticated, service_role;
revoke all on function public.retreat_admin_clear_payment_problem(bigint) from public, anon;
grant execute on function public.retreat_admin_clear_payment_problem(bigint) to authenticated, service_role;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
-- Expect SELECT for authenticated on retreat_payments, retreat_refunds and
-- retreat_scheduled_charges, and nothing on retreat_checkout_sessions or
-- stripe_webhook_events; nothing at all for anon:
--   select table_name, grantee, string_agg(privilege_type, ', ') from information_schema.role_table_grants
--    where table_schema = 'public'
--      and table_name in ('retreat_payments', 'retreat_refunds', 'retreat_scheduled_charges',
--                         'retreat_checkout_sessions', 'stripe_webhook_events')
--      and grantee in ('anon', 'authenticated')
--    group by 1, 2 order by 1, 2;


-- =============================================================================
-- 2026-11-30 — Event photos: a cover photo per event, shown as a tile on the
--              public events list (and its WordPress embed)
-- =============================================================================
-- 1. events.photo_path: where the event's photo sits in the event-photos
--    bucket ("<event id>/<random>.jpg"), or null for no photo. Several
--    events of a series can share one file. anon gets SELECT on this one
--    column, added to its existing column-level grant (the 2026-09-23
--    "Public event pages" entry), so the public list and the embed can show
--    it. Signed-in users already have table-wide access; managers set it
--    through the existing events_update_managed / admin policies.
--
-- 2. Bucket event-photos: PUBLIC, because the photos are meant for the
--    public pages and an embed on another site (a plain URL, no signing).
--    Images only, up to 10 MB (the upload panel shrinks photos to ~1600px
--    JPEG first, so real uploads are a few hundred KB).
--
-- 3. Storage policies: someone who manages an event (can_manage_event:
--    admins, the chapter's leads, the event's lead) can add files under
--    that event's folder, and read/delete them there. Replacing or removing
--    a photo deletes the old file on the server with the service role, so
--    nobody else needs a delete. Anyone can view a file by its public URL;
--    no one but managers can list the bucket.
--
-- No new tables, so no new table grants. Safe to re-run.

begin;

-- ---- 1. Column -------------------------------------------------------------
alter table public.events add column if not exists photo_path text;

grant select (photo_path) on public.events to anon;

-- ---- 2. Bucket -------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'event-photos',
  'event-photos',
  true,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---- 3. Storage policies ---------------------------------------------------
-- The folder must be an event id; a non-numeric folder is refused before
-- the cast is tried.
create or replace function public.can_manage_event_photo_path(p_name text)
returns boolean
language sql
stable
set search_path to 'public'
as $function$
  select case
    when (storage.foldername(p_name))[1] ~ '^[0-9]{1,18}$'
      then public.can_manage_event(((storage.foldername(p_name))[1])::bigint)
    else false
  end;
$function$;

revoke all on function public.can_manage_event_photo_path(text) from public, anon;
grant execute on function public.can_manage_event_photo_path(text) to authenticated, service_role;

drop policy if exists event_photos_manager_insert on storage.objects;
create policy event_photos_manager_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'event-photos' and public.can_manage_event_photo_path(name));

drop policy if exists event_photos_manager_select on storage.objects;
create policy event_photos_manager_select on storage.objects
  for select to authenticated
  using (bucket_id = 'event-photos' and public.can_manage_event_photo_path(name));

drop policy if exists event_photos_manager_delete on storage.objects;
create policy event_photos_manager_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'event-photos' and public.can_manage_event_photo_path(name));

commit;

-- ---- Check it (read-only) --------------------------------------------------
-- Expect true, then a row for the bucket:
--   select has_column_privilege('anon', 'public.events', 'photo_path', 'select');
--   select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'event-photos';

-- =============================================================================
-- 2026-12-01 — Retreats, part 3: registering again after a cancelled paid
--              registration starts a new payment round
-- =============================================================================
-- A cancelled (or withdrawn, or expired-offer) registration that registers
-- again reuses its row (one per person per retreat). Before this, the
-- earlier registration's payments and scheduled charges still counted: the
-- first payment of the new registration was refused as "already paid", and
-- a paid earlier charge stopped the new plan's charges being created.
--
-- 1. payment_round on retreat_registrations, retreat_payments,
--    retreat_scheduled_charges and retreat_checkout_sessions (all 1 for
--    what's there now). Registering again adds one, and clears the payment
--    plan, saved payment method, problem flag and cancellation request.
-- 2. A checkout session takes its registration's round when it's created
--    (trigger). Scheduled charges are created with the current round.
-- 3. retreat_payment_record records each payment in its own round (its
--    checkout's or its charge's). A payment for an earlier round (a checkout
--    or bank payment that lands after they cancelled and registered again)
--    is recorded and flagged for the admin, and doesn't confirm, hold or
--    change the current registration.
-- Earlier rounds' payments stay on record, on the admin page, refundable.
--
-- Safe to re-run. One transaction.

begin;

alter table public.retreat_registrations add column if not exists payment_round integer not null default 1;
alter table public.retreat_payments add column if not exists payment_round integer not null default 1;
alter table public.retreat_scheduled_charges add column if not exists payment_round integer not null default 1;
alter table public.retreat_checkout_sessions add column if not exists payment_round integer not null default 1;

create index if not exists retreat_payments_round_idx on public.retreat_payments (registration_id, payment_round);
create index if not exists retreat_scheduled_charges_round_idx on public.retreat_scheduled_charges (registration_id, payment_round);

create or replace function public.retreat_checkout_sessions_round()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  select payment_round into new.payment_round from public.retreat_registrations where id = new.registration_id;
  return new;
end $function$;

drop trigger if exists retreat_checkout_sessions_round on public.retreat_checkout_sessions;
create trigger retreat_checkout_sessions_round
  before insert on public.retreat_checkout_sessions
  for each row execute function public.retreat_checkout_sessions_round();

revoke all on function public.retreat_checkout_sessions_round() from public, anon, authenticated;

create or replace function public.retreat_register(
  p_event_id bigint,
  p_price_option_id bigint,
  p_custom_token text,
  p_donation_cents integer,
  p_room_request boolean,
  p_room_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_blocker text;
  v_existing public.retreat_registrations%rowtype;
  v_custom public.retreat_custom_prices%rowtype;
  v_option public.retreat_price_options%rowtype;
  v_label text;
  v_price integer;
  v_true_cost integer;
  v_free integer;
  v_status text;
  v_id bigint;
  v_reason text := nullif(btrim(coalesce(p_room_reason, '')), '');
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  perform 1 from public.events where id = p_event_id for update;

  select * into v_existing from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  if found and v_existing.status in ('pending_payment', 'confirmed', 'waitlisted', 'offered') then
    raise exception 'You''re already registered for this retreat' using errcode = 'P0001';
  end if;

  v_blocker := public.retreat_registration_blocker(v_uid, p_event_id);
  if v_blocker is not null then
    raise exception '%', case v_blocker
      when 'unavailable' then 'Registration isn''t open for this retreat'
      when 'waiver_unsigned' then 'Please sign the waiver first'
      when 'registration_incomplete' then 'Please finish the registration questions first'
      when 'health_form_missing' then 'Please complete your health form first'
      when 'is_volunteer' then 'You''re volunteering at this retreat, so you can''t also register as a participant'
    end using errcode = 'P0001', hint = v_blocker;
  end if;

  if nullif(btrim(coalesce(p_custom_token, '')), '') is not null then
    select * into v_custom from public.retreat_custom_prices
     where token = btrim(p_custom_token) and event_id = p_event_id for update;
    if not found or v_custom.revoked_at is not null then
      raise exception 'That price link isn''t valid any more' using errcode = 'P0001';
    end if;
    if v_custom.used_by_registration_id is not null
       and v_custom.used_by_registration_id is distinct from v_existing.id then
      raise exception 'That price link has already been used' using errcode = 'P0001';
    end if;
    v_label := 'Custom price';
    v_price := v_custom.amount_cents;
  else
    select * into v_option from public.retreat_price_options
     where id = p_price_option_id and event_id = p_event_id;
    if not found then
      raise exception 'Choose a price option' using errcode = 'P0001';
    end if;
    v_label := v_option.label;
    v_price := v_option.amount_cents;
  end if;
  select amount_cents into v_true_cost from public.retreat_price_options
   where event_id = p_event_id and is_true_cost;

  if coalesce(p_donation_cents, 0) < 0 or coalesce(p_donation_cents, 0) > 10000000 then
    raise exception 'The donation isn''t a valid amount' using errcode = 'P0001';
  end if;
  if coalesce(p_room_request, false) and v_reason is null then
    raise exception 'Tell us why you need your own room' using errcode = 'P0001';
  end if;

  v_free := public.retreat_free_spots(p_event_id);
  v_status := case
    when v_free is not null and v_free <= 0 then 'waitlisted'
    else 'pending_payment' end;

  insert into public.retreat_registrations as rr (
    event_id, user_id, status, price_option_id, custom_price_id, price_label, price_cents,
    true_cost_cents, donation_cents, room_request, room_request_reason, room_request_status,
    registered_at, joined_waitlist_at
  ) values (
    p_event_id, v_uid, v_status, v_option.id, v_custom.id, v_label, v_price,
    v_true_cost, coalesce(p_donation_cents, 0), coalesce(p_room_request, false),
    case when coalesce(p_room_request, false) then v_reason end,
    case when coalesce(p_room_request, false) then 'pending' end,
    now(), case when v_status = 'waitlisted' then now() end
  )
  on conflict (event_id, user_id) do update set
    status = excluded.status, price_option_id = excluded.price_option_id,
    custom_price_id = excluded.custom_price_id, price_label = excluded.price_label,
    price_cents = excluded.price_cents, true_cost_cents = excluded.true_cost_cents,
    donation_cents = excluded.donation_cents, room_request = excluded.room_request,
    room_request_reason = excluded.room_request_reason,
    room_request_status = excluded.room_request_status,
    room_decided_by = null, room_decided_at = null,
    registered_at = excluded.registered_at, joined_waitlist_at = excluded.joined_waitlist_at,
    offered_at = null, offer_expires_at = null, offered_by = null, hold_expires_at = null,
    confirmed_at = null, cancelled_at = null, cancelled_by = null, cancel_note = null,
    precheck_opened_email_at = null, precheck_reminded_on = null,
    precheck_due_tomorrow_email_at = null, precheck_overdue_email_at = null,
    -- Registering again (after cancelling, withdrawing or an expired offer)
    -- starts a new round: the earlier round's payments stay on record but
    -- don't count toward this one.
    payment_round = rr.payment_round + 1,
    payment_plan = null, stripe_payment_method_id = null, payment_processing_at = null,
    payment_problem = null, payment_problem_at = null,
    cancel_requested_at = null, cancel_request_note = null,
    updated_at = now()
  returning rr.id into v_id;

  if v_custom.id is not null then
    update public.retreat_custom_prices
       set used_by_registration_id = v_id, used_at = coalesce(used_at, now())
     where id = v_custom.id;
  end if;

  -- Nothing owed: the spot is theirs now.
  if v_status = 'pending_payment' and v_price + coalesce(p_donation_cents, 0) = 0 then
    if public.retreat_take_spot(v_id) then
      v_status := 'confirmed';
    else
      update public.retreat_registrations
         set status = 'waitlisted', joined_waitlist_at = now(), updated_at = now()
       where id = v_id;
      v_status := 'waitlisted';
    end if;
  end if;

  return jsonb_build_object('status', v_status, 'registration_id', v_id);
end $function$;

create or replace function public.retreat_payment_record(
  p_registration_id bigint,
  p_payment_intent_id text,
  p_status text,
  p_amount_cents integer,
  p_cost_cents integer,
  p_donation_cents integer,
  p_session_id text default null,
  p_scheduled_charge_id bigint default null,
  p_method text default null,
  p_receipt_url text default null,
  p_failure text default null,
  p_customer_id text default null,
  p_payment_method_id text default null,
  p_plan text default null,
  p_schedule jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  r public.retreat_registrations%rowtype;
  v_pay public.retreat_payments%rowtype;
  v_confirmed boolean := false;
  v_count integer;
  v_round integer;
  v_stale boolean;
  v_failure text := left(nullif(btrim(coalesce(p_failure, '')), ''), 500);
begin
  if p_status not in ('processing', 'succeeded', 'failed') then
    raise exception 'Unknown payment status %', p_status;
  end if;
  select * into r from public.retreat_registrations where id = p_registration_id;
  if not found then
    raise exception 'Registration % not found', p_registration_id;
  end if;
  -- Same lock order as registering: the retreat, then the registration.
  perform 1 from public.events where id = r.event_id for update;
  select * into r from public.retreat_registrations where id = p_registration_id for update;

  -- The round this payment belongs to: its checkout's or its charge's, else
  -- the current one. A payment from an earlier round (they cancelled and
  -- registered again meanwhile) is recorded, but doesn't count toward or
  -- change the current registration.
  v_round := coalesce(
    (select s.payment_round from public.retreat_checkout_sessions s where s.id = p_session_id),
    (select c.payment_round from public.retreat_scheduled_charges c where c.id = p_scheduled_charge_id),
    r.payment_round);
  v_stale := v_round <> r.payment_round;

  select * into v_pay from public.retreat_payments where stripe_payment_intent_id = p_payment_intent_id for update;
  if found and (v_pay.status = p_status
                or v_pay.status = 'succeeded'
                or (v_pay.status = 'failed' and p_status = 'processing')) then
    return jsonb_build_object('changed', false, 'newly_confirmed', false, 'status', v_pay.status,
                              'registration_status', r.status, 'payment_id', v_pay.id);
  end if;

  insert into public.retreat_payments as p (
    registration_id, event_id, user_id, scheduled_charge_id, stripe_payment_intent_id,
    stripe_checkout_session_id, amount_cents, cost_cents, donation_cents, method, status,
    failure_message, receipt_url, paid_at, payment_round
  ) values (
    r.id, r.event_id, r.user_id, p_scheduled_charge_id, p_payment_intent_id,
    p_session_id, p_amount_cents, p_cost_cents, p_donation_cents, p_method, p_status,
    case when p_status = 'failed' then v_failure end, p_receipt_url,
    case when p_status = 'succeeded' then now() end, v_round
  )
  on conflict (stripe_payment_intent_id) do update
    set status = excluded.status,
        failure_message = excluded.failure_message,
        receipt_url = coalesce(excluded.receipt_url, p.receipt_url),
        method = coalesce(excluded.method, p.method),
        paid_at = excluded.paid_at,
        updated_at = now()
  returning * into v_pay;

  perform set_config('ftgf.retreat_payment', 'on', true);

  if p_status = 'processing' then
    if p_scheduled_charge_id is not null then
      update public.retreat_scheduled_charges
         set status = 'processing', stripe_payment_intent_id = p_payment_intent_id, updated_at = now()
       where id = p_scheduled_charge_id and status in ('scheduled', 'processing', 'failed');
    elsif not v_stale and r.status in ('pending_payment', 'offered', 'expired', 'waitlisted') then
      -- Hold the spot while the bank payment clears.
      update public.retreat_registrations
         set status = 'pending_payment', offer_expires_at = null,
             hold_expires_at = now() + interval '14 days', payment_processing_at = now(),
             stripe_customer_id = coalesce(p_customer_id, stripe_customer_id),
             updated_at = now()
       where id = r.id;
    end if;

  elsif p_status = 'succeeded' then
    if p_scheduled_charge_id is not null then
      update public.retreat_scheduled_charges
         set status = 'paid', paid_at = now(), stripe_payment_intent_id = p_payment_intent_id,
             failure_message = null, updated_at = now()
       where id = p_scheduled_charge_id and status <> 'cancelled';
    end if;
    if not v_stale then
      update public.retreat_registrations
         set payment_processing_at = null,
             stripe_customer_id = coalesce(p_customer_id, stripe_customer_id),
             stripe_payment_method_id = coalesce(p_payment_method_id, stripe_payment_method_id),
             payment_plan = coalesce(payment_plan, p_plan),
             updated_at = now()
       where id = r.id;
    end if;

    if r.status = 'cancelled' or v_stale then
      update public.retreat_registrations
         set payment_problem = case when v_stale
               then 'Payment received for an earlier registration that was cancelled: refund it, or ask them what they''d like'
               else 'Payment received after the registration was cancelled: refund it, or ask them what they''d like' end,
             payment_problem_at = now()
       where id = r.id;
    else
      if r.status <> 'confirmed' then
        -- They've paid: the spot is theirs even if the retreat filled meanwhile.
        v_confirmed := public.retreat_take_spot(r.id, true);
      end if;
      select count(*) into v_count from public.retreat_scheduled_charges
       where registration_id = r.id and payment_round = r.payment_round and status <> 'cancelled';
      if v_count = 0 and jsonb_array_length(coalesce(p_schedule, '[]'::jsonb)) > 0 then
        insert into public.retreat_scheduled_charges (registration_id, event_id, user_id, seq, of_count, due_on, amount_cents, payment_round)
        select r.id, r.event_id, r.user_id,
               (e.ord + 1)::int,
               (jsonb_array_length(p_schedule) + 1)::int,
               (e.item->>'due_on')::date,
               (e.item->>'amount_cents')::int,
               r.payment_round
          from jsonb_array_elements(p_schedule) with ordinality as e(item, ord);
      end if;
      -- Nothing failing any more: clear the flag.
      if not exists (select 1 from public.retreat_scheduled_charges
                      where registration_id = r.id and payment_round = r.payment_round and status = 'failed') then
        update public.retreat_registrations
           set payment_problem = null, payment_problem_at = null
         where id = r.id and payment_problem is not null;
      end if;
    end if;

  else -- failed
    if p_scheduled_charge_id is not null then
      update public.retreat_scheduled_charges
         set status = 'failed', failure_message = v_failure,
             stripe_payment_intent_id = p_payment_intent_id, updated_at = now()
       where id = p_scheduled_charge_id and status in ('scheduled', 'processing');
      if r.status <> 'cancelled' and not v_stale then
        update public.retreat_registrations
           set payment_problem = 'A scheduled payment failed', payment_problem_at = now(), updated_at = now()
         where id = r.id;
      end if;
    elsif not v_stale then
      -- A first payment by bank that didn't clear: the spot isn't held any more.
      update public.retreat_registrations
         set payment_processing_at = null,
             hold_expires_at = case when status = 'pending_payment' then null else hold_expires_at end,
             payment_problem = case when status <> 'cancelled' then 'Their bank payment didn''t go through' else payment_problem end,
             payment_problem_at = case when status <> 'cancelled' then now() else payment_problem_at end,
             updated_at = now()
       where id = r.id;
    end if;
  end if;

  perform set_config('ftgf.retreat_payment', '', true);

  if p_session_id is not null and p_status in ('processing', 'succeeded') then
    update public.retreat_checkout_sessions set completed_at = coalesce(completed_at, now()) where id = p_session_id;
  end if;

  select status into r.status from public.retreat_registrations where id = r.id;
  return jsonb_build_object('changed', true, 'newly_confirmed', v_confirmed, 'status', v_pay.status,
                            'registration_status', r.status, 'payment_id', v_pay.id);
end $function$;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
-- Expect 4 rows, all payment_round integer not null default 1:
--   select table_name, data_type, is_nullable, column_default from information_schema.columns
--    where table_schema = 'public' and column_name = 'payment_round' order by 1;

-- =============================================================================
-- 2026-12-02 — Retreats: one combined waiver from 2027, saved retreat
--              locations, public place and post-retreat group, health form
--              questions split, registering only counts once paid
-- =============================================================================
-- 1. Waivers: from 2027 there is one waiver per state per year for
--    participants and volunteers alike (the 'participant' audience row is
--    that waiver). has_signed_active_waiver ignores the audience for 2027 on,
--    so one signature covers every role at that state's events that year.
--    2026 and earlier keep their separate participant and volunteer waivers.
-- 2. retreat_locations: saved lodging and fishing (water) locations, to fill
--    in a new retreat from. Admins only (only admins build retreats).
-- 3. retreat_details: the lodging and fishing locations as a full address
--    (street, city, state, ZIP). The old one-line addresses stay, shown
--    until the new fields are filled in.
-- 4. retreat_sessions.show_publicly: the session's title, date and time (never
--    its link) are on the retreat's public page. Meant for the post-retreat
--    group.
-- 5. retreat_public_info(event_id): what anyone can see of a published
--    retreat beyond the events row: the lodging and fishing location's name
--    and town (no street address, no map pin), and the public sessions.
-- 6. health_histories: the EpiPen and the rescue inhaler are separate
--    questions, and allergies start with a yes/no. The old combined columns
--    are still filled in (derived), so older code and older forms read the
--    same.
-- 7. retreat_register: an unfinished registration (never paid, nothing
--    clearing) doesn't block registering again. The app no longer treats it
--    as a registration at all.
--
-- New table retreat_locations follows the grant rules in CLAUDE.md.
-- Safe to re-run. One transaction.

begin;

-- ---- 1. Combined waiver from 2027 ------------------------------------------------------------
create or replace function public.has_signed_active_waiver(
  p_user_id uuid,
  p_state text,
  p_year int,
  p_audience text
)
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $function$
  select exists (
    select 1
      from public.waiver_signatures s
     where s.user_id = p_user_id
       and s.waiver_id = (
         select w.id from public.waivers w
          where w.state = p_state and w.year = p_year and w.is_active
            -- From 2027 one waiver covers participants and volunteers.
            and w.audience = case when p_year >= 2027 then 'participant' else p_audience end
          order by w.version desc
          limit 1
       )
  );
$function$;

-- ---- 2. Saved retreat locations ---------------------------------------------------------------
create table if not exists public.retreat_locations (
  id bigserial primary key,
  kind text not null check (kind in ('lodging', 'fishing')),
  name text not null check (btrim(name) <> '' and char_length(name) <= 200),
  street_address text check (char_length(street_address) <= 300),
  city text check (char_length(city) <= 100),
  state text check (state is null or state ~ '^[A-Z]{2}$'),
  postal_code text check (char_length(postal_code) <= 20),
  latitude numeric(9, 6) check (latitude between -90 and 90),
  longitude numeric(9, 6) check (longitude between -180 and 180),
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint retreat_locations_coordinates check ((latitude is null) = (longitude is null))
);

create unique index if not exists retreat_locations_kind_name_key
  on public.retreat_locations (kind, lower(btrim(name)));

alter table public.retreat_locations enable row level security;

drop policy if exists retreat_locations_select on public.retreat_locations;
create policy retreat_locations_select on public.retreat_locations
  for select to authenticated using (public.is_admin());
drop policy if exists retreat_locations_insert on public.retreat_locations;
create policy retreat_locations_insert on public.retreat_locations
  for insert to authenticated with check (public.is_admin());
drop policy if exists retreat_locations_update on public.retreat_locations;
create policy retreat_locations_update on public.retreat_locations
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists retreat_locations_delete on public.retreat_locations;
create policy retreat_locations_delete on public.retreat_locations
  for delete to authenticated using (public.is_admin());

revoke all on public.retreat_locations from anon;
grant select, insert, update, delete on public.retreat_locations to authenticated;
grant usage, select on sequence public.retreat_locations_id_seq to authenticated;
grant all on public.retreat_locations to service_role;
grant usage, select on sequence public.retreat_locations_id_seq to service_role;

-- ---- 3. Full addresses on the retreat ---------------------------------------------------------
alter table public.retreat_details
  add column if not exists lodging_street text check (char_length(lodging_street) <= 300),
  add column if not exists lodging_city text check (char_length(lodging_city) <= 100),
  add column if not exists lodging_state text check (lodging_state is null or lodging_state ~ '^[A-Z]{2}$'),
  add column if not exists lodging_postal_code text check (char_length(lodging_postal_code) <= 20),
  add column if not exists fishing_street text check (char_length(fishing_street) <= 300),
  add column if not exists fishing_city text check (char_length(fishing_city) <= 100),
  add column if not exists fishing_state text check (fishing_state is null or fishing_state ~ '^[A-Z]{2}$'),
  add column if not exists fishing_postal_code text check (char_length(fishing_postal_code) <= 20);

-- A street address and a map pin can now go together (the pin for the exact
-- spot on the water, the town for the public page).
alter table public.retreat_details drop constraint if exists retreat_details_fishing_place;

-- ---- 4. Sessions shown on the public page ------------------------------------------------------
alter table public.retreat_sessions
  add column if not exists show_publicly boolean not null default false;

-- ---- 5. What anyone can see of a published retreat ----------------------------------------------
create or replace function public.retreat_public_info(p_event_id bigint)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $function$
  select jsonb_build_object(
    'lodging_name', d.lodging_name,
    'lodging_city', d.lodging_city,
    'lodging_state', d.lodging_state,
    'fishing_name', d.fishing_name,
    'fishing_city', d.fishing_city,
    'fishing_state', d.fishing_state,
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object('title', s.title, 'starts_at', s.starts_at, 'ends_at', s.ends_at)
                       order by s.starts_at)
        from public.retreat_sessions s
       where s.event_id = e.id and s.show_publicly
    ), '[]'::jsonb)
  )
    from public.events e
    left join public.retreat_details d on d.event_id = e.id
   where e.id = p_event_id and e.kind = 'retreat'
     and (coalesce(e.is_published, false) or public.can_manage_event(e.id));
$function$;

revoke all on function public.retreat_public_info(bigint) from public;
grant execute on function public.retreat_public_info(bigint) to anon, authenticated, service_role;

-- ---- 6. Health form: EpiPen and inhaler apart, allergies yes/no ----------------------------------
alter table public.health_histories
  add column if not exists carries_epipen boolean,
  add column if not exists will_bring_epipen boolean,
  add column if not exists carries_inhaler boolean,
  add column if not exists will_bring_inhaler boolean,
  add column if not exists has_medical_allergies boolean;

alter table public.health_histories drop constraint if exists health_histories_epipen_split_answered;
alter table public.health_histories add constraint health_histories_epipen_split_answered check (
  (not coalesce(carries_epipen, false) or will_bring_epipen is not null)
  and (not coalesce(carries_inhaler, false) or will_bring_inhaler is not null)
) not valid;
alter table public.health_histories validate constraint health_histories_epipen_split_answered;

-- ---- 7. Registering again over an unfinished registration --------------------------------------
create or replace function public.retreat_register(
  p_event_id bigint,
  p_price_option_id bigint,
  p_custom_token text,
  p_donation_cents integer,
  p_room_request boolean,
  p_room_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_blocker text;
  v_existing public.retreat_registrations%rowtype;
  v_custom public.retreat_custom_prices%rowtype;
  v_option public.retreat_price_options%rowtype;
  v_label text;
  v_price integer;
  v_true_cost integer;
  v_free integer;
  v_status text;
  v_id bigint;
  v_reason text := nullif(btrim(coalesce(p_room_reason, '')), '');
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  perform 1 from public.events where id = p_event_id for update;

  select * into v_existing from public.retreat_registrations
   where event_id = p_event_id and user_id = v_uid for update;
  -- An unfinished registration (never paid, nothing clearing) isn't one:
  -- registering again just starts over.
  if found and (v_existing.status in ('confirmed', 'waitlisted', 'offered')
                or (v_existing.status = 'pending_payment'
                    and (v_existing.payment_processing_at is not null
                         or exists (select 1 from public.retreat_payments p
                                     where p.registration_id = v_existing.id
                                       and p.payment_round = v_existing.payment_round
                                       and p.status in ('succeeded', 'processing'))))) then
    raise exception 'You''re already registered for this retreat' using errcode = 'P0001';
  end if;

  v_blocker := public.retreat_registration_blocker(v_uid, p_event_id);
  if v_blocker is not null then
    raise exception '%', case v_blocker
      when 'unavailable' then 'Registration isn''t open for this retreat'
      when 'waiver_unsigned' then 'Please sign the waiver first'
      when 'registration_incomplete' then 'Please finish the registration questions first'
      when 'health_form_missing' then 'Please complete your health form first'
      when 'is_volunteer' then 'You''re volunteering at this retreat, so you can''t also register as a participant'
    end using errcode = 'P0001', hint = v_blocker;
  end if;

  if nullif(btrim(coalesce(p_custom_token, '')), '') is not null then
    select * into v_custom from public.retreat_custom_prices
     where token = btrim(p_custom_token) and event_id = p_event_id for update;
    if not found or v_custom.revoked_at is not null then
      raise exception 'That price link isn''t valid any more' using errcode = 'P0001';
    end if;
    if v_custom.used_by_registration_id is not null
       and v_custom.used_by_registration_id is distinct from v_existing.id then
      raise exception 'That price link has already been used' using errcode = 'P0001';
    end if;
    v_label := 'Custom price';
    v_price := v_custom.amount_cents;
  else
    select * into v_option from public.retreat_price_options
     where id = p_price_option_id and event_id = p_event_id;
    if not found then
      raise exception 'Choose a price option' using errcode = 'P0001';
    end if;
    v_label := v_option.label;
    v_price := v_option.amount_cents;
  end if;
  select amount_cents into v_true_cost from public.retreat_price_options
   where event_id = p_event_id and is_true_cost;

  if coalesce(p_donation_cents, 0) < 0 or coalesce(p_donation_cents, 0) > 10000000 then
    raise exception 'The donation isn''t a valid amount' using errcode = 'P0001';
  end if;
  if coalesce(p_room_request, false) and v_reason is null then
    raise exception 'Tell us why you need your own room' using errcode = 'P0001';
  end if;

  v_free := public.retreat_free_spots(p_event_id);
  v_status := case
    when v_free is not null and v_free <= 0 then 'waitlisted'
    else 'pending_payment' end;

  insert into public.retreat_registrations as rr (
    event_id, user_id, status, price_option_id, custom_price_id, price_label, price_cents,
    true_cost_cents, donation_cents, room_request, room_request_reason, room_request_status,
    registered_at, joined_waitlist_at
  ) values (
    p_event_id, v_uid, v_status, v_option.id, v_custom.id, v_label, v_price,
    v_true_cost, coalesce(p_donation_cents, 0), coalesce(p_room_request, false),
    case when coalesce(p_room_request, false) then v_reason end,
    case when coalesce(p_room_request, false) then 'pending' end,
    now(), case when v_status = 'waitlisted' then now() end
  )
  on conflict (event_id, user_id) do update set
    status = excluded.status, price_option_id = excluded.price_option_id,
    custom_price_id = excluded.custom_price_id, price_label = excluded.price_label,
    price_cents = excluded.price_cents, true_cost_cents = excluded.true_cost_cents,
    donation_cents = excluded.donation_cents, room_request = excluded.room_request,
    room_request_reason = excluded.room_request_reason,
    room_request_status = excluded.room_request_status,
    room_decided_by = null, room_decided_at = null,
    registered_at = excluded.registered_at, joined_waitlist_at = excluded.joined_waitlist_at,
    offered_at = null, offer_expires_at = null, offered_by = null, hold_expires_at = null,
    confirmed_at = null, cancelled_at = null, cancelled_by = null, cancel_note = null,
    precheck_opened_email_at = null, precheck_reminded_on = null,
    precheck_due_tomorrow_email_at = null, precheck_overdue_email_at = null,
    -- Registering again (after cancelling, withdrawing or an expired offer)
    -- starts a new round: the earlier round's payments stay on record but
    -- don't count toward this one.
    payment_round = rr.payment_round + 1,
    payment_plan = null, stripe_payment_method_id = null, payment_processing_at = null,
    payment_problem = null, payment_problem_at = null,
    cancel_requested_at = null, cancel_request_note = null,
    updated_at = now()
  returning rr.id into v_id;

  if v_custom.id is not null then
    update public.retreat_custom_prices
       set used_by_registration_id = v_id, used_at = coalesce(used_at, now())
     where id = v_custom.id;
  end if;

  -- Nothing owed: the spot is theirs now.
  if v_status = 'pending_payment' and v_price + coalesce(p_donation_cents, 0) = 0 then
    if public.retreat_take_spot(v_id) then
      v_status := 'confirmed';
    else
      update public.retreat_registrations
         set status = 'waitlisted', joined_waitlist_at = now(), updated_at = now()
       where id = v_id;
      v_status := 'waitlisted';
    end if;
  end if;

  return jsonb_build_object('status', v_status, 'registration_id', v_id);
end $function$;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
-- Expect SELECT, INSERT, UPDATE, DELETE for authenticated and nothing for anon:
--   select grantee, string_agg(privilege_type, ', ' order by privilege_type) from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'retreat_locations' and grantee in ('anon', 'authenticated')
--    group by 1;

-- =============================================================================
-- 2026-12-02 — A retreat with registrations or payments can't be deleted
-- =============================================================================
-- event_has_registrations counted only RSVPs and volunteer signups, so
-- "Delete event" let a retreat go with its registrations cascading away (or
-- failed on the payment records' foreign keys). Now it counts a retreat's
-- registrations too, the same rule as everything else: cancel it instead.
-- An unfinished registration (started, never paid, nothing clearing) isn't
-- one, and doesn't stop a delete, but any payment record at all does.

create or replace function public.event_has_registrations(p_event_id bigint)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select exists (select 1 from public.rsvps r where r.event_id = p_event_id)
      or exists (
           select 1 from public.volunteer_signups s
             join public.volunteer_opportunities vo on vo.id = s.opportunity_id
            where vo.event_id = p_event_id
         )
      or exists (
           select 1 from public.retreat_registrations rr
            where rr.event_id = p_event_id
              and (rr.status <> 'pending_payment' or rr.payment_processing_at is not null)
         )
      or exists (select 1 from public.retreat_payments rp where rp.event_id = p_event_id)
      or exists (select 1 from public.retreat_scheduled_charges sc where sc.event_id = p_event_id);
$function$;

revoke all on function public.event_has_registrations(bigint) from public, anon, authenticated;
grant execute on function public.event_has_registrations(bigint) to service_role;

-- =============================================================================
-- 2026-12-02 — Retreat communications, part 1: roles, templates, per-retreat copies
-- =============================================================================
-- The emails and texts that go out before and after a retreat, on a schedule.
-- Part 1 is where they're written and planned; nothing is sent automatically
-- yet (part 2 adds the scheduler).
--
-- 1. Roles. Volunteer Coach is added as a retreat leadership role, and
--    "Lead Fly Fishing Instructor" becomes "Lead Fishing Instructor" (the key,
--    lead_fly_fishing_instructor, stays: code and other functions use it).
--
-- 2. retreat_comm_templates: the library. One row per communication that
--    every retreat gets: who it's to (audiences and/or individual roles, in
--    any combination), an optional condition (only people whose pre-check
--    isn't done, or who still owe money), when (N days before/after the
--    start, end, balance due date or each person's registration, at a local
--    clock time), an optional repeat, whether people who join late are
--    caught up, who it's from (the default sender or a leadership role),
--    and the subject and body with {merge_fields}.
--
-- 3. retreat_comms: one retreat's own version of a template, or a one-off.
--    A row with a template_id and customized = false only switches that
--    template off (disabled) for this retreat; with customized = true its own
--    columns replace the template's. A row with no template_id is a one-off
--    (always customized). No row at all: the retreat just uses the template.
--
-- 4. retreat_settings.comm_default_sender_id: who "the default sender" is
--    (you). Their name, email and phone sign the messages that aren't from a
--    role.
--
-- New tables ship with their grants (CLAUDE.md): RLS on, admins only for
-- every operation, anon revoked, authenticated granted exactly what the
-- policies allow, sequences for authenticated and service_role, all to
-- service_role.

-- ---- 1. Roles --------------------------------------------------------------------------------
insert into public.volunteer_role_types (key, name, for_retreats, for_chapter_events, requires_cert, sort_order, retreat_leadership)
values ('volunteer_coach', 'Volunteer Coach', true, false, false, 37, true)
on conflict (key) do update set retreat_leadership = true;

update public.volunteer_role_types
   set name = 'Lead Fishing Instructor'
 where key = 'lead_fly_fishing_instructor' and name = 'Lead Fly Fishing Instructor';

-- ---- 4. Default sender -----------------------------------------------------------------------
alter table public.retreat_settings
  add column if not exists comm_default_sender_id uuid references public.profiles(id) on delete set null;

-- ---- 2. The library --------------------------------------------------------------------------
create table if not exists public.retreat_comm_templates (
  id bigserial primary key,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  channel text not null default 'email' check (channel in ('email', 'text')),
  -- Whole groups: 'participants', 'volunteers', 'leadership'.
  audiences text[] not null default '{}'
    check (audiences <@ array['participants', 'volunteers', 'leadership']::text[]),
  -- Individual roles, by volunteer_role_types.key.
  role_keys text[] not null default '{}',
  -- Only people who still have this to do.
  condition text check (condition in ('precheck_not_done', 'balance_owed')),
  anchor text not null default 'start' check (anchor in ('start', 'end', 'balance_due', 'registration')),
  direction text not null default 'before' check (direction in ('before', 'after')),
  offset_days integer not null default 0 check (offset_days between 0 and 365),
  send_time time not null default '09:00',
  -- Again every N days until repeat_until_days (same anchor and direction).
  repeat_every_days integer check (repeat_every_days between 1 and 60),
  repeat_until_days integer check (repeat_until_days between 0 and 365),
  -- Someone who joins after it went out gets it straight away.
  catch_up boolean not null default true,
  -- 'default' (retreat_settings.comm_default_sender_id) or a role key.
  sender text not null default 'default' check (char_length(sender) between 1 and 60),
  subject text not null default '' check (char_length(subject) <= 200),
  body text not null check (char_length(body) between 1 and 20000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint retreat_comm_templates_someone check (cardinality(audiences) + cardinality(role_keys) > 0),
  constraint retreat_comm_templates_registration_after check (anchor <> 'registration' or direction = 'after'),
  constraint retreat_comm_templates_repeat check ((repeat_every_days is null) = (repeat_until_days is null)),
  constraint retreat_comm_templates_subject check (channel = 'text' or btrim(subject) <> '')
);

-- ---- 3. One retreat's own copies, and one-offs -------------------------------------------------
create table if not exists public.retreat_comms (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  template_id bigint references public.retreat_comm_templates(id) on delete cascade,
  disabled boolean not null default false,
  customized boolean not null default false,
  name text check (char_length(btrim(name)) between 1 and 120),
  channel text check (channel in ('email', 'text')),
  audiences text[] check (audiences <@ array['participants', 'volunteers', 'leadership']::text[]),
  role_keys text[],
  condition text check (condition in ('precheck_not_done', 'balance_owed')),
  anchor text check (anchor in ('start', 'end', 'balance_due', 'registration')),
  direction text check (direction in ('before', 'after')),
  offset_days integer check (offset_days between 0 and 365),
  send_time time,
  repeat_every_days integer check (repeat_every_days between 1 and 60),
  repeat_until_days integer check (repeat_until_days between 0 and 365),
  catch_up boolean,
  sender text check (char_length(sender) between 1 and 60),
  subject text check (char_length(subject) <= 200),
  body text check (char_length(body) between 1 and 20000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint retreat_comms_one_per_template unique (event_id, template_id),
  constraint retreat_comms_one_off check (template_id is not null or customized),
  constraint retreat_comms_complete check (
    not customized or (
      name is not null and channel is not null and audiences is not null and role_keys is not null
      and anchor is not null and direction is not null and offset_days is not null and send_time is not null
      and catch_up is not null and sender is not null and subject is not null and body is not null
      and cardinality(audiences) + cardinality(role_keys) > 0
      and (anchor <> 'registration' or direction = 'after')
      and (repeat_every_days is null) = (repeat_until_days is null)
      and (channel = 'text' or btrim(subject) <> '')
    )
  )
);

create index if not exists retreat_comms_event_idx on public.retreat_comms (event_id);

-- Who last changed it, and when.
create or replace function public.retreat_comm_stamp()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if tg_op = 'UPDATE' then
    new.created_at := old.created_at;
  end if;
  return new;
end $function$;

revoke all on function public.retreat_comm_stamp() from public, anon, authenticated;

drop trigger if exists retreat_comm_templates_stamp on public.retreat_comm_templates;
create trigger retreat_comm_templates_stamp
  before insert or update on public.retreat_comm_templates
  for each row execute function public.retreat_comm_stamp();

drop trigger if exists retreat_comms_stamp on public.retreat_comms;
create trigger retreat_comms_stamp
  before insert or update on public.retreat_comms
  for each row execute function public.retreat_comm_stamp();

-- ---- RLS and grants: admins only ---------------------------------------------------------------
alter table public.retreat_comm_templates enable row level security;

drop policy if exists retreat_comm_templates_select on public.retreat_comm_templates;
create policy retreat_comm_templates_select on public.retreat_comm_templates
  for select to authenticated using (public.is_admin());
drop policy if exists retreat_comm_templates_insert on public.retreat_comm_templates;
create policy retreat_comm_templates_insert on public.retreat_comm_templates
  for insert to authenticated with check (public.is_admin());
drop policy if exists retreat_comm_templates_update on public.retreat_comm_templates;
create policy retreat_comm_templates_update on public.retreat_comm_templates
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists retreat_comm_templates_delete on public.retreat_comm_templates;
create policy retreat_comm_templates_delete on public.retreat_comm_templates
  for delete to authenticated using (public.is_admin());

revoke all on public.retreat_comm_templates from anon;
revoke all on public.retreat_comm_templates from authenticated;
grant select, insert, update, delete on public.retreat_comm_templates to authenticated;
grant all on public.retreat_comm_templates to service_role;
revoke all on sequence public.retreat_comm_templates_id_seq from anon;
grant usage, select on sequence public.retreat_comm_templates_id_seq to authenticated, service_role;

alter table public.retreat_comms enable row level security;

drop policy if exists retreat_comms_select on public.retreat_comms;
create policy retreat_comms_select on public.retreat_comms
  for select to authenticated using (public.is_admin());
drop policy if exists retreat_comms_insert on public.retreat_comms;
create policy retreat_comms_insert on public.retreat_comms
  for insert to authenticated with check (public.is_admin());
drop policy if exists retreat_comms_update on public.retreat_comms;
create policy retreat_comms_update on public.retreat_comms
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists retreat_comms_delete on public.retreat_comms;
create policy retreat_comms_delete on public.retreat_comms
  for delete to authenticated using (public.is_admin());

revoke all on public.retreat_comms from anon;
revoke all on public.retreat_comms from authenticated;
grant select, insert, update, delete on public.retreat_comms to authenticated;
grant all on public.retreat_comms to service_role;
revoke all on sequence public.retreat_comms_id_seq from anon;
grant usage, select on sequence public.retreat_comms_id_seq to authenticated, service_role;

-- ---- Check it (read-only) ---------------------------------------------------------------------
-- Expect SELECT, INSERT, UPDATE, DELETE for authenticated on both, and nothing for anon:
--   select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type)
--     from information_schema.role_table_grants
--    where table_schema = 'public' and table_name in ('retreat_comm_templates', 'retreat_comms')
--      and grantee in ('anon', 'authenticated')
--    group by 1, 2;
-- Expect Volunteer Coach and Lead Fishing Instructor, both leadership:
--   select key, name, retreat_leadership from public.volunteer_role_types where for_retreats order by sort_order;

-- =============================================================================
-- 2026-12-02 — Retreat communications, part 2: sending, history, contact sharing
-- =============================================================================
-- STEP 1 runs now; STEP 2 (the 5-minute job) after the code is deployed.
--
-- 1. retreat_settings.comm_sending_from: automatic sending is on from this
--    moment (null = off). Anything scheduled before it is never sent, so
--    switching on doesn't send a backlog. While it's off, the old daily
--    pre-check emails keep going; once it's on, they come from the library.
--
-- 2. retreat_comm_sends: one row per message per person per scheduled send:
--    'sending' (claimed), 'sent', 'failed' (tried again, up to 3 times),
--    'held' (something was missing; tried again each run for 2 days once it's
--    fixed). The unique key is what stops anything going twice. Admins read
--    it; only the service role writes.
--
-- 3. retreat_registrations.share_contact: "After the retreat, share my name,
--    phone and email with the others from this retreat." Never pre-ticked.
--    Set by the person through retreat_set_contact_sharing (their own
--    registration only); the {participant_roster} merge field lists only
--    people who said yes.
--
-- 4. The four pre-check emails become library templates (only to
--    participants whose check isn't done): opens 21 days before, reminders 19
--    and 17 days before, due tomorrow 15 days before, overdue 13 days before.
--    Edit them like any other.
--
-- New tables ship with their grants (CLAUDE.md).

-- ---- STEP 1 ------------------------------------------------------------------------------------
begin;

-- 1. The switch.
alter table public.retreat_settings
  add column if not exists comm_sending_from timestamptz;

-- 3. Contact sharing.
alter table public.retreat_registrations
  add column if not exists share_contact boolean not null default false,
  add column if not exists share_contact_at timestamptz;

create or replace function public.retreat_set_contact_sharing(p_event_id bigint, p_share boolean)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null then
    raise exception 'Please sign in' using errcode = '42501';
  end if;
  update public.retreat_registrations
     set share_contact = coalesce(p_share, false),
         share_contact_at = now()
   where event_id = p_event_id
     and user_id = auth.uid()
     and status in ('pending_payment', 'confirmed', 'waitlisted', 'offered');
  if not found then
    raise exception 'You''re not registered for this retreat' using errcode = 'P0002';
  end if;
end $function$;

revoke all on function public.retreat_set_contact_sharing(bigint, boolean) from public, anon;
grant execute on function public.retreat_set_contact_sharing(bigint, boolean) to authenticated, service_role;

-- 2. The send log.
create table if not exists public.retreat_comm_sends (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  -- 't12' (library template 12, as this retreat has it) or 'c5' (one-off 5).
  comm_key text not null,
  -- Kept as text, so the history reads after the communication is changed.
  comm_name text not null,
  channel text not null check (channel in ('email', 'text')),
  -- The scheduled send this belongs to (a resend: when it was sent).
  occurrence_at timestamptz not null,
  kind text not null default 'scheduled' check (kind in ('scheduled', 'catch_up', 'manual')),
  user_id uuid references public.profiles(id) on delete set null,
  to_address text,
  status text not null check (status in ('sending', 'sent', 'failed', 'held')),
  reason text,
  attempts integer not null default 0,
  sender_name text,
  subject text,
  body text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  constraint retreat_comm_sends_once unique (event_id, comm_key, occurrence_at, user_id)
);

create index if not exists retreat_comm_sends_event_idx on public.retreat_comm_sends (event_id, comm_key);

alter table public.retreat_comm_sends enable row level security;

drop policy if exists retreat_comm_sends_select on public.retreat_comm_sends;
create policy retreat_comm_sends_select on public.retreat_comm_sends
  for select to authenticated using (public.is_admin());

revoke all on public.retreat_comm_sends from anon;
revoke all on public.retreat_comm_sends from authenticated;
grant select on public.retreat_comm_sends to authenticated;
grant all on public.retreat_comm_sends to service_role;
revoke all on sequence public.retreat_comm_sends_id_seq from anon, authenticated;
grant usage, select on sequence public.retreat_comm_sends_id_seq to service_role;

-- 4. The pre-check emails, as templates (once: skipped if a template of that name exists).
insert into public.retreat_comm_templates
  (name, channel, audiences, role_keys, condition, anchor, direction, offset_days, send_time,
   repeat_every_days, repeat_until_days, catch_up, sender, subject, body)
select v.name, 'email', array['participants'], '{}', 'precheck_not_done', 'start', 'before', v.days, '09:00',
       v.every, v.until, v.catch_up, 'default', v.subject, v.body
  from (values
    ('Pre-retreat check: open', 21, null::integer, null::integer, true,
     'Action needed by {precheck_due}: pre-retreat check for {retreat_name}',
     E'Hi {first_name},\n\nYour pre-retreat check for {retreat_name} is open, and it''s due by {precheck_due}.\n\nIt only takes a few minutes: look over your health form and confirm it''s still right, or update it if anything has changed. We need it two weeks before the retreat so our team has time to review everyone''s information and prepare.\n\n[Complete your pre-retreat check]({retreat_link})\n\n{signature}'),
    ('Pre-retreat check: reminder', 19, 2, 17, false,
     'Reminder: pre-retreat check due {precheck_due}',
     E'Hi {first_name},\n\nJust a reminder that we still need your pre-retreat check for {retreat_name}. It''s due by {precheck_due}.\n\nIt only takes a few minutes: look over your health form and confirm it''s still right, or update it if anything has changed.\n\n[Complete your pre-retreat check]({retreat_link})\n\n{signature}'),
    ('Pre-retreat check: due tomorrow', 15, null, null, false,
     'Due tomorrow: pre-retreat check for {retreat_name}',
     E'Hi {first_name},\n\nYour pre-retreat check for {retreat_name} is due tomorrow, {precheck_due}, and we don''t have it yet.\n\nIt only takes a few minutes: look over your health form and confirm it''s still right, or update it if anything has changed.\n\n[Complete your pre-retreat check]({retreat_link})\n\n{signature}'),
    ('Pre-retreat check: overdue', 13, null, null, false,
     'Overdue: pre-retreat check for {retreat_name}',
     E'Hi {first_name},\n\nYour pre-retreat check for {retreat_name} was due {precheck_due}, and we haven''t received it.\n\nPlease complete it today. Our team can''t finish preparing for the retreat without it.\n\n[Complete your pre-retreat check]({retreat_link})\n\n{signature}')
  ) as v(name, days, every, until, catch_up, subject, body)
 where not exists (select 1 from public.retreat_comm_templates t where t.name = v.name);

commit;

-- ---- Check STEP 1 (read-only) ----------------------------------------------------------------------
-- Expect SELECT only for authenticated, nothing for anon:
--   select grantee, string_agg(privilege_type, ', ' order by privilege_type) from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'retreat_comm_sends' and grantee in ('anon', 'authenticated')
--    group by 1;
-- Expect 4 rows:
--   select id, name, offset_days from public.retreat_comm_templates where name like 'Pre-retreat check%' order by offset_days desc;

-- =============================================================================
-- STEP 2 — run separately, after the code is deployed: every 5 minutes, send
-- whatever retreat communications are due. Same pattern as the bulk email
-- job (the cron_secret is already in Vault). Nothing goes out until
-- automatic sending is switched on (Retreats → Communications).
-- =============================================================================
select cron.schedule(
  'retreat-comms-every-5-min',
  '*/5 * * * *',
  $$
  select net.http_get(
    url := 'https://portal-ftgf.vercel.app/api/cron/retreat-comms',
    headers := jsonb_build_object(
      'Authorization',
      'Bearer ' || (
        select decrypted_secret
          from vault.decrypted_secrets
         where name = 'cron_secret'
      )
    ),
    timeout_milliseconds := 30000
  );
  $$
);

-- Check it (after the next 5-minute mark):
--   select * from cron.job where jobname = 'retreat-comms-every-5-min';
--   select status_code, content, created from net._http_response order by created desc limit 3;  -- expect 200

-- =============================================================================
-- 2026-12-02 — Retreat communications, part 3: texts
-- =============================================================================
-- Text communications now go out: by text to anyone who has agreed to texts
-- and has a US mobile number, by email to everyone else. A reply to one of
-- those texts is forwarded to whoever it was from (by text if they've agreed
-- to texts, otherwise by email). The reply itself isn't stored.
--
-- retreat_comm_sends gains:
--   sender_user_id: who it was from (where a reply is forwarded to);
--   via: how it actually went, 'text' or 'email' (a text communication to
--        someone without texting consent goes by email);
--   twilio_sid: the text's Twilio message id.
-- No new tables, so no new grants: admins still only read, the service role
-- writes.

alter table public.retreat_comm_sends
  add column if not exists sender_user_id uuid references public.profiles(id) on delete set null,
  add column if not exists via text check (via in ('text', 'email')),
  add column if not exists twilio_sid text;

-- Finding the latest text sent to someone, when they reply.
create index if not exists retreat_comm_sends_text_replies_idx
  on public.retreat_comm_sends (user_id, sent_at desc)
  where via = 'text' and status = 'sent';


-- =============================================================================
-- 2026-12-03 — Walk-up self check-in by QR code
-- =============================================================================
-- Run 2026-12-03, before the matching code was pushed to main.
--
-- The roster's "Walk-up QR code" shows a code that opens /check-in/<token>
-- on the walk-up's own phone. They type their email, fill in only what isn't
-- on file, sign the waiver, and are added to the roster checked in, the same
-- as the lead's Add walk-up (lib/walkup-core.ts) but without the lead typing
-- anything. Several people can check in at once.
--
-- Nobody is signed in on that page, so the app does the work with the
-- service role, after checking the QR's token and the check-in window (3
-- hours before the start until 3 hours after the end: lib/event-timing.ts).
--
-- rsvps.self_checked_in_at: when they checked themselves in by QR code. The
--   roster marks those rows "Checked in by QR code" so the lead can glance
--   at who came in that way. Set only by self_checkin_rsvp.
--
-- self_checkin_rsvp(event, profile): the RSVP write, service role only.
--   Same checks as admin_upsert_walkup_rsvp (scheduled event, waiver signed,
--   registration complete, a spot), minus anything that needs a lead: no
--   paper waiver, no "no waiver on file", no going over capacity
--   ('capacity_exceeded' sends them to the check-in table). Not for
--   retreats. Someone already checked in keeps their first check-in time.
--
-- No new tables (a column on rsvps), so no new grants. Safe to re-run.

begin;

alter table public.rsvps add column if not exists self_checked_in_at timestamptz;

create or replace function public.self_checkin_rsvp(
  p_event_id bigint,
  p_profile_id uuid
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rsvp_id bigint;
  v_existing_status text;
  v_checked_in_at timestamptz;
  v_claimed boolean;
  v_full boolean;
begin
  if not exists (
    select 1 from public.events
     where id = p_event_id
       and status = 'scheduled'
       and coalesce(kind, '') <> 'retreat'
  ) then
    return 'not_open';
  end if;

  select id, status, checked_in_at into v_rsvp_id, v_existing_status, v_checked_in_at
    from public.rsvps
   where event_id = p_event_id and user_id = p_profile_id;

  -- Only a signature in the portal: a paper waiver or "no waiver on file"
  -- is a lead's call. One already recorded for this RSVP still counts.
  if not public.has_signed_event_waiver(p_profile_id, p_event_id, 'participant')
     and not exists (select 1 from public.event_paper_waivers w where w.rsvp_id = v_rsvp_id) then
    return 'waiver_unsigned';
  end if;

  if public.registration_incomplete_section(p_profile_id, p_event_id) is not null then
    return 'registration_incomplete';
  end if;

  if v_existing_status = 'confirmed' then
    update public.rsvps
       set checked_in_at = coalesce(v_checked_in_at, now()),
           self_checked_in_at = case when v_checked_in_at is null then now() else self_checked_in_at end,
           updated_at = now()
     where id = v_rsvp_id;
    return 'confirmed';
  end if;

  v_claimed := public.try_claim_event_spot(p_event_id, p_profile_id);
  if not v_claimed then
    -- try_claim_event_spot refuses an unpublished event as well as a full
    -- one. Only a full one stops a self check-in (same sum as its check);
    -- an unpublished one takes the spot here, as a lead's walk-up does.
    select e.capacity is not null
           and coalesce(e.spots_taken, 0) + (
                 select count(*)
                   from public.rsvps r
                  where r.event_id = e.id
                    and r.status = 'offered'
                    and r.user_id is distinct from p_profile_id
               ) >= e.capacity
      into v_full
      from public.events e
     where e.id = p_event_id;

    if v_full then
      return 'capacity_exceeded';
    end if;

    update public.events
       set spots_taken = coalesce(spots_taken, 0) + 1, updated_at = now()
     where id = p_event_id;
  end if;

  insert into public.rsvps (event_id, user_id, status, checked_in_at, self_checked_in_at)
  values (p_event_id, p_profile_id, 'confirmed', now(), now())
  on conflict (event_id, user_id)
  do update set status = excluded.status,
                checked_in_at = excluded.checked_in_at,
                self_checked_in_at = excluded.self_checked_in_at,
                offer_expires_at = null,
                updated_at = now();

  return 'confirmed';
end $function$;

revoke all on function public.self_checkin_rsvp(bigint, uuid) from public, anon, authenticated;
grant execute on function public.self_checkin_rsvp(bigint, uuid) to service_role;

commit;


-- =============================================================================
-- 2026-12-04 — Retreat standard meetings and their calendar invites
-- =============================================================================
-- Every retreat has three meetings: a leadership team briefing, an all-team
-- briefing and a post-retreat group (lib/retreats.ts STANDARD_SESSIONS).
-- The retreat builder always lists them; each is saved once it has a date.
--
-- 1. retreat_sessions.standard_key: which standard meeting a session is, or
--    null for any other session. One of each per retreat. Existing sessions
--    added with the builder's old one-click buttons ("Leadership briefing",
--    "Volunteer briefing", "Post-retreat group with the therapist") are
--    marked as the matching standard meeting (the earliest, if a retreat has
--    two with the same title).
--
-- 2. retreat_session_invites: the calendar invites sent for retreat
--    sessions, one row per session and person, so the scheduler
--    (lib/retreat-session-invites.ts, from the 5-minute retreat-comms cron)
--    knows who has which version. It sends an invite to everyone a session
--    is for, an update when its title, time or link changes, and a
--    cancellation when the session is removed or the person is no longer on
--    the retreat. Only for sessions still to come, and only while automatic
--    sending is on (retreat_settings.comm_sending_from).
--    session_id has no foreign key on purpose: a removed session's rows
--    stay, so its cancellations can still go out (they carry the title and
--    time that were sent).
--    The app reads and writes it only with the service role, so
--    authenticated has no policies and no grants; anon nothing.
--
-- Run 2026-12-04. Safe to re-run. One transaction.

begin;

-- ---- 1. Standard meetings ------------------------------------------------------------------
alter table public.retreat_sessions add column if not exists standard_key text;

alter table public.retreat_sessions drop constraint if exists retreat_sessions_standard_key_check;
alter table public.retreat_sessions add constraint retreat_sessions_standard_key_check
  check (standard_key is null or standard_key in ('leadership_briefing', 'team_briefing', 'post_retreat_group'));

create unique index if not exists retreat_sessions_one_standard
  on public.retreat_sessions (event_id, standard_key) where standard_key is not null;

with candidates as (
  select id, event_id,
         case
           when title = 'Leadership briefing' and audience = 'leadership' then 'leadership_briefing'
           when title = 'Volunteer briefing' and audience = 'volunteers' then 'team_briefing'
           when title = 'Post-retreat group with the therapist' and audience = 'participants' then 'post_retreat_group'
         end as k
    from public.retreat_sessions
   where standard_key is null
), firsts as (
  select distinct on (c.event_id, c.k) c.id, c.k
    from candidates c
   where c.k is not null
     and not exists (
       select 1 from public.retreat_sessions s where s.event_id = c.event_id and s.standard_key = c.k
     )
   order by c.event_id, c.k, c.id
)
update public.retreat_sessions s
   set standard_key = f.k
  from firsts f
 where s.id = f.id;

-- ---- 2. Calendar invites ---------------------------------------------------------------------
create table if not exists public.retreat_session_invites (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  -- No foreign key: see above.
  session_id bigint not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- 'sent': their calendar has the invite as below. 'cancelled': the
  -- cancellation went. 'failed': the first invite hasn't gone yet.
  status text not null check (status in ('sent', 'cancelled', 'failed')),
  -- What was last sent (or, while 'failed', last tried).
  title text not null,
  starts_at timestamptz not null,
  ends_at timestamptz,
  meeting_url text,
  -- Failures of the next send: it's tried 3 times, then left until something
  -- changes (failed_version says what was tried).
  attempts integer not null default 0,
  failed_version text,
  last_error text,
  sent_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint retreat_session_invites_one unique (session_id, user_id)
);

create index if not exists retreat_session_invites_event_idx on public.retreat_session_invites (event_id);

alter table public.retreat_session_invites enable row level security;
-- No policies: service role only.

revoke all on public.retreat_session_invites from anon;
revoke all on public.retreat_session_invites from authenticated;
grant all on public.retreat_session_invites to service_role;
revoke all on sequence public.retreat_session_invites_id_seq from anon, authenticated;
grant usage, select on sequence public.retreat_session_invites_id_seq to service_role;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
--   select event_id, standard_key, title, audience from public.retreat_sessions
--    where standard_key is not null order by event_id, standard_key;


-- =============================================================================
-- 2026-12-04 — Dashboard: outreach outcomes and the dashboard's data
-- =============================================================================
-- 1. member_touches.outcome: what came of a logged outreach. 'reached'
--    (talked, or they replied), 'message' (left a voicemail or message),
--    'no_answer' (no answer, or no reply). Null for outreach logged before
--    this, and for Members emails. In person is always 'reached' (the app
--    sets it). The dashboard compares how often men come back by outcome.
--    A new column on an existing table: authenticated's table-wide insert
--    and select grants already cover it.
--
-- 2. dashboard_data(): everything the dashboard (/protected/dashboard)
--    counts, in one call, as compact arrays: people (an index, home
--    chapter, the date their account was made), events (not cancelled),
--    participant check-ins, the no-show counts per past event, served
--    volunteer shifts (with hours), outreach, and retreat registrations.
--    People appear only as a number made up for this call, never a name,
--    email or id; nothing about health. Service role only: the page checks
--    who's asking (admins: everything; chapter leads: national figures and
--    their own chapters), works the numbers out on the server, and sends
--    the browser only the totals.
--
-- No new tables, so no new grants. Safe to re-run. One transaction.

begin;

-- ---- 1. Outreach outcome ------------------------------------------------------------------
alter table public.member_touches add column if not exists outcome text;

alter table public.member_touches drop constraint if exists member_touches_outcome_check;
alter table public.member_touches add constraint member_touches_outcome_check
  check (outcome is null or outcome in ('reached', 'message', 'no_answer'));

-- ---- 2. The dashboard's data ------------------------------------------------------------------
create or replace function public.dashboard_data()
returns jsonb
language sql
security definer
set search_path to 'public'
stable
as $function$
  with people as (
    select p.id,
           p.chapter,
           (u.created_at at time zone 'America/Denver')::date as joined_on,
           (row_number() over (order by p.id) - 1)::int as i
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.access_removed_at is null
  ),
  ev as (
    select e.id, e.chapter, e.region_id, e.kind, e.event_type, e.capacity, e.starts_at,
           case when e.kind = 'retreat' then e.name end as name,
           (e.starts_at at time zone e.timezone)::date as on_date
      from public.events e
     where coalesce(e.status, 'scheduled') <> 'cancelled'
  )
  select jsonb_build_object(
    'people', coalesce((
      select jsonb_agg(jsonb_build_array(pp.i, pp.chapter, pp.joined_on) order by pp.i) from people pp
    ), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_array(ev.id, ev.chapter, ev.region_id, ev.kind, ev.event_type, ev.on_date, ev.name, ev.capacity))
        from ev
    ), '[]'::jsonb),
    'checkins', coalesce((
      select jsonb_agg(jsonb_build_array(pp.i, r.event_id))
        from public.rsvps r
        join people pp on pp.id = r.user_id
        join ev on ev.id = r.event_id
       where r.status = 'confirmed' and r.checked_in_at is not null and ev.starts_at <= now()
    ), '[]'::jsonb),
    -- Live RSVPs only: an imported one is always checked in.
    'rsvpStats', coalesce((
      select jsonb_agg(jsonb_build_array(x.event_id, x.confirmed, x.checked))
        from (
          select r.event_id,
                 count(*)::int as confirmed,
                 count(*) filter (where r.checked_in_at is not null)::int as checked
            from public.rsvps r
            join ev on ev.id = r.event_id
           where r.status = 'confirmed' and r.imported_at is null and ev.starts_at <= now()
           group by r.event_id
        ) x
    ), '[]'::jsonb),
    'shifts', coalesce((
      select jsonb_agg(jsonb_build_array(
               pp.i,
               vo.event_id,
               case when vo.shift_end > vo.shift_start
                    then round((extract(epoch from (vo.shift_end - vo.shift_start)) / 3600)::numeric, 2) end))
        from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
        join people pp on pp.id = s.user_id
        join ev on ev.id = vo.event_id
       where s.status = 'confirmed' and s.checked_in_at is not null and ev.starts_at <= now()
    ), '[]'::jsonb),
    'touches', coalesce((
      select jsonb_agg(jsonb_build_array(pp.i, t.touched_on, t.touch_type, t.outcome))
        from public.member_touches t
        join people pp on pp.id = t.member_id
    ), '[]'::jsonb),
    'registrations', coalesce((
      select jsonb_agg(jsonb_build_array(rr.event_id, rr.status, (rr.registered_at at time zone 'America/Denver')::date))
        from public.retreat_registrations rr
        join ev on ev.id = rr.event_id
    ), '[]'::jsonb)
  );
$function$;

revoke all on function public.dashboard_data() from public, anon, authenticated;
grant execute on function public.dashboard_data() to service_role;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------
--   select jsonb_array_length(d -> 'people') as people, jsonb_array_length(d -> 'checkins') as checkins
--     from (select public.dashboard_data() as d) x;

-- =============================================================================
-- 2026-12-07 — Retreat volunteers: regional surveys, assignments, confirmations
-- =============================================================================
-- How retreats get their volunteer teams, start to finish:
--
-- 1. retreat_volunteer_surveys: one survey per region per year. It asks
--    which of that region's retreats (that year, not cancelled) the person
--    can do, which roles they'd like (retreat roles, but not Volunteer Coach
--    or Retreat Therapist), how many retreats they want to serve on, and a
--    yes/no for each commitment the admin writes out: the required
--    trainings and certifications (everyone), and for anyone choosing a
--    leadership role, the extra leadership training, the pre-retreat prep
--    and the post-retreat tasks. A commitment left blank isn't asked.
--    opened_at null = a draft nobody else sees; closed_at = no more answers.
--
-- 2. Who gets a survey (retreat_survey_recipient_ids, the ONE rule):
--    approved volunteers approved for at least one retreat role whose home
--    chapter is in the survey's region; plus anyone the admin added by hand
--    (another region, no chapter); minus anyone the admin took off; plus
--    anyone it was already sent to (unless taken off).
--    retreat_volunteer_survey_people holds the hand-made changes and who
--    it was sent to when.
--
-- 3. retreat_volunteer_survey_responses: one answer per person per survey,
--    changeable while the survey is open. Written only through
--    submit_retreat_volunteer_survey, which checks everything.
--
-- 4. retreat_volunteer_assignments: a person, in one role, at one retreat
--    (any region: people can be borrowed). 'proposed' (not emailed yet),
--    'sent' (waiting for them), 'confirmed', 'declined', 'removed'. One
--    live assignment per person per retreat.
--    respond_to_retreat_assignment: the person confirms (firm) or declines.
--    Confirming puts them on the retreat's roster: a volunteer sign-up in a
--    volunteer role for that role type, made if the retreat doesn't have
--    one yet. If the roster's own checks refuse (volunteer registration not
--    done, no practical instruction check), the confirmation still stands
--    and roster_problem says why; an admin adds them later
--    (admin_retreat_assignment_to_roster, with override reasons if needed).
--    admin_remove_retreat_assignment takes them off, roster included.
--
-- 5. volunteer_signups_retreat_guard: nobody signs themselves up for a
--    retreat volunteer role any more; they're assigned. Admins adding from
--    the roster are unaffected.
--
-- 6. retreat_settings.volunteer_gap_days (default 21): two assignments for
--    one person starting within this many days of each other are flagged
--    as back to back.
--
-- New tables ship with their grants (CLAUDE.md): RLS on, anon revoked.
-- Surveys, the people list and assignments: admins only, one policy per
-- operation, authenticated granted exactly those. Responses: select only
-- (own, or admin); writes go through the function. Volunteers read their
-- surveys and assignments through my_retreat_volunteer_surveys() and
-- my_retreat_assignments() (an unpublished retreat is still shown to them).
--
-- Safe to re-run. One transaction.

begin;

-- ---- 6. Back-to-back window ----------------------------------------------------------------------
alter table public.retreat_settings
  add column if not exists volunteer_gap_days integer not null default 21
    check (volunteer_gap_days between 0 and 180);

-- ---- 1. Surveys -----------------------------------------------------------------------------------
create table if not exists public.retreat_volunteer_surveys (
  id bigserial primary key,
  region_id bigint not null references public.regions(id) on delete restrict,
  year integer not null check (year between 2020 and 2100),
  intro text check (char_length(intro) <= 5000),
  training_text text check (char_length(training_text) <= 3000),
  cert_text text check (char_length(cert_text) <= 3000),
  leadership_training_text text check (char_length(leadership_training_text) <= 3000),
  prep_text text check (char_length(prep_text) <= 3000),
  post_text text check (char_length(post_text) <= 3000),
  -- Shown as "please answer by"; closing is done by hand.
  answer_by date,
  opened_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint retreat_volunteer_surveys_one_per_region_year unique (region_id, year)
);

alter table public.retreat_volunteer_surveys enable row level security;

drop policy if exists retreat_volunteer_surveys_select on public.retreat_volunteer_surveys;
create policy retreat_volunteer_surveys_select on public.retreat_volunteer_surveys
  for select to authenticated using (public.is_admin());
drop policy if exists retreat_volunteer_surveys_insert on public.retreat_volunteer_surveys;
create policy retreat_volunteer_surveys_insert on public.retreat_volunteer_surveys
  for insert to authenticated with check (public.is_admin());
drop policy if exists retreat_volunteer_surveys_update on public.retreat_volunteer_surveys;
create policy retreat_volunteer_surveys_update on public.retreat_volunteer_surveys
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists retreat_volunteer_surveys_delete on public.retreat_volunteer_surveys;
create policy retreat_volunteer_surveys_delete on public.retreat_volunteer_surveys
  for delete to authenticated using (public.is_admin());

revoke all on public.retreat_volunteer_surveys from anon;
revoke all on public.retreat_volunteer_surveys from authenticated;
grant select, insert, update, delete on public.retreat_volunteer_surveys to authenticated;
grant all on public.retreat_volunteer_surveys to service_role;
revoke all on sequence public.retreat_volunteer_surveys_id_seq from anon;
grant usage, select on sequence public.retreat_volunteer_surveys_id_seq to authenticated, service_role;

-- ---- 2. Who gets it: hand-made changes, and who it was sent to ---------------------------------------
create table if not exists public.retreat_volunteer_survey_people (
  survey_id bigint not null references public.retreat_volunteer_surveys(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  -- 'auto': on the list by the rule (a row only once it's been sent);
  -- 'added': added by hand; 'removed': taken off by hand.
  source text not null check (source in ('auto', 'added', 'removed')),
  invited_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (survey_id, user_id)
);

alter table public.retreat_volunteer_survey_people enable row level security;

drop policy if exists retreat_volunteer_survey_people_select on public.retreat_volunteer_survey_people;
create policy retreat_volunteer_survey_people_select on public.retreat_volunteer_survey_people
  for select to authenticated using (public.is_admin());
drop policy if exists retreat_volunteer_survey_people_insert on public.retreat_volunteer_survey_people;
create policy retreat_volunteer_survey_people_insert on public.retreat_volunteer_survey_people
  for insert to authenticated with check (public.is_admin());
drop policy if exists retreat_volunteer_survey_people_update on public.retreat_volunteer_survey_people;
create policy retreat_volunteer_survey_people_update on public.retreat_volunteer_survey_people
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists retreat_volunteer_survey_people_delete on public.retreat_volunteer_survey_people;
create policy retreat_volunteer_survey_people_delete on public.retreat_volunteer_survey_people
  for delete to authenticated using (public.is_admin());

revoke all on public.retreat_volunteer_survey_people from anon;
revoke all on public.retreat_volunteer_survey_people from authenticated;
grant select, insert, update, delete on public.retreat_volunteer_survey_people to authenticated;
grant all on public.retreat_volunteer_survey_people to service_role;
-- No sequence: the key is (survey, person).

-- ---- 3. Answers ------------------------------------------------------------------------------------
create table if not exists public.retreat_volunteer_survey_responses (
  id bigserial primary key,
  survey_id bigint not null references public.retreat_volunteer_surveys(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  available_event_ids bigint[] not null default '{}',
  role_type_ids bigint[] not null default '{}',
  retreats_wanted integer not null check (retreats_wanted between 0 and 20),
  -- Yes/no per commitment; null = not asked (blank in the survey, or a
  -- leadership one and no leadership role chosen).
  training_ok boolean,
  cert_ok boolean,
  leadership_training_ok boolean,
  prep_ok boolean,
  post_ok boolean,
  notes text check (char_length(notes) <= 2000),
  submitted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint retreat_volunteer_survey_responses_one_each unique (survey_id, user_id)
);

create index if not exists retreat_volunteer_survey_responses_user_idx
  on public.retreat_volunteer_survey_responses (user_id);

alter table public.retreat_volunteer_survey_responses enable row level security;

drop policy if exists retreat_volunteer_survey_responses_select on public.retreat_volunteer_survey_responses;
create policy retreat_volunteer_survey_responses_select on public.retreat_volunteer_survey_responses
  for select to authenticated using (user_id = auth.uid() or public.is_admin());

revoke all on public.retreat_volunteer_survey_responses from anon;
revoke all on public.retreat_volunteer_survey_responses from authenticated;
grant select on public.retreat_volunteer_survey_responses to authenticated;
grant all on public.retreat_volunteer_survey_responses to service_role;
revoke all on sequence public.retreat_volunteer_survey_responses_id_seq from anon;
-- Inserts come only from submit_retreat_volunteer_survey (security definer).
grant usage, select on sequence public.retreat_volunteer_survey_responses_id_seq to service_role;

-- ---- 4. Assignments --------------------------------------------------------------------------------
create table if not exists public.retreat_volunteer_assignments (
  id bigserial primary key,
  event_id bigint not null references public.events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role_type_id bigint not null references public.volunteer_role_types(id),
  status text not null default 'proposed'
    check (status in ('proposed', 'sent', 'confirmed', 'declined', 'removed')),
  decline_reason text check (char_length(decline_reason) <= 1000),
  -- Confirmed, but the roster's checks refused: the hint
  -- ('registration_required', 'practical_check_required') or the message.
  roster_problem text check (char_length(roster_problem) <= 1000),
  assigned_by uuid references public.profiles(id) on delete set null,
  assigned_at timestamptz not null default now(),
  sent_at timestamptz,
  responded_at timestamptz,
  removed_at timestamptz,
  updated_at timestamptz not null default now()
);

create unique index if not exists retreat_volunteer_assignments_one_live
  on public.retreat_volunteer_assignments (event_id, user_id)
  where status in ('proposed', 'sent', 'confirmed');
create index if not exists retreat_volunteer_assignments_user_idx
  on public.retreat_volunteer_assignments (user_id);
create index if not exists retreat_volunteer_assignments_event_idx
  on public.retreat_volunteer_assignments (event_id);

alter table public.retreat_volunteer_assignments enable row level security;

drop policy if exists retreat_volunteer_assignments_select on public.retreat_volunteer_assignments;
create policy retreat_volunteer_assignments_select on public.retreat_volunteer_assignments
  for select to authenticated using (public.is_admin());
drop policy if exists retreat_volunteer_assignments_insert on public.retreat_volunteer_assignments;
create policy retreat_volunteer_assignments_insert on public.retreat_volunteer_assignments
  for insert to authenticated with check (public.is_admin());
drop policy if exists retreat_volunteer_assignments_update on public.retreat_volunteer_assignments;
create policy retreat_volunteer_assignments_update on public.retreat_volunteer_assignments
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists retreat_volunteer_assignments_delete on public.retreat_volunteer_assignments;
create policy retreat_volunteer_assignments_delete on public.retreat_volunteer_assignments
  for delete to authenticated using (public.is_admin());

revoke all on public.retreat_volunteer_assignments from anon;
revoke all on public.retreat_volunteer_assignments from authenticated;
grant select, insert, update, delete on public.retreat_volunteer_assignments to authenticated;
grant all on public.retreat_volunteer_assignments to service_role;
revoke all on sequence public.retreat_volunteer_assignments_id_seq from anon;
grant usage, select on sequence public.retreat_volunteer_assignments_id_seq to authenticated, service_role;

-- ---- The rules, in one place each -------------------------------------------------------------------
-- The roles a survey offers: active retreat roles but the coach and therapist.
create or replace function public.retreat_survey_role_type_ids()
returns setof bigint
language sql
security definer
set search_path to 'public'
stable
as $function$
  select rt.id from public.volunteer_role_types rt
   where rt.for_retreats and rt.active
     and rt.key not in ('volunteer_coach', 'retreat_therapist');
$function$;

-- A survey's retreats: its region's, starting in its year, not cancelled.
create or replace function public.retreat_survey_event_ids(p_survey_id bigint)
returns setof bigint
language sql
security definer
set search_path to 'public'
stable
as $function$
  select e.id
    from public.retreat_volunteer_surveys s
    join public.events e on e.kind = 'retreat' and e.region_id = s.region_id
   where s.id = p_survey_id
     and extract(year from (e.starts_at at time zone e.timezone))::integer = s.year
     and coalesce(e.status, 'scheduled') <> 'cancelled'
   order by e.starts_at;
$function$;

-- Who a survey is for (see 2. at the top).
create or replace function public.retreat_survey_recipient_ids(p_survey_id bigint)
returns setof uuid
language sql
security definer
set search_path to 'public'
stable
as $function$
  select v.user_id
    from public.retreat_volunteer_surveys s
    join public.chapters c on c.region_id = s.region_id
    join public.profiles p on p.chapter = c.name
    join public.volunteers v on v.user_id = p.id and v.status = 'approved'
   where s.id = p_survey_id
     and exists (
       select 1 from public.volunteer_role_approvals a
         join public.volunteer_role_types rt on rt.id = a.role_type_id
        where a.volunteer_id = v.user_id and a.revoked_at is null and rt.for_retreats
     )
  union
  select sp.user_id from public.retreat_volunteer_survey_people sp
   where sp.survey_id = p_survey_id
     and (sp.source = 'added' or sp.invited_at is not null)
  except
  select sp.user_id from public.retreat_volunteer_survey_people sp
   where sp.survey_id = p_survey_id and sp.source = 'removed';
$function$;

-- Admins: the survey's list, with who it was sent to and who answered.
create or replace function public.retreat_survey_people(p_survey_id bigint)
returns table (user_id uuid, source text, invited_at timestamptz, answered boolean)
language plpgsql
security definer
set search_path to 'public'
stable
as $function$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  return query
    select r.id,
           coalesce(sp.source, 'auto'),
           sp.invited_at,
           exists (select 1 from public.retreat_volunteer_survey_responses x
                    where x.survey_id = p_survey_id and x.user_id = r.id)
      from public.retreat_survey_recipient_ids(p_survey_id) as r(id)
      left join public.retreat_volunteer_survey_people sp
        on sp.survey_id = p_survey_id and sp.user_id = r.id;
end $function$;

-- ---- The volunteer's side: surveys -----------------------------------------------------------------
-- Open surveys for the caller, each with its retreats, roles and their answer.
create or replace function public.my_retreat_volunteer_surveys()
returns jsonb
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id,
      'year', s.year,
      'region', rg.name,
      'intro', s.intro,
      'training_text', s.training_text,
      'cert_text', s.cert_text,
      'leadership_training_text', s.leadership_training_text,
      'prep_text', s.prep_text,
      'post_text', s.post_text,
      'answer_by', s.answer_by,
      'retreats', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', e.id, 'name', e.name, 'starts_at', e.starts_at,
                 'ends_at', e.ends_at, 'timezone', e.timezone) order by e.starts_at)
          from public.events e
         where e.id in (select public.retreat_survey_event_ids(s.id))
      ), '[]'::jsonb),
      'roles', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', rt.id, 'name', rt.name, 'leadership', rt.retreat_leadership) order by rt.sort_order)
          from public.volunteer_role_types rt
         where rt.id in (select public.retreat_survey_role_type_ids())
      ), '[]'::jsonb),
      'response', (
        select to_jsonb(x) - 'id' - 'survey_id' - 'user_id'
          from public.retreat_volunteer_survey_responses x
         where x.survey_id = s.id and x.user_id = auth.uid()
      )
    ) order by s.year, rg.sort_order), '[]'::jsonb)
    from public.retreat_volunteer_surveys s
    join public.regions rg on rg.id = s.region_id
   where auth.uid() is not null
     and s.opened_at is not null and s.closed_at is null
     and auth.uid() in (select public.retreat_survey_recipient_ids(s.id));
$function$;

create or replace function public.submit_retreat_volunteer_survey(
  p_survey_id bigint,
  p_event_ids bigint[],
  p_role_type_ids bigint[],
  p_retreats_wanted integer,
  p_training_ok boolean,
  p_cert_ok boolean,
  p_leadership_training_ok boolean,
  p_prep_ok boolean,
  p_post_ok boolean,
  p_notes text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  s public.retreat_volunteer_surveys;
  v_leader boolean;
  v_events bigint[] := coalesce(p_event_ids, '{}');
  v_roles bigint[] := coalesce(p_role_type_ids, '{}');
  -- Blank text = not asked.
  asked_training boolean;
  asked_cert boolean;
  asked_lt boolean;
  asked_prep boolean;
  asked_post boolean;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into s from public.retreat_volunteer_surveys where id = p_survey_id;
  if not found or s.opened_at is null then
    raise exception 'That survey isn''t open' using errcode = 'P0001';
  end if;
  if s.closed_at is not null then
    raise exception 'This survey has closed. Contact us if your availability has changed.' using errcode = 'P0001';
  end if;
  if v_uid not in (select public.retreat_survey_recipient_ids(p_survey_id)) then
    raise exception 'This survey isn''t one of yours' using errcode = '42501';
  end if;
  if not v_events <@ array(select public.retreat_survey_event_ids(p_survey_id)) then
    raise exception 'Choose from this survey''s retreats' using errcode = 'P0001';
  end if;
  if not v_roles <@ array(select public.retreat_survey_role_type_ids()) then
    raise exception 'Choose from the roles listed' using errcode = 'P0001';
  end if;
  if cardinality(v_events) > 0 and cardinality(v_roles) = 0 then
    raise exception 'Choose at least one role you''d like' using errcode = 'P0001';
  end if;
  if p_retreats_wanted is null or p_retreats_wanted < 0 or p_retreats_wanted > 20 then
    raise exception 'Say how many retreats you''d like to serve on' using errcode = 'P0001';
  end if;

  v_leader := exists (
    select 1 from public.volunteer_role_types where id = any(v_roles) and retreat_leadership
  );
  asked_training := coalesce(btrim(s.training_text), '') <> '';
  asked_cert := coalesce(btrim(s.cert_text), '') <> '';
  asked_lt := v_leader and coalesce(btrim(s.leadership_training_text), '') <> '';
  asked_prep := v_leader and coalesce(btrim(s.prep_text), '') <> '';
  asked_post := v_leader and coalesce(btrim(s.post_text), '') <> '';
  if (asked_training and p_training_ok is null) or (asked_cert and p_cert_ok is null)
     or (asked_lt and p_leadership_training_ok is null) or (asked_prep and p_prep_ok is null)
     or (asked_post and p_post_ok is null) then
    raise exception 'Answer yes or no to each commitment' using errcode = 'P0001';
  end if;

  insert into public.retreat_volunteer_survey_responses as r (
    survey_id, user_id, available_event_ids, role_type_ids, retreats_wanted,
    training_ok, cert_ok, leadership_training_ok, prep_ok, post_ok, notes, submitted_at, updated_at
  ) values (
    p_survey_id, v_uid, v_events, v_roles, p_retreats_wanted,
    case when asked_training then p_training_ok end,
    case when asked_cert then p_cert_ok end,
    case when asked_lt then p_leadership_training_ok end,
    case when asked_prep then p_prep_ok end,
    case when asked_post then p_post_ok end,
    nullif(btrim(coalesce(p_notes, '')), ''), now(), now()
  )
  on conflict (survey_id, user_id) do update set
    available_event_ids = excluded.available_event_ids,
    role_type_ids = excluded.role_type_ids,
    retreats_wanted = excluded.retreats_wanted,
    training_ok = excluded.training_ok,
    cert_ok = excluded.cert_ok,
    leadership_training_ok = excluded.leadership_training_ok,
    prep_ok = excluded.prep_ok,
    post_ok = excluded.post_ok,
    notes = excluded.notes,
    updated_at = now();
end $function$;

-- ---- Putting a confirmed assignment on the roster -----------------------------------------------------
-- Internal (not granted to anyone): the volunteer sign-up for an assignment,
-- in the retreat's volunteer role for that role type (made if missing).
-- Returns null when they're on the roster, else why not (the roster
-- guard's hint, or its message); nothing is changed then.
create or replace function public.retreat_assignment_put_on_roster(p_assignment_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  a public.retreat_volunteer_assignments;
  e public.events;
  v_opp bigint;
  v_hint text;
  v_message text;
begin
  select * into a from public.retreat_volunteer_assignments where id = p_assignment_id;
  if not found or a.status <> 'confirmed' then
    return 'This assignment isn''t confirmed';
  end if;
  select * into e from public.events where id = a.event_id;

  begin
    perform set_config('ftgf.retreat_assignment', 'on', true);

    select vo.id into v_opp
      from public.volunteer_opportunities vo
     where vo.event_id = a.event_id and vo.role_type_id = a.role_type_id and vo.cancelled_at is null
     order by vo.id
     limit 1;
    if v_opp is null then
      insert into public.volunteer_opportunities (event_id, role, role_type_id, slots, slots_taken, shift_start, shift_end)
      select a.event_id, rt.name, rt.id, 0, 0, e.starts_at, coalesce(e.ends_at, e.starts_at)
        from public.volunteer_role_types rt where rt.id = a.role_type_id
      returning id into v_opp;
    end if;

    if not exists (
      select 1 from public.volunteer_signups
       where opportunity_id = v_opp and user_id = a.user_id and status = 'confirmed'
    ) then
      -- The slot is made for them: never an open spot someone else could take.
      update public.volunteer_opportunities
         set slots_taken = slots_taken + 1, slots = greatest(slots, slots_taken + 1)
       where id = v_opp;
      insert into public.volunteer_signups (opportunity_id, user_id, status, signed_up_at, cancelled_at, checked_in_at)
      values (v_opp, a.user_id, 'confirmed', now(), null, null)
      on conflict (opportunity_id, user_id) do update
        set status = 'confirmed', signed_up_at = now(), cancelled_at = null, checked_in_at = null;
    end if;

    perform set_config('ftgf.retreat_assignment', '', true);
  exception when others then
    perform set_config('ftgf.retreat_assignment', '', true);
    get stacked diagnostics v_hint = pg_exception_hint, v_message = message_text;
    v_message := left(coalesce(nullif(v_hint, ''), v_message), 1000);
    update public.retreat_volunteer_assignments
       set roster_problem = v_message, updated_at = now()
     where id = p_assignment_id;
    return v_message;
  end;

  update public.retreat_volunteer_assignments
     set roster_problem = null, updated_at = now()
   where id = p_assignment_id;
  return null;
end $function$;

-- Admins: try again, optionally past the registration and/or practical
-- check gates with a recorded reason (the same overrides as the roster's
-- Add volunteer).
create or replace function public.admin_retreat_assignment_to_roster(
  p_assignment_id bigint,
  p_registration_reason text default null,
  p_practical_check_reason text default null
)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_registration_reason, '')), '') is not null then
    perform set_config('ftgf.registration_override', btrim(p_registration_reason), true);
  end if;
  if nullif(btrim(coalesce(p_practical_check_reason, '')), '') is not null then
    perform set_config('ftgf.practical_check_override', btrim(p_practical_check_reason), true);
  end if;
  return public.retreat_assignment_put_on_roster(p_assignment_id);
end $function$;

-- Admins: take someone off a retreat. A proposed one is just deleted by the
-- app; this is for sent and confirmed ones, and takes them off the roster.
create or replace function public.admin_remove_retreat_assignment(p_assignment_id bigint)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  a public.retreat_volunteer_assignments;
  v_opp bigint;
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
  select * into a from public.retreat_volunteer_assignments where id = p_assignment_id for update;
  if not found then
    return 'not_found';
  end if;
  if a.status not in ('proposed', 'sent', 'confirmed') then
    return a.status;
  end if;

  update public.retreat_volunteer_assignments
     set status = 'removed', removed_at = now(), roster_problem = null, updated_at = now()
   where id = p_assignment_id;

  if a.status = 'confirmed' then
    for v_opp in
      select s.opportunity_id
        from public.volunteer_signups s
        join public.volunteer_opportunities vo on vo.id = s.opportunity_id
       where vo.event_id = a.event_id and vo.role_type_id = a.role_type_id
         and s.user_id = a.user_id and s.status = 'confirmed'
    loop
      update public.volunteer_signups
         set status = 'cancelled', cancelled_at = now()
       where opportunity_id = v_opp and user_id = a.user_id;
      -- Its slot goes with them (it was made for them).
      update public.volunteer_opportunities
         set slots_taken = greatest(slots_taken - 1, 0), slots = greatest(slots - 1, 0)
       where id = v_opp;
    end loop;
  end if;
  return a.status;
end $function$;

-- ---- The volunteer's side: assignments ----------------------------------------------------------------
-- The caller's assignments that have been sent to them, for retreats not
-- yet over (or over within the last 30 days).
create or replace function public.my_retreat_assignments()
returns jsonb
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id,
      'status', a.status,
      'role', rt.name,
      'leadership', rt.retreat_leadership,
      'sent_at', a.sent_at,
      'responded_at', a.responded_at,
      'roster_problem', a.roster_problem,
      'event_id', e.id,
      'event_name', e.name,
      'starts_at', e.starts_at,
      'ends_at', e.ends_at,
      'timezone', e.timezone,
      'region', rg.name,
      'event_cancelled', coalesce(e.status, 'scheduled') = 'cancelled'
    ) order by e.starts_at), '[]'::jsonb)
    from public.retreat_volunteer_assignments a
    join public.events e on e.id = a.event_id
    join public.volunteer_role_types rt on rt.id = a.role_type_id
    left join public.regions rg on rg.id = e.region_id
   where auth.uid() is not null
     and a.user_id = auth.uid()
     and a.status in ('sent', 'confirmed', 'declined')
     and coalesce(e.ends_at, e.starts_at) > now() - interval '30 days';
$function$;

-- Confirm (firm, and on the roster) or decline one assignment.
create or replace function public.respond_to_retreat_assignment(
  p_assignment_id bigint,
  p_confirm boolean,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  a public.retreat_volunteer_assignments;
  v_problem text;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into a from public.retreat_volunteer_assignments
   where id = p_assignment_id and user_id = auth.uid() for update;
  if not found or a.status not in ('sent', 'confirmed', 'declined') then
    raise exception 'That assignment isn''t waiting for you' using errcode = 'P0001';
  end if;
  if a.status = 'confirmed' and p_confirm then
    return jsonb_build_object('status', 'confirmed', 'roster_problem', a.roster_problem);
  end if;
  if a.status = 'declined' and not p_confirm then
    return jsonb_build_object('status', 'declined', 'roster_problem', null);
  end if;
  if a.status <> 'sent' then
    raise exception 'You''ve already answered this one. To change it, reply to the email or contact us.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.events e where e.id = a.event_id and coalesce(e.status, 'scheduled') = 'cancelled') then
    raise exception 'This retreat was cancelled' using errcode = 'P0001';
  end if;

  if p_confirm then
    update public.retreat_volunteer_assignments
       set status = 'confirmed', responded_at = now(), decline_reason = null, updated_at = now()
     where id = p_assignment_id;
    v_problem := public.retreat_assignment_put_on_roster(p_assignment_id);
    return jsonb_build_object('status', 'confirmed', 'roster_problem', v_problem);
  end if;

  update public.retreat_volunteer_assignments
     set status = 'declined', responded_at = now(),
         decline_reason = nullif(left(btrim(coalesce(p_reason, '')), 1000), ''), updated_at = now()
   where id = p_assignment_id;
  return jsonb_build_object('status', 'declined', 'roster_problem', null);
end $function$;

-- ---- 5. No signing yourself up for a retreat role -------------------------------------------------------
create or replace function public.volunteer_signups_retreat_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return new;
  end if;
  if auth.uid() is null or auth.uid() <> new.user_id or public.is_admin()
     or coalesce(current_setting('ftgf.retreat_assignment', true), '') = 'on' then
    return new;
  end if;
  if exists (
    select 1 from public.volunteer_opportunities vo
      join public.events e on e.id = vo.event_id
     where vo.id = new.opportunity_id and e.kind = 'retreat'
  ) then
    raise exception 'Retreat volunteers are assigned by the retreat team rather than signing up. Watch for the volunteer survey.'
      using errcode = 'P0001';
  end if;
  return new;
end $function$;

drop trigger if exists volunteer_signups_retreat_guard on public.volunteer_signups;
create trigger volunteer_signups_retreat_guard
  before insert or update of status on public.volunteer_signups
  for each row execute function public.volunteer_signups_retreat_guard();

-- ---- Function grants --------------------------------------------------------------------------------
revoke all on function public.volunteer_signups_retreat_guard() from public, anon, authenticated;
revoke all on function public.retreat_assignment_put_on_roster(bigint) from public, anon, authenticated;
grant execute on function public.retreat_assignment_put_on_roster(bigint) to service_role;
revoke all on function public.retreat_survey_recipient_ids(bigint) from public, anon, authenticated;
grant execute on function public.retreat_survey_recipient_ids(bigint) to service_role;
revoke all on function public.retreat_survey_event_ids(bigint) from public, anon, authenticated;
grant execute on function public.retreat_survey_event_ids(bigint) to service_role;
revoke all on function public.retreat_survey_role_type_ids() from public, anon, authenticated;
grant execute on function public.retreat_survey_role_type_ids() to service_role;

revoke all on function public.retreat_survey_people(bigint) from public, anon;
grant execute on function public.retreat_survey_people(bigint) to authenticated, service_role;
revoke all on function public.my_retreat_volunteer_surveys() from public, anon;
grant execute on function public.my_retreat_volunteer_surveys() to authenticated;
revoke all on function public.submit_retreat_volunteer_survey(bigint, bigint[], bigint[], integer, boolean, boolean, boolean, boolean, boolean, text) from public, anon;
grant execute on function public.submit_retreat_volunteer_survey(bigint, bigint[], bigint[], integer, boolean, boolean, boolean, boolean, boolean, text) to authenticated;
revoke all on function public.admin_retreat_assignment_to_roster(bigint, text, text) from public, anon;
grant execute on function public.admin_retreat_assignment_to_roster(bigint, text, text) to authenticated;
revoke all on function public.admin_remove_retreat_assignment(bigint) from public, anon;
grant execute on function public.admin_remove_retreat_assignment(bigint) to authenticated;
revoke all on function public.my_retreat_assignments() from public, anon;
grant execute on function public.my_retreat_assignments() to authenticated;
revoke all on function public.respond_to_retreat_assignment(bigint, boolean, text) from public, anon;
grant execute on function public.respond_to_retreat_assignment(bigint, boolean, text) to authenticated;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------------
-- Expect authenticated: SELECT, INSERT, UPDATE, DELETE on surveys, people and
-- assignments; SELECT only on responses; nothing for anon:
--   select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type)
--     from information_schema.role_table_grants
--    where table_schema = 'public' and table_name like 'retreat_volunteer_%'
--      and grantee in ('anon', 'authenticated')
--    group by 1, 2 order by 1, 2;

-- =============================================================================
-- 2026-12-07 — Profile photos (optional, private)
-- =============================================================================
-- A member can add a photo of themselves; leaders can add one for them with
-- their OK (at check-in, on their page). Never required. Only the person
-- and the people who already look after them see it: never public.
--
-- 1. profiles.photo_path: the photo in the profile-photos bucket,
--    "<their id>/<random>.jpg", or null. photo_updated_at and photo_added_by
--    record when and by whom. The check keeps the path inside their own
--    folder, so the column (which they can update on their own row) can
--    never point at someone else's file.
--
-- 2. can_view_profile_photo(person), THE rule for seeing, adding and
--    removing someone's photo: the person themselves, admins, anyone who
--    manages an event they're on (can_view_person: chapter leads, event and
--    retreat leads), and the chapter leadership who see them in Members
--    (their home chapter is in my_member_chapters()). Members don't see
--    each other's.
--
-- 3. Bucket profile-photos: PRIVATE. Images only, up to 5 MB (the app
--    shrinks them to a small square JPEG first). Storage policies use the
--    rule in 2 on the folder (the person's id) for select, insert and
--    delete; the app shows photos through short-lived signed links.
--
-- 4. set_profile_photo(person, path): sets or clears it (null) after the
--    same check, and that the file is really in their folder. Returns the
--    old path so the app can delete the old file.
--    profile_photo_paths(people): the paths the caller may see, for lists
--    (rosters, Members), where profiles themselves may not be readable.
--
-- No new tables, so no new table grants. Safe to re-run. One transaction.

begin;

-- ---- 1. Columns -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists photo_path text,
  add column if not exists photo_updated_at timestamptz,
  add column if not exists photo_added_by uuid references public.profiles(id) on delete set null,
  -- "No thanks" on the RSVP page's photo prompt: not asked there again.
  add column if not exists photo_prompt_dismissed_at timestamptz;

alter table public.profiles drop constraint if exists profiles_photo_path_own_folder;
alter table public.profiles add constraint profiles_photo_path_own_folder check (
  photo_path is null
  or photo_path ~ ('^' || id::text || '/[A-Za-z0-9_-]{1,80}\.jpg$')
);

-- ---- 2. The rule ------------------------------------------------------------------------------
create or replace function public.can_view_profile_photo(p_user_id uuid)
returns boolean
language sql
security definer
set search_path to 'public'
stable
as $function$
  select auth.uid() is not null and (
    p_user_id = auth.uid()
    or public.is_admin()
    or public.can_view_person(p_user_id)
    or exists (
      select 1 from public.profiles p
       where p.id = p_user_id and p.chapter is not null
         and p.chapter = any(public.my_member_chapters())
    )
  );
$function$;

-- The folder must be a person's id; anything else is refused before the cast.
create or replace function public.can_view_profile_photo_path(p_name text)
returns boolean
language sql
stable
set search_path to 'public'
as $function$
  select case
    when (storage.foldername(p_name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then public.can_view_profile_photo(((storage.foldername(p_name))[1])::uuid)
    else false
  end;
$function$;

-- ---- 3. Bucket and storage policies ---------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-photos', 'profile-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists profile_photos_insert on storage.objects;
create policy profile_photos_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'profile-photos' and public.can_view_profile_photo_path(name));

drop policy if exists profile_photos_select on storage.objects;
create policy profile_photos_select on storage.objects
  for select to authenticated
  using (bucket_id = 'profile-photos' and public.can_view_profile_photo_path(name));

drop policy if exists profile_photos_delete on storage.objects;
create policy profile_photos_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'profile-photos' and public.can_view_profile_photo_path(name));

-- ---- 4. Setting it, and reading paths for lists -------------------------------------------------------
create or replace function public.set_profile_photo(p_user_id uuid, p_path text)
returns text
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old text;
begin
  if not public.can_view_profile_photo(p_user_id) then
    raise exception 'You can''t change this person''s photo' using errcode = '42501';
  end if;
  if p_path is not null then
    if p_path !~ ('^' || p_user_id::text || '/[A-Za-z0-9_-]{1,80}\.jpg$') then
      raise exception 'That isn''t a photo for this person' using errcode = 'P0001';
    end if;
    if not exists (select 1 from storage.objects where bucket_id = 'profile-photos' and name = p_path) then
      raise exception 'The photo didn''t upload. Try again.' using errcode = 'P0001';
    end if;
  end if;
  select photo_path into v_old from public.profiles where id = p_user_id for update;
  if not found then
    raise exception 'Person not found' using errcode = 'P0001';
  end if;
  update public.profiles
     set photo_path = p_path,
         photo_updated_at = case when p_path is null then null else now() end,
         photo_added_by = case when p_path is null then null else auth.uid() end
   where id = p_user_id;
  return v_old;
end $function$;

create or replace function public.profile_photo_paths(p_user_ids uuid[])
returns table (user_id uuid, photo_path text)
language sql
security definer
set search_path to 'public'
stable
as $function$
  select p.id, p.photo_path
    from public.profiles p
   where p.id = any(p_user_ids)
     and p.photo_path is not null
     and public.can_view_profile_photo(p.id);
$function$;

-- ---- Function grants ---------------------------------------------------------------------------------
revoke all on function public.can_view_profile_photo(uuid) from public, anon;
grant execute on function public.can_view_profile_photo(uuid) to authenticated, service_role;
revoke all on function public.can_view_profile_photo_path(text) from public, anon;
grant execute on function public.can_view_profile_photo_path(text) to authenticated, service_role;
revoke all on function public.set_profile_photo(uuid, text) from public, anon;
grant execute on function public.set_profile_photo(uuid, text) to authenticated;
revoke all on function public.profile_photo_paths(uuid[]) from public, anon;
grant execute on function public.profile_photo_paths(uuid[]) to authenticated;

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------------
-- Expect the bucket, private:
--   select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'profile-photos';

-- =====================================================================================================
-- 2026-12-09  Retreat pages: a one-line summary, participant-only public sessions, payment-plan info
-- =====================================================================================================
-- 1. retreat_details.summary: one line (up to 160 characters) for the retreat
--    tiles and the top of the retreat page. Public.
-- 2. Only participant sessions can be shown on the public page. Any other
--    session ticked "Public" (the all-team briefing was) is unticked, and a
--    check constraint keeps it that way.
-- 3. retreat_public_info also returns the summary, and the deposit and
--    balance due date, so the public page can say whether payment plans
--    are offered. Its sessions are participant sessions only.
--
-- No new tables. Safe to re-run. One transaction.

begin;

-- ---- 1. One-line summary ------------------------------------------------------------------------
alter table public.retreat_details
  add column if not exists summary text check (char_length(summary) <= 160);

-- ---- 2. Public sessions are participant sessions ------------------------------------------------
update public.retreat_sessions
   set show_publicly = false
 where show_publicly and audience <> 'participants';

alter table public.retreat_sessions drop constraint if exists retreat_sessions_public_only_participants;
alter table public.retreat_sessions
  add constraint retreat_sessions_public_only_participants check (not show_publicly or audience = 'participants');

-- ---- 3. What anyone can see of a published retreat ----------------------------------------------
create or replace function public.retreat_public_info(p_event_id bigint)
returns jsonb
language sql
stable
security definer
set search_path to 'public'
as $function$
  select jsonb_build_object(
    'summary', d.summary,
    'lodging_name', d.lodging_name,
    'lodging_city', d.lodging_city,
    'lodging_state', d.lodging_state,
    'fishing_name', d.fishing_name,
    'fishing_city', d.fishing_city,
    'fishing_state', d.fishing_state,
    'deposit_cents', e.deposit_cents,
    'balance_due_date', e.balance_due_date,
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object('title', s.title, 'starts_at', s.starts_at, 'ends_at', s.ends_at)
                       order by s.starts_at)
        from public.retreat_sessions s
       where s.event_id = e.id and s.show_publicly and s.audience = 'participants'
    ), '[]'::jsonb)
  )
    from public.events e
    left join public.retreat_details d on d.event_id = e.id
   where e.id = p_event_id and e.kind = 'retreat'
     and (coalesce(e.is_published, false) or public.can_manage_event(e.id));
$function$;

revoke all on function public.retreat_public_info(bigint) from public;
grant execute on function public.retreat_public_info(bigint) to anon, authenticated, service_role;

commit;

-- ---- Check it (read-only) -----------------------------------------------------------------------
-- Expect 0:
--   select count(*) from public.retreat_sessions where show_publicly and audience <> 'participants';

-- =====================================================================================================
-- 2026-12-09  Health form: optional second emergency contact, medications yes/no; retreats ask dietary
-- =====================================================================================================
-- 1. health_histories: the second emergency contact is optional. Its three
--    columns may now be null, all together or not at all. (The old
--    non-blank checks pass on null, so they stay.) Forms already on file
--    are unchanged.
-- 2. health_histories.has_medications: the yes/no before the medication
--    list. Null on earlier forms. "No" saves medications as 'None', the
--    way allergies already work.
-- 3. Retreats ask "Any dietary restrictions?" at registration: added to
--    every retreat's registration sections (new retreats get it from the
--    app).
--
-- No new tables. Safe to re-run. One transaction.

begin;

-- ---- 1. Optional second emergency contact ------------------------------------------------------
alter table public.health_histories
  alter column emergency_contact_2_name drop not null,
  alter column emergency_contact_2_phone drop not null,
  alter column emergency_contact_2_relationship drop not null;

alter table public.health_histories drop constraint if exists health_histories_second_contact_whole;
alter table public.health_histories add constraint health_histories_second_contact_whole check (
  (emergency_contact_2_name is null) = (emergency_contact_2_phone is null)
  and (emergency_contact_2_name is null) = (emergency_contact_2_relationship is null)
);

-- ---- 2. Medications yes/no ----------------------------------------------------------------------
alter table public.health_histories
  add column if not exists has_medications boolean;

-- ---- 3. Dietary restrictions on retreats --------------------------------------------------------
update public.events
   set registration_sections = array_append(registration_sections, 'dietary')
 where kind = 'retreat'
   and not ('dietary' = any(registration_sections));

commit;

-- ---- Check it (read-only) -----------------------------------------------------------------------
-- Expect 0:
--   select count(*) from public.events where kind = 'retreat' and not ('dietary' = any(registration_sections));

-- =====================================================================================================
-- 2026-12-09  Standard retreat meetings: their usual Zoom links
-- =====================================================================================================
-- retreat_settings gets the usual link for each of the three standard
-- meetings (leadership team briefing, all-team briefing, post-retreat
-- group), filled in below. The retreat builder puts them, with the usual
-- dates and times, into new retreats; admins change them on the Retreats
-- page. No new tables. Safe to re-run. One transaction.

begin;

alter table public.retreat_settings
  add column if not exists leadership_briefing_url text check (char_length(leadership_briefing_url) <= 500),
  add column if not exists team_briefing_url text check (char_length(team_briefing_url) <= 500),
  add column if not exists post_retreat_group_url text check (char_length(post_retreat_group_url) <= 500);

-- The links themselves were set by hand in the SQL editor: this repository is
-- public, and the links carry their meeting passwords.

commit;

-- =====================================================================================================
-- 2026-12-10  Retreat volunteer survey: certifications are asked of leadership only
-- =====================================================================================================
-- The survey's "Required certifications" question is now asked only of
-- people who choose a leadership role, like leadership training, prep and
-- post-retreat tasks. submit_retreat_volunteer_survey() stores cert_ok only
-- for them. Answers already given by people who chose no leadership role
-- have their cert_ok cleared, so the answers table doesn't show a "no" to
-- a question they no longer get.
--
-- No new tables. Same function signature, so its grants stay. Safe to re-run. One transaction.

begin;

create or replace function public.submit_retreat_volunteer_survey(
  p_survey_id bigint,
  p_event_ids bigint[],
  p_role_type_ids bigint[],
  p_retreats_wanted integer,
  p_training_ok boolean,
  p_cert_ok boolean,
  p_leadership_training_ok boolean,
  p_prep_ok boolean,
  p_post_ok boolean,
  p_notes text
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  s public.retreat_volunteer_surveys;
  v_leader boolean;
  v_events bigint[] := coalesce(p_event_ids, '{}');
  v_roles bigint[] := coalesce(p_role_type_ids, '{}');
  -- Blank text = not asked. Certifications, leadership training, prep and
  -- post-retreat tasks are asked only of people choosing a leadership role.
  asked_training boolean;
  asked_cert boolean;
  asked_lt boolean;
  asked_prep boolean;
  asked_post boolean;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into s from public.retreat_volunteer_surveys where id = p_survey_id;
  if not found or s.opened_at is null then
    raise exception 'That survey isn''t open' using errcode = 'P0001';
  end if;
  if s.closed_at is not null then
    raise exception 'This survey has closed. Contact us if your availability has changed.' using errcode = 'P0001';
  end if;
  if v_uid not in (select public.retreat_survey_recipient_ids(p_survey_id)) then
    raise exception 'This survey isn''t one of yours' using errcode = '42501';
  end if;
  if not v_events <@ array(select public.retreat_survey_event_ids(p_survey_id)) then
    raise exception 'Choose from this survey''s retreats' using errcode = 'P0001';
  end if;
  if not v_roles <@ array(select public.retreat_survey_role_type_ids()) then
    raise exception 'Choose from the roles listed' using errcode = 'P0001';
  end if;
  if cardinality(v_events) > 0 and cardinality(v_roles) = 0 then
    raise exception 'Choose at least one role you''d like' using errcode = 'P0001';
  end if;
  if p_retreats_wanted is null or p_retreats_wanted < 0 or p_retreats_wanted > 20 then
    raise exception 'Say how many retreats you''d like to serve on' using errcode = 'P0001';
  end if;

  v_leader := exists (
    select 1 from public.volunteer_role_types where id = any(v_roles) and retreat_leadership
  );
  asked_training := coalesce(btrim(s.training_text), '') <> '';
  asked_cert := v_leader and coalesce(btrim(s.cert_text), '') <> '';
  asked_lt := v_leader and coalesce(btrim(s.leadership_training_text), '') <> '';
  asked_prep := v_leader and coalesce(btrim(s.prep_text), '') <> '';
  asked_post := v_leader and coalesce(btrim(s.post_text), '') <> '';
  if (asked_training and p_training_ok is null) or (asked_cert and p_cert_ok is null)
     or (asked_lt and p_leadership_training_ok is null) or (asked_prep and p_prep_ok is null)
     or (asked_post and p_post_ok is null) then
    raise exception 'Answer yes or no to each commitment' using errcode = 'P0001';
  end if;

  insert into public.retreat_volunteer_survey_responses as r (
    survey_id, user_id, available_event_ids, role_type_ids, retreats_wanted,
    training_ok, cert_ok, leadership_training_ok, prep_ok, post_ok, notes, submitted_at, updated_at
  ) values (
    p_survey_id, v_uid, v_events, v_roles, p_retreats_wanted,
    case when asked_training then p_training_ok end,
    case when asked_cert then p_cert_ok end,
    case when asked_lt then p_leadership_training_ok end,
    case when asked_prep then p_prep_ok end,
    case when asked_post then p_post_ok end,
    nullif(btrim(coalesce(p_notes, '')), ''), now(), now()
  )
  on conflict (survey_id, user_id) do update set
    available_event_ids = excluded.available_event_ids,
    role_type_ids = excluded.role_type_ids,
    retreats_wanted = excluded.retreats_wanted,
    training_ok = excluded.training_ok,
    cert_ok = excluded.cert_ok,
    leadership_training_ok = excluded.leadership_training_ok,
    prep_ok = excluded.prep_ok,
    post_ok = excluded.post_ok,
    notes = excluded.notes,
    updated_at = now();
end $function$;

update public.retreat_volunteer_survey_responses r
   set cert_ok = null
 where r.cert_ok is not null
   and not exists (
     select 1 from public.volunteer_role_types rt
      where rt.id = any(r.role_type_ids) and rt.retreat_leadership
   );

commit;

-- ---- Check it (read-only) ---------------------------------------------------------------------------
-- Expect 0:
--   select count(*) from public.retreat_volunteer_survey_responses r
--    where r.cert_ok is not null
--      and not exists (select 1 from public.volunteer_role_types rt
--                       where rt.id = any(r.role_type_ids) and rt.retreat_leadership);

-- =====================================================================================================
-- 2026-12-10  Retreat volunteer survey: briefing availability; who's asked about which training
-- =====================================================================================================
-- For each retreat someone says they're available for, the survey asks
-- whether they can make that retreat's all-team briefing, and, if they
-- chose a leadership role, its leadership team briefing (the standard
-- sessions, only once the retreat has a date for them).
-- 1. retreat_volunteer_survey_responses.briefings: the answers, as
--    {"<event id>": {"team_briefing": true, "leadership_briefing": false}}.
--    Earlier answers have none ('{}').
-- 2. my_retreat_volunteer_surveys() gives each retreat its briefings.
-- 3. submit_retreat_volunteer_survey() takes the answers (a new last
--    parameter, p_briefings), requires one for each briefing asked, and
--    keeps only those. The old ten-parameter version is dropped.
-- 4. The two training questions are now "Annual leadership team training"
--    (leadership_training_text/_ok, asked of leadership roles, as before)
--    and "Annual fishing instructor training" (training_text/_ok, which was
--    "Required trainings" for everyone, now asked only of people choosing
--    Fishing Instructor or Lead Fly Fishing Instructor). The survey's roles
--    carry their key so the form knows which those are. Earlier answers to
--    training_ok from people who chose neither are cleared.
--
-- No new tables. Safe to re-run. One transaction.

begin;

-- ---- 1. The answers --------------------------------------------------------------------------------
alter table public.retreat_volunteer_survey_responses
  add column if not exists briefings jsonb not null default '{}'::jsonb;

-- ---- 2. The survey, with each retreat's briefings --------------------------------------------------
create or replace function public.my_retreat_volunteer_surveys()
returns jsonb
language sql
security definer
set search_path to 'public'
stable
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id,
      'year', s.year,
      'region', rg.name,
      'intro', s.intro,
      'training_text', s.training_text,
      'cert_text', s.cert_text,
      'leadership_training_text', s.leadership_training_text,
      'prep_text', s.prep_text,
      'post_text', s.post_text,
      'answer_by', s.answer_by,
      'retreats', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', e.id, 'name', e.name, 'starts_at', e.starts_at,
                 'ends_at', e.ends_at, 'timezone', e.timezone,
                 'briefings', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'key', rs.standard_key, 'title', rs.title,
                            'starts_at', rs.starts_at, 'ends_at', rs.ends_at) order by rs.starts_at)
                     from public.retreat_sessions rs
                    where rs.event_id = e.id and rs.standard_key in ('leadership_briefing', 'team_briefing')
                 ), '[]'::jsonb)) order by e.starts_at)
          from public.events e
         where e.id in (select public.retreat_survey_event_ids(s.id))
      ), '[]'::jsonb),
      'roles', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', rt.id, 'key', rt.key, 'name', rt.name, 'leadership', rt.retreat_leadership) order by rt.sort_order)
          from public.volunteer_role_types rt
         where rt.id in (select public.retreat_survey_role_type_ids())
      ), '[]'::jsonb),
      'response', (
        select to_jsonb(x) - 'id' - 'survey_id' - 'user_id'
          from public.retreat_volunteer_survey_responses x
         where x.survey_id = s.id and x.user_id = auth.uid()
      )
    ) order by s.year, rg.sort_order), '[]'::jsonb)
    from public.retreat_volunteer_surveys s
    join public.regions rg on rg.id = s.region_id
   where auth.uid() is not null
     and s.opened_at is not null and s.closed_at is null
     and auth.uid() in (select public.retreat_survey_recipient_ids(s.id));
$function$;

-- ---- 3. Saving the answers -------------------------------------------------------------------------
drop function if exists public.submit_retreat_volunteer_survey(bigint, bigint[], bigint[], integer, boolean, boolean, boolean, boolean, boolean, text);

create or replace function public.submit_retreat_volunteer_survey(
  p_survey_id bigint,
  p_event_ids bigint[],
  p_role_type_ids bigint[],
  p_retreats_wanted integer,
  p_training_ok boolean,
  p_cert_ok boolean,
  p_leadership_training_ok boolean,
  p_prep_ok boolean,
  p_post_ok boolean,
  p_notes text,
  p_briefings jsonb
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  s public.retreat_volunteer_surveys;
  v_leader boolean;
  v_instructor boolean;
  v_events bigint[] := coalesce(p_event_ids, '{}');
  v_roles bigint[] := coalesce(p_role_type_ids, '{}');
  v_given jsonb := case when jsonb_typeof(p_briefings) = 'object' then p_briefings else '{}'::jsonb end;
  v_briefings jsonb;
  -- Blank text = not asked. training_text is the annual fishing instructor
  -- training, asked only of people choosing an instructor role. Leadership
  -- training, certifications, prep and post-retreat tasks are asked only of
  -- people choosing a leadership role.
  asked_training boolean;
  asked_cert boolean;
  asked_lt boolean;
  asked_prep boolean;
  asked_post boolean;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into s from public.retreat_volunteer_surveys where id = p_survey_id;
  if not found or s.opened_at is null then
    raise exception 'That survey isn''t open' using errcode = 'P0001';
  end if;
  if s.closed_at is not null then
    raise exception 'This survey has closed. Contact us if your availability has changed.' using errcode = 'P0001';
  end if;
  if v_uid not in (select public.retreat_survey_recipient_ids(p_survey_id)) then
    raise exception 'This survey isn''t one of yours' using errcode = '42501';
  end if;
  if not v_events <@ array(select public.retreat_survey_event_ids(p_survey_id)) then
    raise exception 'Choose from this survey''s retreats' using errcode = 'P0001';
  end if;
  if not v_roles <@ array(select public.retreat_survey_role_type_ids()) then
    raise exception 'Choose from the roles listed' using errcode = 'P0001';
  end if;
  if cardinality(v_events) > 0 and cardinality(v_roles) = 0 then
    raise exception 'Choose at least one role you''d like' using errcode = 'P0001';
  end if;
  if p_retreats_wanted is null or p_retreats_wanted < 0 or p_retreats_wanted > 20 then
    raise exception 'Say how many retreats you''d like to serve on' using errcode = 'P0001';
  end if;

  v_leader := exists (
    select 1 from public.volunteer_role_types where id = any(v_roles) and retreat_leadership
  );
  v_instructor := exists (
    select 1 from public.volunteer_role_types
     where id = any(v_roles) and key in ('fishing_instructor', 'lead_fly_fishing_instructor')
  );
  asked_training := v_instructor and coalesce(btrim(s.training_text), '') <> '';
  asked_cert := v_leader and coalesce(btrim(s.cert_text), '') <> '';
  asked_lt := v_leader and coalesce(btrim(s.leadership_training_text), '') <> '';
  asked_prep := v_leader and coalesce(btrim(s.prep_text), '') <> '';
  asked_post := v_leader and coalesce(btrim(s.post_text), '') <> '';
  if (asked_training and p_training_ok is null) or (asked_cert and p_cert_ok is null)
     or (asked_lt and p_leadership_training_ok is null) or (asked_prep and p_prep_ok is null)
     or (asked_post and p_post_ok is null) then
    raise exception 'Answer yes or no to each commitment' using errcode = 'P0001';
  end if;

  -- Briefings: for each retreat they're available for, the all-team
  -- briefing, and the leadership team briefing if they chose a leadership
  -- role (only the ones that retreat has a date for). Stored as
  -- {"<event id>": {"team_briefing": true, ...}}, only what was asked.
  if exists (
    select 1 from public.retreat_sessions rs
     where rs.event_id = any(v_events)
       and (rs.standard_key = 'team_briefing' or (v_leader and rs.standard_key = 'leadership_briefing'))
       and jsonb_typeof(v_given -> (rs.event_id::text) -> rs.standard_key) is distinct from 'boolean'
  ) then
    raise exception 'Say whether you can make each briefing' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_object_agg(x.event_id::text, x.answers), '{}'::jsonb) into v_briefings
    from (
      select rs.event_id, jsonb_object_agg(rs.standard_key, v_given -> (rs.event_id::text) -> rs.standard_key) as answers
        from public.retreat_sessions rs
       where rs.event_id = any(v_events)
         and (rs.standard_key = 'team_briefing' or (v_leader and rs.standard_key = 'leadership_briefing'))
       group by rs.event_id
    ) x;

  insert into public.retreat_volunteer_survey_responses as r (
    survey_id, user_id, available_event_ids, role_type_ids, retreats_wanted,
    training_ok, cert_ok, leadership_training_ok, prep_ok, post_ok, briefings, notes, submitted_at, updated_at
  ) values (
    p_survey_id, v_uid, v_events, v_roles, p_retreats_wanted,
    case when asked_training then p_training_ok end,
    case when asked_cert then p_cert_ok end,
    case when asked_lt then p_leadership_training_ok end,
    case when asked_prep then p_prep_ok end,
    case when asked_post then p_post_ok end,
    v_briefings,
    nullif(btrim(coalesce(p_notes, '')), ''), now(), now()
  )
  on conflict (survey_id, user_id) do update set
    available_event_ids = excluded.available_event_ids,
    role_type_ids = excluded.role_type_ids,
    retreats_wanted = excluded.retreats_wanted,
    training_ok = excluded.training_ok,
    cert_ok = excluded.cert_ok,
    leadership_training_ok = excluded.leadership_training_ok,
    prep_ok = excluded.prep_ok,
    post_ok = excluded.post_ok,
    briefings = excluded.briefings,
    notes = excluded.notes,
    updated_at = now();
end $function$;

revoke all on function public.submit_retreat_volunteer_survey(bigint, bigint[], bigint[], integer, boolean, boolean, boolean, boolean, boolean, text, jsonb) from public, anon;
grant execute on function public.submit_retreat_volunteer_survey(bigint, bigint[], bigint[], integer, boolean, boolean, boolean, boolean, boolean, text, jsonb) to authenticated;

-- ---- 4. Fishing instructor training is asked of instructors only ----------------------------------
update public.retreat_volunteer_survey_responses r
   set training_ok = null
 where r.training_ok is not null
   and not exists (
     select 1 from public.volunteer_role_types rt
      where rt.id = any(r.role_type_ids) and rt.key in ('fishing_instructor', 'lead_fly_fishing_instructor')
   );

commit;

notify pgrst, 'reload schema';

-- ---- Check it (read-only) ---------------------------------------------------------------------------
-- Expect one row, with jsonb as the last argument type:
--   select pg_get_function_identity_arguments(p.oid) from pg_proc p
--    where p.proname = 'submit_retreat_volunteer_survey';
