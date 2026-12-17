"use client";

import { useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DIETARY_NONE, type RegistrationField } from "@/lib/registration-sections";

/**
 * Renders a single registration field's input, generic across every type in
 * the catalog (lib/registration-sections.ts). Shared by the RSVP form and
 * the profile page so a new field type or section only needs handling here
 * once.
 */
export function RegistrationFieldInput({
  field,
  value,
  onChange,
  idPrefix = "",
}: {
  field: RegistrationField;
  value: string;
  onChange: (key: string, value: string) => void;
  /** Prefixes the inputs' ids and radio group names, for a second set of
   * the same fields on one page (a plus-one's). */
  idPrefix?: string;
}) {
  const inputId = `${idPrefix}${field.key}`;
  if (field.type === "yesno") {
    return <YesNoNotesField field={field} value={value} onChange={onChange} inputId={inputId} />;
  }

  if (field.type === "select") {
    return (
      <div className="grid content-end gap-2">
        <Label htmlFor={inputId}>{field.label}</Label>
        <Select
          id={inputId}
          required={field.required}
          value={value}
          onChange={(e) => onChange(field.key, e.target.value)}
        >
          <option value="">Select…</option>
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
    );
  }

  if (field.type === "yesno_bool") {
    return (
      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">{field.label}</legend>
        <div className="flex gap-6 text-sm">
          {(["true", "false"] as const).map((choice) => (
            <label key={choice} className="flex items-center gap-2">
              <input
                type="radio"
                name={inputId}
                required={field.required}
                checked={value === choice}
                onChange={() => onChange(field.key, choice)}
              />
              {choice === "true" ? "Yes" : "No"}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }

  if (field.type === "checkbox") {
    return (
      <div className="grid gap-1">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            id={inputId}
            type="checkbox"
            checked={value === "true"}
            onChange={(e) => onChange(field.key, e.target.checked ? "true" : "false")}
          />
          {field.label}
        </label>
        {field.helpText && (
          <p className="text-sm text-muted-foreground">{field.helpText}</p>
        )}
      </div>
    );
  }

  // `content-end`: in a two-column section (e.g. Emergency contact) a label
  // that wraps on a narrow screen makes its row taller, and the box beside
  // it would otherwise sit higher than its neighbour.
  return (
    <div className="grid content-end gap-2">
      <Label htmlFor={inputId}>{field.label}</Label>
      {field.type === "textarea" ? (
        <Textarea
          id={inputId}
          placeholder={field.placeholder}
          required={field.required}
          value={value}
          onChange={(e) => onChange(field.key, e.target.value)}
        />
      ) : (
        <Input
          id={inputId}
          type={field.type === "tel" ? "tel" : "text"}
          inputMode={field.type === "tel" ? "numeric" : undefined}
          placeholder={field.placeholder}
          maxLength={field.type === "tel" ? 14 : undefined}
          required={field.required}
          value={value}
          onChange={(e) =>
            onChange(
              field.key,
              field.format ? field.format(e.target.value) : e.target.value,
            )
          }
        />
      )}
    </div>
  );
}

/**
 * A "Yes / No" radio backed by a single free-text column: "No" stores the
 * DIETARY_NONE sentinel, "Yes" reveals a required notes box whose text is the
 * stored value. An empty stored value means "not answered yet".
 */
function YesNoNotesField({
  field,
  value,
  onChange,
  inputId,
}: {
  field: RegistrationField;
  value: string;
  onChange: (key: string, value: string) => void;
  inputId: string;
}) {
  const trimmed = value.trim();
  const [choice, setChoice] = useState<"yes" | "no" | "">(
    trimmed === "" ? "" : trimmed === DIETARY_NONE ? "no" : "yes",
  );

  const pick = (next: "yes" | "no") => {
    setChoice(next);
    // "Yes" clears the column back to empty so the notes box starts blank and
    // any required-field check holds until something is typed.
    onChange(field.key, next === "no" ? DIETARY_NONE : "");
  };

  return (
    <div className="grid gap-2">
      <div className="flex gap-6 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={inputId}
            checked={choice === "yes"}
            onChange={() => pick("yes")}
          />
          Yes
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={inputId}
            checked={choice === "no"}
            onChange={() => pick("no")}
          />
          No
        </label>
      </div>
      {choice === "yes" && (
        <div className="grid gap-2">
          <Label htmlFor={inputId}>{field.label}</Label>
          <Textarea
            id={inputId}
            placeholder={field.placeholder}
            required
            value={value === DIETARY_NONE ? "" : value}
            onChange={(e) => onChange(field.key, e.target.value)}
          />
        </div>
      )}
      {field.helpText && <p className="text-xs text-muted-foreground">{field.helpText}</p>}
    </div>
  );
}
