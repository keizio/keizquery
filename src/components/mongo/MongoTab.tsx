import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Braces,
  CircleExclamationPoint,
  Columns3,
  Copy,
  FileBraces,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  Table2,
  Trash,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  mongoCreateIndex,
  mongoDelete,
  mongoDropCollection,
  mongoDropIndex,
  mongoFind,
  mongoInsert,
  mongoListIndexes,
  mongoUpdate,
  mongoCopy,
  toIpcError,
  type IpcError,
  type MongoIndex,
  type MongoWriteRequest,
} from "../../lib/ipc";
import { copyText } from "../../lib/clipboard";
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
import {
  mongoCsv,
  mongoJson,
  mongoTsv,
  selectedMongoRecords,
} from "../../lib/mongo-copy";
import { formatDuration, truncate } from "../../lib/format";
import { useApp, type MongoDocTab } from "../../state/app";
import { useToast } from "../ui/Toast";
import { Dialog } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EmptyState, ErrorState, Spinner } from "../ui/Feedback";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";

const PAGE_SIZES = [25, 50, 100, 200, 500];

function parseObject(text: string, label: string): { value?: Record<string, unknown>; error?: string } {
  if (!text.trim()) return { value: {} };
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { error: `${label} must be a JSON object.` };
    }
    return { value: parsed as Record<string, unknown> };
  } catch (error) {
    return { error: `${label} is not valid JSON: ${(error as Error).message}` };
  }
}

function idText(doc: unknown): string {
  if (typeof doc === "object" && doc !== null && "_id" in doc) {
    return JSON.stringify((doc as Record<string, unknown>)._id);
  }
  return "null";
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface DocMenu {
  x: number;
  y: number;
  rowIndex: number;
  columnIndex: number;
  target: "cell" | "row" | "column" | "all";
}

export function MongoTab({ tab }: { tab: MongoDocTab }) {
  const { profiles, closeTab, reloadNamespace } = useApp();
  const { notify } = useToast();
  const profile = profiles.find((item) => item.id === tab.connectionId);
  const readOnly = profile?.readOnly ?? false;

  const [filterText, setFilterText] = useState("");
  const [sortText, setSortText] = useState("");
  const [limit, setLimit] = useState(50);
  const [skip, setSkip] = useState(0);
  const [applied, setApplied] = useState({ filter: "", sort: "" });
  const [docs, setDocs] = useState<unknown[]>([]);
  const [total, setTotal] = useState(0);
  const [duration, setDuration] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<IpcError | null>(null);
  const [nonce, setNonce] = useState(0);
  const [jsonError, setJsonError] = useState<string | null>(null);

  const [indexesOpen, setIndexesOpen] = useState(false);
  const [indexes, setIndexes] = useState<MongoIndex[]>([]);
  const [indexesLoading, setIndexesLoading] = useState(false);
  const [indexError, setIndexError] = useState<IpcError | null>(null);
  const [indexKeys, setIndexKeys] = useState('{"field": 1}');
  const [indexUnique, setIndexUnique] = useState(false);
  const [indexFormError, setIndexFormError] = useState<string | null>(null);
  const [creatingIndex, setCreatingIndex] = useState(false);
  const [dropIndex, setDropIndex] = useState<MongoIndex | null>(null);
  const [droppingIndex, setDroppingIndex] = useState(false);

  const [editor, setEditor] = useState<{
    mode: "insert" | "edit";
    doc: string;
    id: string | null;
    error: string | null;
  } | null>(null);
  const [savingDoc, setSavingDoc] = useState(false);
  const [deleteDoc, setDeleteDoc] = useState<{ id: string; doc: unknown } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dropOpen, setDropOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [viewer, setViewer] = useState<{ title: string; text: string } | null>(null);
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const [menu, setMenu] = useState<DocMenu | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await mongoFind({
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        filter: applied.filter,
        sort: applied.sort,
        limit,
        skip,
      });
      setDocs(page.docs);
      setTotal(page.total);
      setDuration(page.durationMs);
    } catch (caught) {
      setError(toIpcError(caught));
    } finally {
      setLoading(false);
    }
  }, [applied, limit, skip, tab.collection, tab.connectionId, tab.database]);

  useEffect(() => {
    void load();
  }, [load, nonce]);

  const loadIndexes = useCallback(async () => {
    setIndexesLoading(true);
    setIndexError(null);
    try {
      const list = await mongoListIndexes(tab.connectionId, tab.database, tab.collection);
      setIndexes(list);
    } catch (caught) {
      setIndexError(toIpcError(caught));
    } finally {
      setIndexesLoading(false);
    }
  }, [tab.collection, tab.connectionId, tab.database]);

  useEffect(() => {
    if (indexesOpen) void loadIndexes();
  }, [indexesOpen, loadIndexes]);

  const applyQuery = () => {
    const filter = parseObject(filterText, "Filter");
    if (filter.error) {
      setJsonError(filter.error);
      return;
    }
    const sort = parseObject(sortText, "Sort");
    if (sort.error) {
      setJsonError(sort.error);
      return;
    }
    setJsonError(null);
    setSkip(0);
    setApplied({ filter: filterText.trim(), sort: sortText.trim() });
  };

  const columns = useMemo(() => {
    const keys: string[] = ["_id"];
    for (const doc of docs) {
      if (!isObject(doc)) continue;
      for (const key of Object.keys(doc)) {
        if (!keys.includes(key)) keys.push(key);
      }
    }
    return keys;
  }, [docs]);

  const selectionBox = selection ? selectionBounds(selection) : null;
  const selectionDocs = selectionBox ? docs.slice(selectionBox.top, selectionBox.bottom + 1) : [];
  const menuDoc = menu ? docs[menu.rowIndex] : undefined;
  const menuSingleCell = selectionBox ? isSingleCell(selectionBox) : false;
  const menuSingleRow = selectionBox ? isSingleRow(selectionBox) : false;
  const menuFullRow =
    menuSingleRow &&
    selectionBox !== null &&
    describesFullRows(selectionBox, columns.length);
  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  useEffect(() => {
    setSelection(null);
  }, [applied, limit, nonce, skip]);

  const selectAllCells = () => {
    if (docs.length === 0 || columns.length === 0) return;
    setSelection(selectAll(docs.length, columns.length));
    gridRef.current?.focus();
  };

  const selectAllRows = () => {
    if (!selectionBox || docs.length === 0) return;
    setSelection({
      anchorRow: 0,
      anchorCol: selectionBox.left,
      focusRow: docs.length - 1,
      focusCol: selectionBox.right,
    });
    gridRef.current?.focus();
  };

  const selectWholeRow = (event: React.MouseEvent, rowIndex: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    gridRef.current?.focus();
    setMenu(null);
    setSelection((current) =>
      event.shiftKey && current
        ? extendSelection(current, rowIndex, current.focusCol)
        : selectRow(rowIndex, columns.length),
    );
  };

  const selectWholeColumn = (column: number) => {
    if (docs.length === 0) return;
    setSelection(selectColumn(column, docs.length));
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
      describesFullRows(selectionBox, columns.length);
    if (!inside) setSelection(selectRow(rowIndex, columns.length));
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

  const openInsert = () => {
    setEditor({
      mode: "insert",
      doc: "{\n  \n}",
      id: null,
      error: null,
    });
  };

  const openEdit = (doc: unknown) => {
    if (!isObject(doc)) return;
    setEditor({
      mode: "edit",
      doc: JSON.stringify(doc, null, 2),
      id: idText(doc),
      error: null,
    });
  };

  const validateEditor = (text: string): string | null => {
    if (!text.trim()) return "A document is required.";
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isObject(parsed)) return "The document must be a JSON object.";
      return null;
    } catch (error) {
      return `Not valid JSON: ${(error as Error).message}`;
    }
  };

  const saveDocument = async () => {
    if (!editor) return;
    const problem = validateEditor(editor.doc);
    if (problem) {
      setEditor({ ...editor, error: problem });
      return;
    }
    setSavingDoc(true);
    try {
      const request: MongoWriteRequest = {
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        id: editor.mode === "edit" ? editor.id : null,
        doc: editor.doc,
      };
      if (editor.mode === "insert") {
        const result = await mongoInsert(request);
        notify(`Inserted document ${result.insertedId}.`, "success");
      } else {
        const result = await mongoUpdate(request);
        notify(
          `Matched ${result.matched}, modified ${result.modified}.`,
          result.matched === 0 ? "info" : "success",
        );
      }
      setEditor(null);
      setNonce((value) => value + 1);
    } catch (caught) {
      const ipcError = toIpcError(caught);
      setEditor({ ...editor, error: `${ipcError.code}: ${ipcError.message}` });
      notify("Could not save the document.", "error", ipcError.message);
    } finally {
      setSavingDoc(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteDoc) return;
    setDeleting(true);
    try {
      const result = await mongoDelete({
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        id: deleteDoc.id,
        doc: JSON.stringify(deleteDoc.doc),
      });
      notify(`Deleted ${result.deleted} document${result.deleted === 1 ? "" : "s"}.`, "success");
      setDeleteDoc(null);
      setNonce((value) => value + 1);
    } catch (caught) {
      notify("Delete failed.", "error", toIpcError(caught).message);
    } finally {
      setDeleting(false);
    }
  };

  const createIndex = async () => {
    const parsed = parseObject(indexKeys, "Index keys");
    if (parsed.error) {
      setIndexFormError(parsed.error);
      return;
    }
    if (Object.keys(parsed.value ?? {}).length === 0) {
      setIndexFormError("Give the index at least one key.");
      return;
    }
    setIndexFormError(null);
    setCreatingIndex(true);
    try {
      const result = await mongoCreateIndex(
        tab.connectionId,
        tab.database,
        tab.collection,
        indexKeys,
        indexUnique,
      );
      notify(`Created index ${result.name}.`, "success");
      await loadIndexes();
    } catch (caught) {
      const ipcError = toIpcError(caught);
      setIndexFormError(`${ipcError.code}: ${ipcError.message}`);
    } finally {
      setCreatingIndex(false);
    }
  };

  const removeIndex = async () => {
    if (!dropIndex || droppingIndex) return;
    setDroppingIndex(true);
    try {
      await mongoDropIndex(
        tab.connectionId,
        tab.database,
        tab.collection,
        dropIndex.name,
      );
      notify(`Dropped index ${dropIndex.name}.`, "success");
      setDropIndex(null);
      await loadIndexes();
    } catch (caught) {
      notify("Could not drop the index.", "error", toIpcError(caught).message);
    } finally {
      setDroppingIndex(false);
    }
  };

  const dropCollection = async () => {
    setDropping(true);
    try {
      await mongoDropCollection(tab.connectionId, tab.database, tab.collection);
      notify(`Dropped ${tab.collection}.`, "success");
      await reloadNamespace(tab.connectionId, tab.database);
      closeTab(tab.id);
    } catch (caught) {
      notify("Drop failed.", "error", toIpcError(caught).message);
    } finally {
      setDropping(false);
      setDropOpen(false);
    }
  };

  const copy = async (text: string, label: string) => {
    try {
      await copyText(text);
      notify(`${label} copied.`, "success");
    } catch (caught) {
      notify("Copy failed.", "error", String(caught));
    }
  };

  const copyMongoScript = async (mode: "insert" | "update") => {
    if (!selectionBox) {
      notify("Select cells first.", "error");
      return;
    }
    const payload =
      mode === "update"
        ? docs.slice(selectionBox.top, selectionBox.bottom + 1)
        : selectedMongoRecords(columns, docs, selectionBox);
    if (payload.length === 0) {
      notify("Nothing to copy for this selection.", "error");
      return;
    }
    try {
      const result = await mongoCopy({
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection,
        mode,
        docs: payload,
      });
      await copy(
        result.text,
        mode === "insert" ? "insert script" : "update script",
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
      await copyMongoScript(kind);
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
        text = mongoTsv(columns, docs, selectionBox);
        break;
      case "csv":
        text = mongoCsv(columns, docs, selectionBox);
        break;
      case "json":
        text = mongoJson(columns, docs, selectionBox);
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

  const rowActions = menuDoc !== undefined && (menuSingleCell || menuFullRow);
  const menuItems: MenuItem[] = menu
    ? [
        ...(rowActions && menuDoc !== undefined
          ? ([
              {
                label: "View document",
                icon: <Braces size={13} />,
                onSelect: () =>
                  setViewer({ title: idText(menuDoc), text: JSON.stringify(menuDoc, null, 2) }),
              },
              {
                label: "Edit document",
                icon: <Pencil size={13} />,
                disabled: readOnly,
                onSelect: () => openEdit(menuDoc),
              },
              {
                label: "Copy document JSON",
                icon: <Copy size={13} />,
                onSelect: () => void copy(JSON.stringify(menuDoc, null, 2), "Document"),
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
          disabled: selectionDocs.length === 0,
          onSelect: () => void copySelection("insert"),
        },
        {
          label: "Copy as UPDATE",
          icon: <Pencil size={13} />,
          disabled: selectionDocs.length === 0,
          onSelect: () => void copySelection("update"),
        },
        { label: "", separator: true },
        {
          label: "Select all rows",
          icon: <Rows3 size={13} />,
          disabled: !selectionBox || docs.length === 0,
          onSelect: selectAllRows,
        },
        {
          label: "Select column",
          icon: <Columns3 size={13} />,
          disabled: !menu || menu.columnIndex < 0 || docs.length === 0,
          onSelect: () => selectWholeColumn(menu.columnIndex),
        },
        {
          label: "Select all cells",
          icon: <Table2 size={13} />,
          disabled: docs.length === 0 || columns.length === 0,
          onSelect: selectAllCells,
        },
        {
          label: "Clear selection",
          disabled: !selection,
          onSelect: () => setSelection(null),
        },
        ...(rowActions && menuDoc !== undefined
          ? ([
              { label: "", separator: true },
              {
                label: "Delete document",
                icon: <Trash size={13} />,
                danger: true,
                disabled: readOnly,
                onSelect: () => setDeleteDoc({ id: idText(menuDoc), doc: menuDoc }),
              },
            ] as MenuItem[])
          : []),
      ]
    : [];

  const canNext = skip + limit < total;
  const pageNumber = Math.floor(skip / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="doc mongo-doc">
      <div className="doc-toolbar">
        <span className="doc-context">
          <span className="doc-context-name">{profile?.name ?? "Missing connection"}</span>
          <span className="doc-context-sep">/</span>
          <span className="mono">{tab.database}</span>
          <span className="doc-context-sep">/</span>
          <span className="tree-name">{tab.collection}</span>
          {readOnly ? <span className="mini-badge">RO</span> : null}
        </span>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" onClick={openInsert} disabled={readOnly}>
          <Plus size={13} /> New document
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setNonce((value) => value + 1)}
          disabled={loading}
        >
          <RefreshCw size={13} className={clsx(loading && "spin")} /> Refresh
        </button>
        <button
          type="button"
          className={clsx("btn btn-sm", indexesOpen && "btn-active")}
          onClick={() => setIndexesOpen((value) => !value)}
          aria-pressed={indexesOpen}
        >
          <KeyRound size={13} /> Indexes
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() =>
            setViewer({ title: "collection documents", text: JSON.stringify(docs, null, 2) })
          }
          disabled={docs.length === 0}
          title="Copy the current page as JSON"
        >
          <Braces size={13} /> Page JSON
        </button>
        <button
          type="button"
          className="btn btn-sm btn-danger-ghost"
          onClick={() => setDropOpen(true)}
          disabled={readOnly}
        >
          <Trash size={13} /> Drop
        </button>
      </div>

      {readOnly ? (
        <div className="banner banner-warn" role="note">
          <CircleExclamationPoint size={14} aria-hidden="true" />
          <span>This connection is read-only. Insert, update and delete are disabled.</span>
        </div>
      ) : null}

      <div className="mongo-filters">
        <label className="field mongo-filter-field">
          <span className="field-label">Filter JSON</span>
          <input
            className="input input-sm mono"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder='{ "status": "open" }'
            spellCheck={false}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyQuery();
            }}
          />
        </label>
        <label className="field mongo-filter-field mongo-sort-field">
          <span className="field-label">Sort JSON</span>
          <input
            className="input input-sm mono"
            value={sortText}
            onChange={(event) => setSortText(event.target.value)}
            placeholder='{ "createdAt": -1 }'
            spellCheck={false}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyQuery();
            }}
          />
        </label>
        <label className="field mongo-limit">
          <span className="field-label">Limit</span>
          <select
            className="input input-sm"
            value={limit}
            onChange={(event) => {
              setLimit(Number(event.target.value));
              setSkip(0);
            }}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-sm btn-primary" onClick={applyQuery}>
          <Search size={13} /> Run
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setFilterText("");
            setSortText("");
            setApplied({ filter: "", sort: "" });
            setSkip(0);
            setJsonError(null);
          }}
        >
          Clear
        </button>
      </div>

      {jsonError ? (
        <div className="inline-error" role="alert">
          <strong>validation</strong>
          <span>{jsonError}</span>
        </div>
      ) : null}

      <div className="mongo-body">
        <div className="mongo-main">
          {loading ? (
            <div className="loading-block" role="status">
              <Spinner size={15} /> Reading documents…
            </div>
          ) : error ? (
            <ErrorState error={error} onRetry={() => setNonce((value) => value + 1)} />
          ) : docs.length === 0 ? (
            <EmptyState
              icon={<FileBraces size={24} />}
              title="No documents"
              message={
                applied.filter || applied.sort
                  ? "This filter matched nothing on the page."
                  : "The collection is empty."
              }
              action={
                readOnly ? undefined : (
                  <button type="button" className="btn btn-sm btn-primary" onClick={openInsert}>
                    Insert the first document
                  </button>
                )
              }
            />
          ) : (
            <div
              className="grid-scroll grid-selectable"
              ref={gridRef}
              tabIndex={0}
              onKeyDown={onGridKeyDown}
            >
              <table className="data-grid mongo-grid" aria-label={`${tab.collection} documents`}>
                <thead>
                  <tr>
                    <th
                      className="rownum-col grid-select-all"
                      title="Select all cells (⌘A)"
                      onClick={selectAllCells}
                      onContextMenu={openAllMenu}
                    >
                      #
                    </th>
                    {columns.map((column, headerIndex) => {
                      const columnSelected =
                        selectionBox !== null &&
                        headerIndex >= selectionBox.left &&
                        headerIndex <= selectionBox.right;
                      return (
                        <th
                          key={column}
                          scope="col"
                          className={clsx(columnSelected && "th-selected")}
                          onContextMenu={(event) => openColumnMenu(event, headerIndex)}
                        >
                          <span className="th-name">{column}</span>
                        </th>
                      );
                    })}
                    <th className="mongo-actions-col" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {docs.map((doc, index) => {
                    const record = isObject(doc) ? doc : {};
                    const rowSelected =
                      selectionBox !== null &&
                      index >= selectionBox.top &&
                      index <= selectionBox.bottom &&
                      describesFullRows(selectionBox, columns.length);
                    return (
                      <tr key={index} className={clsx(rowSelected && "row-selected")}>
                        <td
                          className={clsx("rownum-col", rowSelected && "rownum-selected")}
                          onMouseDown={(event) => selectWholeRow(event, index)}
                          onContextMenu={(event) => openRowMenu(event, index)}
                        >
                          {skip + index + 1}
                        </td>
                        {columns.map((column, cellIndex) => {
                          const value = record[column];
                          const text = displayValue(value);
                          return (
                            <td
                              key={column}
                              className={clsx(
                                "data-cell",
                                value === null || value === undefined ? "cell-null" : "cell-text",
                                column === "_id" && "mono",
                                selectionContains(selection, index, cellIndex) && "cell-selected",
                              )}
                              title={text}
                              onMouseDown={(event) =>
                                startCellSelection(event, index, cellIndex)
                              }
                              onMouseEnter={() => enterCell(index, cellIndex)}
                              onContextMenu={(event) =>
                                openCellMenu(event, index, cellIndex)
                              }
                              onDoubleClick={() =>
                                setViewer({
                                  title: column,
                                  text:
                                    typeof value === "string"
                                      ? value
                                      : JSON.stringify(value, null, 2),
                                })
                              }
                            >
                              {value === null || value === undefined ? (
                                <span className="null-cell">NULL</span>
                              ) : (
                                truncate(text, 240)
                              )}
                            </td>
                          );
                        })}
                        <td className="mongo-actions-col">
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label="View document"
                            onClick={() =>
                              setViewer({
                                title: idText(doc),
                                text: JSON.stringify(doc, null, 2),
                              })
                            }
                          >
                            <Braces size={12} />
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label="Edit document"
                            disabled={readOnly}
                            onClick={() => openEdit(doc)}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label="Delete document"
                            disabled={readOnly}
                            onClick={() => setDeleteDoc({ id: idText(doc), doc })}
                          >
                            <Trash size={12} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {indexesOpen ? (
          <aside className="mongo-indexes" aria-label="Indexes">
            <div className="pane-tabs">
              <span className="pane-tab pane-tab-active">
                <KeyRound size={12} /> Indexes
              </span>
              <span className="spacer" />
              <button
                type="button"
                className="icon-button icon-button-xs"
                aria-label="Close indexes"
                onClick={() => setIndexesOpen(false)}
              >
                <X size={12} />
              </button>
            </div>
            <div className="index-create">
              <label className="field">
                <span className="field-label">Keys JSON</span>
                <input
                  className="input input-sm mono"
                  value={indexKeys}
                  onChange={(event) => setIndexKeys(event.target.value)}
                  spellCheck={false}
                  placeholder='{"email": 1}'
                />
              </label>
              <label className="checkbox-field checkbox-inline">
                <input
                  type="checkbox"
                  checked={indexUnique}
                  onChange={(event) => setIndexUnique(event.target.checked)}
                />
                <span>Unique</span>
              </label>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => void createIndex()}
                disabled={creatingIndex}
              >
                {creatingIndex ? <LoaderCircle size={12} className="spin" /> : <Plus size={12} />}
                Create index
              </button>
              {indexFormError ? <p className="field-error">{indexFormError}</p> : null}
            </div>
            <div className="panel-scroll">
              {indexesLoading ? (
                <div className="tree-hint">Loading indexes…</div>
              ) : indexError ? (
                <ErrorState compact error={indexError} onRetry={() => void loadIndexes()} />
              ) : indexes.length === 0 ? (
                <p className="designer-empty">No indexes reported.</p>
              ) : (
                indexes.map((index) => (
                  <div key={index.name} className="index-item">
                    <div className="index-item-head">
                      <span className="mono">{index.name}</span>
                      {index.unique ? <span className="mini-badge">UNIQUE</span> : null}
                      <span className="spacer" />
                      <button
                        type="button"
                        className="icon-button icon-button-xs"
                        aria-label={`Drop index ${index.name}`}
                        title={
                          index.name === "_id_"
                            ? "The _id index cannot be dropped"
                            : `Drop index ${index.name}`
                        }
                        disabled={index.name === "_id_"}
                        onClick={() => setDropIndex(index)}
                      >
                        <Trash size={11} />
                      </button>
                    </div>
                    <pre className="index-keys mono">{JSON.stringify(index.keys)}</pre>
                  </div>
                ))
              )}
              <p className="field-note">
                Dropping an index only removes the index; documents are untouched. The{" "}
                <code>_id_</code> index cannot be dropped.
              </p>
            </div>
          </aside>
        ) : null}
      </div>

      <div className="grid-footer">
        <span className="grid-footer-text">
          {total.toLocaleString()} documents · {formatDuration(duration)}
          {applied.filter ? " · filtered" : ""}
          {applied.sort ? " · sorted" : ""}
        </span>
        {selectionBox ? (
          <span className="selection-summary" role="status">
            {describeSelection(selectionBox)} selected · ⌘C copies
          </span>
        ) : null}
        <span className="spacer" />
        <label className="page-size">
          Skip
          <input
            className="input input-sm"
            type="number"
            min={0}
            value={skip}
            onChange={(event) => setSkip(Math.max(0, Number(event.target.value) || 0))}
            aria-label="Skip documents"
          />
        </label>
        <span className="page-label">
          {pageNumber} / {pageCount}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setSkip(Math.max(0, skip - limit))}
          disabled={skip === 0 || loading}
        >
          Previous
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setSkip(skip + limit)}
          disabled={!canNext || loading}
        >
          Next
        </button>
      </div>

      {editor ? (
        <Dialog
          title={editor.mode === "insert" ? "New document" : "Edit document"}
          subtitle={
            editor.mode === "edit" ? (
              <span className="mono">_id {editor.id}</span>
            ) : (
              "Relaxed extended JSON. _id is assigned by MongoDB when omitted."
            )
          }
          width={680}
          busy={savingDoc}
          onClose={() => setEditor(null)}
          footer={
            <>
              <span className="dialog-foot-note">
                Validated in the browser; Rust parses the same relaxed JSON.
              </span>
              <span className="dialog-foot-spacer" />
              <button type="button" className="btn" onClick={() => setEditor(null)} disabled={savingDoc}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void saveDocument()}
                disabled={savingDoc || Boolean(validateEditor(editor.doc))}
              >
                {savingDoc ? "Saving…" : editor.mode === "insert" ? "Insert" : "Save changes"}
              </button>
            </>
          }
        >
          <textarea
            className="input mono json-editor"
            value={editor.doc}
            onChange={(event) => {
              const doc = event.target.value;
              setEditor({ ...editor, doc, error: validateEditor(doc) });
            }}
            spellCheck={false}
            data-autofocus
            aria-label="Document JSON"
          />
          {editor.error ? (
            <div className="inline-error" role="alert">
              <strong>validation</strong>
              <span>{editor.error}</span>
            </div>
          ) : null}
        </Dialog>
      ) : null}

      {viewer ? (
        <Dialog
          title={viewer.title}
          onClose={() => setViewer(null)}
          width={720}
          footer={
            <>
              <span className="dialog-foot-spacer" />
              <button type="button" className="btn" onClick={() => setViewer(null)}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void copy(viewer.text, "JSON")}
              >
                <Copy size={13} /> Copy JSON
              </button>
            </>
          }
        >
          <pre className="mono viewer-pre">{viewer.text}</pre>
        </Dialog>
      ) : null}

      {deleteDoc ? (
        <ConfirmDialog
          title="Delete this document?"
          tone="danger"
          confirmLabel="Delete document"
          busy={deleting}
          message={
            <>
              This deletes the document whose <span className="mono">_id</span> is{" "}
              <code>{deleteDoc.id}</code> from <strong>{tab.collection}</strong>. There is no undo.
            </>
          }
          onConfirm={() => void confirmDelete()}
          onClose={() => setDeleteDoc(null)}
        />
      ) : null}

      {dropIndex ? (
        <ConfirmDialog
          title={`Drop index “${dropIndex.name}”?`}
          tone="danger"
          confirmLabel="Drop index"
          busy={droppingIndex}
          message={
            <>
              This removes the index <strong>{dropIndex.name}</strong> from{" "}
              <strong>{tab.collection}</strong>. Documents stay; queries may get slower.
            </>
          }
          onConfirm={() => void removeIndex()}
          onClose={() => setDropIndex(null)}
        />
      ) : null}

      {dropOpen ? (
        <ConfirmDialog
          title={`Drop collection “${tab.collection}”?`}
          tone="danger"
          confirmLabel="Drop collection"
          busy={dropping}
          requireText={tab.collection}
          message={
            <>
              This removes every document and index in <strong>{tab.collection}</strong> on{" "}
              <strong>{tab.database}</strong>, then closes this tab.
            </>
          }
          onConfirm={() => void dropCollection()}
          onClose={() => setDropOpen(false)}
        />
      ) : null}

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
          label={
            menu.target === "row"
              ? "Document actions"
              : menu.target === "column"
                ? `Column ${columns[menu.columnIndex] ?? ""} actions`
                : menu.target === "all"
                  ? "All cells actions"
                  : "Cell actions"
          }
        />
      ) : null}
    </div>
  );
}
