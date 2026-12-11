import type { Cell, ResultColumn } from "./ipc";
import { cellText, rowsToCsv, rowsToJson } from "./cells";
import type { SelectionBounds } from "./grid-selection";

export interface CopyRow {
  cells: Cell[];
  kind?: "existing" | "insert";
}

export function copyAsCsv(
  columns: ResultColumn[],
  bounds: SelectionBounds,
  rows: CopyRow[],
): string {
  const selected = columns.slice(bounds.left, bounds.right + 1);
  const slice = rows
    .slice(bounds.top, bounds.bottom + 1)
    .map((row) => row.cells.slice(bounds.left, bounds.right + 1));
  return rowsToCsv(selected, slice);
}

export function copyAsJson(
  columns: ResultColumn[],
  bounds: SelectionBounds,
  rows: CopyRow[],
): string {
  const selected = columns.slice(bounds.left, bounds.right + 1);
  const slice = rows
    .slice(bounds.top, bounds.bottom + 1)
    .map((row) => row.cells.slice(bounds.left, bounds.right + 1));
  return rowsToJson(selected, slice);
}

/** Tab-separated cells for pasting into a spreadsheet. */
export function copyAsTsv(bounds: SelectionBounds, rows: CopyRow[]): string {
  return rows
    .slice(bounds.top, bounds.bottom + 1)
    .map((row) =>
      row.cells
        .slice(bounds.left, bounds.right + 1)
        .map((cell) => cellText(cell).replace(/\t/g, " ").replace(/\r?\n/g, " "))
        .join("\t"),
    )
    .join("\n");
}
