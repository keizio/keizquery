/*
 * Regenerate the README screenshots from the real React UI.
 *
 *   pnpm screenshots
 *
 * The script serves the built `dist/`, injects `mock-ipc.js` before the app
 * bundle starts, drives the UI with Playwright and writes seven PNGs next to this
 * file. It never opens a database connection and never needs Docker.
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = resolve(here, "../../dist");
const mock = join(here, "mock-ipc.js");
const base = "http://127.0.0.1:4173";
const viewport = { width: 1440, height: 900 };

const mime = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function serve() {
  if (!existsSync(dist)) {
    throw new Error(`Missing ${dist}. Run \`pnpm build\` first.`);
  }
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", base);
    const requested = url.pathname === "/" ? "/index.html" : url.pathname;
    const path = join(dist, decodeURIComponent(requested));
    if (!path.startsWith(dist) || !existsSync(path) || !statSync(path).isFile()) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-type": mime[extname(path)] ?? "application/octet-stream",
    });
    createReadStream(path).pipe(response);
  });
  return new Promise((resolveServer, reject) => {
    server.on("error", reject);
    server.listen(4173, "127.0.0.1", () => resolveServer(server));
  });
}

function tree(page, name) {
  return page.locator('[role="treeitem"]').filter({ hasText: name }).first();
}

function database(page, name) {
  return page.getByTitle(`database: ${name}`, { exact: true });
}

function schema(page, databaseName, schemaName) {
  return page.getByTitle(`schema: ${databaseName}.${schemaName}`, { exact: true });
}

function object(page, name) {
  return page
    .locator(".tree-row")
    .filter({
      has: page.locator(".tree-name", { hasText: new RegExp(`^${name}$`) }),
    })
    .first();
}

async function waitForApp(page) {
  await tree(page, "Production analytics").waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);
}

async function connect(page, name, firstDatabase) {
  await tree(page, name).dblclick();
  await database(page, firstDatabase).waitFor({ state: "visible" });
}

async function expandDatabase(page, name) {
  await database(page, name).dblclick();
}

async function expandSchema(page, databaseName, schemaName) {
  await schema(page, databaseName, schemaName).dblclick();
  await page.waitForTimeout(120);
}

async function newQueryFromSchema(page, databaseName, schemaName) {
  await schema(page, databaseName, schemaName).click({ button: "right" });
  await page.getByRole("menuitem", { name: "New query", exact: true }).click();
  await page.locator(".cm-content").waitFor({ state: "visible" });
}

async function menu(page, row, label) {
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}

async function shoot(page, name) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(180);
  await page.screenshot({
    path: join(here, `${name}.png`),
    animations: "disabled",
    scale: "css",
  });
  console.log(`docs/screenshots/${name}.png`);
}

async function pageFor(context) {
  const page = await context.newPage();
  await page.goto(base, { waitUntil: "networkidle" });
  await waitForApp(page);
  return page;
}

const sql = `select country,
       sum(net_revenue) as net_revenue,
       count(*) filter (where day >= current_date - 30) as recent_days
from analytics.daily_revenue
group by country
order by net_revenue desc;

select count(*) as revenue_rows
from analytics.daily_revenue;`;

const server = await serve();
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  colorScheme: "dark",
  deviceScaleFactor: 2,
  locale: "en-US",
  reducedMotion: "reduce",
  viewport,
});
await context.addInitScript({ path: mock });

try {
  {
    const page = await pageFor(context);
    await connect(page, "Production analytics", "appdb");
    await connect(page, "Billing", "billing");
    await connect(page, "Product events", "events");
    await expandDatabase(page, "appdb");
    await schema(page, "appdb", "analytics").waitFor({ state: "visible" });
    await expandSchema(page, "appdb", "analytics");
    await object(page, "daily_revenue").waitFor({ state: "visible" });
    await shoot(page, "overview");
    await page.close();
  }

  {
    const page = await pageFor(context);
    await connect(page, "Production analytics", "appdb");
    await expandDatabase(page, "appdb");
    await expandSchema(page, "appdb", "analytics");
    await newQueryFromSchema(page, "appdb", "analytics");
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type(sql, { delay: 0 });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Run all", exact: true }).click();
    await page.getByText("United States", { exact: true }).waitFor({ state: "visible" });
    await shoot(page, "query");
    await page.close();
  }

  {
    const page = await pageFor(context);
    await connect(page, "Production analytics", "appdb");
    await expandDatabase(page, "appdb");
    await expandSchema(page, "appdb", "analytics");
    await newQueryFromSchema(page, "appdb", "analytics");
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("select * from analytics.daily_revenue;", { delay: 0 });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Run all", exact: true }).click();
    await page.getByText("60790.00", { exact: true }).waitFor({ state: "visible" });
    await page.waitForTimeout(300);
    await menu(page, page.getByRole("cell", { name: "US", exact: true }), "Edit row");
    await page.getByText("Edit row", { exact: true }).waitFor({ state: "visible" });
    await shoot(page, "form");
    await page.close();
  }

  {
    const page = await pageFor(context);
    await connect(page, "Production analytics", "appdb");
    await expandDatabase(page, "appdb");
    await expandSchema(page, "appdb", "public");
    await object(page, "customers").dblclick();
    await page.getByText("Ada Lovelace", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("cell", { name: "2400.00", exact: true }).first().click();
    await shoot(page, "data-grid");
    await page.close();
  }

  {
    const page = await pageFor(context);
    await connect(page, "Production analytics", "appdb");
    await expandDatabase(page, "appdb");
    await expandSchema(page, "appdb", "analytics");
    await menu(page, object(page, "daily_revenue"), "Design table");
    await page.getByText("Columns", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Preview SQL", exact: true }).click();
    await page.getByText(/ALTER TABLE/).first().waitFor({ state: "visible" });
    await shoot(page, "designer");
    await page.close();
  }

  {
    const page = await pageFor(context);
    await connect(page, "Production analytics", "appdb");
    await expandDatabase(page, "appdb");
    await menu(page, schema(page, "appdb", "analytics"), "Show relationships");
    await page.locator('svg[aria-label^="Relationship diagram"]').waitFor({
      state: "visible",
    });
    await page.getByText("revenue_by_country", { exact: true }).waitFor({
      state: "visible",
    });
    await shoot(page, "er-diagram");
    await page.close();
  }

  {
    const page = await pageFor(context);
    await connect(page, "Product events", "events");
    await database(page, "events").dblclick();
    await object(page, "page_views").waitFor({ state: "visible" });
    await object(page, "page_views").dblclick();
    await page.getByText("/pricing", { exact: true }).first().waitFor({
      state: "visible",
    });
    await shoot(page, "mongo");
    await page.close();
  }
} finally {
  await context.close();
  await browser.close();
  await new Promise((resolveServer) => server.close(resolveServer));
}
