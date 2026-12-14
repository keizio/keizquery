# README overhaul: comprehensive guide + real screenshots

## Goal

Turn the 121-line README into the front door of the project: a scannable,
feature-complete English README with a visual tour generated from the real React
UI. Keep every claim tied to shipped code or `docs/`; no invented features,
license or badges that cannot be verified.

The README should let a new reader answer in under a minute:

1. What is keizquery, and how is it different from Navicat/DBeaver?
2. What can I do with it today?
3. How do I install it and connect to a database in five minutes?
4. Where are the design, contract, limits and contribution rules?

## Current state

- `README.md` is accurate but terse: a bullet list, a stack line, install notes,
  a Docker smoke recipe, security notes and known limits.
- There are no application screenshots. The only images are brand icons and icon
  variants under `public/brand/` and `docs/brand/`.
- The app has a polished dark UI, a welcome/document shell, a recursive
  PostgreSQL `database → schema → objects` tree, query, data, designer, ER and
  Mongo tabs, plus transfer, compare, backup, jobs and users dialogs.
- The PostgreSQL multi-database increment just landed, so the README must describe
  the two-level PostgreSQL tree, not the old "schemas only" model.
- There is no license file in the repository. Do not add a license section or a
  license badge.

## Decisions

- **Language: English.** Match the app UI, code comments and `docs/`.
- **Screenshot source: deterministic mock-IPC capture.** Add a docs-only
  Playwright harness that stubs Tauri IPC with seeded demo data and captures the
  real React UI. No Docker, live server, Screen Recording permission or manual
  connection setup is required, and the screenshots can be regenerated later.
- **Screenshot set: six PNGs**, covering the shell/tree, query results, data grid,
  table designer, ER diagram and MongoDB documents.
- **Viewport: 1440×900**, 2× device scale factor, captured at CSS scale so files
  stay sharp but small enough to commit. Use `<img width="49%">` pairs in README
  and a full-width hero.
- **Demo data is clearly labeled as demo data.** Never imply the screenshots show
  a real customer database.
- **Keep the README implementation-focused.** Architecture, contract and scope
  details live in `docs/`; README links to them instead of duplicating long prose.

## Deliverables

1. Rewritten `README.md`.
2. New `docs/screenshots/mock-ipc.js` (plain JavaScript mock of the Tauri IPC).
3. New `docs/screenshots/capture.mjs` (Playwright capture script + tiny static
   server).
4. New `docs/screenshots/README.md` (regeneration instructions and inventory).
5. `package.json`: add `playwright` as a devDependency and a `screenshots`
   script.
6. Six PNGs in `docs/screenshots/`:
   - `overview.png`
   - `query.png`
   - `data-grid.png`
   - `designer.png`
   - `er-diagram.png`
   - `mongo.png`

Do not modify application source, Rust, contracts or docs beyond the files above.

## Mock IPC harness

`docs/screenshots/mock-ipc.js` runs before the app bundle via
`page.addInitScript`. It defines `window.__TAURI_INTERNALS__` with:

```js
window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => route(cmd, args),
  transformCallback: (callback) => { /* id + register */ },
  unregisterCallback: (id) => { /* delete */ },
};
```

`route` is a pure in-memory switch with zero delays and no randomness. Every
return value must match the TypeScript shapes in `src/lib/ipc.ts`, including the
new `schema` fields. Unhandled commands return an empty but type-correct value or
a clear rejected `IpcError`, never `undefined`.

### Seeded state

Connections:

| id | name | dialect | database | notes |
|---|---|---|---|---|
| `pg-prod` | Production analytics | postgres | `appdb` | ssh enabled, ssl require, amber |
| `pg-stage` | Staging | postgres | `staging` | connected in overview only |
| `mysql-billing` | Billing | mysql | `billing` | |
| `mongo-events` | Product events | mongodb | `events` | |

PostgreSQL `pg-prod`:

- databases: `appdb`, `reporting`, `staging`
- `appdb` schemas: `analytics`, `audit`, `public`
- `reporting` schemas: `public`
- `staging` schemas: `public`
- `appdb.analytics`: tables `daily_revenue`, `events`, `session_funnel`,
  `user_signups`; view `revenue_by_country`
- `appdb.public`: tables `customers`, `orders`, `order_items`, `products`
- `reporting.public`: tables `quarterly_summary`, `kpi_snapshot`

MySQL `mysql-billing` databases: `billing`, `information_schema`, `mysql`, `sys`.
`billing` tables: `invoices`, `payments`, `subscriptions`.

MongoDB `mongo-events` databases: `events`. Collections: `page_views`, `clicks`.

### Command map needed by the capture

| Command | Return |
|---|---|
| `app_info` | `{ version: "0.1.0", platform: "macos" }` |
| `list_connections` | the four profiles above |
| `connect_connection` | correct `ConnectionInfo` per dialect (`namespaceLabel: "schema"` for PG) |
| `list_databases` | actual databases for PG, MySQL and Mongo |
| `list_schemas` | schemas for `pg-prod` databases; empty elsewhere |
| `list_objects` | seeded objects for the selected database/schema |
| `get_table_schema` | seeded columns/indexes/FKs for `customers`, `daily_revenue`, `invoices` |
| `fetch_rows` | deterministic `TablePage` for `customers` and `daily_revenue`, honoring limit/offset |
| `execute_query` | typed `QueryResult` for the revenue SQL used in the screenshot |
| `preview_table_design` | a deterministic `DdlPreview` for the designer |
| `get_schema_graph` | five tables and their relationships for `appdb.analytics` |
| `mongo_find` | three extended-JSON `page_views` documents |
| `mongo_list_indexes` | `_id_` plus a JSON index |

Use typed `Cell` values, not raw strings, for numbers (`{k:"int",v:"..."}`),
booleans, timestamps and NULLs, so the grid shows the same styles as production.

### Demo data shape

`customers` columns: `id int`, `name varchar`, `email varchar`, `country varchar`,
`plan varchar`, `mrr numeric`, `created_at timestamp`. Seed 8–10 recognizably fake
rows (Ada Lovelace, Grace Hopper, etc.) with sensible plans and MRR values.

`daily_revenue` columns: `day date`, `country varchar`, `gross_revenue numeric`,
`refunds numeric`, `net_revenue numeric`, `orders int`.

Revenue query for the query screenshot:

```sql
select country,
       sum(net_revenue) as net_revenue,
       count(*) filter (where day >= current_date - 30) as recent_days
from analytics.daily_revenue
group by country
order by net_revenue desc;
```

Return six country rows with typed decimals and integers. The query tab header and
sidebar must visibly show `appdb / analytics` to prove the new PostgreSQL
two-level tree.

## Capture workflow

`docs/screenshots/capture.mjs` must:

1. Serve the built `dist/` with a tiny `node:http` static server on `4173`.
2. Launch Chromium from Playwright, create a 1440×900 context at device scale
   factor 2, add `mock-ipc.js` through `addInitScript`, load `http://127.0.0.1:4173`.
3. Disable animations and the blinking caret, and wait for fonts/rows before each
   capture.
4. Capture each scenario with a fresh page or a clean reload so state cannot leak
   between screenshots.
5. Close the browser and server on success and failure.

Screenshot inventory:

| File | Scenario | Key UI |
|---|---|---|
| `overview.png` | connect the three SQL connections, expand `pg-prod → appdb → analytics` | brand header, DATABASES/SCHEMAS tree, welcome document |
| `query.png` | right-click `analytics`, New query, paste the revenue SQL, Run all | CodeMirror editor, typed result grid, `appdb / analytics` header |
| `data-grid.png` | double-click `appdb.public.customers` | data grid, sorted MRR, filter input, staged/total footer |
| `designer.png` | right-click `analytics.daily_revenue`, open the table designer | column rows, types, PK/index badges, SQL preview button |
| `er-diagram.png` | right-click `analytics`, Show relationships | table cards and FK edges for `appdb.analytics` |
| `mongo.png` | connect `mongo-events`, expand `events`, double-click `page_views` | document browser, JSON tree, index list |

Use accessible locators (`getByRole`, text, aria labels) before CSS classes. Wait
for the exact seeded string visible in each shot, not fixed sleeps longer than
necessary. Reuse mock data between scenarios through the in-memory router.

## README outline

Write the README in this order:

1. **Centered header**
   - Brand icon from `public/brand/keizquery-icon-192.png` at ~96 px.
   - Name, one-sentence pitch, engine line.
   - Static badges: version 0.1.0, Tauri 2, Rust stable, React 19, platform
     macOS/Windows/Linux. Do not add a license badge.
2. **Hero screenshot**
   - `overview.png`, full width, linked to the PNG.
   - Caption says it is a demo workspace.
3. **What it is / why it exists**
   - A Navicat-style client built from one Rust data layer and one React shell.
   - Four engines, one window; no Electron; renderer never opens a socket.
   - Short "good fit if you..." list: PostgreSQL multi-database browsing, typed
     grids, safe credentials, compact bundle.
4. **Feature tour with screenshots**
   - PostgreSQL databases and schemas (`query.png` and/or tree callout).
   - Query editor and typed results (`query.png`).
   - Editable data grid (`data-grid.png`).
   - Table designer and DDL preview (`designer.png`).
   - Relationships and ER (`er-diagram.png`).
   - MongoDB documents and indexes (`mongo.png`).
   - Transfer/compare/backup/jobs/users/terminal as a text bullet block (no more
     screenshots needed).
5. **Feature matrix**
   - A compact table with rows for connections/security, object tree, SQL, grid,
     designer, transfer, compare, ops, Mongo and terminal; a column per engine or
     a "what you get" column. Call out PostgreSQL database → schema explicitly.
6. **Install**
   - macOS DMG path `release/keizquery-0.1.0-macos-arm64.dmg`; Gatekeeper note;
     not notarised, ad-hoc signed.
   - Build from source: prerequisites, `pnpm install`, `pnpm tauri dev`,
     `pnpm tauri build`, bundle output path.
   - Windows/Linux build from source; no prebuilt claim.
7. **Quick start**
   - Docker demo databases (keep the current commands; mark them demo only).
   - Add a connection / paste a URI.
   - Expand PostgreSQL `appdb` and `analytics`; run the revenue query.
   - Open a table, filter, stage an edit, apply with the PK.
   - Open the designer, preview/apply DDL.
   - Open the ER diagram and a Mongo collection.
8. **Keyboard shortcuts**
   - Table from `App.tsx`: ⌘K, ⌘T, ⌘W, ⌘↵, ⇧⌘↵, ⌘J and Windows equivalents.
9. **Security model**
   - Keychain-only passwords, sanitized URIs, SSH tunnel and TOFU host keys,
     SSL modes, no renderer sockets, read-only enforced in Rust, destructive
     confirmations, logical dump exclusions.
10. **Project layout**
    - Short tree of `src/`, `src-tauri/src/`, `docs/`, `docs/screenshots/`,
      `public/brand/`.
11. **Development and tests**
    - `pnpm build`, `cd src-tauri && cargo test`, Docker smoke recipe,
      `pnpm screenshots`.
    - State that `pnpm build` is the typecheck.
12. **Known limits and roadmap**
    - Current known limits from `docs/plan.md`: no TLS client certs,
      no ssh-agent/config, no query parameter prompts, only last result set,
      no server monitor, no FK editing in the designer, no form/pivot/chart view,
      logical dumps exclude views/routines/triggers/extensions/ownership,
      arrays/spatial values as text, 5000-row query cap, scheduled jobs only
      while the app is open.
    - Link `docs/navicat-gaps.md` for the full gap list.
13. **Docs index**
    - `docs/architecture.md`, `docs/contract.md`, `docs/plan.md`,
      `docs/verification.md`, `docs/navicat-analysis.md`,
      `docs/navicat-gaps.md`, `docs/icon.md`, `docs/screenshots/README.md`.
14. **Contributing**
    - Contract-first workflow: change `docs/contract.md` and both halves together.
    - Run checks and regenerate screenshots.
    - No license claim.

Keep the README honest: describe 0.1.0 as an experiment, not a production-hardened
client. Mention that screenshots use deterministic demo data.

## Validation

- `pnpm build` still passes after adding the screenshot script; Playwright files
  live outside `tsconfig` include and must not affect `tsc`.
- `pnpm screenshots` produces all six PNGs; each is 1440×900, non-empty and shows
  the seeded text/rows.
- Manually review each PNG at 100% and at README card width for legibility.
- Verify all README relative links and image paths resolve from the repo root.
- Cross-check every README claim against `docs/plan.md`, `docs/verification.md`
  and `src/lib/ipc.ts`; remove anything unshipped.
- Confirm `docs/screenshots/mock-ipc.js` is not imported by the app bundle and
  `pnpm build` output is unchanged apart from lockfile updates.
- Run `cd src-tauri && cargo test` only if the implementation touched Rust; by
  plan it does not.

## Risks and explicit out of scope

- **Mock drift:** the mock is a screenshot-only harness and can drift from the real
  IPC contract. Keep it under `docs/screenshots/`, note that it is not used by the
  app, and update it when `ipc.ts` changes.
- **Playwright install size:** `playwright` plus Chromium is a large dev
  dependency, but only for docs; do not ship it in the app bundle.
- **Screenshot file size:** capture at CSS scale and avoid GIFs; if a PNG exceeds
  ~400 KB, downscale with the platform image tool rather than committing a huge
  file.
- **Fake data confusion:** label the screenshots as demo data and never use real
  customer emails/names.
- **Out of scope:** light theme, animated GIFs, video, OS window chrome in
  screenshots, changing app behavior, adding a license, rewriting `docs/`.
