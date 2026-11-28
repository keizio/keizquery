# keizquery IPC contract (binding)

Frontend (`src/`) ⇄ Rust (`src-tauri/src/`) only through the Tauri commands below.
Both halves are built against this file. Do not rename a command, field or enum
variant without telling the Tech Lead.

## Conventions

- All commands are `async`, called with `invoke("<name>", { ...args })`.
- Rust argument names are single lowercase words (`id`, `database`, `table`,
  `input`, `request`, `query`, `design`, `values`, `key`). No camelCase keys.
- Errors reject with `{ code: string, message: string, detail?: string }`.
  `code` is one of `db`, `config`, `validation`, `not_found`, `unsupported`,
  `io`, `internal`.
- Every row value is a tagged `Cell`, so big integers, exact decimals, binary
  data and NULL stay distinguishable.
- Connections are opened lazily by Rust; the frontend never sees a password
  after saving and never talks to a database directly.
- `database` means database on MySQL/MariaDB/MongoDB and **schema** on
  PostgreSQL (the connection's database is fixed at connect time).

## Types (`src/lib/ipc.ts`)

```ts
export type Dialect = "mysql" | "mariadb" | "postgres" | "mongodb";
export type SslMode = "disable" | "prefer" | "require";

export interface ConnectionProfile {
  id: string;
  name: string;
  dialect: Dialect;
  host: string;
  port: number;
  username: string;
  database: string | null;
  ssl: SslMode;
  color: string | null;
  readOnly: boolean;
  createdAt: string; // ISO-8601
}

export interface ConnectionInput {
  id?: string | null;          // present = update
  name: string;
  dialect: Dialect;
  host: string;
  port: number;
  username: string;
  password?: string | null;    // write-only, optional on update
  database?: string | null;
  ssl?: SslMode;
  color?: string | null;
  readOnly?: boolean;
}

export interface ConnectionInfo {
  serverVersion: string;
  databases: string[];
  namespaceLabel: "database" | "schema";
  latencyMs: number;
}

export interface DbObject {
  name: string;
  kind: "table" | "view" | "collection";
  detail?: string | null;      // e.g. "12 rows" or engine
  comment?: string | null;
}

export type Cell =
  | { k: "null" }
  | { k: "int"; v: string }    // i64/u64 as exact decimal string
  | { k: "float"; v: number }
  | { k: "dec"; v: string }    // NUMERIC/DECIMAL, exact
  | { k: "bool"; v: boolean }
  | { k: "text"; v: string }
  | { k: "json"; v: unknown }
  | { k: "bytes"; v: string }  // base64
  | { k: "time"; v: string }   // ISO-8601
  | { k: "uuid"; v: string };

export interface ResultColumn { name: string; typeName: string; }

export interface QueryResult {
  columns: ResultColumn[];
  rows: Cell[][];
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | null;
  durationMs: number;
  statements: number;
  notices: string[];
}

export type FilterOp =
  | "eq" | "ne" | "gt" | "gte" | "lt" | "lte"
  | "like" | "isNull" | "notNull";

export interface Filter {
  column: string;
  op: FilterOp;
  value?: Cell;                // omitted for isNull/notNull
}

export interface RowQuery {
  limit: number;               // 1..1000
  offset: number;              // >= 0
  orderBy?: { column: string; dir: "asc" | "desc" }[];
  filters?: Filter[];
}

export interface TablePage {
  columns: ResultColumn[];
  rows: Cell[][];
  total: number | null;        // null when COUNT(*) was skipped
  durationMs: number;
}

export interface WriteResult { affectedRows: number; }

export interface TableSchema {
  name: string;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  comment: string | null;
}

export interface ColumnInfo {
  name: string;
  typeName: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue: string | null;
  autoIncrement: boolean;
  comment: string | null;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refTable: string;
  refColumns: string[];
  onDelete: string | null;
  onUpdate: string | null;
}

export interface ColumnDesign {
  name: string;
  originalName: string | null;  // existing column this was renamed from, null for new
  typeName: string;
  nullable: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
  autoIncrement: boolean;
  unique: boolean;
  comment: string | null;
}

export interface IndexDesign {
  name: string;
  columns: string[];
  unique: boolean;
}

export interface TableDesign {
  name: string;
  originalName: string | null;  // null = create, set = alter
  columns: ColumnDesign[];
  indexes: IndexDesign[];
  comment: string | null;
  engine: string | null;        // MySQL only
  charset: string | null;       // MySQL only
}

export interface DdlPreview {
  statements: string[];
  warnings: string[];
}

export type TransferFormat = "csv" | "json" | "sql";

export interface ExportRequest {
  connectionId: string;
  database: string;
  table: string;
  format: TransferFormat;
  path: string;                 // absolute, chosen with the dialog plugin
  delimiter: string;            // one char, CSV only
  includeHeader: boolean;
  limit: number | null;
}

export interface ExportResult { path: string; rows: number; bytes: number; }

export interface ImportRequest {
  connectionId: string;
  database: string;
  table: string;
  format: TransferFormat;
  path: string;
  delimiter: string;
  hasHeader: boolean;
  mode: "append" | "truncate";
  createTable: boolean;
}

export interface ImportResult {
  inserted: number;
  skipped: number;
  errors: string[];
  createdTable: boolean;
}

export interface MongoFindRequest {
  connectionId: string;
  database: string;
  collection: string;
  filter: string;               // relaxed JSON, "" = {}
  sort: string;                 // relaxed JSON, "" = {}
  limit: number;                // 1..500
  skip: number;
}

export interface MongoPage {
  docs: unknown[];              // relaxed extended JSON
  total: number;
  durationMs: number;
}

export interface MongoWriteRequest {
  connectionId: string;
  database: string;
  collection: string;
  id: string | null;            // JSON scalar of _id for update/delete
  doc: string;                  // relaxed JSON document
}

export interface MongoIndex { name: string; keys: unknown; unique: boolean; }

export type TerminalEvent =
  | { type: "data"; data: string }          // base64 bytes
  | { type: "exit"; code: number | null };

export interface TerminalOptions {
  cwd: string | null;
  cols: number;
  rows: number;
  profileId: string | null;      // inject DB env vars into the shell
}

export interface AppInfo { version: string; platform: string; }
```

## Commands

### Connections

| Command | Args | Returns |
|---|---|---|
| `app_info` | — | `AppInfo` |
| `list_connections` | — | `ConnectionProfile[]` |
| `save_connection` | `input: ConnectionInput` | `ConnectionProfile` |
| `delete_connection` | `id` | `void` |
| `test_connection` | `input: ConnectionInput` | `ConnectionInfo` |
| `connect_connection` | `id` | `ConnectionInfo` |
| `disconnect_connection` | `id` | `void` |
| `list_databases` | `id` | `string[]` |

`test_connection` uses the supplied password when present, otherwise the saved
one. `connect_connection` caches a pool for 10 minutes idle and returns the
server version, the namespaces, and the round-trip latency.

### Objects and schema

| Command | Args | Returns |
|---|---|---|
| `list_objects` | `id, database` | `DbObject[]` |
| `get_table_schema` | `id, database, table` | `TableSchema` |
| `drop_table` | `id, database, table` | `void` |
| `create_database` | `id, database` | `void` |
| `drop_database` | `id, database` | `void` |

### Query and grid

| Command | Args | Returns |
|---|---|---|
| `execute_query` | `id, database, sql, limit?` | `QueryResult` |
| `fetch_rows` | `id, database, table, query: RowQuery` | `TablePage` |
| `insert_row` | `id, database, table, values: Record<string, Cell>` | `WriteResult` |
| `update_row` | `id, database, table, values, key` | `WriteResult` |
| `delete_row` | `id, database, table, key` | `WriteResult` |

`execute_query` splits the script into statements, runs them in order and returns
the last result set. `limit` (default 500, max 5000) truncates SELECT output.
Writes are refused on a read-only profile with `code: "validation"`.

### Table designer

| Command | Args | Returns |
|---|---|---|
| `preview_table_design` | `id, database, design` | `DdlPreview` |
| `apply_table_design` | `id, database, design` | `DdlPreview` |

`apply_table_design` returns the statements it ran. Alter supports add, drop and
rename columns, type/nullable/default/comment changes, and index add/drop.
Anything it cannot express safely is returned as a warning, never silently
ignored.

### Import / export

| Command | Args | Returns |
|---|---|---|
| `export_data` | `request: ExportRequest` | `ExportResult` |
| `import_data` | `request: ImportRequest` | `ImportResult` |
| `transfer_table` | `request: TransferRequest` | `TransferResult` |

`transfer_table` copies a table between two connections in the same dialect
family (MySQL/MariaDB, or PostgreSQL), creating the target when asked.
Defaults and secondary indexes are not copied. SQL export writes `INSERT`
statements; SQL import executes a `.sql` script.
CSV/JSON import is batched (500 rows) and parameterized. `createTable` is only
honoured for CSV/JSON with `table` not yet existing.

### MongoDB

| Command | Args | Returns |
|---|---|---|
| `mongo_find` | `request: MongoFindRequest` | `MongoPage` |
| `mongo_insert` | `request: MongoWriteRequest` | `{ insertedId: string }` |
| `mongo_update` | `request: MongoWriteRequest` | `{ matched: number; modified: number }` |
| `mongo_delete` | `request: MongoWriteRequest` | `{ deleted: number }` |
| `mongo_list_indexes` | `connectionId, database, collection` | `MongoIndex[]` |
| `mongo_drop_index` | `connectionId, database, collection, name` | `void` |
| `mongo_create_index` | `connectionId, database, collection, keys: string, unique: boolean` | `{ name: string }` |
| `mongo_create_collection` | `connectionId, database, collection` | `void` |
| `mongo_create_database` | `connectionId, database, collection` | `void` |
| `mongo_drop_collection` | `connectionId, database, collection` | `void` |
| `mongo_drop_database` | `connectionId, database` | `void` |
| `mongo_rename_collection` | `connectionId, database, collection, newName: string` | `void` |

`keys` is relaxed JSON like `{"email":1}`.

### Terminal

| Command | Args | Returns |
|---|---|---|
| `terminal_open` | `options: TerminalOptions, onEvent: Channel<TerminalEvent>` | `{ sessionId: string }` |
| `terminal_write` | `sessionId, data` (base64) | `void` |
| `terminal_resize` | `sessionId, cols, rows` | `void` |
| `terminal_close` | `sessionId` | `void` |

When `profileId` is set the shell receives `MYSQL_PWD`, `PGHOST`, `PGPORT`,
`PGUSER`, `PGDATABASE`, `PGPASSWORD` and `MONGODB_URI` as appropriate. The
password is never placed on a command line.

## Ownership (do not edit another owner's files)

- **Tech Lead** — `src-tauri/src/{lib,main,error,types,state,profiles,db,schema,query,ddl,terminal}.rs`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `docs/**`.
- **Backend & DBA** — `src-tauri/src/{mongo,transfer}.rs` only.
- **Frontend & UI/UX** — everything under `src/` (create `src/lib/ipc.ts` with
  the types above verbatim, plus thin `invoke` wrappers).
