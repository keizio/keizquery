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
| 2 | PostgreSQL live: connect, list databases/schemas, query, CRUD, DDL identity/alter | **Pass** |
| 2 | MongoDB live: insert, find/filter/sort, update, delete, indexes, drop | **Pass** |
| 3 | Desktop window completes one query end-to-end | **Pass** — connected "Demo MySQL" (127.0.0.1:13306), expanded `keizdb`, opened `keiz_demo` (3 rows in the grid at 23 ms), ran `SELECT name, qty FROM keiz_demo ORDER BY qty DESC` in a Query tab; result 3 rows in 2 ms. |

## Increment: saved queries, rename and foreign-key editor (15 Dec)

```bash
pnpm build
# exit 0; one >500 kB chunk warning

cd src-tauri && cargo test --lib
# 99 passed, 0 failed, 17 ignored

# MySQL, MariaDB, PostgreSQL and MongoDB demo containers:
cd src-tauri && cargo test --lib smoke -- --ignored --nocapture
# 16 passed, 0 failed; the two TLS tests printed their KEIZQ_TLS_DIR hint

pnpm screenshots
# seven PNGs regenerated and reviewed
```

What the new tests cover:

- `saved.rs`: create/update, shared vs per-connection scope, duplicate name
  refusal (case-insensitive), missing profile refusal, Mongo-dialect refusal,
  sorted list, delete, deleting a connection's queries, and atomic reload.
- `rename.rs`: MySQL `RENAME TABLE`, PostgreSQL `ALTER TABLE … RENAME TO`,
  PostgreSQL database `ALTER DATABASE … RENAME TO`, MySQL database refusal,
  unchanged-name refusal, profile update, URI warning, and maintenance database
  selection. Live smoke renames a table on MySQL, MariaDB and PostgreSQL (renamed
  back before drop), and a temporary PostgreSQL database through `postgres`.
- `ddl.rs`: FK inline in `CREATE TABLE` per engine, add/drop a key, change a key,
  drop/re-add an untouched key when its column type changes (ordering: drop <
  column change < add), `SET NULL` on a NOT NULL column, duplicate names and empty
  names.
- `crud_roundtrip` now also adds a `SET NULL` FK live, reads it back with
  `ref_schema`, removes it through the designer and checks it is gone.
- MySQL FK metadata is cast to `CHAR` in the introspection query; without that,
  `referenced_table_name` and the action rules arrived as `VARBINARY` and were
  silently decoded as empty/missing. This fixes FK names and actions shown in the
  designer and ER for MySQL/MariaDB.

UI review:

- `overview.png` and `designer.png` show **Shared queries** at the root and a
  **Queries** group under the PostgreSQL connection, without pushing the shared
  group into a connection.
- `designer.png` shows the editable **Foreign keys** section with **Add foreign
  key** in place of the old read-only list.
- `form.png` keeps “Save changes” and the row form layout unchanged.

Not verified in this increment:

- Desktop clicks for Save/Rename/Delete query, opening a saved query, or editing a
  foreign key in the designer; only the Playwright screenshots and the Rust paths
  were exercised. There is no frontend test harness.
- The one-time Snippets → Shared queries migration in a real WebView; it is
  idempotent by snippet id and exercised against the mock list only.
- A live PostgreSQL database rename when another session is connected (the server
  should reject it inline), the profile-database update during a live rename (unit
  tested only), and a URI/database-name rewrite after rename (deliberately only
  warned).
- MySQL/MariaDB `SET DEFAULT` (server rejection), checks/triggers in the designer,
  and FK recreation in backup/compare/data transfer (explicitly out of scope).

## Release automation (15 Dec)

GitHub Actions now covers build and release:

- `.github/workflows/ci.yml` runs on pushes to `main`, pull requests and manual
  dispatch: `pnpm install --frozen-lockfile`, `pnpm build`, `cargo test --lib`,
  then `pnpm tauri build --bundles app` on `macos-latest`.
- `.github/workflows/release.yml` runs on `v*` tags, builds
  `aarch64-apple-darwin` and `x86_64-apple-darwin` with
  `tauri-apps/tauri-action`, and publishes both DMGs on a GitHub release with
  `contents: write` and `GITHUB_TOKEN`.
- README install instructions now point at the latest GitHub release instead of the
  ignored local `release/` DMG.

Not verified locally:

- No GitHub runner was available in this session, so neither workflow has run and no
  release asset exists yet.
- `actionlint` and a YAML linter were not installed; the workflow syntax was
  reviewed by hand only.
- The tag `v0.1.0` points at the release commit; its workflows start only after
  the push.

## Increment: Edit row in the table data tab (15 Dec)

The table data tab now exposes **Edit row** for a single-row selection. The form
stages its changed fields and the existing **Apply** writes them.

```bash
pnpm build
# exit 0; one >500 kB chunk warning

cd src-tauri && cargo test --lib
# 86 passed, 0 failed, 16 ignored (no Rust change in this increment)

pnpm screenshots
# seven PNGs; form.png still shows the query-result form and “Save changes”
```

- A temporary Playwright check (not committed) opened
  `appdb.public.customers`, selected the `Ada Lovelace` row, right-clicked,
  chose **Edit row**, and saw the form with the read-only `id` and the
  **Stage changes** button plus “Only changed fields are staged; Apply commits
  them.” The temporary screenshot was deleted afterwards.
- The item is now visible for a single-row selection even when it cannot edit, with
  the reason as its hint: read-only profile, view, schema loading/error, no primary
  key, a new row or a row staged for delete.

Not verified:

- A live staged edit from the form followed by Apply; that path is the existing
  `updateRow`, exercised by the smoke suite, not by a UI test.
- Generated/identity non-key columns, wide tables and a row deleted concurrently
  while the form is open.

## Increment: MongoDB saved password (15 Dec)

`mongodb+srv://` profiles saved before the rebuild failed with
`Kind: SCRAM failure: no password supplied`: the Keychain lookup was abandoned
after two seconds, so the driver received a URI with a user and no password.

```bash
pnpm build
# exit 0

cd src-tauri && cargo test --lib
# 86 passed, 0 failed, 16 ignored

# MongoDB demo container on 17017:
cd src-tauri && cargo test --lib smoke::smoke_mongo_crud -- --ignored --nocapture
# ok
```

- A manual probe of the saved `devapp` profile returned no password after the
  two-second limit; the item exists in the login keychain and has a 16-character
  secret.
- The lookup now waits 10 seconds so the macOS "allow access" prompt can be
  answered instead of silently connecting without the password.
- A MongoDB user with no password is now refused with `validation` and names the
  Keychain, instead of reaching the driver as `SCRAM failure`.
- The connection dialog already had a Password field in URI mode; it now requires
  that password for a new MongoDB URI whose user has no password in the URI.

Not verified:

- Answering the real Keychain prompt and completing a live `mongodb+srv://`
  SCRAM handshake (needs the user's Atlas cluster and password).
- The prompt is a macOS UI event; `cargo test` cannot drive it.

## Increment: Edit row and `mongodb+srv://` endpoint (15 Dec)

Two changes: the **Edit row** form for single-table, join-free query results, and
the `mongodb+srv://` regression where the driver received a `:27017` port.

```bash
pnpm build
# exit 0; one >500 kB chunk warning

cd src-tauri && cargo test --lib
# 85 passed, 0 failed, 16 ignored (includes 9 qtarget parser tests,
# 3 mongo_endpoint/is_srv tests and the existing suite)

cd src-tauri && cargo test --lib smoke -- --ignored --nocapture
# 15 passed, 0 failed. The two TLS tests print the KEIZQ_TLS_DIR hint and pass
# without running; the other 13 exercise MySQL, MariaDB, PostgreSQL, Mongo,
# transfer, database admin, cancellation, parameters and result sets.

pnpm screenshots
# seven PNGs regenerated; form.png reviewed
```

What the tests assert:

- `query_target` accepts `SELECT *`, plain/qualified/aliased columns, quoted
  identifiers, schema/database-qualified tables and `WHERE/ORDER/LIMIT/OFFSET`;
  it refuses joins at any depth, `GROUP BY`, `DISTINCT`, unions, derived tables,
  comma lists, expressions/aggregates/casts, `FOR UPDATE`, `INTO`, `ONLY`,
  three-part names, duplicate columns and multiple statements.
- `mongo_endpoint` keeps non-SRV endpoints, returns `None` for a direct SRV
  connection, and refuses a tunnel endpoint with `validation`; `mongo_uri` on an SRV
  profile starts with `mongodb+srv://` and contains no `:27017`; `is_srv` matches
  case-insensitively.
- The form itself is captured from the real UI with the deterministic mock; the
  dialog shows every result column, the read-only PK and typed inputs.

The existing `smoke_mysql` test now creates and drops its own `keiz_demo` fixture;
it previously depended on a table left over from an earlier manual run.

Not verified in this increment:

- A live `mongodb+srv://` connection (needs Atlas/cluster DNS and TLS); only the
  endpoint/URI construction is unit-tested.
- Desktop interaction for the form: typing, `Set NULL`, keyboard focus and the
  `affectedRows == 0` race. The write path is the already-tested `update_row`.
- Wide-table scrolling and the hidden menu item for views/joins/no-PK were reviewed
  in code and screenshots, not driven by automated UI tests.
- MongoDB document editing is unchanged (existing JSON editor).

## Increment: query parameters, result sets and TLS (14 Dec)

Three contract additions shipped together: typed query parameters, one result set
per statement, and TLS client certificates (`verify-ca` / `verify-full`).

```bash
pnpm build
# exit 0 (tsc + vite); one >500 kB chunk warning

cd src-tauri && cargo test --lib
# 72 passed, 0 failed, 16 ignored

# MySQL and PostgreSQL demo containers from the README quick start, plus:
docker run -d --name keizq-mysql-tls -e MYSQL_ROOT_PASSWORD=rootpw \
  -e MYSQL_DATABASE=keizdb -p 13406:3306 -v /tmp/keizq-tls:/certs \
  mysql:8.4 --ssl-ca=/certs/ca.pem --ssl-cert=/certs/server-cert.pem \
  --ssl-key=/certs/server-key.pem
docker exec keizq-mysql-tls mysql -uroot -prootpw \
  -e "CREATE USER 'keizq_tls'@'%' IDENTIFIED BY 'rootpw' REQUIRE X509"
docker exec keizq-mysql-tls mysql -uroot -prootpw \
  -e "GRANT ALL ON keizdb.* TO 'keizq_tls'@'%'"
docker run -d --name keizq-pg-tls -e POSTGRES_PASSWORD=rootpw \
  -e POSTGRES_DB=keizdb -p 15433:5432 -v /tmp/keizq-tls:/certs:ro \
  postgres:16 /bin/sh -c 'mkdir -p /var/lib/postgresql/certs &&
  cp /certs/ca.pem /certs/server-cert.pem /certs/server-key.pem \
  /var/lib/postgresql/certs/ &&
  chown postgres:postgres /var/lib/postgresql/certs/* &&
  chmod 600 /var/lib/postgresql/certs/server-key.pem &&
  exec docker-entrypoint.sh postgres -c ssl=on
  -c ssl_cert_file=/var/lib/postgresql/certs/server-cert.pem
  -c ssl_key_file=/var/lib/postgresql/certs/server-key.pem
  -c ssl_ca_file=/var/lib/postgresql/certs/ca.pem'

KEIZQ_TLS_DIR=/tmp/keizq-tls cargo test --lib smoke_script_multi_results -- --ignored --nocapture
# smoke_script_multi_results_mysql ... ok
# smoke_script_multi_results_postgres ... ok

cargo test --lib smoke_query_params -- --ignored --nocapture
# smoke_query_params_mysql ... ok
# smoke_query_params_postgres ... ok

KEIZQ_TLS_DIR=/tmp/keizq-tls cargo test --lib smoke_tls -- --ignored --nocapture
# smoke_tls_mysql ... ok
# smoke_tls_postgres_ca ... ok
```

The TLS PKI recipe used for those two tests (throwaway files only):

```bash
TLS=/tmp/keizq-tls; mkdir -p "$TLS"; cd "$TLS"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca-key.pem -out ca.pem \
  -days 2 -subj "/CN=keizquery test CA" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign"
for n in server client; do
  openssl req -newkey rsa:2048 -nodes -keyout "$n-key.pem" -out "$n.csr" \
    -subj "/CN=keizquery-$n"
done
printf "basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n" > server.ext
printf "basicConstraints=CA:FALSE\nextendedKeyUsage=clientAuth\n" > client.ext
openssl x509 -req -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial \
  -out server-cert.pem -days 2 -extfile server.ext
openssl x509 -req -in client.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial \
  -out client-cert.pem -days 2 -extfile client.ext
chmod 644 ./*.pem
```

What the six new tests assert:

- `smoke_script_multi_results_*`: `SELECT 1 AS a; SELECT 2 AS b` returns two
  sets, the top-level mirror is the second, no per-statement notices; the missing
  table variant resolves with the first set and `error.index == 2`, code `db`.
- `smoke_query_params_*`: `?`/`$1` and `:name` bind typed values, the scanner
  reports `positional`, `named` and `mixed`, a missing value is refused with
  `validation`, and PostgreSQL `jsonb ? 'key'` still runs.
- `smoke_tls_mysql`: `verify-full` and `verify-ca` connect with the CA and a
  `REQUIRE X509` client certificate; no client certificate is refused; a wrong CA
  is refused.
- `smoke_tls_postgres_ca`: `verify-ca` and `verify-full` connect against the
  TLS-enabled server whose certificate has `SAN IP:127.0.0.1`; a wrong CA is
  refused.

Not verified in this increment:

- PostgreSQL client-certificate authentication (`hostssl ... cert` in `pg_hba.conf`)
  is documented as a manual recipe only; it needs a custom server configuration.
- `ssh-agent` and `~/.ssh/config` remain unimplemented.
- The parameter form's behaviour was checked in the screenshot harness only, not
  driven by a desktop UI test; Rust scans, substitutes and refuses missing values
  in unit and live tests.
- `docs/screenshots/query.png` was regenerated with a two-statement script so the
  chip bar is visible; the other five PNGs were re-captured unchanged.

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

## Increment: grid selection and copy actions (30 Nov)

- Table data and MongoDB collection grids now support a rectangular selection:
  click or drag cells, shift-click to extend, click a row number for the whole
  row, right-click a column header to select that column, click `#` or press
  `⌘A` for all cells. `⌘C` copies the selection as tab-separated text.
- The right-click menu offers Copy cell/cells, Copy as CSV, Copy as JSON,
  Copy as INSERT and Copy as UPDATE. CSV, JSON and tab-separated text are
  rendered in the webview; INSERT and UPDATE use the contract's `copy_sql` and
  `mongo_copy` commands, so Rust applies the same identifier quoting and value
  escaping as queries and exports. UPDATE needs a primary key and is disabled
  when the table has none; MongoDB UPDATE sends the whole selected documents to
  `replaceOne`, and INSERT sends the selected fields.
- Selection is cleared when the page, filters, sort or row set changes, so a
  copied range never refers to stale row numbers. Selection covers the rows on
  the current page; use Export for the whole table.

Verification:

```bash
pnpm exec tsc --noEmit        # clean
pnpm build                    # exit 0
cd src-tauri && cargo test --lib
# 44 passed, 0 failed, 9 ignored (copyfmt tests included)
```

- Not checked: clicking the new menu in the packaged app. A macOS keychain
  prompt blocked the dev app from connecting with the saved profiles, so the
  grid could not be opened for a click-through. The build and TypeScript checks
  pass, and the menu uses the existing `ContextMenu` component.

## Increment: connection strings and MongoDB SRV (30 Nov)

- `ConnectionInput` gains an optional `connectionString`; Rust (`connstr.rs`)
  parses the scheme, user, host, port and database, moves a URI password to the
  keychain, and stores the sanitized URI (query parameters kept).
- Supported schemes: `mysql`, `mariadb`, `postgres`/`postgresql`, `mongodb`,
  `mongodb+srv`. `mongodb+srv` is passed through to the MongoDB driver, which
  resolves the DNS SRV/TXT records; an explicit port is rejected.
- The connection dialog has a Fields / Connection string switch, a live preview
  of the parsed host, user, database and SSL mode, and validates before invoking
  IPC. Existing profiles that came from a URI reopen in URI mode; SRV profiles
  cannot be switched back to single-host fields.
- Passwords in a URI never reach `connections.json`; the profile keeps the URI
  with the userinfo password removed.

Verification run on 30 Nov:

```bash
cd src-tauri && cargo test --lib
# 38 passed, 0 failed, 9 ignored

cd src-tauri && cargo test --lib db::live_connstr -- --ignored --nocapture
# 1 passed: mysql://, mariadb://, postgres://, mongodb:// against the local
# containers below, each opened through build_pool and reported a version.

pnpm build
# exit 0 (tsc + vite); one >500 kB chunk warning
```

- Parser tests cover MySQL/MariaDB default ports, PostgreSQL `sslmode`,
  MongoDB `tls` and IPv6, `mongodb+srv` without a port, percent-encoded
  passwords, `with_password` round-trips, invalid schemes/hosts/ports and
  multi-host URIs.
- Verified live against a MongoDB Atlas SRV cluster: pasting a
  `mongodb+srv://user:password@cluster/...` URI in the desktop dialog, testing,
  and saving connected and listed the cluster's databases. `connections.json`
  contained the same URI with the password removed (`...://user@cluster/...`),
  and the password was read back from the keychain for the connection.

## Increment: PostgreSQL multi-database browsing

- Root cause: PostgreSQL was pinned to the profile's database and `list_databases`
  actually queried `information_schema.schemata`. `pg_database` was never read.
- Backend: `list_databases` now returns every directly connectable, non-template
  `pg_database` the role can `CONNECT` to; new `list_schemas`, `create_schema` and
  `drop_schema`; `create_database`/`drop_database` now run `CREATE/DROP DATABASE`
  on PostgreSQL. Pools are keyed by `(connection, database)` and `execute_query`
  sets `search_path` to the selected schema.
- Frontend: the tree is `connection → database → schema → objects`; database and
  schema menus are split; every tab, dialog and request carries both values.
  MySQL/MariaDB/MongoDB stay one-level.
- Verified: `pnpm build`, `cargo test --lib` (56 passed) and
  `cargo test --lib smoke -- --ignored --nocapture` (9 passed, including the new
  `smoke_postgres_multi_database`: create database, create schema and table,
  insert/read, `current_schema() = app`, drop schema and database).

## Increment: database management parity (28 Nov)

- New Rust commands `create_database` / `drop_database` for SQL connections and
  `mongo_drop_index`. MySQL/MariaDB create a database (`utf8mb4`), PostgreSQL
  creates a schema; drop uses `DROP DATABASE` or `DROP SCHEMA ... CASCADE`.
  Read-only profiles are refused in Rust.
- UI: `+` on the DATABASES/SCHEMAS header and a context-menu item for every
  engine; PostgreSQL now creates databases and schemas as separate tree levels;
  drop keeps the typed-name confirmation;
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
