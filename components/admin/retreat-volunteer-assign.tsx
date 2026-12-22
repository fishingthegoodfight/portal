"use client";

import { PersonAvatar } from "@/components/person-avatar";
import { initialsOf } from "@/lib/profile-photos";
import { useMemo, useState } from "react";

import {
  assignAction,
  assignmentToRosterAction,
  remindAssignmentsAction,
  removeAssignmentAction,
} from "@/lib/actions/retreat-volunteers";
import { approveRoleAction, revokeRoleAction } from "@/lib/actions/volunteer-admin";
import { ASSIGNMENT_STATUS_LABELS, rosterProblemText, type AssignmentStatus } from "@/lib/retreat-volunteers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Feedback, useRun } from "@/components/admin/retreat-volunteer-surveys";

export type BoardRole = { id: number; name: string; leadership: boolean; requiresCert: boolean; inSurvey: boolean };

export type OtherAssignment = {
  eventName: string;
  dates: string;
  role: string;
  status: AssignmentStatus;
  daysApart: number;
  backToBack: boolean;
};

export type BoardPerson = {
  id: string;
  name: string;
  email: string | null;
  chapter: string | null;
  /** Their home chapter's region, when it isn't this retreat's. */
  otherRegion: string | null;
  /** Their survey answer for this year (their region's survey, else any). */
  response: {
    surveyRegion: string;
    availableHere: boolean;
    rolesWanted: number[];
    wanted: number;
    saidNoTo: string[];
    /** Retreat therapists: the training or post-retreat group they haven't answered. */
    notConfirmed: string[];
    notes: string | null;
    /** Told us (or an admin marked) they're not serving on any retreat this year. */
    notServing: boolean;
  } | null;
  /** role type id → active approval id */
  approvals: Record<number, number>;
  /** Live assignments this year, every retreat (this one included). */
  assignedThisYear: number;
  others: OtherAssignment[];
  here: {
    id: number;
    status: AssignmentStatus;
    roleId: number;
    onRoster: boolean;
    rosterProblem: string | null;
    declineReason: string | null;
  } | null;
  registered: boolean;
  certCurrent: boolean;
  photoUrl: string | null;
};

export function AssignmentBoard({
  eventId,
  year,
  roles,
  people,
}: {
  eventId: number;
  year: number;
  roles: BoardRole[];
  people: BoardPerson[];
}) {
  const [query, setQuery] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const live = (p: BoardPerson) => p.here && ["proposed", "sent", "confirmed"].includes(p.here.status);

  const team = people.filter(live);
  const declined = people.filter((p) => p.here?.status === "declined");
  const available = people
    .filter((p) => !live(p) && p.here?.status !== "declined" && (p.response?.availableHere || extra.includes(p.id)))
    .sort((a, b) => remaining(b) - remaining(a) || a.name.localeCompare(b.name));

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return people
      .filter((p) => !live(p) && !p.response?.availableHere && !extra.includes(p.id))
      .filter((p) => p.name.toLowerCase().includes(q) || (p.email ?? "").toLowerCase().includes(q))
      .slice(0, 8);
  }, [query, people, extra]);

  const roleCounts = roles
    .map((r) => {
      const mine = team.filter((p) => p.here!.roleId === r.id);
      return {
        role: r,
        confirmed: mine.filter((p) => p.here!.status === "confirmed").length,
        waiting: mine.filter((p) => p.here!.status === "sent").length,
        proposed: mine.filter((p) => p.here!.status === "proposed").length,
      };
    })
    .filter((c) => c.confirmed + c.waiting + c.proposed > 0);

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Team ({team.length})</h2>
        {roleCounts.length > 0 && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {roleCounts.map((c) => (
              <li key={c.role.id}>
                <span className="font-medium text-foreground">{c.role.name}</span>: {c.confirmed} confirmed
                {c.waiting ? `, ${c.waiting} waiting` : ""}
                {c.proposed ? `, ${c.proposed} not emailed` : ""}
              </li>
            ))}
          </ul>
        )}
        {team.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody assigned yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {[...team]
              .sort((a, b) => roleOrder(roles, a.here!.roleId) - roleOrder(roles, b.here!.roleId) || a.name.localeCompare(b.name))
              .map((p) => (
                <PersonRow key={p.id} person={p} eventId={eventId} year={year} roles={roles} />
              ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Available ({available.length})</h2>
        <p className="text-sm text-muted-foreground">
          Said on the survey they can do this retreat (and anyone you&apos;ve added below). Most retreats still wanted first.
        </p>
        {available.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nobody left to assign.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {available.map((p) => (
              <PersonRow key={p.id} person={p} eventId={eventId} year={year} roles={roles} />
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-2 rounded-md border p-3">
          <Label htmlFor="assign_other">Someone else (another region, or didn&apos;t list this retreat)</Label>
          <Input id="assign_other" className="max-w-sm" placeholder="Name or email" value={query} onChange={(e) => setQuery(e.target.value)} />
          {matches.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm">
              {matches.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="text-muted-foreground">{p.chapter ?? "No chapter"}</span>
                  {p.response?.notServing ? (
                    <Badge variant="outline">Not serving this year</Badge>
                  ) : (
                    p.response && !p.response.availableHere && <Badge variant="outline">Didn&apos;t list this retreat</Badge>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setExtra((x) => [...x, p.id]);
                      setQuery("");
                    }}
                  >
                    Show to assign
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {query.trim().length >= 2 && matches.length === 0 && (
            <p className="text-sm text-muted-foreground">No approved volunteer by that name who isn&apos;t shown already.</p>
          )}
        </div>
      </section>

      {declined.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Declined ({declined.length})</h2>
          <ul className="flex flex-col gap-2">
            {declined.map((p) => (
              <PersonRow key={p.id} person={p} eventId={eventId} year={year} roles={roles} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const remaining = (p: BoardPerson) => (p.response ? p.response.wanted - p.assignedThisYear : -99);
const roleOrder = (roles: BoardRole[], id: number) => {
  const i = roles.findIndex((r) => r.id === id);
  return i < 0 ? 999 : i;
};

function PersonRow({
  person: p,
  eventId,
  year,
  roles,
}: {
  person: BoardPerson;
  eventId: number;
  year: number;
  roles: BoardRole[];
}) {
  const { busy, error, notice, run } = useRun();
  const [editingRoles, setEditingRoles] = useState(false);
  const approvedIds = roles.filter((r) => p.approvals[r.id] != null).map((r) => r.id);
  const liveHere = p.here && ["proposed", "sent", "confirmed"].includes(p.here.status) ? p.here : null;
  const defaultRole =
    liveHere?.roleId ?? p.response?.rolesWanted.find((id) => approvedIds.includes(id)) ?? approvedIds[0] ?? null;
  const [roleId, setRoleId] = useState(defaultRole == null ? "" : String(defaultRole));
  const [overriding, setOverriding] = useState(false);
  const [reason, setReason] = useState("");

  const backToBack = p.others.filter((o) => o.backToBack);
  const wanted = p.response?.wanted;
  const diff = wanted == null ? null : wanted - p.assignedThisYear;
  const role = liveHere ? roles.find((r) => r.id === liveHere.roleId) : null;

  return (
    <li className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <PersonAvatar url={p.photoUrl} initials={initialsOf(null, null, p.name)} size={36} />
            <a href={`/protected/admin/people/${p.id}`} className="font-medium underline-offset-4 hover:underline">
              {p.name}
            </a>
            <span className="text-muted-foreground">{p.chapter ?? "No chapter"}</span>
            {p.otherRegion && <Badge variant="outline">{p.otherRegion}</Badge>}
            {liveHere && (
              <Badge variant={liveHere.status === "confirmed" ? "default" : "outline"}>
                {role?.name ?? "?"} · {ASSIGNMENT_STATUS_LABELS[liveHere.status]}
              </Badge>
            )}
            {p.here?.status === "declined" && <Badge variant="destructive">Declined</Badge>}
          </span>
          <span className="text-muted-foreground">
            {p.response ? (
              <>
                Wants {wanted} {wanted === 1 ? "retreat" : "retreats"} · assigned {p.assignedThisYear} in {year}
                {diff != null && (
                  <span className={diff < 0 ? "text-amber-700 dark:text-amber-400" : diff === 0 ? "" : "text-green-700 dark:text-green-400"}>
                    {" "}
                    · {diff > 0 ? `${diff} more wanted` : diff === 0 ? "that's all they wanted" : `${-diff} over what they wanted`}
                  </span>
                )}
              </>
            ) : (
              <>No survey answer · assigned {p.assignedThisYear} in {year}</>
            )}
          </span>
          {p.response && (
            <span>
              <span className="text-muted-foreground">Would like: </span>
              {p.response.rolesWanted.length === 0
                ? "—"
                : p.response.rolesWanted
                    .map((id) => roles.find((r) => r.id === id)?.name ?? "?")
                    .join(", ")}
            </span>
          )}
          <span className="flex flex-wrap items-center gap-1">
            <span className="text-muted-foreground">Approved: </span>
            {approvedIds.length === 0 ? (
              <span className="text-amber-700 dark:text-amber-400">no retreat roles</span>
            ) : (
              approvedIds.map((id) => (
                <Badge key={id} variant="secondary">
                  {roles.find((r) => r.id === id)?.name}
                </Badge>
              ))
            )}
            <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => setEditingRoles((v) => !v)}>
              {editingRoles ? "Done" : "Change"}
            </Button>
          </span>
          {editingRoles && (
            <div className="flex flex-wrap gap-1">
              {roles.map((r) => {
                const approvalId = p.approvals[r.id];
                const on = approvalId != null;
                return (
                  <Button
                    key={r.id}
                    size="sm"
                    variant={on ? "default" : "outline"}
                    className="h-7"
                    disabled={busy}
                    aria-pressed={on}
                    onClick={() =>
                      run(async () => {
                        const res = on ? await revokeRoleAction(approvalId) : await approveRoleAction(p.id, r.id, false);
                        return res.ok ? { ok: true, data: null } : res;
                      })
                    }
                  >
                    {on ? "✓ " : ""}
                    {r.name}
                  </Button>
                );
              })}
            </div>
          )}
          {backToBack.map((o) => (
            <span key={o.eventName} className="text-red-600 dark:text-red-400">
              Back to back: {o.eventName} ({o.dates}) as {o.role}, {o.daysApart} days apart
              {o.status !== "confirmed" ? ` (${ASSIGNMENT_STATUS_LABELS[o.status].toLowerCase()})` : ""}
            </span>
          ))}
          {p.others.filter((o) => !o.backToBack).length > 0 && (
            <span className="text-muted-foreground">
              Also: {p.others.filter((o) => !o.backToBack).map((o) => `${o.eventName} (${o.dates})`).join("; ")}
            </span>
          )}
          {p.response && p.response.saidNoTo.length > 0 && (
            <span className="text-amber-700 dark:text-amber-400">Said no to: {p.response.saidNoTo.join(", ")}</span>
          )}
          {p.response && p.response.notConfirmed.length > 0 && (
            <span className="text-amber-700 dark:text-amber-400">Hasn&apos;t confirmed: {p.response.notConfirmed.join(", ")}</span>
          )}
          {p.response?.notServing ? (
            <span className="text-amber-700 dark:text-amber-400">Not serving on any retreat this year ({p.response.surveyRegion} survey)</span>
          ) : p.response && !p.response.availableHere && (
            <span className="text-amber-700 dark:text-amber-400">Didn&apos;t list this retreat on the {p.response.surveyRegion} survey</span>
          )}
          {role?.requiresCert && !p.certCurrent && (
            <span className="text-amber-700 dark:text-amber-400">No current First Aid/CPR/AED on file</span>
          )}
          {!p.registered && <span className="text-amber-700 dark:text-amber-400">Hasn&apos;t completed volunteer registration</span>}
          {p.response?.notes && <span className="text-muted-foreground">“{p.response.notes}”</span>}
          {p.here?.status === "declined" && p.here.declineReason && (
            <span className="text-muted-foreground">Their reason: “{p.here.declineReason}”</span>
          )}
          {liveHere?.status === "confirmed" && !liveHere.onRoster && (
            <span className="text-amber-700 dark:text-amber-400">
              {rosterProblemText(liveHere.rosterProblem, "admin") ?? "Not on the roster (taken off there?)."}
            </span>
          )}
        </div>

        <div className="flex flex-col items-end gap-2">
          {p.here?.status !== "confirmed" && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Select className="h-8 w-52" value={roleId} onChange={(e) => setRoleId(e.target.value)} aria-label={`Role for ${p.name}`}>
                {roleId === "" && <option value="">Choose a role</option>}
                {roles.map((r) => (
                  <option key={r.id} value={r.id} disabled={p.approvals[r.id] == null}>
                    {r.name}
                    {p.approvals[r.id] == null ? " (not approved)" : ""}
                  </option>
                ))}
              </Select>
              <Button
                size="sm"
                disabled={busy || !roleId || (liveHere?.roleId === Number(roleId))}
                onClick={() => run(() => assignAction(eventId, p.id, Number(roleId)))}
              >
                {liveHere ? "Change role" : p.here?.status === "declined" ? "Assign again" : "Assign"}
              </Button>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {liveHere?.status === "sent" && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => remindAssignmentsAction(year, p.id))}>
                Send a reminder
              </Button>
            )}
            {liveHere?.status === "confirmed" && !liveHere.onRoster && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => assignmentToRosterAction(liveHere.id))}>
                Try the roster again
              </Button>
            )}
            {liveHere?.status === "confirmed" && !liveHere.onRoster && liveHere.rosterProblem && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setOverriding((v) => !v)}>
                Add anyway…
              </Button>
            )}
            {(liveHere || p.here?.status === "declined") && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (liveHere && liveHere.status !== "proposed" && !window.confirm(`Take ${p.name} off this retreat? They'll be emailed.`)) return;
                  run(() => removeAssignmentAction(p.here!.id));
                }}
              >
                {p.here?.status === "declined" ? "Clear" : "Remove"}
              </Button>
            )}
          </div>
        </div>
      </div>

      {overriding && liveHere && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const reasons =
              liveHere.rosterProblem === "practical_check_required"
                ? { practicalCheck: reason }
                : liveHere.rosterProblem === "registration_required"
                  ? { registration: reason }
                  : { registration: reason, practicalCheck: reason };
            run(() => assignmentToRosterAction(liveHere.id, reasons), () => setOverriding(false));
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={`reason_${p.id}`}>Reason (recorded on their sign-up)</Label>
            <Input id={`reason_${p.id}`} className="w-80" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <Button type="submit" size="sm" disabled={busy || !reason.trim()}>
            Add to the roster
          </Button>
        </form>
      )}
      <Feedback error={error} notice={notice} />
    </li>
  );
}
