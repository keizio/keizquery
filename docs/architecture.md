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
- Saved queries live in `queries.json` beside it: either per connection or shared
  (`connectionId: null`). Names are required and unique within their scope,
  case-insensitively. The sidebar's Queries and Shared queries groups read this
  store; the old Snippets panel was replaced, and its localStorage snippets are
  migrated once into shared queries. History stays in localStorage.
- Passwords go to the OS keychain (`keyring` crate, service `com.keiz.query`,
  account = profile id). MariaDB and PostgreSQL use their own entries.
- A saved secret is read with a 10-second allowance for the macOS Keychain access
  prompt. A rebuilt ad-hoc app is not trusted automatically, so the connection
  dialog's Password field covers a refused read; a MongoDB user with no password
  is a `validation` error instead of a driver SCRAM failure.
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
  strings do not split. Splitting happens **before** parameter substitution, so a
  rendered value that contains `;` cannot change the statement count.
- Placeholders are scanned and substituted per dialect: `?` (MySQL/MariaDB),
  `$1..$n` (PostgreSQL) and `:name` (both). `::` casts, `:=` assignments,
  array slices and placeholders inside strings, comments or dollar quotes are
  skipped. `?` is never a PostgreSQL placeholder, so jsonb `data ? 'key'`
  keeps working. Positional and named values in one statement are refused.
- Values are typed `Cell`s rendered by the same `literal()` function as writes;
  numbers are validated and left unquoted, text is quoted and escaped, NULL
  renders `NULL`.
- Statements run in order, autocommit, one result set per attempted statement.
  There is no hidden transaction around a user's script.
- SELECT-like statements are fetched and capped (default 500, hard 5000, 20 000
  rows across all sets) with a truncation flag and notice; DML uses `execute` so
  affected rows and last insert id are real.
- A failing statement stops the script; the command resolves with the sets
  collected so far plus the failing statement index. Only pre-flight failures and
  cancellation reject. The query tab renders one chip per statement and keeps the
  failed one marked.
- Grid reads are `SELECT * ... LIMIT/OFFSET` with a parameterless `COUNT(*)`
  for the total. Sorting and filters are built from quoted identifiers and
  escaped literals.
- A result row can be edited as a form only when `query_target` proves one
  join-free `SELECT` from one table, the target is a table with a primary key
  present in the result, and the profile is writable. The form sends only changed
  columns through `update_row`, keyed by the original primary key, and updates the
  grid row in place; no transaction is opened and no full row is fetched.
- A table-data row opens the same form, but its changes enter the existing staged
  edit model and **Apply** writes them with `update_row`. New rows, deletes and
  the table-wide Apply stay inline; the form never writes on its own.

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
  `SET/DROP DEFAULT`, `COMMENT ON`. A primary-key change is still a warning.
- Foreign keys are part of the design. A changed or removed key, and an unchanged
  key whose local columns are renamed, type-changed or removed, is dropped before
  column changes and re-added after them. New tables include their keys inline.
  Referenced tables and columns are checked with `get_table_schema` (or the design
  itself for a self-reference to a new table), and `SET NULL` requires nullable
  local columns. MySQL and MariaDB cannot reference another database.
- Rename is a separate pure SQL build plus apply: tables on MySQL/MariaDB
  (`RENAME TABLE`) and PostgreSQL (`ALTER TABLE … RENAME TO`), and databases on
  PostgreSQL only (`ALTER DATABASE … RENAME TO`, run on another maintenance
  database after closing the target pool). MySQL/MariaDB database rename and view
  rename are refused. A profile database is updated to the new name; a URI that
  names the old database is only warned about. Open tab metadata is updated and
  query SQL is never rewritten.

## 7. MongoDB

- Same connection model and pool cache; the driver is the official `mongodb`
  crate.
- Documents are edited as relaxed JSON. Insert and replace preserve `_id`.
- Index and collection management are explicit commands; no schema inference.
- A `mongodb+srv://` URI is passed to the driver untouched: no port and no
  endpoint rewrite. SRV cannot be tunnelled through SSH; the dialog and the
  backend both refuse it rather than silently connecting around the tunnel.
- SQL and Mongo share the tree, tabs and connection record but not the grid:
  documents have no columns.

## 8. Terminal

`portable-pty` opens a real local PTY per session; bytes travel base64 over a
Tauri `Channel`. For a connection profile the shell receives `MYSQL_PWD`,
`PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`, or `MONGODB_URI`, so the installed
CLI works without a password on the command line or in shell history.

## 9. TLS

`sslFiles` stores paths only — never a key or passphrase. `tls.rs` reads each
file and refuses a missing, empty or wrong kind of PEM, and a client certificate
without its key, with one `validation` message before saving, testing or
connecting. Keys must be unencrypted PEM (rustls does not decrypt); a
passphrase-protected key is refused with the `openssl pkcs8` conversion.

`db.rs` applies the paths after both the parsed-URI and constructed-option
branches, so profile paths override URI parameters (`sslrootcert`, `sslca`,
`sslcert`, `sslkey`). `verify-ca` and `verify-full` are the only verifying
modes: sqlx's `require` does not check the certificate on either engine, despite
the libpq wording in its enum documentation. Through an SSH tunnel the peer is
`127.0.0.1`, so `verify-full` needs a server certificate with
`SAN IP:127.0.0.1`; `verify-ca` is the tunnel-safe mode.

## 10. Known limits (deliberate)

- No SSH agent forwarding, proxy support or TLS for MongoDB profiles.
- No separate form view, pivot or chart; **Edit row** opens a form for a
  table-data row (staged, then Apply) or a single-table, join-free query result
  with a primary key.
- A `mongodb+srv://` profile cannot use an SSH tunnel; use `mongodb://host:port`.
- No ER canvas, data sync, scheduler, user management, Excel/XML.
- PostgreSQL arrays/composites and MySQL spatial values render as text/marked
  values rather than structured editors.
- PostgreSQL backup/restore, schema compare and ER remain schema-scoped; a
  whole-database dump across every schema is not implemented.
- Query results are buffered in memory, capped at 5000 rows per set and 20 000
  rows across a script.
- Encrypted client keys need conversion; no passphrase is stored.
- Import creates text columns only when asked to infer a table.
- Rename covers tables (all SQL engines) and PostgreSQL databases; views, schemas
  and MySQL/MariaDB databases are not renamed, and query SQL/URIs are not
  rewritten.
- Query results are buffered in memory, capped at 5000 rows per set and 20 000
  rows across a script.
- Backup, schema compare and data transfer still do not recreate foreign keys.
- The terminal is local, not a remote shell.

## 11. Next phases

1. Streaming results and cancellation tokens for long queries.
2. Per-column typed binds for writes; drop literal rendering.
3. Server monitor (process list, kill session, variables and status).
4. ER canvas and forward engineering (reuses `build_ddl`).
5. Query plan visualiser per dialect.
6. Row-level diff/apply transactions (currently statement-per-change).
7. Saved-query folders/tags and Save As.
