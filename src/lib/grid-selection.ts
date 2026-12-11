/** Rectangular selection shared by the table and collection grids. */
export interface GridSelection {
  anchorRow: number;
  anchorCol: number;
  focusRow: number;
  focusCol: number;
}

export interface SelectionBounds {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export function selectionBounds(selection: GridSelection): SelectionBounds {
  return {
    top: Math.min(selection.anchorRow, selection.focusRow),
    bottom: Math.max(selection.anchorRow, selection.focusRow),
    left: Math.min(selection.anchorCol, selection.focusCol),
    right: Math.max(selection.anchorCol, selection.focusCol),
  };
}

export function selectionContains(
  selection: GridSelection | null,
  row: number,
  column: number,
): boolean {
  if (!selection) return false;
  const bounds = selectionBounds(selection);
  return row >= bounds.top && row <= bounds.bottom && column >= bounds.left && column <= bounds.right;
}

export function selectCell(row: number, column: number): GridSelection {
  return { anchorRow: row, anchorCol: column, focusRow: row, focusCol: column };
}

export function selectRow(row: number, columnCount: number): GridSelection {
  return { anchorRow: row, anchorCol: 0, focusRow: row, focusCol: Math.max(0, columnCount - 1) };
}

export function selectColumn(column: number, rowCount: number): GridSelection {
  return { anchorRow: 0, anchorCol: column, focusRow: Math.max(0, rowCount - 1), focusCol: column };
}

export function selectAll(rowCount: number, columnCount: number): GridSelection {
  return {
    anchorRow: 0,
    anchorCol: 0,
    focusRow: Math.max(0, rowCount - 1),
    focusCol: Math.max(0, columnCount - 1),
  };
}

export function extendSelection(
  selection: GridSelection,
  row: number,
  column: number,
): GridSelection {
  return { ...selection, focusRow: row, focusCol: column };
}

export function isSingleCell(bounds: SelectionBounds): boolean {
  return bounds.top === bounds.bottom && bounds.left === bounds.right;
}

export function isSingleRow(bounds: SelectionBounds): boolean {
  return bounds.top === bounds.bottom;
}

export function describesFullRows(bounds: SelectionBounds, columnCount: number): boolean {
  return bounds.left === 0 && bounds.right === Math.max(0, columnCount - 1);
}

export function describeSelection(bounds: SelectionBounds): string {
  const rows = bounds.bottom - bounds.top + 1;
  const columns = bounds.right - bounds.left + 1;
  if (rows === 1 && columns === 1) return "1 cell";
  if (rows === 1) return `${columns} cells`;
  if (columns === 1) return `${rows} cells in 1 column`;
  return `${rows} rows × ${columns} columns`;
}
