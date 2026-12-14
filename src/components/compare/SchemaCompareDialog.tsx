import { useMemo, useState } from "react";
import { GitCompareArrows, LoaderCircle } from "lucide-react";
import {
  applyDiff,
  compareSchema,
  toIpcError,
  type ConnectionProfile,
  type SchemaDiffPreview,
} from "../../lib/ipc";
import { useApp } from "../../state/app";
import { Dialog } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";

function family(dialect: string): "mysql" | "postgres" | "mongodb" {
  if (dialect === "postgres") return "postgres";
  if (dialect === "mongodb") return "mongodb";
  return "mysql";
}

export function SchemaCompareDialog({
  connectionId,
  database,
  schema,
  onClose,
}: {
  connectionId: string;
  database: string;
  schema: string;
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
  const [running, setRunning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SchemaDiffPreview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [includeDrops, setIncludeDrops] = useState(false);

  const target = profiles.find((profile) => profile.id === targetId);
  const changes = preview
    ? preview.tables.filter((table) => table.status !== "same")
    : [];
  const dropCount = changes.filter((table) => table.status === "drop").length;
  const statementCount = changes.reduce(
    (total, table) => total + table.statements.length,
    0,
  );
  const canApply =
    preview !== null &&
    statementCount > 0 &&
    (includeDrops || dropCount === 0) &&
    !target?.readOnly;

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const next = await compareSchema({
        sourceConnectionId: connectionId,
        sourceDatabase: database,
        sourceSchema: schema,
        targetConnectionId: targetId,
        targetDatabase: targetDatabase.trim(),
        targetSchema: targetSchema.trim() || targetDatabase.trim(),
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
      await applyDiff(preview.diffId);
      setConfirm(false);
      setPreview(null);
      onClose();
    } catch (caught) {
      setError(toIpcError(caught).message);
      setConfirm(false);
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <Dialog
        title="Compare schema"
        subtitle={`${schema === database ? database : `${database}.${schema}`} → ${targetSchema || targetDatabase}`}
        width={900}
        busy={running || applying}
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn" onClick={onClose} disabled={running || applying}>
              Close
            </button>
            <button type="button" className="btn" onClick={() => void run()} disabled={running}>
              {running ? <LoaderCircle size={13} className="spin" /> : <GitCompareArrows size={13} />}
              {running ? "Comparing…" : "Compare"}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setConfirm(true)}
              disabled={!canApply || applying}
            >
              Apply {statementCount} statement{statementCount === 1 ? "" : "s"}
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
          <label className="checkbox-field checkbox-inline">
            <input
              type="checkbox"
              checked={includeDrops}
              onChange={(event) => setIncludeDrops(event.target.checked)}
              disabled={running}
            />
            <span>Allow dropping target-only tables</span>
          </label>
        </div>

        {target?.readOnly ? (
          <div className="field-error" role="alert">
            The target connection is read-only; apply is refused.
          </div>
        ) : null}
        {error ? (
          <div className="field-error" role="alert">
            {error}
          </div>
        ) : null}

        {preview ? (
          <div className="schema-diff">
            {preview.tables.length === 0 ? (
              <p className="muted-note">No tables on either side.</p>
            ) : null}
            {preview.tables.map((table) => (
              <section key={table.name} className={`schema-diff-table schema-${table.status}`}>
                <header>
                  <span className="schema-status">{table.status}</span>
                  <strong className="mono">{table.name}</strong>
                  <span className="field-hint">
                    {table.statements.length} statement
                    {table.statements.length === 1 ? "" : "s"}
                  </span>
                </header>
                {table.statements.length > 0 ? (
                  <pre className="ddl-preview">{table.statements.join(";\n\n")};</pre>
                ) : null}
                {table.warnings.map((warning) => (
                  <p key={warning} className="field-hint">
                    {warning}
                  </p>
                ))}
              </section>
            ))}
          </div>
        ) : null}
      </Dialog>

      {confirm && preview ? (
        <ConfirmDialog
          title={`Apply ${statementCount} schema statement${statementCount === 1 ? "" : "s"}?`}
          tone="danger"
          confirmLabel="Apply schema changes"
          busy={applying}
          message={
            <>
              The target schema <strong>{targetSchema || targetDatabase}</strong> is changed in one
              transaction. Review the preview first; this cannot be undone automatically.
            </>
          }
          onConfirm={() => void apply()}
          onClose={() => setConfirm(false)}
        />
      ) : null}
    </>
  );
}
