import type { Dialect } from "./ipc";

export interface DialectMeta {
  id: Dialect;
  label: string;
  short: string;
  defaultPort: number;
  namespaceLabel: "database" | "schema";
  color: string;
  mongo: boolean;
  groups: { table: string; view: string | null };
  typeSuggestions: string[];
  defaultDatabase: string | null;
}

export const DIALECTS: Record<Dialect, DialectMeta> = {
  mysql: {
    id: "mysql",
    label: "MySQL",
    short: "MY",
    defaultPort: 3306,
    namespaceLabel: "database",
    color: "#e8a33d",
    mongo: false,
    groups: { table: "Tables", view: "Views" },
    defaultDatabase: null,
    typeSuggestions: [
      "INT",
      "BIGINT",
      "SMALLINT",
      "TINYINT",
      "DECIMAL(10,2)",
      "FLOAT",
      "DOUBLE",
      "VARCHAR(255)",
      "TEXT",
      "LONGTEXT",
      "DATE",
      "DATETIME",
      "TIMESTAMP",
      "BOOLEAN",
      "JSON",
      "BLOB",
      "CHAR(36)",
    ],
  },
  mariadb: {
    id: "mariadb",
    label: "MariaDB",
    short: "MA",
    defaultPort: 3306,
    namespaceLabel: "database",
    color: "#6aa8d8",
    mongo: false,
    groups: { table: "Tables", view: "Views" },
    defaultDatabase: null,
    typeSuggestions: [
      "INT",
      "BIGINT",
      "DECIMAL(10,2)",
      "DOUBLE",
      "VARCHAR(255)",
      "TEXT",
      "LONGTEXT",
      "DATE",
      "DATETIME",
      "BOOLEAN",
      "JSON",
      "BLOB",
      "UUID",
    ],
  },
  postgres: {
    id: "postgres",
    label: "PostgreSQL",
    short: "PG",
    defaultPort: 5432,
    namespaceLabel: "schema",
    color: "#8aa4c8",
    mongo: false,
    groups: { table: "Tables", view: "Views" },
    defaultDatabase: "postgres",
    typeSuggestions: [
      "integer",
      "bigint",
      "smallint",
      "numeric(12,2)",
      "double precision",
      "text",
      "varchar(255)",
      "boolean",
      "date",
      "timestamptz",
      "jsonb",
      "uuid",
      "bytea",
      "serial",
      "bigserial",
    ],
  },
  mongodb: {
    id: "mongodb",
    label: "MongoDB",
    short: "MO",
    defaultPort: 27017,
    namespaceLabel: "database",
    color: "#7fb87a",
    mongo: true,
    groups: { table: "Collections", view: null },
    defaultDatabase: "test",
    typeSuggestions: [],
  },
};

export const DIALECT_LIST: DialectMeta[] = [
  DIALECTS.mysql,
  DIALECTS.mariadb,
  DIALECTS.postgres,
  DIALECTS.mongodb,
];

export function dialectMeta(dialect: Dialect): DialectMeta {
  return DIALECTS[dialect];
}

export function isMongo(dialect: Dialect): boolean {
  return DIALECTS[dialect].mongo;
}
