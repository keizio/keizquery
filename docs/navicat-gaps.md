# Navicat gaps — keizquery, 28 Nov

Snapshot of what Navicat Premium does that keizquery still does not. Status is
what the code and tests show, not a wish list.

## Shipped in this increment

| Feature | What keizquery now does |
|---|---|
| Data transfer | Copy a table to another connection in the same dialect family (MySQL/MariaDB or PostgreSQL). Create target, append or truncate, per-row fallback, result summary. No cross-engine mapping yet. |
| Explain plan | `Explain` button in the query editor: `EXPLAIN FORMAT=JSON` (MySQL/MariaDB) or `EXPLAIN (FORMAT JSON)` (PostgreSQL), rendered in the result grid. |
| Database management | Create/drop databases, schemas (PostgreSQL) and Mongo databases; drop Mongo indexes. |

## Still missing, highest value first

| # | Feature | Navicat behaviour | Gap in keizquery | Effort |
|---|---|---|---|---|
| 1 | SSH tunnel | Encrypt the database hop through a jump host; key or password auth | No tunnel; direct TCP only | M |
| 2 | TLS client certificates | Verify server CA, present client cert/key | Only SSL disable/prefer/require; no CA or client cert | S |
| 3 | ER / model designer | Canvas of tables and relations, forward/reverse engineering, export image | No canvas; table designer edits one table | L |
| 4 | Data synchronisation | Diff two tables/rows and apply only changes | Transfer copies; no diff/preview | M |
| 5 | Backup and scheduled jobs | Native dump/restore, schedule, retention | No dump/restore; only SQL export | M |
| 6 | Query parameters | `?` / `:name` prompt and bind | SQL is sent literally; no parameter prompt | S |
| 7 | Multiple result sets | One grid per statement | Only the last result set is returned | M |
| 8 | Server monitor | Process list, kill session, variables, status | Nothing | S |
| 9 | User and role management | Create users, grants, roles per engine | Nothing | M |
| 10 | Visual query builder | Drag tables, tick columns, auto-join | SQL editor only | L |
| 11 | Foreign-key editor | Edit FKs, checks, triggers in the designer | FKs shown read-only; PK changes warned | M |
| 12 | Query cancellation | Cancel the statement on the server | Stop only stops waiting; the server keeps running | S |
| 13 | Form / pivot / chart view | Browse one row as a form, pivot and chart results | Grid only | M |
| 14 | Excel / XML transfer | XLSX and XML import/export | CSV, JSON, SQL only | S |
| 15 | Schema compare | Diff two schemas, generate migration SQL | No compare | M |
| 16 | Saved queries in the tree | Named queries stored per connection | History and snippets in local storage only | S |
| 17 | Table/database rename | Rename from the tree | Not exposed; SQL only | S |
| 18 | HTTP tunnel / cloud | Reach databases through an HTTP relay, cloud sync | Out of scope for now | L |

## Recommended next three

1. **SSH tunnel + TLS certificates** — the usual reason a real user cannot
   connect at all; all connection-string work in Rust.
2. **Data sync diff** — transfer now copies everything; showing a diff before
   apply is the natural next step and reuses the transfer path.
3. **Query cancellation** — the Stop button currently lies about stopping the
   statement; a real cancel needs a per-connection cancel token.
