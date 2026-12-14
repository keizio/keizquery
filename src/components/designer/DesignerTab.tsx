import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CircleExclamationPoint,
  Copy,
  KeyRound,
  LoaderCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash,
} from "lucide-react";
import clsx from "clsx";
import {
  applyTableDesign,
  getTableSchema,
  previewTableDesign,
  toIpcError,
  type ColumnDesign,
  type DdlPreview,
  type IpcError,
  type IndexDesign,
  type TableDesign,
  type TableSchema,
} from "../../lib/ipc";
import { DIALECTS } from "../../lib/dialect";
import { copyText } from "../../lib/clipboard";
import { useApp, type DesignerDocTab } from "../../state/app";
import { useToast } from "../ui/Toast";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EmptyState, ErrorState, Spinner } from "../ui/Feedback";
import { invalidateSchemaCache } from "../query/QueryTab";

function emptyColumn(index: number): ColumnDesign {
  return {
    name: `column_${index}`,
    typeName: "VARCHAR(255)",
    nullable: true,
    defaultValue: null,
    primaryKey: false,
    autoIncrement: false,
    unique: false,
    comment: null,
  };
}

function createDesign(dialect: string): TableDesign {
  return {
    name: "new_table",
    originalName: null,
    columns: [
      {
        name: "id",
        typeName: dialect === "postgres" ? "bigserial" : "BIGINT",
        nullable: false,
        defaultValue: null,
        primaryKey: true,
        autoIncrement: true,
        unique: false,
        comment: null,
      },
      emptyColumn(2),
    ],
    indexes: [],
    comment: null,
    engine: dialect === "mysql" || dialect === "mariadb" ? "InnoDB" : null,
    charset: dialect === "mysql" || dialect === "mariadb" ? "utf8mb4" : null,
  };
}

function fromSchema(schema: TableSchema): TableDesign {
  const uniqueSingles = new Set(
    schema.indexes
      .filter((index) => index.unique && !index.primary && index.columns.length === 1)
      .map((index) => index.columns[0]),
  );
  return {
    name: schema.name,
    originalName: schema.name,
    columns: schema.columns.map((column) => ({
      name: column.name,
      typeName: column.typeName,
      nullable: column.nullable,
      defaultValue: column.defaultValue,
      primaryKey: column.primaryKey,
      autoIncrement: column.autoIncrement,
      unique: uniqueSingles.has(column.name),
      comment: column.comment,
    })),
    indexes: schema.indexes
      .filter((index) => !index.primary)
      .map((index) => ({
        name: index.name,
        columns: [...index.columns],
        unique: index.unique,
      })),
    comment: schema.comment,
    engine: null,
    charset: null,
  };
}

export function DesignerTab({ tab }: { tab: DesignerDocTab }) {
  const { profiles, setTabDirty, updateTab, reloadNamespace } = useApp();
  const { notify } = useToast();
  const profile = profiles.find((item) => item.id === tab.connectionId);
  const dialect = profile?.dialect ?? "mysql";

  const [design, setDesign] = useState<TableDesign | null>(null);
  const [schema, setSchema] = useState<TableSchema | null>(null);
  const [loading, setLoading] = useState(tab.table !== null);
  const [loadError, setLoadError] = useState<IpcError | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<DdlPreview | null>(null);
  const [previewError, setPreviewError] = useState<IpcError | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<IpcError | null>(null);
  const [appliedStatements, setAppliedStatements] = useState<string[] | null>(null);
  const [discardConfirm, setDiscardConfirm] = useState(false);

  const initialDesign = useRef<TableDesign | null>(null);

  useEffect(() => {
    if (tab.table === null) {
      const created = createDesign(dialect);
      setDesign(created);
      initialDesign.current = created;
      setSchema(null);
      setLoading(false);
      setLoadError(null);
      setDirty(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setLoadError(null);
    getTableSchema(tab.connectionId, tab.database, tab.schema, tab.table)
      .then((value) => {
        if (!alive) return;
        const next = fromSchema(value);
        setSchema(value);
        setDesign(next);
        initialDesign.current = next;
        setDirty(false);
        setPreview(null);
      })
      .catch((error) => {
        if (!alive) return;
        setLoadError(toIpcError(error));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [dialect, loadNonce, tab.connectionId, tab.database, tab.schema, tab.table]);

  useEffect(() => {
    setTabDirty(tab.id, dirty);
  }, [dirty, setTabDirty, tab.id]);

  const meta = DIALECTS[dialect];
  const mysql = dialect === "mysql" || dialect === "mariadb";
  const readOnly = profile?.readOnly ?? false;
  const isCreate = design?.originalName === null;

  const patch = (updater: (current: TableDesign) => TableDesign) => {
    setDesign((current) => (current ? updater(current) : current));
    setDirty(true);
    setAppliedStatements(null);
    setPreview(null);
    setPreviewError(null);
  };

  const patchColumn = (index: number, changes: Partial<ColumnDesign>) => {
    patch((current) => {
      const previous = current.columns[index];
      const columns = current.columns.map((column, columnIndex) => {
        if (columnIndex !== index) return column;
        const next = { ...column, ...changes };
        if (changes.primaryKey === true) {
          next.nullable = false;
        }
        return next;
      });
      const renamed =
        changes.name !== undefined &&
        previous !== undefined &&
        previous.name !== changes.name;
      const indexes = renamed
        ? current.indexes.map((item) => ({
            ...item,
            columns: item.columns.map((name) =>
              name === previous.name ? (changes.name as string) : name,
            ),
          }))
        : current.indexes;
      return { ...current, columns, indexes };
    });
  };

  const moveColumn = (index: number, delta: number) => {
    const target = index + delta;
    if (!design || target < 0 || target >= design.columns.length) return;
    patch((current) => {
      const columns = [...current.columns];
      const [moved] = columns.splice(index, 1);
      columns.splice(target, 0, moved);
      return { ...current, columns };
    });
  };

  const addColumn = () => {
    patch((current) => {
      let index = current.columns.length + 1;
      let candidate = emptyColumn(index);
      const taken = new Set(current.columns.map((column) => column.name.toLowerCase()));
      while (taken.has(candidate.name.toLowerCase())) {
        index += 1;
        candidate = emptyColumn(index);
      }
      return { ...current, columns: [...current.columns, candidate] };
    });
  };

  const removeColumn = (index: number) => {
    patch((current) => {
      const removed = current.columns[index];
      return {
        ...current,
        columns: current.columns.filter((_, columnIndex) => columnIndex !== index),
        indexes: current.indexes
          .map((index_) => ({
            ...index_,
            columns: index_.columns.filter((name) => name !== removed?.name),
          }))
          .filter((index_) => index_.columns.length > 0),
      };
    });
  };

  const addIndex = () => {
    patch((current) => ({
      ...current,
      indexes: [
        ...current.indexes,
        {
          name: `idx_${current.name || "table"}_${current.indexes.length + 1}`,
          columns:
            current.columns.length > 0 ? [current.columns[0].name] : [],
          unique: false,
        },
      ],
    }));
  };

  const patchIndex = (index: number, changes: Partial<IndexDesign>) => {
    patch((current) => ({
      ...current,
      indexes: current.indexes.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...changes } : item,
      ),
    }));
  };

  const toggleIndexColumn = (index: number, column: string) => {
    const target = design?.indexes[index];
    if (!target) return;
    const columns = target.columns.includes(column)
      ? target.columns.filter((name) => name !== column)
      : [...target.columns, column];
    patchIndex(index, { columns });
  };

  const validate = (): string | null => {
    if (!design) return "No design loaded.";
    if (!design.name.trim()) return "Table name is required.";
    if (design.columns.length === 0) return "A table needs at least one column.";
    const seen = new Set<string>();
    for (const column of design.columns) {
      if (!column.name.trim()) return "Every column needs a name.";
      const key = column.name.trim().toLowerCase();
      if (seen.has(key)) return `Duplicate column name “${column.name}”.`;
      seen.add(key);
      if (!column.typeName.trim()) return `Column “${column.name}” needs a type.`;
    }
    for (const index of design.indexes) {
      if (!index.name.trim()) return "Every index needs a name.";
      if (index.columns.length === 0) return `Index “${index.name}” has no columns.`;
    }
    return null;
  };

  const runPreview = async (): Promise<DdlPreview | null> => {
    if (!design) return null;
    const problem = validate();
    if (problem) {
      notify(problem, "error");
      return null;
    }
    setPreviewing(true);
    setPreviewError(null);
    try {
      const result = await previewTableDesign(tab.connectionId, tab.database, tab.schema, design);
      setPreview(result);
      return result;
    } catch (error) {
      setPreviewError(toIpcError(error));
      return null;
    } finally {
      setPreviewing(false);
    }
  };

  const prepareApply = async () => {
    const result = await runPreview();
    if (result) setConfirming(true);
  };

  const apply = async () => {
    if (!design) return;
    setApplying(true);
    setApplyError(null);
    try {
      const result = await applyTableDesign(tab.connectionId, tab.database, tab.schema, design);
      const settled: TableDesign = isCreate
        ? { ...design, originalName: design.name }
        : design;
      setAppliedStatements(result.statements);
      setPreview(result);
      setDirty(false);
      initialDesign.current = settled;
      setConfirming(false);
      notify(
        isCreate ? `Created ${design.name}.` : `Altered ${design.name}.`,
        "success",
      );
      invalidateSchemaCache(tab.connectionId, tab.database, tab.schema);
      if (isCreate) {
        updateTab(tab.id, (current) =>
          current.kind === "designer"
            ? {
                ...current,
                table: design.name,
                title: `${design.name} — design`,
              }
            : current,
        );
        setDesign(settled);
      }
      await reloadNamespace(tab.connectionId, tab.database, tab.schema);
    } catch (error) {
      const ipcError = toIpcError(error);
      setApplyError(ipcError);
      setConfirming(false);
      notify("Apply failed.", "error", ipcError.message);
    } finally {
      setApplying(false);
    }
  };

  const reset = () => {
    if (!initialDesign.current) return;
    setDesign(initialDesign.current);
    setDirty(false);
    setPreview(null);
    setPreviewError(null);
    setApplyError(null);
    setAppliedStatements(null);
  };

  const copyStatements = async () => {
    if (!preview) return;
    try {
      await copyText(preview.statements.join("\n\n"));
      notify("DDL copied.", "success");
    } catch (error) {
      notify("Copy failed.", "error", String(error));
    }
  };

  const typeOptions = useMemo(() => {
    const set = new Set(meta.typeSuggestions);
    for (const column of schema?.columns ?? []) set.add(column.typeName);
    return Array.from(set);
  }, [meta.typeSuggestions, schema]);

  if (loading) {
    return (
      <div className="doc designer-doc">
        <div className="loading-block">
          <Spinner size={16} /> Reading the table definition…
        </div>
      </div>
    );
  }

  if (loadError || !design) {
    return (
      <div className="doc designer-doc">
        <ErrorState
          error={loadError ?? new Error("The designer has no design.")}
          onRetry={() => setLoadNonce((nonce) => nonce + 1)}
        />
      </div>
    );
  }

  return (
    <div className="doc designer-doc">
      <div className="doc-toolbar">
        <span className="doc-context">
          <span className="doc-context-name">{profile?.name ?? "Missing connection"}</span>
          <span className="doc-context-sep">/</span>
          <span className="mono">
            {tab.schema === tab.database ? tab.database : `${tab.database} / ${tab.schema}`}
          </span>
          <span className="doc-context-sep">/</span>
          <span className="tree-name">{isCreate ? "new table" : design.name}</span>
          <span className="mini-badge">{isCreate ? "CREATE" : "ALTER"}</span>
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setDiscardConfirm(true)}
          disabled={!dirty || applying}
        >
          <RotateCcw size={13} /> Discard
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setLoadNonce((nonce) => nonce + 1)}
          disabled={isCreate || applying}
        >
          <RefreshCw size={13} /> Reload
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void runPreview()}
          disabled={previewing || applying}
        >
          {previewing ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}
          Preview SQL
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => void prepareApply()}
          disabled={applying || previewing || readOnly || !dirty}
          title={readOnly ? "This profile is read-only" : undefined}
        >
          {applying ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />}
          Apply DDL
        </button>
      </div>

      {readOnly ? (
        <div className="banner banner-warn" role="note">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>This connection is read-only; Rust refuses the DDL even if you edit the form.</span>
        </div>
      ) : null}

      {applyError ? (
        <div className="banner banner-error" role="alert">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>
            <strong>{applyError.code}</strong> {applyError.message}
          </span>
        </div>
      ) : null}

      {appliedStatements ? (
        <div className="banner banner-ok" role="status">
          <span>Applied {appliedStatements.length} statement{appliedStatements.length === 1 ? "" : "s"}.</span>
          <button type="button" className="link-button" onClick={() => setAppliedStatements(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="designer-body">
        <div className="designer-form">
          <section className="designer-section">
            <div className="designer-section-head">
              <h3>Columns</h3>
              <span className="muted">{design.columns.length}</span>
              <span className="spacer" />
              <button type="button" className="btn btn-sm" onClick={addColumn}>
                <Plus size={12} /> Add column
              </button>
            </div>
            <div className="designer-table-wrap">
              <table className="designer-table">
                <thead>
                  <tr>
                    <th className="dt-move" aria-label="Order" />
                    <th>Name</th>
                    <th>Type</th>
                    <th className="dt-check">Null</th>
                    <th>Default</th>
                    <th className="dt-check">PK</th>
                    <th className="dt-check">Auto</th>
                    <th className="dt-check">Unique</th>
                    <th>Comment</th>
                    <th className="dt-actions" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {design.columns.map((column, index) => (
                    <tr key={index}>
                      <td className="dt-move">
                        <div className="move-buttons">
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label={`Move ${column.name} up`}
                            disabled={index === 0}
                            onClick={() => moveColumn(index, -1)}
                          >
                            <ArrowUp size={11} />
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label={`Move ${column.name} down`}
                            disabled={index === design.columns.length - 1}
                            onClick={() => moveColumn(index, 1)}
                          >
                            <ArrowDown size={11} />
                          </button>
                        </div>
                      </td>
                      <td>
                        <input
                          className="input input-sm mono"
                          value={column.name}
                          onChange={(event) =>
                            patchColumn(index, { name: event.target.value })
                          }
                          aria-label={`Column ${index + 1} name`}
                          spellCheck={false}
                        />
                      </td>
                      <td>
                        <input
                          className="input input-sm mono"
                          value={column.typeName}
                          onChange={(event) =>
                            patchColumn(index, { typeName: event.target.value })
                          }
                          list="designer-types"
                          aria-label={`Column ${index + 1} type`}
                          spellCheck={false}
                        />
                      </td>
                      <td className="dt-check">
                        <input
                          type="checkbox"
                          checked={column.nullable}
                          onChange={(event) =>
                            patchColumn(index, {
                              nullable: event.target.checked,
                              ...(event.target.checked ? { primaryKey: false } : {}),
                            })
                          }
                          aria-label={`${column.name} nullable`}
                        />
                      </td>
                      <td>
                        <input
                          className="input input-sm mono"
                          value={column.defaultValue ?? ""}
                          onChange={(event) =>
                            patchColumn(index, {
                              defaultValue:
                                event.target.value === "" ? null : event.target.value,
                            })
                          }
                          placeholder="NULL"
                          aria-label={`${column.name} default`}
                          spellCheck={false}
                        />
                      </td>
                      <td className="dt-check">
                        <input
                          type="checkbox"
                          checked={column.primaryKey}
                          onChange={(event) =>
                            patchColumn(index, { primaryKey: event.target.checked })
                          }
                          aria-label={`${column.name} primary key`}
                        />
                      </td>
                      <td className="dt-check">
                        <input
                          type="checkbox"
                          checked={column.autoIncrement}
                          onChange={(event) =>
                            patchColumn(index, { autoIncrement: event.target.checked })
                          }
                          aria-label={`${column.name} auto increment`}
                        />
                      </td>
                      <td className="dt-check">
                        <input
                          type="checkbox"
                          checked={column.unique}
                          onChange={(event) =>
                            patchColumn(index, { unique: event.target.checked })
                          }
                          aria-label={`${column.name} unique`}
                        />
                      </td>
                      <td>
                        <input
                          className="input input-sm"
                          value={column.comment ?? ""}
                          onChange={(event) =>
                            patchColumn(index, {
                              comment: event.target.value === "" ? null : event.target.value,
                            })
                          }
                          aria-label={`${column.name} comment`}
                          placeholder="—"
                        />
                      </td>
                      <td className="dt-actions">
                        <button
                          type="button"
                          className="icon-button icon-button-xs"
                          aria-label={`Remove ${column.name}`}
                          onClick={() => removeColumn(index)}
                          disabled={design.columns.length === 1}
                        >
                          <Trash size={12} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <datalist id="designer-types">
                {typeOptions.map((type) => (
                  <option key={type} value={type} />
                ))}
              </datalist>
            </div>
          </section>

          <section className="designer-section">
            <div className="designer-section-head">
              <h3>Indexes</h3>
              <span className="muted">{design.indexes.length}</span>
              <span className="spacer" />
              <button type="button" className="btn btn-sm" onClick={addIndex}>
                <Plus size={12} /> Add index
              </button>
            </div>
            {design.indexes.length === 0 ? (
              <p className="designer-empty">No secondary indexes. The primary key is implied by the PK column flags.</p>
            ) : (
              <div className="index-list">
                {design.indexes.map((index, indexNumber) => (
                  <div key={indexNumber} className="index-row">
                    <input
                      className="input input-sm mono index-name"
                      value={index.name}
                      onChange={(event) =>
                        patchIndex(indexNumber, { name: event.target.value })
                      }
                      aria-label={`Index ${indexNumber + 1} name`}
                      spellCheck={false}
                    />
                    <label className="checkbox-field checkbox-inline">
                      <input
                        type="checkbox"
                        checked={index.unique}
                        onChange={(event) =>
                          patchIndex(indexNumber, { unique: event.target.checked })
                        }
                      />
                      <span>Unique</span>
                    </label>
                    <div className="index-cols" role="group" aria-label={`Index ${index.name} columns`}>
                      {design.columns.map((column) => {
                        const active = index.columns.includes(column.name);
                        return (
                          <button
                            key={column.name}
                            type="button"
                            className={clsx("chip", active && "chip-active")}
                            aria-pressed={active}
                            onClick={() => toggleIndexColumn(indexNumber, column.name)}
                          >
                            {column.name || "(unnamed)"}
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      className="icon-button icon-button-xs"
                      aria-label={`Remove index ${index.name}`}
                      onClick={() =>
                        patch((current) => ({
                          ...current,
                          indexes: current.indexes.filter(
                            (_, itemIndex) => itemIndex !== indexNumber,
                          ),
                        }))
                      }
                    >
                      <Trash size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="designer-section">
            <div className="designer-section-head">
              <h3>Options</h3>
            </div>
            <div className="options-grid">
              <label className="field">
                <span className="field-label">Table name</span>
                <input
                  className="input mono"
                  value={design.name}
                  onChange={(event) => patch((current) => ({ ...current, name: event.target.value }))}
                  readOnly={!isCreate}
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span className="field-label">Comment</span>
                <input
                  className="input"
                  value={design.comment ?? ""}
                  onChange={(event) =>
                    patch((current) => ({
                      ...current,
                      comment: event.target.value === "" ? null : event.target.value,
                    }))
                  }
                  placeholder="—"
                />
              </label>
              {mysql ? (
                <>
                  <label className="field">
                    <span className="field-label">Engine</span>
                    <input
                      className="input mono"
                      value={design.engine ?? ""}
                      onChange={(event) =>
                        patch((current) => ({
                          ...current,
                          engine: event.target.value === "" ? null : event.target.value,
                        }))
                      }
                      placeholder="InnoDB"
                      list="designer-engines"
                      spellCheck={false}
                    />
                    <datalist id="designer-engines">
                      <option value="InnoDB" />
                      <option value="MyISAM" />
                      <option value="Aria" />
                    </datalist>
                  </label>
                  <label className="field">
                    <span className="field-label">Charset</span>
                    <input
                      className="input mono"
                      value={design.charset ?? ""}
                      onChange={(event) =>
                        patch((current) => ({
                          ...current,
                          charset: event.target.value === "" ? null : event.target.value,
                        }))
                      }
                      placeholder="utf8mb4"
                      list="designer-charsets"
                      spellCheck={false}
                    />
                    <datalist id="designer-charsets">
                      <option value="utf8mb4" />
                      <option value="utf8" />
                      <option value="latin1" />
                    </datalist>
                  </label>
                </>
              ) : null}
            </div>
          </section>

          {schema && !isCreate ? (
            <section className="designer-section">
              <div className="designer-section-head">
                <h3>Foreign keys</h3>
                <span className="muted">Read-only in this MVP</span>
              </div>
              {schema.foreignKeys.length === 0 ? (
                <p className="designer-empty">No foreign keys on this table.</p>
              ) : (
                <ul className="fk-list">
                  {schema.foreignKeys.map((fk) => (
                    <li key={fk.name}>
                      <KeyRound size={12} aria-hidden="true" />
                      <span className="mono">{fk.name}</span>
                      <span className="muted">
                        {fk.columns.join(", ")} → {fk.refTable}({fk.refColumns.join(", ")})
                      </span>
                      {fk.onDelete ? <span className="mini-badge">ON DELETE {fk.onDelete}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </div>

        <aside className="designer-preview" aria-label="SQL preview">
          <div className="designer-preview-head">
            <h3>SQL preview</h3>
            <span className="spacer" />
            {preview ? (
              <button
                type="button"
                className="icon-button icon-button-xs"
                aria-label="Copy DDL"
                onClick={() => void copyStatements()}
              >
                <Copy size={12} />
              </button>
            ) : null}
          </div>
          {previewError ? <ErrorState compact error={previewError} /> : null}
          {!preview && !previewError ? (
            <EmptyState
              compact
              icon={<Sparkles size={22} />}
              title="No preview yet"
              message="Press Preview SQL. Rust generates the statements; Apply runs exactly what you see."
            />
          ) : null}
          {preview?.warnings.length ? (
            <div className="preview-warnings" role="status">
              <strong>
                <CircleExclamationPoint size={12} aria-hidden="true" /> Warnings
              </strong>
              <ul>
                {preview.warnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {preview ? (
            <div className="preview-statements">
              {preview.statements.length === 0 ? (
                <p className="muted-note">No statements: the design matches the live table.</p>
              ) : (
                preview.statements.map((statement, index) => (
                  <pre key={index} className="mono preview-statement">
                    {statement}
                  </pre>
                ))
              )}
            </div>
          ) : null}
        </aside>
      </div>

      {discardConfirm ? (
        <ConfirmDialog
          title="Discard designer changes?"
          confirmLabel="Discard changes"
          tone="danger"
          message="The form returns to the last loaded definition. Nothing has been sent to the database."
          onConfirm={() => {
            reset();
            setDiscardConfirm(false);
          }}
          onClose={() => setDiscardConfirm(false)}
        />
      ) : null}

      {confirming && preview ? (
        <ConfirmDialog
          title={isCreate ? "Create this table?" : "Apply this DDL?"}
          confirmLabel={isCreate ? "Create table" : "Apply DDL"}
          busy={applying}
          message={
            <>
              {preview.statements.length} statement
              {preview.statements.length === 1 ? "" : "s"} will run on{" "}
              <strong className="mono">
                {tab.schema === tab.database ? tab.database : `${tab.database} / ${tab.schema}`}
              </strong>.
              {preview.warnings.length > 0
                ? ` ${preview.warnings.length} warning${preview.warnings.length === 1 ? "" : "s"} shown below.`
                : ""}
            </>
          }
          details={
            <div className="ddl-confirm">
              {preview.statements.map((statement, index) => (
                <pre key={index} className="mono">
                  {statement}
                </pre>
              ))}
              {preview.warnings.map((warning, index) => (
                <p key={`w-${index}`} className="ddl-warning">
                  {warning}
                </p>
              ))}
            </div>
          }
          onConfirm={() => void apply()}
          onClose={() => setConfirming(false)}
        />
      ) : null}

    </div>
  );
}
