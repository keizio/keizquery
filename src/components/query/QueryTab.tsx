import { useEffect, useMemo, useRef, useState } from "react";
import {
  Clock,
  Copy,
  Download,
  FileCode,
  History,
  Info,
  ListTree,
  LoaderCircle,
  Play,
  Plus,
  Save,
  SlidersHorizontal,
  Square,
  Table2,
  Trash,
  WandSparkles,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  cancelQuery,
  executeQuery,
  getTableSchema,
  listObjects,
  queryTarget,
  scanQueryParameters,
  terminateQuery,
  toIpcError,
  updateRow,
  type Cell,
  IpcError,
  type QueryParameters,
  type QueryParams,
  type QueryResult,
  type TableSchema,
} from "../../lib/ipc";
import { copyText } from "../../lib/clipboard";
import { rowsToCsv } from "../../lib/cells";
import { buildEditRowTarget, type EditRowTarget } from "../../lib/edit-row";
import { formatCount, formatDuration, formatTime, truncate } from "../../lib/format";
import {
  loadHistory,
  loadSnippets,
  newId,
  persistSnippets,
  pushHistory,
  type HistoryEntry,
  type Snippet,
} from "../../lib/storage";
import { useApp, type QueryDocTab } from "../../state/app";
import { useToast } from "../ui/Toast";
import { Dialog } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EmptyState, ErrorState, Spinner } from "../ui/Feedback";
import { ResultGrid } from "./ResultGrid";
import { PlanView } from "./PlanView";
import { QueryBuilder } from "./QueryBuilder";
import { parseExplain, type ParsedPlan } from "../../lib/explain";
import { SqlEditor, type SqlEditorHandle } from "./SqlEditor";
import { ParameterDialog, type ParamValues } from "./ParameterDialog";
import { EditRowDialog } from "./EditRowDialog";
import { ExportDialog } from "../transfer/ExportDialog";

const schemaCache = new Map<string, Promise<TableSchema>>();

function tableSchema(
  connectionId: string,
  database: string,
  schema: string,
  table: string,
) {
  const key = `${connectionId}\u0000${database}\u0000${schema}\u0000${table}`;
  const cached = schemaCache.get(key);
  if (cached) return cached;
  const promise = getTableSchema(connectionId, database, schema, table).catch((error) => {
    schemaCache.delete(key);
    throw error;
  });
  schemaCache.set(key, promise);
  return promise;
}

export function invalidateSchemaCache(
  connectionId?: string,
  database?: string,
  schema?: string,
) {
  for (const key of Array.from(schemaCache.keys())) {
    const [conn, db, ns] = key.split("\u0000");
    if (
      (connectionId === undefined || conn === connectionId) &&
      (database === undefined || db === database) &&
      (schema === undefined || ns === schema)
    ) {
      schemaCache.delete(key);
    }
  }
}

function findObject(
  objects: Array<{ name: string; kind: string }>,
  name: string,
): { name: string; kind: string } | null {
  const exact = objects.find((object) => object.name === name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  const matches = objects.filter(
    (object) => object.name.toLowerCase() === lower,
  );
  return matches.length === 1 ? matches[0] : null;
}

function missingValues(info: QueryParameters, values: ParamValues): boolean {
  for (let index = 0; index < info.positional; index += 1) {
    if (!values.positional[index]) return true;
  }
  return info.named.some((name) => !values.named[name]);
}

function collectParams(info: QueryParameters, values: ParamValues): QueryParams | null {
  if (info.positional === 0 && info.named.length === 0) return null;
  const positional: Cell[] = [];
  for (let index = 0; index < info.positional; index += 1) {
    const cell = values.positional[index];
    if (cell) positional.push(cell);
  }
  const named: Record<string, Cell> = {};
  for (const name of info.named) {
    const cell = values.named[name];
    if (cell) named[name] = cell;
  }
  return { positional, named };
}

export function QueryTab({ tab }: { tab: QueryDocTab }) {
  const {
    profiles,
    runtimes,
    updateTab,
    loadNamespace,
    activeTabId,
  } = useApp();
  const { notify } = useToast();
  const profile = profiles.find((item) => item.id === tab.connectionId);
  const runtime = runtimes[tab.connectionId];
  const databaseEntry = runtime?.namespaces.find((entry) => entry.name === tab.database);
  const namespace =
    runtime?.profile.dialect === "postgres"
      ? databaseEntry?.children.find((entry) => entry.name === tab.schema)
      : databaseEntry;

  const [sqlText, setSqlText] = useState(tab.sql);
  const sqlRef = useRef(tab.sql);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<IpcError | null>(null);
  const [running, setRunning] = useState(false);
  const [runNote, setRunNote] = useState<string | null>(null);
  const [cancelState, setCancelState] = useState<"idle" | "requested" | "force">("idle");
  const [activePane, setActivePane] = useState<"result" | "messages" | "plan">("result");
  const [activeSet, setActiveSet] = useState(0);
  const [paramInfo, setParamInfo] = useState<QueryParameters | null>(null);
  const [paramPrompt, setParamPrompt] = useState<{
    sql: string;
    explain: boolean;
    source: "all" | "selection";
    info: QueryParameters;
  } | null>(null);
  const paramRef = useRef<ParamValues>({ positional: [], named: {} });
  const [editTarget, setEditTarget] = useState<EditRowTarget | null>(null);
  const [editingRow, setEditingRow] = useState<{
    rowIndex: number;
    initial: Record<string, Cell>;
  } | null>(null);
  const [savingRow, setSavingRow] = useState(false);
  const [saveError, setSaveError] = useState<IpcError | null>(null);
  const [rowEdits, setRowEdits] = useState<
    Record<number, Record<number, Record<number, Cell>>>
  >({});
  const [plan, setPlan] = useState<ParsedPlan | null>(null);
  const [panel, setPanel] = useState<"history" | "snippets" | "builder" | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [snippets, setSnippets] = useState<Snippet[]>(() => loadSnippets());
  const [historyFilter, setHistoryFilter] = useState("");
  const [saveSnippet, setSaveSnippet] = useState(false);
  const [snippetName, setSnippetName] = useState("");
  const [deleteSnippet, setDeleteSnippet] = useState<Snippet | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [editorHeight, setEditorHeight] = useState(280);
  const [schema, setSchema] = useState<Record<string, string[]>>({});
  const editorRef = useRef<SqlEditorHandle>(null);
  const runToken = useRef(0);
  const cancelled = useRef(false);
  const queryIdRef = useRef<string | null>(null);
  const cancelTimer = useRef<number | null>(null);
  const dirtyRef = useRef(tab.dirty);
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null);

  useEffect(() => {
    if (!namespace?.loaded && !namespace?.loading) {
      void loadNamespace(tab.connectionId, tab.database, tab.schema);
    }
  }, [
    namespace?.loaded,
    namespace?.loading,
    loadNamespace,
    tab.connectionId,
    tab.database,
    tab.schema,
  ]);

  useEffect(() => {
    if (panel === "history") setHistory(loadHistory());
    if (panel === "snippets") setSnippets(loadSnippets());
  }, [panel]);

  useEffect(() => {
    dirtyRef.current = tab.dirty;
  }, [tab.dirty]);

  const objectSignature = useMemo(
    () =>
      (namespace?.objects ?? [])
        .filter((object) => object.kind === "table" || object.kind === "view")
        .map((object) => object.name)
        .join("\u0000"),
    [namespace?.objects],
  );

  const builderTables = useMemo(
    () =>
      Object.entries(schema)
        .filter(([name]) => !name.includes("."))
        .map(([name, columns]) => ({ name, columns })),
    [schema],
  );

  useEffect(() => {
    if (!objectSignature) return;
    const names = objectSignature.split("\u0000").filter(Boolean);
    let cancelledEffect = false;
    setSchema((current) => {
      const next = { ...current };
      for (const name of names) if (!(name in next)) next[name] = [];
      return next;
    });
    const toLoad = names.slice(0, 80);
    void (async () => {
      for (let index = 0; index < toLoad.length; index += 6) {
        if (cancelledEffect) return;
        const batch = toLoad.slice(index, index + 6);
        const loaded = await Promise.allSettled(
          batch.map((name) => tableSchema(tab.connectionId, tab.database, tab.schema, name)),
        );
        if (cancelledEffect) return;
        setSchema((current) => {
          let changed = false;
          const next = { ...current };
          loaded.forEach((outcome, offset) => {
            if (outcome.status !== "fulfilled") return;
            const name = batch[offset];
            const columns = outcome.value.columns.map((column) => column.name);
            const previous = next[name];
            if (!previous || previous.join("\u0000") !== columns.join("\u0000")) {
              next[name] = columns;
              changed = true;
            }
            next[`${tab.schema}.${name}`] = columns;
          });
          return changed ? next : current;
        });
      }
    })();
    return () => {
      cancelledEffect = true;
    };
  }, [objectSignature, tab.connectionId, tab.database, tab.schema]);

  const changeSql = (next: string) => {
    sqlRef.current = next;
    setSqlText(next);
    // Keep keystrokes local; one context update on the first edit is enough to
    // show the dirty dot without re-rendering every open tab.
    if (!dirtyRef.current) {
      dirtyRef.current = true;
      updateTab(tab.id, (current) =>
        current.kind === "query" ? { ...current, dirty: true } : current,
      );
    }
  };

  const statementForRun = (source: "all" | "selection"): string | null => {
    if (source === "selection") {
      const selection = editorRef.current?.getSelection() ?? "";
      if (!selection.trim()) {
        notify("Select some SQL first, or use Run all.", "info");
        return null;
      }
      return selection;
    }
    return editorRef.current?.getAll() ?? sqlText;
  };

  const run = async (source: "all" | "selection", explain = false, override?: string) => {
    if (running) {
      notify("A statement is already running. Press Stop to cancel it on the server.", "info");
      return;
    }
    const sql = override ?? statementForRun(source);
    if (!sql || !sql.trim()) {
      notify("Nothing to run.", "info");
      return;
    }
    const sqlToRun = explain
      ? profile?.dialect === "postgres"
        ? `EXPLAIN (FORMAT JSON) ${sql}`
        : `EXPLAIN FORMAT=JSON ${sql}`
      : sql;
    let info: QueryParameters;
    try {
      info = await scanQueryParameters(tab.connectionId, sqlToRun);
    } catch (caught) {
      notify(toIpcError(caught).message, "error");
      return;
    }
    if (info.mixed) {
      notify("Use either positional or named parameters in a statement, not both.", "error");
      return;
    }
    setParamInfo(info.positional > 0 || info.named.length > 0 ? info : null);
    if (missingValues(info, paramRef.current)) {
      setParamPrompt({ sql, explain, source, info });
      return;
    }
    const params = collectParams(info, paramRef.current);
    const token = ++runToken.current;
    cancelled.current = false;
    const queryId = newId("q");
    queryIdRef.current = queryId;
    if (cancelTimer.current !== null) {
      window.clearTimeout(cancelTimer.current);
      cancelTimer.current = null;
    }
    setCancelState("idle");
    setRunning(true);
    setError(null);
    setRunNote(null);
    const started = performance.now();
    try {
      const next = await executeQuery(
        tab.connectionId,
        tab.database,
        tab.schema,
        sqlToRun,
        undefined,
        queryId,
        params,
      );
      if (token !== runToken.current || cancelled.current) return;
      setResult(next);
      setRowEdits({});
      const withColumns = next.results.findIndex((set) => set.columns.length > 0);
      setActiveSet(withColumns >= 0 ? withColumns : 0);
      if (explain) {
        const parsed = parseExplain(next, profile?.dialect ?? "mysql");
        setPlan(parsed);
        setActivePane(parsed ? "plan" : "messages");
      } else {
        setPlan(null);
        setActivePane(
          next.results.some((set) => set.columns.length > 0) ? "result" : "messages",
        );
      }
      const currentText = sqlRef.current;
      const stillDirty = currentText !== sql;
      dirtyRef.current = stillDirty;
      updateTab(tab.id, (current) =>
        current.kind === "query"
          ? { ...current, sql: currentText, dirty: stillDirty }
          : current,
      );
      const entry: HistoryEntry = {
        id: newId("hist"),
        sql: explain ? `EXPLAIN ${sql}` : sql,
        connectionId: tab.connectionId,
        connectionName: profile?.name ?? "Unknown",
        database: tab.schema === tab.database ? tab.database : `${tab.database}.${tab.schema}`,
        at: Date.now(),
        durationMs: next.durationMs,
        rows: next.rowCount,
        ok: next.error === null,
        ...(next.error
          ? { error: `${next.error.code}: ${next.error.message}` }
          : {}),
      };
      setHistory(pushHistory(entry));
    } catch (caught) {
      if (token !== runToken.current || cancelled.current) return;
      const ipcError = toIpcError(caught);
      if (ipcError.code === "cancelled") {
        setError(null);
        setActivePane("messages");
        setRunNote("Query cancelled on the server.");
        setHistory(
          pushHistory({
            id: newId("hist"),
            sql,
            connectionId: tab.connectionId,
            connectionName: profile?.name ?? "Unknown",
            database: tab.schema === tab.database ? tab.database : `${tab.database}.${tab.schema}`,
            at: Date.now(),
            durationMs: performance.now() - started,
            rows: 0,
            ok: false,
            error: "cancelled",
          }),
        );
        return;
      }
      setError(ipcError);
      setActivePane("messages");
      setHistory(
        pushHistory({
          id: newId("hist"),
          sql,
          connectionId: tab.connectionId,
          connectionName: profile?.name ?? "Unknown",
          database: tab.database,
          at: Date.now(),
          durationMs: performance.now() - started,
          rows: 0,
          ok: false,
          error: `${ipcError.code}: ${ipcError.message}`,
        }),
      );
    } finally {
      if (cancelTimer.current !== null) {
        window.clearTimeout(cancelTimer.current);
        cancelTimer.current = null;
      }
      if (token === runToken.current) {
        queryIdRef.current = null;
        setRunning(false);
        setCancelState("idle");
      }
    }
  };

  const runRef = useRef(run);
  runRef.current = run;

  useEffect(() => {
    if (activeTabId !== tab.id) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
      if (document.querySelector(".dialog-backdrop, .palette-backdrop, .context-menu")) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest(".cm-editor")) return;
      event.preventDefault();
      void runRef.current(event.shiftKey ? "selection" : "all");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTabId, tab.id]);

  const stop = async () => {
    if (!running) return;
    const queryId = queryIdRef.current;
    setCancelState("requested");
    setRunNote("Cancel requested from the server…");
    if (queryId) {
      try {
        await cancelQuery(queryId);
      } catch (caught) {
        setRunNote(`Could not cancel: ${toIpcError(caught).message}`);
      }
    }
    if (cancelTimer.current !== null) window.clearTimeout(cancelTimer.current);
    cancelTimer.current = window.setTimeout(() => {
      setCancelState((current) => (current === "requested" ? "force" : current));
    }, 5000);
  };

  const forceTerminate = async () => {
    const queryId = queryIdRef.current;
    if (!queryId) return;
    setRunNote("Terminating the server session…");
    try {
      await terminateQuery(queryId);
    } catch (caught) {
      setRunNote(`Could not terminate: ${toIpcError(caught).message}`);
    }
  };

  useEffect(() => {
    return () => {
      if (cancelTimer.current !== null) window.clearTimeout(cancelTimer.current);
    };
  }, []);

  const openParameters = async () => {
    const sql = editorRef.current?.getAll() ?? sqlText;
    if (!sql.trim()) {
      notify("Nothing to parameterize.", "info");
      return;
    }
    let info: QueryParameters;
    try {
      info = await scanQueryParameters(tab.connectionId, sql);
    } catch (caught) {
      notify(toIpcError(caught).message, "error");
      return;
    }
    if (info.mixed) {
      notify("Use either positional or named parameters in a statement, not both.", "error");
      return;
    }
    if (info.positional === 0 && info.named.length === 0) {
      notify("This SQL has no parameters.", "info");
      setParamInfo(null);
      return;
    }
    setParamInfo(info);
    setParamPrompt({ sql, explain: false, source: "all", info });
  };

  const submitParameters = (values: ParamValues) => {
    paramRef.current = values;
    const pending = paramPrompt;
    setParamPrompt(null);
    if (!pending) return;
    void run(pending.source, pending.explain, pending.sql);
  };

  const openEditRow = (rowIndex: number) => {
    const target = editTarget;
    if (!target || target.setIndex !== activeSet) return;
    const row = activeRows[rowIndex];
    if (!row) return;
    const initial: Record<string, Cell> = {};
    for (const field of target.fields) {
      initial[field.source] = row[field.resultIndex] ?? { k: "null" };
    }
    const missing = target.primaryKey.some((name) => {
      const cell = initial[name];
      return !cell || cell.k === "null";
    });
    if (missing) {
      notify("This row has no primary-key value, so it cannot be edited.", "error");
      return;
    }
    setSaveError(null);
    setEditingRow({ rowIndex, initial });
  };

  const saveEditRow = async (changes: Record<string, Cell>) => {
    const target = editTarget;
    const editing = editingRow;
    if (!target || !editing || target.setIndex !== activeSet) return;
    if (Object.keys(changes).length === 0) return;
    const key: Record<string, Cell> = {};
    for (const name of target.primaryKey) {
      const cell = editing.initial[name];
      if (!cell || cell.k === "null") {
        setSaveError(
          new IpcError("validation", "This row has no primary-key value."),
        );
        return;
      }
      key[name] = cell;
    }
    setSavingRow(true);
    setSaveError(null);
    try {
      const write = await updateRow(
        tab.connectionId,
        target.database,
        target.schema,
        target.table,
        changes,
        key,
      );
      if (write.affectedRows === 0) {
        setSaveError(
          new IpcError(
            "db",
            "No rows were updated; the row may have been deleted or already had these values. Run the query again.",
          ),
        );
        return;
      }
      const indexed: Record<number, Cell> = {};
      for (const field of target.fields) {
        const cell = changes[field.source];
        if (cell) indexed[field.resultIndex] = cell;
      }
      const setIndex = target.setIndex;
      const rowIndex = editing.rowIndex;
      setRowEdits((existing) => {
        const forSet = { ...(existing[setIndex] ?? {}) };
        forSet[rowIndex] = { ...(forSet[rowIndex] ?? {}), ...indexed };
        return { ...existing, [setIndex]: forSet };
      });
      setEditingRow(null);
      notify("Row updated.", "success");
    } catch (caught) {
      setSaveError(toIpcError(caught));
    } finally {
      setSavingRow(false);
    }
  };

  const loadSql = (sql: string) => {
    sqlRef.current = sql;
    setSqlText(sql);
    dirtyRef.current = true;
    updateTab(tab.id, (current) =>
      current.kind === "query" ? { ...current, sql, dirty: true } : current,
    );
    editorRef.current?.focus();
  };

  const copySql = async (sql: string) => {
    try {
      await copyText(sql);
      notify("SQL copied.", "success");
    } catch (caught) {
      notify("Copy failed.", "error", String(caught));
    }
  };

  const saveCurrentSnippet = () => {
    const name = snippetName.trim();
    if (!name) return;
    const snippet: Snippet = {
      id: newId("snip"),
      name,
      sql: sqlText,
      dialect: profile?.dialect ?? "any",
      createdAt: Date.now(),
    };
    const next = [snippet, ...snippets].slice(0, 200);
    setSnippets(next);
    persistSnippets(next);
    setSaveSnippet(false);
    setSnippetName("");
    notify(`Saved snippet “${name}”.`, "success");
  };

  const removeSnippet = (snippet: Snippet) => {
    const next = snippets.filter((item) => item.id !== snippet.id);
    setSnippets(next);
    persistSnippets(next);
    setDeleteSnippet(null);
    notify("Snippet deleted.", "success");
  };

  const filteredHistory = useMemo(() => {
    const query = historyFilter.trim().toLowerCase();
    if (!query) return history;
    return history.filter(
      (entry) =>
        entry.sql.toLowerCase().includes(query) ||
        entry.connectionName.toLowerCase().includes(query) ||
        entry.database.toLowerCase().includes(query),
    );
  }, [history, historyFilter]);

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    dragRef.current = { startY: event.clientY, startHeight: editorHeight };
    const move = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      const delta = moveEvent.clientY - dragRef.current.startY;
      setEditorHeight(Math.min(640, Math.max(120, dragRef.current.startHeight + delta)));
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const noticeCount = result?.notices.length ?? 0;
  useEffect(() => {
    let alive = true;
    setEditTarget(null);
    const set = result?.results?.[activeSet];
    if (!set || !set.sql.trim() || set.columns.length === 0) return;
    if (!profile || profile.readOnly || profile.dialect === "mongodb") return;
    const sql = set.sql;
    const columns = set.columns;
    void (async () => {
      try {
        const target = await queryTarget(
          tab.connectionId,
          tab.database,
          tab.schema,
          sql,
        );
        if (!target || !alive) return;
        const objects = await listObjects(
          tab.connectionId,
          target.database,
          target.schema,
        );
        if (!alive) return;
        const object = findObject(objects, target.table);
        if (!object || object.kind !== "table") return;
        const loaded = await tableSchema(
          tab.connectionId,
          target.database,
          target.schema,
          target.table,
        );
        if (!alive) return;
        const built = buildEditRowTarget(activeSet, target, columns, loaded);
        if (built && alive) setEditTarget(built);
      } catch {
        // Hide the item rather than offer a form that cannot be applied.
      }
    })();
    return () => {
      alive = false;
    };
  }, [
    activeSet,
    profile,
    result,
    tab.connectionId,
    tab.database,
    tab.schema,
  ]);

  const sets = result?.results ?? [];
  const active = sets[activeSet] ?? null;
  const activeColumns = active ? active.columns : (result?.columns ?? []);
  const baseRows = active ? active.rows : (result?.rows ?? []);
  const activeRows = useMemo(() => {
    const edits = rowEdits[activeSet];
    if (!edits) return baseRows;
    return baseRows.map((row, rowIndex) => {
      const rowEdit = edits[rowIndex];
      if (!rowEdit) return row;
      return row.map((cell, cellIndex) => rowEdit[cellIndex] ?? cell);
    });
  }, [activeSet, baseRows, rowEdits]);
  const activeRowCount = active ? active.rowCount : (result?.rowCount ?? 0);
  const canCopyResult = Boolean(result && activeColumns.length > 0);

  return (
    <div className="doc query-doc">
      <div className="doc-toolbar">
        <span className="doc-context">
          <span className="doc-context-name">{profile?.name ?? "Missing connection"}</span>
          <span className="doc-context-sep">/</span>
          <span className="mono">
                      {tab.schema === tab.database ? tab.database : `${tab.database} / ${tab.schema}`}
                    </span>
          {profile?.readOnly ? <span className="mini-badge">RO</span> : null}
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => void run("all")}
          disabled={running}
          title="Run all (⌘↵)"
        >
          {running ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}
          Run all
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void run("selection")}
          disabled={running}
          title="Run selection (⇧⌘↵)"
        >
          <Play size={13} />
          Run selection
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void run("all", true)}
          disabled={running || profile?.dialect === "mongodb"}
          title="Explain plan for the whole editor"
        >
          <ListTree size={13} />
          Explain
        </button>
        {paramInfo && paramInfo.positional + paramInfo.named.length > 0 ? (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void openParameters()}
            disabled={running}
            title="Edit query parameter values"
          >
            <SlidersHorizontal size={13} />
            Parameters
          </button>
        ) : null}
        {running ? (
          <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => void stop()}>
            <Square size={12} />
            Stop
          </button>
        ) : null}
        <button
          type="button"
          className={clsx("icon-button", panel === "builder" && "icon-button-active")}
          aria-label="Visual query builder"
          title="Visual query builder"
          aria-pressed={panel === "builder"}
          onClick={() => setPanel(panel === "builder" ? null : "builder")}
        >
          <WandSparkles size={14} />
        </button>
        <span className="toolbar-divider" />
        <button
          type="button"
          className={clsx("icon-button", panel === "history" && "icon-button-active")}
          aria-label="Query history"
          title="Query history"
          aria-pressed={panel === "history"}
          onClick={() => setPanel(panel === "history" ? null : "history")}
        >
          <History size={14} />
        </button>
        <button
          type="button"
          className={clsx("icon-button", panel === "snippets" && "icon-button-active")}
          aria-label="Saved snippets"
          title="Saved snippets"
          aria-pressed={panel === "snippets"}
          onClick={() => setPanel(panel === "snippets" ? null : "snippets")}
        >
          <FileCode size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Save snippet"
          title="Save snippet"
          onClick={() => {
            setSnippetName(truncate(sqlText.trim().split("\n")[0] || "Snippet", 48));
            setSaveSnippet(true);
          }}
          disabled={!sqlText.trim()}
        >
          <Save size={14} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Export result"
          title="Export result"
          onClick={() => setExportOpen(true)}
          disabled={!result || result.columns.length === 0}
        >
          <Download size={14} />
        </button>
      </div>

      <div className={clsx("query-body", panel && "query-body-with-panel")}>
        <div className="query-main">
          <div className="editor-pane" style={{ height: editorHeight }}>
            <SqlEditor
              ref={editorRef}
              value={sqlText}
              dialect={profile?.dialect ?? "mysql"}
              schema={schema}
              onChange={changeSql}
              onBlur={(next) => {
                sqlRef.current = next;
                updateTab(tab.id, (current) =>
                  current.kind === "query" ? { ...current, sql: next } : current,
                );
              }}
              onRun={(source) => void run(source)}
            />
          </div>
          <div
            className="split-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize editor and results"
            onPointerDown={startResize}
          />
          <div className="result-pane">
            <div className="pane-tabs" role="tablist" aria-label="Query output">
              <button
                type="button"
                role="tab"
                aria-selected={activePane === "result"}
                className={clsx("pane-tab", activePane === "result" && "pane-tab-active")}
                onClick={() => setActivePane("result")}
              >
                <Table2 size={12} />
                Result
                {result ? (
                  <span className="pane-count">{formatCount(activeRowCount, "rows")}</span>
                ) : null}
              </button>
              {plan ? (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activePane === "plan"}
                  className={clsx("pane-tab", activePane === "plan" && "pane-tab-active")}
                  onClick={() => setActivePane("plan")}
                >
                  <ListTree size={12} />
                  Plan
                </button>
              ) : null}
              <button
                type="button"
                role="tab"
                aria-selected={activePane === "messages"}
                className={clsx("pane-tab", activePane === "messages" && "pane-tab-active")}
                onClick={() => setActivePane("messages")}
              >
                Messages
                {noticeCount > 0 ? <span className="pane-count">{noticeCount}</span> : null}
                {error ? <span className="dot dot-danger" aria-label="Error" /> : null}
              </button>
              <span className="spacer" />
              {result ? (
                <span className="result-meta">
                  {formatDuration(result.durationMs)} · {result.statements} statement
                  {result.statements === 1 ? "" : "s"}
                  {result.affectedRows > 0 ? ` · ${formatCount(result.affectedRows, "affected")}` : ""}
                </span>
              ) : null}
              {canCopyResult ? (
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  aria-label="Copy result as CSV"
                  title="Copy result as CSV"
                  onClick={() => {
                    void copyText(rowsToCsv(activeColumns, activeRows))
                      .then(() => notify("Result copied as CSV.", "success"))
                      .catch((caught) => notify("Copy failed.", "error", String(caught)));
                  }}
                >
                  <Copy size={12} />
                </button>
              ) : null}
            </div>

            {running ? (
              <div className="running-bar" role="status">
                <Spinner size={13} />
                <span>Running…</span>
                <span className="running-hint">⌘↵ runs all · ⇧⌘↵ runs the selection</span>
              </div>
            ) : null}

            {runNote ? (
              <div className="notice-bar" role="status">
                <Info size={13} aria-hidden="true" />
                <span>{runNote}</span>
                {cancelState === "force" && running ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger-ghost"
                    onClick={() => void forceTerminate()}
                  >
                    Force terminate session
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  aria-label="Dismiss note"
                  onClick={() => setRunNote(null)}
                >
                  <X size={11} />
                </button>
              </div>
            ) : null}

            <div className="result-content">
              {activePane === "plan" && plan ? (
                <PlanView plan={plan} />
              ) : activePane === "result" ? (
                error ? (
                  <ErrorState error={error} compact />
                ) : result ? (
                  <>
                    {sets.length > 1 ? (
                      <div className="result-sets" role="tablist" aria-label="Result sets">
                        {sets.map((set, index) => (
                          <button
                            key={set.index}
                            type="button"
                            role="tab"
                            aria-selected={index === activeSet}
                            className={clsx(
                              "pane-tab",
                              "result-set-chip",
                              index === activeSet && "pane-tab-active",
                              set.error && "pane-tab-danger",
                            )}
                            title={
                              set.error
                                ? `${set.error.code}: ${set.error.message}`
                                : truncate(set.sql, 140)
                            }
                            onClick={() => setActiveSet(index)}
                          >
                            {set.index}
                            <span className="pane-count">
                              {set.error
                                ? "failed"
                                : set.affectedRows > 0
                                  ? formatCount(set.affectedRows, "affected")
                                  : formatCount(set.rowCount, "rows")}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {result.error ? (
                      <div className="notice-bar" role="alert">
                        <Info size={13} aria-hidden="true" />
                        <span>
                          Statement {result.error.index} failed: {result.error.message}
                        </span>
                      </div>
                    ) : null}
                    {activeColumns.length > 0 ? (
                      <ResultGrid
                        columns={activeColumns}
                        rows={activeRows}
                        {...(editTarget && editTarget.setIndex === activeSet
                          ? { onEditRow: openEditRow }
                          : {})}
                      />
                    ) : (
                      <EmptyState
                        compact
                        icon={<Table2 size={22} />}
                        title="No rows to show"
                        message="This statement returned no columns. Check Messages for its summary."
                      />
                    )}
                  </>
                ) : (
                  <EmptyState
                    compact
                    icon={<Play size={22} />}
                    title="Run the query to see rows"
                    message="⌘↵ runs everything. Select SQL and press ⇧⌘↵ to run only that part."
                    action={
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => editorRef.current?.focus()}
                      >
                        Focus editor
                      </button>
                    }
                  />
                )
              ) : (
                <MessagesPane result={result} error={error} runNote={runNote} />
              )}
            </div>
          </div>
        </div>

        {panel === "builder" ? (
          <aside className="query-panel" aria-label="Visual query builder">
            <QueryBuilder
              dialect={profile?.dialect ?? "mysql"}
              database={tab.database}
                        schema={tab.schema}
              tables={builderTables}
              onInsert={(sql) => {
                loadSql(sql);
              }}
              onRun={(sql) => {
                loadSql(sql);
                setPanel(null);
                void run("all", false, sql);
              }}
              onClose={() => setPanel(null)}
            />
          </aside>
        ) : panel ? (
          <aside className="query-panel" aria-label={panel === "history" ? "Query history" : "Snippets"}>
            <div className="pane-tabs">
              <button
                type="button"
                role="tab"
                aria-selected={panel === "history"}
                className={clsx("pane-tab", panel === "history" && "pane-tab-active")}
                onClick={() => setPanel("history")}
              >
                <History size={12} /> History
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panel === "snippets"}
                className={clsx("pane-tab", panel === "snippets" && "pane-tab-active")}
                onClick={() => setPanel("snippets")}
              >
                <FileCode size={12} /> Snippets
              </button>
              <span className="spacer" />
              <button
                type="button"
                className="icon-button icon-button-xs"
                aria-label="Close side panel"
                onClick={() => setPanel(null)}
              >
                <X size={12} />
              </button>
            </div>

            {panel === "history" ? (
              <>
                <div className="panel-filter">
                  <input
                    className="input input-sm"
                    value={historyFilter}
                    onChange={(event) => setHistoryFilter(event.target.value)}
                    placeholder="Filter history"
                    aria-label="Filter query history"
                  />
                </div>
                <div className="panel-scroll">
                  {filteredHistory.length === 0 ? (
                    <EmptyState
                      compact
                      title={history.length === 0 ? "No history yet" : "No matches"}
                      message={
                        history.length === 0
                          ? "Runs are stored locally, last 100."
                          : "Try another word."
                      }
                    />
                  ) : (
                    filteredHistory.map((entry) => (
                      <div key={entry.id} className="history-item">
                        <div className="history-meta">
                          <span
                            className={clsx("dot", entry.ok ? "dot-ok" : "dot-danger")}
                            aria-label={entry.ok ? "Succeeded" : "Failed"}
                          />
                          <span className="history-conn">
                            {entry.connectionName}/{entry.database}
                          </span>
                          <span className="history-time">{formatTime(entry.at)}</span>
                        </div>
                        <pre className="history-sql">{truncate(entry.sql.replace(/\s+/g, " "), 160)}</pre>
                        <div className="history-meta history-stats">
                          <span>
                            <Clock size={10} /> {formatDuration(entry.durationMs)}
                          </span>
                          <span>{formatCount(entry.rows, "rows")}</span>
                          <span className="spacer" />
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => loadSql(entry.sql)}
                          >
                            Load
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label="Copy SQL"
                            onClick={() => void copySql(entry.sql)}
                          >
                            <Copy size={11} />
                          </button>
                        </div>
                        {entry.error ? <div className="history-error">{entry.error}</div> : null}
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="panel-filter">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setSnippetName("");
                      setSaveSnippet(true);
                    }}
                    disabled={!sqlText.trim()}
                  >
                    <Plus size={12} /> Save current SQL
                  </button>
                </div>
                <div className="panel-scroll">
                  {snippets.length === 0 ? (
                    <EmptyState
                      compact
                      title="No snippets"
                      message="Save a query you reuse; snippets stay in localStorage."
                    />
                  ) : (
                    snippets.map((snippet) => (
                      <div key={snippet.id} className="history-item">
                        <div className="history-meta">
                          <strong className="snippet-name">{snippet.name}</strong>
                          <span className="history-time">{snippet.dialect}</span>
                        </div>
                        <pre className="history-sql">
                          {truncate(snippet.sql.replace(/\s+/g, " "), 140)}
                        </pre>
                        <div className="history-meta history-stats">
                          <span>{formatTime(snippet.createdAt)}</span>
                          <span className="spacer" />
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => loadSql(snippet.sql)}
                          >
                            Load
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label={`Copy ${snippet.name}`}
                            onClick={() => void copySql(snippet.sql)}
                          >
                            <Copy size={11} />
                          </button>
                          <button
                            type="button"
                            className="icon-button icon-button-xs"
                            aria-label={`Delete ${snippet.name}`}
                            onClick={() => setDeleteSnippet(snippet)}
                          >
                            <Trash size={11} />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </aside>
        ) : null}
      </div>

      {saveSnippet ? (
        <Dialog
          title="Save snippet"
          subtitle="Stored in localStorage on this machine."
          onClose={() => setSaveSnippet(false)}
          width={420}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setSaveSnippet(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={saveCurrentSnippet}
                disabled={!snippetName.trim() || !sqlText.trim()}
              >
                Save snippet
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">Name</span>
            <input
              className="input"
              value={snippetName}
              onChange={(event) => setSnippetName(event.target.value)}
              data-autofocus
              onKeyDown={(event) => {
                if (event.key === "Enter") saveCurrentSnippet();
              }}
            />
          </label>
          <pre className="mono snippet-preview">{truncate(sqlText, 400)}</pre>
        </Dialog>
      ) : null}

      {deleteSnippet ? (
        <ConfirmDialog
          title={`Delete snippet “${deleteSnippet.name}”?`}
          tone="danger"
          confirmLabel="Delete snippet"
          message="It is removed from local storage. The SQL in the editor stays."
          onConfirm={() => removeSnippet(deleteSnippet)}
          onClose={() => setDeleteSnippet(null)}
        />
      ) : null}

      {exportOpen && result ? (
        <ExportDialog
          connectionId={tab.connectionId}
          database={tab.database}
                        schema={tab.schema}
          table={null}
          result={{
            columns: activeColumns,
            rows: activeRows,
            label: tab.title,
          }}
          onClose={() => setExportOpen(false)}
        />
      ) : null}

      {editingRow && editTarget ? (
        <EditRowDialog
          target={editTarget}
          initial={editingRow.initial}
          saving={savingRow}
          error={saveError}
          onSave={(changes) => void saveEditRow(changes)}
          onClose={() => {
            setEditingRow(null);
            setSaveError(null);
          }}
        />
      ) : null}

      {paramPrompt ? (
        <ParameterDialog
          info={paramPrompt.info}
          values={paramRef.current}
          onSubmit={submitParameters}
          onClose={() => setParamPrompt(null)}
        />
      ) : null}
    </div>
  );
}

function MessagesPane({
  result,
  error,
  runNote,
}: {
  result: QueryResult | null;
  error: IpcError | null;
  runNote: string | null;
}) {
  if (error) {
    return (
      <div className="messages-pane">
        <div className="inline-error" role="alert">
          <strong className="mono">{error.code}</strong>
          <span>{error.message}</span>
          {error.detail ? <pre className="error-detail-pre">{error.detail}</pre> : null}
        </div>
        {runNote ? <div className="notice-bar">{runNote}</div> : null}
      </div>
    );
  }
  if (!result) {
    return (
      <EmptyState
        compact
        icon={<Info size={22} />}
        title="No messages"
        message="Execution time, affected rows and server notices appear here."
      />
    );
  }
  return (
    <div className="messages-pane">
      <dl className="message-grid">
        <div>
          <dt>Duration</dt>
          <dd>{formatDuration(result.durationMs)}</dd>
        </div>
        <div>
          <dt>Statements</dt>
          <dd>{result.statements}</dd>
        </div>
        <div>
          <dt>Rows returned</dt>
          <dd>{result.rowCount.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Affected rows</dt>
          <dd>{result.affectedRows.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Last insert id</dt>
          <dd className="mono">{result.lastInsertId ?? "—"}</dd>
        </div>
        <div>
          <dt>Notices</dt>
          <dd>{result.notices.length}</dd>
        </div>
      </dl>
      {result.results.length > 0 ? (
        <ul className="notice-list">
          {result.results.map((set) => (
            <li key={set.index}>
              <Info size={12} aria-hidden="true" />
              <span>
                {set.index}.{" "}
                {set.error
                  ? `${set.error.code}: ${set.error.message}`
                  : `${formatCount(set.rowCount, "rows")} · ${formatCount(set.affectedRows, "affected")} · ${formatDuration(set.durationMs)}`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {result.notices.length > 0 ? (
        <ul className="notice-list">
          {result.notices.map((notice, index) => (
            <li key={index}>
              <Info size={12} aria-hidden="true" />
              <span>{notice}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted-note">No server notices.</p>
      )}
      {runNote ? <div className="notice-bar">{runNote}</div> : null}
    </div>
  );
}
