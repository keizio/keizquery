import { useMemo, useState } from "react";
import { ArrowLeftRight, LoaderCircle } from "lucide-react";
import {
  applyDiff,
  compareTable,
  toIpcError,
  type Cell,
  type ConnectionProfile,
  type DiffApplyResult,
  type RowDiffPreview,
} from "../../lib/ipc";
import { useApp } from "../../state/app";
import { Dialog } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { formatCount } from "../../lib/format";

function family(dialect: string): "mysql" | "postgres" | "mongodb" {
  if (dialect === "postgres") return "postgres";
  if (dialect === "mongodb") return "mongodb";
  return "mysql";
}

function cellText(cell: Cell): string {
  switch (cell.k) {
    case "null":
      return "NULL";
    case "int":
    case "dec":
    case "text":
    case "time":
    case "uuid":
      return cell.v;
    case "float":
      return String(cell.v);
    case "bool":
      return String(cell.v);
    case "json":
      return JSON.stringify(cell.v);
    case "bytes":
      return `<${cell.v.length} bytes>`;
  }
}

export function CompareDialog({
  connectionId,
  database,
  schema,
  table,
  onClose,
}: {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  onClose: () => void;
}) {
  const { profiles } = useApp();
  const source = profiles.find((profile) => profile.id === connectionId);
  const compatible: ConnectionProfile[] = useMemo(
    () =>
      profiles.filter(
        (profile) =>
          profile.dialect !== "mongodb" &&
          source !== undefined &&
          family(profile.dialect) === family(source.dialect),
      ),
    [profiles, source],
  );
  const [targetId, setTargetId] = useState(connectionId);
  const [targetDatabase, setTargetDatabase] = useState(database);
  const [targetSchema, setTargetSchema] = useState(schema);
  const [targetTable, setTargetTable] = useState(table);
  const [keyColumns, setKeyColumns] = useState("");
  const [maxRows, setMaxRows] = useState("10000");
  const [includeDeletes, setIncludeDeletes] = useState(true);
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RowDiffPreview | null>(null);
  const [applied, setApplied] = useState<DiffApplyResult | null>(null);
  const [confirmApply, setConfirmApply] = useState(false);

  const target = profiles.find((profile) => profile.id === targetId);

  const run = async () => {
    setRunning(true);
    setError(null);
    setApplied(null);
    try {
      const next = await compareTable({
        sourceConnectionId: connectionId,
        sourceDatabase: database,
        sourceSchema: schema,
        sourceTable: table,
        targetConnectionId: targetId,
        targetDatabase: targetDatabase.trim(),
        targetSchema: targetSchema.trim() || targetDatabase.trim(),
        targetTable: targetTable.trim(),
        keyColumns: keyColumns.trim()
          ? keyColumns.split(",").map((value) => value.trim()).filter(Boolean)
          : null,
        maxRows: Number(maxRows) || 10000,
        includeDeletes,
      });
      setPreview(next);
    } catch (caught) {
      setError(toIpcError(caught).message);
      setPreview(null);
    } finally {
      setRunning(false);
    }
  };

  const apply = async () => {
    if (!preview) return;
    setApplying(true);
    setError(null);
    try {
      const result = await applyDiff(preview.diffId);
      setApplied(result);
      setConfirmApply(false);
      setPreview(null);
    } catch (caught) {
      setError(toIpcError(caught).message);
      setConfirmApply(false);
    } finally {
      setApplying(false);
    }
  };

  const changeCount = preview
    ? preview.inserts + preview.updates + preview.deletes
    : 0;

  return (
    <>
      <Dialog
        title="Compare data"
        subtitle={`${schema === database ? database : `${database}.${schema}`}.${table}`}
        width={820}
        busy={running || applying}
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn" onClick={onClose} disabled={running || applying}>
              Close
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void run()}
              disabled={running || applying || !targetDatabase.trim() || !targetTable.trim()}
            >
              {running ? <LoaderCircle size={13} className="spin" /> : <ArrowLeftRight size={13} />}
              {running ? "Comparing…" : "Compare"}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setConfirmApply(true)}
              disabled={!preview || changeCount === 0 || applying || Boolean(target?.readOnly)}
            >
              Apply {changeCount > 0 ? `${changeCount} change${changeCount === 1 ? "" : "s"}` : ""}
            </button>
          </>
        }
      >
        <div className="field-row">
          <label className="field">
            <span className="field-label">Target connection</span>
            <select
              className="input"
              value={targetId}
              onChange={(event) => {
                setTargetId(event.target.value);
                setPreview(null);
                setApplied(null);
              }}
              disabled={running}
            >
              {compatible.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name} · {profile.dialect}
                  {profile.readOnly ? " · read-only" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Target database</span>
            <input
              className="input mono"
              value={targetDatabase}
              onChange={(event) => setTargetDatabase(event.target.value)}
              disabled={running}
            />
          </label>
          {source?.dialect === "postgres" ? (
            <label className="field">
              <span className="field-label">Target schema</span>
              <input
                className="input mono"
                value={targetSchema}
                onChange={(event) => setTargetSchema(event.target.value)}
                placeholder="public"
                disabled={running}
              />
            </label>
          ) : null}
          <label className="field">
            <span className="field-label">Target table</span>
            <input
              className="input mono"
              value={targetTable}
              onChange={(event) => setTargetTable(event.target.value)}
              disabled={running}
            />
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span className="field-label">
              Key columns <span className="field-hint">blank = primary key</span>
            </span>
            <input
              className="input mono"
              value={keyColumns}
              onChange={(event) => setKeyColumns(event.target.value)}
              placeholder="id"
              disabled={running}
            />
          </label>
          <label className="field">
            <span className="field-label">Row cap</span>
            <input
              className="input"
              value={maxRows}
              inputMode="numeric"
              onChange={(event) => setMaxRows(event.target.value.replace(/[^\d]/g, ""))}
              disabled={running}
            />
          </label>
          <label className="checkbox-field checkbox-inline">
            <input
              type="checkbox"
              checked={includeDeletes}
              onChange={(event) => setIncludeDeletes(event.target.checked)}
              disabled={running}
            />
            <span>Include deletes</span>
          </label>
        </div>

        {target?.readOnly ? (
          <div className="field-error" role="alert">
            The target connection is read-only; preview works, apply is refused.
          </div>
        ) : null}
        {error ? (
          <div className="field-error" role="alert">
            {error}
          </div>
        ) : null}

        {applied ? (
          <div className="transfer-result" role="status">
            <strong>
              Applied {applied.statements} statement{applied.statements === 1 ? "" : "s"},{" "}
              {formatCount(Number(applied.affectedRows), "rows")} affected.
            </strong>
          </div>
        ) : null}

        {preview ? (
          <div className="compare-preview">
            <div className="compare-counts">
              <span className="compare-pill compare-insert">{preview.inserts} insert</span>
              <span className="compare-pill compare-update">{preview.updates} update</span>
              <span className="compare-pill compare-delete">{preview.deletes} delete</span>
              <span className="compare-pill">{preview.unchanged} unchanged</span>
              {preview.truncated ? (
                <span className="compare-pill compare-warn">row cap reached</span>
              ) : null}
            </div>
            <div className="compare-key">key: {preview.keyColumns.join(", ") || "none"}</div>
            <div className="compare-table-wrap">
              <table className="compare-table">
                <thead>
                  <tr>
                    <th>change</th>
                    <th>key</th>
                    <th>columns</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((change, index) => (
                    <tr key={index}>
                      <td className={`compare-${change.kind}`}>{change.kind}</td>
                      <td className="mono">{change.key.map(cellText).join(", ")}</td>
                      <td className="mono">
                        {(change.changedColumns ?? []).join(", ") || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <span className="field-hint">
              Showing {preview.sample.length} of {changeCount} change(s).
            </span>
          </div>
        ) : null}
      </Dialog>

      {confirmApply && preview ? (
        <ConfirmDialog
          title={`Apply ${changeCount} change${changeCount === 1 ? "" : "s"}?`}
          tone="danger"
          confirmLabel="Apply changes"
          busy={applying}
          message={
            <>
              The diff is applied to <strong>{targetSchema || targetDatabase}.{targetTable}</strong> in one
              transaction. Inserts, updates
              {includeDeletes ? " and deletes" : ""} are included.
            </>
          }
          onConfirm={() => void apply()}
          onClose={() => setConfirmApply(false)}
        />
      ) : null}
    </>
  );
}
