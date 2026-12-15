import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  appInfo as fetchAppInfo,
  connectConnection,
  deleteSavedQuery as deleteSavedQueryIpc,
  disconnectConnection,
  listConnections,
  listDatabases,
  listObjects,
  listSavedQueries,
  listSchemas,
  saveSavedQuery as saveSavedQueryIpc,
  toIpcError,
  type AppInfo,
  type ConnectionInfo,
  type ConnectionProfile,
  type DbObject,
  type IpcError,
  type SavedQuery,
  type SavedQueryInput,
} from "../lib/ipc";
import {
  newId,
  loadPrefs,
  savePrefs,
  legacySnippets,
  finishLegacySnippetMigration,
  type Prefs,
} from "../lib/storage";
import { useToast } from "../components/ui/Toast";

export type TabKind =
  | "query"
  | "table-data"
  | "designer"
  | "mongo-collection"
  | "er-diagram";

interface TabBase {
  id: string;
  title: string;
  dirty: boolean;
}

export interface QueryDocTab extends TabBase {
  kind: "query";
  connectionId: string;
  database: string;
  schema: string;
  sql: string;
  savedQueryId: string | null;
}

export interface TableDataDocTab extends TabBase {
  kind: "table-data";
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  objectKind: "table" | "view";
}

export interface DesignerDocTab extends TabBase {
  kind: "designer";
  connectionId: string;
  database: string;
  schema: string;
  table: string | null;
}

export interface MongoDocTab extends TabBase {
  kind: "mongo-collection";
  connectionId: string;
  database: string;
  collection: string;
}

export interface ErDocTab extends TabBase {
  kind: "er-diagram";
  connectionId: string;
  database: string;
  schema: string;
  reload: number;
}

export type DocTab =
  | QueryDocTab
  | TableDataDocTab
  | DesignerDocTab
  | MongoDocTab
  | ErDocTab;

export type ConnectionStatus = "idle" | "connecting" | "connected" | "error";

export interface NamespaceEntry {
  name: string;
  /** `database` for the first level; `schema` inside a PostgreSQL database. */
  kind: "database" | "schema";
  expanded: boolean;
  loaded: boolean;
  loading: boolean;
  objects: DbObject[];
  /** PostgreSQL databases only: their schemas. */
  children: NamespaceEntry[];
  error: IpcError | null;
}

export interface ConnectionRuntime {
  profile: ConnectionProfile;
  status: ConnectionStatus;
  info: ConnectionInfo | null;
  error: IpcError | null;
  expanded: boolean;
  namespaces: NamespaceEntry[];
}

interface AppStore {
  profiles: ConnectionProfile[];
  profilesLoading: boolean;
  profilesError: IpcError | null;
  refreshProfiles: () => Promise<void>;
  savedQueries: SavedQuery[];
  refreshSavedQueries: () => Promise<void>;
  saveSavedQuery: (input: SavedQueryInput) => Promise<SavedQuery>;
  deleteSavedQuery: (id: string) => Promise<void>;
  openSavedQuery: (query: SavedQuery) => Promise<void>;
  applyRename: (
    objectKind: "table" | "database",
    database: string,
    schema: string,
    oldName: string,
    newName: string,
  ) => void;
  runtimes: Record<string, ConnectionRuntime>;
  connect: (id: string) => Promise<boolean>;
  disconnect: (id: string) => Promise<void>;
  refreshNamespaces: (id: string) => Promise<void>;
  loadNamespace: (
    id: string,
    database: string,
    schema?: string | null,
    force?: boolean,
  ) => Promise<void>;
  reloadNamespace: (id: string, database: string, schema?: string | null) => Promise<void>;
  setDatabaseExpanded: (id: string, database: string, expanded: boolean) => void;
  setSchemaExpanded: (
    id: string,
    database: string,
    schema: string,
    expanded: boolean,
  ) => void;
  setConnectionExpanded: (id: string, expanded: boolean) => void;
  tabs: DocTab[];
  activeTabId: string | null;
  activeTab: DocTab | null;
  setActiveTabId: (id: string | null) => void;
  updateTab: (id: string, updater: (tab: DocTab) => DocTab) => void;
  setTabDirty: (id: string, dirty: boolean) => void;
  closeTab: (id: string) => void;
  openQueryTab: (
    connectionId: string,
    database?: string | null,
    schema?: string | null,
    sql?: string,
  ) => Promise<QueryDocTab | null>;
  openTableData: (
    connectionId: string,
    database: string,
    schema: string,
    table: string,
    objectKind?: "table" | "view",
  ) => Promise<TableDataDocTab | null>;
  openDesigner: (
    connectionId: string,
    database: string,
    schema: string,
    table: string | null,
  ) => Promise<DesignerDocTab | null>;
  openMongoCollection: (
    connectionId: string,
    database: string,
    collection: string,
  ) => Promise<MongoDocTab | null>;
  openErDiagram: (
    connectionId: string,
    database: string,
    schema: string,
  ) => Promise<ErDocTab | null>;
  sidebarWidth: number;
  setSidebarWidth: (value: number) => void;
  terminalOpen: boolean;
  setTerminalOpen: (value: boolean | ((current: boolean) => boolean)) => void;
  terminalHeight: number;
  setTerminalHeight: (value: number) => void;
  terminalRequest: { profileId: string | null; nonce: number } | null;
  requestTerminal: (profileId: string | null) => void;
  pageSize: number;
  setPageSize: (value: number) => void;
  paletteOpen: boolean;
  setPaletteOpen: (value: boolean) => void;
  appInfo: AppInfo | null;
  profileById: (id: string) => ConnectionProfile | undefined;
  defaultDatabase: (id: string) => string | null;
  defaultSchema: (id: string, database: string) => string | null;
}

const AppContext = createContext<AppStore | null>(null);

function namespaceDefaults(names: string[]): NamespaceEntry[] {
  return names.map((name) => ({
    name,
    kind: "database",
    expanded: false,
    loaded: false,
    loading: false,
    objects: [],
    children: [],
    error: null,
  }));
}

function schemaDefaults(names: string[]): NamespaceEntry[] {
  return names.map((name) => ({
    name,
    kind: "schema",
    expanded: false,
    loaded: false,
    loading: false,
    objects: [],
    children: [],
    error: null,
  }));
}

export function AppProvider({ children }: { children: ReactNode }) {
  const { notify } = useToast();
  const initialPrefs = useRef<Prefs>(loadPrefs());
  const [profiles, setProfiles] = useState<ConnectionProfile[]>([]);
  const [profilesLoading, setProfilesLoading] = useState(true);
  const [profilesError, setProfilesError] = useState<IpcError | null>(null);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [runtimes, setRuntimes] = useState<Record<string, ConnectionRuntime>>({});
  const [tabs, setTabs] = useState<DocTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidthState] = useState(initialPrefs.current.sidebarWidth);
  const [terminalOpen, setTerminalOpenState] = useState(initialPrefs.current.terminalOpen);
  const [terminalHeight, setTerminalHeightState] = useState(initialPrefs.current.terminalHeight);
  const [terminalRequest, setTerminalRequest] = useState<{
    profileId: string | null;
    nonce: number;
  } | null>(null);
  const [pageSize, setPageSizeState] = useState(initialPrefs.current.pageSize);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  const tabsRef = useRef<DocTab[]>([]);
  const runtimesRef = useRef<Record<string, ConnectionRuntime>>({});
  const queryCounter = useRef(1);
  const terminalNonce = useRef(0);
  const profileRef = useRef<ConnectionProfile[]>([]);
  const savedQueriesRef = useRef<SavedQuery[]>([]);

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  useEffect(() => {
    runtimesRef.current = runtimes;
  }, [runtimes]);
  useEffect(() => {
    profileRef.current = profiles;
  }, [profiles]);

  /* ------------------------------------------------------------ profiles */

  const refreshProfiles = useCallback(async () => {
    setProfilesLoading(true);
    try {
      const list = await listConnections();
      profileRef.current = list;
      setProfiles(list);
      setProfilesError(null);
      const current = runtimesRef.current;
      const next: Record<string, ConnectionRuntime> = {};
      for (const profile of list) {
        next[profile.id] = current[profile.id] ?? {
          profile,
          status: "idle",
          info: null,
          error: null,
          expanded: false,
          namespaces: [],
        };
        next[profile.id] = { ...next[profile.id], profile };
      }
      runtimesRef.current = next;
      setRuntimes(next);
      const queries = await listSavedQueries().catch(() => null);
      if (queries) {
        const sorted = [...queries].sort(
          (left, right) =>
            left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
            left.id.localeCompare(right.id),
        );
        savedQueriesRef.current = sorted;
        setSavedQueries(sorted);
      }
    } catch (error) {
      setProfilesError(toIpcError(error));
    } finally {
      setProfilesLoading(false);
    }
  }, []);

  const sortQueries = (items: SavedQuery[]) =>
    [...items].sort(
      (left, right) =>
        left.name.toLowerCase().localeCompare(right.name.toLowerCase()) ||
        left.id.localeCompare(right.id),
    );

  const commitSavedQueries = useCallback((next: SavedQuery[]) => {
    savedQueriesRef.current = next;
    setSavedQueries(next);
  }, []);

  const refreshSavedQueries = useCallback(async () => {
    try {
      commitSavedQueries(sortQueries(await listSavedQueries()));
    } catch {
      // Keep the previous list; the tree stays usable.
    }
  }, [commitSavedQueries]);

  const saveSavedQuery = useCallback(
    async (input: SavedQueryInput) => {
      const saved = await saveSavedQueryIpc(input);
      const current = savedQueriesRef.current;
      const next = current.some((query) => query.id === saved.id)
        ? current.map((query) => (query.id === saved.id ? saved : query))
        : [...current, saved];
      commitSavedQueries(sortQueries(next));
      return saved;
    },
    [commitSavedQueries],
  );

  const deleteSavedQuery = useCallback(
    async (id: string) => {
      await deleteSavedQueryIpc(id);
      commitSavedQueries(savedQueriesRef.current.filter((query) => query.id !== id));
    },
    [commitSavedQueries],
  );

  useEffect(() => {
    void refreshProfiles();
    fetchAppInfo()
      .then(setAppInfo)
      .catch(() => setAppInfo(null));
  }, [refreshProfiles]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      await refreshSavedQueries();
      const legacy = legacySnippets();
      if (legacy.length === 0) {
        finishLegacySnippetMigration();
        return;
      }
      try {
        const names = new Set(
          savedQueriesRef.current
            .filter((query) => query.connectionId === null)
            .map((query) => query.name.toLowerCase()),
        );
        for (const snippet of legacy) {
          if (savedQueriesRef.current.some((query) => query.id === snippet.id)) continue;
          const base = snippet.name.trim() || "Snippet";
          let name = base;
          let suffix = 2;
          while (names.has(name.toLowerCase())) {
            name = `${base} (${suffix})`;
            suffix += 1;
          }
          const saved = await saveSavedQuery({
            id: snippet.id,
            connectionId: null,
            name,
            sql: snippet.sql,
            database: null,
            schema: null,
            dialect: snippet.dialect === "any" ? null : snippet.dialect,
          });
          if (!alive) return;
          names.add(saved.name.toLowerCase());
        }
        finishLegacySnippetMigration();
      } catch {
        // Keep the legacy snippets and retry on the next launch.
      }
    })();
    return () => {
      alive = false;
    };
  }, [refreshSavedQueries, saveSavedQuery]);

  const patchRuntime = useCallback(
    (id: string, updater: (runtime: ConnectionRuntime) => ConnectionRuntime) => {
      const existing = runtimesRef.current[id];
      if (!existing) return;
      const next = { ...runtimesRef.current, [id]: updater(existing) };
      // Keep the ref current before the next render so callers that await a
      // command (connect then open a query tab) can read the new namespaces.
      runtimesRef.current = next;
      setRuntimes(next);
    },
    [],
  );

  const defaultDatabase = useCallback((id: string): string | null => {
    const runtime = runtimesRef.current[id];
    if (!runtime) return null;
    if (runtime.info && runtime.info.databases.length > 0) {
      if (
        runtime.profile.database &&
        runtime.info.databases.includes(runtime.profile.database)
      ) {
        return runtime.profile.database;
      }
      if (runtime.info.databases.includes("postgres")) return "postgres";
      return runtime.info.databases[0];
    }
    return runtime.profile.database ?? null;
  }, []);

  const defaultSchema = useCallback((id: string, database: string): string | null => {
    const runtime = runtimesRef.current[id];
    if (!runtime) return null;
    if (runtime.profile.dialect !== "postgres") return database;
    const entry = runtime.namespaces.find((item) => item.name === database);
    if (!entry) return "public";
    if (entry.children.some((item) => item.name === "public")) return "public";
    return entry.children[0]?.name ?? "public";
  }, []);

  /* ----------------------------------------------------------- connection */

  const connect = useCallback(
    async (id: string): Promise<boolean> => {
      const profile = profileRef.current.find((item) => item.id === id);
      if (!profile) {
        notify("Connection profile not found.", "error");
        return false;
      }
      patchRuntime(id, (runtime) => ({
        ...runtime,
        status: "connecting",
        error: null,
      }));
      try {
        const info = await connectConnection(id);
        patchRuntime(id, (runtime) => ({
          ...runtime,
          status: "connected",
          info,
          error: null,
          expanded: true,
          namespaces: namespaceDefaults(info.databases).map((entry) => {
            const previous = runtime.namespaces.find((item) => item.name === entry.name);
            return previous
              ? { ...previous, error: null, loading: false }
              : entry;
          }),
        }));
        return true;
      } catch (error) {
        const ipcError = toIpcError(error);
        patchRuntime(id, (runtime) => ({
          ...runtime,
          status: "error",
          error: ipcError,
          info: runtime.info,
        }));
        notify(`Could not connect to ${profile.name}.`, "error", ipcError.message);
        return false;
      }
    },
    [notify, patchRuntime],
  );

  const disconnect = useCallback(
    async (id: string) => {
      try {
        await disconnectConnection(id);
      } catch (error) {
        notify("Disconnect failed.", "error", toIpcError(error).message);
      }
      patchRuntime(id, (runtime) => ({
        ...runtime,
        status: "idle",
        info: null,
        error: null,
        namespaces: [],
      }));
    },
    [notify, patchRuntime],
  );

  const applyNamespaces = useCallback(
    (id: string, names: string[]) => {
      const profile = profileRef.current.find((item) => item.id === id);
      if (!profile) return;
      patchRuntime(id, (runtime) => ({
        ...runtime,
        namespaces: names.map((name) => {
          const previous = runtime.namespaces.find((item) => item.name === name);
          return previous
            ? { ...previous, error: null, loading: false }
            : {
                name,
                kind: "database",
                expanded: false,
                loaded: false,
                loading: false,
                objects: [],
                children: [],
                error: null,
              };
        }),
      }));
    },
    [patchRuntime],
  );

  const loadObjects = useCallback(
    async (id: string, database: string, schema: string, force = false) => {
      const runtime = runtimesRef.current[id];
      const databaseEntry = runtime?.namespaces.find((entry) => entry.name === database);
      if (!databaseEntry) return;
      const postgres = runtime?.profile.dialect === "postgres";
      const schemaEntry = postgres
        ? databaseEntry.children.find((entry) => entry.name === schema)
        : databaseEntry;
      if (!schemaEntry) return;
      if (schemaEntry.loaded && !force) return;
      const mark = (updater: (entry: NamespaceEntry) => NamespaceEntry) =>
        patchRuntime(id, (current) => ({
          ...current,
          namespaces: current.namespaces.map((entry) =>
            entry.name === database && postgres
              ? {
                  ...entry,
                  children: entry.children.map((child) =>
                    child.name === schema ? updater(child) : child,
                  ),
                }
              : entry.name === database
                ? updater(entry)
                : entry,
          ),
        }));
      mark((entry) => ({ ...entry, loading: true, error: null, expanded: true }));
      try {
        const objects = await listObjects(id, database, schema);
        mark((entry) => ({
          ...entry,
          objects,
          loading: false,
          loaded: true,
          error: null,
        }));
      } catch (error) {
        const ipcError = toIpcError(error);
        mark((entry) => ({
          ...entry,
          loading: false,
          loaded: true,
          error: ipcError,
        }));
      }
    },
    [patchRuntime],
  );

  const loadSchemas = useCallback(
    async (id: string, database: string, force = false) => {
      const runtime = runtimesRef.current[id];
      const entry = runtime?.namespaces.find((item) => item.name === database);
      if (!entry) return;
      if (entry.loaded && !force) return;
      patchRuntime(id, (current) => ({
        ...current,
        namespaces: current.namespaces.map((item) =>
          item.name === database
            ? { ...item, loading: true, error: null, expanded: true }
            : item,
        ),
      }));
      try {
        const names = await listSchemas(id, database);
        patchRuntime(id, (current) => ({
          ...current,
          namespaces: current.namespaces.map((item) => {
            if (item.name !== database) return item;
            return {
              ...item,
              loading: false,
              loaded: true,
              error: null,
              children: names.map((name) => {
                const previous = item.children.find((child) => child.name === name);
                return previous ?? schemaDefaults([name])[0];
              }),
            };
          }),
        }));
      } catch (error) {
        const ipcError = toIpcError(error);
        patchRuntime(id, (current) => ({
          ...current,
          namespaces: current.namespaces.map((item) =>
            item.name === database
              ? { ...item, loading: false, loaded: true, error: ipcError }
              : item,
          ),
        }));
      }
    },
    [patchRuntime],
  );

  const loadNamespace = useCallback(
    async (
      id: string,
      database: string,
      schema?: string | null,
      force = false,
    ) => {
      const runtime = runtimesRef.current[id];
      if (!runtime) return;
      if (runtime.profile.dialect === "postgres" && !schema) {
        await loadSchemas(id, database, force);
        return;
      }
      await loadObjects(id, database, schema ?? database, force);
    },
    [loadObjects, loadSchemas],
  );

  const reloadNamespace = useCallback(
    async (id: string, database: string, schema?: string | null) => {
      await loadNamespace(id, database, schema, true);
    },
    [loadNamespace],
  );

  const refreshNamespaces = useCallback(
    async (id: string) => {
      try {
        const names = await listDatabases(id);
        applyNamespaces(id, names);
        patchRuntime(id, (runtime) => ({
          ...runtime,
          status: "connected",
          error: null,
          info: runtime.info ? { ...runtime.info, databases: names } : runtime.info,
        }));
        const runtime = runtimesRef.current[id];
        if (!runtime) return;
        const postgres = runtime.profile.dialect === "postgres";
        const toReload =
          runtime.namespaces.filter((entry) => entry.loaded || entry.expanded) ?? [];
        for (const entry of toReload) {
          if (!postgres) {
            try {
              const objects = await listObjects(id, entry.name, entry.name);
              patchRuntime(id, (current) => ({
                ...current,
                namespaces: current.namespaces.map((item) =>
                  item.name === entry.name ? { ...item, objects, error: null } : item,
                ),
              }));
            } catch {
              // keep prior objects; the row-level retry handles errors
            }
            continue;
          }
          try {
            const schemas = await listSchemas(id, entry.name);
            patchRuntime(id, (current) => ({
              ...current,
              namespaces: current.namespaces.map((item) =>
                item.name === entry.name
                  ? {
                      ...item,
                      loaded: true,
                      loading: false,
                      error: null,
                      children: schemas.map((name) => {
                        const previous = item.children.find(
                          (child) => child.name === name,
                        );
                        return previous ?? schemaDefaults([name])[0];
                      }),
                    }
                  : item,
              ),
            }));
          } catch {
            continue;
          }
          const refreshed = runtimesRef.current[id]?.namespaces.find(
            (item) => item.name === entry.name,
          );
          const loadedSchemas =
            refreshed?.children.filter((child) => child.loaded) ?? [];
          await Promise.all(
            loadedSchemas.map(async (child) => {
              try {
                const objects = await listObjects(id, entry.name, child.name);
                patchRuntime(id, (current) => ({
                  ...current,
                  namespaces: current.namespaces.map((item) =>
                    item.name === entry.name
                      ? {
                          ...item,
                          children: item.children.map((schema) =>
                            schema.name === child.name
                              ? { ...schema, objects, error: null }
                              : schema,
                          ),
                        }
                      : item,
                  ),
                }));
              } catch {
                // keep prior objects
              }
            }),
          );
        }
      } catch (error) {
        notify("Could not refresh namespaces.", "error", toIpcError(error).message);
      }
    },
    [applyNamespaces, notify, patchRuntime],
  );

  const setDatabaseExpanded = useCallback(
    (id: string, database: string, expanded: boolean) => {
      patchRuntime(id, (runtime) => ({
        ...runtime,
        namespaces: runtime.namespaces.map((entry) =>
          entry.name === database ? { ...entry, expanded } : entry,
        ),
      }));
      if (expanded) {
        const runtime = runtimesRef.current[id];
        if (runtime?.profile.dialect === "postgres") {
          void loadSchemas(id, database);
        } else {
          void loadObjects(id, database, database);
        }
      }
    },
    [loadObjects, loadSchemas, patchRuntime],
  );

  const setSchemaExpanded = useCallback(
    (id: string, database: string, schema: string, expanded: boolean) => {
      patchRuntime(id, (runtime) => ({
        ...runtime,
        namespaces: runtime.namespaces.map((entry) =>
          entry.name === database
            ? {
                ...entry,
                children: entry.children.map((child) =>
                  child.name === schema ? { ...child, expanded } : child,
                ),
              }
            : entry,
        ),
      }));
      if (expanded) void loadObjects(id, database, schema);
    },
    [loadObjects, patchRuntime],
  );

  const setConnectionExpanded = useCallback(
    (id: string, expanded: boolean) => {
      patchRuntime(id, (runtime) => ({ ...runtime, expanded }));
    },
    [patchRuntime],
  );

  /* ----------------------------------------------------------------- tabs */

  const commitTabs = useCallback((next: DocTab[]) => {
    tabsRef.current = next;
    setTabs(next);
  }, []);

  const updateTab = useCallback(
    (id: string, updater: (tab: DocTab) => DocTab) => {
      commitTabs(tabsRef.current.map((tab) => (tab.id === id ? updater(tab) : tab)));
    },
    [commitTabs],
  );

  const setTabDirty = useCallback(
    (id: string, dirty: boolean) => {
      updateTab(id, (tab) => (tab.dirty === dirty ? tab : { ...tab, dirty }));
    },
    [updateTab],
  );

  const closeTab = useCallback(
    (id: string) => {
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.id === id);
      if (index < 0) return;
      const next = current.filter((tab) => tab.id !== id);
      commitTabs(next);
      if (activeTabId === id) {
        const neighbor = next[index] ?? next[index - 1] ?? null;
        setActiveTabId(neighbor?.id ?? null);
      }
    },
    [activeTabId, commitTabs],
  );

  const applyRename = useCallback(
    (
      objectKind: "table" | "database",
      database: string,
      schema: string,
      oldName: string,
      newName: string,
    ) => {
      const next = tabsRef.current.map((tab) => {
        if (objectKind === "table") {
          if (
            (tab.kind === "table-data" || tab.kind === "designer") &&
            tab.database === database &&
            tab.schema === schema &&
            tab.table === oldName
          ) {
            return { ...tab, table: newName, title: newName };
          }
          if (
            tab.kind === "er-diagram" &&
            tab.database === database &&
            tab.schema === schema
          ) {
            return { ...tab, reload: tab.reload + 1 };
          }
          return tab;
        }
        if (tab.kind === "query" && tab.database === database) {
          return { ...tab, database: newName };
        }
        if (tab.kind === "table-data" && tab.database === database) {
          return { ...tab, database: newName };
        }
        if (tab.kind === "designer" && tab.database === database) {
          return { ...tab, database: newName };
        }
        if (tab.kind === "mongo-collection" && tab.database === database) {
          return { ...tab, database: newName };
        }
        if (tab.kind === "er-diagram" && tab.database === database) {
          return { ...tab, database: newName, reload: tab.reload + 1 };
        }
        return tab;
      });
      commitTabs(next);
    },
    [commitTabs],
  );

  const activate = useCallback((id: string) => {
    setActiveTabId(id);
  }, []);

  const ensureConnected = useCallback(
    async (connectionId: string): Promise<ConnectionRuntime | null> => {
      const runtime = runtimesRef.current[connectionId];
      if (!runtime) {
        notify("Connection profile not found.", "error");
        return null;
      }
      if (runtime.status === "connected") return runtime;
      const ok = await connect(connectionId);
      return ok ? runtimesRef.current[connectionId] : null;
    },
    [connect, notify],
  );

  const openQueryTab = useCallback(
    async (
      connectionId: string,
      database?: string | null,
      schema?: string | null,
      sql = "",
    ) => {
      const runtime = await ensureConnected(connectionId);
      if (!runtime) return null;
      const db = database ?? defaultDatabase(connectionId);
      if (!db) {
        notify("This connection has no database to query.", "error");
        return null;
      }
      const postgres = runtime.profile.dialect === "postgres";
      if (postgres) {
        const entry = runtimesRef.current[connectionId]?.namespaces.find(
          (item) => item.name === db,
        );
        if (!entry?.loaded) await loadSchemas(connectionId, db);
        if (!schema) schema = defaultSchema(connectionId, db);
      }
      const targetSchema = schema ?? db;
      if (!targetSchema) {
        notify("This database has no schema to query.", "error");
        return null;
      }
      const tab: QueryDocTab = {
        id: newId("tab"),
        kind: "query",
        title: `Query ${queryCounter.current++}`,
        dirty: sql.length > 0,
        connectionId,
        database: db,
        schema: targetSchema,
        sql,
        savedQueryId: null,
      };
      commitTabs([...tabsRef.current, tab]);
      activate(tab.id);
      return tab;
    },
    [
      activate,
      commitTabs,
      defaultDatabase,
      defaultSchema,
      ensureConnected,
      loadSchemas,
      notify,
    ],
  );

  const openSavedQuery = useCallback(
    async (query: SavedQuery) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === "query" && tab.savedQueryId === query.id,
      );
      if (existing) {
        activate(existing.id);
        return;
      }
      let connectionId = query.connectionId;
      if (!connectionId) {
        const matches = (profile: ConnectionProfile) => {
          if (profile.dialect === "mongodb") return false;
          if (!query.dialect) return true;
          if (profile.dialect === query.dialect) return true;
          return query.dialect === "mysql" && profile.dialect === "mariadb";
        };
        const candidates = profileRef.current.filter(matches);
        const current = tabsRef.current.find((tab) => tab.id === activeTabId);
        const currentId =
          current && current.kind === "query" ? current.connectionId : null;
        if (currentId && candidates.some((profile) => profile.id === currentId)) {
          connectionId = currentId;
        } else {
          const connected = candidates.find(
            (profile) => runtimesRef.current[profile.id]?.status === "connected",
          );
          connectionId = connected?.id ?? candidates[0]?.id ?? null;
        }
        if (!connectionId) {
          notify(
            "Connect to a matching SQL connection to open this shared query.",
            "error",
          );
          return;
        }
      }
      const profile = profileRef.current.find((item) => item.id === connectionId);
      if (!profile || profile.dialect === "mongodb") {
        notify("Saved queries are for SQL connections only.", "error");
        return;
      }
      const database = query.database ?? defaultDatabase(connectionId);
      if (!database) {
        notify("This connection has no database to query.", "error");
        return;
      }
      const schema = query.schema ?? defaultSchema(connectionId, database) ?? database;
      const tab = await openQueryTab(connectionId, database, schema, query.sql);
      if (!tab) return;
      updateTab(tab.id, (current) =>
        current.kind === "query"
          ? {
              ...current,
              title: query.name,
              savedQueryId: query.id,
              dirty: false,
            }
          : current,
      );
    },
    [
      activate,
      activeTabId,
      defaultDatabase,
      defaultSchema,
      notify,
      openQueryTab,
      updateTab,
    ],
  );

  const openTableData = useCallback(
    async (
      connectionId: string,
      database: string,
      schema: string,
      table: string,
      objectKind: "table" | "view" = "table",
    ) => {
      const runtime = await ensureConnected(connectionId);
      if (!runtime) return null;
      const existing = tabsRef.current.find(
        (tab): tab is TableDataDocTab =>
          tab.kind === "table-data" &&
          tab.connectionId === connectionId &&
          tab.database === database &&
          tab.schema === schema &&
          tab.table === table,
      );
      if (existing) {
        activate(existing.id);
        return existing;
      }
      const tab: TableDataDocTab = {
        id: newId("tab"),
        kind: "table-data",
        title: table,
        dirty: false,
        connectionId,
        database,
        schema,
        table,
        objectKind,
      };
      commitTabs([...tabsRef.current, tab]);
      activate(tab.id);
      return tab;
    },
    [activate, commitTabs, ensureConnected],
  );

  const openDesigner = useCallback(
    async (
      connectionId: string,
      database: string,
      schema: string,
      table: string | null,
    ) => {
      const runtime = await ensureConnected(connectionId);
      if (!runtime) return null;
      if (table) {
        const existing = tabsRef.current.find(
          (tab): tab is DesignerDocTab =>
            tab.kind === "designer" &&
            tab.connectionId === connectionId &&
            tab.database === database &&
            tab.schema === schema &&
            tab.table === table,
        );
        if (existing) {
          activate(existing.id);
          return existing;
        }
      }
      const tab: DesignerDocTab = {
        id: newId("tab"),
        kind: "designer",
        title: table ? `${table} — design` : "New table",
        dirty: false,
        connectionId,
        database,
        schema,
        table,
      };
      commitTabs([...tabsRef.current, tab]);
      activate(tab.id);
      return tab;
    },
    [activate, commitTabs, ensureConnected],
  );

  const openMongoCollection = useCallback(
    async (connectionId: string, database: string, collection: string) => {
      const runtime = await ensureConnected(connectionId);
      if (!runtime) return null;
      const existing = tabsRef.current.find(
        (tab): tab is MongoDocTab =>
          tab.kind === "mongo-collection" &&
          tab.connectionId === connectionId &&
          tab.database === database &&
          tab.collection === collection,
      );
      if (existing) {
        activate(existing.id);
        return existing;
      }
      const tab: MongoDocTab = {
        id: newId("tab"),
        kind: "mongo-collection",
        title: collection,
        dirty: false,
        connectionId,
        database,
        collection,
      };
      commitTabs([...tabsRef.current, tab]);
      activate(tab.id);
      return tab;
    },
    [activate, commitTabs, ensureConnected],
  );

  const openErDiagram = useCallback(
    async (connectionId: string, database: string, schema: string) => {
      const runtime = await ensureConnected(connectionId);
      if (!runtime) return null;
      const existing = tabsRef.current.find(
        (tab): tab is ErDocTab =>
          tab.kind === "er-diagram" &&
          tab.connectionId === connectionId &&
          tab.database === database &&
          tab.schema === schema,
      );
      if (existing) {
        activate(existing.id);
        return existing;
      }
      const tab: ErDocTab = {
        id: newId("tab"),
        kind: "er-diagram",
        title: `${schema} — relationships`,
        dirty: false,
        connectionId,
        database,
        schema,
        reload: 0,
      };
      commitTabs([...tabsRef.current, tab]);
      activate(tab.id);
      return tab;
    },
    [activate, commitTabs, ensureConnected],
  );

  /* --------------------------------------------------------------- prefs */

  const setSidebarWidth = useCallback((value: number) => {
    setSidebarWidthState(Math.min(460, Math.max(200, Math.round(value))));
  }, []);
  const setTerminalHeight = useCallback((value: number) => {
    setTerminalHeightState(Math.min(640, Math.max(140, Math.round(value))));
  }, []);
  const setTerminalOpen = useCallback((value: boolean | ((current: boolean) => boolean)) => {
    setTerminalOpenState(value);
  }, []);
  const requestTerminal = useCallback((profileId: string | null) => {
    terminalNonce.current += 1;
    setTerminalRequest({ profileId, nonce: terminalNonce.current });
    setTerminalOpenState(true);
  }, []);
  const setPageSize = useCallback((value: number) => {
    setPageSizeState(value);
  }, []);

  const prefsTimer = useRef<number | null>(null);
  useEffect(() => {
    if (prefsTimer.current !== null) window.clearTimeout(prefsTimer.current);
    prefsTimer.current = window.setTimeout(() => {
      savePrefs({ sidebarWidth, terminalHeight, pageSize, terminalOpen });
    }, 250);
    return () => {
      if (prefsTimer.current !== null) window.clearTimeout(prefsTimer.current);
    };
  }, [sidebarWidth, terminalHeight, pageSize, terminalOpen]);

  const profileById = useCallback(
    (id: string) => profiles.find((profile) => profile.id === id),
    [profiles],
  );

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === activeTabId) ?? null,
    [tabs, activeTabId],
  );

  const value = useMemo<AppStore>(
    () => ({
      profiles,
      profilesLoading,
      profilesError,
      refreshProfiles,
      savedQueries,
      refreshSavedQueries,
      saveSavedQuery,
      deleteSavedQuery,
      openSavedQuery,
      applyRename,
      runtimes,
      connect,
      disconnect,
      refreshNamespaces,
      loadNamespace,
      reloadNamespace,
      setDatabaseExpanded,
      setSchemaExpanded,
      setConnectionExpanded,
      tabs,
      activeTabId,
      activeTab,
      setActiveTabId,
      updateTab,
      setTabDirty,
      closeTab,
      openQueryTab,
      openTableData,
      openDesigner,
      openMongoCollection,
      openErDiagram,
      sidebarWidth,
      setSidebarWidth,
      terminalOpen,
      setTerminalOpen,
      terminalHeight,
      setTerminalHeight,
      terminalRequest,
      requestTerminal,
      pageSize,
      setPageSize,
      paletteOpen,
      setPaletteOpen,
      appInfo,
      profileById,
      defaultDatabase,
      defaultSchema,
    }),
    [
      profiles,
      profilesLoading,
      profilesError,
      refreshProfiles,
      savedQueries,
      refreshSavedQueries,
      saveSavedQuery,
      deleteSavedQuery,
      openSavedQuery,
      applyRename,
      runtimes,
      connect,
      disconnect,
      refreshNamespaces,
      loadNamespace,
      reloadNamespace,
      setDatabaseExpanded,
      setSchemaExpanded,
      setConnectionExpanded,
      tabs,
      activeTabId,
      activeTab,
      updateTab,
      setTabDirty,
      closeTab,
      openQueryTab,
      openTableData,
      openDesigner,
      openMongoCollection,
      openErDiagram,
      sidebarWidth,
      setSidebarWidth,
      terminalOpen,
      setTerminalOpen,
      terminalHeight,
      setTerminalHeight,
      terminalRequest,
      requestTerminal,
      pageSize,
      setPageSize,
      paletteOpen,
      appInfo,
      profileById,
      defaultDatabase,
      defaultSchema,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppStore {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used inside AppProvider");
  return context;
}
