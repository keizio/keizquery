# keizquery — architecture

## 1. Stack decision

| Option | Why not |
|---|---|
| Electron + node drivers | 120 MB+ runtime, Node DB drivers inside the renderer's trust boundary, weaker process isolation |
| Web app + server | Needs a server and a tunnel; a database client must reach private hosts |
| Tauri 1 | Superseded; Tauri 2 is the current stable line |
| **Tauri 2 + Rust** | Native window, ~10–20 MB bundle, drivers and credentials stay outside the webview, one binary per OS |

Rust owns every socket. The React renderer only ever sees JSON-shaped values and
cannot open a database connection, read a password, or call a shell directly.

```
┌──────────────────────────── webview (React) ────────────────────────────┐
│ tree · tabs · CodeMirror SQL · grid · designer · xterm.js               │
│                        src/lib/ipc.ts (typed invoke)                    │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ Tauri IPC (commands + PTY channel)
┌───────────────────────────────┴─────────────────────────────────────────┐
│ Rust core                                                               │
│  profiles ── keychain (OS credential store)                             │
│  db       ── sqlx pools (MySQL/MariaDB/PostgreSQL) · mongodb client     │
│  schema   ── information_schema / pg_catalog introspection              │
│  query    ── statement split · typed cell decode · paged reads · CRUD   │
│  ddl      ── create/alter diff → SQL preview → apply                    │
│  transfer ── CSV/JSON/SQL export · batched import                       │
│  terminal ── portable-pty + profile env injection                       │
└─────────────────────────────────────────────────────────────────────────┘
```

## 2. Connections and secrets

- Profiles live in `connections.json` under the app data directory, mode 0600.
  No password is ever written there.
- Passwords go to the OS keychain (`keyring` crate, service `com.keiz.query`,
  account = profile id). MariaDB and PostgreSQL use their own entries.
- The pool cache is keyed by profile id on MySQL/MariaDB/MongoDB and by
  `(profile id, database)` on PostgreSQL, so each accessible database gets its
  own lazy pool. Entries are closed after 10 minutes idle and on disconnect,
  profile delete, or before `DROP DATABASE`.
- `readOnly` is enforced in Rust for queries, grid writes, DDL and import — the
  UI flag is a second gate, not the gate.

## 3. Typed values

Every cell crosses IPC as a tagged union instead of raw JSON:

```
{k:"null"} {k:"int",v:"9223372036854775807"} {k:"dec",v:"1234.50"}
{k:"float",v:1.5} {k:"bool",v:true} {k:"text",v:"..."} {k:"json",v:{...}}
{k:"bytes",v:"<base64>"} {k:"time",v:"2026-11-27T09:00:00"} {k:"uuid",v:"..."}
```

This keeps 64-bit integers, exact decimals, binary blobs, and NULL distinct from
an empty string — the four things a naive JSON pipe loses. The Rust decoder maps
engine type names to these variants; unknown types fall back to text and are
marked, never silently dropped.

## 4. Query execution

- A script is split on `;` with a tokenizer that respects quotes, `--`/`#`
  comments, block comments and PostgreSQL dollar quotes. Semicolons inside
  strings do not split.
- Statements run in order, autocommit, and the last result set is returned with
  a per-statement notice line. There is no hidden transaction around a user's
  script.
- SELECT-like statements are fetched and capped (default 500, hard 5000) with a
  truncation notice; DML uses `execute` so affected rows and last insert id are
  real.
- Grid reads are `SELECT * ... LIMIT/OFFSET` with a parameterless `COUNT(*)`
  for the total. Sorting and filters are built from quoted identifiers and
  escaped literals.

## 5. Why values are rendered, not bound

Grid writes and imports must address arbitrary tables with arbitrary column
sets. `sqlx` binds are statically typed, so a dynamic gateway cannot bind a
boxed value without a per-column type match. The alternative — rendering a
literal — is safe only with strict escaping, which this code centralises:

- identifiers are quoted per dialect (backticks vs double quotes, doubling the
  quote character);
- strings double `'`; MySQL additionally doubles backslashes;
- numbers are validated against `[0-9+-.eE]`;
- binary is `X'..'` (MySQL) or `decode('..','hex')` (PostgreSQL);
- every write path passes through the same `literal()` function, which is
  unit-tested.

This is the trade-off to review before production: read paths could be moved to
real binds with per-column typing later without changing the contract.

## 6. Schema and DDL

- MySQL/MariaDB: `information_schema` (tables, columns, statistics,
  key_column_usage). MySQL 8 returns some of those columns as BLOB, so text
  columns are `CAST(... AS CHAR)`.
- PostgreSQL: `information_schema` for columns/PKs, `pg_index` and
  `pg_constraint` for indexes and foreign keys (correct for expression and
  composite indexes).
- PostgreSQL browsers are `connection → database → schema → objects`. The API
  takes both `database` (a `pg_database` name) and `schema` (its namespace).
  Expanding a database lists its schemas lazily; expanding a schema lists its
  objects. MySQL/MariaDB/MongoDB keep one level and pass the database as
  `schema`. `execute_query` sets `search_path` to the selected schema on the
  pooled connection before running the script.
- The designer is a pure data model. `build_ddl` diffs it against the live
  schema and returns statements plus warnings. Apply runs exactly the previewed
  statements; a failure reports the statement index and text.
- MySQL column changes use `MODIFY`/`CHANGE` with the full definition; PG uses
  `RENAME COLUMN`, `ALTER COLUMN TYPE`, `SET/DROP NOT NULL`,
  `SET/DROP DEFAULT`, `COMMENT ON`. Primary-key and foreign-key edits are
  warnings, not silent no-ops.

## 7. MongoDB

- Same connection model and pool cache; the driver is the official `mongodb`
  crate.
- Documents are edited as relaxed JSON. Insert and replace preserve `_id`.
- Index and collection management are explicit commands; no schema inference.
- SQL and Mongo share the tree, tabs and connection record but not the grid:
  documents have no columns.

## 8. Terminal

`portable-pty` opens a real local PTY per session; bytes travel base64 over a
Tauri `Channel`. For a connection profile the shell receives `MYSQL_PWD`,
`PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, or `MONGODB_URI`, so the installed
CLI works without a password on the command line or in shell history.

## 9. Known limits (deliberate)

- No SSH tunnel, TLS client certificates, or proxy support yet.
- No ER canvas, data sync, scheduler, user management, Excel/XML.
- PostgreSQL arrays/composites and MySQL spatial values render as text/marked
  values rather than structured editors.
- PostgreSQL backup/restore, schema compare and ER remain schema-scoped; a
  whole-database dump across every schema is not implemented.
- Query results are buffered in memory, capped at 5000 rows.
- Import creates text columns only when asked to infer a table.
- The terminal is local, not a remote shell.

## 10. Next phases

1. SSH tunnel + TLS certificates (both are connection-string work, not UI work).
2. Streaming results and cancellation tokens for long queries.
3. Per-column typed binds for writes; drop literal rendering.
4. ER canvas and forward engineering (reuses `build_ddl`).
5. Query plan visualiser per dialect.
6. Row-level diff/apply transactions (currently statement-per-change).
