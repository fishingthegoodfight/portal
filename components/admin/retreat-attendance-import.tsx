"use client";

import { useState } from "react";

import {
  importRetreatChunkAction,
  previewRetreatImportAction,
  type RetreatImportPlan,
  type RetreatImportPlanRow,
  type RetreatImportRowOutcome,
} from "@/lib/actions/retreat-attendance-import";
import { toCsv } from "@/lib/csv";
import {
  RETREAT_IMPORT_CHUNK_SIZE,
  RETREAT_IMPORT_COLUMNS,
  readRetreatImportFile,
  type RetreatImportRowInput,
} from "@/lib/retreat-attendance-import";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Step = "upload" | "preview" | "importing" | "done";

function download(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

/** Upload → preview → confirm → summary. Nothing is written until the
 * admin confirms the preview (lib/actions/retreat-attendance-import.ts). */
export function RetreatAttendanceImport() {
  const [step, setStep] = useState<Step>("upload");
  const [fileName, setFileName] = useState("");
  const [inputs, setInputs] = useState<RetreatImportRowInput[]>([]);
  const [ignoredColumns, setIgnoredColumns] = useState<string[]>([]);
  const [plan, setPlan] = useState<RetreatImportPlan | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [outcomes, setOutcomes] = useState<RetreatImportRowOutcome[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setStep("upload");
    setInputs([]);
    setPlan(null);
    setOutcomes([]);
    setConfirming(false);
    setError(null);
  };

  const handleFile = async (file: File) => {
    setError(null);
    const read = readRetreatImportFile(await file.text());
    if (!read.ok) return setError(read.error);
    setFileName(file.name);
    setInputs(read.rows);
    setIgnoredColumns(read.ignoredColumns);
    setBusy(true);
    const result = await previewRetreatImportAction(read.rows);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    setPlan(result.plan);
    setStep("preview");
  };

  const handleImport = async () => {
    if (!plan) return;
    const toWrite = new Set(plan.rows.filter((r) => r.action === "import").map((r) => r.rowNumber));
    const rows = inputs.filter((r) => toWrite.has(r.rowNumber));
    const collected: RetreatImportRowOutcome[] = plan.rows
      .filter((r) => r.action !== "import")
      .map((r) => ({
        rowNumber: r.rowNumber,
        email: r.email,
        retreatLabel: r.retreatLabel,
        outcome: r.action === "already" ? "already" : "skipped",
        message: r.reason,
      }));
    setStep("importing");
    setConfirming(false);
    setError(null);
    setProgress({ done: 0, total: rows.length });
    for (let i = 0; i < rows.length; i += RETREAT_IMPORT_CHUNK_SIZE) {
      const chunk = rows.slice(i, i + RETREAT_IMPORT_CHUNK_SIZE);
      const result = await importRetreatChunkAction(chunk);
      if (!result.ok) {
        setError(`Import stopped: ${result.error}. Importing the same file again picks up where it left off.`);
        for (const r of rows.slice(i)) {
          collected.push({
            rowNumber: r.rowNumber,
            email: r.email,
            retreatLabel: [r.location || r.water, r.region, r.retreatDate].filter(Boolean).join(" · "),
            outcome: "failed",
            message: "Not imported: the import stopped before this row",
          });
        }
        break;
      }
      collected.push(...result.outcomes);
      setProgress({ done: Math.min(i + chunk.length, rows.length), total: rows.length });
    }
    collected.sort((a, b) => a.rowNumber - b.rowNumber);
    setOutcomes(collected);
    setStep("done");
  };

  return (
    <div className="flex flex-col gap-6">
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}

      {step === "upload" && (
        <Card>
          <CardHeader>
            <CardTitle>Choose the file</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            <p className="text-muted-foreground">
              The retreat spreadsheet as it is, saved as CSV (Google Sheets: File → Download → Comma-separated values) or
              tab-separated text. It needs a header row with {RETREAT_IMPORT_COLUMNS.retreatDate},{" "}
              {RETREAT_IMPORT_COLUMNS.region}, {RETREAT_IMPORT_COLUMNS.role} and {RETREAT_IMPORT_COLUMNS.email}. These are used
              too when they&apos;re there: {RETREAT_IMPORT_COLUMNS.location}, {RETREAT_IMPORT_COLUMNS.water}, First Name, Last
              Name, Phone, Street, Street 2, City, State, ZIP, Country and Chapter Preference. Other columns are ignored, and
              any cell can be blank.
            </p>
            <ul className="list-disc pl-5 text-muted-foreground">
              <li>Only rows whose Role is Participant are imported.</li>
              <li>
                Someone whose email already has an account gets the retreat added to it. Only details missing from their
                profile are filled in: a home chapter they already chose stays.
              </li>
              <li>
                Anyone else gets an account made for them, with no email sent. When they sign up with that email, they sign
                in to it and their retreats are there.
              </li>
              <li>
                A retreat is matched on its region and date. One that isn&apos;t in the portal is added as a past,
                unpublished retreat.
              </li>
            </ul>
            <input
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
            {busy && <p className="text-muted-foreground">Checking the file…</p>}
          </CardContent>
        </Card>
      )}

      {step === "preview" && plan && (
        <Preview
          fileName={fileName}
          plan={plan}
          ignoredColumns={ignoredColumns}
          confirming={confirming}
          onConfirm={() => setConfirming(true)}
          onCancelConfirm={() => setConfirming(false)}
          onImport={handleImport}
          onStartOver={reset}
        />
      )}

      {step === "importing" && (
        <Card>
          <CardContent className="pt-6 text-sm">
            Importing… {progress.done} of {progress.total} rows written. Keep this page open until it finishes.
          </CardContent>
        </Card>
      )}

      {step === "done" && <Summary fileName={fileName} outcomes={outcomes} onStartOver={reset} />}
    </div>
  );
}

function Tile({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-md border py-3">
      <span className="text-2xl font-bold">{value}</span>
      <span className="text-center text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">
          {title} ({count})
        </CardTitle>
      </CardHeader>
      <CardContent className="text-sm">{count === 0 ? <p className="text-muted-foreground">None.</p> : children}</CardContent>
    </Card>
  );
}

const rowWho = (r: RetreatImportPlanRow) => [r.firstName, r.lastName].filter(Boolean).join(" ") || r.email;

function Preview({
  fileName,
  plan,
  ignoredColumns,
  confirming,
  onConfirm,
  onCancelConfirm,
  onImport,
  onStartOver,
}: {
  fileName: string;
  plan: RetreatImportPlan;
  ignoredColumns: string[];
  confirming: boolean;
  onConfirm: () => void;
  onCancelConfirm: () => void;
  onImport: () => void;
  onStartOver: () => void;
}) {
  const toImport = plan.rows.filter((r) => r.action === "import");
  const already = plan.rows.filter((r) => r.action === "already");
  const skipped = plan.rows.filter((r) => r.action === "skip");
  const notParticipants = skipped.filter((r) => r.reason.includes("only participants are imported"));
  const otherSkips = skipped.filter((r) => !notParticipants.includes(r));
  const newPeople = plan.people.filter((p) => p.status === "new");
  const matchedPeople = plan.people.filter((p) => p.status === "matched");
  const noChapter = plan.people.filter((p) => !p.chapter);
  const newRetreats = plan.retreats.filter((e) => e.status === "new");
  const matchedRetreats = plan.retreats.filter((e) => e.status === "matched");
  const warned = plan.rows.filter((r) => r.warnings.length > 0 && r.action !== "skip");

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Preview: {fileName}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <p className="text-muted-foreground">Nothing has been written yet. Check each list below, then import.</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile label="Rows to import" value={toImport.length} />
            <Tile label="Already recorded" value={already.length} />
            <Tile label="Skipped" value={skipped.length} />
            <Tile label="Total rows" value={plan.rows.length} />
            <Tile label="New people" value={newPeople.length} />
            <Tile label="Matched people" value={matchedPeople.length} />
            <Tile label="New retreats" value={newRetreats.length} />
            <Tile label="Matched retreats" value={matchedRetreats.length} />
          </div>
          {ignoredColumns.length > 0 && <p className="text-muted-foreground">Ignored columns: {ignoredColumns.join(", ")}.</p>}
        </CardContent>
      </Card>

      <Section title="Skipped rows" count={otherSkips.length}>
        <ul className="flex flex-col gap-1">
          {otherSkips.map((r) => (
            <li key={r.rowNumber}>
              <span className="font-medium">Row {r.rowNumber}</span> · {rowWho(r)} · {r.retreatLabel || "—"}:{" "}
              <span className="text-red-600 dark:text-red-400">{r.reason}</span>
            </li>
          ))}
        </ul>
      </Section>

      {notParticipants.length > 0 && (
        <p className="px-1 text-sm text-muted-foreground">
          {notParticipants.length} {notParticipants.length === 1 ? "row isn't a participant" : "rows aren't participants"} (staff
          and volunteers) and {notParticipants.length === 1 ? "is" : "are"} skipped.
        </p>
      )}

      <Section title="New retreats (added as past and unpublished)" count={newRetreats.length}>
        <ul className="flex flex-col gap-1">
          {newRetreats.map((e) => (
            <li key={e.key}>
              <span className="font-medium">{e.name}</span> · {e.region} · {e.date} · {e.rows} {e.rows === 1 ? "participant" : "participants"}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Retreats already in the portal" count={matchedRetreats.length}>
        <ul className="flex flex-col gap-1">
          {matchedRetreats.map((e) => (
            <li key={e.key}>
              <span className="font-medium">{e.name}</span> · {e.region} · {e.date} · {e.rows} {e.rows === 1 ? "participant" : "participants"}
              {e.previouslyImported && <span className="text-muted-foreground"> · added by an earlier import</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="New people (accounts made, no email sent)" count={newPeople.length}>
        <ul className="flex flex-col gap-1">
          {newPeople.map((p) => (
            <li key={p.email}>
              <span className="font-medium">{p.name}</span> · {p.email}
              {p.chapter ? ` · ${p.chapter}` : ""} · {p.rows} {p.rows === 1 ? "retreat" : "retreats"}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="People with an account (only blank details are filled in)" count={matchedPeople.length}>
        <ul className="flex flex-col gap-1">
          {matchedPeople.map((p) => (
            <li key={p.email}>
              <span className="font-medium">{p.name}</span> · {p.email} · {p.rows} {p.rows === 1 ? "retreat" : "retreats"}
              {p.fills.length > 0 && <span className="text-muted-foreground"> · adds {p.fills.join(", ")}</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="No home chapter (they'll show only under Everyone in Members)" count={noChapter.length}>
        <ul className="flex flex-col gap-1">
          {noChapter.map((p) => (
            <li key={p.email}>
              <span className="font-medium">{p.name}</span> · {p.email}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Already recorded (nothing will change)" count={already.length}>
        <ul className="flex flex-col gap-1">
          {already.map((r) => (
            <li key={r.rowNumber}>
              <span className="font-medium">Row {r.rowNumber}</span> · {rowWho(r)} · {r.retreatLabel}
            </li>
          ))}
        </ul>
      </Section>

      {warned.length > 0 && (
        <Section title="Imported with something left out" count={warned.length}>
          <ul className="flex flex-col gap-1">
            {warned.map((r) => (
              <li key={r.rowNumber}>
                <span className="font-medium">Row {r.rowNumber}</span> · {rowWho(r)}: {r.warnings.join("; ")}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Card>
        <CardContent className="flex flex-col gap-3 pt-6 text-sm">
          {confirming ? (
            <>
              <p className="font-medium">
                Import {toImport.length} {toImport.length === 1 ? "row" : "rows"}: make {newPeople.length}{" "}
                {newPeople.length === 1 ? "account" : "accounts"} and add {newRetreats.length}{" "}
                {newRetreats.length === 1 ? "retreat" : "retreats"}, and record the attendance?
              </p>
              <div className="flex gap-2">
                <Button onClick={onImport}>Yes, import</Button>
                <Button variant="outline" onClick={onCancelConfirm}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button disabled={toImport.length === 0} onClick={onConfirm}>
                Import {toImport.length} {toImport.length === 1 ? "row" : "rows"}
              </Button>
              <Button variant="ghost" onClick={onStartOver}>
                Choose a different file
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Summary({ fileName, outcomes, onStartOver }: { fileName: string; outcomes: RetreatImportRowOutcome[]; onStartOver: () => void }) {
  const count = (o: RetreatImportRowOutcome["outcome"]) => outcomes.filter((x) => x.outcome === o).length;
  const problems = outcomes.filter((o) => o.outcome === "failed" || (o.outcome === "skipped" && !o.message.includes("only participants")));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Done: {fileName}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 text-sm">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label="Imported" value={count("imported")} />
          <Tile label="Already recorded" value={count("already")} />
          <Tile label="Skipped" value={count("skipped")} />
          <Tile label="Failed" value={count("failed")} />
        </div>
        {problems.length > 0 && (
          <>
            <ul className="flex flex-col gap-1">
              {problems.map((o) => (
                <li key={o.rowNumber}>
                  <span className="font-medium">Row {o.rowNumber}</span> · {o.email} · {o.retreatLabel}:{" "}
                  <span className={o.outcome === "failed" ? "text-red-600 dark:text-red-400" : ""}>{o.message}</span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="w-fit underline underline-offset-4"
              onClick={() =>
                download(
                  `${fileName.replace(/\.(csv|tsv|txt)$/i, "")}-not-imported.csv`,
                  toCsv([
                    ["row", "email", "retreat", "outcome", "reason"],
                    ...problems.map((o) => [String(o.rowNumber), o.email, o.retreatLabel, o.outcome, o.message]),
                  ]),
                )
              }
            >
              Download these rows
            </button>
          </>
        )}
        <Button variant="outline" className="w-fit" onClick={onStartOver}>
          Import another file
        </Button>
      </CardContent>
    </Card>
  );
}
