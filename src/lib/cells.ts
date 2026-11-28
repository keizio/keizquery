import type { Cell, ResultColumn } from "./ipc";

export function isNull(cell: Cell | undefined): boolean {
  return !cell || cell.k === "null";
}

/** Human-readable value for a grid cell. Long values are truncated by the UI. */
export function cellText(cell: Cell | undefined): string {
  if (!cell) return "";
  switch (cell.k) {
    case "null":
      return "";
    case "int":
    case "dec":
      return cell.v;
    case "float":
      return Number.isFinite(cell.v) ? String(cell.v) : String(cell.v);
    case "bool":
      return cell.v ? "true" : "false";
    case "text":
    case "uuid":
      return cell.v;
    case "json":
      return JSON.stringify(cell.v);
    case "bytes":
      return cell.v;
    case "time":
      return cell.v;
  }
}

export function cellKindLabel(cell: Cell | undefined): string {
  if (!cell) return "null";
  switch (cell.k) {
    case "null":
      return "NULL";
    case "int":
      return "integer";
    case "float":
      return "float";
    case "dec":
      return "decimal";
    case "bool":
      return "boolean";
    case "text":
      return "text";
    case "json":
      return "json";
    case "bytes":
      return "bytes";
    case "time":
      return "time";
    case "uuid":
      return "uuid";
  }
}

/** Text used when a cell is opened for inline editing. */
export function cellEditText(cell: Cell | undefined): string {
  if (!cell || cell.k === "null") return "";
  if (cell.k === "json") return JSON.stringify(cell.v, null, 2);
  return cellText(cell);
}

const INT_RE = /^-?\d+$/;
const NUM_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

export interface CoerceResult {
  cell?: Cell;
  error?: string;
}

/**
 * Convert editor text back into a tagged Cell, keeping the original kind where
 * it makes sense. Never silently turns malformed numbers into text.
 */
export function coerceCell(raw: string, original: Cell | undefined): CoerceResult {
  const originalKind = original?.k ?? "text";
  const value = raw;

  switch (originalKind) {
    case "int":
      if (!INT_RE.test(value.trim())) return { error: "Expected a whole number." };
      return { cell: { k: "int", v: value.trim() } };
    case "dec":
      if (!NUM_RE.test(value.trim())) return { error: "Expected a decimal number." };
      return { cell: { k: "dec", v: value.trim() } };
    case "float": {
      if (!NUM_RE.test(value.trim())) return { error: "Expected a number." };
      const n = Number(value);
      if (!Number.isFinite(n)) return { error: "Number out of range." };
      return { cell: { k: "float", v: n } };
    }
    case "bool": {
      const v = value.trim().toLowerCase();
      if (v === "true" || v === "1" || v === "t") return { cell: { k: "bool", v: true } };
      if (v === "false" || v === "0" || v === "f") return { cell: { k: "bool", v: false } };
      return { error: "Expected true or false." };
    }
    case "json": {
      try {
        return { cell: { k: "json", v: JSON.parse(value) } };
      } catch {
        return { error: "That is not valid JSON." };
      }
    }
    case "time":
      return { cell: { k: "time", v: value } };
    case "uuid":
      return { cell: { k: "uuid", v: value } };
    case "bytes":
      return { error: "Binary values cannot be edited inline." };
    default:
      return { cell: { k: "text", v: value } };
  }
}

export function cellsEqual(a: Cell | undefined, b: Cell | undefined): boolean {
  if (!a || !b) return false;
  if (a.k !== b.k) return false;
  switch (a.k) {
    case "null":
      return true;
    case "int":
    case "dec":
    case "text":
    case "bytes":
    case "time":
    case "uuid":
      return a.v === (b as { v: string }).v;
    case "float":
      return Object.is(a.v, (b as { v: number }).v);
    case "bool":
      return a.v === (b as { v: boolean }).v;
    case "json":
      return JSON.stringify(a.v) === JSON.stringify((b as { v: unknown }).v);
  }
}

export function cellClassName(cell: Cell | undefined): string {
  if (!cell) return "cell-null";
  return `cell-${cell.k}`;
}

/** Exact text form for JSON/CSV export (NULL stays null in JSON). */
export function cellJsonValue(cell: Cell | undefined): unknown {
  if (!cell) return null;
  switch (cell.k) {
    case "null":
      return null;
    case "int":
    case "dec":
      return cell.v;
    case "float":
    case "bool":
      return cell.v;
    case "text":
    case "uuid":
    case "time":
      return cell.v;
    case "json":
      return cell.v;
    case "bytes":
      return { $base64: cell.v };
  }
}

function csvEscape(value: string, delimiter: string): string {
  if (
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.split('"').join('""')}"`;
  }
  return value;
}

export function rowsToCsv(columns: ResultColumn[], rows: Cell[][], delimiter = ","): string {
  const header = columns.map((c) => csvEscape(c.name, delimiter)).join(delimiter);
  const body = rows.map((row) =>
    row.map((cell) => csvEscape(cellText(cell), delimiter)).join(delimiter),
  );
  return [header, ...body].join("\n");
}

export function rowToCsv(_columns: ResultColumn[], row: Cell[], delimiter = ","): string {
  return row.map((cell) => csvEscape(cellText(cell), delimiter)).join(delimiter);
}

export function rowToJson(columns: ResultColumn[], row: Cell[]): string {
  const record: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    record[column.name] = cellJsonValue(row[index]);
  });
  return JSON.stringify(record, null, 2);
}

export function rowsToJson(columns: ResultColumn[], rows: Cell[][]): string {
  return JSON.stringify(
    rows.map((row) => {
      const record: Record<string, unknown> = {};
      columns.forEach((column, index) => {
        record[column.name] = cellJsonValue(row[index]);
      });
      return record;
    }),
    null,
    2,
  );
}

/** Safe preview for a bytes cell; the viewer shows the full base64. */
export function bytesPreview(value: string, max = 32): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}
