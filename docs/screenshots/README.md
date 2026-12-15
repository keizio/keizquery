# README screenshots

The PNGs in this directory are generated from the real React UI. They are not
marketing mock-ups and they are not screenshots of a live customer database: a
deterministic Tauri IPC stub (`mock-ipc.js`) is injected before the app bundle
loads, so the tree, grid, designer and diagrams render seeded demo data without a
server, Docker or macOS Screen Recording permission.

## Regenerate

```bash
pnpm install
pnpm exec playwright install chromium
pnpm screenshots
```

`pnpm screenshots` builds `dist/`, starts a small local static server, drives the
UI with Playwright at 1440×900 and writes the PNGs next to this file. It never
opens a socket to a database.

## Inventory

| File | UI | Demo data |
|---|---|---|
| `overview.png` | PostgreSQL `Production analytics → appdb → analytics` tree and the empty-document welcome | four demo connections; three connected |
| `query.png` | schema-aware SQL editor and typed result grid | revenue by country in `appdb.analytics` |
| `form.png` | **Edit row** form for one result row, PK read-only | `appdb.analytics.daily_revenue`, first row |
| `data-grid.png` | editable table grid | `appdb.public.customers`, eight demo rows |
| `designer.png` | table designer with SQL preview | `appdb.analytics.daily_revenue` |
| `er-diagram.png` | read-only relationship diagram | `appdb.analytics` graph |
| `mongo.png` | MongoDB document browser with filter/sort and index actions | `events.events.page_views` |

The demo data is deliberately fictional (`example.com`, invented customer names and
numbers). It is never a copy of a real customer, table or query.

## Keeping the mock honest

`mock-ipc.js` mirrors the command names, argument shapes and `Cell` encodings in
`src/lib/ipc.ts` and `docs/contract.md`. When the contract changes:

1. Update the real Rust command or TypeScript type first.
2. Update `mock-ipc.js` in the same change.
3. Run `pnpm screenshots` and review the seven images.
4. Commit the PNGs with the code change so the README never points at a stale UI.

The mock is only imported by `capture.mjs`; the application bundle does not
reference it. It is not a test double for correctness, only a stable visual
fixture. The live smoke suite in `src-tauri/src/smoke.rs` is the source of truth
for behaviour.

## Editing notes

- Keep the viewport at 1440×900 and `deviceScaleFactor: 2` with CSS-scale
  screenshots; files stay under ~150 KB and text stays crisp.
- Disable animations and wait for the seeded row/text before each capture.
- Do not include real host names, credentials, emails, customer names or data.
- If a screenshot needs a new scenario, add it to `capture.mjs` and this table.
