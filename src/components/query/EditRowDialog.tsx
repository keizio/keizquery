import { useState } from "react";
import {
  cellEditText,
  cellText,
  cellsEqual,
  coerceCell,
} from "../../lib/cells";
import type { Cell, IpcError } from "../../lib/ipc";
import type { EditRowField, EditRowTarget } from "../../lib/edit-row";
import { Dialog } from "../ui/Dialog";

interface Props {
  target: EditRowTarget;
  initial: Record<string, Cell>;
  saving: boolean;
  error: IpcError | null;
  mode?: "save" | "stage";
  onSave: (changes: Record<string, Cell>) => void;
  onClose: () => void;
}

interface FieldState {
  text: string;
  isNull: boolean;
  error: string | null;
}

function kindSeed(kind: Cell["k"]): Cell {
  switch (kind) {
    case "int":
      return { k: "int", v: "0" };
    case "dec":
      return { k: "dec", v: "0" };
    case "float":
      return { k: "float", v: 0 };
    case "bool":
      return { k: "bool", v: false };
    case "json":
      return { k: "json", v: null };
    case "bytes":
      return { k: "bytes", v: "" };
    case "uuid":
      return { k: "uuid", v: "" };
    case "time":
      return { k: "time", v: "" };
    case "null":
      return { k: "null" };
    default:
      return { k: "text", v: "" };
  }
}

function baseCell(field: EditRowField, original: Cell): Cell {
  return original.k === "null" ? kindSeed(field.kind) : original;
}

function validate(
  field: EditRowField,
  state: FieldState,
  original: Cell,
): string | null {
  if (state.isNull) return null;
  return coerceCell(state.text, baseCell(field, original)).error ?? null;
}

function cellFor(
  field: EditRowField,
  state: FieldState,
  original: Cell,
): Cell | null {
  if (state.isNull) return { k: "null" };
  return coerceCell(state.text, baseCell(field, original)).cell ?? null;
}

export function EditRowDialog({
  target,
  initial,
  saving,
  error,
  mode = "save",
  onSave,
  onClose,
}: Props) {
  const [fields, setFields] = useState<Record<string, FieldState>>(() => {
    const seeded: Record<string, FieldState> = {};
    for (const field of target.fields) {
      const cell = initial[field.source] ?? { k: "null" };
      seeded[field.source] = {
        text: cell.k === "null" ? "" : cellEditText(cell),
        isNull: cell.k === "null",
        error: null,
      };
    }
    return seeded;
  });

  const change = (field: EditRowField, patch: Partial<FieldState>) => {
    setFields((current) => {
      const next = { ...current[field.source], ...patch };
      const original = initial[field.source] ?? { k: "null" };
      next.error = validate(field, next, original);
      return { ...current, [field.source]: next };
    });
  };

  const collect = () => {
    const changes: Record<string, Cell> = {};
    let invalid = false;
    for (const field of target.fields) {
      if (field.readOnly) continue;
      const state = fields[field.source];
      const original = initial[field.source] ?? { k: "null" };
      if (!state || state.error) {
        invalid = true;
        continue;
      }
      const cell = cellFor(field, state, original);
      if (!cell) {
        invalid = true;
        continue;
      }
      if (!cellsEqual(cell, original)) changes[field.source] = cell;
    }
    return { changes, invalid };
  };

  const { changes, invalid } = collect();
  const changed = Object.keys(changes).length > 0;
  const firstEditable = target.fields.findIndex((field) => !field.readOnly);
  const staging = mode === "stage";

  const submit = () => {
    if (saving || invalid || !changed) return;
    onSave(changes);
  };

  return (
    <Dialog
      title="Edit row"
      subtitle={
        <span className="mono">
          {target.database}
          {target.database !== target.schema ? ` / ${target.schema}` : ""}.
          {target.table}
        </span>
      }
      onClose={onClose}
      width={640}
      busy={saving}
      footer={
        <>
          <span className="dialog-foot-note">
            {staging
              ? "Only changed fields are staged; Apply commits them."
              : "Only changed fields are sent; the primary key identifies the row."}
          </span>
          <span className="dialog-foot-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={submit}
            disabled={saving || invalid || !changed}
          >
            {saving ? "Saving…" : staging ? "Stage changes" : "Save changes"}
          </button>
        </>
      }
    >
      <div className="form-grid">
        {target.fields.map((field, index) => {
          const original = initial[field.source] ?? { k: "null" };
          const state = fields[field.source];
          const readOnly = field.readOnly || field.kind === "bytes";
          const long = field.kind === "json" || (state?.text.length ?? 0) > 80;
          return (
            <div key={field.source} className="field field-span-2">
              <span className="field-label">
                {field.label}
                {field.source !== field.label ? (
                  <span className="field-hint"> · {field.source}</span>
                ) : null}
                <span className="field-hint"> · {field.typeName}</span>
                {field.primaryKey ? <span className="mini-badge">PK</span> : null}
                {readOnly && !field.primaryKey ? (
                  <span className="field-hint"> · read-only</span>
                ) : null}
              </span>

              {readOnly ? (
                <input
                  className="input mono"
                  value={original.k === "null" ? "NULL" : cellText(original)}
                  disabled
                  spellCheck={false}
                />
              ) : (
                <>
                  {long ? (
                    <textarea
                      className="input mono"
                      rows={field.kind === "json" ? 4 : 3}
                      value={state.isNull ? "" : state.text}
                      onChange={(event) =>
                        change(field, { text: event.target.value, isNull: false })
                      }
                      disabled={saving || (state.isNull && field.nullable)}
                      spellCheck={false}
                      autoFocus={index === firstEditable}
                      aria-invalid={Boolean(state.error)}
                      aria-label={field.label}
                    />
                  ) : (
                    <input
                      className="input mono"
                      value={state.isNull ? "" : state.text}
                      onChange={(event) =>
                        change(field, { text: event.target.value, isNull: false })
                      }
                      disabled={saving || (state.isNull && field.nullable)}
                      spellCheck={false}
                      autoFocus={index === firstEditable}
                      aria-invalid={Boolean(state.error)}
                      aria-label={field.label}
                    />
                  )}
                  {field.nullable && !field.primaryKey ? (
                    <label className="checkbox-field checkbox-inline">
                      <input
                        type="checkbox"
                        checked={state.isNull}
                        onChange={(event) =>
                          change(field, {
                            isNull: event.target.checked,
                            error: null,
                          })
                        }
                        disabled={saving}
                      />
                      Set NULL
                    </label>
                  ) : null}
                  {state.error ? (
                    <span className="field-error">{state.error}</span>
                  ) : null}
                </>
              )}
            </div>
          );
        })}

        {error ? (
          <div className="inline-error" role="alert">
            <strong>{error.code}</strong>
            <span>{error.message}</span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
