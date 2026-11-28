# Navicat Premium — UI, editor, table and feature analysis

Reference product: Navicat Premium (PremiumSoft), the multi-engine database client.
This is a feature/UI analysis for a clone, based on the publicly documented product
surface and the standard interaction model of the 15/16/17 line. It is **not** a
pixel copy and was not produced from a licensed install; no Navicat assets, icons,
strings or code are reused.

## 1. Information architecture

Navicat is a single-window, connection-first tool:

```
┌ window chrome: menu / main toolbar ────────────────────────────────┐
│ connection pane │ object toolbar                                   │
│ (tree)          │ tab strip: [table data] [query] [designer] ...    │
│                 ├──────────────────────────────────────────────────┤
│                 │ editor / grid / diagram                          │
│                 │                                                  │
│                 ├──────────────────────────────────────────────────┤
│                 │ message log / status bar                         │
└─────────────────┴──────────────────────────────────────────────────┘
```

- **Left: connection tree.** Connection → database/schema → object groups
  (Tables, Views, Functions, Queries, Users, Models). Right-click is the primary
  verb surface: open, design, new query, import, export, dump, copy, delete.
  Connections can be coloured and grouped; a filter box narrows the tree.
- **Right: document area.** Every object opens as a tab (table data, table
  designer, query, view, ER model, user). Tabs are closable, reorderable, and
  overflow into a list. Tabs are independent; several can point at one object.
- **Bottom: messages.** Execution time, affected rows, warnings, errors. The
  status bar repeats the essentials.
- **Toolbar is context-sensitive.** It changes with the active tab: grid verbs
  for a table, Run/Explain for a query, Save/Preview for a designer.

Clone consequence: the shell is a tree + tabbed MDI, not a page router. Query
tabs must survive connection-switching in the tree.

## 2. The object tree

Per engine the object groups differ:

| Engine | Groups shown |
|---|---|
| MySQL / MariaDB | Tables, Views, Functions, Procedures, Events, Queries, Users |
| PostgreSQL | Schemas, Tables, Views, Functions, Sequences, Types, Queries, Users |
| MongoDB | Databases, Collections, Views, Indexes, GridFS |

Node state (expanded, selection) is remembered per connection. Double-click opens
the default view (table data, collection documents). F2/rename and Delete act on
the selected node with confirmation for destructive actions.

## 3. Table data grid (the most-used surface)

Navicat's grid is a spreadsheet over a page of rows, not a live mirror of the
whole table:

- Server-side paging (`LIMIT/OFFSET`, page size selectable), total row count.
- Column headers show type and PK marker; drag to reorder; right-click to
  hide/show columns; per-column sort; multi-column sort.
- Filter builder: column + operator + value rows, combined AND/OR; raw WHERE
  escape hatch.
- Inline edit with a dirty-row marker; commit/cancel per row; "Apply" sends the
  minimal `UPDATE ... WHERE <pk>`; inserts and deletes are staged the same way.
- Cell viewers by type: text (long-text modal), JSON tree, image/blob preview,
  hex, date/time picker, NULL vs empty string distinction.
- FK cells navigate to the referenced row; copy as CSV/INSERT/JSON; paste block
  into the grid; duplicate row; row count and execution time in the status bar.
- No PK → read-only grid with an explicit warning (cannot address a row safely).

Clone consequence: the grid must stage changes and generate a single-row
statement keyed by the primary key. Editing a table without a PK is blocked.

## 4. Table designer

Two-pane form: column list on top, per-column property panel below, plus tabs for
Indexes, Foreign Keys, Checks, Triggers, Options (engine, charset, collation,
comment).

- Column row: name, type, length/precision, nullable, default, PK, auto-increment,
  unique, comment, move up/down.
- Save produces DDL, with a **SQL preview** before apply. Navicat shows the
  statement and lets the user copy it; apply runs in a transaction where the
  engine supports transactional DDL (PostgreSQL yes, MySQL no).
- Reverse engineering: open an existing table, edit, diff to `ALTER`.
- ER/model designer is a separate canvas: drag tables, draw relations, forward
  engineer to DDL, reverse engineer from a schema, export an image/diagram.

Clone consequence: designer state is a pure data model; DDL generation is a
separate, testable function per dialect. MVP covers columns + indexes; FK and ER
canvas are explicit later work.

## 5. Query editor

- Tabbed SQL editor, syntax highlighting, schema-aware autocomplete (tables,
  columns, functions, keywords), bracket matching, comment toggle.
- Run selection / run all (⌘R), Explain, Explain Analyze; commit/rollback controls
  when autocommit is off.
- Multiple result sets: one grid per statement; messages tab for DML.
- Query parameters (`?` / `:name`) with a value prompt; saved queries live in the
  tree and can be scheduled.
- History with timestamp, duration, rows, and the SQL; favourite/pin.
- Snippets library; export result grid directly.

Clone consequence: reuse the grid component for results. Split statements in
Rust, return the last result set plus a per-statement summary. History is local.

## 6. Import / export

Export wizard: table or query → format (CSV, TXT, JSON, XML, SQL, Excel) →
delimiter/encoding/header/quote options → destination file/table → run with a
progress log.

Import wizard: file → format → delimiter/header/encoding → target table (existing
or created from the file) → column mapping → mode (append / truncate) → run with
an error log and row counts. Failures are reported per row, not as one opaque
error.

Clone consequence: CSV/JSON/SQL first. Import must be parameterized and
transactional per batch, with a created-table path for CSV/JSON.

## 7. Other Navicat features (context, not MVP)

- Data transfer and data synchronisation between two connections, with a diff
  preview.
- Backup/restore and scheduled jobs (mysqldump/pg_dump wrappers or native).
- User/role management, server monitor, process list, server variables.
- Visual query builder (drag tables, tick columns, auto-join).
- Form view, pivot/chart view, ER diagram, model sync.
- SSH tunnel / SSL / SOCKS proxy, HTTP tunnel.
- Navicat Cloud / On-Prem collaboration, AI assistant in newer versions.

## 8. What the clone keeps

Keep the interaction model that makes Navicat fast: connection tree + tabs,
double-click to data, right-click verbs, staged grid edits, SQL preview in the
designer, one import/export wizard shape.

Deliberately not cloned in the MVP: Excel/XML formats, SSH tunnelling, scheduled
backups, user management, data sync, visual query builder, ER canvas, cloud
collaboration. Those are listed in `docs/plan.md` as later phases.

## 9. Clone-specific additions

- **Terminal panel** (requested): a real local PTY, plus a "terminal for this
  connection" mode that exports the profile as `MYSQL_PWD` / `PG*` / `MONGODB_URI`
  environment variables so `mysql`, `psql` and `mongosh` work without retyping a
  password on the command line.
- **Flat, keyboard-first UI**: command palette (⌘K), connection switcher, and
  every destructive action behind a typed/confirmed dialog.
- **Read-only connection flag** enforced in Rust, not only in the UI.
