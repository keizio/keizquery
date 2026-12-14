# Navicat gaps — keizquery, 28 Nov

Snapshot of what Navicat Premium does that keizquery still does not. Status is
what the code and tests show, not a wish list.

## Shipped in this increment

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
| 2 | TLS client certificates | Verify server CA, present client cert/key | Only SSL disable/prefer/require; no CA or client cert | S |
| 3 | ER / model designer | Canvas of tables and relations, forward/reverse engineering, export image | Shipped read-only canvas with SVG/PNG export; no forward engineering. | L |
| 4 | Data synchronisation | Diff two tables/rows and apply only changes | Shipped: PK-keyed row diff, preview and transactional apply (same family). | M |
| 5 | Backup and scheduled jobs | Native dump/restore, schedule, retention | Shipped: logical .sql dump/restore and in-app scheduler (runs while the app is open). | M |
| 6 | Query parameters | `?` / `:name` prompt and bind | SQL is sent literally; no parameter prompt | S |
| 7 | Multiple result sets | One grid per statement | Only the last result set is returned | M |
| 8 | Server monitor | Process list, kill session, variables, status | Nothing | S |
| 9 | User and role management | Create users, grants, roles per engine | Shipped: list/create/drop plus database/table grant/revoke for MySQL and PostgreSQL. | M |
| 10 | Visual query builder | Drag tables, tick columns, auto-join | Shipped: form-based SELECT builder (tables, columns, joins, filters, sort, limit). No drag canvas. | L |
| 11 | Foreign-key editor | Edit FKs, checks, triggers in the designer | FKs shown read-only; PK changes warned | M |
| 12 | Query cancellation | Cancel the statement on the server | Shipped: KILL QUERY / pg_cancel_backend, plus force terminate. | S |
| 13 | Form / pivot / chart view | Browse one row as a form, pivot and chart results | Grid only | M |
| 14 | Excel / XML transfer | XLSX and XML import/export | Shipped: XLSX and XML import/export. | S |
| 15 | Schema compare | Diff two schemas, generate migration SQL | Shipped: column/index/PK schema diff with SQL preview and transactional apply (same family). | M |
| 16 | Saved queries in the tree | Named queries stored per connection | History and snippets in local storage only | S |
| 17 | Table/database rename | Rename from the tree | Not exposed; SQL only | S |
| 18 | HTTP tunnel / cloud | Reach databases through an HTTP relay, cloud sync | Out of scope for now | L |

## Shipped in the Navicat-gap increment

SSH tunneling, server-side cancellation, data and schema compare, EXPLAIN plan
tree, form-based query builder, logical backup/restore, in-app scheduled jobs,
user/role management, read-only ER canvas, and XLSX/XML transfer.

Remaining follow-ups: TLS client certificates, query parameters, multiple result
sets, server monitor, FK editing, form/pivot/chart views and HTTP/cloud tunnel.
