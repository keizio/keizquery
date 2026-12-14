import { useMemo, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { FileBraces, FileText } from "lucide-react";
import {
  exportData,
  toIpcError,
  type Cell,
  type ExportResult,
  type IpcError,
  type ResultColumn,
  type TransferFormat,
} from "../../lib/ipc";
import { rowsToCsv, rowsToJson } from "../../lib/cells";
import { formatBytes, formatCount } from "../../lib/format";
import { Dialog } from "../ui/Dialog";
import { useToast } from "../ui/Toast";

export interface QueryResultSource {
  columns: ResultColumn[];
  rows: Cell[][];
  label: string;
}

interface Props {
  connectionId: string;
  database: string;
  schema: string;
  table: string | null;
  result?: QueryResultSource | null;
  onClose: () => void;
}

const FILTERS: Record<TransferFormat, { name: string; extensions: string[] }[]> = {
  csv: [{ name: "CSV", extensions: ["csv"] }],
  json: [{ name: "JSON", extensions: ["json"] }],
  sql: [{ name: "SQL script", extensions: ["sql"] }],
  xlsx: [{ name: "Excel workbook", extensions: ["xlsx"] }],
  xml: [{ name: "XML", extensions: ["xml"] }],
};

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function ExportDialog({
  connectionId,
  database,
  schema,
  table,
  result,
  onClose,
}: Props) {
  const { notify } = useToast();
  const isResult = Boolean(result);
  const [format, setFormat] = useState<TransferFormat>("csv");
  const [delimiter, setDelimiter] = useState(",");
  const [includeHeader, setIncludeHeader] = useState(true);
  const [limit, setLimit] = useState("");
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ExportResult | null>(null);
  const [error, setError] = useState<IpcError | null>(null);

  const availableFormats = useMemo<TransferFormat[]>(
    () => (isResult ? ["csv", "json"] : ["csv", "json", "sql", "xlsx", "xml"]),
    [isResult],
  );

  const pickPath = async () => {
    try {
      const chosen = await save({
        title: "Export data",
        defaultPath: `${table ?? result?.label ?? "query-result"}.${format}`,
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

  const runClientExport = () => {
    if (!result || !path) return;
    const content =
      format === "csv"
        ? rowsToCsv(result.columns, result.rows, delimiter || ",")
        : rowsToJson(result.columns, result.rows);
    const mime = format === "csv" ? "text/csv" : "application/json";
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileNameOf(path);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    setOutcome({ path, rows: result.rows.length, bytes: blob.size });
    notify(`Prepared ${fileNameOf(path)} in the webview download.`, "success");
  };

  const run = async () => {
    setError(null);
    setOutcome(null);
    if (!path) {
      setError(
        toIpcError({
          code: "validation",
          message: "Choose a destination file first.",
        }),
      );
      return;
    }
    if (result) {
      runClientExport();
      return;
    }
    if (!table) {
      setError(
        toIpcError({ code: "validation", message: "No table selected for export." }),
      );
      return;
    }
    const parsedLimit = limit.trim() === "" ? null : Number(limit);
    if (parsedLimit !== null && (!Number.isInteger(parsedLimit) || parsedLimit <= 0)) {
      setError(toIpcError({ code: "validation", message: "Limit must be a positive integer." }));
      return;
    }
    setBusy(true);
    try {
      const resultOut = await exportData({
        connectionId,
        database,
        schema,
        table,
        format,
        path,
        delimiter: delimiter || ",",
        includeHeader,
        limit: parsedLimit,
      });
      setOutcome(resultOut);
      notify(
        `Exported ${formatCount(resultOut.rows, "rows")} to ${fileNameOf(resultOut.path)}.`,
        "success",
      );
    } catch (err) {
      setError(toIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Export data"
      subtitle={
        result
          ? `${result.label} · ${formatCount(result.rows.length, "rows")} in this result`
          : `${schema === database ? database : `${database}.${schema}`}.${table ?? ""}`
      }
      onClose={onClose}
      width={520}
      busy={busy}
      footer={
        <>
          <span className="dialog-foot-note">
            {isResult ? "CSV/JSON from the rows on screen." : "Streamed by Rust."}
          </span>
          <span className="dialog-foot-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void run()}
            disabled={busy}
          >
            {busy ? "Exporting…" : "Export"}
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
              const next = event.target.value as TransferFormat;
              setFormat(next);
              setPath("");
              setOutcome(null);
              setError(null);
            }}
          >
            {availableFormats.map((item) => (
              <option key={item} value={item}>
                {item.toUpperCase()}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field-label">
            Limit <span className="field-hint">empty = all rows</span>
          </span>
          <input
            className="input"
            value={limit}
            inputMode="numeric"
            onChange={(event) => setLimit(event.target.value.replace(/[^\d]/g, ""))}
            placeholder="All"
            disabled={isResult}
          />
        </label>

        <div className="field field-span-2">
          <span className="field-label">Destination</span>
          <div className="input-row">
            <input
              className="input mono"
              value={path}
              readOnly
              placeholder="Choose a file…"
            />
            <button type="button" className="btn" onClick={() => void pickPath()}>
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
                checked={includeHeader}
                onChange={(event) => setIncludeHeader(event.target.checked)}
              />
              <span>Include header row</span>
            </label>
          </>
        ) : (
          <p className="field-note field-span-2">
            {format === "json"
              ? "One JSON array of objects, exact integers kept as strings."
              : "Rust writes INSERT statements. Schema and data types come from the live table."}
          </p>
        )}
      </div>

      {error ? (
        <div className="inline-error" role="alert">
          <strong>{error.code}</strong>
          <span>{error.message}</span>
        </div>
      ) : null}

      {outcome ? (
        <div className="transfer-result" role="status">
          <span className="transfer-title">
            {isResult ? "Download prepared" : "Export complete"}
          </span>
          <span className="transfer-line mono">{outcome.path}</span>
          <span className="transfer-line">
            {formatCount(outcome.rows, "rows")} · {formatBytes(outcome.bytes)}
            {isResult ? " · written by the webview" : ""}
          </span>
        </div>
      ) : null}

      {isResult ? (
        <p className="field-note">
          <FileBraces size={12} aria-hidden="true" /> A query result has no table behind the IPC
          contract, so CSV/JSON is generated from the rows already on screen and handed to the
          webview download.
        </p>
      ) : (
        <p className="field-note">
          <FileText size={12} aria-hidden="true" /> The file is written by Rust through{" "}
          <code>export_data</code>; existing files are overwritten.
        </p>
      )}
    </Dialog>
  );
}
