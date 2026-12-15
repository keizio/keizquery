<div align="center">
  <img src="public/brand/keizquery-icon-192.png" width="96" alt="keizquery icon">
  <h1>keizquery</h1>
  <p><strong>A desktop database client for MySQL, MariaDB, PostgreSQL and MongoDB.</strong><br>
  Tauri 2 · Rust · React 19 · one window, four engines.</p>
  <p>
    <img alt="Version 0.1.0" src="https://img.shields.io/badge/version-0.1.0-f2b45a">
    <a href="https://github.com/keizio/keizquery/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/keizio/keizquery/actions/workflows/ci.yml/badge.svg"></a>
    <a href="https://github.com/keizio/keizquery/releases/latest"><img alt="Release" src="https://github.com/keizio/keizquery/actions/workflows/release.yml/badge.svg"></a>
    <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8DB">
    <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-000000">
    <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB">
    <img alt="macOS, Windows and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-6e7681">
  </p>
</div>

<a href="docs/screenshots/overview.png">
  <img src="docs/screenshots/overview.png" alt="keizquery with a PostgreSQL connection expanded to databases, schemas and tables" width="100%">
</a>

*Screenshots use a deterministic demo workspace: fictional connections,
`example.com` addresses and seeded rows. No live customer data is shown.*

## What it is

keizquery is a Navicat-style database client built as a Black Ops experiment. It
puts four engines behind one object tree, one editor and one data grid, while the
Rust core owns every socket, statement, secret and destructive action.

Good fit if you want:

- real PostgreSQL `database → schema → table` browsing, not one fixed database;
- one connection list for MySQL, MariaDB, PostgreSQL and MongoDB;
- typed grids that distinguish `NULL`, empty strings, JSON, binary, decimals and
  timestamps;
- a Tauri webview rather than an Electron shell;
- credentials in the OS keychain and a read-only flag enforced outside the UI.

## Feature tour

### PostgreSQL databases, schemas and objects

<a href="docs/screenshots/query.png">
  <img src="docs/screenshots/query.png" alt="PostgreSQL query tab for appdb.analytics with a typed result grid" width="100%">
</a>

A PostgreSQL connection expands to every database the signed-in role can connect
to, then to the schemas inside each database, then to tables and views. Opening a
tab pins the database **and** schema; queries run with that schema on the session
`search_path`, and `appdb / analytics` is visible in the document header. MySQL,
MariaDB and MongoDB keep the familiar one-level `database → objects` tree.

### Query editor and typed results

The SQL editor is CodeMirror 6 with dialect-aware keywords, schema autocomplete and
multiple statements. Run all, run only the selection, explain, cancel, terminate
the server session, save history, and save named queries into the tree. Results
decode into typed cells
rather than strings, so decimals stay exact and `NULL` never becomes an empty
string.

### Query parameters, result sets and TLS

A script with `?` (MySQL/MariaDB), `$1..$n` (PostgreSQL) or `:name` prompts for
typed values before it runs — text, number, boolean or `NULL` — and renders them
through the same escaping as every write. A script that returns several result
sets shows a chip per statement with its row or affected count; a statement that
fails keeps the sets before it and is marked in the bar.

SQL profiles can verify the server and present a client certificate: set
`verify-ca` or `verify-full` and point **TLS certificates** at a PEM CA, client
certificate and unencrypted client key. Paths are stored, never the key or a
passphrase.

### Edit a row as a form

<a href="docs/screenshots/form.png">
  <img src="docs/screenshots/form.png" alt="Edit row form for a single-table PostgreSQL query result with a read-only primary key" width="100%">
</a>

In a table's data tab, select a row and right-click **Edit row**; in a query tab,
right-click a result cell from a single-table, join-free `SELECT`. Every column
appears as a typed field; the primary key stays read-only, `NULL` has its own toggle
and binary values are read-only. A query result saves only the fields you changed,
keyed by the primary key, and updates that row in place. A table-data form stages
only the changed fields, and **Apply** writes them; both are disabled with a reason
for views, tables without a primary key and read-only profiles.

### Saved queries, rename and foreign keys

- Each connection has a **Queries** group in the tree, and **Shared queries** lives
  at the root. They come from `queries.json` beside your connections, so they
  survive a fresh WebView and can be opened on another machine. The old Snippets
  panel is gone; its localStorage entries migrate once to shared queries. The
  toolbar Save icon prompts for a name on a new query and saves a linked query
  directly; right-click a query to rename, delete or copy it.
- Right-click a table or PostgreSQL database → **Rename…** shows the exact SQL
  before applying. MySQL/MariaDB databases, views and schemas are not renamed;
  query SQL is not rewritten and the app tells you so. Open table, designer, ER and
  query tabs update their database/schema/table names where they can.
- The table designer now edits foreign keys: paired local and referenced columns,
  **Load columns** from the referenced table, ON DELETE/UPDATE actions, and inline
  `SET NULL` nullability checks. DDL drops changed or touched keys before changing
  columns and adds them afterwards. Backup, compare and data transfer still do not
  recreate foreign keys.

### Editable data grid

<a href="docs/screenshots/data-grid.png">
  <img src="docs/screenshots/data-grid.png" alt="Editable customers data grid with primary-key rows and typed cells" width="100%">
</a>

Server-side paging, filters, column sorting, staged edits and primary-key-keyed
apply. A double-click edits a cell; the row is staged and only sent when you
apply. Drag or shift-click a range, then right-click to copy as CSV, JSON, INSERT
or UPDATE. Views and read-only profiles cannot stage writes. Long text, JSON,
binary and images open in a cell viewer.

### Table designer and DDL

<a href="docs/screenshots/designer.png">
  <img src="docs/screenshots/designer.png" alt="Table designer for appdb.analytics.daily_revenue with a SQL preview" width="100%">
</a>

Columns, types, defaults, nullability, primary keys, unique flags, indexes and
comments. Preview the dialect-correct DDL before applying it. The designer uses
`CREATE TABLE` or `ALTER TABLE` with the selected database and schema, and
invalidates cached table metadata afterwards.

### Relationships and ER diagrams

<a href="docs/screenshots/er-diagram.png">
  <img src="docs/screenshots/er-diagram.png" alt="Read-only ER diagram of appdb.analytics with primary keys and foreign-key edges" width="100%">
</a>

A read-only graph for one schema: tables, columns, primary keys and foreign keys.
Drag nodes, zoom, and export SVG or PNG. Diagrams are capped at the first 200
tables and never modify the database.

### MongoDB documents and indexes

<a href="docs/screenshots/mongo.png">
  <img src="docs/screenshots/mongo.png" alt="MongoDB document browser for events.events.page_views" width="100%">
</a>

Collection tabs with JSON filters and sort, paging, document copy, JSON editing,
insert/update/delete and index creation or removal. Collections and databases can
be created, renamed or dropped from the tree.

### Everything else

- **Data transfer:** CSV, JSON, SQL, XLSX and XML import/export, with target
  database and schema selection.
- **Compare:** row diffs and schema diffs with preview and apply.
- **Backup and restore:** logical dumps for MySQL/MariaDB and schema-scoped dumps
  for PostgreSQL.
- **Scheduled jobs, users and roles:** local job scheduler and role/privilege tools.
- **Terminal:** a real local PTY plus a shell with the selected connection
  exported as `MYSQL_PWD`, `PG*` or `MONGODB_URI`.

## Capability matrix

| Area | MySQL / MariaDB | PostgreSQL | MongoDB |
|---|---|---|---|
| Connections | host/port, SSL, SSH | host/port, SSL, SSH, URI | URI, SRV; no SRV + SSH |
| Object tree | database → tables/views | database → schema → tables/views | database → collections |
| SQL editor | ✓ | ✓ schema-aware | — |
| Query parameters | `?` and `:name` | `$n` and `:name` | — |
| Result sets | one per statement | one per statement | — |
| Row form editor | table row + single-table `SELECT` | table row + single-table `SELECT` | document JSON editor |
| TLS certificates | CA + client cert | CA + client cert | URI `tls` only |
| Typed data grid | ✓ staged edits | ✓ staged edits | document grid |
| Table designer | columns, indexes, FKs | columns, indexes, FKs | index manager |
| Saved queries | per connection + shared | per connection + shared | — |
| Rename | tables | tables + databases | collections |
| Import/export | CSV/JSON/SQL/XLSX/XML | CSV/JSON/SQL/XLSX/XML | JSON/CSV + mongosh scripts |
| Compare | rows and schema | rows and schema | copy only |
| Backup/restore | logical dump | schema-scoped dump | — |
| Users/roles | MySQL accounts | PostgreSQL roles | — |
| ER diagram | schema-level | schema-level | — |

## Architecture

```mermaid
flowchart LR
  subgraph UI["React webview"]
    Tree[Object tree]
    Query[SQL editor]
    Grid[Data grid]
    Designer[Table designer]
    Ops[Transfer · compare · jobs · terminal]
  end
  UI -->|Tauri IPC| Core
  subgraph Core["Rust core"]
    Pools[Lazy per-database pools]
    Secrets[Keychain · SSH · TLS]
    SQL[sqlx · mongodb · portable-pty]
  end
  Core --> MySQL[(MySQL / MariaDB)]
  Core --> PG[(PostgreSQL)]
  Core --> Mongo[(MongoDB)]
```

The webview never opens a socket. The renderer calls typed Tauri commands; Rust
owns connections, pools, SSH tunnels, escaping, read-only checks and filesystem
work. PostgreSQL gets one lazy pool per `(connection, database)`, and every query
sets `search_path` to its schema. See
[docs/architecture.md](docs/architecture.md) and the binding IPC contract in
[docs/contract.md](docs/contract.md).

## Install

### macOS

Ready-to-install DMGs for Apple Silicon and Intel Macs are attached to the
[latest GitHub release](https://github.com/keizio/keizquery/releases/latest).

1. Open the DMG and drag **keizquery** to **Applications**.
2. First launch: if macOS says the developer cannot be verified, right-click the
   app and choose **Open**, or run
   `xattr -dr com.apple.quarantine /Applications/keizquery.app`.

The release apps are ad-hoc signed (Apple Silicon requires a signature) but not
notarised; notarisation needs an Apple Developer ID. The
[release workflow](.github/workflows/release.yml) builds both DMGs on a GitHub
macOS runner, so the local Finder/AppleScript DMG timeout no longer matters.

### Build from source

Prerequisites:

- Node 20+ and pnpm
- Rust stable (`rustup`)
- macOS: Xcode command line tools; Windows: WebView2 + MSVC; Linux: WebKitGTK

```bash
pnpm install
pnpm tauri dev     # development
pnpm tauri build   # release bundle
```

Output: `src-tauri/target/release/bundle/`.

### Release

CI runs `pnpm build`, `cargo test --lib` and a Tauri app bundle on every push to
`main` and pull request. To publish, push a version tag:

```bash
git tag v0.1.0
git push origin v0.1.0
```

[`.github/workflows/release.yml`](.github/workflows/release.yml) builds
`aarch64-apple-darwin` and `x86_64-apple-darwin` DMGs and publishes them on a
GitHub release. No signing secrets are required.

## Quick start

### Try it with Docker

The `rootpw` password and demo databases below are for local play only — never use
them for anything real.

```bash
docker run -d --name keizq-mysql  -e MYSQL_ROOT_PASSWORD=rootpw \
  -e MYSQL_DATABASE=keizdb -p 13306:3306 mysql:8.4
docker run -d --name keizq-mariadb -e MARIADB_ROOT_PASSWORD=rootpw \
  -e MARIADB_DATABASE=keizdb -p 13307:3306 mariadb:11
docker run -d --name keizq-pg -e POSTGRES_PASSWORD=rootpw \
  -e POSTGRES_DB=keizdb -p 15432:5432 postgres:16
docker run -d --name keizq-mongo -p 17017:27017 mongo:7
```

### Connect and browse

1. Click **+** in the connection sidebar, or paste a `mysql://`, `mariadb://`,
   `postgres://`, `mongodb://` or `mongodb+srv://` URI. Passwords move to the OS
   keychain.
2. Double-click a connection to connect. Expand a PostgreSQL database, then a
   schema, then a table. All databases the role can connect to are listed, not just
   the one in the profile.
3. Double-click a table to open the data grid, or right-click a schema and choose
   **New query**.
4. Run a query with <kbd>⌘↵</kbd>; select part of it and press
   <kbd>⇧⌘↵</kbd> to run the selection only.
5. Put `?` (MySQL/MariaDB) or `$1` (PostgreSQL) in the SQL and run it once: a
   parameter form asks for typed values. The **Parameters** button reopens it.

```sql
select country,
       sum(net_revenue) as net_revenue,
       count(*) filter (where day >= current_date - 30) as recent_days
from analytics.daily_revenue
group by country
order by net_revenue desc;

select count(*) as revenue_rows
from analytics.daily_revenue;
```

6. Right-click a table and choose **Design table** to change columns or indexes,
   or a schema and **Show relationships** for the ER diagram.
7. Open the terminal with <kbd>⌘J</kbd>; it exports the active connection as
   `MYSQL_PWD`, `PG*` or `MONGODB_URI` and never prints the password.

## Keyboard shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Command palette | <kbd>⌘K</kbd> | <kbd>Ctrl K</kbd> |
| New query tab | <kbd>⌘T</kbd> | <kbd>Ctrl T</kbd> |
| Close active tab | <kbd>⌘W</kbd> | <kbd>Ctrl W</kbd> |
| Run all SQL | <kbd>⌘↵</kbd> | <kbd>Ctrl ↵</kbd> |
| Run selection | <kbd>⇧⌘↵</kbd> | <kbd>Shift Ctrl ↵</kbd> |
| Terminal drawer | <kbd>⌘J</kbd> | <kbd>Ctrl J</kbd> |

## Security model

- Passwords live only in the OS keychain; `connections.json` stores no secret.
  A pasted URI is stored with its password removed.
- The renderer never opens sockets; all database and filesystem access is in Rust.
- SSL modes are `disable`, `prefer`, `require`, `verify-ca` and `verify-full`.
  `verify-ca`/`verify-full` are the only modes that check the certificate;
  sqlx's `require` does not, despite its libpq-style name. CA and client
  certificate/key are PEM **paths**; keys must be unencrypted and no passphrase
  is stored. Behind an SSH tunnel the TLS peer is `127.0.0.1`, so `verify-full`
  needs a server certificate with `SAN IP:127.0.0.1` — use `verify-ca` there.
- Query parameter values are typed and rendered by the same escaping function as
  writes; there is no raw SQL escape hatch. A rendered value can never change the
  statement count because splitting happens first.
- SSH tunnels use host-key trust on first use; there is no `ssh-agent` or
  `~/.ssh/config` integration.
- Identifiers are quoted per dialect and values pass through one unit-tested escaping
  function.
- The read-only flag is enforced in Rust, not only in the UI.
- Destructive actions (drop table/database/schema/collection) require typed
  confirmation; system schemas are refused.
- Logical dumps exclude views, routines, triggers, extensions and ownership.

## Project layout

```text
src/                    React 19 UI, state, CodeMirror and grid
src-tauri/src/          Rust core: db, query, schema, ddl, transfer, compare…
src-tauri/src/smoke.rs  Live Docker smoke suite
docs/                   Architecture, contract, plan, verification, icon
docs/screenshots/       Generated README images and mock IPC fixture
public/brand/           App icon and web assets
release/                Local DMG output (ignored)
```

## Development and tests

```bash
pnpm install
pnpm build                 # tsc + vite (this is the typecheck)
cd src-tauri && cargo test  # Rust unit tests, no database needed
```

Live smoke tests with Docker:

```bash
# start the four containers from the quick start above, then
cd src-tauri
cargo test --lib smoke -- --ignored --nocapture
```

The TLS smoke tests need the throwaway PKI recipe in
[docs/verification.md](docs/verification.md): it generates a CA, a server
certificate with `SAN IP:127.0.0.1` and a client certificate, starts MySQL and
PostgreSQL TLS containers on ports 13406/15433, and runs with
`KEIZQ_TLS_DIR=/tmp/keizq-tls`.

The suite creates and drops its own objects and checks typed decoding, paging,
CRUD, DDL create/alter, introspection, multi-database PostgreSQL browsing, the
read-only guard, parameters, several result sets, partial script failure and TLS
verification with a client certificate.

Regenerate the README screenshots:

```bash
pnpm exec playwright install chromium   # first run only
pnpm screenshots
```

See [docs/screenshots/README.md](docs/screenshots/README.md).

## Known limits

These are real limits of 0.1.0, not a wish list:

- No `ssh-agent` or `~/.ssh/config`; SSH is password or key file with TOFU host
  keys.
- A client key must be unencrypted PEM; no passphrase is stored.
- After installing a rebuilt ad-hoc app, macOS may ask once to allow Keychain
  access; approve it, or enter the password in the connection dialog so the saved
  secret is replaced. A MongoDB user with no password is a clear error, not
  `SCRAM failure`.
- A `mongodb+srv://` URI cannot use an SSH tunnel; use `mongodb://host:port` for a
  tunnel.
- Query positional values are bound per statement; a `?`/`$n` prompt asks once
  and remembers values for the open tab only.
- No separate form view, pivot or chart; **Edit row** opens a form for a
  table-data row (staged, then Apply) or a single-table, join-free query result
  with a primary key.
- No server monitor or visual explain tree.
- Saved queries are in `queries.json`; history stays in localStorage. The former
  Snippets localStorage entries migrate once to shared queries.
- Rename handles tables on all SQL engines and PostgreSQL databases. Views, schemas
  and MySQL/MariaDB databases are not renamed; query SQL and database URIs are not
  rewritten.
- Backup, schema compare and data transfer still do not recreate foreign keys;
  checks and triggers are not edited in the designer.
- PostgreSQL backup/restore, schema compare and ER are schema-scoped. A whole
  database dump across every schema is not implemented.
- Logical dumps exclude views, routines, triggers, extensions and ownership.
- Data compare is same-family only and needs a key.
- PostgreSQL arrays and MySQL spatial values render as marked text.
- Query results are capped at 5000 rows; scheduled jobs run only while the app is
  open.
- Screenshots use a deterministic demo workspace, not a live server.

See [docs/plan.md](docs/plan.md) and
[docs/navicat-gaps.md](docs/navicat-gaps.md) for the full scope and roadmap.

## Documentation

| Document | Purpose |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Module map, data flow, trade-offs |
| [docs/contract.md](docs/contract.md) | Binding Tauri IPC types and commands |
| [docs/plan.md](docs/plan.md) | Increments, scope and limits |
| [docs/verification.md](docs/verification.md) | What was tested and how |
| [docs/navicat-analysis.md](docs/navicat-analysis.md) | Navicat workflow analysis |
| [docs/navicat-gaps.md](docs/navicat-gaps.md) | Remaining parity gaps |
| [docs/icon.md](docs/icon.md) | Icon source and platform assets |
| [docs/screenshots/README.md](docs/screenshots/README.md) | Screenshot regeneration and inventory |

## Contributing

This is an experiment, and the docs are the contract. Change
[docs/contract.md](docs/contract.md) and both halves together, keep the read-only
and escaping invariants, run the checks above, and regenerate the screenshots when
the UI changes. There is no license file in this repository.
