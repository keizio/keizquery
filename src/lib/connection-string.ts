import type { Dialect, SslMode } from "./ipc";

export interface ParsedConnection {
  dialect: Dialect;
  host: string;
  port: number;
  username: string;
  password: string;
  hasPassword: boolean;
  database: string | null;
  ssl: SslMode | null;
  srv: boolean;
}

export interface ParseResult {
  value?: ParsedConnection;
  error?: string;
}

const DEFAULTS: Record<Dialect, number> = {
  mysql: 3306,
  mariadb: 3306,
  postgres: 5432,
  mongodb: 27017,
};

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sslMode(value: string): SslMode | null {
  switch (value.trim().toLowerCase()) {
    case "disable":
    case "disabled":
    case "false":
      return "disable";
    case "allow":
    case "prefer":
    case "preferred":
      return "prefer";
    case "require":
    case "required":
    case "true":
      return "require";
    case "verify-ca":
    case "verify_ca":
      return "verify-ca";
    case "verify-full":
    case "verify_identity":
    case "verify-identity":
      return "verify-full";
    default:
      return null;
  }
}

/**
 * Parse the common URL-shaped connection strings. Rust repeats this parse as
 * the authority before saving; this copy exists so the dialog can show a live
 * preview and catch mistakes before invoking a command.
 */
export function parseConnectionString(raw: string): ParseResult {
  const text = raw.trim();
  if (!text) return { error: "Paste a connection string." };
  if (!text.includes("://")) {
    return { error: "Start with a scheme, for example postgres://user@host/db." };
  }

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { error: "That does not look like a valid connection string." };
  }

  const scheme = url.protocol.replace(/:$/, "").toLowerCase();
  let dialect: Dialect;
  let srv = false;
  switch (scheme) {
    case "mysql":
      dialect = "mysql";
      break;
    case "mariadb":
      dialect = "mariadb";
      break;
    case "postgres":
    case "postgresql":
      dialect = "postgres";
      break;
    case "mongodb":
      dialect = "mongodb";
      break;
    case "mongodb+srv":
      dialect = "mongodb";
      srv = true;
      break;
    default:
      return {
        error: `Unsupported scheme “${scheme}”. Use mysql, mariadb, postgres, mongodb or mongodb+srv.`,
      };
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) return { error: "Host is missing from the connection string." };
  if (host.includes(",")) {
    return {
      error: "Multiple hosts are not supported here; use a single host or a mongodb+srv URI.",
    };
  }

  if (srv && url.port) {
    return { error: "mongodb+srv:// connection strings do not take a port." };
  }
  const rawPort = url.port ? Number(url.port) : DEFAULTS[dialect];
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    return { error: "Port must be 1–65535." };
  }

  const username = decode(url.username);
  const password = decode(url.password);
  const database = url.pathname.replace(/^\/+/, "").split("/")[0];
  const decodedDatabase = database ? decode(database) : null;

  let ssl: SslMode | null = null;
  for (const [key, value] of url.searchParams.entries()) {
    const name = key.toLowerCase();
    if (name === "sslmode" || name === "ssl-mode") {
      ssl = sslMode(value) ?? ssl;
    } else if ((name === "ssl" || name === "tls") && dialect === "mongodb") {
      ssl = sslMode(value) ?? ssl;
    }
  }

  return {
    value: {
      dialect,
      host,
      port: rawPort,
      username,
      password,
      hasPassword: password.length > 0,
      database: decodedDatabase,
      ssl,
      srv,
    },
  };
}
