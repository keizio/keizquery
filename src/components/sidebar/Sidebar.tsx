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
  FileCode,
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
  createSchema as createSqlSchema,
  deleteConnection,
  dropDatabase as dropSqlDatabase,
  dropSchema as dropSqlSchema,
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
  type IpcError,
  type SavedQuery,
} from "../../lib/ipc";
import { DIALECTS } from "../../lib/dialect";
import { copyText } from "../../lib/clipboard";
import { useApp, type ConnectionRuntime, type NamespaceEntry } from "../../state/app";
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
import { NameDialog } from "../ui/NameDialog";
import { RenameDialog } from "../designer/RenameDialog";

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

interface TransferState {
  mode: "import" | "export";
  connectionId: string;
  database: string;
  schema: string;
  table: string | null;
}

interface DropTarget {
  connectionId: string;
  database: string;
  schema: string;
  name: string;
  kind: "table" | "collection";
  view?: boolean;
}

interface DropDatabaseTarget {
  connectionId: string;
  database: string;
}

interface DropSchemaTarget {
  connectionId: string;
  database: string;
  schema: string;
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

function isProtectedRenameDatabase(name: string): boolean {
  return (
    isSystemDatabase(name) ||
    ["postgres", "template0", "template1"].includes(name)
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
    reloadNamespace,
    setDatabaseExpanded,
    setSchemaExpanded,
    setConnectionExpanded,
    defaultDatabase,
    defaultSchema,
    openQueryTab,
    openTableData,
    openDesigner,
    openMongoCollection,
    openErDiagram,
    requestTerminal,
    sidebarWidth,
    tabs,
    savedQueries,
    saveSavedQuery,
    deleteSavedQuery,
    openSavedQuery,
    applyRename,
    updateTab,
  } = useApp();
  const { notify } = useToast();

  const isPostgres = (connectionId: string): boolean =>
    runtimes[connectionId]?.profile.dialect === "postgres";

  const [filter, setFilter] = useState("");
  const [dialog, setDialog] = useState<{ profile: ConnectionProfile | null } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [deleteProfile, setDeleteProfile] = useState<ConnectionProfile | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dropping, setDropping] = useState(false);
  const [dropDatabase, setDropDatabase] = useState<DropDatabaseTarget | null>(null);
  const [dropSchema, setDropSchema] = useState<DropSchemaTarget | null>(null);
  const [droppingDatabase, setDroppingDatabase] = useState(false);
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const [transferTable, setTransferTable] = useState<{
    connectionId: string;
    database: string;
    schema: string;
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
  const [createSchema, setCreateSchema] = useState<{
    connectionId: string;
    database: string;
  } | null>(null);
  const [newSchemaName, setNewSchemaName] = useState("");
  const [createSchemaError, setCreateSchemaError] = useState<string | null>(null);
  const [creatingSchema, setCreatingSchema] = useState(false);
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
  const [renameQuery, setRenameQuery] = useState<SavedQuery | null>(null);
  const [renameQuerySaving, setRenameQuerySaving] = useState(false);
  const [renameQueryError, setRenameQueryError] = useState<IpcError | null>(null);
  const [deleteQueryTarget, setDeleteQueryTarget] = useState<SavedQuery | null>(null);
  const [deletingQuery, setDeletingQuery] = useState(false);
  const [renameObject, setRenameObject] = useState<{
    objectKind: "table" | "database";
    connectionId: string;
    database: string;
    schema: string;
    name: string;
  } | null>(null);
  const [compare, setCompare] = useState<{
    connectionId: string;
    database: string;
    schema: string;
    table: string;
  } | null>(null);
  const [schemaCompare, setSchemaCompare] = useState<{
    connectionId: string;
    database: string;
    schema: string;
  } | null>(null);
  const [jobs, setJobs] = useState<{
    connectionId: string;
    database: string;
    schema: string;
  } | null>(null);
  const [users, setUsers] = useState<{
    connectionId: string;
    database: string;
    schema: string;
  } | null>(null);
  const [restore, setRestore] = useState<{
    connectionId: string;
    database: string;
    schema: string;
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
              label: "Refresh databases",
              icon: <RefreshCw size={13} />,
              onSelect: () => void refreshNamespaces(runtime.profile.id),
            },
            {
              label: "New database…",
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
          const db = defaultDatabase(runtime.profile.id);
          const schema = db ? defaultSchema(runtime.profile.id, db) : null;
          void openQueryTab(runtime.profile.id, db, schema, "");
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
              onSelect: () => {
                const db = defaultDatabase(runtime.profile.id) ?? "";
                setJobs({
                  connectionId: runtime.profile.id,
                  database: db,
                  schema: db ? defaultSchema(runtime.profile.id, db) ?? "public" : "public",
                });
              },
            },
            {
              label: "Users & roles…",
              icon: <Users size={13} />,
              onSelect: () => {
                const db = defaultDatabase(runtime.profile.id) ?? "";
                setUsers({
                  connectionId: runtime.profile.id,
                  database: db,
                  schema: db ? defaultSchema(runtime.profile.id, db) ?? "public" : "public",
                });
              },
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

  const databaseItems = (
    runtime: ConnectionRuntime,
    database: string,
  ): MenuItem[] => {
    const mongo = runtime.profile.dialect === "mongodb";
    const pg = runtime.profile.dialect === "postgres";
    const schema = pg
      ? defaultSchema(runtime.profile.id, database) ?? "public"
      : database;
    const items: MenuItem[] = [
      {
        label: "New query",
        icon: <FilePlus size={13} />,
        disabled: mongo,
        onSelect: () => void openQueryTab(runtime.profile.id, database, schema, ""),
      },
    ];
    if (pg) {
      items.push({
        label: "New schema…",
        icon: <DatabasePlus size={13} />,
        disabled: runtime.profile.readOnly,
        hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
        title: runtime.profile.readOnly ? "Read-only connection" : undefined,
        onSelect: () => {
          setNewSchemaName("");
          setCreateSchemaError(null);
          setCreateSchema({ connectionId: runtime.profile.id, database });
        },
      });
    } else if (mongo) {
      items.push({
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
      });
    } else {
      items.push({
        label: "New table",
        icon: <DatabasePlus size={13} />,
        disabled: runtime.profile.readOnly,
        onSelect: () => void openDesigner(runtime.profile.id, database, schema, null),
      });
    }
    if (!pg) {
      items.push(
        {
          label: "Import data…",
          icon: <Upload size={13} />,
          disabled: mongo || runtime.profile.readOnly,
          onSelect: () =>
            setTransfer({
              mode: "import",
              connectionId: runtime.profile.id,
              database,
              schema,
              table: null,
            }),
        },
      );
    }
    if (!mongo) {
      if (!pg) {
        items.push(
          {
            label: "Compare schema…",
            icon: <GitCompare size={13} />,
            onSelect: () =>
              setSchemaCompare({
                connectionId: runtime.profile.id,
                database,
                schema,
              }),
          },
          {
            label: "Show relationships",
            icon: <Network size={13} />,
            onSelect: () =>
              void openErDiagram(runtime.profile.id, database, schema),
          },
          {
            label: "Backup database…",
            icon: <Download size={13} />,
            onSelect: () => void runBackup(runtime.profile.id, database, schema),
          },
          {
            label: "Restore database…",
            icon: <Upload size={13} />,
            disabled: runtime.profile.readOnly,
            hint: runtime.profile.readOnly ? "Read-only connection" : undefined,
            onSelect: () =>
              void chooseRestore(runtime.profile.id, database, schema),
          },
        );
      } else {
        items.push({
          label: "Refresh schemas",
          icon: <RefreshCw size={13} />,
          onSelect: () =>
            void loadNamespace(runtime.profile.id, database, null, true),
        });
      }
    }
    items.push(
      {
        label: "Refresh",
        icon: <RefreshCw size={13} />,
        onSelect: () =>
          void loadNamespace(
            runtime.profile.id,
            database,
            pg ? null : database,
            true,
          ),
      },
      {
        label: "Rename…",
        icon: <Pencil size={13} />,
        disabled:
          runtime.profile.readOnly ||
          isProtectedRenameDatabase(database) ||
          runtime.profile.dialect !== "postgres",
        hint: isProtectedRenameDatabase(database)
          ? "System database"
          : runtime.profile.readOnly
            ? "Read-only connection"
            : runtime.profile.dialect === "mongodb"
              ? "Database rename is available for PostgreSQL only"
              : runtime.profile.dialect !== "postgres"
                ? "MySQL/MariaDB cannot rename a database"
                : undefined,
        onSelect: () =>
          setRenameObject({
            objectKind: "database",
            connectionId: runtime.profile.id,
            database,
            schema,
            name: database,
          }),
      },
      { label: "", separator: true },
      {
        label: "Drop database…",
        icon: <Trash size={13} />,
        danger: true,
        disabled: runtime.profile.readOnly || isSystemDatabase(database),
        hint: isSystemDatabase(database) ? "System database" : undefined,
        onSelect: () =>
          setDropDatabase({
            connectionId: runtime.profile.id,
            database,
          }),
      },
      {
        label: "Copy database name",
        icon: <Copy size={13} />,
        onSelect: () => void copy(database),
      },
    );
    return items;
  };

  const schemaItems = (
    runtime: ConnectionRuntime,
    database: string,
    schema: string,
  ): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: "New query",
        icon: <FilePlus size={13} />,
        onSelect: () => void openQueryTab(runtime.profile.id, database, schema, ""),
      },
      {
        label: "New table",
        icon: <DatabasePlus size={13} />,
        disabled: runtime.profile.readOnly,
        onSelect: () =>
          void openDesigner(runtime.profile.id, database, schema, null),
      },
      {
        label: "Import data…",
        icon: <Upload size={13} />,
        disabled: runtime.profile.readOnly,
        onSelect: () =>
          setTransfer({
            mode: "import",
            connectionId: runtime.profile.id,
            database,
            schema,
            table: null,
          }),
      },
      {
        label: "Compare schema…",
        icon: <GitCompare size={13} />,
        onSelect: () =>
          setSchemaCompare({
            connectionId: runtime.profile.id,
            database,
            schema,
          }),
      },
      {
        label: "Show relationships",
        icon: <Network size={13} />,
        onSelect: () => void openErDiagram(runtime.profile.id, database, schema),
      },
      {
        label: "Backup schema…",
        icon: <Download size={13} />,
        onSelect: () => void runBackup(runtime.profile.id, database, schema),
      },
      {
        label: "Restore schema…",
        icon: <Upload size={13} />,
        disabled: runtime.profile.readOnly,
        onSelect: () =>
          void chooseRestore(runtime.profile.id, database, schema),
      },
      {
        label: "Refresh objects",
        icon: <RefreshCw size={13} />,
        onSelect: () =>
          void loadNamespace(runtime.profile.id, database, schema, true),
      },
      { label: "", separator: true },
      {
        label: "Drop schema…",
        icon: <Trash size={13} />,
        danger: true,
        disabled: runtime.profile.readOnly || isSystemDatabase(schema),
        hint: isSystemDatabase(schema) ? "System schema" : undefined,
        onSelect: () =>
          setDropSchema({ connectionId: runtime.profile.id, database, schema }),
      },
      {
        label: "Copy schema name",
        icon: <Copy size={13} />,
        onSelect: () => void copy(schema),
      },
    ];
    return items;
  };

  const objectItems = (
    runtime: ConnectionRuntime,
    database: string,
    schema: string,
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
                schema,
                object.name,
                object.kind === "view" ? "view" : "table",
              )),
      },
      ...(!mongo
        ? [
            {
              label: "Rename…",
              icon: <Pencil size={13} />,
              disabled: isView || runtime.profile.readOnly,
              hint: isView
                ? "Use SQL to rename a view"
                : runtime.profile.readOnly
                  ? "Read-only connection"
                  : undefined,
              onSelect: () =>
                setRenameObject({
                  objectKind: "table",
                  connectionId: runtime.profile.id,
                  database,
                  schema,
                  name: object.name,
                }),
            },
            {
              label: "Design table",
              icon: <Pencil size={13} />,
              disabled: object.kind === "view",
              onSelect: () => void openDesigner(runtime.profile.id, database, schema, object.name),
            },
            {
              label: "Compare data…",
              icon: <ArrowRightLeft size={13} />,
              disabled: object.kind === "view",
              onSelect: () =>
                setCompare({
                  connectionId: runtime.profile.id,
                  database,
                  schema,
                  table: object.name,
                }),
            },
          ]
        : []),
      {
        label: "New query",
        icon: <FilePlus size={13} />,
        disabled: mongo,
        onSelect: () => void openQueryTab(runtime.profile.id, database, schema, ""),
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
                  schema,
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
                  schema,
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
                  schema,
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
            schema,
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
        await dropTable(
          dropTarget.connectionId,
          dropTarget.database,
          dropTarget.schema,
          dropTarget.name,
        );
      }
      notify(`Dropped ${dropTarget.name}.`, "success");
      setDropTarget(null);
      await loadNamespace(
        dropTarget.connectionId,
        dropTarget.database,
        isPostgres(dropTarget.connectionId) ? dropTarget.schema : null,
        true,
      );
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
      notify(`Dropped database ${dropDatabase.database}.`, "success");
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

  const runDropSchema = async () => {
    if (!dropSchema || droppingDatabase) return;
    setDroppingDatabase(true);
    try {
      await dropSqlSchema(
        dropSchema.connectionId,
        dropSchema.database,
        dropSchema.schema,
      );
      notify(`Dropped schema ${dropSchema.schema}.`, "success");
      setDropSchema(null);
      await loadNamespace(dropSchema.connectionId, dropSchema.database, null, true);
    } catch (error) {
      notify("Could not drop the schema.", "error", toIpcError(error).message);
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

  const runBackup = async (
    connectionId: string,
    database: string,
    schema: string,
  ) => {
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const path = await save({
        defaultPath: `${schema === database ? database : `${database}-${schema}`}-${stamp}.sql`,
        filters: [{ name: "SQL dump", extensions: ["sql"] }],
      });
      if (!path) return;
      const result = await backupDatabase({
        connectionId,
        database,
        schema,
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

  const chooseRestore = async (
    connectionId: string,
    database: string,
    schema: string,
  ) => {
    try {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "SQL dump", extensions: ["sql"] }],
      });
      if (typeof path === "string") setRestore({ connectionId, database, schema, path });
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
        schema: restore.schema,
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
      await loadNamespace(
        restore.connectionId,
        restore.database,
        restore.schema,
        true,
      );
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
      await loadNamespace(
        createCollection.connectionId,
        createCollection.database,
        createCollection.database,
        true,
      );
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
        `Created database ${database}.`,
        "success",
      );
      setConnectionExpanded(createDatabase.connectionId, true);
      await refreshNamespaces(createDatabase.connectionId);
      await loadNamespace(createDatabase.connectionId, database, null, true);
      setDatabaseExpanded(createDatabase.connectionId, database, true);
    } catch (error) {
      setCreateDatabaseError(toIpcError(error).message);
    } finally {
      setCreatingDatabase(false);
    }
  };

  const runCreateSchema = async () => {
    if (!createSchema || creatingSchema) return;
    const schema = newSchemaName.trim();
    const problem = databaseNameProblem(schema);
    if (problem) {
      setCreateSchemaError(problem);
      return;
    }
    setCreatingSchema(true);
    try {
      await createSqlSchema(createSchema.connectionId, createSchema.database, schema);
      notify(`Created schema ${schema}.`, "success");
      setCreateSchema(null);
      await loadNamespace(createSchema.connectionId, createSchema.database, null, true);
      setDatabaseExpanded(createSchema.connectionId, createSchema.database, true);
      setSchemaExpanded(createSchema.connectionId, createSchema.database, schema, true);
    } catch (error) {
      setCreateSchemaError(toIpcError(error).message);
    } finally {
      setCreatingSchema(false);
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
      await loadNamespace(
        renameCollection.connectionId,
        renameCollection.database,
        renameCollection.database,
        true,
      );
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
  const dropContainer =
    dropTarget && dropNamespace
      ? dropTarget.schema === dropTarget.database
        ? dropNamespace
        : dropNamespace.children.find(
            (child) => child.name === dropTarget.schema,
          )
      : undefined;
  const dropRemainingObjects = dropContainer?.loaded
    ? dropContainer.objects.filter((object) => object.name !== dropTarget?.name).length
    : null;
  const dropIsLastCollection =
    !!dropTarget &&
    dropTarget.kind === "collection" &&
    !dropTarget.view &&
    dropRemainingObjects === 0;

  const afterRename = async (newName: string) => {
    const target = renameObject;
    if (!target) return;
    if (target.objectKind === "table") {
      applyRename("table", target.database, target.schema, target.name, newName);
      await reloadNamespace(target.connectionId, target.database, target.schema);
      setRenameObject(null);
      notify(
        `Renamed ${target.name} to ${newName}. Query SQL that mentions the old name may need editing.`,
        "success",
      );
      return;
    }
    applyRename(
      "database",
      target.database,
      target.schema,
      target.name,
      newName,
    );
    await refreshNamespaces(target.connectionId);
    await refreshProfiles();
    setRenameObject(null);
    notify(
      `Renamed database ${target.name} to ${newName}. Query SQL that mentions the old name may need editing.`,
      "success",
    );
  };

  const savedQueryItems = (query: SavedQuery): MenuItem[] => [
    {
      label: "Open",
      icon: <FileCode size={13} />,
      onSelect: () => void openSavedQuery(query),
    },
    {
      label: "Rename…",
      icon: <Pencil size={13} />,
      onSelect: () => {
        setRenameQueryError(null);
        setRenameQuery(query);
      },
    },
    {
      label: "Delete…",
      icon: <Trash size={13} />,
      danger: true,
      onSelect: () => setDeleteQueryTarget(query),
    },
    { label: "", separator: true },
    {
      label: "Copy SQL",
      icon: <Copy size={13} />,
      onSelect: () => void copy(query.sql, "SQL"),
    },
    {
      label: "Copy name",
      icon: <Copy size={13} />,
      onSelect: () => void copy(query.name),
    },
  ];

  const savedQueryGroup = (
    queries: SavedQuery[],
    label: string,
    groupKey: string,
    level: number,
    root = false,
  ) => {
    if (queries.length === 0) return null;
    const open = groupState[groupKey] ?? true;
    return (
      <div
        key={groupKey}
        className={clsx("tree-group", root && "tree-root-group")}
      >
        <button
          type="button"
          className="tree-group-head"
          aria-expanded={open}
          onClick={() =>
            setGroupState((current) => ({ ...current, [groupKey]: !open }))
          }
        >
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <span>{label}</span>
          <span className="tree-count">{queries.length}</span>
        </button>
        {open ? (
          <div role="group" aria-label={label}>
            {queries.map((query) => {
              const rowKey = `query:${query.id}`;
              return (
                <div
                  key={query.id}
                  className={clsx(
                    "tree-row",
                    "tree-obj-row",
                    selected === rowKey && "tree-row-selected",
                  )}
                  role="treeitem"
                  aria-level={level}
                  tabIndex={0}
                  title={query.sql}
                  onClick={() => setSelected(rowKey)}
                  onDoubleClick={() => void openSavedQuery(query)}
                  onContextMenu={(event) => openMenu(event, savedQueryItems(query))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void openSavedQuery(query);
                    }
                    openMenuFromKey(event, savedQueryItems(query));
                  }}
                >
                  <span className="tree-twist" aria-hidden="true" />
                  <FileCode size={12} className="tree-icon-obj" />
                  <span className="tree-name">{query.name}</span>
                  {query.dialect ? (
                    <span className="tree-detail">{query.dialect}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  const submitRenameQuery = async (name: string) => {
    const query = renameQuery;
    if (!query) return;
    setRenameQuerySaving(true);
    setRenameQueryError(null);
    try {
      const saved = await saveSavedQuery({
        id: query.id,
        connectionId: query.connectionId,
        name,
        sql: query.sql,
        database: query.database,
        schema: query.schema,
        dialect: query.dialect,
      });
      for (const tab of tabs) {
        if (tab.kind === "query" && tab.savedQueryId === saved.id) {
          updateTab(tab.id, (current) =>
            current.kind === "query" ? { ...current, title: saved.name } : current,
          );
        }
      }
      setRenameQuery(null);
      notify(`Renamed query to “${saved.name}”.`, "success");
    } catch (error) {
      setRenameQueryError(toIpcError(error));
    } finally {
      setRenameQuerySaving(false);
    }
  };

  const removeSavedQuery = async () => {
    const query = deleteQueryTarget;
    if (!query) return;
    setDeletingQuery(true);
    try {
      await deleteSavedQuery(query.id);
      for (const tab of tabs) {
        if (tab.kind === "query" && tab.savedQueryId === query.id) {
          updateTab(tab.id, (current) =>
            current.kind === "query"
              ? {
                  ...current,
                  savedQueryId: null,
                  title: `${query.name} (deleted)`,
                  dirty: true,
                }
              : current,
          );
        }
      }
      setDeleteQueryTarget(null);
      notify(
        "Query deleted. Open tabs keep their SQL and will ask for a new name on Save.",
        "success",
      );
    } catch (error) {
      notify(toIpcError(error).message, "error");
    } finally {
      setDeletingQuery(false);
    }
  };

  const visibleProfiles = useMemo(() => {    if (!filter.trim()) return profiles;
    return profiles.filter((profile) => {
      if (isMatch(profile.name)) return true;
      if (
        savedQueries.some(
          (query) => query.connectionId === profile.id && isMatch(query.name),
        )
      ) {
        return true;
      }
      const runtime = runtimes[profile.id];
      if (!runtime) return false;
      return runtime.namespaces.some((namespace) => {
        if (isMatch(namespace.name)) return true;
        if (namespace.children.length > 0) {
          return namespace.children.some(
            (child) =>
              isMatch(child.name) ||
              child.objects.some((object) => isMatch(object.name)),
          );
        }
        return namespace.objects.some((object) => isMatch(object.name));
      });
    });
  }, [profiles, filter, isMatch, runtimes, savedQueries]);

  const createDatabaseMongo = createDatabase
    ? runtimes[createDatabase.connectionId]?.profile.dialect === "mongodb"
    : false;
  const createDatabaseWord = "database";

  const renderObjects = (
    runtime: ConnectionRuntime,
    database: string,
    container: NamespaceEntry,
  ) => {
    const filteredObjects = filter.trim()
      ? container.objects.filter((object) => isMatch(object.name))
      : container.objects;
    const schemaName = container.name;
    return (
      <div role="group" aria-label={`${schemaName} objects`}>
        {container.error ? (
          <ErrorState
            compact
            error={container.error}
            onRetry={() =>
              void loadNamespace(
                runtime.profile.id,
                database,
                isPostgres(runtime.profile.id) ? schemaName : null,
                true,
              )
            }
          />
        ) : null}
        {!container.loaded && container.loading ? (
          <div className="tree-hint">Loading objects…</div>
        ) : null}
        {!container.loaded && !container.loading && !container.error ? (
          <div className="tree-hint">
            Objects not loaded. Expand the schema to load them.
          </div>
        ) : null}
        {container.loaded && container.objects.length === 0 ? (
          <div className="tree-hint">
            {runtime.profile.dialect === "mongodb" ? (
              <>
                No collections yet.{" "}
                {!runtime.profile.readOnly ? (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setNewCollectionName("");
                      setNewCollectionError(null);
                      setCreateCollection({
                        connectionId: runtime.profile.id,
                        database,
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
          if (kind === "collection" && runtime.profile.dialect !== "mongodb") return null;
          if (kind === "view" && runtime.profile.dialect === "mongodb") return null;
          const items =
            kind === "collection"
              ? filteredObjects.filter((object) => object.kind === "collection")
              : filteredObjects.filter((object) => object.kind === kind);
          if (items.length === 0) return null;
          const groupKey = `${runtime.profile.id}:${database}:${schemaName}:${kind}`;
          const open = groupState[groupKey] ?? true;
          const label =
            kind === "table"
              ? "Tables"
              : kind === "view"
                ? "Views"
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
                {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>{label}</span>
                <span className="tree-count">{items.length}</span>
              </button>
              {open ? (
                <div role="group" aria-label={label}>
                  {items.map((object) => {
                    const rowKey = `obj:${runtime.profile.id}:${database}:${schemaName}:${object.kind}:${object.name}`;
                    const Icon =
                      object.kind === "view"
                        ? Eye
                        : object.kind === "collection"
                          ? FolderOpen
                          : Table2;
                    const openObject = () =>
                      object.kind === "collection"
                        ? openMongoCollection(runtime.profile.id, database, object.name)
                        : openTableData(
                            runtime.profile.id,
                            database,
                            schemaName,
                            object.name,
                            object.kind === "view" ? "view" : "table",
                          );
                    return (
                      <div
                        key={object.name}
                        className={clsx(
                          "tree-row",
                          "tree-obj-row",
                          selected === rowKey && "tree-row-selected",
                        )}
                        role="treeitem"
                        aria-level={4}
                        tabIndex={0}
                        title={object.comment ?? object.detail ?? object.name}
                        onClick={() => setSelected(rowKey)}
                        onDoubleClick={() => void openObject()}
                        onContextMenu={(event) =>
                          openMenu(
                            event,
                            objectItems(runtime, database, schemaName, object),
                          )
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void openObject();
                          }
                          openMenuFromKey(
                            event,
                            objectItems(runtime, database, schemaName, object),
                          );
                        }}
                      >
                        <span className="tree-twist" aria-hidden="true" />
                        <Icon
                          size={12}
                          className={
                            object.kind === "view" ? "tree-icon-view" : "tree-icon-obj"
                          }
                        />
                        <span className="tree-name">{object.name}</span>
                        {object.detail ? (
                          <span className="tree-detail">{object.detail}</span>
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
    );
  };

  const renderDatabase = (
    runtime: ConnectionRuntime,
    database: NamespaceEntry,
  ) => {
    const postgres = isPostgres(runtime.profile.id);
    const query = filter.trim();
    const schemaMatches = (schema: NamespaceEntry) =>
      isMatch(schema.name) ||
      schema.objects.some((object) => isMatch(object.name));
    const anyChildMatch = postgres
      ? database.children.some(schemaMatches)
      : database.objects.some((object) => isMatch(object.name));
    const databaseMatch = isMatch(database.name);
    const show = query ? databaseMatch || anyChildMatch : true;
    if (!show) return null;
    const open = query ? databaseMatch || anyChildMatch : database.expanded;
    const rowKey = `ns:${runtime.profile.id}:${database.name}`;
    return (
      <div key={database.name} className="tree-ns">
        <div
          className={clsx(
            "tree-row",
            "tree-ns-row",
            selected === rowKey && "tree-row-selected",
          )}
          role="treeitem"
          aria-expanded={open}
          aria-level={2}
          title={`database: ${database.name}`}
          tabIndex={0}
          onClick={() => setSelected(rowKey)}
          onDoubleClick={() =>
            setDatabaseExpanded(runtime.profile.id, database.name, !database.expanded)
          }
          onContextMenu={(event) =>
            openMenu(event, databaseItems(runtime, database.name))
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              setDatabaseExpanded(runtime.profile.id, database.name, !database.expanded);
            }
            openMenuFromKey(event, databaseItems(runtime, database.name));
          }}
        >
          <button
            type="button"
            className="tree-twist"
            aria-label={
              database.expanded ? `Collapse ${database.name}` : `Expand ${database.name}`
            }
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              setDatabaseExpanded(runtime.profile.id, database.name, !database.expanded);
            }}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          {open ? (
            <FolderOpen size={13} className="tree-icon-ns" />
          ) : (
            <Folder size={13} className="tree-icon-ns" />
          )}
          <span className="tree-name">{database.name}</span>
          {database.loaded ? (
            <span className="tree-count">
              {postgres ? database.children.length : database.objects.length}
            </span>
          ) : null}
          {database.loading ? <Spinner size={11} /> : null}
        </div>

        {open ? (
          <div role="group" aria-label={`${database.name} contents`}>
            {database.error ? (
              <ErrorState
                compact
                error={database.error}
                onRetry={() =>
                  void loadNamespace(runtime.profile.id, database.name, null, true)
                }
              />
            ) : null}
            {postgres ? (
              <>
                <div className="tree-section-head tree-section-head-nested">
                  <span className="tree-section-label">SCHEMAS</span>
                  <button
                    type="button"
                    className="icon-button icon-button-xs"
                    aria-label="New schema"
                    title={
                      runtime.profile.readOnly
                        ? "Read-only connection"
                        : "New schema"
                    }
                    disabled={runtime.profile.readOnly}
                    onClick={() => {
                      setNewSchemaName("");
                      setCreateSchemaError(null);
                      setCreateSchema({
                        connectionId: runtime.profile.id,
                        database: database.name,
                      });
                    }}
                  >
                    <Plus size={12} />
                  </button>
                </div>
                {!database.loaded && database.loading ? (
                  <div className="tree-hint">Loading schemas…</div>
                ) : null}
                {database.loaded && database.children.length === 0 ? (
                  <div className="tree-hint">
                    No schemas visible to this account.
                  </div>
                ) : null}
                {database.children.map((schema) => {
                  const schemaMatch = isMatch(schema.name);
                  const objectMatch = schema.objects.some((object) =>
                    isMatch(object.name),
                  );
                  const showSchema = query
                    ? schemaMatch || objectMatch
                    : true;
                  if (!showSchema) return null;
                  const schemaOpen = query
                    ? schemaMatch || objectMatch
                    : schema.expanded;
                  const schemaKey = `ns:${runtime.profile.id}:${database.name}:${schema.name}`;
                  return (
                    <div key={schema.name} className="tree-ns tree-ns-nested">
                      <div
                        className={clsx(
                          "tree-row",
                          "tree-ns-row",
                          selected === schemaKey && "tree-row-selected",
                        )}
                        role="treeitem"
                        aria-expanded={schemaOpen}
                        aria-level={3}
                        title={`schema: ${database.name}.${schema.name}`}
                        tabIndex={0}
                        onClick={() => setSelected(schemaKey)}
                        onDoubleClick={() =>
                          setSchemaExpanded(
                            runtime.profile.id,
                            database.name,
                            schema.name,
                            !schema.expanded,
                          )
                        }
                        onContextMenu={(event) =>
                          openMenu(
                            event,
                            schemaItems(runtime, database.name, schema.name),
                          )
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            setSchemaExpanded(
                              runtime.profile.id,
                              database.name,
                              schema.name,
                              !schema.expanded,
                            );
                          }
                          openMenuFromKey(
                            event,
                            schemaItems(runtime, database.name, schema.name),
                          );
                        }}
                      >
                        <button
                          type="button"
                          className="tree-twist"
                          aria-label={
                            schema.expanded
                              ? `Collapse ${schema.name}`
                              : `Expand ${schema.name}`
                          }
                          tabIndex={-1}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSchemaExpanded(
                              runtime.profile.id,
                              database.name,
                              schema.name,
                              !schema.expanded,
                            );
                          }}
                        >
                          {schemaOpen ? (
                            <ChevronDown size={12} />
                          ) : (
                            <ChevronRight size={12} />
                          )}
                        </button>
                        {schemaOpen ? (
                          <FolderOpen size={13} className="tree-icon-ns" />
                        ) : (
                          <Folder size={13} className="tree-icon-ns" />
                        )}
                        <span className="tree-name">{schema.name}</span>
                        {schema.loaded ? (
                          <span className="tree-count">{schema.objects.length}</span>
                        ) : null}
                        {schema.loading ? <Spinner size={11} /> : null}
                      </div>
                      {schemaOpen ? renderObjects(runtime, database.name, schema) : null}
                    </div>
                  );
                })}
              </>
            ) : (
              renderObjects(runtime, database.name, database)
            )}
          </div>
        ) : null}
      </div>
    );
  };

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

          {savedQueryGroup(
            savedQueries.filter(
              (query) => query.connectionId === null && isMatch(query.name),
            ),
            "Shared queries",
            "queries:shared",
            2,
            true,
          )}

          {visibleProfiles.map((profile) => {
            const runtime = runtimes[profile.id];
            if (!runtime) return null;
            const connected = runtime.status === "connected";
            const connectionQueries = savedQueries.filter(
              (query) =>
                query.connectionId === profile.id &&
                (isMatch(profile.name) || isMatch(query.name)),
            );
            const showChildren =
              (connected || connectionQueries.length > 0) &&
              (filter.trim() ? true : runtime.expanded);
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
                      <span className="tree-section-label">DATABASES</span>
                      <button
                        type="button"
                        className="icon-button icon-button-xs"
                        aria-label="New database"
                        title={
                          runtime.profile.readOnly
                            ? "Read-only connection"
                            : "New database"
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
                          ? "No databases visible to this account."
                          : "Connected, loading namespaces…"}
                      </div>
                    ) : null}
                    {savedQueryGroup(
                      connectionQueries,
                      "Queries",
                      `queries:${profile.id}`,
                      2,
                    )}
                    {runtime.namespaces.map((namespace) => renderDatabase(runtime, namespace))}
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
          title={`Drop database “${dropDatabase.database}”?`}
          tone="danger"
          confirmLabel="Drop database permanently"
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
          schema={transfer.schema}
          table={transfer.table}
          onClose={() => setTransfer(null)}
        />
      ) : null}

      {transferTable ? (
        <TransferDialog
          connectionId={transferTable.connectionId}
          database={transferTable.database}
          schema={transferTable.schema}
          table={transferTable.table}
          onClose={() => setTransferTable(null)}
        />
      ) : null}

      {transfer?.mode === "export" ? (
        <ExportDialog
          connectionId={transfer.connectionId}
          database={transfer.database}
          schema={transfer.schema}
          table={transfer.table}
          onClose={() => setTransfer(null)}
        />
      ) : null}

      {compare ? (
        <CompareDialog
          connectionId={compare.connectionId}
          database={compare.database}
          schema={compare.schema}
          table={compare.table}
          onClose={() => setCompare(null)}
        />
      ) : null}

      {schemaCompare ? (
        <SchemaCompareDialog
          connectionId={schemaCompare.connectionId}
          database={schemaCompare.database}
          schema={schemaCompare.schema}
          onClose={() => setSchemaCompare(null)}
        />
      ) : null}

      {jobs ? (
        <JobsDialog
          connectionId={jobs.connectionId}
          database={jobs.database}
          schema={jobs.schema}
          onClose={() => setJobs(null)}
        />
      ) : null}

      {users ? (
        <UsersDialog
          connectionId={users.connectionId}
          database={users.database}
          schema={users.schema}
          onClose={() => setUsers(null)}
        />
      ) : null}

      {restore ? (
        <ConfirmDialog
          title={`Restore into ${restore.schema === restore.database ? restore.database : `${restore.database}.${restore.schema}`}?`}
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
                ? "PostgreSQL database"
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
              The database is created empty. Expand it to add schemas and tables.
            </span>
          )}
          {createDatabaseError ? (
            <div className="field-error" role="alert">
              {createDatabaseError}
            </div>
          ) : null}
        </Dialog>
      ) : null}
      {createSchema ? (
        <Dialog
          title="New schema"
          subtitle={`${createSchema.database} · PostgreSQL`}
          width={440}
          busy={creatingSchema}
          onClose={() => setCreateSchema(null)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                onClick={() => setCreateSchema(null)}
                disabled={creatingSchema}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runCreateSchema()}
                disabled={creatingSchema || !newSchemaName.trim()}
              >
                {creatingSchema ? "Creating…" : "Create schema"}
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">Schema name</span>
            <input
              className="input mono"
              value={newSchemaName}
              onChange={(event) => {
                setNewSchemaName(event.target.value);
                setCreateSchemaError(null);
              }}
              data-autofocus
              spellCheck={false}
              placeholder="app"
              onKeyDown={(event) => {
                if (event.key === "Enter" && !creatingSchema) void runCreateSchema();
              }}
            />
            <span className="field-hint">
              The schema is created empty; add tables from the tree.
            </span>
          </label>
          {createSchemaError ? (
            <div className="field-error" role="alert">
              {createSchemaError}
            </div>
          ) : null}
        </Dialog>
      ) : null}
      {dropSchema ? (
        <ConfirmDialog
          title={`Drop schema “${dropSchema.schema}”?`}
          tone="danger"
          confirmLabel="Drop schema permanently"
          busy={droppingDatabase}
          message={
            <>
              Every table, view, row and function in{" "}
              <strong>
                {dropSchema.database}.{dropSchema.schema}
              </strong>{" "}
              is deleted. Tabs open on it will fail. There is no undo.
            </>
          }
          requireText={dropSchema.schema}
          requireHint={
            <>
              Type <strong>{dropSchema.schema}</strong> to confirm
            </>
          }
          onConfirm={() => void runDropSchema()}
          onClose={() => setDropSchema(null)}
        />
      ) : null}
      {renameQuery ? (
        <NameDialog
          title="Rename query"
          subtitle={
            renameQuery.connectionId === null
              ? "Shared query"
              : profiles.find((profile) => profile.id === renameQuery.connectionId)?.name
          }
          initialName={renameQuery.name}
          submitLabel="Rename query"
          saving={renameQuerySaving}
          error={renameQueryError}
          onSubmit={(name) => void submitRenameQuery(name)}
          onClose={() => {
            if (!renameQuerySaving) setRenameQuery(null);
          }}
        />
      ) : null}
      {deleteQueryTarget ? (
        <ConfirmDialog
          title={`Delete query “${deleteQueryTarget.name}”?`}
          tone="danger"
          confirmLabel="Delete query"
          busy={deletingQuery}
          message="The saved query is removed from queries.json. SQL in open tabs stays, and those tabs will ask for a new name on Save."
          onConfirm={() => void removeSavedQuery()}
          onClose={() => setDeleteQueryTarget(null)}
        />
      ) : null}
      {renameObject ? (
        <RenameDialog
          connectionId={renameObject.connectionId}
          database={renameObject.database}
          schema={renameObject.schema}
          objectKind={renameObject.objectKind}
          name={renameObject.name}
          onRenamed={afterRename}
          onClose={() => setRenameObject(null)}
        />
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
