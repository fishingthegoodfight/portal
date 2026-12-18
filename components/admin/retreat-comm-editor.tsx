"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { saveCommTemplateAction, saveRetreatCommAction } from "@/lib/actions/retreat-comms";
import {
  ANCHOR_LABELS,
  COMM_ANCHORS,
  CONDITION_LABELS,
  describeTiming,
  fixInstant,
  INSTANT_ANCHORS,
  isInstantAnchor,
  isMeetingAnchor,
  LEADERSHIP_ROLES,
  MEETING_ANCHORS,
  OFFSET_MINUTES_MAX,
  TEXT_MAX,
  validateCommContent,
  type CommAnchor,
  type CommCondition,
  type CommContent,
} from "@/lib/retreat-comms";
import { applyMerge, fieldLabel, MERGE_GROUPS, personalEmailHtml, plainText, textSignOff, type MergeValues } from "@/lib/retreat-comm-merge";
import { AUDIENCE_LABELS, RETREAT_AUDIENCES, type RetreatAudience } from "@/lib/retreats";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useMessageFormatting } from "@/components/admin/message-formatting";

export type EditorTarget =
  | { kind: "template"; id: number | null }
  | { kind: "retreat"; eventId: number; templateId: number | null; commId: number | null };

const GROUP_LABELS: Record<RetreatAudience, string> = {
  ...AUDIENCE_LABELS,
  volunteers: "All volunteers",
};

const numberOrNull = (v: string): number | null => (v.trim() === "" ? null : Number(v));

/** Writing one communication: who, when, from whom, and the message, with
 * a Preview tab that shows it filled in. */
export function CommEditor({
  target,
  initial,
  roles,
  defaultSenderName,
  sampleValues,
  senderValues,
  sampleLabel,
  doneHref,
}: {
  target: EditorTarget;
  initial: CommContent;
  /** Retreat roles that exist: key and name. */
  roles: { key: string; name: string }[];
  defaultSenderName: string | null;
  /** What the preview fills in with. */
  sampleValues: MergeValues;
  /** The sender fields for each "From" choice. */
  senderValues: Record<string, MergeValues>;
  sampleLabel: string;
  doneHref: string;
}) {
  const router = useRouter();
  const [c, setC] = useState<CommContent>(initial);
  const [repeat, setRepeat] = useState(initial.repeat_every_days != null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const lastFocus = useRef<"subject" | "body">("body");
  const [field, setField] = useState("");
  const [tab, setTab] = useState<"write" | "preview">("write");

  const set = <K extends keyof CommContent>(key: K, value: CommContent[K]) => setC((prev) => ({ ...prev, [key]: value }));
  const content: CommContent = fixInstant(
    repeat && c.offset_minutes == null ? c : { ...c, repeat_every_days: null, repeat_until_days: null },
  );
  const instant = isInstantAnchor(c.anchor);
  const roleKeys = useMemo(() => new Set(roles.map((r) => r.key)), [roles]);
  const problem = validateCommContent(content, roleKeys);

  const preview = useMemo(() => {
    const values = { ...sampleValues, ...senderValues[content.sender] };
    const body = applyMerge(content.body, values);
    const subject = applyMerge(content.subject, values);
    const missing = [...new Set([...(content.channel === "email" ? subject.missing : []), ...body.missing])];
    return {
      subject: subject.text,
      html: content.channel === "email" ? personalEmailHtml(body.text) : null,
      text: `${plainText(body.text)}\n${textSignOff(values.sender_first_name)}`,
      missing,
    };
  }, [content.body, content.subject, content.channel, content.sender, sampleValues, senderValues]);

  const insertField = (key: string) => {
    const token = `{${key}}`;
    const useSubject = lastFocus.current === "subject" && content.channel === "email";
    const el = useSubject ? subjectRef.current : bodyRef.current;
    const prop = useSubject ? "subject" : "body";
    const value = c[prop];
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    set(prop, value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const result =
      target.kind === "template"
        ? await saveCommTemplateAction(target.id, content)
        : await saveRetreatCommAction(target.eventId, { templateId: target.templateId, commId: target.commId }, content);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    router.push(doneHref);
    router.refresh();
  };

  const formatting = useMessageFormatting({
    textareaRef: bodyRef,
    value: c.body,
    onChange: (body) => set("body", body),
    textOnly: c.channel === "text",
  });

  const toggle = <T extends string>(list: T[], value: T, on: boolean): T[] =>
    on ? [...new Set([...list, value])] : list.filter((v) => v !== value);

  const tabClass = (t: "write" | "preview") =>
    `-mb-px border-b-2 px-3 py-1.5 text-sm font-medium ${
      tab === t ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
    }`;

  return (
    <div className="flex flex-col gap-6">
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="comm_name">Name (only admins see it)</Label>
          <Input id="comm_name" value={c.name} onChange={(e) => set("name", e.target.value)} placeholder="Packing list" />
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Send as</legend>
          <div className="flex gap-4 text-sm">
            {(["email", "text"] as const).map((ch) => (
              <label key={ch} className="flex items-center gap-2">
                <input type="radio" name="channel" checked={c.channel === ch} onChange={() => set("channel", ch)} />
                {ch === "email" ? "Email" : "Text message"}
              </label>
            ))}
          </div>
          {c.channel === "text" && (
            <p className="text-xs text-muted-foreground">
              Texts go from the FTGF texting number and end with the sender&apos;s sign-off. Anyone who hasn&apos;t agreed to texts gets it by email instead. Replies are passed on to the sender (by text if they&apos;ve agreed to texts, otherwise by email).
            </p>
          )}
        </fieldset>

        {instant ? (
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium">To</p>
            <p className="text-sm text-muted-foreground">
              {c.anchor === "confirmed"
                ? "The person whose registration was just confirmed (as they register, or when they pay to take a spot)."
                : "The person who just joined the waitlist."}
            </p>
          </div>
        ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">To (everyone ticked; each person gets one copy)</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {RETREAT_AUDIENCES.map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm">
                <Checkbox checked={c.audiences.includes(a)} onCheckedChange={(v) => set("audiences", toggle(c.audiences, a, v === true))} />
                {GROUP_LABELS[a]}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Or particular roles:</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {roles.map((r) => (
              <label key={r.key} className="flex items-center gap-2 text-sm">
                <Checkbox checked={c.role_keys.includes(r.key)} onCheckedChange={(v) => set("role_keys", toggle(c.role_keys, r.key, v === true))} />
                {r.name}
              </label>
            ))}
          </div>
          <div className="mt-1 grid gap-1.5">
            <Label htmlFor="comm_condition" className="text-xs">Only some of them</Label>
            <Select
              id="comm_condition"
              value={c.condition ?? ""}
              onChange={(e) => set("condition", (e.target.value || null) as CommCondition | null)}
            >
              <option value="">Everyone ticked</option>
              {(Object.keys(CONDITION_LABELS) as CommCondition[]).map((k) => (
                <option key={k} value={k}>
                  {CONDITION_LABELS[k]}
                </option>
              ))}
            </Select>
          </div>
        </fieldset>
        )}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">When</legend>
          {(() => {
            const directionSelect = (
              <Select
                aria-label="Before or after"
                className="w-24"
                value={c.direction}
                onChange={(e) => set("direction", e.target.value as "before" | "after")}
                disabled={c.anchor === "registration"}
              >
                <option value="before">before</option>
                <option value="after">after</option>
              </Select>
            );
            const anchorSelect = (
              <Select
                aria-label="Counted from"
                className="w-60"
                value={c.anchor}
                onChange={(e) => {
                  const anchor = e.target.value as CommAnchor;
                  if (isInstantAnchor(anchor)) setRepeat(false);
                  setC((prev) =>
                    fixInstant({
                      ...prev,
                      anchor,
                      direction: anchor === "registration" ? "after" : prev.direction,
                      offset_minutes: isMeetingAnchor(anchor) ? prev.offset_minutes : null,
                      // Leaving "as someone registers": back to everyday choices.
                      ...(isInstantAnchor(prev.anchor) && !isInstantAnchor(anchor) ? { catch_up: true } : {}),
                    }),
                  );
                }}
              >
                <optgroup label="The retreat">
                  {COMM_ANCHORS.filter((a) => !isMeetingAnchor(a) && !isInstantAnchor(a)).map((a) => (
                    <option key={a} value={a}>
                      {ANCHOR_LABELS[a]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Online meetings">
                  {MEETING_ANCHORS.map((a) => (
                    <option key={a} value={a}>
                      {ANCHOR_LABELS[a]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Right away, as someone registers">
                  {INSTANT_ANCHORS.map((a) => (
                    <option key={a} value={a}>
                      {ANCHOR_LABELS[a]}
                    </option>
                  ))}
                </optgroup>
              </Select>
            );
            const minutes = c.offset_minutes;
            if (instant) {
              return (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>Right away, when</span>
                  {anchorSelect}
                </div>
              );
            }
            return (
              <>
                {isMeetingAnchor(c.anchor) && (
                  <div className="flex flex-wrap gap-4 text-sm">
                    <label className="flex items-center gap-2">
                      <input type="radio" name="timing_kind" checked={minutes == null} onChange={() => set("offset_minutes", null)} />
                      On a day, at a time of day
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="timing_kind"
                        checked={minutes != null}
                        onChange={() => {
                          setRepeat(false);
                          setC((prev) => ({ ...prev, offset_minutes: 60, direction: "before" }));
                        }}
                      />
                      Hours and minutes from when it starts
                    </label>
                  </div>
                )}
                {minutes != null && isMeetingAnchor(c.anchor) ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Input
                      aria-label="Hours"
                      inputMode="numeric"
                      className="w-16"
                      value={String(Math.floor(minutes / 60))}
                      onChange={(e) =>
                        set("offset_minutes", Math.min(OFFSET_MINUTES_MAX, Number(e.target.value.replace(/\D/g, "") || 0) * 60 + (minutes % 60)))
                      }
                    />
                    <span>hours</span>
                    <Input
                      aria-label="Minutes"
                      inputMode="numeric"
                      className="w-16"
                      value={String(minutes % 60)}
                      onChange={(e) =>
                        set("offset_minutes", Math.floor(minutes / 60) * 60 + Math.min(59, Number(e.target.value.replace(/\D/g, "") || 0)))
                      }
                    />
                    <span>minutes</span>
                    {directionSelect}
                    {anchorSelect}
                    <span>starts</span>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Input
                      aria-label="Days"
                      inputMode="numeric"
                      className="w-20"
                      value={String(c.offset_days)}
                      onChange={(e) => set("offset_days", Number(e.target.value.replace(/\D/g, "") || 0))}
                    />
                    <span>days</span>
                    {directionSelect}
                    {anchorSelect}
                    <span>at</span>
                    <Input aria-label="Time" type="time" className="w-32" value={c.send_time} onChange={(e) => set("send_time", e.target.value)} />
                  </div>
                )}
              </>
            );
          })()}
          {instant ? (
            <p className="text-xs text-muted-foreground">
              Sent the moment it happens, to that person only. While automatic sending is off, or if this one would be held
              (no sender, an empty field), the standard registration email goes instead so they still hear from us.
            </p>
          ) : (
          <p className="text-xs text-muted-foreground">
            {c.offset_minutes != null
              ? "Counted from the meeting's start time. If the meeting moves, it goes again for the new time, and it never goes once the meeting has started."
              : isMeetingAnchor(c.anchor)
                ? "0 days means the day of the meeting. The time is the retreat's local time. It never goes once the meeting has started."
                : "0 days means the same day. The time is the retreat's local time."}
          </p>
          )}
          {c.offset_minutes == null && !instant && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={repeat}
                onCheckedChange={(v) => {
                  setRepeat(v === true);
                  if (v === true && c.repeat_every_days == null) {
                    setC((prev) => ({
                      ...prev,
                      repeat_every_days: 2,
                      repeat_until_days: prev.direction === "before" ? Math.max(0, prev.offset_days - 4) : prev.offset_days + 4,
                    }));
                  }
                }}
              />
              Repeat it
            </label>
          )}
          {repeat && c.offset_minutes == null && !instant && (
            <div className="flex flex-wrap items-center gap-2 pl-6 text-sm">
              <span>every</span>
              <Input
                aria-label="Every how many days"
                inputMode="numeric"
                className="w-16"
                value={c.repeat_every_days == null ? "" : String(c.repeat_every_days)}
                onChange={(e) => set("repeat_every_days", numberOrNull(e.target.value.replace(/\D/g, "")))}
              />
              <span>days, until</span>
              <Input
                aria-label="Until how many days"
                inputMode="numeric"
                className="w-16"
                value={c.repeat_until_days == null ? "" : String(c.repeat_until_days)}
                onChange={(e) => set("repeat_until_days", numberOrNull(e.target.value.replace(/\D/g, "")))}
              />
              <span>days {c.direction}</span>
            </div>
          )}
          {!instant && (
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={c.catch_up} onCheckedChange={(v) => set("catch_up", v === true)} />
            <span>
              Catch up people who join late
              <span className="block text-xs text-muted-foreground">
                Someone who registers or is added after it went out gets it straight away. Untick for things that only make sense on the day (&ldquo;see you tomorrow!&rdquo;).
              </span>
            </span>
          </label>
          )}
          {!problem && <p className="text-xs text-muted-foreground">Goes out {describeTiming(content)}.</p>}
        </fieldset>

        <div className="grid gap-1.5">
          <Label htmlFor="comm_sender">From</Label>
          <Select id="comm_sender" value={c.sender} onChange={(e) => set("sender", e.target.value)}>
            <option value="default">{defaultSenderName ? `${defaultSenderName} (default sender)` : "The default sender"}</option>
            {LEADERSHIP_ROLES.map((r) => (
              <option key={r.key} value={r.key}>
                The retreat&apos;s {r.label}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground">
            From a role: it shows their name, and replies go to them. If nobody has that role at a retreat, it&apos;s held and you&apos;re told.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <div role="tablist" aria-label="Message" className="flex gap-1 border-b">
            <button type="button" role="tab" aria-selected={tab === "write"} className={tabClass("write")} onClick={() => setTab("write")}>
              Write
            </button>
            <button type="button" role="tab" aria-selected={tab === "preview"} className={tabClass("preview")} onClick={() => setTab("preview")}>
              Preview
            </button>
          </div>

          {tab === "write" ? (
            <>
            <div className="flex flex-col gap-1.5 rounded-md border p-3">
              <Label htmlFor="comm_field">Insert a merge field</Label>
              <div className="flex gap-2">
                <Select id="comm_field" value={field} onChange={(e) => setField(e.target.value)}>
                  <option value="">Choose a field…</option>
                  {MERGE_GROUPS.map((g) => (
                    <optgroup key={g.label} label={g.label}>
                      {g.fields.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
                <Button type="button" variant="outline" disabled={!field} onClick={() => insertField(field)}>
                  Insert
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Goes where the cursor was. Wrap a part in <code>{"{if lodging_address}"}</code> … <code>{"{/if}"}</code> to include it only when that field has a value (or <code>{"{if not …}"}</code> for when it doesn&apos;t). The link button also takes a merge field as the address, like <code>{"{photos_link}"}</code>.
              </p>
            </div>

            {c.channel === "email" && (
              <div className="grid gap-1.5">
                <Label htmlFor="comm_subject">Subject</Label>
                <Input
                  id="comm_subject"
                  ref={subjectRef}
                  value={c.subject}
                  onFocus={() => (lastFocus.current = "subject")}
                  onChange={(e) => set("subject", e.target.value)}
                />
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor="comm_body">Message</Label>
              {formatting.toolbar}
              <Textarea
                id="comm_body"
                ref={bodyRef}
                rows={c.channel === "text" ? 6 : 16}
                value={c.body}
                onFocus={() => (lastFocus.current = "body")}
                onKeyDown={formatting.onKeyDown}
                onChange={(e) => set("body", e.target.value)}
                placeholder={c.channel === "email" ? "Hi {first_name},\n\n…\n\n{signature}" : "Hi {first_name}! …"}
              />
              {c.channel === "email" ? (
                <p className="text-xs text-muted-foreground">
                  Select words and use the buttons, or type the marks yourself: <code>**bold**</code>, <code>*italic*</code>, <code>__underline__</code>, <code>[words](https://…)</code>, and <code>- </code>, <code>1. </code> or <code># </code> at the start of a line for a bullet, numbered item or heading. A blank line starts a new paragraph. Preview shows how it will look.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {c.body.length} / {TEXT_MAX} characters as written (merge fields change the length).
                </p>
              )}
            </div>
            </>
          ) : (
            <div role="tabpanel" className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{sampleLabel}</p>
              <div className="rounded-md border bg-white p-4 text-black">
                {c.channel === "email" ? (
                  <>
                    <p className="mb-3 border-b pb-2 text-sm font-semibold">{preview.subject || "(no subject)"}</p>
                    {/* Built by personalEmailHtml: every value is escaped. */}
                    <iframe title="Email preview" className="h-[32rem] w-full" sandbox="" srcDoc={preview.html ?? ""} />
                  </>
                ) : (
                  <p className="max-w-xs whitespace-pre-wrap rounded-2xl bg-stone-200 px-3 py-2 text-sm">{preview.text}</p>
                )}
              </div>
            </div>
          )}
        </div>

        {preview.missing.length > 0 && (
          <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            ⚠ Empty here: {preview.missing.map(fieldLabel).join(", ")}. A message with an empty field is held, not sent.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={busy || problem != null}>
            {busy ? "Saving..." : "Save"}
          </Button>
          <Button type="button" variant="ghost" onClick={() => router.push(doneHref)}>
            Cancel
          </Button>
          {problem && <span className="text-sm text-muted-foreground">{problem}</span>}
          {error && <span className="text-sm text-red-500">{error}</span>}
        </div>
      </form>

    </div>
  );
}
