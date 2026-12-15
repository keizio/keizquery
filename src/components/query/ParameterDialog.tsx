import { useState } from "react";
import { type Cell, type QueryParameters } from "../../lib/ipc";
import { Dialog } from "../ui/Dialog";

export interface ParamValues {
  positional: Cell[];
  named: Record<string, Cell>;
}

type ValueKind = "text" | "number" | "boolean" | "null";

interface Props {
  info: QueryParameters;
  values: ParamValues;
  onSubmit: (values: ParamValues) => void;
  onClose: () => void;
}

interface RowState {
  kind: ValueKind;
  text: string;
}

function kindOf(cell: Cell | undefined): ValueKind {
  if (!cell) return "text";
  switch (cell.k) {
    case "null":
      return "null";
    case "int":
    case "dec":
    case "float":
      return "number";
    case "bool":
      return "boolean";
    default:
      return "text";
  }
}

function textOf(cell: Cell | undefined): string {
  if (!cell) return "";
  switch (cell.k) {
    case "int":
    case "dec":
    case "text":
    case "time":
    case "uuid":
      return cell.v;
    case "float":
      return String(cell.v);
    case "bool":
      return cell.v ? "true" : "false";
    case "json":
      return JSON.stringify(cell.v);
    default:
      return "";
  }
}

function toCell(row: RowState): Cell | null {
  switch (row.kind) {
    case "null":
      return { k: "null" };
    case "number": {
      const value = row.text.trim();
      if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(value)) return null;
      return /^[+-]?\d+$/.test(value)
        ? { k: "int", v: value }
        : { k: "float", v: Number(value) };
    }
    case "boolean":
      if (row.text === "true") return { k: "bool", v: true };
      if (row.text === "false") return { k: "bool", v: false };
      return null;
    default:
      return { k: "text", v: row.text };
  }
}

export function ParameterDialog({ info, values, onSubmit, onClose }: Props) {
  const [positional, setPositional] = useState<RowState[]>(() =>
    Array.from({ length: info.positional }, (_, index) => {
      const cell = values.positional[index];
      return { kind: kindOf(cell), text: textOf(cell) };
    }),
  );
  const [named, setNamed] = useState<Record<string, RowState>>(() => {
    const next: Record<string, RowState> = {};
    for (const name of info.named) {
      const cell = values.named[name];
      next[name] = { kind: kindOf(cell), text: textOf(cell) };
    }
    return next;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const changePositional = (index: number, patch: Partial<RowState>) =>
    setPositional((current) =>
      current.map((row, at) => (at === index ? { ...row, ...patch } : row)),
    );

  const changeNamed = (name: string, patch: Partial<RowState>) =>
    setNamed((current) => ({ ...current, [name]: { ...current[name], ...patch } }));

  const submit = () => {
    const problems: Record<string, string> = {};
    const cells: Cell[] = [];
    positional.forEach((row, index) => {
      const cell = toCell(row);
      if (!cell) problems[`p${index}`] = "Enter a number, or choose NULL.";
      else cells.push(cell);
    });
    const namedCells: Record<string, Cell> = {};
    for (const name of info.named) {
      const cell = toCell(named[name]);
      if (!cell) problems[`n${name}`] = "Enter a number, or choose NULL.";
      else namedCells[name] = cell;
    }
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    onSubmit({ positional: cells, named: namedCells });
  };

  return (
    <Dialog
      title="Query parameters"
      subtitle="Values are rendered by Rust with the same escaping as queries and exports."
      onClose={onClose}
      width={560}
      footer={
        <>
          <span className="dialog-foot-spacer" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit}>
            Run query
          </button>
        </>
      }
    >
      <div className="form-grid">
        {positional.map((row, index) => (
          <div key={`p${index}`} className="field field-span-2">
            <span className="field-label">Parameter {index + 1}</span>
            <div className="builder-row">
              <select
                className="input"
                value={row.kind}
                onChange={(event) =>
                  changePositional(index, { kind: event.target.value as ValueKind })
                }
              >
                <option value="text">Text</option>
                <option value="number">Number</option>
                <option value="boolean">Boolean</option>
                <option value="null">NULL</option>
              </select>
              <input
                className="input"
                value={row.kind === "null" ? "" : row.text}
                disabled={row.kind === "null"}
                onChange={(event) => changePositional(index, { text: event.target.value })}
                placeholder={
                  row.kind === "boolean" ? "true or false" : row.kind === "number" ? "42" : ""
                }
                spellCheck={false}
                aria-invalid={Boolean(errors[`p${index}`])}
              />
            </div>
            {errors[`p${index}`] ? (
              <span className="field-error">{errors[`p${index}`]}</span>
            ) : null}
          </div>
        ))}

        {info.named.map((name) => (
          <div key={name} className="field field-span-2">
            <span className="field-label mono">:{name}</span>
            <div className="builder-row">
              <select
                className="input"
                value={named[name].kind}
                onChange={(event) =>
                  changeNamed(name, { kind: event.target.value as ValueKind })
                }
              >
                <option value="text">Text</option>
                <option value="number">Number</option>
                <option value="boolean">Boolean</option>
                <option value="null">NULL</option>
              </select>
              <input
                className="input"
                value={named[name].kind === "null" ? "" : named[name].text}
                disabled={named[name].kind === "null"}
                onChange={(event) => changeNamed(name, { text: event.target.value })}
                placeholder={
                  named[name].kind === "boolean"
                    ? "true or false"
                    : named[name].kind === "number"
                      ? "42"
                      : ""
                }
                spellCheck={false}
                aria-invalid={Boolean(errors[`n${name}`])}
              />
            </div>
            {errors[`n${name}`] ? (
              <span className="field-error">{errors[`n${name}`]}</span>
            ) : null}
          </div>
        ))}

        <span className="field-hint field-span-2">
          Text is quoted, Number is validated and left unquoted, Boolean and NULL
          render per dialect. Values are remembered for this tab only.
        </span>
      </div>
    </Dialog>
  );
}
