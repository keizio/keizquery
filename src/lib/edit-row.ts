import type {
  Cell,
  ColumnInfo,
  QueryTarget,
  ResultColumn,
  TableSchema,
} from "./ipc";

export interface EditRowField {
  resultIndex: number;
  label: string; // result column name
  source: string; // table column name
  typeName: string;
  kind: Cell["k"]; // kind used when the value is NULL
  primaryKey: boolean;
  nullable: boolean;
  readOnly: boolean; // primary key or binary
}

export interface EditRowTarget {
  setIndex: number;
  database: string;
  schema: string;
  table: string;
  primaryKey: string[];
  fields: EditRowField[];
}

function inferKind(typeName: string): Cell["k"] {
  const type = typeName.toLowerCase();
  if (type.includes("bool")) return "bool";
  if (type.includes("json")) return "json";
  if (type.includes("uuid")) return "uuid";
  if (type.includes("bytea") || type.includes("blob") || type.includes("binary")) {
    return "bytes";
  }
  if (type.includes("timestamp") || type.includes("date") || type.includes("time")) {
    return "time";
  }
  if (
    type.includes("numeric") ||
    type.includes("decimal") ||
    type.includes("money")
  ) {
    return "dec";
  }
  if (
    type.includes("float") ||
    type.includes("double") ||
    type.includes("real")
  ) {
    return "float";
  }
  if (type.includes("int") || type.includes("serial")) return "int";
  return "text";
}

function matchColumn(columns: ColumnInfo[], name: string): ColumnInfo | null {
  const exact = columns.find((column) => column.name === name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  const matches = columns.filter(
    (column) => column.name.toLowerCase() === lower,
  );
  return matches.length === 1 ? matches[0] : null;
}

function sameName(left: string, right: string): boolean {
  return left === right || left.toLowerCase() === right.toLowerCase();
}

/**
 * Map a parsed single-table target and its result columns onto the table schema.
 * Returns null whenever the mapping cannot be exact, so the caller only offers the
 * form editor for rows it can safely key and update.
 */
export function buildTableEditRowTarget(
  database: string,
  schema: string,
  table: string,
  tableSchema: TableSchema,
): EditRowTarget {
  const fields = tableSchema.columns.map((column, index) => {
    const kind = inferKind(column.typeName);
    return {
      resultIndex: index,
      label: column.name,
      source: column.name,
      typeName: column.typeName,
      kind,
      primaryKey: column.primaryKey,
      nullable: column.nullable,
      readOnly: column.primaryKey || kind === "bytes",
    };
  });
  return {
    setIndex: 0,
    database,
    schema,
    table: tableSchema.name || table,
    primaryKey: tableSchema.columns
      .filter((column) => column.primaryKey)
      .map((column) => column.name),
    fields,
  };
}

export function buildEditRowTarget(
  setIndex: number,
  target: QueryTarget,
  columns: ResultColumn[],
  schema: TableSchema,
): EditRowTarget | null {
  if (columns.length === 0) return null;
  if (target.columns !== null && target.columns.length !== columns.length) {
    return null;
  }
  const fields: EditRowField[] = [];
  const seen = new Set<string>();
  for (const [index, column] of columns.entries()) {
    const sourceName = target.columns === null ? column.name : target.columns[index];
    const tableColumn = matchColumn(schema.columns, sourceName);
    if (!tableColumn) return null;
    const key = tableColumn.name.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    const kind = inferKind(column.typeName);
    fields.push({
      resultIndex: index,
      label: column.name,
      source: tableColumn.name,
      typeName: column.typeName,
      kind,
      primaryKey: tableColumn.primaryKey,
      nullable: tableColumn.nullable,
      readOnly: tableColumn.primaryKey || kind === "bytes",
    });
  }
  const primaryKey = schema.columns
    .filter((column) => column.primaryKey)
    .map((column) => column.name);
  if (primaryKey.length === 0) return null;
  if (!primaryKey.every((name) => fields.some((field) => sameName(field.source, name)))) {
    return null;
  }
  return {
    setIndex,
    database: target.database,
    schema: target.schema,
    table: schema.name,
    primaryKey,
    fields,
  };
}
