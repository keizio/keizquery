import { useMemo, useState } from "react";
import { Plus, Trash, WandSparkles, X } from "lucide-react";
import type { Dialect } from "../../lib/ipc";

export interface BuilderTable {
  name: string;
  columns: string[];
}

interface Join {
  table: string;
  left: string;
  right: string;
  kind: "INNER" | "LEFT";
}

interface Filter {
  column: string;
  op: string;
  value: string;
  kind: "text" | "number";
}

function quoteIdent(dialect: Dialect, name: string): string {
  return dialect === "mysql" || dialect === "mariadb"
    ? `\`${name.replace(/`/g, "``")}\``
    : `"${name.replace(/"/g, '""')}"`;
}

function qualify(dialect: Dialect, database: string, table: string): string {
  return `${quoteIdent(dialect, database)}.${quoteIdent(dialect, table)}`;
}

function literal(dialect: Dialect, filter: Filter): string {
  const value = filter.value;
  if (filter.kind === "number" && /^[0-9+-.eE]+$/.test(value.trim())) {
    return value.trim();
  }
  const escaped =
    dialect === "mysql" || dialect === "mariadb"
      ? value.replace(/\\/g, "\\\\").replace(/'/g, "''")
      : value.replace(/'/g, "''");
  return `'${escaped}'`;
}

export function QueryBuilder({
  dialect,
  schema,
  tables,
  onInsert,
  onRun,
  onClose,
}: {
  dialect: Dialect;
  database: string;
  schema: string;
  tables: BuilderTable[];
  onInsert: (sql: string) => void;
  onRun: (sql: string) => void;
  onClose: () => void;
}) {
  const [base, setBase] = useState(tables[0]?.name ?? "");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [joins, setJoins] = useState<Join[]>([]);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [orderBy, setOrderBy] = useState("");
  const [orderDir, setOrderDir] = useState<"ASC" | "DESC">("ASC");
  const [limit, setLimit] = useState("100");

  const columns = useMemo(
    () => tables.find((table) => table.name === base)?.columns ?? [],
    [tables, base],
  );
  const allColumns = useMemo(() => {
    const names = new Set(columns);
    for (const join of joins) {
      const table = tables.find((entry) => entry.name === join.table);
      for (const column of table?.columns ?? []) names.add(column);
    }
    return Array.from(names);
  }, [columns, joins, tables]);

  const toggleColumn = (name: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const aliasFor = (column: string): string => {
    if (columns.includes(column)) return "t0";
    const index = joins.findIndex((join) =>
      (tables.find((table) => table.name === join.table)?.columns ?? []).includes(column),
    );
    return index >= 0 ? `t${index + 1}` : "t0";
  };

  const sql = useMemo(() => {
    if (!base) return "";
    const from = `${qualify(dialect, schema, base)} AS t0`;
    const selects =
      selected.size > 0
        ? Array.from(selected)
            .map((name) => `t0.${quoteIdent(dialect, name)} AS ${quoteIdent(dialect, name)}`)
            .join(", ")
        : "t0.*";
    const joinSql = joins
      .filter((join) => join.table && join.left && join.right)
      .map((join, index) => {
        const alias = `t${index + 1}`;
        return `\n${join.kind} JOIN ${qualify(dialect, schema, join.table)} AS ${alias} ON t0.${quoteIdent(dialect, join.left)} = ${alias}.${quoteIdent(dialect, join.right)}`;
      })
      .join("");
    const filterSql = filters
      .filter((filter) => filter.column)
      .map((filter) => {
        const column = `${aliasFor(filter.column)}.${quoteIdent(dialect, filter.column)}`;
        if (filter.op === "isNull") return `${column} IS NULL`;
        if (filter.op === "notNull") return `${column} IS NOT NULL`;
        const operator =
          filter.op === "like"
            ? "LIKE"
            : filter.op === "ne"
              ? "<>"
              : filter.op === "gte"
                ? ">="
                : filter.op === "lte"
                  ? "<="
                  : filter.op === "gt"
                    ? ">"
                    : filter.op === "lt"
                      ? "<"
                      : "=";
        return `${column} ${operator} ${literal(dialect, filter)}`;
      })
      .join("\n  AND ");
    const order = orderBy
      ? `\nORDER BY ${aliasFor(orderBy)}.${quoteIdent(dialect, orderBy)} ${orderDir}`
      : "";
    const capped = Number(limit);
    const limitSql = Number.isInteger(capped) && capped > 0 ? `\nLIMIT ${capped}` : "";
    return `SELECT ${selects}\nFROM ${from}${joinSql}\n${filterSql ? `WHERE ${filterSql}` : ""}${order}${limitSql}`.replace(/\n\n/g, "\n");
  }, [base, columns, dialect, filters, joins, limit, orderBy, orderDir, schema, selected, tables]);

  return (
    <div className="builder">
      <div className="pane-tabs">
        <span className="pane-tab pane-tab-active">
          <WandSparkles size={12} /> Query builder
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="icon-button icon-button-xs"
          aria-label="Close builder"
          onClick={onClose}
        >
          <X size={12} />
        </button>
      </div>
      <div className="builder-scroll">
        <label className="field">
          <span className="field-label">Base table</span>
          <select
            className="input"
            value={base}
            onChange={(event) => {
              setBase(event.target.value);
              setSelected(new Set());
              setJoins([]);
              setFilters([]);
              setOrderBy("");
            }}
          >
            {tables.map((table) => (
              <option key={table.name} value={table.name}>
                {table.name}
              </option>
            ))}
          </select>
        </label>

        <div className="field">
          <span className="field-label">Columns</span>
          <div className="builder-checks">
            {columns.map((name) => (
              <label key={name} className="checkbox-field checkbox-inline">
                <input
                  type="checkbox"
                  checked={selected.has(name)}
                  onChange={() => toggleColumn(name)}
                />
                <span>{name}</span>
              </label>
            ))}
          </div>
          <span className="field-hint">Leave empty to select every column.</span>
        </div>

        <div className="field">
          <span className="field-label">Joins</span>
          {joins.map((join, index) => (
            <div className="builder-row" key={index}>
              <select
                className="input"
                value={join.kind}
                onChange={(event) =>
                  setJoins((current) =>
                    current.map((entry, position) =>
                      position === index
                        ? { ...entry, kind: event.target.value as "INNER" | "LEFT" }
                        : entry,
                    ),
                  )
                }
              >
                <option value="INNER">Inner</option>
                <option value="LEFT">Left</option>
              </select>
              <select
                className="input"
                value={join.table}
                onChange={(event) =>
                  setJoins((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, table: event.target.value } : entry,
                    ),
                  )
                }
              >
                {tables.map((table) => (
                  <option key={table.name} value={table.name}>
                    {table.name}
                  </option>
                ))}
              </select>
              <select
                className="input"
                value={join.left}
                onChange={(event) =>
                  setJoins((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, left: event.target.value } : entry,
                    ),
                  )
                }
              >
                {columns.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <select
                className="input"
                value={join.right}
                onChange={(event) =>
                  setJoins((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, right: event.target.value } : entry,
                    ),
                  )
                }
              >
                {(tables.find((table) => table.name === join.table)?.columns ?? []).map(
                  (name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ),
                )}
              </select>
              <button
                type="button"
                className="icon-button icon-button-xs"
                aria-label="Remove join"
                onClick={() => setJoins((current) => current.filter((_, position) => position !== index))}
              >
                <Trash size={11} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              setJoins((current) => [
                ...current,
                {
                  table: tables[0]?.name ?? "",
                  left: columns[0] ?? "",
                  right: "",
                  kind: "INNER",
                },
              ])
            }
          >
            <Plus size={11} /> Add join
          </button>
        </div>

        <div className="field">
          <span className="field-label">Filters</span>
          {filters.map((filter, index) => (
            <div className="builder-row" key={index}>
              <select
                className="input"
                value={filter.column}
                onChange={(event) =>
                  setFilters((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, column: event.target.value } : entry,
                    ),
                  )
                }
              >
                {allColumns.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <select
                className="input"
                value={filter.op}
                onChange={(event) =>
                  setFilters((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, op: event.target.value } : entry,
                    ),
                  )
                }
              >
                <option value="eq">=</option>
                <option value="ne">&lt;&gt;</option>
                <option value="gt">&gt;</option>
                <option value="gte">&gt;=</option>
                <option value="lt">&lt;</option>
                <option value="lte">&lt;=</option>
                <option value="like">LIKE</option>
                <option value="isNull">IS NULL</option>
                <option value="notNull">IS NOT NULL</option>
              </select>
              <select
                className="input"
                value={filter.kind}
                onChange={(event) =>
                  setFilters((current) =>
                    current.map((entry, position) =>
                      position === index
                        ? { ...entry, kind: event.target.value as "text" | "number" }
                        : entry,
                    ),
                  )
                }
              >
                <option value="text">text</option>
                <option value="number">number</option>
              </select>
              <input
                className="input"
                value={filter.value}
                placeholder="value"
                disabled={filter.op === "isNull" || filter.op === "notNull"}
                onChange={(event) =>
                  setFilters((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, value: event.target.value } : entry,
                    ),
                  )
                }
              />
              <button
                type="button"
                className="icon-button icon-button-xs"
                aria-label="Remove filter"
                onClick={() => setFilters((current) => current.filter((_, position) => position !== index))}
              >
                <Trash size={11} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              setFilters((current) => [
                ...current,
                { column: allColumns[0] ?? "", op: "eq", value: "", kind: "text" },
              ])
            }
          >
            <Plus size={11} /> Add filter
          </button>
        </div>

        <div className="builder-row">
          <label className="field">
            <span className="field-label">Order by</span>
            <select className="input" value={orderBy} onChange={(event) => setOrderBy(event.target.value)}>
              <option value="">None</option>
              {allColumns.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Direction</span>
            <select
              className="input"
              value={orderDir}
              onChange={(event) => setOrderDir(event.target.value as "ASC" | "DESC")}
            >
              <option value="ASC">Ascending</option>
              <option value="DESC">Descending</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Limit</span>
            <input
              className="input"
              value={limit}
              inputMode="numeric"
              onChange={(event) => setLimit(event.target.value.replace(/[^\d]/g, ""))}
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">Preview</span>
          <pre className="builder-preview">{sql || "-- choose a table"}</pre>
        </label>

        <div className="builder-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!sql}
            onClick={() => onInsert(sql)}
          >
            Insert into editor
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!sql}
            onClick={() => onRun(sql)}
          >
            Run query
          </button>
        </div>
      </div>
    </div>
  );
}
