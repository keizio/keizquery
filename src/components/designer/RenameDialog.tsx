import { useEffect, useState, type FormEvent } from "react";
import {
  applyRenameObject,
  previewRenameObject,
  toIpcError,
  type DdlPreview,
  type IpcError,
} from "../../lib/ipc";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Feedback";

interface Props {
  connectionId: string;
  database: string;
  schema: string;
  objectKind: "table" | "database";
  name: string;
  onRenamed: (newName: string) => void | Promise<void>;
  onClose: () => void;
}

export function RenameDialog({
  connectionId,
  database,
  schema,
  objectKind,
  name,
  onRenamed,
  onClose,
}: Props) {
  const [nextName, setNextName] = useState(name);
  const [preview, setPreview] = useState<DdlPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<IpcError | null>(null);
  const [error, setError] = useState<IpcError | null>(null);
  const [renaming, setRenaming] = useState(false);
  const trimmed = nextName.trim();
  const unchanged = trimmed === name;
  const valid = Boolean(trimmed) && !unchanged;

  useEffect(() => {
    let alive = true;
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(false);
    if (!trimmed || trimmed === name) return;
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      void previewRenameObject(
        connectionId,
        database,
        schema,
        objectKind,
        name,
        trimmed,
      )
        .then((result) => {
          if (!alive) return;
          setPreview(result);
          setPreviewLoading(false);
        })
        .catch((caught) => {
          if (!alive) return;
          setPreviewError(toIpcError(caught));
          setPreviewLoading(false);
        });
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [connectionId, database, objectKind, name, schema, trimmed]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (renaming || !valid || previewError || !preview) return;
    setRenaming(true);
    setError(null);
    try {
      await applyRenameObject(
        connectionId,
        database,
        schema,
        objectKind,
        name,
        trimmed,
      );
      setRenaming(false);
      await onRenamed(trimmed);
    } catch (caught) {
      setRenaming(false);
      setError(toIpcError(caught));
    }
  };

  const label = objectKind === "table" ? "table" : "database";

  return (
    <Dialog
      title={`Rename ${label}`}
      subtitle={
        <span className="mono">
          {objectKind === "database"
            ? database
            : `${database}${database !== schema ? ` / ${schema}` : ""}.${name}`}
        </span>
      }
      onClose={onClose}
      width={520}
      busy={renaming}
      footer={
        <>
          <span className="dialog-foot-spacer" />
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={renaming}
          >
            Cancel
          </button>
          <button
            type="submit"
            form="rename-object-form"
            className="btn btn-primary"
            disabled={renaming || !valid || previewLoading || !preview || Boolean(previewError)}
          >
            {renaming ? "Renaming…" : "Rename"}
          </button>
        </>
      }
    >
      <form id="rename-object-form" className="form-grid" onSubmit={submit}>
        <label className="field field-span-2">
          <span className="field-label">New name</span>
          <input
            className="input mono"
            value={nextName}
            onChange={(event) => {
              setNextName(event.target.value);
              setError(null);
            }}
            autoFocus
            spellCheck={false}
            aria-invalid={Boolean(error)}
          />
          {error ? <span className="field-error">{error.message}</span> : null}
        </label>

        {previewLoading ? (
          <span className="field-hint field-span-2">
            <Spinner size={12} /> Building SQL preview…
          </span>
        ) : previewError ? (
          <span className="field-error field-span-2">{previewError.message}</span>
        ) : preview ? (
          <>
            <pre className="mono snippet-preview field-span-2">
              {preview.statements.join(";\n")}
            </pre>
            {preview.warnings.length > 0 ? (
              <ul className="notice-list field-span-2">
                {preview.warnings.map((warning, index) => (
                  <li key={index}>
                    <span>{warning}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <span className="field-hint field-span-2">
              Open query tabs keep their SQL and may need editing where they
              mention the old name.
            </span>
          </>
        ) : null}
      </form>
    </Dialog>
  );
}
