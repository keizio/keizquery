import { useMemo, useState } from "react";
import { ArrowRightLeft, LoaderCircle } from "lucide-react";
import {
  toIpcError,
  transferTable,
  type TransferResult,
} from "../../lib/ipc";
import { useApp } from "../../state/app";
import { Dialog } from "../ui/Dialog";

function family(dialect: string): "mysql" | "postgres" | "mongodb" {
  if (dialect === "postgres") return "postgres";
  if (dialect === "mongodb") return "mongodb";
  return "mysql";
}

export function TransferDialog({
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
  const compatible = useMemo(
    () =>
      profiles.filter(
        (profile) =>
          source !== undefined &&
          family(profile.dialect) === family(source.dialect),
      ),
    [profiles, connectionId, source],
  );
  const [targetId, setTargetId] = useState(connectionId);
  const [targetDatabase, setTargetDatabase] = useState(database);
  const [targetSchema, setTargetSchema] = useState(schema);
  const [targetTable, setTargetTable] = useState(table);
  const [mode, setMode] = useState<"append" | "truncate">("append");
  const [createTable, setCreateTable] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TransferResult | null>(null);

  const target = profiles.find((profile) => profile.id === targetId);
  const targetReadOnly = target?.readOnly ?? false;

  const run = async () => {
    if (running) return;
    if (!targetDatabase.trim() || !targetTable.trim()) {
      setError("Target database and table are required.");
      return;
    }
    setError(null);
    setRunning(true);
    try {
      const next = await transferTable({
        sourceConnectionId: connectionId,
        sourceDatabase: database,
        sourceSchema: schema,
        sourceTable: table,
        targetConnectionId: targetId,
        targetDatabase: targetDatabase.trim(),
        targetSchema: targetSchema.trim() || targetDatabase.trim(),
        targetTable: targetTable.trim(),
        mode,
        createTable,
      });
      setResult(next);
    } catch (caught) {
      setError(toIpcError(caught).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog
      title="Transfer data"
      subtitle={`${schema === database ? database : `${database}.${schema}`}.${table}`}
      width={520}
      busy={running}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={running}
          >
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void run()}
            disabled={
              running ||
              targetReadOnly ||
              !targetDatabase.trim() ||
              !targetTable.trim()
            }
          >
            {running ? (
              <LoaderCircle size={13} className="spin" />
            ) : (
              <ArrowRightLeft size={13} />
            )}
            {running ? "Transferring…" : "Transfer data"}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Target connection</span>
        <select
          className="input"
          value={targetId}
          onChange={(event) => {
            setTargetId(event.target.value);
            setResult(null);
            setError(null);
          }}
          disabled={running || compatible.length === 0}
        >
          {compatible.length === 0 ? (
            <option value={connectionId}>No compatible connection</option>
          ) : null}
          {compatible.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name} · {profile.dialect}
              {profile.readOnly ? " · read-only" : ""}
            </option>
          ))}
        </select>
        <span className="field-hint">
          v1 copies within MySQL/MariaDB or within PostgreSQL. Cross-engine
          transfer is not supported yet.
        </span>
      </label>

      <div className="field-row">
        <label className="field">
          <span className="field-label">Target database</span>
          <input
            className="input mono"
            value={targetDatabase}
            onChange={(event) => setTargetDatabase(event.target.value)}
            spellCheck={false}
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
              spellCheck={false}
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
            spellCheck={false}
            disabled={running}
          />
        </label>
      </div>

      <label className="field">
        <span className="field-label">Rows in the target</span>
        <select
          className="input"
          value={mode}
          onChange={(event) =>
            setMode(event.target.value as "append" | "truncate")
          }
          disabled={running}
        >
          <option value="append">Append to existing rows</option>
          <option value="truncate">Truncate target first</option>
        </select>
      </label>

      <label className="checkbox-field checkbox-inline">
        <input
          type="checkbox"
          checked={createTable}
          onChange={(event) => setCreateTable(event.target.checked)}
          disabled={running}
        />
        <span>Create the target table if it does not exist</span>
      </label>

      {targetReadOnly ? (
        <div className="field-error" role="alert">
          The target connection is read-only. Disable the flag on that
          connection first.
        </div>
      ) : null}
      {error ? (
        <div className="field-error" role="alert">
          {error}
        </div>
      ) : null}

      {result ? (
        <div className="transfer-result" role="status">
          <strong>
            Copied {result.rows.toLocaleString()} row
            {result.rows === 1 ? "" : "s"}
            {result.skipped > 0
              ? `, skipped ${result.skipped.toLocaleString()}`
              : ""}
            .
          </strong>{" "}
          {result.createdTable ? "Target table created. " : ""}
          {result.durationMs} ms.
          {result.warnings.map((warning) => (
            <p key={warning} className="field-hint">
              {warning}
            </p>
          ))}
          {result.errors.length > 0 ? (
            <ul className="transfer-errors">
              {result.errors.map((rowError) => (
                <li key={rowError} className="mono">
                  {rowError}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
