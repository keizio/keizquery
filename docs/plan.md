# keizquery — execution plan (Black Ops time box)

**Hypothesis.** A Tauri 2 desktop client with a Rust data layer can reach a usable
Navicat-class MVP for MySQL, MariaDB, PostgreSQL and MongoDB — connect, browse,
query, edit rows, design tables, import/export, and run a terminal — inside one
working session, without a server component.

**Pass criteria (all must hold).**

1. `pnpm build` (tsc + vite) exits 0, `cargo build` for the Tauri app exits 0.
2. Against real containers (MySQL 8, MariaDB 11, PostgreSQL 16, MongoDB 7):
   connect, list objects, run a SELECT, page a table, insert/update/delete a row,
   preview + apply a CREATE TABLE, export and re-import a CSV, and read documents
   in Mongo.
3. The desktop window opens and can complete one query end-to-end.

**Drop criteria.** If the Rust data layer cannot compile or cannot talk to at
least MySQL and PostgreSQL, the session is recorded as a failed experiment with
the cause; partial work is kept, not deleted.

**Time box.** One session for the vertical slice. Anything not finished is listed
as open work, not claimed.

## Work breakdown

| # | Work | Owner | Interface | Acceptance |
|---|---|---|---|---|
| 0 | Scaffold Tauri 2 + React 19 + TS, deps, contract, analysis | Tech Lead | — | template builds |
| 1 | Profile store, keychain passwords, pool cache, 10-min idle eviction | Tech Lead | `profiles.rs`, `db.rs` | save/test/connect/delete |
| 2 | Introspection: tables, views, columns, indexes, FKs for MySQL/MariaDB/PG | Tech Lead | `schema.rs` | `TableSchema` complete |
| 3 | Query execution, statement split, cell decoding, grid CRUD | Tech Lead | `query.rs` | typed cells, paging, PK writes |
| 4 | DDL preview/apply: create, add/drop/rename column, index add/drop | Tech Lead | `ddl.rs` | preview matches applied SQL |
| 5 | Terminal PTY + profile env injection | Tech Lead | `terminal.rs` | shell I/O round-trip |
| 6 | Mongo find/insert/update/delete, indexes, collections | Backend & DBA | `mongo.rs` | CRUD against Mongo 7 |
| 7 | CSV/JSON/SQL export + batch import | Backend & DBA | `transfer.rs` | round-trip row count |
| 8 | Full UI: shell, tree, tabs, editor, grid, designer, transfer dialogs, terminal | Frontend & UI/UX | `src/**` | builds; follows contract |
| 9 | Integration, Docker smoke, QA audit | Tech Lead + QA, SEC & DevOps | — | pass criteria |

## Deliberate scope limits

- No SSH tunnel, XML/Excel, ER canvas, data sync, scheduler, user management.
- PostgreSQL browsers every accessible database: `connection → database → schema
  → objects`, with a lazy pool per database and `search_path` set per execution.
- Table designer alters columns/indexes only; FKs are shown, not edited.
- Import of CSV/JSON creates a table only with text/inferred numeric columns.
- Terminal is a local PTY, not a remote shell.

## Non-negotiables

- Passwords in the OS keychain, never in `connections.json`.
- Read-only flag enforced in Rust.
- Destructive actions (drop, truncate-import) confirmed in the UI.
- Identifiers quoted per dialect; values escaped by one tested renderer (see
  `docs/architecture.md` §5 for why they are not bound).
