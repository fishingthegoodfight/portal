"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, X } from "lucide-react";

import { saveTherapistProfileAction } from "@/lib/actions/therapist";
import { uploadW9, W9FileInput } from "@/components/therapist-w9";
import {
  ACCEPTING_LABELS,
  APPROACHES,
  CONTACT_FIRST_LABELS,
  FOCUS_AREAS,
  MAX_FOCUS_AREAS,
  PAYMENT_METHOD_CHOICES,
  SEES,
  THERAPIST_HOME,
  type Accepting,
  type ContactFirst,
  type TherapistProfileInput,
} from "@/lib/therapist-directory";
import { currentScholarshipTerms, SCHOLARSHIP_TERMS_VERSION } from "@/lib/therapy-terms";
import { US_STATE_NAMES } from "@/lib/us-states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

const STATES = Object.keys(US_STATE_NAMES);
const TEXT_MAX = 700;

function Section({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-4 rounded-md border p-4">
      <legend className="px-1 text-base font-semibold">{title}</legend>
      {hint && <p className="-mt-2 text-sm text-muted-foreground">{hint}</p>}
      {children}
    </fieldset>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Check({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={cn("flex items-start gap-2 text-sm", disabled && "opacity-50")}>
      <Checkbox className="mt-0.5" checked={checked} disabled={disabled} onCheckedChange={(c) => onChange(c === true)} />
      <span>{children}</span>
    </label>
  );
}

/** Yes / No (unanswered = null). */
function YesNo({ name, label, value, onChange }: { name: string; label: string; value: boolean | null; onChange: (v: boolean) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex gap-2">
        {([true, false] as const).map((v) => (
          <label
            key={String(v)}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm",
              value === v && "border-foreground bg-accent",
            )}
          >
            <input type="radio" name={name} checked={value === v} onChange={() => onChange(v)} />
            {v ? "Yes" : "No"}
          </label>
        ))}
      </div>
    </div>
  );
}

function StateSelect({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">State…</option>
      {STATES.map((code) => (
        <option key={code} value={code}>
          {code}
        </option>
      ))}
    </Select>
  );
}

/**
 * The therapist onboarding form: the directory profile (section 1) and the
 * FTGF scholarship (section 2). The same form edits it later. Saving a new
 * profile, or changing a verified one's name or licenses, sends it to be
 * verified (the database decides).
 */
export function TherapistProfileForm({
  initial,
  inviteToken,
  inviteFrom,
  isNew,
  photo,
  userId,
  w9OnFile,
}: {
  /** Their own id: the folder their W-9 uploads to. */
  userId: string;
  /** A W-9 already received: when it was uploaded ("" if it came by email
   * before uploads), or null when there isn't one (or it needs replacing). */
  w9OnFile: { uploadedAt: string } | null;
  initial: TherapistProfileInput;
  inviteToken: string | null;
  /** "Mike M." when a member invited them. */
  inviteFrom: string | null;
  isNew: boolean;
  /** The profile photo editor, shown with the "show my photo" choice. */
  photo: React.ReactNode;
}) {
  const router = useRouter();
  const [f, setF] = useState<TherapistProfileInput>(initial);
  const [compactText, setCompactText] = useState(initial.compact_states.join(", "));
  // A new profile starts unanswered; a saved one shows its answer.
  const [schAnswered, setSchAnswered] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [w9File, setW9File] = useState<File | null>(null);

  const set = <K extends keyof TherapistProfileInput>(key: K, value: TherapistProfileInput[K]) =>
    setF((prev) => ({ ...prev, [key]: value }));
  const toggleIn = (key: "focus_areas" | "approaches" | "sees", value: string, on: boolean) =>
    setF((prev) => ({ ...prev, [key]: on ? [...prev[key], value] : prev[key].filter((v) => v !== value) }));

  const setLicense = (i: number, key: keyof TherapistProfileInput["licenses"][number], value: string) =>
    setF((prev) => ({ ...prev, licenses: prev.licenses.map((l, j) => (j === i ? { ...l, [key]: value } : l)) }));
  const setOffice = (i: number, key: keyof TherapistProfileInput["offices"][number], value: string) =>
    setF((prev) => ({ ...prev, offices: prev.offices.map((o, j) => (j === i ? { ...o, [key]: value } : o)) }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const compact = compactText
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const unknown = compact.filter((s) => !STATES.includes(s));
    if (unknown.length) {
      setError(`Unknown state code: ${unknown.join(", ")}. Use two letters, like WY.`);
      return;
    }
    if (f.accepts_scholarship && f.liability_insurance !== true) {
      setError("Professional liability insurance is required to see FTGF scholarship clients.");
      return;
    }
    if (f.accepts_scholarship && !f.liability_expires_on) {
      setError("Add the date your liability insurance policy ends.");
      return;
    }
    // Scholarship clients need a W-9 on file: upload it first, then save.
    if (f.accepts_scholarship && !w9File && !w9OnFile) {
      setError("Upload your completed, signed W-9 to see FTGF scholarship clients.");
      return;
    }
    setSaving(true);
    let w9Path = "";
    if (f.accepts_scholarship && w9File) {
      const up = await uploadW9(userId, w9File);
      if ("error" in up) {
        setSaving(false);
        setError(up.error);
        return;
      }
      w9Path = up.path;
    }
    const result = await saveTherapistProfileAction(
      // The version of the terms they just read and agreed to.
      { ...f, compact_states: [...new Set(compact)], w9_path: w9Path, scholarship_terms_version: SCHOLARSHIP_TERMS_VERSION },
      inviteToken,
    );
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.push(`${THERAPIST_HOME}?saved=1`);
    router.refresh();
  };

  const focusFull = f.focus_areas.length >= MAX_FOCUS_AREAS;
  // For the date pickers' minimum: dates that have passed aren't accepted.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Denver" });

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      {inviteFrom && (
        <p className="rounded-md border border-green-700/40 bg-green-700/5 p-3 text-sm">
          {inviteFrom} asked you to join so FTGF can help pay for his sessions with you. For that, choose
          &ldquo;Yes&rdquo; under <strong>FTGF scholarship</strong> below. Being listed in the directory is up to you.
        </p>
      )}

      <Section title="About you">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="t_name" label="Your name">
            <Input id="t_name" required maxLength={200} value={f.name} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field id="t_credentials" label="Credentials, as shown after your name" hint="e.g. LPC, CAC III">
            <Input id="t_credentials" maxLength={100} value={f.credentials} onChange={(e) => set("credentials", e.target.value)} />
          </Field>
          <Field id="t_practice" label="Practice name (optional)">
            <Input id="t_practice" maxLength={200} value={f.practice} onChange={(e) => set("practice", e.target.value)} />
          </Field>
          <Field id="t_website" label="Website (optional)">
            <Input id="t_website" maxLength={300} value={f.website} onChange={(e) => set("website", e.target.value)} />
          </Field>
        </div>
      </Section>

      <Section title="Your license" hint="Private: we use it to verify you, and it's never shown in the directory.">
        {f.licenses.map((l, i) => (
          <div key={i} className="grid gap-3 rounded-md border p-3 sm:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)_10rem_auto] sm:items-end">
            <Field id={`lic_state_${i}`} label="State">
              <StateSelect id={`lic_state_${i}`} value={l.state} onChange={(v) => setLicense(i, "state", v)} />
            </Field>
            <Field id={`lic_type_${i}`} label="Type">
              <Input id={`lic_type_${i}`} placeholder="LPC, LCSW, PsyD…" maxLength={60} value={l.type} onChange={(e) => setLicense(i, "type", e.target.value)} />
            </Field>
            <Field id={`lic_number_${i}`} label="Number">
              <Input id={`lic_number_${i}`} maxLength={60} value={l.number} onChange={(e) => setLicense(i, "number", e.target.value)} />
            </Field>
            <Field id={`lic_exp_${i}`} label="Expires">
              <Input id={`lic_exp_${i}`} type="date" required min={today} value={l.expires_on} onChange={(e) => setLicense(i, "expires_on", e.target.value)} />
            </Field>
            {f.licenses.length > 1 ? (
              <Button type="button" variant="ghost" size="sm" aria-label="Remove this license" onClick={() => set("licenses", f.licenses.filter((_, j) => j !== i))}>
                <X className="h-4 w-4" />
              </Button>
            ) : (
              <span />
            )}
          </div>
        ))}
        <p className="-mt-2 text-xs text-muted-foreground">
          As your state&apos;s license lookup shows it. We&apos;ll remind you before it expires; once it passes,
          you&apos;re out of the directory and can&apos;t take new FTGF clients until you add the renewed date.
        </p>
        {f.licenses.length < 10 && (
          <div>
            <Button type="button" variant="outline" size="sm" onClick={() => set("licenses", [...f.licenses, { state: "", type: "", number: "", expires_on: "" }])}>
              <Plus className="mr-1 h-4 w-4" /> Another state
            </Button>
          </div>
        )}
        <Check checked={f.pre_licensed} onChange={(v) => set("pre_licensed", v)}>
          I&apos;m pre-licensed and practice under supervision
        </Check>
        {f.pre_licensed && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="t_sup_name" label="Supervisor's name">
              <Input id="t_sup_name" maxLength={200} value={f.supervisor_name} onChange={(e) => set("supervisor_name", e.target.value)} />
            </Field>
            <Field id="t_sup_license" label="Supervisor's license (type, state and number)">
              <Input id="t_sup_license" maxLength={200} value={f.supervisor_license} onChange={(e) => set("supervisor_license", e.target.value)} />
            </Field>
          </div>
        )}
        <YesNo
          name="liability"
          label="Do you carry professional liability insurance?"
          value={f.liability_insurance}
          onChange={(v) => set("liability_insurance", v)}
        />
        {f.liability_insurance && (
          <Field
            id="t_liability_exp"
            label={f.accepts_scholarship ? "When does your policy end?" : "When does your policy end? (optional)"}
            hint="We'll remind you before it ends."
          >
            <Input
              id="t_liability_exp"
              type="date"
              className="w-48"
              min={today}
              required={f.accepts_scholarship}
              value={f.liability_expires_on}
              onChange={(e) => set("liability_expires_on", e.target.value)}
            />
          </Field>
        )}
        {f.accepts_scholarship && f.liability_insurance === false && (
          <p className="-mt-2 text-sm text-amber-700 dark:text-amber-400">
            It&apos;s required to see FTGF scholarship clients (section 2). It isn&apos;t needed just to be listed.
          </p>
        )}
      </Section>

      <Section title="Where and who you see">
        <Check checked={f.in_person} onChange={(v) => set("in_person", v)}>
          In person
        </Check>
        {f.in_person && (
          <div className="flex flex-col gap-3 pl-6">
            {f.offices.map((o, i) => (
              <div key={i} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_7rem_auto] sm:items-end">
                <Field id={`off_city_${i}`} label="City">
                  <Input id={`off_city_${i}`} maxLength={100} value={o.city} onChange={(e) => setOffice(i, "city", e.target.value)} />
                </Field>
                <Field id={`off_state_${i}`} label="State">
                  <StateSelect id={`off_state_${i}`} value={o.state} onChange={(v) => setOffice(i, "state", v)} />
                </Field>
                <Field id={`off_zip_${i}`} label="ZIP">
                  <Input id={`off_zip_${i}`} inputMode="numeric" maxLength={10} value={o.zip} onChange={(e) => setOffice(i, "zip", e.target.value)} />
                </Field>
                {f.offices.length > 1 ? (
                  <Button type="button" variant="ghost" size="sm" aria-label="Remove this office" onClick={() => set("offices", f.offices.filter((_, j) => j !== i))}>
                    <X className="h-4 w-4" />
                  </Button>
                ) : (
                  <span />
                )}
              </div>
            ))}
            {f.offices.length < 3 && (
              <div>
                <Button type="button" variant="outline" size="sm" onClick={() => set("offices", [...f.offices, { city: "", state: "", zip: "" }])}>
                  <Plus className="mr-1 h-4 w-4" /> Another office
                </Button>
              </div>
            )}
          </div>
        )}
        <Check checked={f.telehealth} onChange={(v) => set("telehealth", v)}>
          Telehealth
        </Check>
        {f.telehealth && (
          <div className="pl-6">
            <Field
              id="t_compact"
              label="Other states you can see clients in through a compact (optional)"
              hint="Telehealth is offered in the states you're licensed in. Add any extra states from the Counseling Compact or PSYPACT, like: WY, MT"
            >
              <Input id="t_compact" value={compactText} onChange={(e) => setCompactText(e.target.value)} />
            </Field>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">You see</span>
          <div className="flex flex-wrap gap-4">
            {SEES.map(([key, label]) => (
              <Check key={key} checked={f.sees.includes(key)} onChange={(v) => toggleIn("sees", key, v)}>
                {label}
              </Check>
            ))}
          </div>
        </div>
        <Field id="t_languages" label="Languages other than English (optional)">
          <Input id="t_languages" maxLength={200} value={f.languages} onChange={(e) => set("languages", e.target.value)} />
        </Field>
      </Section>

      <Section title="Availability and cost">
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Taking new clients?</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(ACCEPTING_LABELS) as Accepting[]).map((key) => (
              <label
                key={key}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm",
                  f.accepting === key && "border-foreground bg-accent",
                )}
              >
                <input type="radio" name="accepting" checked={f.accepting === key} onChange={() => set("accepting", key)} />
                {key === "yes" ? "Yes" : key === "waitlist" ? "Waitlist" : "Not right now"}
              </label>
            ))}
          </div>
        </div>
        <YesNo name="free_consult" label="Do you offer a free consultation call?" value={f.free_consult} onChange={(v) => set("free_consult", v)} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="t_rate_min" label="Private-pay rate per session ($)" hint="Your usual rate, or the low end of a range">
            <Input id="t_rate_min" inputMode="decimal" value={f.rate_min} onChange={(e) => set("rate_min", e.target.value)} />
          </Field>
          <Field id="t_rate_max" label="Up to ($, optional)" hint="The high end, if it varies">
            <Input id="t_rate_max" inputMode="decimal" value={f.rate_max} onChange={(e) => set("rate_max", e.target.value)} />
          </Field>
        </div>
        <YesNo name="sliding_scale" label="Do you offer a sliding scale?" value={f.sliding_scale} onChange={(v) => set("sliding_scale", v)} />
        <Field id="t_insurance" label="Insurance plans you're in-network with (optional)">
          <Textarea id="t_insurance" rows={2} maxLength={500} value={f.insurance_plans} onChange={(e) => set("insurance_plans", e.target.value)} />
        </Field>
        <YesNo name="superbills" label="Can you give out-of-network clients a superbill?" value={f.superbills} onChange={(v) => set("superbills", v)} />
      </Section>

      <Section title="Focus areas" hint={`Pick up to ${MAX_FOCUS_AREAS}.`}>
        <div className="grid gap-2 sm:grid-cols-2">
          {FOCUS_AREAS.map(([key, label]) => (
            <Check
              key={key}
              checked={f.focus_areas.includes(key)}
              disabled={focusFull && !f.focus_areas.includes(key)}
              onChange={(v) => toggleIn("focus_areas", key, v)}
            >
              {label}
            </Check>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">Approaches (optional)</span>
          <div className="grid gap-2 sm:grid-cols-2">
            {APPROACHES.map(([key, label]) => (
              <Check key={key} checked={f.approaches.includes(key)} onChange={(v) => toggleIn("approaches", key, v)}>
                {label}
              </Check>
            ))}
          </div>
        </div>
      </Section>

      <Section title="In your own words">
        <Field
          id="t_about"
          label="In a few sentences, what would you want a guy to know before reaching out?"
          hint={`For example: "I'm direct, I don't do a lot of jargon, and the first session is mostly us getting to know each other." Up to ${TEXT_MAX} characters.`}
        >
          <Textarea id="t_about" rows={4} maxLength={TEXT_MAX} value={f.about} onChange={(e) => set("about", e.target.value)} />
        </Field>
        <Field id="t_first" label="What's a first session with you like? (optional)" hint="Many guys have never been to counseling. This takes some of the guesswork out.">
          <Textarea id="t_first" rows={3} maxLength={TEXT_MAX} value={f.first_session} onChange={(e) => set("first_session", e.target.value)} />
        </Field>
      </Section>

      <Section title="How guys should reach you" hint="Shown in the directory. Fill in at least one.">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="t_email" label="Email">
            <Input id="t_email" type="email" maxLength={200} value={f.email} onChange={(e) => set("email", e.target.value)} />
          </Field>
          <Field id="t_phone" label="Phone">
            <Input id="t_phone" type="tel" maxLength={50} value={f.phone} onChange={(e) => set("phone", e.target.value)} />
          </Field>
          <Field id="t_booking" label="Booking link">
            <Input id="t_booking" maxLength={300} value={f.booking_url} onChange={(e) => set("booking_url", e.target.value)} />
          </Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Which should they use first?</span>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(CONTACT_FIRST_LABELS) as ContactFirst[]).map((key) => (
              <label
                key={key}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm",
                  f.contact_first === key && "border-foreground bg-accent",
                )}
              >
                <input type="radio" name="contact_first" checked={f.contact_first === key} onChange={() => set("contact_first", key)} />
                {CONTACT_FIRST_LABELS[key]}
              </label>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <span className="text-sm font-medium">Headshot (optional, but it helps)</span>
          {photo}
          <Check checked={f.show_photo} onChange={(v) => set("show_photo", v)}>
            Show my photo in the directory
          </Check>
        </div>
      </Section>

      <Section title="1. The FTGF directory" hint="Signed-in FTGF members can browse it. It's optional.">
        <Check checked={f.listed} onChange={(v) => set("listed", v)}>
          List me in the directory
        </Check>
        {f.listed && (
          <Check checked={f.directory_agreed} onChange={(v) => set("directory_agreed", v)}>
            I consent to being listed. I&apos;ll keep my listing current: FTGF will ask me to confirm it every 6
            months and will hide it if I don&apos;t. I understand FTGF doesn&apos;t screen, endorse or refer, a
            listing isn&apos;t a clinical referral, and clients choose and contract with me directly.
          </Check>
        )}
      </Section>

      <Section title="2. FTGF scholarship" hint="FTGF helps the men in our program pay for counseling. It's optional.">
        <YesNo
          name="accepts_scholarship"
          label="Will you see FTGF scholarship clients?"
          value={schAnswered ? f.accepts_scholarship : null}
          onChange={(v) => {
            setSchAnswered(true);
            set("accepts_scholarship", v);
          }}
        />
        {f.accepts_scholarship && (
          <div className="flex flex-col gap-4">
            <ol className="flex list-decimal flex-col gap-2 rounded-md border bg-muted/40 p-4 pl-8 text-sm">
              {currentScholarshipTerms().map((term, i) => (
                <li key={i}>{term}</li>
              ))}
            </ol>
            <p className="text-sm text-muted-foreground">
              Professional liability insurance is required to see FTGF scholarship clients (see &ldquo;Your
              license&rdquo; above).
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="t_pay_email" label="Where should payment notices go?">
                <Input id="t_pay_email" type="email" maxLength={200} value={f.payment_email} onChange={(e) => set("payment_email", e.target.value)} />
              </Field>
              <Field id="t_pay_method" label="How would you like to be paid?">
                <Select id="t_pay_method" value={f.payment_method} onChange={(e) => set("payment_method", e.target.value as "ach" | "check" | "")}>
                  <option value="">Choose…</option>
                  {Object.entries(PAYMENT_METHOD_CHOICES).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Check checked={f.scholarship_agreed} onChange={(v) => set("scholarship_agreed", v)}>
              I agree to these terms for every FTGF scholarship client I see.
            </Check>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="t_w9">
                {w9OnFile ? "W-9 (on file: upload a new one only to replace it)" : "Your W-9 (required)"}
              </Label>
              <W9FileInput id="t_w9" onChange={setW9File} required={!w9OnFile} />
            </div>
          </div>
        )}
      </Section>

      <div className="flex flex-col gap-3 rounded-md border p-4">
        <Check checked={f.license_attested} onChange={(v) => set("license_attested", v)}>
          My license is active and in good standing, and I&apos;ll tell FTGF if that changes.
        </Check>
        {error && <p className="text-sm text-red-500">{error}</p>}
        <div>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving..." : isNew ? "Send my profile" : "Save changes"}
          </Button>
        </div>
        {!isNew && (
          <p className="text-xs text-muted-foreground">
            Changing your name or licenses sends your profile back to be verified again.
          </p>
        )}
      </div>
    </form>
  );
}
