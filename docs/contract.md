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
export type SslMode =
  | "disable"
  | "prefer"
  | "require"
  | "verify-ca"
  | "verify-full";

export interface SslFiles {
  caPath: string | null;          // PEM CA / chain used for verification
  clientCertPath: string | null;  // PEM client certificate
  clientKeyPath: string | null;   // unencrypted PEM private key
}

export interface ConnectionProfile {
  id: string;
  name: string;
  dialect: Dialect;
  host: string;
  port: number;
  username: string;
  database: string | null;
  ssl: SslMode;
  sslFiles?: SslFiles | null;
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
  sslFiles?: SslFiles | null;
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

export interface QueryParams {
  positional?: Cell[];           // nth ? (MySQL) or $n (PostgreSQL, index n-1)
  named?: Record<string, Cell>;  // :name
}

export interface QueryParameters {
  positional: number;   // highest positional index used, 0 when none
  named: string[];      // unique names, first-appearance order
  mixed: boolean;       // positional and named in the same statement
}

export interface QueryError {
  index: number;        // 1-based statement index that failed
  code: string;         // same codes as IpcError
  message: string;
}

export interface QueryTarget {
  database: string;
  schema: string;
  table: string;
  /** Source columns in select-list order; null for `SELECT *`. */
  columns: string[] | null;
}

export interface ResultSet {
  index: number;        // 1-based statement index in the script
  sql: string;          // statement text as executed (parameters substituted)
  columns: ResultColumn[];
  rows: Cell[][];
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | null;
  durationMs: number;
  truncated: boolean;   // per-set cap or row budget reached
  error: QueryError | null;
}

export interface QueryResult {
  columns: ResultColumn[];       // mirrors the last successful set
  rows: Cell[][];
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | null;
  durationMs: number;            // wall time for the whole script
  statements: number;            // statements attempted
  notices: string[];
  results: ResultSet[];
  error: QueryError | null;      // first failed statement, null on success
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
  refSchema: string;
  refTable: string;
  refColumns: string[];
  onDelete: string | null;
  onUpdate: string | null;
}

export interface SavedQuery {
  id: string;
  connectionId: string | null; // null = shared query
  name: string;
  sql: string;
  database: string | null;
  schema: string | null;
  dialect: Dialect | null; // null = any SQL
  updatedAt: string; // ISO-8601
}

export interface SavedQueryInput {
  id?: string | null; // set = update
  connectionId?: string | null;
  name: string;
  sql: string;
  database?: string | null;
  schema?: string | null;
  dialect?: Dialect | null;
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

export interface ForeignKeyDesign {
  name: string;
  originalName: string | null;
  columns: string[];
  refSchema: string | null; // current schema when null
  refTable: string;
  refColumns: string[];
  onDelete: string | null; // default NO ACTION
  onUpdate: string | null;
}

export interface TableDesign {
  name: string;
  originalName: string | null; // null = create, set = alter
  columns: ColumnDesign[];
  indexes: IndexDesign[];
  foreignKeys: ForeignKeyDesign[];
  comment: string | null;
  engine: string | null; // MySQL only
  charset: string | null; // MySQL only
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
the DNS SRV/TXT records; an explicit port is rejected, the profile's parsed default
port is display-only, and the URI is never rewritten with a host or port. It cannot
be combined with an SSH tunnel (`validation`); use `mongodb://host:port` for a
tunnel. Multi-host `mongodb://host1,host2` URIs are not supported by the
single-host profile model.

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
| `scan_query_parameters` | `id, sql` | `QueryParameters` |
| `query_target` | `id, database, schema, sql` | `QueryTarget \| null` |
| `execute_query` | `id, database, schema, sql, limit?, queryId?, params?` | `QueryResult` |
| `fetch_rows` | `id, database, schema, table, query: RowQuery` | `TablePage` |
| `insert_row` | `id, database, schema, table, values: Record<string, Cell>` | `WriteResult` |
| `update_row` | `id, database, schema, table, values, key` | `WriteResult` |
| `delete_row` | `id, database, schema, table, key` | `WriteResult` |

`execute_query` splits the script into statements, runs them in order and returns
one result set per attempted statement. `limit` (default 500, max 5000) caps each
SELECT set. On PostgreSQL, `execute_query` sets `search_path` to `schema` on the
pooled connection before running the script. Writes are refused on a read-only
profile with `code: "validation"`.

- Statements are split **before** parameters are substituted, so a rendered value
  that contains `;` cannot change the statement count. Statements that still
  contain a placeholder after substitution are refused with `validation` and name
  the missing key. Supplied values no statement uses are reported as a notice.
- A failing statement stops the script and resolves with the sets collected so far
  plus `error` (first failure). Pre-flight failures, a failed connection and
  cancellation still reject with `IpcError`; cancellation drops partial sets.
- Retained rows across sets are capped at 20 000. Later SELECT sets keep their
  `columns`, get `rows: []`, `truncated: true` and one notice.

### Query parameters

`scan_query_parameters` splits the script exactly like `execute_query` and reports
the placeholders of the dialect, without touching a database:

- MySQL/MariaDB: `?` (positional) and `:name` (named).
- PostgreSQL: `$1`..`$n` (positional) and `:name` (named). `::` casts, `:=`
  assignments, jsonb `?` and placeholders inside strings, comments or dollar quotes
  are not parameters.
- Positional and named placeholders in one statement set `mixed: true`; running
  such a statement is refused.
- Values are typed `Cell`s. `Text`, `Bool`, `Time`, `Uuid`, `Json` and `Bytes`
  render through `literal()`; `Int`, `Dec` and `Float` are rendered unquoted after
  numeric validation; `Null` renders `NULL`.

### Updatable query results

`query_target` parses one result set's SQL without touching the database and
returns the table a row editor may update, or `null`. It accepts exactly one
`SELECT` from one table with no `JOIN` anywhere, no
`UNION/INTERSECT/EXCEPT/GROUP BY/HAVING/DISTINCT`, no CTE, `INTO`, `FOR
UPDATE/SHARE` or derived table, and a select list of `*`, `alias.*` or plain
columns with optional aliases. `WHERE`, `ORDER BY`, `LIMIT` and `OFFSET` are
allowed. A MySQL `db.table` and a PostgreSQL `schema.table` are accepted; three
parts are refused. `columns` is `null` for `*` and the source columns in
select-list order otherwise. PK, view and read-only checks belong to the caller
and are not part of this command.

### Saved queries and rename

| Command | Args | Returns |
|---|---|---|
| `list_saved_queries` | — | `SavedQuery[]` |
| `save_saved_query` | `query: SavedQueryInput` | `SavedQuery` |
| `delete_saved_query` | `id` | `()` |
| `preview_rename_object` | `id, database, schema, objectKind, name, newName` | `DdlPreview` |
| `apply_rename_object` | `id, database, schema, objectKind, name, newName` | `DdlPreview` |

`save_saved_query` trims the name and requires it non-empty and unique
case-insensitively within its scope (the same connection, or shared), excluding the
query being updated. `connectionId` must name an existing profile. An update keeps
the id and sets `updatedAt` to now; no secret is stored. Queries come back sorted
by name case-insensitively. `list_saved_queries` returns every query; deleting a
connection removes its queries.

`preview_rename_object` is pure SQL plus profile warnings; `apply_rename_object`
refuses a read-only profile, runs on the target table's pool or, for a PostgreSQL
database, on another maintenance database after closing the old database's pool, and
updates a profile whose `database` is the old name. A connection string that names
the old database is warned about, not rewritten. Tables rename on MySQL/MariaDB and
PostgreSQL; databases rename on PostgreSQL only; other kinds and MySQL/MariaDB
database rename are refused with `validation`.

In `TableDesign`, foreign keys are compared by name. A new table creates its foreign
keys inline. For an existing table, removed or changed foreign keys, and unchanged
foreign keys whose local columns are renamed, type-changed or removed, are dropped
before column changes; new or re-added ones are added after column and index
changes. `SET NULL` requires nullable local columns. Referenced tables and columns
are validated with `get_table_schema`, except a self-reference to a new table uses
the design's columns. `ForeignKeyInfo.refSchema` is the same database on MySQL.

### TLS client certificates

`sslFiles` carries paths only; no secret and no passphrase is stored with it.

| mode | MySQL / MariaDB | PostgreSQL |
|---|---|---|
| `disable` | no TLS | no TLS |
| `prefer` | TLS if available, unverified | TLS if available, unverified |
| `require` | TLS required, unverified | TLS required, unverified |
| `verify-ca` | chain checked against `caPath` and system roots | same |
| `verify-full` | `verify-ca` plus host name (`VerifyIdentity`) | `verify-ca` plus host name |

- `clientCertPath` and `clientKeyPath` must be supplied together; a key must be
  an unencrypted PEM (`BEGIN PRIVATE KEY`, `BEGIN RSA PRIVATE KEY` or
  `BEGIN EC PRIVATE KEY`). Encrypted keys are refused with `validation`.
- `sslFiles` is refused with `disable` and on MongoDB connections. Paths are
  validated when saved, tested and connected, and are machine-local.
- URI profiles keep `sslrootcert`/`sslca`, `sslcert` and `sslkey` working through
  sqlx's own parser; `sslFiles` overrides them when set.
- Through an SSH tunnel the TLS peer is `127.0.0.1`, so `verify-full` needs a
  server certificate with `SAN IP:127.0.0.1`; `verify-ca` is the tunnel-safe mode.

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
