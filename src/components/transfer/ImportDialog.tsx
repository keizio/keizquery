import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CircleExclamationPoint } from "lucide-react";
import {
  importData,
  toIpcError,
  type ImportResult,
  type IpcError,
  type TransferFormat,
} from "../../lib/ipc";
import { formatCount } from "../../lib/format";
import { Dialog } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useApp } from "../../state/app";
import { useToast } from "../ui/Toast";

interface Props {
  connectionId: string;
  database: string;
  schema: string;
  table: string | null;
  onClose: () => void;
}

const FILTERS: Record<TransferFormat, { name: string; extensions: string[] }[]> = {
  csv: [{ name: "CSV", extensions: ["csv", "txt"] }],
  json: [{ name: "JSON", extensions: ["json"] }],
  sql: [{ name: "SQL script", extensions: ["sql"] }],
  xlsx: [{ name: "Excel workbook", extensions: ["xlsx"] }],
  xml: [{ name: "XML", extensions: ["xml"] }],
};

export function ImportDialog({
  connectionId,
  database,
  schema,
  table,
  onClose,
}: Props) {
  const { reloadNamespace } = useApp();
  const { notify } = useToast();
  const [format, setFormat] = useState<TransferFormat>("csv");
  const [path, setPath] = useState("");
  const [target, setTarget] = useState(table ?? "");
  const [delimiter, setDelimiter] = useState(",");
  const [hasHeader, setHasHeader] = useState(true);
  const [mode, setMode] = useState<"append" | "truncate">("append");
  const [createTable, setCreateTable] = useState(table === null);
  const [busy, setBusy] = useState(false);
  const [confirmTruncate, setConfirmTruncate] = useState(false);
  const [outcome, setOutcome] = useState<ImportResult | null>(null);
  const [error, setError] = useState<IpcError | null>(null);

  const pickFile = async () => {
    try {
      const chosen = await open({
        title: "Import data",
        multiple: false,
        directory: false,
        filters: FILTERS[format],
      });
      if (typeof chosen === "string") {
        setPath(chosen);
        setOutcome(null);
        setError(null);
      }
    } catch (err) {
      setError(toIpcError(err));
    }
  };

  const targetLocked = table !== null;

  const execute = async () => {
    setConfirmTruncate(false);
    setError(null);
    setOutcome(null);
    if (!path) {
      setError(toIpcError({ code: "validation", message: "Choose a source file first." }));
      return;
    }
    if (!target.trim()) {
      setError(toIpcError({ code: "validation", message: "Target table is required." }));
      return;
    }
    setBusy(true);
    try {
      const result = await importData({
        connectionId,
        database,
        schema,
        table: target.trim(),
        format,
        path,
        delimiter: delimiter || ",",
        hasHeader,
        mode,
        createTable: !targetLocked && createTable && format !== "sql",
      });
      setOutcome(result);
      notify(
        `Imported ${formatCount(result.inserted, "rows")} into ${target.trim()}.`,
        "success",
      );
      await reloadNamespace(connectionId, database, schema);
    } catch (err) {
      setError(toIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  const run = () => {
    if (mode === "truncate") {
      setConfirmTruncate(true);
      return;
    }
    void execute();
  };

  return (
    <>
      <Dialog
        title="Import data"
        subtitle={`${schema === database ? database : `${database}.${schema}`} · CSV, JSON or SQL`}
        onClose={onClose}
        width={560}
        busy={busy}
        footer={
          <>
            <span className="dialog-foot-note">
              Batched and parameterized by Rust (CSV/JSON).
            </span>
            <span className="dialog-foot-spacer" />
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={run}
              disabled={busy}
            >
              {busy ? "Importing…" : "Import"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Format</span>
            <select
              className="input"
              value={format}
              onChange={(event) => {
                setFormat(event.target.value as TransferFormat);
                setPath("");
                setOutcome(null);
                setError(null);
              }}
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
              <option value="sql">SQL script</option>
              <option value="xlsx">Excel workbook</option>
              <option value="xml">XML</option>
            </select>
          </label>

          <label className="field">
            <span className="field-label">Target table</span>
            <input
              className="input mono"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              readOnly={targetLocked}
              placeholder="table_name"
              spellCheck={false}
            />
          </label>

          <div className="field field-span-2">
            <span className="field-label">Source file</span>
            <div className="input-row">
              <input
                className="input mono"
                value={path}
                readOnly
                placeholder="Choose a file…"
              />
              <button type="button" className="btn" onClick={() => void pickFile()}>
                Browse…
              </button>
            </div>
          </div>

          {format === "csv" ? (
            <>
              <label className="field">
                <span className="field-label">Delimiter</span>
                <input
                  className="input mono"
                  value={delimiter}
                  maxLength={1}
                  onChange={(event) => setDelimiter(event.target.value.slice(-1))}
                />
              </label>
              <label className="checkbox-field checkbox-inline">
                <input
                  type="checkbox"
                  checked={hasHeader}
                  onChange={(event) => setHasHeader(event.target.checked)}
                />
                <span>First row is a header</span>
              </label>
            </>
          ) : null}

          {!targetLocked && format !== "sql" ? (
            <label className="checkbox-field checkbox-inline field-span-2">
              <input
                type="checkbox"
                checked={createTable}
                onChange={(event) => setCreateTable(event.target.checked)}
              />
              <span>Create the table if it does not exist</span>
            </label>
          ) : null}

          <fieldset className="field field-span-2 radio-field">
            <legend className="field-label">Mode</legend>
            <label className="radio-option">
              <input
                type="radio"
                name="import-mode"
                checked={mode === "append"}
                onChange={() => setMode("append")}
              />
              <span>Append rows</span>
            </label>
            <label className="radio-option">
              <input
                type="radio"
                name="import-mode"
                checked={mode === "truncate"}
                onChange={() => setMode("truncate")}
              />
              <span>
                Replace existing data <span className="field-hint">truncate, then insert</span>
              </span>
            </label>
          </fieldset>
        </div>

        {mode === "truncate" ? (
          <div className="warning-bar" role="note">
            <CircleExclamationPoint size={13} aria-hidden="true" />
            Every existing row in <strong>{target || "the target table"}</strong> will be
            deleted before the import runs.
          </div>
        ) : null}

        {error ? (
          <div className="inline-error" role="alert">
            <strong>{error.code}</strong>
            <span>{error.message}</span>
          </div>
        ) : null}

        {outcome ? (
          <div className="transfer-result" role="status">
            <span className="transfer-title">Import complete</span>
            <span className="transfer-line">
              {formatCount(outcome.inserted, "rows")} inserted · {outcome.skipped} skipped
              {outcome.createdTable ? " · table created" : ""}
            </span>
            {outcome.errors.length > 0 ? (
              <div className="import-errors">
                <span className="transfer-line transfer-warn">
                  <CircleExclamationPoint size={12} aria-hidden="true" />
                  {outcome.errors.length} row{outcome.errors.length === 1 ? "" : "s"} reported an
                  error
                </span>
                <ul>
                  {outcome.errors.slice(0, 50).map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </Dialog>

      {confirmTruncate ? (
        <ConfirmDialog
          title="Replace existing data?"
          tone="danger"
          confirmLabel="Truncate and import"
          busy={busy}
          message={
            <>
              This deletes every row in <strong>{target || "the target table"}</strong> before
              inserting <span className="mono">{path ? path.split(/[\\/]/).pop() : "the file"}</span>.
              There is no undo.
            </>
          }
          onConfirm={() => void execute()}
          onClose={() => setConfirmTruncate(false)}
        />
      ) : null}
    </>
  );
}
