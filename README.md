# keizquery

A desktop database client for MySQL, MariaDB, PostgreSQL and MongoDB — a
Tauri 2 clone of Navicat Premium's core workflow, built as a Black Ops
experiment.

## What it does

- Connection manager with OS-keychain passwords, colours, SSL modes and a
  read-only flag enforced in Rust.
- Add a connection from a pasted URI (`mysql://`, `mariadb://`, `postgres://`,
  `mongodb://`, `mongodb+srv://`); the password moves to the keychain and SRV
  hostnames are resolved by the MongoDB driver.
- Object tree: PostgreSQL databases → schemas → tables/views; MySQL/MariaDB and
  MongoDB databases → tables/views/collections.
- SQL editor with schema-aware autocomplete, run-all/selection, history and
  snippets.
- Data grid: server paging, filters, sort, staged edits, PK-keyed apply, cell
  viewer for JSON/text/binary. Drag or shift-click a cell range, then right-click
  to copy as CSV, JSON, INSERT or UPDATE; MongoDB collections get the same
  actions as JSON/CSV and mongosh insert/update scripts.
- Table designer: columns, indexes, engine/charset, SQL preview, apply.
- Import/export: CSV, JSON and SQL.
- MongoDB: document browser/editor with filter and sort, index create/drop and
  collection/database management.
- Database management: create and drop databases on MySQL/MariaDB, schemas on
  PostgreSQL, and databases on MongoDB, with typed confirmation.
- Terminal: real local PTY, plus a shell with the selected connection exported
  as `MYSQL_PWD` / `PG*` / `MONGODB_URI`.

## Stack

Tauri 2 · Rust (sqlx + mongodb + portable-pty) · React 19 · TypeScript ·
CodeMirror 6 · xterm.js.

Design notes: [docs/architecture.md](docs/architecture.md) ·
Navicat analysis: [docs/navicat-analysis.md](docs/navicat-analysis.md) ·
IPC contract: [docs/contract.md](docs/contract.md) ·
Plan and scope: [docs/plan.md](docs/plan.md).

## Prerequisites

- Node 20+ and pnpm
- Rust stable (`rustup`)
- macOS: Xcode command line tools; Windows: WebView2 + MSVC; Linux: WebKitGTK

## Run

```bash
pnpm install
pnpm tauri dev
```

## Build

```bash
pnpm tauri build
```

Output: `src-tauri/target/release/bundle/`.

### Install on macOS

A ready DMG is in `release/keizquery-0.1.0-macos-arm64.dmg`.

1. Open the DMG and drag **keizquery** to **Applications**.
2. First launch: if macOS says the developer cannot be verified, right-click the
   app and choose **Open**, or run
   `xattr -dr com.apple.quarantine /Applications/keizquery.app`.

The app is ad-hoc signed (Apple Silicon requires a signature) but not notarised;
notarisation needs an Apple Developer ID.

Tauri's own DMG step uses Finder AppleScript and can time out on a locked or
headless Mac. The DMG above is created with `hdiutil` from the same `.app`.

## Check

```bash
pnpm build                 # tsc + vite
cd src-tauri && cargo test # unit tests, no database needed
```

## Live smoke tests (Docker)

```bash
docker run -d --name keizq-mysql  -e MYSQL_ROOT_PASSWORD=rootpw \
  -e MYSQL_DATABASE=keizdb -p 13306:3306 mysql:8.4
docker run -d --name keizq-mariadb -e MARIADB_ROOT_PASSWORD=rootpw \
  -e MARIADB_DATABASE=keizdb -p 13307:3306 mariadb:11
docker run -d --name keizq-pg -e POSTGRES_PASSWORD=rootpw \
  -e POSTGRES_DB=keizdb -p 15432:5432 postgres:16
docker run -d --name keizq-mongo -p 17017:27017 mongo:7

cd src-tauri
cargo test --lib smoke -- --ignored --nocapture
```

The smoke suite creates and drops its own tables, checks typed decoding,
paging, CRUD, DDL create/alter, introspection and the read-only guard.

## Security notes

- Passwords live only in the OS keychain; `connections.json` holds no secrets.
  A pasted connection string is stored with its password removed.
- The renderer never opens sockets; all database access is in Rust.
- Identifiers are quoted per dialect and values pass through one escaping
  function (unit-tested); the trade-off is documented in the architecture.
- Destructive actions are confirmed in the UI; the read-only flag is enforced
  server-side as well.

## Known limits

SSH tunneling, data/schema compare, EXPLAIN plan tree, the form-based query
builder, logical backup/restore, in-app scheduled jobs, user/role management,
read-only ER diagrams and XLSX/XML transfer are implemented. SSH has no
ssh-agent or `~/.ssh/config`; scheduled jobs run only while the app is open;
logical dumps exclude views, routines, triggers, extensions and ownership; data
compare is same-family and needs a key. PostgreSQL arrays and MySQL spatial
values are shown as marked text. Query results are capped at 5000 rows. See
[docs/plan.md](docs/plan.md).
