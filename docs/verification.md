# Verification log — keizquery MVP

Date: 2026-11-27. Machine: macOS 27.0.1, Rust 1.100, Node 24.10, pnpm 11.9.
Time box: one session. This is a prototype, not a production release.

## Pass criteria (from `docs/plan.md`)

| # | Criterion | Result |
|---|---|---|
| 1 | `pnpm build` exits 0 | **Pass** (tsc + vite, exit 0; one >500 kB chunk warning from CodeMirror/xterm) |
| 1 | `cargo build` exits 0 | **Pass** (debug build links; release app bundle builds: `keizquery.app`, 10.79 MiB) |
| 1 | Bundle | **Partial** — `.app` bundles cleanly; DMG creation failed with an AppleScript/Finder timeout because the screen was locked. `pnpm tauri build --bundles app` is clean. |
| 2 | MySQL live: connect, list, query, page, CRUD, DDL, export/import | **Pass** |
| 2 | MariaDB live: same core path | **Pass** |
| 2 | PostgreSQL live: connect, list schemas, query, CRUD, DDL identity/alter | **Pass** |
| 2 | MongoDB live: insert, find/filter/sort, update, delete, indexes, drop | **Pass** |
| 3 | Desktop window completes one query end-to-end | **Pass** — connected "Demo MySQL" (127.0.0.1:13306), expanded `keizdb`, opened `keiz_demo` (3 rows in the grid at 23 ms), ran `SELECT name, qty FROM keiz_demo ORDER BY qty DESC` in a Query tab; result 3 rows in 2 ms. |

## Live desktop checks (28 Nov)

- Connection dialog: Test connection returned "Connected in 32 ms · 8.4.13 · 5 databases visible"; Add saved it to the keychain.
- Tree: the table name rendered after fixing a real bug — MySQL 8 returns
  `information_schema.tables.table_name` as a BLOB-typed column, so the decoder
  produced an empty string and the row showed only "~3 rows". Fixed with
  `CAST(table_name AS CHAR)`; `smoke_mysql` now asserts non-empty object names.
- Data grid: `keiz_demo` opened with typed headers (`id` INT, `name` VARCHAR,
  `qty` INT, `note` TEXT), 3 rows, NULL rendered distinctly.
- Query tab: SQL typed, Run all, result grid showed `beta 12`, `gamma 7`,
  `alpha 3` with "2 ms · 1 statement".
- Dialogs, tab close, context menus and import/export were not all exercised.

## Increment: database management parity (28 Nov)

- New Rust commands `create_database` / `drop_database` for SQL connections and
  `mongo_drop_index`. MySQL/MariaDB create a database (`utf8mb4`), PostgreSQL
  creates a schema; drop uses `DROP DATABASE` or `DROP SCHEMA ... CASCADE`.
  Read-only profiles are refused in Rust.
- UI: `+` on the DATABASES/SCHEMAS header and a context-menu item for every
  engine; PostgreSQL labels say schema; drop keeps the typed-name confirmation;
  system names (mysql, sys, information_schema, performance_schema, admin,
  config, local) are disabled with a reason.
- Mongo index panel now has a working drop button (`_id_` disabled) and the
  "no drop command" note is gone.
- Live UI: created `keiz_ui_db` on MySQL through the `+` dialog (toast
  "Created database keiz_ui_db"), saw it in the tree, dropped it through the
  context menu + typed confirm (toast "Dropped database keiz_ui_db"), and it
  disappeared. PostgreSQL schema path and index drop are covered by live tests.

### Keychain hang fixed

Connecting with a saved password froze the whole command when the macOS login
keychain was locked: the stack was blocked in
`SecKeychainFindGenericPassword`, which has no timeout. Password lookup now runs
on a throwaway thread and is abandoned after 2 seconds; the connection proceeds
without the saved password instead of hanging. A locked keychain still yields a
database auth error rather than a silent freeze.

## Increment: feature gap analysis + transfer and explain (28 Nov)

- `docs/navicat-gaps.md` lists 18 Navicat features still missing, with effort and
  recommended next three (SSH tunnel/TLS, data-sync diff, real query cancel).
- **Data transfer**: `transfer_table` copies a table to a target connection in
  the same family, creating the target, appending or truncating, paging the
  source by primary key, batching inserts and falling back per row. Defaults and
  secondary indexes are not copied; cross-engine transfer is refused.
  Live test: MySQL -> MariaDB create + append + truncate re-copy = 3 rows.
  Live UI: `keiz_demo` -> `keiz_demo_copy` on the same connection, 3 rows,
  target created, 73 ms.
- **Explain**: `Explain` in the query editor wraps the SQL in
  `EXPLAIN FORMAT=JSON` (MySQL/MariaDB) or `EXPLAIN (FORMAT JSON)` (PostgreSQL).
  Live UI: plan returned `query_cost 1.55`, `using_filesort: true`.

## Increment: app icon set (28 Nov)

- Source of truth: `public/brand/keizquery-icon.svg` (1024, database cylinder as
  the K stem, two query arms, caret). The in-app `BrandMark` mirrors it.
- Regenerated every desktop asset with
  `pnpm tauri icon public/brand/keizquery-icon.svg`:
  `icon.icns` (10 sizes 16-1024), `icon.ico` (16-256), PNG 32/64/128/128@2x,
  Windows Square*Logo and StoreLogo, `icon.png` 512.
- Removed the generated `icons/android` and `icons/ios` trees: this project has
  no mobile targets yet.
- Web favicon is wired in `index.html` to the SVG plus 32 px and 180 px PNG.
- Verified: `pnpm build` exit 0; `pnpm tauri build --bundles app` exit 0
  (11.02 MiB); the bundled `Contents/Resources/icon.icns` checksum matches the
  generated file; the 32 px render still reads as a K.
- Not verified: Windows `.ico` and Linux PNG rendering on those OSes; Dock
  appearance after installing the app.

## Increment: installable macOS app (28 Nov)

- `pnpm tauri build` compiled the release app but the DMG step failed again with
  `Finder got an error: AppleEvent timed out (-1712)` inside `bundle_dmg.sh`.
- Built the DMG directly with `hdiutil` from the same `.app` plus an
  `/Applications` symlink:
  `release/keizquery-0.1.0-macos-arm64.dmg` (5.7 MB, SHA-256
  `00e1549792cc83c20910ffeadee38e4be6a1c9e08a37d739545eae31b9da9cd7`).
- Verified: DMG mounts read-only, shows `keizquery.app` and `Applications`,
  the app is arm64 and ad-hoc signed, and the packaged app launches and renders
  the brand mark. DMG unmounts cleanly.
- Not done: notarisation (needs an Apple Developer ID); first launch on another
  Mac needs right-click Open or clearing quarantine.

## Test database settings (Docker, this machine)

| Engine | Host | Port | User | Password | Database |
|---|---|---|---|---|---|
| MySQL 8.4 | 127.0.0.1 | 13306 | root | rootpw | keizdb |
| MariaDB 11 | 127.0.0.1 | 13307 | root | rootpw | keizdb |
| PostgreSQL 16 | 127.0.0.1 | 15432 | postgres | rootpw | keizdb (schema `public`) |
| MongoDB 7 | 127.0.0.1 | 17017 | — (no auth) | — | keizdb |

## What was actually run

```bash
pnpm build                          # exit 0
cd src-tauri && cargo test --lib    # 27 passed, 0 failed, 6 ignored
cd src-tauri && cargo build         # exit 0
cd src-tauri && cargo test --lib smoke -- --ignored
                                    # 6 passed, 0 failed
```

Smoke tests (`src-tauri/src/smoke.rs`, ignored by default):

- `smoke_mysql` — version/database listing, `SELECT`, designer CREATE, typed
  introspection (PK detected), insert, paged fetch, filtered fetch, update,
  ALTER add column + index, delete, drop, object listing.
- `smoke_mariadb` — same create/CRUD/alter path plus connection info.
- `smoke_postgres` — same path in schema `public`, identity column, PK,
  index introspection, ALTER, drop.
- `smoke_mongo_crud` — insert, find with filter/sort, update by `_id`, index
  list/create, delete, drop, `insertedId` shape.
- `smoke_transfer_roundtrip` — seed 3 MySQL rows, CSV export, import into a new
  inferred table, row-count check, JSON export.
- `smoke_read_only_blocks_writes` — read-only profile rejects DDL with
  `validation`.

Databases: Docker `mysql:8.4` (13306), `mariadb:11` (13307), `postgres:16`
(15432), `mongo:7` (17017), all local, throwaway containers.

## UI checks

- `src/lib/ipc.ts` calls exactly the 32 commands registered in
  `src-tauri/src/lib.rs`; set difference is empty in both directions.
- The built dev page renders in a browser: shell, sidebar empty state, keyboard
  help, status bar and the "Failed ... invoke" error banner expected outside
  Tauri. This rules out a blank-screen JavaScript failure; it does not exercise
  IPC or a database.

## Not verified

- Every remaining dialog: grid cell apply, designer apply, import/export file
  pickers, Mongo document editor, terminal PTY, context menus.
- 50,000-row export scale and PostgreSQL typed import coercion (backend note).
- MariaDB/PostgreSQL alternative auth variants; no TLS/SSH.

## Run it

The app is already running via `pnpm tauri dev`. To start it again:

```bash
cd /Users/alan/Desktop/keizquery
pnpm tauri dev
```

Connect with the settings table above.
