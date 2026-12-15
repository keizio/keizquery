import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CircleExclamationPoint,
  Columns3,
  Copy,
  Download,
  Eye,
  FileBraces,
  Filter,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Rows3,
  Save,
  Table2,
  Trash,
  Upload,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  deleteRow as deleteRowCommand,
  fetchRows,
  getTableSchema,
  insertRow,
  copySql,
  toIpcError,
  updateRow,
  type Cell,
  type Filter as RowFilter,
  type IpcError,
  type ResultColumn,
  type TablePage,
  type TableSchema,
} from "../../lib/ipc";
import {
  cellClassName,
  cellEditText,
  cellText,
  coerceCell,
  rowsToCsv,
  rowsToJson,
} from "../../lib/cells";
import {
  describeSelection,
  describesFullRows,
  extendSelection,
  isSingleCell,
  isSingleRow,
  selectAll,
  selectCell,
  selectColumn,
  selectRow,
  selectionBounds,
  selectionContains,
  type GridSelection,
} from "../../lib/grid-selection";
import { copyAsCsv, copyAsJson, copyAsTsv } from "../../lib/sql-copy";
import { copyText } from "../../lib/clipboard";
import { buildTableEditRowTarget, type EditRowTarget } from "../../lib/edit-row";
import { formatDuration } from "../../lib/format";
import { newId } from "../../lib/storage";
import { useApp, type TableDataDocTab } from "../../state/app";
import { useToast } from "../ui/Toast";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EmptyState, ErrorState } from "../ui/Feedback";
import { CellViewer, type ViewerCell } from "./CellViewer";
import { EditRowDialog } from "../query/EditRowDialog";
import { FilterBuilder, FILTER_OPS, type DraftFilter } from "./FilterBuilder";
import { ExportDialog } from "../transfer/ExportDialog";
import { ImportDialog } from "../transfer/ImportDialog";

interface InsertRow {
  id: string;
  values: Record<string, Cell>;
}

interface DisplayRow {
  key: string;
  kind: "existing" | "insert";
  index: number;
  cells: Cell[];
  deleted: boolean;
  dirty: boolean;
}

interface GridMenu {
  x: number;
  y: number;
  rowIndex: number;
  columnIndex: number;
  target: "cell" | "row" | "column" | "all";
}

type SortState = { column: string; dir: "asc" | "desc" } | null;

const NUMERIC = /int|numeric|decimal|double|float|real|serial/i;

function filterCell(column: ResultColumn, value: string): { cell?: Cell; error?: string } {
  const type = column.typeName;
  if (/bool/i.test(type)) {
    const v = value.trim().toLowerCase();
    if (["true", "1", "t", "yes"].includes(v)) return { cell: { k: "bool", v: true } };
    if (["false", "0", "f", "no"].includes(v)) return { cell: { k: "bool", v: false } };
    return { error: `“${value}” is not a boolean.` };
  }
  if (/int/i.test(type)) {
    if (!/^-?\d+$/.test(value.trim())) return { error: `“${value}” is not an integer.` };
    return { cell: { k: "int", v: value.trim() } };
  }
  if (NUMERIC.test(type)) {
    const n = Number(value);
    if (!Number.isFinite(n) || value.trim() === "") {
      return { error: `“${value}” is not a number.` };
    }
    return { cell: /decimal|numeric/i.test(type) ? { k: "dec", v: value.trim() } : { k: "float", v: n } };
  }
  if (/time|date/i.test(type)) return { cell: { k: "time", v: value } };
  return { cell: { k: "text", v: value } };
}

export function DataTab({ tab }: { tab: TableDataDocTab }) {
  const {
    profiles,
    pageSize,
    setPageSize,
    setTabDirty,
    loadNamespace,
  } = useApp();
  const { notify } = useToast();
  const profile = profiles.find((item) => item.id === tab.connectionId);
  const readOnlyProfile = profile?.readOnly ?? false;
  const isView = tab.objectKind === "view";

  const [schema, setSchema] = useState<TableSchema | null>(null);
  const [schemaError, setSchemaError] = useState<IpcError | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaNonce, setSchemaNonce] = useState(0);

  const [page, setPage] = useState<TablePage | null>(null);
  const [pageError, setPageError] = useState<IpcError | null>(null);
  const [loading, setLoading] = useState(true);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<SortState>(null);
  const [draftFilters, setDraftFilters] = useState<DraftFilter[]>([]);
  const [appliedFilters, setAppliedFilters] = useState<RowFilter[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [edits, setEdits] = useState<Record<number, Record<string, Cell>>>({});
  const [inserts, setInserts] = useState<InsertRow[]>([]);
  const [deletes, setDeletes] = useState<Set<number>>(() => new Set());
  const [selectedRow, setSelectedRow] = useState<string | null>(null);
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const [editing, setEditing] = useState<{ rowKey: string; column: string } | null>(null);
  const [menu, setMenu] = useState<GridMenu | null>(null);
  const [viewer, setViewer] = useState<ViewerCell | null>(null);
  const [applyConfirm, setApplyConfirm] = useState(false);
  const [applying, setApplying] = useState(false);
  const [stale, setStale] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [transfer, setTransfer] = useState<"import" | "export" | null>(null);
  const [rowForm, setRowForm] = useState<{
    rowKey: string;
    initial: Record<string, Cell>;
  } | null>(null);

  const requestToken = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  useEffect(() => {
    let alive = true;
    setSchemaLoading(true);
    getTableSchema(tab.connectionId, tab.database, tab.schema, tab.table)
      .then((value) => {
        if (!alive) return;
        setSchema(value);
        setSchemaError(null);
      })
      .catch((error) => {
        if (!alive) return;
        setSchemaError(toIpcError(error));
      })
      .finally(() => {
        if (alive) setSchemaLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tab.connectionId, tab.database, tab.schema, tab.table, schemaNonce]);

  const effectiveColumns = useMemo<ResultColumn[]>(() => {
    if (page) return page.columns;
    return (schema?.columns ?? []).map((column) => ({
      name: column.name,
      typeName: column.typeName,
    }));
  }, [page, schema]);

  const pkColumns = useMemo(
    () => (schema?.columns ?? []).filter((column) => column.primaryKey).map((column) => column.name),
    [schema],
  );
  const canEdit =
    !readOnlyProfile && !isView && !schemaError && !schemaLoading && pkColumns.length > 0;
  const rowFormTarget = useMemo<EditRowTarget | null>(() => {
    if (!rowForm || !schema) return null;
    return buildTableEditRowTarget(tab.database, tab.schema, tab.table, schema);
  }, [rowForm, schema, tab.database, tab.schema, tab.table]);

  const fetchPage = useCallback(async () => {
    const token = ++requestToken.current;
    setLoading(true);
    setPageError(null);
    try {
      const next = await fetchRows(tab.connectionId, tab.database, tab.schema, tab.table, {
        limit: pageSize,
        offset,
        orderBy: sort ? [sort] : [],
        filters: appliedFilters,
      });
      if (token !== requestToken.current) return;
      setPage(next);
      setStale(false);
    } catch (error) {
      if (token !== requestToken.current) return;
      setPageError(toIpcError(error));
    } finally {
      if (token === requestToken.current) setLoading(false);
    }
  }, [appliedFilters, offset, pageSize, sort, tab.connectionId, tab.database, tab.schema, tab.table]);

  useEffect(() => {
    setEditing(null);
    void fetchPage();
  }, [fetchPage, refreshNonce]);

  const editsActive = Object.keys(edits).length > 0;
  const hasStaged = editsActive || inserts.length > 0 || deletes.size > 0;

  useEffect(() => {
    setTabDirty(tab.id, hasStaged);
  }, [hasStaged, setTabDirty, tab.id]);

  const displayRows = useMemo<DisplayRow[]>(() => {
    const rows: DisplayRow[] = [];
    if (page) {
      page.rows.forEach((row, index) => {
        const rowEdits = edits[index];
        const cells = row.map((cell, cellIndex) => {
          const column = page.columns[cellIndex];
          return (column && rowEdits?.[column.name]) ?? cell;
        });
        rows.push({
          key: `e:${index}`,
          kind: "existing",
          index,
          cells,
          deleted: deletes.has(index),
          dirty: Boolean(rowEdits && Object.keys(rowEdits).length > 0) || deletes.has(index),
        });
      });
    }
    inserts.forEach((insert) => {
      rows.push({
        key: `n:${insert.id}`,
        kind: "insert",
        index: -1,
        cells: effectiveColumns.map((column) => insert.values[column.name] ?? { k: "null" }),
        deleted: false,
        dirty: true,
      });
    });
    return rows;
  }, [page, edits, deletes, inserts, effectiveColumns]);

  const selected = displayRows.find((row) => row.key === selectedRow) ?? null;
  const selectionBox = selection ? selectionBounds(selection) : null;
  const selectionRows = selectionBox
    ? displayRows.slice(selectionBox.top, selectionBox.bottom + 1)
    : [];
  const menuRow = menu ? displayRows[menu.rowIndex] : undefined;

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  useEffect(() => {
    setSelection(null);
  }, [appliedFilters, offset, pageSize, refreshNonce, sort]);

  const selectAllCells = () => {
    if (displayRows.length === 0 || effectiveColumns.length === 0) return;
    setSelection(selectAll(displayRows.length, effectiveColumns.length));
    setSelectedRow(displayRows[0]?.key ?? null);
    gridRef.current?.focus();
  };

  const selectAllRows = () => {
    if (!selectionBox || displayRows.length === 0) return;
    setSelection({
      anchorRow: 0,
      anchorCol: selectionBox.left,
      focusRow: displayRows.length - 1,
      focusCol: selectionBox.right,
    });
    gridRef.current?.focus();
  };

  const selectWholeRow = (event: React.MouseEvent, rowIndex: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    gridRef.current?.focus();
    setSelectedRow(displayRows[rowIndex]?.key ?? null);
    setMenu(null);
    setSelection((current) =>
      event.shiftKey && current
        ? extendSelection(current, rowIndex, current.focusCol)
        : selectRow(rowIndex, effectiveColumns.length),
    );
  };

  const selectWholeColumn = (column: number) => {
    if (displayRows.length === 0) return;
    setSelection(selectColumn(column, displayRows.length));
    gridRef.current?.focus();
  };

  const startCellSelection = (
    event: React.MouseEvent,
    rowIndex: number,
    column: number,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    gridRef.current?.focus();
    setSelectedRow(displayRows[rowIndex]?.key ?? null);
    setMenu(null);
    if (event.shiftKey && selection) {
      setSelection(extendSelection(selection, rowIndex, column));
      dragging.current = false;
    } else {
      setSelection(selectCell(rowIndex, column));
      dragging.current = true;
    }
  };

  const enterCell = (rowIndex: number, column: number) => {
    if (!dragging.current) return;
    setSelection((current) =>
      current ? extendSelection(current, rowIndex, column) : selectCell(rowIndex, column),
    );
  };

  const openCellMenu = (event: React.MouseEvent, rowIndex: number, column: number) => {
    event.preventDefault();
    if (!selectionContains(selection, rowIndex, column)) {
      setSelection(selectCell(rowIndex, column));
    }
    setSelectedRow(displayRows[rowIndex]?.key ?? null);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      rowIndex,
      columnIndex: column,
      target: "cell",
    });
  };

  const openRowMenu = (event: React.MouseEvent, rowIndex: number) => {
    event.preventDefault();
    const inside =
      selectionBox !== null &&
      rowIndex >= selectionBox.top &&
      rowIndex <= selectionBox.bottom &&
      describesFullRows(selectionBox, effectiveColumns.length);
    if (!inside) setSelection(selectRow(rowIndex, effectiveColumns.length));
    setSelectedRow(displayRows[rowIndex]?.key ?? null);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      rowIndex,
      columnIndex: -1,
      target: "row",
    });
  };

  const openColumnMenu = (event: React.MouseEvent, column: number) => {
    event.preventDefault();
    const inside =
      selectionBox !== null && column >= selectionBox.left && column <= selectionBox.right;
    if (!inside) selectWholeColumn(column);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      rowIndex: 0,
      columnIndex: column,
      target: "column",
    });
  };

  const openAllMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    selectAllCells();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      rowIndex: 0,
      columnIndex: 0,
      target: "all",
    });
  };

  const columnIndex = (name: string) => effectiveColumns.findIndex((column) => column.name === name);

  const originalCell = (rowKey: string, column: string): Cell | undefined => {
    if (rowKey.startsWith("n:")) {
      const insert = inserts.find((item) => `n:${item.id}` === rowKey);
      return insert?.values[column];
    }
    const index = Number(rowKey.slice(2));
    const cellIndex = columnIndex(column);
    return page?.rows[index]?.[cellIndex];
  };

  const currentCell = (rowKey: string, column: string): Cell => {
    if (rowKey.startsWith("n:")) {
      const insert = inserts.find((item) => `n:${item.id}` === rowKey);
      return insert?.values[column] ?? { k: "null" };
    }
    const index = Number(rowKey.slice(2));
    const cellIndex = columnIndex(column);
    return edits[index]?.[column] ?? page?.rows[index]?.[cellIndex] ?? { k: "null" };
  };

  const guard = (action: () => void) => {
    if (hasStaged) setPendingAction(() => action);
    else action();
  };

  const clearStaging = () => {
    setEdits({});
    setInserts([]);
    setDeletes(new Set());
    setSelectedRow(null);
    setEditing(null);
    setStale(false);
  };

  const commitCell = (rowKey: string, column: string, cell: Cell) => {
    if (rowKey.startsWith("n:")) {
      const id = rowKey.slice(2);
      setInserts((current) =>
        current.map((insert) =>
          insert.id === id ? { ...insert, values: { ...insert.values, [column]: cell } } : insert,
        ),
      );
    } else {
      const index = Number(rowKey.slice(2));
      const original = originalCell(rowKey, column) ?? { k: "null" };
      setEdits((current) => {
        const next = { ...current };
        const rowEdits = { ...(next[index] ?? {}) };
        if (cell.k === original.k && JSON.stringify(cell) === JSON.stringify(original)) {
          delete rowEdits[column];
        } else {
          rowEdits[column] = cell;
        }
        if (Object.keys(rowEdits).length === 0) delete next[index];
        else next[index] = rowEdits;
        return next;
      });
    }
    setEditing(null);
  };

  const setCellValue = (rowKey: string, column: string, value: Cell) => {
    if (!canEdit) return;
    commitCell(rowKey, column, value);
  };

  const openRowForm = (rowKey: string) => {
    const row = displayRows.find((item) => item.key === rowKey);
    if (!canEdit || !schema || !row || row.kind !== "existing") return;
    const initial: Record<string, Cell> = {};
    for (const column of schema.columns) {
      initial[column.name] = currentCell(rowKey, column.name);
    }
    setRowForm({ rowKey, initial });
  };

  const stageRow = (changes: Record<string, Cell>) => {
    if (!rowForm) return;
    for (const [column, cell] of Object.entries(changes)) {
      commitCell(rowForm.rowKey, column, cell);
    }
    setRowForm(null);
  };

  const addRow = () => {
    if (!canEdit) return;
    const id = newId("row");
    setInserts((current) => [...current, { id, values: {} }]);
    setSelectedRow(`n:${id}`);
    const first = effectiveColumns.find((column) => {
      const info = schema?.columns.find((item) => item.name === column.name);
      return !info?.autoIncrement;
    });
    if (first) setEditing({ rowKey: `n:${id}`, column: first.name });
  };

  const duplicateRow = (rowKey: string) => {
    if (!canEdit) return;
    const source =
      rowKey.startsWith("n:")
        ? inserts.find((item) => `n:${item.id}` === rowKey)?.values
        : (() => {
            const index = Number(rowKey.slice(2));
            const values: Record<string, Cell> = {};
            page?.rows[index]?.forEach((cell, cellIndex) => {
              const column = page.columns[cellIndex];
              if (column) values[column.name] = cell;
            });
            return values;
          })();
    if (!source) return;
    const values: Record<string, Cell> = { ...source };
    for (const column of schema?.columns ?? []) {
      if (column.autoIncrement) delete values[column.name];
    }
    const id = newId("row");
    setInserts((current) => [...current, { id, values }]);
    setSelectedRow(`n:${id}`);
  };

  const toggleDelete = (rowKey: string) => {
    if (!canEdit) return;
    if (rowKey.startsWith("n:")) {
      const id = rowKey.slice(2);
      setInserts((current) => current.filter((insert) => insert.id !== id));
      setSelectedRow(null);
      return;
    }
    const index = Number(rowKey.slice(2));
    const isDeleted = deletes.has(index);
    setDeletes((current) => {
      const next = new Set(current);
      if (isDeleted) next.delete(index);
      else next.add(index);
      return next;
    });
    if (!isDeleted) {
      // A row being deleted must not also be sent as an update.
      setEdits((current) => {
        if (!current[index]) return current;
        const next = { ...current };
        delete next[index];
        return next;
      });
    }
  };

  const changeOffset = (next: number) => {
    guard(() => {
      clearStaging();
      setOffset(Math.max(0, next));
    });
  };

  const changePageSize = (size: number) => {
    guard(() => {
      clearStaging();
      setPageSize(size);
      setOffset(0);
    });
  };

  const toggleSort = (column: string) => {
    guard(() => {
      clearStaging();
      setOffset(0);
      setSort((current) => {
        if (!current || current.column !== column) return { column, dir: "asc" };
        if (current.dir === "asc") return { column, dir: "desc" };
        return null;
      });
    });
  };

  const applyFilters = () => {
    const filters: RowFilter[] = [];
    for (const draft of draftFilters) {
      const op = FILTER_OPS.find((item) => item.value === draft.op);
      if (!op) continue;
      if (op.needsValue && draft.value.trim() === "") {
        notify("Fill in or remove the empty filter value.", "error");
        return;
      }
      const column = effectiveColumns.find((item) => item.name === draft.column);
      if (!column) continue;
      if (!op.needsValue) {
        filters.push({ column: draft.column, op: draft.op });
        continue;
      }
      if (draft.op === "like") {
        filters.push({
          column: draft.column,
          op: draft.op,
          value: { k: "text", v: draft.value },
        });
        continue;
      }
      const converted = filterCell(column, draft.value);
      if (!converted.cell) {
        notify(converted.error ?? "Invalid filter value.", "error");
        return;
      }
      filters.push({ column: draft.column, op: draft.op, value: converted.cell });
    }
    guard(() => {
      clearStaging();
      setAppliedFilters(filters);
      setOffset(0);
    });
  };

  const clearFilters = () => {
    guard(() => {
      clearStaging();
      setDraftFilters([]);
      setAppliedFilters([]);
      setOffset(0);
    });
  };

  const keyForRow = (index: number): Record<string, Cell> | null => {
    if (!page) return null;
    const key: Record<string, Cell> = {};
    for (const name of pkColumns) {
      const cellIndex = page.columns.findIndex((column) => column.name === name);
      const cell = cellIndex >= 0 ? page.rows[index]?.[cellIndex] : undefined;
      if (!cell || cell.k === "null") return null;
      key[name] = cell;
    }
    return key;
  };

  const stagedSummary = {
    updates: Object.entries(edits).filter(([, values]) => Object.keys(values).length > 0).length,
    inserts: inserts.length,
    deletes: deletes.size,
  };

  const apply = async () => {
    setApplyConfirm(false);
    if (!page) return;
    for (const index of Array.from(deletes)) {
      if (!keyForRow(index)) {
        notify("A deleted row has no primary key value.", "error");
        return;
      }
    }
    for (const rawIndex of Object.keys(edits)) {
      if (!keyForRow(Number(rawIndex))) {
        notify("An edited row has no primary key value.", "error");
        return;
      }
    }
    setApplying(true);
    let applied = 0;
    try {
      for (const index of Array.from(deletes)) {
        const key = keyForRow(index);
        if (!key) throw new Error("A deleted row has no primary key value.");
        await deleteRowCommand(tab.connectionId, tab.database, tab.schema, tab.table, key);
        applied += 1;
        setDeletes((current) => {
          const next = new Set(current);
          next.delete(index);
          return next;
        });
      }
      for (const [rawIndex, values] of Object.entries(edits)) {
        const index = Number(rawIndex);
        const key = keyForRow(index);
        if (!key) throw new Error("An edited row has no primary key value.");
        if (Object.keys(values).length === 0) continue;
        await updateRow(tab.connectionId, tab.database, tab.schema, tab.table, values, key);
        applied += 1;
        setEdits((current) => {
          const next = { ...current };
          delete next[index];
          return next;
        });
      }
      for (const insert of inserts) {
        await insertRow(tab.connectionId, tab.database, tab.schema, tab.table, insert.values);
        applied += 1;
        setInserts((current) => current.filter((item) => item.id !== insert.id));
      }
      notify(`Applied ${applied} change${applied === 1 ? "" : "s"}.`, "success");
      clearStaging();
      setRefreshNonce((nonce) => nonce + 1);
      await loadNamespace(tab.connectionId, tab.database, tab.schema, true);
    } catch (error) {
      const ipcError = toIpcError(error);
      setStale(true);
      notify(
        `Apply stopped after ${applied} change${applied === 1 ? "" : "s"}.`,
        "error",
        `${ipcError.code}: ${ipcError.message}`,
      );
    } finally {
      setApplying(false);
    }
  };

  const copy = async (text: string, label: string) => {
    try {
      await copyText(text);
      notify(`${label} copied.`, "success");
    } catch (error) {
      notify("Copy failed.", "error", String(error));
    }
  };

  const copySqlSelection = async (mode: "insert" | "update") => {
    if (!selectionBox) {
      notify("Select cells first.", "error");
      return;
    }
    const selectedIndexes: number[] = [];
    for (let index = selectionBox.left; index <= selectionBox.right; index += 1) {
      selectedIndexes.push(index);
    }
    const rows =
      mode === "update"
        ? selectionRows.filter((row) => row.kind !== "insert")
        : selectionRows;
    if (rows.length === 0) {
      notify(
        mode === "update"
          ? "UPDATE needs at least one saved row."
          : "Nothing to copy for this selection.",
        "error",
      );
      return;
    }

    let indexes = selectedIndexes;
    if (mode === "update") {
      if (pkColumns.length === 0) {
        notify("UPDATE needs a primary key on this table.", "error");
        return;
      }
      if (!hasNonKeyColumns) {
        notify("UPDATE needs a non-key column on this table.", "error");
        return;
      }
      const keyIndexes = pkColumns
        .map((name) => effectiveColumns.findIndex((column) => column.name === name))
        .filter((index) => index >= 0);
      if (keyIndexes.length !== pkColumns.length) {
        notify("A primary-key column is missing from this page.", "error");
        return;
      }
      const keySet = new Set(keyIndexes);
      const base = selectedIndexes.filter((index) => !keySet.has(index));
      indexes =
        base.length > 0
          ? [...base, ...keyIndexes]
          : [
              ...effectiveColumns
                .map((_, index) => index)
                .filter((index) => !keySet.has(index)),
              ...keyIndexes,
            ];
    }

    const columns = indexes.map((index) => effectiveColumns[index].name);
    const payload = rows.map((row) =>
      indexes.map((index) => row.cells[index] ?? ({ k: "null" } as Cell)),
    );
    try {
      const result = await copySql({
        connectionId: tab.connectionId,
        database: tab.database,
        schema: tab.schema,
        table: tab.table,
        mode,
        columns,
        rows: payload,
        keys: mode === "update" ? pkColumns : [],
      });
      await copy(
        result.text,
        mode === "insert" ? "INSERT statements" : "UPDATE statements",
      );
    } catch (error) {
      const ipcError = toIpcError(error);
      notify("Copy failed.", "error", `${ipcError.code}: ${ipcError.message}`);
    }
  };

  const copySelection = async (
    kind: "tsv" | "csv" | "json" | "insert" | "update",
  ) => {
    if (!selectionBox) {
      notify("Select cells first.", "error");
      return;
    }
    if (kind === "insert" || kind === "update") {
      await copySqlSelection(kind);
      return;
    }
    const labels = {
      tsv: "Cells",
      csv: "Selection as CSV",
      json: "Selection as JSON",
    } as const;
    let text = "";
    switch (kind) {
      case "tsv":
        text = copyAsTsv(selectionBox, selectionRows);
        break;
      case "csv":
        text = copyAsCsv(effectiveColumns, selectionBox, selectionRows);
        break;
      case "json":
        text = copyAsJson(effectiveColumns, selectionBox, selectionRows);
        break;
    }
    if (!text) {
      notify("Nothing to copy for this selection.", "error");
      return;
    }
    await copy(text, labels[kind]);
  };

  const onGridKeyDown = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select")) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectAllCells();
      return;
    }
    if (event.key === "Escape") {
      setSelection(null);
      setMenu(null);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c" && selectionBox) {
      event.preventDefault();
      void copySelection("tsv");
    }
  };

  const hasNonKeyColumns = effectiveColumns.some(
    (column) => !pkColumns.includes(column.name),
  );
  const menuSingleCell = selectionBox ? isSingleCell(selectionBox) : false;
  const menuSingleRow = selectionBox ? isSingleRow(selectionBox) : false;
  const menuFullRow =
    menuSingleRow &&
    selectionBox !== null &&
    describesFullRows(selectionBox, effectiveColumns.length);
  const focusedRow =
    selectionBox && displayRows[selectionBox.top] ? displayRows[selectionBox.top] : undefined;
  const focusedColumn =
    selectionBox && effectiveColumns[selectionBox.left]
      ? effectiveColumns[selectionBox.left]
      : undefined;
  const hasExistingRows = selectionRows.some((row) => row.kind === "existing");

  const rowFormReason = !menuRow
    ? null
    : menuRow.kind === "insert"
      ? "New rows are edited inline"
      : deletes.has(Number(menuRow.key.slice(2)))
        ? "Row is staged for delete"
        : readOnlyProfile
          ? "Read-only profile"
          : isView
            ? "Views cannot be edited"
            : schemaLoading
              ? "Loading table schema…"
              : schemaError
                ? "Table schema is unavailable"
                : pkColumns.length === 0
                  ? "Table has no primary key"
                  : !canEdit
                    ? "Editing is unavailable"
                    : null;

  const gridMenuItems: MenuItem[] = menu
    ? [
        ...(menuSingleRow && menuRow
          ? ([
              {
                label: "Edit row",
                icon: <Pencil size={13} />,
                hint: rowFormReason ?? undefined,
                disabled: Boolean(rowFormReason),
                onSelect: () => openRowForm(menuRow.key),
              },
              { label: "", separator: true },
            ] as MenuItem[])
          : []),
        ...(menuSingleCell && focusedRow && focusedColumn
          ? ([
              {
                label: "View cell",
                icon: <Eye size={13} />,
                onSelect: () =>
                  setViewer({
                    cell: currentCell(focusedRow.key, focusedColumn.name),
                    column: focusedColumn.name,
                    typeName: focusedColumn.typeName,
                  }),
              },
              {
                label: "Edit cell",
                icon: <Pencil size={13} />,
                disabled: !canEdit,
                onSelect: () =>
                  setEditing({ rowKey: focusedRow.key, column: focusedColumn.name }),
              },
              {
                label: "Set NULL",
                icon: <CircleExclamationPoint size={13} />,
                disabled: !canEdit,
                onSelect: () =>
                  setCellValue(focusedRow.key, focusedColumn.name, { k: "null" }),
              },
              {
                label: "Set empty string",
                disabled: !canEdit,
                onSelect: () =>
                  setCellValue(focusedRow.key, focusedColumn.name, { k: "text", v: "" }),
              },
              { label: "", separator: true },
            ] as MenuItem[])
          : []),
        ...(menuFullRow && menuRow && canEdit
          ? ([
              {
                label: "Duplicate row",
                icon: <Rows3 size={13} />,
                onSelect: () => duplicateRow(menuRow.key),
              },
              {
                label: menuRow.key.startsWith("n:")
                  ? "Discard new row"
                  : deletes.has(Number(menuRow.key.slice(2)))
                    ? "Restore row"
                    : "Delete row",
                icon: <Trash size={13} />,
                danger: true,
                onSelect: () => toggleDelete(menuRow.key),
              },
              { label: "", separator: true },
            ] as MenuItem[])
          : []),
        {
          label: menuSingleCell ? "Copy cell" : "Copy cells (tab-separated)",
          icon: <Copy size={13} />,
          disabled: !selectionBox,
          onSelect: () => void copySelection("tsv"),
        },
        {
          label: "Copy as CSV",
          icon: <Table2 size={13} />,
          disabled: !selectionBox,
          onSelect: () => void copySelection("csv"),
        },
        {
          label: "Copy as JSON",
          icon: <FileBraces size={13} />,
          disabled: !selectionBox,
          onSelect: () => void copySelection("json"),
        },
        {
          label: "Copy as INSERT",
          icon: <Plus size={13} />,
          disabled: selectionRows.length === 0,
          onSelect: () => void copySelection("insert"),
        },
        {
          label: "Copy as UPDATE",
          icon: <Pencil size={13} />,
          disabled: !hasExistingRows || pkColumns.length === 0 || !hasNonKeyColumns,
          onSelect: () => void copySelection("update"),
        },
        { label: "", separator: true },
        {
          label: "Select all rows",
          icon: <Rows3 size={13} />,
          disabled: !selectionBox || displayRows.length === 0,
          onSelect: selectAllRows,
        },
        {
          label: "Select column",
          icon: <Columns3 size={13} />,
          disabled: !menu || menu.columnIndex < 0 || displayRows.length === 0,
          onSelect: () => selectWholeColumn(menu.columnIndex),
        },
        {
          label: "Select all cells",
          icon: <Table2 size={13} />,
          disabled: displayRows.length === 0 || effectiveColumns.length === 0,
          onSelect: selectAllCells,
        },
        {
          label: "Clear selection",
          disabled: !selection,
          onSelect: () => setSelection(null),
        },
      ]
    : [];

  const pageStart = (page?.rows.length ?? 0) === 0 ? 0 : offset + 1;
  const pageEnd = offset + (page?.rows.length ?? 0);
  const total = page?.total ?? null;
  const canNext =
    total !== null ? offset + pageSize < total : (page?.rows.length ?? 0) === pageSize;

  return (
    <div className="doc data-doc">
      <div className="doc-toolbar">
        <span className="doc-context">
          <span className="doc-context-name">{profile?.name ?? "Missing connection"}</span>
          <span className="doc-context-sep">/</span>
          <span className="mono">
                {tab.schema === tab.database ? tab.database : `${tab.database} / ${tab.schema}`}
              </span>
          <span className="doc-context-sep">/</span>
          <span className="tree-name">{tab.table}</span>
          {isView ? <span className="mini-badge">VIEW</span> : null}
          {readOnlyProfile ? <span className="mini-badge">RO</span> : null}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => guard(() => setTransfer("import"))}
          disabled={readOnlyProfile || isView}
          title="Import data into this table"
        >
          <Upload size={13} />
          Import
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setTransfer("export")}
          title="Export this table"
        >
          <Download size={13} />
          Export
        </button>
        <span className="toolbar-divider" />
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => guard(() => setRefreshNonce((nonce) => nonce + 1))}
          disabled={loading}
          title="Reload the current page"
        >
          <RefreshCw size={13} className={clsx(loading && "spin")} />
          Refresh
        </button>
        <span className="toolbar-divider" />
        <button
          type="button"
          className={clsx("btn btn-sm", filterOpen && "btn-active")}
          onClick={() => setFilterOpen((current) => !current)}
          aria-pressed={filterOpen}
        >
          <Filter size={13} />
          Filter
          {appliedFilters.length > 0 ? (
            <span className="count-pill">{appliedFilters.length}</span>
          ) : null}
        </button>
      </div>

      {isView ? (
        <div className="banner banner-info" role="note">
          <Eye size={14} aria-hidden="true" />
          <span>Views are read-only here. Editing an existing table is done in its designer.</span>
        </div>
      ) : readOnlyProfile ? (
        <div className="banner banner-warn" role="note">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>
            This connection is marked read-only. Writes are refused in Rust; the grid cannot stage
            changes.
          </span>
        </div>
      ) : schemaError ? (
        <div className="banner banner-error" role="alert">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>
            Could not read the table schema, so editing is disabled until it loads.
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => setSchemaNonce((nonce) => nonce + 1)}
          >
            Retry
          </button>
        </div>
      ) : !schemaLoading && pkColumns.length === 0 ? (
        <div className="banner banner-warn" role="note">
          <KeyRound size={14} aria-hidden="true" />
          <span>
            <strong>No primary key.</strong> Editing is disabled because a row cannot be addressed
            safely. Add a primary key in the table designer, then reopen this tab.
          </span>
        </div>
      ) : null}

      {filterOpen ? (
        <FilterBuilder
          columns={effectiveColumns}
          filters={draftFilters}
          appliedCount={appliedFilters.length}
          disabled={loading}
          onChange={setDraftFilters}
          onApply={applyFilters}
          onClear={clearFilters}
          onClose={() => setFilterOpen(false)}
        />
      ) : null}

      {stale ? (
        <div className="banner banner-warn" role="status">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>
            Some changes were applied before the error. Refresh this page to see the live table;
            remaining staged changes are still listed.
          </span>
        </div>
      ) : null}

      <div className="doc-toolbar doc-toolbar-secondary">
        <button
          type="button"
          className="btn btn-sm"
          onClick={addRow}
          disabled={!canEdit || !page}
          title={canEdit ? "Stage a new row" : "Editing is disabled"}
        >
          <Plus size={13} /> Add row
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => selected && duplicateRow(selected.key)}
          disabled={!canEdit || !selected || selected.deleted}
        >
          <Rows3 size={13} /> Duplicate
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => selected && toggleDelete(selected.key)}
          disabled={!canEdit || !selected}
        >
          <Trash size={13} />{" "}
          {selected?.deleted ? "Restore row" : selected?.kind === "insert" ? "Discard row" : "Delete row"}
        </button>
        <span className="spacer" />
        {hasStaged ? (
          <span className="staged-summary" role="status">
            {stagedSummary.updates} update{stagedSummary.updates === 1 ? "" : "s"} ·{" "}
            {stagedSummary.inserts} new · {stagedSummary.deletes} deleted
          </span>
        ) : null}
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => guard(clearStaging)}
          disabled={!hasStaged || applying}
        >
          <X size={13} /> Discard
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => setApplyConfirm(true)}
          disabled={!canEdit || !hasStaged || applying}
        >
          {applying ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />}
          Apply changes
        </button>
      </div>

      <div className="grid-wrap">
        {loading && !page ? (
          <div className="grid-skeleton" role="status" aria-label="Loading table data">
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <div key={index} className="grid-skeleton-row" />
            ))}
          </div>
        ) : pageError ? (
          <ErrorState error={pageError} onRetry={() => void fetchPage()} />
        ) : (
          <div
            className="grid-scroll grid-selectable"
            ref={gridRef}
            tabIndex={0}
            onKeyDown={onGridKeyDown}
          >
            <table className="data-grid editable-grid" aria-label={`${tab.table} rows`}>
              <thead>
                <tr>
                  <th
                    className="rownum-col grid-select-all"
                    scope="col"
                    title="Select all cells (⌘A)"
                    onClick={selectAllCells}
                    onContextMenu={openAllMenu}
                  >
                    #
                  </th>
                  {effectiveColumns.map((column, headerIndex) => {
                    const info = schema?.columns.find((item) => item.name === column.name);
                    const sorted = sort?.column === column.name;
                    const columnSelected =
                      selectionBox !== null &&
                      headerIndex >= selectionBox.left &&
                      headerIndex <= selectionBox.right;
                    return (
                      <th
                        key={column.name}
                        scope="col"
                        title={`${column.name} · ${column.typeName}`}
                        className={clsx(columnSelected && "th-selected")}
                        aria-sort={sorted ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"}
                        onContextMenu={(event) => openColumnMenu(event, headerIndex)}
                      >
                        <button
                          type="button"
                          className="th-button"
                          onClick={() => toggleSort(column.name)}
                        >
                          {info?.primaryKey ? (
                            <KeyRound
                              size={11}
                              className="pk-icon"
                              aria-label="Primary key"
                            />
                          ) : null}
                          <span className="th-name">{column.name}</span>
                          {sorted ? (
                            sort?.dir === "asc" ? (
                              <ArrowUp size={11} />
                            ) : (
                              <ArrowDown size={11} />
                            )
                          ) : null}
                        </button>
                        <span className="th-type">{column.typeName}</span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {displayRows.map((row, rowIndex) => {
                  const rowSelected =
                    selectionBox !== null &&
                    rowIndex >= selectionBox.top &&
                    rowIndex <= selectionBox.bottom &&
                    describesFullRows(selectionBox, effectiveColumns.length);
                  return (
                  <tr
                    key={row.key}
                    className={clsx(
                      row.deleted && "row-deleted",
                      row.kind === "insert" && "row-insert",
                      row.dirty && !row.deleted && "row-dirty",
                      rowSelected && "row-selected",
                    )}
                    onClick={() => setSelectedRow(row.key)}
                  >
                    <td
                      className={clsx(
                        "rownum-col",
                        rowSelected && "rownum-selected",
                      )}
                      onMouseDown={(event) => selectWholeRow(event, rowIndex)}
                      onContextMenu={(event) => openRowMenu(event, rowIndex)}
                    >
                      {row.kind === "insert" ? (
                        <span className="new-row-marker">NEW</span>
                      ) : (
                        offset + row.index + 1
                      )}
                    </td>
                    {effectiveColumns.map((column, cellIndex) => {
                      const cell = row.cells[cellIndex] ?? { k: "null" };
                      const isEditing =
                        editing?.rowKey === row.key && editing.column === column.name;
                      if (isEditing) {
                        return (
                          <td key={column.name} className="cell-editing">
                            <CellEditor
                              initial={cellEditText(cell)}
                              onCancel={() => setEditing(null)}
                              onCommit={(value) => {
                                const converted = coerceCell(value, cell);
                                if (!converted.cell) {
                                  notify(converted.error ?? "Invalid value.", "error");
                                  setEditing(null);
                                  return;
                                }
                                commitCell(row.key, column.name, converted.cell);
                              }}
                            />
                          </td>
                        );
                      }
                      return (
                        <td
                          key={column.name}
                          className={clsx(
                            "data-cell",
                            cellClassName(cell),
                            (row.dirty || row.kind === "insert") && "cell-staged",
                            selectionContains(selection, rowIndex, cellIndex) && "cell-selected",
                          )}
                          title={cell.k === "null" ? "NULL" : cellText(cell)}
                          onMouseDown={(event) =>
                            startCellSelection(event, rowIndex, cellIndex)
                          }
                          onMouseEnter={() => enterCell(rowIndex, cellIndex)}
                          onDoubleClick={() => {
                            const view =
                              !canEdit ||
                              cell.k === "json" ||
                              cell.k === "bytes" ||
                              (cell.k === "text" && cell.v.length > 180);
                            if (view) {
                              setViewer({
                                cell,
                                column: column.name,
                                typeName: column.typeName,
                              });
                              return;
                            }
                            setEditing({ rowKey: row.key, column: column.name });
                          }}
                          onContextMenu={(event) =>
                            openCellMenu(event, rowIndex, cellIndex)
                          }
                        >
                          {cell.k === "null" ? (
                            <span className="null-cell" aria-label="NULL">
                              NULL
                            </span>
                          ) : cell.k === "bytes" ? (
                            <span className="mono">[base64 · {cell.v.length} chars]</span>
                          ) : (
                            cellText(cell)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  );
                })}
                {displayRows.length === 0 ? (
                  <tr>
                    <td colSpan={effectiveColumns.length + 1} className="grid-empty-cell">
                      <EmptyState
                        compact
                        icon={<Table2 size={22} />}
                        title={appliedFilters.length > 0 ? "No matching rows" : "Table is empty"}
                        message={
                          appliedFilters.length > 0
                            ? "Adjust or clear the filters."
                            : canEdit
                              ? "Use Add row to stage the first row."
                              : "There is nothing to show on this page."
                        }
                      />
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid-footer">
        <span className="grid-footer-text">
          {page && page.rows.length > 0
            ? `${pageStart.toLocaleString()}–${pageEnd.toLocaleString()}`
            : "0"}{" "}
          {total !== null ? `of ${total.toLocaleString()}` : "(total skipped)"}
          {page ? ` · ${formatDuration(page.durationMs)}` : ""}
          {appliedFilters.length > 0 ? ` · ${appliedFilters.length} filter${appliedFilters.length === 1 ? "" : "s"}` : ""}
          {sort ? ` · sorted by ${sort.column} ${sort.dir}` : ""}
        </span>
        {selectionBox ? (
          <span className="selection-summary" role="status">
            {describeSelection(selectionBox)} selected · ⌘C copies
          </span>
        ) : null}
        <span className="spacer" />
        <label className="page-size">
          Rows
          <select
            className="input input-sm"
            value={pageSize}
            onChange={(event) => changePageSize(Number(event.target.value))}
          >
            {[50, 100, 200, 500].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => changeOffset(offset - pageSize)}
          disabled={offset === 0 || loading}
        >
          Previous
        </button>
        <span className="page-label">
          {Math.floor(offset / pageSize) + 1}
          {total !== null ? ` / ${Math.max(1, Math.ceil(total / pageSize))}` : ""}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => changeOffset(offset + pageSize)}
          disabled={!canNext || loading}
        >
          Next
        </button>
        {page && page.rows.length > 0 ? (
          <>
            <span className="toolbar-divider" />
            <button
              type="button"
              className="icon-button icon-button-xs"
              aria-label="Copy page as CSV"
              onClick={() => void copy(rowsToCsv(page.columns, page.rows), "Page as CSV")}
            >
              <Copy size={12} />
            </button>
            <button
              type="button"
              className="icon-button icon-button-xs"
              aria-label="Copy page as JSON"
              onClick={() => void copy(rowsToJson(page.columns, page.rows), "Page as JSON")}
            >
              <FileBraces size={12} />
            </button>
          </>
        ) : null}
      </div>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={gridMenuItems}
          onClose={() => setMenu(null)}
          label={
            menu.target === "row"
              ? "Row actions"
              : menu.target === "column"
                ? `Column ${effectiveColumns[menu.columnIndex]?.name ?? ""} actions`
                : menu.target === "all"
                  ? "All cells actions"
                  : "Cell actions"
          }
        />
      ) : null}

      {viewer ? <CellViewer value={viewer} onClose={() => setViewer(null)} /> : null}

      {rowForm && rowFormTarget ? (
        <EditRowDialog
          mode="stage"
          target={rowFormTarget}
          initial={rowForm.initial}
          saving={false}
          error={null}
          onSave={stageRow}
          onClose={() => setRowForm(null)}
        />
      ) : null}

      {applyConfirm ? (
        <ConfirmDialog
          title="Apply staged changes?"
          confirmLabel="Apply changes"
          busy={applying}
          message={
            <>
              This sends {stagedSummary.updates} update
              {stagedSummary.updates === 1 ? "" : "s"}, {stagedSummary.inserts} insert
              {stagedSummary.inserts === 1 ? "" : "s"} and {stagedSummary.deletes} delete
              {stagedSummary.deletes === 1 ? "" : "s"} to{" "}
              <strong className="mono">
                {tab.schema === tab.database ? tab.database : `${tab.database} / ${tab.schema}`}.{tab.table}
              </strong>
              . Updates and deletes are keyed by the primary key.
            </>
          }
          details={
            <span className="confirm-mono">
              Every statement is parameterized by Rust. If one fails, the ones before it stay
              applied and the rest remain staged.
            </span>
          }
          onConfirm={() => void apply()}
          onClose={() => setApplyConfirm(false)}
        />
      ) : null}

      {pendingAction ? (
        <ConfirmDialog
          title="Discard staged changes?"
          tone="danger"
          confirmLabel="Discard and continue"
          message="This page has edits, new rows or deletes that have not been sent. Continuing discards them."
          onConfirm={() => {
            const action = pendingAction;
            setPendingAction(null);
            clearStaging();
            action();
          }}
          onClose={() => setPendingAction(null)}
        />
      ) : null}

      {transfer === "export" ? (
        <ExportDialog
          connectionId={tab.connectionId}
          database={tab.database}
          schema={tab.schema}
          table={tab.table}
          onClose={() => setTransfer(null)}
        />
      ) : null}

      {transfer === "import" ? (
        <ImportDialog
          connectionId={tab.connectionId}
          database={tab.database}
          schema={tab.schema}
          table={tab.table}
          onClose={() => {
            setTransfer(null);
            if (!hasStaged) setRefreshNonce((nonce) => nonce + 1);
          }}
        />
      ) : null}
    </div>
  );
}

function CellEditor({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };

  return (
    <input
      ref={inputRef}
      className="cell-input mono"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        } else if (event.key === "Tab") {
          event.preventDefault();
          finish(true);
        }
      }}
      onBlur={() => finish(true)}
      aria-label="Edit cell value"
      spellCheck={false}
    />
  );
}

