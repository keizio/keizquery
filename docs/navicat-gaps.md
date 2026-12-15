# Navicat gaps — keizquery, 14 Dec

Snapshot of what Navicat Premium does that keizquery still does not. Status is
what the code and tests show, not a wish list.

## Shipped in this increment

| Feature | What keizquery now does |
|---|---|
| Query parameters | `?` (MySQL/MariaDB), `$1..$n` (PostgreSQL) and `:name` (both) are scanned, prompted with typed values, then rendered by the same tested escaper. |
| Multiple result sets | One result set per attempted statement, with a chip bar, per-statement rows/affected/time and a failed-statement marker. |
| TLS client certificates | `verify-ca` / `verify-full`, CA and client cert/key paths per SQL profile, unencrypted PEM only. |

## Shipped earlier

| Feature | What keizquery now does |
|---|---|
| Data transfer | Copy a table to another connection in the same dialect family (MySQL/MariaDB or PostgreSQL). Create target, append or truncate, per-row fallback, result summary. No cross-engine mapping yet. |
| Explain plan | `Explain` button in the query editor: `EXPLAIN FORMAT=JSON` (MySQL/MariaDB) or `EXPLAIN (FORMAT JSON)` (PostgreSQL), rendered in the result grid. |
| Database management | Create/drop databases, schemas (PostgreSQL) and Mongo databases; drop Mongo indexes. |
| PostgreSQL multi-database browsing | The tree is `database → schema → objects`; every database the role can connect to is listed, and each gets a lazy pool. MySQL/MariaDB/MongoDB keep one level. |

## Still missing, highest value first

| # | Feature | Navicat behaviour | Gap in keizquery | Effort |
|---|---|---|---|---|
| 1 | SSH tunnel | Encrypt the database hop through a jump host; key or password auth | Shipped: password/key tunnel, TOFU host-key pinning. No ssh-agent or ~/.ssh/config. | M |
| 2 | TLS client certificates | Verify server CA, present client cert/key | Shipped: `verify-ca`/`verify-full`, CA and client cert/key paths (unencrypted PEM). | S |
| 3 | ER / model designer | Canvas of tables and relations, forward/reverse engineering, export image | Shipped read-only canvas with SVG/PNG export; no forward engineering. | L |
| 4 | Data synchronisation | Diff two tables/rows and apply only changes | Shipped: PK-keyed row diff, preview and transactional apply (same family). | M |
| 5 | Backup and scheduled jobs | Native dump/restore, schedule, retention | Shipped: logical .sql dump/restore and in-app scheduler (runs while the app is open). | M |
| 6 | Query parameters | `?` / `:name` prompt and bind | Shipped: `?` / `$n` / `:name` prompt with typed values. | S |
| 7 | Multiple result sets | One grid per statement | Shipped: per-statement sets with a chip bar; partial failure keeps earlier sets. | M |
| 8 | Server monitor | Process list, kill session, variables, status | Nothing | S |
| 9 | User and role management | Create users, grants, roles per engine | Shipped: list/create/drop plus database/table grant/revoke for MySQL and PostgreSQL. | M |
| 10 | Visual query builder | Drag tables, tick columns, auto-join | Shipped: form-based SELECT builder (tables, columns, joins, filters, sort, limit). No drag canvas. | L |
| 11 | Foreign-key editor | Edit FKs, checks, triggers in the designer | Shipped: FK add/change/remove in the designer with paired local/referenced columns, ON DELETE/UPDATE actions and referenced-column loading. Checks and triggers are not edited. | M |
| 12 | Query cancellation | Cancel the statement on the server | Shipped: KILL QUERY / pg_cancel_backend, plus force terminate. | S |
| 13 | Form / pivot / chart view | Browse one row as a form, pivot and chart results | Partial: **Edit row** form for table-data rows (staged) and single-table, join-free query results with a PK; no separate form view, pivot or chart. | M |
| 14 | Excel / XML transfer | XLSX and XML import/export | Shipped: XLSX and XML import/export. | S |
| 15 | Schema compare | Diff two schemas, generate migration SQL | Shipped: column/index/PK schema diff with SQL preview and transactional apply (same family). | M |
| 16 | Saved queries in the tree | Named queries stored per connection | Shipped: `queries.json` per connection plus shared queries migrated from old snippets; save/rename/delete/open. | S |
| 17 | Table/database rename | Rename from the tree | Shipped: table rename on MySQL/MariaDB/PostgreSQL and PostgreSQL database rename, with SQL preview. MySQL/MariaDB database rename, views and schemas are refused. | S |
| 18 | HTTP tunnel / cloud | Reach databases through an HTTP relay, cloud sync | Out of scope for now | L |

## Shipped in the Navicat-gap increment

SSH tunneling, server-side cancellation, data and schema compare, EXPLAIN plan
tree, form-based query builder, logical backup/restore, in-app scheduled jobs,
user/role management, read-only ER canvas, XLSX/XML transfer, query parameters,
multiple result sets, TLS client certificates, **Edit row** for table data and
single-table query results, saved queries in the tree, rename objects, foreign-key
editing and the `mongodb+srv://` endpoint fix.

Remaining follow-ups: server monitor, pivot/chart views and HTTP/cloud tunnel. A
`mongodb+srv://` connection still cannot use an SSH tunnel.
