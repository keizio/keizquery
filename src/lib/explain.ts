import type { Dialect, QueryResult } from "./ipc";

export interface PlanNode {
  id: string;
  label: string;
  summary: string;
  cost?: number;
  rows?: number;
  children: PlanNode[];
}

export interface ParsedPlan {
  root: PlanNode;
  raw: unknown;
}

function number(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function rawPlan(result: QueryResult): unknown | null {
  const row = result.rows[0];
  if (!row) return null;
  for (const cell of row) {
    if (cell.k === "json") return cell.v;
    if (cell.k === "text") {
      const text = cell.v.trim();
      if (text.startsWith("{") || text.startsWith("[")) {
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function titleCase(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function mysqlNode(key: string, value: unknown, path: string): PlanNode | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const children = value
      .map((item, index) => mysqlNode(key, item, `${path}.${index}`))
      .filter((node): node is PlanNode => node !== null);
    if (children.length === 0) return null;
    return { id: path, label: titleCase(key), summary: "", children };
  }
  if (typeof value !== "object") return null;
  const object = value as Record<string, unknown>;
  if (key === "table") {
    const name = String(object.table_name ?? "table");
    const parts = [
      object.access_type ? `access ${object.access_type}` : "",
      object.key ? `key ${object.key}` : "",
      object.possible_keys ? `possible ${object.possible_keys}` : "",
      object.filtered ? `filtered ${object.filtered}%` : "",
    ].filter(Boolean);
    return {
      id: path,
      label: name,
      summary: parts.join(" · "),
      cost: number(
        (object.cost_info as Record<string, unknown> | undefined)?.read_cost,
      ),
      rows: number(object.rows_examined_per_scan),
      children: [],
    };
  }
  const costInfo = object.cost_info as Record<string, unknown> | undefined;
  const label =
    key === "query_block" ? "Query block" : titleCase(key);
  const summary = [
    object.select_id !== undefined ? `select #${object.select_id}` : "",
    object.message ? String(object.message) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const children: PlanNode[] = [];
  const skip = new Set([
    "cost_info",
    "table_name",
    "access_type",
    "key",
    "possible_keys",
    "rows_examined_per_scan",
    "rows_produced_per_join",
    "filtered",
    "select_id",
    "message",
    "attached_condition",
    "using_index",
    "using_filesort",
    "using_temporary_table",
  ]);
  for (const [childKey, childValue] of Object.entries(object)) {
    if (skip.has(childKey)) continue;
    const child = mysqlNode(childKey, childValue, `${path}.${childKey}`);
    if (child) children.push(child);
  }
  return {
    id: path,
    label,
    summary,
    cost: number(costInfo?.query_cost) ?? number(costInfo?.prefix_cost),
    rows: number(object.rows_examined_per_scan) ?? number(object.rows_produced_per_join),
    children,
  };
}

function pgNode(plan: Record<string, unknown>, path: string): PlanNode {
  const nodeType = String(plan["Node Type"] ?? "Plan");
  const relation = plan["Relation Name"] ? String(plan["Relation Name"]) : "";
  const label = relation ? `${nodeType} · ${relation}` : nodeType;
  const startup = number(plan["Startup Cost"]);
  const total = number(plan["Total Cost"]);
  const rows = number(plan["Actual Rows"]) ?? number(plan["Plan Rows"]);
  const parts = [
    plan["Index Name"] ? `index ${plan["Index Name"]}` : "",
    plan["Join Type"] ? `join ${plan["Join Type"]}` : "",
    plan["Filter"] ? `filter ${plan["Filter"]}` : "",
    plan["Index Cond"] ? `index ${plan["Index Cond"]}` : "",
    startup !== undefined && total !== undefined
      ? `cost ${startup.toFixed(2)}..${total.toFixed(2)}`
      : "",
  ].filter(Boolean);
  const children = Array.isArray(plan.Plans)
    ? (plan.Plans as Record<string, unknown>[]).map((child, index) =>
        pgNode(child, `${path}.${index}`),
      )
    : [];
  return {
    id: path,
    label,
    summary: parts.join(" · "),
    cost: total,
    rows,
    children,
  };
}

export function parseExplain(
  result: QueryResult,
  dialect: Dialect,
): ParsedPlan | null {
  const raw = rawPlan(result);
  if (raw === null) return null;
  if (dialect === "postgres") {
    const first = Array.isArray(raw) ? raw[0] : raw;
    const plan = (first as Record<string, unknown> | undefined)?.Plan as
      | Record<string, unknown>
      | undefined;
    if (!plan) {
      return {
        raw,
        root: { id: "root", label: "Plan", summary: "", children: [] },
      };
    }
    return { raw, root: pgNode(plan, "root") };
  }
  if (Array.isArray(raw)) {
    const nodes = raw
      .map((item, index) => mysqlNode("plan", item, `root.${index}`))
      .filter((node): node is PlanNode => node !== null);
    return {
      raw,
      root:
        nodes.length === 1
          ? nodes[0]
          : { id: "root", label: "Plan", summary: "", children: nodes },
    };
  }
  const root = mysqlNode("query_block", raw, "root");
  return {
    raw,
    root: root ?? { id: "root", label: "Plan", summary: "", children: [] },
  };
}

export function maxCost(node: PlanNode): number {
  return Math.max(
    node.cost ?? 0,
    ...node.children.map((child) => maxCost(child)),
  );
}

export function nodeCount(node: PlanNode): number {
  return 1 + node.children.reduce((total, child) => total + nodeCount(child), 0);
}
