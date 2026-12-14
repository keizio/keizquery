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
- `database` means the database on every engine (for PostgreSQL, a name from
  `pg_database`). `schema` is the PostgreSQL namespace inside that database;
  MySQL/MariaDB/MongoDB callers pass the database as `schema` because they have
  no second level. The tree is `connection → database → schema → objects` on
  PostgreSQL and `connection → database → objects` elsewhere.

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
  /** Sanitised URI, password removed; present when created from a connection string. */
  connectionString?: string | null;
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
  /** Raw URI on input; Rust strips the password before saving. */
  connectionString?: string | null;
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
  schema: string;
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
  schema: string;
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

export type CopyMode = "insert" | "update";

export interface CopySqlRequest {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  mode: CopyMode;
  columns: string[];
  rows: Cell[][];
  keys?: string[];             // primary-key columns, needed for update
}

export interface MongoCopyRequest {
  connectionId: string;
  database: string;
  collection: string;
  mode: CopyMode;
  docs: unknown[];             // relaxed extended JSON
}

export interface CopyTextResult { text: string; rows: number; }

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

## Connection strings

`save_connection` and `test_connection` accept an optional `connectionString`
in `ConnectionInput`. Supported schemes: `mysql://`, `mariadb://`,
`postgres://` / `postgresql://`, `mongodb://`, `mongodb+srv://`.

Rust parses it before creating the profile: the scheme selects the dialect,
user/host/port/database fill the profile fields, and SSL is taken from
`sslmode`/`ssl-mode` or Mongo `tls`/`ssl`. A password in the URI is moved to the
OS keychain; the profile stores the URI with the password removed and all query
parameters kept. `mongodb+srv://` is passed to the MongoDB driver, which resolves
the DNS SRV/TXT records; an explicit port is rejected. Multi-host
`mongodb://host1,host2` URIs are not supported by the single-host profile model.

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
| `list_databases` | `id` | `string[]` (actual databases on every engine) |
| `list_schemas` | `id, database` | `string[]` (PostgreSQL; empty elsewhere) |

`test_connection` uses the supplied password when present, otherwise the saved
one. `connect_connection` caches pools for 10 minutes idle (one per database on
PostgreSQL) and returns the server version, the accessible databases, and the
round-trip latency. `namespaceLabel` is the second level: `schema` on PostgreSQL
and `database` elsewhere.

### Objects and schema

| Command | Args | Returns |
|---|---|---|
| `list_objects` | `id, database, schema` | `DbObject[]` |
| `get_table_schema` | `id, database, schema, table` | `TableSchema` |
| `drop_table` | `id, database, schema, table` | `void` |
| `create_database` | `id, database` | `void` (PostgreSQL `CREATE DATABASE`) |
| `drop_database` | `id, database` | `void` (PostgreSQL `DROP DATABASE`) |
| `create_schema` | `id, database, schema` | `void` (PostgreSQL only) |
| `drop_schema` | `id, database, schema` | `void` (PostgreSQL only) |

### Query and grid

| Command | Args | Returns |
|---|---|---|
| `execute_query` | `id, database, schema, sql, limit?` | `QueryResult` |
| `fetch_rows` | `id, database, schema, table, query: RowQuery` | `TablePage` |
| `insert_row` | `id, database, schema, table, values: Record<string, Cell>` | `WriteResult` |
| `update_row` | `id, database, schema, table, values, key` | `WriteResult` |
| `delete_row` | `id, database, schema, table, key` | `WriteResult` |

`execute_query` splits the script into statements, runs them in order and returns
the last result set. `limit` (default 500, max 5000) truncates SELECT output.
On PostgreSQL, `execute_query` sets `search_path` to `schema` on the pooled
connection before running the script. Writes are refused on a read-only profile
with `code: "validation"`.

### Table designer

| Command | Args | Returns |
|---|---|---|
| `preview_table_design` | `id, database, schema, design` | `DdlPreview` |
| `apply_table_design` | `id, database, schema, design` | `DdlPreview` |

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

### Clipboard

| Command | Args | Returns |
|---|---|---|
| `copy_sql` | `request: CopySqlRequest` | `CopyTextResult` |
| `mongo_copy` | `request: MongoCopyRequest` | `CopyTextResult` |

`copy_sql` renders `INSERT` (one multi-row statement) or one `UPDATE` per row
using the dialect's identifier quoting and the same value escaper as queries
and exports. `update` needs `keys` and at least one non-key column.
`mongo_copy` renders `insertOne` / `insertMany` / `replaceOne` mongosh snippets
wrapped in `EJSON.parse`, so ObjectId, dates and binary values round-trip.
JSON and CSV copy stay in the webview.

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

### SSH tunnel (additive)

`ConnectionProfile.ssh?: SshConfig | null` and
`ConnectionInput.ssh/sshPassword/sshKeyPassphrase`. The password and key
passphrase are write-only input fields stored in the OS keychain under separate
accounts; `connections.json` never contains them.

```ts
interface SshConfig {
  enabled: boolean; host: string; port: number; username: string;
  auth: "password" | "key"; keyPath?: string | null;
  remoteHost?: string | null; remotePort?: number | null;
  hostKeyFingerprint?: string | null;
}
```

| Command | Args | Returns |
|---|---|---|
| `probe_ssh_host_key` | `input: ConnectionInput` | `{ fingerprint, algorithm }` |
| `cancel_query` | `queryId` | `{ requested: boolean }` |
| `terminate_query` | `queryId` | `{ requested: boolean }` |
| `compare_table` | `request: CompareTableRequest` | `RowDiffPreview` |
| `compare_schema` | `request: SchemaDiffRequest` | `SchemaDiffPreview` |
| `apply_diff` | `diffId` | `DiffApplyResult` |
| `backup_database` | `request: BackupRequest` | `BackupResult` |
| `restore_database` | `request: RestoreRequest` | `RestoreResult` |
| `list_jobs` / `save_job` / `delete_job` / `run_job_now` / `list_job_runs` | job(s) | jobs / run |
| `list_db_users` / `create_db_user` / `drop_db_user` / `list_grants` / `grant_privilege` / `revoke_privilege` | request structs | users / grants |
| `get_schema_graph` | `id, database, schema` | `SchemaGraph` |

`execute_query` gains an optional `queryId`. Cancelled statements reject with
`code: "cancelled"`. `TransferFormat` is now
`"csv" | "json" | "sql" | "xlsx" | "xml"`; XML uses
`<keizquery><row><col name="…">…</col></row></keizquery>` with `null="true"`
for NULL. Comparison is same-family only; data diffs need a key and are capped.
Applying a diff or restoring a dump is refused on read-only connections.
