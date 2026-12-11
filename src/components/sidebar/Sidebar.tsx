import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRightLeft,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleExclamationPoint,
  Copy,
  Database,
  DatabasePlus,
  Download,
  Eye,
  FilePlus,
  Folder,
  FolderOpen,
  GitCompare,
  Pencil,
  Plug,
  Plus,
  Network,
  RefreshCw,
  Search,
  SquareTerminal,
  Table2,
  Trash,
  Unplug,
  Upload,
  Users,
} from "lucide-react";
import { open, save } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import {
  backupDatabase,
  createDatabase as createSqlDatabase,
  deleteConnection,
  dropDatabase as dropSqlDatabase,
  mongoCreateCollection,
  mongoCreateDatabase,
  mongoDropCollection,
  mongoDropDatabase,
  mongoRenameCollection,
  dropTable,
  restoreDatabase,
  toIpcError,
  type ConnectionProfile,
  type DbObject,
} from "../../lib/ipc";
import { DIALECTS } from "../../lib/dialect";
import { copyText } from "../../lib/clipboard";
import { useApp, type ConnectionRuntime } from "../../state/app";
import { useToast } from "../ui/Toast";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { EmptyState, ErrorState, Spinner } from "../ui/Feedback";
import { ConnectionDialog } from "./ConnectionDialog";
import { ExportDialog } from "../transfer/ExportDialog";
import { ImportDialog } from "../transfer/ImportDialog";
import { TransferDialog } from "../transfer/TransferDialog";
import { CompareDialog } from "../compare/CompareDialog";
import { SchemaCompareDialog } from "../compare/SchemaCompareDialog";
import { JobsDialog } from "../ops/JobsDialog";
import { UsersDialog } from "../ops/UsersDialog";

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

interface TransferState {
  mode: "import" | "export";
  connectionId: string;
  database: string;
  table: string | null;
}

interface DropTarget {
  connectionId: string;
  database: string;
  name: string;
  kind: "table" | "collection";
  view?: boolean;
}

const GROUP_ORDER = ["table", "view", "collection"] as const;

function isSystemDatabase(name: string): boolean {
  return (
    name === "admin" ||
    name === "config" ||
    name === "local" ||
    name === "mysql" ||
    name === "sys" ||
    name === "information_schema" ||
    name === "performance_schema" ||
    name === "pg_catalog" ||
    name === "pg_toast"
  );
}

function databaseNameProblem(name: string): string | null {
  if (!name.trim()) return "Database name is required.";
  if (new TextEncoder().encode(name).length > 63) {
    return "Database names are limited to 63 bytes.";
  }
  const bad = name.match(/[/\\. "$*<>:|?\u0000]/);
  if (bad) {
    return bad[0] === " "
      ? "Database names cannot contain spaces."
      : `Database names cannot contain '${bad[0]}'.`;
  }
  return null;
}

function collectionNameProblem(database: string, name: string): string | null {
  if (!name.trim()) return "Collection name is required.";
  if (name.includes("\u0000")) return "Collection names cannot contain a null character.";
  if (name.includes("$") || name.startsWith("system.")) {
    return "Collection names cannot contain '$' or start with 'system.'.";
  }
  if (new TextEncoder().encode(database).length + 1 + new TextEncoder().encode(name).length > 255) {
    return "Collection name is too long for this database (255 bytes maximum).";
  }
  return null;
}

export function Sidebar() {
  const {
    profiles,
    profilesLoading,
    profilesError,
    refreshProfiles,
    runtimes,
    connect,
    disconnect,
    refreshNamespaces,
    loadNamespace,
    setNamespaceExpanded,
    setConnectionExpanded,
    openQueryTab,
    openTableData,
    openDesigner,
    openMongoCollection,
    openErDiagram,
    requestTerminal,
    sidebarWidth,
  } = useApp();
  const { notify } = useToast();

  const namespaceWord = (connectionId: string): "database" | "schema" =>
    runtimes[connectionId]?.profile.dialect === "postgres" ? "schema" : "database";

  const [filter, setFilter] = useState("");
  const [dialog, setDialog] = useState<{ profile: ConnectionProfile | null } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [deleteProfile, setDeleteProfile] = useState<ConnectionProfile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dropping, setDropping] = useState(false);
  const [dropDatabase, setDropDatabase] = useState<{
    connectionId: string;
    database: string;
  } | null>(null);
  const [droppingDatabase, setDroppingDatabase] = useState(false);
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const [transferTable, setTransferTable] = useState<{
    connectionId: string;
    database: string;
    table: string;
  } | null>(null);
  const [createCollection, setCreateCollection] = useState<{
    connectionId: string;
    database: string;
  } | null>(null);
  const [newCollectionName, setNewCollectionName] = useState("");
  const [newCollectionError, setNewCollectionError] = useState<string | null>(null);
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [createDatabase, setCreateDatabase] = useState<{
    connectionId: string;
  } | null>(null);
  const [newDatabaseName, setNewDatabaseName] = useState("");
  const [newDatabaseCollection, setNewDatabaseCollection] = useState("collection");
  const [createDatabaseError, setCreateDatabaseError] = useState<string | null>(null);
  const [creatingDatabase, setCreatingDatabase] = useState(false);
  const [renameCollection, setRenameCollection] = useState<{
    connectionId: string;
    database: string;
    collection: string;
  } | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [compare, setCompare] = useState<{
    connectionId: string;
    database: string;
    table: string;
  } | null>(null);
  const [schemaCompare, setSchemaCompare] = useState<{
    connectionId: string;
    database: string;
  } | null>(null);
  const [jobs, setJobs] = useState<{ connectionId: string; database: string } | null>(null);
  const [users, setUsers] = useState<{ connectionId: string; database: string } | null>(null);
  const [restore, setRestore] = useState<{
    connectionId: string;
    database: string;
    path: string;
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [groupState, setGroupState] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        if (document.querySelector(".dialog-backdrop, .palette-backdrop, .context-menu")) return;
        if (document.activeElement?.closest(".sidebar")) return;
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const isMatch = useCallback(
    (value: string) => {
      const query = filter.trim().toLowerCase();
      return query.length === 0 || value.toLowerCase().includes(query);
    },
    [filter],
  );

  const copy = async (text: string, label = "Name") => {
    try {
      await copyText(text);
      notify(`${label} copied.`, "success");
    } catch (error) {
      notify("Copy failed.", "error", toIpcError(error).message);
    }
  };

  const openNewDatabase = (connectionId: string) => {
    setNewDatabaseName("");
    setNewDatabaseCollection("collection");
    setCreateDatabase({ connectionId });
  };

  const openMenu = (event: React.MouseEvent, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  const openMenuFromKey = (event: React.KeyboardEvent, items: MenuItem[]) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({ x: rect.left + 24, y: rect.bottom, items });
  };

  const connectionItems = (runtime: ConnectionRuntime): MenuItem[] => {
    const connected = runtime.status === "connected";
    return [
      {
        label: connected ? "Disconnect" : "Connect",
        icon: connected ? <Unplug size={13} /> : <Plug size={13} />,
        onSelect: () => void (connected ? disconnect(runtime.profile.id) : connect(runtime.profile.id)),
      },
      ...(connected
        ? [
            {
              label: "Refresh namespaces",
              icon: <RefreshCw size={13} />,
              onSelect: () => void refreshNamespaces(runtime.profile.id),
            },
            {
              label: `New ${namespaceWord(runtime.profile.id)}…`,
              icon: <DatabasePlus size={13} />,
              disabled: runtime.profile.readOnly,
              hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
              title: runtime.profile.readOnly ? "Read-only connection" : undefined,
              onSelect: () => openNewDatabase(runtime.profile.id),
            },
          ]
        : []),
      {
        label: "New query",
        icon: <FilePlus size={13} />,
        disabled:
          runtime.status === "connecting" || runtime.profile.dialect === "mongodb",
        onSelect: () => {
          const db =
            runtime.info?.databases[0] ??
            runtime.profile.database ??
            (runtime.profile.dialect === "postgres" ? "public" : null);
          void openQueryTab(runtime.profile.id, db, "");
        },
      },
      {
        label: "Terminal for this connection",
        icon: <SquareTerminal size={13} />,
        onSelect: () => requestTerminal(runtime.profile.id),
      },
      ...(runtime.profile.dialect !== "mongodb"
        ? [
            {
              label: "Scheduled jobs…",
              icon: <CalendarClock size={13} />,
              onSelect: () =>
                setJobs({
                  connectionId: runtime.profile.id,
                  database: runtime.info?.databases[0] ?? "",
                }),
            },
            {
              label: "Users & roles…",
              icon: <Users size={13} />,
              onSelect: () =>
                setUsers({
                  connectionId: runtime.profile.id,
                  database: runtime.info?.databases[0] ?? "",
                }),
            },
          ]
        : []),
      { label: "", separator: true },
      {
        label: "Edit connection",
        icon: <Pencil size={13} />,
        onSelect: () => setDialog({ profile: runtime.profile }),
      },
      {
        label: "Delete connection",
        icon: <Trash size={13} />,
        danger: true,
        onSelect: () => setDeleteProfile(runtime.profile),
      },
    ];
  };

  const namespaceItems = (
    runtime: ConnectionRuntime,
    database: string,
  ): MenuItem[] => {
    const mongo = runtime.profile.dialect === "mongodb";
    return [
      {
        label: "New query",
        icon: <FilePlus size={13} />,
        disabled: mongo,
        onSelect: () => void openQueryTab(runtime.profile.id, database, ""),
      },
      mongo
        ? {
            label: "New collection",
            icon: <DatabasePlus size={13} />,
            disabled: runtime.profile.readOnly,
            hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
            title: runtime.profile.readOnly ? "Read-only connection" : undefined,
            onSelect: () => {
              setNewCollectionName("");
              setNewCollectionError(null);
              setCreateCollection({
                connectionId: runtime.profile.id,
                database,
              });
            },
          }
        : {
            label: "New table",
            icon: <DatabasePlus size={13} />,
            disabled: runtime.profile.readOnly,
            onSelect: () => void openDesigner(runtime.profile.id, database, null),
          },
      {
        label: "Import data…",
        icon: <Upload size={13} />,
        disabled: mongo || runtime.profile.readOnly,
        onSelect: () =>
          setTransfer({
            mode: "import",
            connectionId: runtime.profile.id,
            database,
            table: null,
          }),
      },
      ...(!mongo
        ? [
            {
              label: "Compare schema…",
              icon: <GitCompare size={13} />,
              onSelect: () =>
                setSchemaCompare({ connectionId: runtime.profile.id, database }),
            },
            {
              label: "Show relationships",
              icon: <Network size={13} />,
              onSelect: () => void openErDiagram(runtime.profile.id, database),
            },
            {
              label: "Backup database…",
              icon: <Download size={13} />,
              onSelect: () => void runBackup(runtime.profile.id, database),
            },
            {
              label: "Restore database…",
              icon: <Upload size={13} />,
              disabled: runtime.profile.readOnly,
              hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
              onSelect: () => void chooseRestore(runtime.profile.id, database),
            },
          ]
        : []),
      {
        label: "Refresh",
        icon: <RefreshCw size={13} />,
        onSelect: () => void loadNamespace(runtime.profile.id, database, true),
      },
      { label: "", separator: true },
      {
        label: `Drop ${namespaceWord(runtime.profile.id)}…`,
        icon: <Trash size={13} />,
        danger: true,
        disabled: runtime.profile.readOnly || isSystemDatabase(database),
        hint: isSystemDatabase(database)
          ? "System database"
          : runtime.profile.readOnly
            ? "Read-only connection"
            : undefined,
        title: isSystemDatabase(database)
          ? "System database — cannot be dropped from this client"
          : runtime.profile.readOnly
            ? "Read-only connection"
            : undefined,
        onSelect: () =>
          setDropDatabase({
            connectionId: runtime.profile.id,
            database,
          }),
      },
      {
        label: `Copy ${runtime.info?.namespaceLabel ?? "database"} name`,
        icon: <Copy size={13} />,
        onSelect: () => void copy(database),
      },
    ];
  };

  const objectItems = (
    runtime: ConnectionRuntime,
    database: string,
    object: DbObject,
  ): MenuItem[] => {
    const mongo = object.kind === "collection";
    const isView = object.kind === "view" || object.detail === "view";
    const isTimeSeries = object.detail === "time series";
    return [
      {
        label: mongo ? "Open documents" : "Open data",
        icon: <Table2 size={13} />,
        onSelect: () =>
          void (mongo
            ? openMongoCollection(runtime.profile.id, database, object.name)
            : openTableData(
                runtime.profile.id,
                database,
                object.name,
                object.kind === "view" ? "view" : "table",
              )),
      },
      ...(!mongo
        ? [
            {
              label: "Design table",
              icon: <Pencil size={13} />,
              disabled: object.kind === "view",
              onSelect: () => void openDesigner(runtime.profile.id, database, object.name),
            },
            {
              label: "Compare data…",
              icon: <ArrowRightLeft size={13} />,
              disabled: object.kind === "view",
              onSelect: () =>
                setCompare({
                  connectionId: runtime.profile.id,
                  database,
                  table: object.name,
                }),
            },
          ]
        : []),
      {
        label: "New query",
        icon: <FilePlus size={13} />,
        disabled: mongo,
        onSelect: () => void openQueryTab(runtime.profile.id, database, ""),
      },
      {
        label: "Copy name",
        icon: <Copy size={13} />,
        onSelect: () => void copy(object.name),
      },
      ...(!mongo
        ? [
            {
              label: "Import data…",
              icon: <Upload size={13} />,
              disabled: object.kind === "view" || runtime.profile.readOnly,
              onSelect: () =>
                setTransfer({
                  mode: "import" as const,
                  connectionId: runtime.profile.id,
                  database,
                  table: object.name,
                }),
            },
            {
              label: "Export data…",
              icon: <Download size={13} />,
              onSelect: () =>
                setTransfer({
                  mode: "export" as const,
                  connectionId: runtime.profile.id,
                  database,
                  table: object.name,
                }),
            },
            {
              label: "Transfer data…",
              icon: <ArrowRightLeft size={13} />,
              onSelect: () =>
                setTransferTable({
                  connectionId: runtime.profile.id,
                  database,
                  table: object.name,
                }),
            },
          ]
        : []),
      ...(mongo && !isView && !isTimeSeries
        ? [
            {
              label: "Rename collection…",
              icon: <Pencil size={13} />,
              disabled: runtime.profile.readOnly,
              hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
              title: runtime.profile.readOnly ? "Read-only connection" : undefined,
              onSelect: () => {
                setRenameTo(object.name);
                setRenameError(null);
                setRenameCollection({
                  connectionId: runtime.profile.id,
                  database,
                  collection: object.name,
                });
              },
            },
          ]
        : []),
      { label: "", separator: true },
      {
        label: mongo ? (isView ? "Drop view" : "Drop collection") : "Drop table",
        icon: <Trash size={13} />,
        danger: true,
        disabled: (!mongo && object.kind === "view") || runtime.profile.readOnly,
        hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
        title: runtime.profile.readOnly ? "Read-only connection" : undefined,
        onSelect: () =>
          setDropTarget({
            connectionId: runtime.profile.id,
            database,
            name: object.name,
            kind: mongo ? "collection" : "table",
            view: mongo && isView,
          }),
      },
    ];
  };

  const runDrop = async () => {
    if (!dropTarget || dropping) return;
    setDropping(true);
    try {
      if (dropTarget.kind === "collection") {
        await mongoDropCollection(
          dropTarget.connectionId,
          dropTarget.database,
          dropTarget.name,
        );
      } else {
        await dropTable(dropTarget.connectionId, dropTarget.database, dropTarget.name);
      }
      notify(`Dropped ${dropTarget.name}.`, "success");
      setDropTarget(null);
      await loadNamespace(dropTarget.connectionId, dropTarget.database, true);
      if (dropTarget.kind === "collection") {
        // The last collection removing its database must also remove the node.
        await refreshNamespaces(dropTarget.connectionId);
      }
    } catch (error) {
      const ipcError = toIpcError(error);
      if (ipcError.code === "not_found") {
        notify(ipcError.message, "error");
        setDropTarget(null);
        await refreshNamespaces(dropTarget.connectionId);
      } else {
        notify("Drop failed.", "error", ipcError.message);
      }
    } finally {
      setDropping(false);
    }
  };

  const runDropDatabase = async () => {
    if (!dropDatabase || droppingDatabase) return;
    setDroppingDatabase(true);
    try {
      const mongo =
        runtimes[dropDatabase.connectionId]?.profile.dialect === "mongodb";
      if (mongo) {
        await mongoDropDatabase(dropDatabase.connectionId, dropDatabase.database);
      } else {
        await dropSqlDatabase(dropDatabase.connectionId, dropDatabase.database);
      }
      notify(
        `Dropped ${namespaceWord(dropDatabase.connectionId)} ${dropDatabase.database}.`,
        "success",
      );
      setDropDatabase(null);
      await refreshNamespaces(dropDatabase.connectionId);
    } catch (error) {
      const ipcError = toIpcError(error);
      if (ipcError.code === "not_found") {
        notify(ipcError.message, "error");
        setDropDatabase(null);
        await refreshNamespaces(dropDatabase.connectionId);
      } else {
        notify("Could not drop the database.", "error", ipcError.message);
      }
    } finally {
      setDroppingDatabase(false);
    }
  };

  const runDeleteConnection = async () => {
    if (!deleteProfile) return;
    setDeleting(true);
    try {
      await deleteConnection(deleteProfile.id);
      await refreshProfiles();
      notify(`Deleted ${deleteProfile.name}.`, "success");
      setDeleteProfile(null);
    } catch (error) {
      notify("Could not delete the connection.", "error", toIpcError(error).message);
    } finally {
      setDeleting(false);
    }
  };

  const runBackup = async (connectionId: string, database: string) => {
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const path = await save({
        defaultPath: `${database}-${stamp}.sql`,
        filters: [{ name: "SQL dump", extensions: ["sql"] }],
      });
      if (!path) return;
      const result = await backupDatabase({
        connectionId,
        database,
        path,
        includeSchema: true,
        includeData: true,
      });
      notify(
        `Backup written: ${result.tables} table(s), ${result.rows} row(s).`,
        "success",
        result.warnings.length > 0 ? result.warnings.join(" ") : undefined,
      );
    } catch (error) {
      notify("Backup failed.", "error", toIpcError(error).message);
    }
  };

  const chooseRestore = async (connectionId: string, database: string) => {
    try {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "SQL dump", extensions: ["sql"] }],
      });
      if (typeof path === "string") setRestore({ connectionId, database, path });
    } catch (error) {
      notify("Could not open the file picker.", "error", String(error));
    }
  };

  const runRestore = async () => {
    if (!restore || restoring) return;
    setRestoring(true);
    try {
      const result = await restoreDatabase({
        connectionId: restore.connectionId,
        database: restore.database,
        path: restore.path,
      });
      notify(
        result.errors.length === 0
          ? `Restored ${result.statements} statement(s).`
          : `Restored ${result.statements} statement(s) before an error.`,
        result.errors.length === 0 ? "success" : "error",
        result.errors[0],
      );
      setRestore(null);
      await loadNamespace(restore.connectionId, restore.database, true);
    } catch (error) {
      notify("Restore failed.", "error", toIpcError(error).message);
      setRestore(null);
    } finally {
      setRestoring(false);
    }
  };

  const runCreateCollection = async () => {
    if (!createCollection || creatingCollection) return;
    const name = newCollectionName.trim();
    const problem = collectionNameProblem(createCollection.database, name);
    if (problem) {
      setNewCollectionError(problem);
      return;
    }
    setCreatingCollection(true);
    try {
      await mongoCreateCollection(
        createCollection.connectionId,
        createCollection.database,
        name,
      );
      notify(`Created ${name}.`, "success");
      setCreateCollection(null);
      await loadNamespace(createCollection.connectionId, createCollection.database, true);
    } catch (error) {
      setNewCollectionError(toIpcError(error).message);
    } finally {
      setCreatingCollection(false);
    }
  };

  const runCreateDatabase = async () => {
    if (!createDatabase || creatingDatabase) return;
    const database = newDatabaseName.trim();
    const mongo =
      runtimes[createDatabase.connectionId]?.profile.dialect === "mongodb";
    const problem =
      databaseNameProblem(database) ??
      (mongo ? collectionNameProblem(database, newDatabaseCollection.trim()) : null);
    if (problem) {
      setCreateDatabaseError(problem);
      return;
    }
    const existing = runtimes[createDatabase.connectionId]?.info?.databases ?? [];
    if (existing.includes(database)) {
      setCreateDatabaseError(`Database ${database} already exists.`);
      return;
    }
    setCreatingDatabase(true);
    try {
      if (mongo) {
        // MongoDB has no create-database command: the database exists once its
        // first collection does, so create both in one step.
        await mongoCreateDatabase(
          createDatabase.connectionId,
          database,
          newDatabaseCollection.trim(),
        );
      } else {
        await createSqlDatabase(createDatabase.connectionId, database);
      }
      setCreateDatabase(null);
      notify(
        `Created ${namespaceWord(createDatabase.connectionId)} ${database}.`,
        "success",
      );
      setConnectionExpanded(createDatabase.connectionId, true);
      await refreshNamespaces(createDatabase.connectionId);
      await loadNamespace(createDatabase.connectionId, database, true);
      setNamespaceExpanded(createDatabase.connectionId, database, true);
    } catch (error) {
      setCreateDatabaseError(toIpcError(error).message);
    } finally {
      setCreatingDatabase(false);
    }
  };

  const runRenameCollection = async () => {
    if (!renameCollection || renaming) return;
    const target = renameTo.trim();
    if (target === renameCollection.collection) {
      setRenameError("Enter a different name.");
      return;
    }
    const problem = collectionNameProblem(renameCollection.database, target);
    if (problem) {
      setRenameError(problem);
      return;
    }
    setRenaming(true);
    try {
      await mongoRenameCollection(
        renameCollection.connectionId,
        renameCollection.database,
        renameCollection.collection,
        target,
      );
      notify(`Renamed ${renameCollection.collection} to ${target}.`, "success");
      setRenameCollection(null);
      await loadNamespace(renameCollection.connectionId, renameCollection.database, true);
    } catch (error) {
      setRenameError(toIpcError(error).message);
    } finally {
      setRenaming(false);
    }
  };

  const dropNamespace = dropTarget
    ? runtimes[dropTarget.connectionId]?.namespaces.find(
        (namespace) => namespace.name === dropTarget.database,
      )
    : undefined;
  const dropRemainingObjects = dropNamespace?.loaded
    ? dropNamespace.objects.filter((object) => object.name !== dropTarget?.name).length
    : null;
  const dropIsLastCollection =
    !!dropTarget &&
    dropTarget.kind === "collection" &&
    !dropTarget.view &&
    dropRemainingObjects === 0;

  const visibleProfiles = useMemo(() => {    if (!filter.trim()) return profiles;
    return profiles.filter((profile) => {
      if (isMatch(profile.name)) return true;
      const runtime = runtimes[profile.id];
      if (!runtime) return false;
      return runtime.namespaces.some(
        (namespace) =>
          isMatch(namespace.name) || namespace.objects.some((object) => isMatch(object.name)),
      );
    });
  }, [profiles, filter, isMatch, runtimes]);

  const createDatabaseWord = createDatabase
    ? namespaceWord(createDatabase.connectionId)
    : "database";
  const createDatabaseMongo = createDatabase
    ? runtimes[createDatabase.connectionId]?.profile.dialect === "mongodb"
    : false;

  return (
    <>
      <aside className="sidebar" style={{ width: sidebarWidth }} aria-label="Connections and objects">
        <div className="sidebar-head">
          <div className="sidebar-title-row">
            <span className="sidebar-title">Connections</span>
            <span className="count-pill">{profiles.length}</span>
            <span className="spacer" />
            <button
              type="button"
              className="icon-button"
              aria-label="New connection"
              title="New connection"
              onClick={() => setDialog({ profile: null })}
            >
              <Plus size={15} />
            </button>
          </div>
          <div className="sidebar-filter">
            <Search size={13} aria-hidden="true" />
            <input
              ref={searchRef}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter connections and objects"
              aria-label="Filter connections and objects"
              spellCheck={false}
            />
            {filter ? (
              <button
                type="button"
                className="icon-button icon-button-xs"
                aria-label="Clear filter"
                onClick={() => setFilter("")}
              >
                ×
              </button>
            ) : (
              <kbd className="kbd">⌘F</kbd>
            )}
          </div>
        </div>

        <div className="sidebar-scroll" role="tree" aria-label="Connection tree">
          {profilesLoading && profiles.length === 0 ? (
            <div className="tree-skeletons" aria-hidden="true">
              {[0, 1, 2].map((index) => (
                <div key={index} className="tree-skeleton" />
              ))}
            </div>
          ) : null}

          {profilesError ? (
            <ErrorState error={profilesError} onRetry={() => void refreshProfiles()} compact />
          ) : null}

          {!profilesLoading && !profilesError && profiles.length === 0 ? (
            <EmptyState
              compact
              icon={<Database size={22} />}
              title="No connections yet"
              message="Add a MySQL, MariaDB, PostgreSQL or MongoDB profile."
              action={
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setDialog({ profile: null })}
                >
                  New connection
                </button>
              }
            />
          ) : null}

          {visibleProfiles.map((profile) => {
            const runtime = runtimes[profile.id];
            if (!runtime) return null;
            const connected = runtime.status === "connected";
            const showChildren = connected && (filter.trim() ? true : runtime.expanded);
            const meta = DIALECTS[profile.dialect];
            return (
              <div key={profile.id} className="tree-conn">
                <div
                  className={clsx(
                    "tree-row",
                    "tree-conn-row",
                    selected === `conn:${profile.id}` && "tree-row-selected",
                  )}
                  role="treeitem"
                  aria-expanded={showChildren}
                  aria-level={1}
                  tabIndex={0}
                  title={`${profile.name} · ${meta.label} · ${profile.host}:${profile.port}`}
                  onClick={() => setSelected(`conn:${profile.id}`)}
                  onDoubleClick={() => {
                    if (!connected) void connect(profile.id);
                    else setConnectionExpanded(profile.id, !runtime.expanded);
                  }}
                  onContextMenu={(event) => openMenu(event, connectionItems(runtime))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (!connected) void connect(profile.id);
                      else setConnectionExpanded(profile.id, !runtime.expanded);
                    }
                    if (event.key === "ArrowRight" && connected) {
                      event.preventDefault();
                      setConnectionExpanded(profile.id, true);
                    }
                    if (event.key === "ArrowLeft") {
                      event.preventDefault();
                      setConnectionExpanded(profile.id, false);
                    }
                    openMenuFromKey(event, connectionItems(runtime));
                  }}
                >
                  <button
                    type="button"
                    className="tree-twist"
                    aria-label={runtime.expanded ? "Collapse connection" : "Expand connection"}
                    tabIndex={-1}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!connected) void connect(profile.id);
                      else setConnectionExpanded(profile.id, !runtime.expanded);
                    }}
                  >
                    {connected ? (
                      showChildren ? (
                        <ChevronDown size={13} />
                      ) : (
                        <ChevronRight size={13} />
                      )
                    ) : (
                      <span className="twist-placeholder" />
                    )}
                  </button>
                  <span
                    className="dialect-badge"
                    style={{
                      color: meta.color,
                      borderColor: `${meta.color}55`,
                      background: `${meta.color}18`,
                    }}
                    aria-label={meta.label}
                  >
                    {meta.short}
                  </span>
                  <span
                    className="conn-color"
                    style={{ background: profile.color ?? "transparent" }}
                    aria-hidden="true"
                  />
                  <span className="tree-name">{profile.name}</span>
                  {profile.readOnly ? (
                    <span className="mini-badge" title="Read-only profile">
                      RO
                    </span>
                  ) : null}
                  {profile.connectionString
                    ?.toLowerCase()
                    .startsWith("mongodb+srv://") ? (
                    <span className="mini-badge" title="MongoDB SRV connection">
                      SRV
                    </span>
                  ) : null}
                  <span className="conn-indicator">
                    {runtime.status === "connecting" ? (
                      <Spinner size={12} />
                    ) : connected ? (
                      <Plug size={12} className="text-ok" aria-label="Connected" />
                    ) : runtime.status === "error" ? (
                      <CircleExclamationPoint
                        size={12}
                        className="text-danger"
                        aria-label="Connection failed"
                      />
                    ) : (
                      <Unplug size={12} aria-label="Not connected" />
                    )}
                  </span>
                </div>

                {runtime.status === "error" && runtime.error ? (
                  <div className="tree-error" role="alert">
                    <span className="tree-error-text">
                      <strong>{runtime.error.code}</strong> {runtime.error.message}
                    </span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => void connect(profile.id)}
                    >
                      Retry
                    </button>
                  </div>
                ) : null}

                {showChildren ? (
                  <div
                    role="group"
                    aria-label={`${profile.name} ${
                      runtime.info?.namespaceLabel ?? "database"
                    }s`}
                  >
                    <div className="tree-section-head">
                      <span className="tree-section-label">
                        {runtime.info?.namespaceLabel === "schema" ? "SCHEMAS" : "DATABASES"}
                      </span>
                      <button
                        type="button"
                        className="icon-button icon-button-xs"
                        aria-label={`New ${namespaceWord(runtime.profile.id)}`}
                        title={
                          runtime.profile.readOnly
                            ? "Read-only connection"
                            : `New ${namespaceWord(runtime.profile.id)}`
                        }
                        disabled={runtime.profile.readOnly}
                        onClick={() => openNewDatabase(runtime.profile.id)}
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                    {runtime.namespaces.length === 0 ? (
                      <div className="tree-hint">
                        {runtime.info
                          ? `No ${runtime.info.namespaceLabel}s visible to this account.`
                          : "Connected, loading namespaces…"}
                      </div>
                    ) : null}
                    {runtime.namespaces.map((namespace) => {
                      const namespaceMatch = isMatch(namespace.name);
                      const filteredObjects = filter.trim()
                        ? namespace.objects.filter((object) => isMatch(object.name))
                        : namespace.objects;
                      const hasObjectMatch = namespace.objects.some((object) =>
                        isMatch(object.name),
                      );
                      const showNamespace =
                        filter.trim().length > 0 ? namespaceMatch || hasObjectMatch : true;
                      if (!showNamespace) return null;
                      const nsOpen = filter.trim()
                        ? namespaceMatch || hasObjectMatch
                        : namespace.expanded;
                      return (
                        <div key={namespace.name} className="tree-ns">
                          <div
                            className={clsx(
                              "tree-row",
                              "tree-ns-row",
                              selected === `ns:${profile.id}:${namespace.name}` &&
                                "tree-row-selected",
                            )}
                            role="treeitem"
                            aria-expanded={nsOpen}
                            aria-level={2}
                            title={`${runtime.info?.namespaceLabel ?? "database"}: ${namespace.name}`}
                            tabIndex={0}
                            onClick={() => setSelected(`ns:${profile.id}:${namespace.name}`)}
                            onDoubleClick={() =>
                              setNamespaceExpanded(profile.id, namespace.name, !namespace.expanded)
                            }
                            onContextMenu={(event) =>
                              openMenu(event, namespaceItems(runtime, namespace.name))
                            }
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                setNamespaceExpanded(
                                  profile.id,
                                  namespace.name,
                                  !namespace.expanded,
                                );
                              }
                              openMenuFromKey(event, namespaceItems(runtime, namespace.name));
                            }}
                          >
                            <button
                              type="button"
                              className="tree-twist"
                              aria-label={
                                namespace.expanded
                                  ? `Collapse ${namespace.name}`
                                  : `Expand ${namespace.name}`
                              }
                              tabIndex={-1}
                              onClick={(event) => {
                                event.stopPropagation();
                                setNamespaceExpanded(
                                  profile.id,
                                  namespace.name,
                                  !namespace.expanded,
                                );
                              }}
                            >
                              {nsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            </button>
                            {nsOpen ? (
                              <FolderOpen size={13} className="tree-icon-ns" />
                            ) : (
                              <Folder size={13} className="tree-icon-ns" />
                            )}
                            <span className="tree-name">{namespace.name}</span>
                            {namespace.loaded ? (
                              <span className="tree-count">{namespace.objects.length}</span>
                            ) : null}
                            {namespace.loading ? <Spinner size={11} /> : null}
                          </div>

                          {nsOpen ? (
                            <div role="group" aria-label={`${namespace.name} objects`}>
                              {namespace.error ? (
                                <ErrorState
                                  compact
                                  error={namespace.error}
                                  onRetry={() =>
                                    void loadNamespace(profile.id, namespace.name, true)
                                  }
                                />
                              ) : null}
                              {!namespace.loaded && namespace.loading ? (
                                <div className="tree-hint">Loading objects…</div>
                              ) : null}
                              {!namespace.loaded &&
                              !namespace.loading &&
                              !namespace.error ? (
                                <div className="tree-hint">
                                  Objects not loaded. Expand the namespace to load them.
                                </div>
                              ) : null}
                              {namespace.loaded && namespace.objects.length === 0 ? (
                                <div className="tree-hint">
                                  {meta.mongo ? (
                                    <>
                                      No collections yet.{" "}
                                      {!profile.readOnly ? (
                                        <button
                                          type="button"
                                          className="link-button"
                                          onClick={() => {
                                            setNewCollectionName("");
                                            setNewCollectionError(null);
                                            setCreateCollection({
                                              connectionId: profile.id,
                                              database: namespace.name,
                                            });
                                          }}
                                        >
                                          New collection
                                        </button>
                                      ) : null}
                                    </>
                                  ) : (
                                    "No tables or views."
                                  )}
                                </div>
                              ) : null}
                              {GROUP_ORDER.map((kind) => {
                                if (kind === "collection" && !meta.mongo) return null;
                                if (kind === "view" && meta.mongo) return null;
                                const items =
                                  kind === "collection"
                                    ? filteredObjects.filter(
                                        (object) => object.kind === "collection",
                                      )
                                    : filteredObjects.filter((object) => object.kind === kind);
                                if (items.length === 0) return null;
                                const groupKey = `${profile.id}:${namespace.name}:${kind}`;
                                const open = groupState[groupKey] ?? true;
                                const label =
                                  kind === "table"
                                    ? meta.groups.table
                                    : kind === "view"
                                      ? (meta.groups.view ?? "Views")
                                      : "Collections";
                                return (
                                  <div key={kind} className="tree-group">
                                    <button
                                      type="button"
                                      className="tree-group-head"
                                      aria-expanded={open}
                                      onClick={() =>
                                        setGroupState((current) => ({
                                          ...current,
                                          [groupKey]: !open,
                                        }))
                                      }
                                    >
                                      {open ? (
                                        <ChevronDown size={11} />
                                      ) : (
                                        <ChevronRight size={11} />
                                      )}
                                      <span>{label}</span>
                                      <span className="tree-count">{items.length}</span>
                                    </button>
                                    {open ? (
                                      <div role="group" aria-label={label}>
                                        {items.map((object) => {
                                          const rowKey = `obj:${profile.id}:${namespace.name}:${object.kind}:${object.name}`;
                                          const Icon =
                                            object.kind === "view"
                                              ? Eye
                                              : object.kind === "collection"
                                                ? FolderOpen
                                                : Table2;
                                          return (
                                            <div
                                              key={object.name}
                                              className={clsx(
                                                "tree-row",
                                                "tree-obj-row",
                                                selected === rowKey && "tree-row-selected",
                                              )}
                                              role="treeitem"
                                              aria-level={3}
                                              tabIndex={0}
                                              title={object.comment ?? object.detail ?? object.name}
                                              onClick={() => setSelected(rowKey)}
                                              onDoubleClick={() =>
                                                void (object.kind === "collection"
                                                  ? openMongoCollection(
                                                      profile.id,
                                                      namespace.name,
                                                      object.name,
                                                    )
                                                  : openTableData(
                                                      profile.id,
                                                      namespace.name,
                                                      object.name,
                                                      object.kind === "view" ? "view" : "table",
                                                    ))
                                              }
                                              onContextMenu={(event) =>
                                                openMenu(
                                                  event,
                                                  objectItems(runtime, namespace.name, object),
                                                )
                                              }
                                              onKeyDown={(event) => {
                                                if (event.key === "Enter") {
                                                  event.preventDefault();
                                                  void (object.kind === "collection"
                                                    ? openMongoCollection(
                                                        profile.id,
                                                        namespace.name,
                                                        object.name,
                                                      )
                                                    : openTableData(
                                                        profile.id,
                                                        namespace.name,
                                                        object.name,
                                                        object.kind === "view"
                                                          ? "view"
                                                          : "table",
                                                      ));
                                                }
                                                openMenuFromKey(
                                                  event,
                                                  objectItems(runtime, namespace.name, object),
                                                );
                                              }}
                                            >
                                              <span className="tree-twist" aria-hidden="true" />
                                              <Icon
                                                size={12}
                                                className={
                                                  object.kind === "view"
                                                    ? "tree-icon-view"
                                                    : "tree-icon-obj"
                                                }
                                              />
                                              <span className="tree-name">{object.name}</span>
                                              {object.detail ? (
                                                <span className="tree-detail">
                                                  {object.detail}
                                                </span>
                                              ) : null}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}

          {filter.trim() && visibleProfiles.length === 0 && profiles.length > 0 ? (
            <EmptyState compact title="No matches" message={`Nothing matches “${filter}”.`} />
          ) : null}
        </div>

        <div className="sidebar-foot">
          <span className="sidebar-foot-text">
            {profiles.filter((profile) => runtimes[profile.id]?.status === "connected").length}{" "}
            connected
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => void refreshProfiles()}
            disabled={profilesLoading}
          >
            <RefreshCw size={11} /> Refresh
          </button>
        </div>
      </aside>

      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onClose={() => setMenu(null)}
          label="Connection actions"
        />
      ) : null}

      {dialog ? (
        <ConnectionDialog
          profile={dialog.profile}
          onClose={() => setDialog(null)}
        />
      ) : null}

      {deleteProfile ? (
        <ConfirmDialog
          title={`Delete “${deleteProfile.name}”?`}
          tone="danger"
          confirmLabel="Delete connection"
          busy={deleting}
          message={
            <>
              The saved profile and its keychain password are removed. Open tabs for it stay open
              but lose their connection. No database data is touched.
            </>
          }
          requireText={deleteProfile.name}
          requireHint={
            <>
              Type <strong>{deleteProfile.name}</strong> to confirm
            </>
          }
          onConfirm={() => void runDeleteConnection()}
          onClose={() => setDeleteProfile(null)}
        />
      ) : null}

      {dropTarget ? (
        <ConfirmDialog
          title={`Drop ${
            dropTarget.view
              ? "view"
              : dropTarget.kind === "collection"
                ? "collection"
                : "table"
          } “${dropTarget.name}”?`}
          tone="danger"
          confirmLabel={
            dropTarget.view
              ? "Drop view permanently"
              : dropTarget.kind === "collection"
                ? "Drop collection permanently"
                : "Drop table permanently"
          }
          busy={dropping}
          message={
            dropTarget.view ? (
              <>
                The view definition is deleted. Data in the underlying collections is not changed.
                There is no undo.
              </>
            ) : dropTarget.kind === "collection" ? (
              <>
                Every document and index in <strong>{dropTarget.name}</strong> is deleted.
                {dropIsLastCollection ? (
                  <>
                    {" "}
                    This is the last collection in <strong>{dropTarget.database}</strong>; the
                    database will disappear from the tree.
                  </>
                ) : null}{" "}
                There is no undo.
              </>
            ) : (
              <>
                Rows and schema are deleted from{" "}
                <strong>
                  {dropTarget.database}.{dropTarget.name}
                </strong>
                . There is no undo.
              </>
            )
          }
          requireText={dropTarget.name}
          onConfirm={() => void runDrop()}
          onClose={() => setDropTarget(null)}
        />
      ) : null}

      {dropDatabase ? (
        <ConfirmDialog
          title={`Drop ${namespaceWord(dropDatabase.connectionId)} “${dropDatabase.database}”?`}
          tone="danger"
          confirmLabel={`Drop ${namespaceWord(dropDatabase.connectionId)} permanently`}
          busy={droppingDatabase}
          message={
            runtimes[dropDatabase.connectionId]?.profile.dialect === "mongodb" ? (
              <>
                Every collection, view, document and index in{" "}
                <strong>{dropDatabase.database}</strong> is deleted. Tabs open on it will fail.
                There is no undo.
              </>
            ) : (
              <>
                Every table, view, row and function in{" "}
                <strong>{dropDatabase.database}</strong> is deleted. Tabs open on it will fail.
                There is no undo.
              </>
            )
          }
          requireText={dropDatabase.database}
          requireHint={
            <>
              Type <strong>{dropDatabase.database}</strong> to confirm
            </>
          }
          onConfirm={() => void runDropDatabase()}
          onClose={() => setDropDatabase(null)}
        />
      ) : null}

      {transfer?.mode === "import" ? (
        <ImportDialog
          connectionId={transfer.connectionId}
          database={transfer.database}
          table={transfer.table}
          onClose={() => setTransfer(null)}
        />
      ) : null}

      {transferTable ? (
        <TransferDialog
          connectionId={transferTable.connectionId}
          database={transferTable.database}
          table={transferTable.table}
          onClose={() => setTransferTable(null)}
        />
      ) : null}

      {transfer?.mode === "export" ? (
        <ExportDialog
          connectionId={transfer.connectionId}
          database={transfer.database}
          table={transfer.table}
          onClose={() => setTransfer(null)}
        />
      ) : null}

      {compare ? (
        <CompareDialog
          connectionId={compare.connectionId}
          database={compare.database}
          table={compare.table}
          onClose={() => setCompare(null)}
        />
      ) : null}

      {schemaCompare ? (
        <SchemaCompareDialog
          connectionId={schemaCompare.connectionId}
          database={schemaCompare.database}
          onClose={() => setSchemaCompare(null)}
        />
      ) : null}

      {jobs ? (
        <JobsDialog
          connectionId={jobs.connectionId}
          database={jobs.database}
          onClose={() => setJobs(null)}
        />
      ) : null}

      {users ? (
        <UsersDialog
          connectionId={users.connectionId}
          database={users.database}
          onClose={() => setUsers(null)}
        />
      ) : null}

      {restore ? (
        <ConfirmDialog
          title={`Restore into ${restore.database}?`}
          tone="danger"
          confirmLabel={restoring ? "Restoring…" : "Restore"}
          busy={restoring}
          message={
            <>
              The SQL file <span className="mono">{restore.path}</span> is replayed in order.
              Existing objects may be dropped by the dump. Restore stops at the first error.
            </>
          }
          onConfirm={() => void runRestore()}
          onClose={() => setRestore(null)}
        />
      ) : null}

      {createCollection ? (
        <Dialog
          title="New collection"
          subtitle={createCollection.database}
          width={420}
          busy={creatingCollection}
          onClose={() => setCreateCollection(null)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setCreateCollection(null)}
                disabled={creatingCollection}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runCreateCollection()}
                disabled={creatingCollection || !newCollectionName.trim()}
              >
                {creatingCollection ? "Creating…" : "Create collection"}
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">Collection name</span>
            <input
              className="input mono"
              value={newCollectionName}
              onChange={(event) => {
                setNewCollectionName(event.target.value);
                setNewCollectionError(null);
              }}
              data-autofocus
              spellCheck={false}
              placeholder="events"
              onKeyDown={(event) => {
                if (event.key === "Enter" && newCollectionName.trim() && !creatingCollection) {
                  void runCreateCollection();
                }
              }}
            />
            {newCollectionError ? (
              <span className="field-error" role="alert">
                {newCollectionError}
              </span>
            ) : null}
          </label>
        </Dialog>
      ) : null}
      {createDatabase ? (
        <Dialog
          title={`New ${createDatabaseWord}`}
          subtitle={
            createDatabaseMongo
              ? "MongoDB"
              : runtimes[createDatabase.connectionId]?.profile.dialect === "postgres"
                ? "PostgreSQL schema"
                : "MySQL / MariaDB database"
          }
          width={440}
          busy={creatingDatabase}
          onClose={() => setCreateDatabase(null)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setCreateDatabase(null)}
                disabled={creatingDatabase}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runCreateDatabase()}
                disabled={
                  creatingDatabase ||
                  !newDatabaseName.trim() ||
                  (createDatabaseMongo && !newDatabaseCollection.trim())
                }
              >
                {creatingDatabase ? "Creating…" : `Create ${createDatabaseWord}`}
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">{`${createDatabaseWord[0].toUpperCase()}${createDatabaseWord.slice(1)} name`}</span>
            <input
              className="input mono"
              value={newDatabaseName}
              onChange={(event) => {
                setNewDatabaseName(event.target.value);
                setCreateDatabaseError(null);
              }}
              data-autofocus
              spellCheck={false}
              placeholder="analytics"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !creatingDatabase) void runCreateDatabase();
              }}
            />
          </label>
          {createDatabaseMongo ? (
            <label className="field">
              <span className="field-label">First collection</span>
              <input
                className="input mono"
                value={newDatabaseCollection}
                onChange={(event) => {
                  setNewDatabaseCollection(event.target.value);
                  setCreateDatabaseError(null);
                }}
                spellCheck={false}
                placeholder="events"
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !creatingDatabase) void runCreateDatabase();
                }}
              />
              <span className="field-hint">
                MongoDB creates a database together with its first collection. More
                collections can be added afterwards.
              </span>
            </label>
          ) : (
            <span className="field-hint">
              {createDatabaseWord === "schema"
                ? "The schema is created empty; add tables from the tree."
                : "The database is created empty; add tables from the tree."}
            </span>
          )}
          {createDatabaseError ? (
            <div className="field-error" role="alert">
              {createDatabaseError}
            </div>
          ) : null}
        </Dialog>
      ) : null}
      {renameCollection ? (
        <Dialog
          title="Rename collection"
          subtitle={`${renameCollection.database} · ${renameCollection.collection}`}
          width={440}
          busy={renaming}
          onClose={() => setRenameCollection(null)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setRenameCollection(null)}
                disabled={renaming}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runRenameCollection()}
                disabled={renaming || !renameTo.trim()}
              >
                {renaming ? "Renaming…" : "Rename collection"}
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">New name</span>
            <input
              className="input mono"
              value={renameTo}
              onChange={(event) => {
                setRenameTo(event.target.value);
                setRenameError(null);
              }}
              data-autofocus
              spellCheck={false}
              onKeyDown={(event) => {
                if (event.key === "Enter" && renameTo.trim() && !renaming) {
                  void runRenameCollection();
                }
              }}
            />
            {renameError ? (
              <span className="field-error" role="alert">
                {renameError}
              </span>
            ) : null}
          </label>
        </Dialog>
      ) : null}
    </>
  );
}
