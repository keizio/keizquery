import type { SelectionBounds } from "./grid-selection";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function selectedMongoRecords(
  columns: string[],
  docs: unknown[],
  bounds: SelectionBounds,
): Record<string, unknown>[] {
  const names = columns.slice(bounds.left, bounds.right + 1);
  return docs.slice(bounds.top, bounds.bottom + 1).map((doc) => {
    const record = isObject(doc) ? doc : {};
    const picked: Record<string, unknown> = {};
    for (const name of names) {
      if (name in record) picked[name] = record[name];
    }
    return picked;
  });
}

export function mongoJson(columns: string[], docs: unknown[], bounds: SelectionBounds): string {
  return JSON.stringify(selectedMongoRecords(columns, docs, bounds), null, 2);
}

export function mongoTsv(columns: string[], docs: unknown[], bounds: SelectionBounds): string {
  const names = columns.slice(bounds.left, bounds.right + 1);
  return docs
    .slice(bounds.top, bounds.bottom + 1)
    .map((doc) => {
      const record = isObject(doc) ? doc : {};
      return names
        .map((name) => cellText(record[name]).replace(/\t/g, " ").replace(/\r?\n/g, " "))
        .join("\t");
    })
    .join("\n");
}

export function mongoCsv(columns: string[], docs: unknown[], bounds: SelectionBounds): string {
  const names = columns.slice(bounds.left, bounds.right + 1);
  const header = names.map(csvEscape).join(",");
  const body = docs.slice(bounds.top, bounds.bottom + 1).map((doc) => {
    const record = isObject(doc) ? doc : {};
    return names.map((name) => csvEscape(cellText(record[name]))).join(",");
  });
  return [header, ...body].join("\n");
}
