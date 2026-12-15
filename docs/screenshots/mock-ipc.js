/*
 * Screenshot-only mock of the Tauri IPC.
 *
 * `capture.mjs` injects this before the app bundle loads so the real React UI
 * can be photographed without Docker, network access or a database. It is not
 * imported by the app and never ships in a bundle.
 *
 * Keep every response in sync with docs/contract.md and src/lib/ipc.ts. When the
 * contract changes, update this file and run `pnpm screenshots`.
 */
(() => {
  const NULL = { k: "null" };
  const text = (v) => ({ k: "text", v });
  const integer = (v) => ({ k: "int", v: String(v) });
  const decimal = (v) => ({ k: "dec", v: String(v) });
  const boolean = (v) => ({ k: "bool", v });
  const timestamp = (v) => ({ k: "time", v });

  const createdAt = "2026-11-28T09:00:00Z";

  const profiles = [
    {
      id: "pg-prod",
      name: "Production analytics",
      dialect: "postgres",
      host: "analytics.internal",
      port: 5432,
      username: "analyst",
      database: "appdb",
      ssl: "require",
      color: "#f2b45a",
      readOnly: false,
      connectionString: null,
      ssh: {
        enabled: true,
        host: "bastion.internal",
        port: 22,
        username: "jump",
        auth: "key",
        keyPath: "~/.ssh/id_ed25519",
        remoteHost: "analytics.internal",
        remotePort: 5432,
        hostKeyFingerprint: "SHA256:demo-analytics",
      },
      createdAt,
    },
    {
      id: "pg-stage",
      name: "Staging",
      dialect: "postgres",
      host: "staging.internal",
      port: 5432,
      username: "analyst",
      database: "staging",
      ssl: "prefer",
      color: "#6aa8d8",
      readOnly: false,
      connectionString: null,
      ssh: null,
      createdAt,
    },
    {
      id: "mysql-billing",
      name: "Billing",
      dialect: "mysql",
      host: "billing.internal",
      port: 3306,
      username: "billing",
      database: "billing",
      ssl: "require",
      color: "#7fc99a",
      readOnly: false,
      connectionString: null,
      ssh: null,
      createdAt,
    },
    {
      id: "mongo-events",
      name: "Product events",
      dialect: "mongodb",
      host: "events.internal",
      port: 27017,
      username: "events",
      database: "events",
      ssl: "require",
      color: "#c79bea",
      readOnly: false,
      connectionString: null,
      ssh: null,
      createdAt,
    },
  ];

  const connected = new Map();

  const databases = {
    "pg-prod": ["appdb", "reporting", "staging"],
    "pg-stage": ["staging"],
    "mysql-billing": ["billing", "information_schema", "mysql", "sys"],
    "mongo-events": ["events"],
  };

  const schemas = {
    "pg-prod:appdb": ["analytics", "audit", "public"],
    "pg-prod:reporting": ["public"],
    "pg-prod:staging": ["public"],
  };

  const objects = {
    "pg-prod:appdb:analytics": [
      { name: "daily_revenue", kind: "table", detail: "12,480 rows", comment: "Daily revenue by country" },
      { name: "session_funnel", kind: "table", detail: "38,204 rows", comment: "Signup funnel steps" },
      { name: "user_signups", kind: "table", detail: "2,840 rows", comment: "Product signups" },
      { name: "events", kind: "table", detail: "1.2M rows", comment: "Product events" },
      { name: "revenue_by_country", kind: "view", detail: "6 rows", comment: "Rollup view" },
    ],
    "pg-prod:appdb:audit": [
      { name: "change_log", kind: "table", detail: "84,112 rows", comment: "Audited changes" },
      { name: "login_history", kind: "table", detail: "12,901 rows", comment: "Login attempts" },
    ],
    "pg-prod:appdb:public": [
      { name: "customers", kind: "table", detail: "8 rows", comment: "Customer accounts" },
      { name: "order_items", kind: "table", detail: "32,401 rows", comment: "Order line items" },
      { name: "orders", kind: "table", detail: "12,480 rows", comment: "Customer orders" },
      { name: "products", kind: "table", detail: "184 rows", comment: "Product catalogue" },
    ],
    "pg-prod:reporting:public": [
      { name: "kpi_snapshot", kind: "table", detail: "90 rows", comment: "Weekly KPI snapshot" },
      { name: "quarterly_summary", kind: "table", detail: "8 rows", comment: "Quarterly finance summary" },
    ],
    "pg-prod:staging:public": [
      { name: "import_batch", kind: "table", detail: "4 rows", comment: "Staging imports" },
    ],
    "mysql-billing:billing:billing": [
      { name: "invoices", kind: "table", detail: "18,220 rows", comment: "Issued invoices" },
      { name: "payments", kind: "table", detail: "21,904 rows", comment: "Settled payments" },
      { name: "subscriptions", kind: "table", detail: "8,410 rows", comment: "Active subscriptions" },
    ],
    "mongo-events:events:events": [
      { name: "clicks", kind: "collection", detail: "420,112 docs", comment: "Click stream" },
      { name: "page_views", kind: "collection", detail: "1,204,884 docs", comment: "Page views" },
    ],
  };

  const tableSchemas = {
    "pg-prod:appdb:public:customers": {
      name: "customers",
      columns: [
        { name: "id", typeName: "int4", nullable: false, primaryKey: true, defaultValue: "nextval('customers_id_seq')", autoIncrement: true, comment: null },
        { name: "name", typeName: "varchar(80)", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: "Display name" },
        { name: "email", typeName: "varchar(160)", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: null },
        { name: "country", typeName: "varchar(2)", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: "ISO country code" },
        { name: "plan", typeName: "varchar(24)", nullable: false, primaryKey: false, defaultValue: "'starter'", autoIncrement: false, comment: null },
        { name: "mrr", typeName: "numeric(12,2)", nullable: false, primaryKey: false, defaultValue: "0", autoIncrement: false, comment: "Monthly recurring revenue" },
        { name: "created_at", typeName: "timestamptz", nullable: false, primaryKey: false, defaultValue: "now()", autoIncrement: false, comment: null },
      ],
      indexes: [
        { name: "customers_pkey", columns: ["id"], unique: true, primary: true },
        { name: "customers_email_key", columns: ["email"], unique: true, primary: false },
      ],
      foreignKeys: [],
      comment: "Customer accounts for the product workspace",
    },
    "pg-prod:appdb:analytics:daily_revenue": {
      name: "daily_revenue",
      columns: [
        { name: "id", typeName: "int4", nullable: false, primaryKey: true, defaultValue: "nextval('daily_revenue_id_seq')", autoIncrement: true, comment: null },
        { name: "day", typeName: "date", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: null },
        { name: "country", typeName: "varchar(2)", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: null },
        { name: "gross_revenue", typeName: "numeric(12,2)", nullable: false, primaryKey: false, defaultValue: "0", autoIncrement: false, comment: null },
        { name: "refunds", typeName: "numeric(12,2)", nullable: false, primaryKey: false, defaultValue: "0", autoIncrement: false, comment: null },
        { name: "net_revenue", typeName: "numeric(12,2)", nullable: false, primaryKey: false, defaultValue: "0", autoIncrement: false, comment: "Gross minus refunds" },
        { name: "orders", typeName: "int4", nullable: false, primaryKey: false, defaultValue: "0", autoIncrement: false, comment: null },
      ],
      indexes: [
        { name: "daily_revenue_pkey", columns: ["id"], unique: true, primary: true },
        { name: "daily_revenue_day_country_idx", columns: ["day", "country"], unique: true, primary: false },
      ],
      foreignKeys: [],
      comment: "Daily revenue by country",
    },
    "mysql-billing:billing:billing:invoices": {
      name: "invoices",
      columns: [
        { name: "id", typeName: "int", nullable: false, primaryKey: true, defaultValue: null, autoIncrement: true, comment: null },
        { name: "customer_id", typeName: "int", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: null },
        { name: "status", typeName: "varchar(16)", nullable: false, primaryKey: false, defaultValue: "'open'", autoIncrement: false, comment: null },
        { name: "amount", typeName: "decimal(12,2)", nullable: false, primaryKey: false, defaultValue: "0", autoIncrement: false, comment: null },
        { name: "due_date", typeName: "date", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: null },
      ],
      indexes: [{ name: "PRIMARY", columns: ["id"], unique: true, primary: true }],
      foreignKeys: [],
      comment: "Issued invoices",
    },
  };

  function genericSchema(table) {
    return {
      name: table,
      columns: [
        { name: "id", typeName: "int4", nullable: false, primaryKey: true, defaultValue: null, autoIncrement: true, comment: null },
        { name: "name", typeName: "varchar(80)", nullable: false, primaryKey: false, defaultValue: null, autoIncrement: false, comment: null },
        { name: "updated_at", typeName: "timestamptz", nullable: false, primaryKey: false, defaultValue: "now()", autoIncrement: false, comment: null },
      ],
      indexes: [{ name: `${table}_pkey`, columns: ["id"], unique: true, primary: true }],
      foreignKeys: [],
      comment: null,
    };
  }

  function info(id) {
    const profile = profiles.find((item) => item.id === id);
    return {
      serverVersion:
        profile.dialect === "postgres"
          ? "PostgreSQL 16.4"
          : profile.dialect === "mongodb"
            ? "MongoDB 7.0.14"
            : "MySQL 8.4.0",
      databases: databases[id] ?? [],
      namespaceLabel: profile.dialect === "postgres" ? "schema" : "database",
      latencyMs: profile.dialect === "postgres" ? 18 : 12,
    };
  }

  function customerRows() {
    const rows = [
      [1, "Ada Lovelace", "ada@example.com", "GB", "Enterprise", "2400.00", "2025-01-12T09:14:00Z"],
      [2, "Grace Hopper", "grace@example.com", "US", "Enterprise", "1950.00", "2025-02-03T11:20:00Z"],
      [3, "Alan Turing", "alan@example.com", "GB", "Scale", "1200.00", "2025-03-18T16:45:00Z"],
      [4, "Katherine Johnson", "katherine@example.com", "US", "Scale", "1200.00", "2025-04-02T08:12:00Z"],
      [5, "Margaret Hamilton", "margaret@example.com", "US", "Enterprise", "2400.00", "2025-05-21T13:05:00Z"],
      [6, "Edsger Dijkstra", "edsger@example.com", "NL", "Starter", "290.00", "2025-06-09T10:30:00Z"],
      [7, "Barbara Liskov", "barbara@example.com", "US", "Scale", "1200.00", "2025-07-14T15:10:00Z"],
      [8, "Donald Knuth", "donald@example.com", "US", "Starter", "290.00", "2025-08-25T09:00:00Z"],
    ];
    return {
      columns: [
        { name: "id", typeName: "int4" },
        { name: "name", typeName: "varchar" },
        { name: "email", typeName: "varchar" },
        { name: "country", typeName: "varchar" },
        { name: "plan", typeName: "varchar" },
        { name: "mrr", typeName: "numeric" },
        { name: "created_at", typeName: "timestamptz" },
      ],
      rows: rows.map((row) => [
        integer(row[0]),
        text(row[1]),
        text(row[2]),
        text(row[3]),
        text(row[4]),
        decimal(row[5]),
        timestamp(row[6]),
      ]),
      total: rows.length,
      durationMs: 5,
    };
  }

  function dailyRevenueRows() {
    const rows = [
      ["2026-11-03", "US", "18210.00", "412.00", "17798.00", 184],
      ["2026-11-04", "GB", "12180.50", "210.50", "11970.00", 126],
      ["2026-11-05", "DE", "14420.00", "380.00", "14040.00", 141],
      ["2026-11-06", "JP", "11980.00", "150.00", "11830.00", 98],
      ["2026-11-07", "BR", "9840.00", "240.00", "9600.00", 87],
      ["2026-11-08", "SG", "8210.00", "120.00", "8090.00", 72],
    ];
    return {
      columns: [
        { name: "day", typeName: "date" },
        { name: "country", typeName: "varchar" },
        { name: "gross_revenue", typeName: "numeric" },
        { name: "refunds", typeName: "numeric" },
        { name: "net_revenue", typeName: "numeric" },
        { name: "orders", typeName: "int4" },
      ],
      rows: rows.map((row) => [
        timestamp(row[0]),
        text(row[1]),
        decimal(row[2]),
        decimal(row[3]),
        decimal(row[4]),
        integer(row[5]),
      ]),
      total: rows.length,
      durationMs: 6,
    };
  }

  function genericRows(table) {
    return {
      columns: [
        { name: "id", typeName: "int4" },
        { name: "name", typeName: "varchar" },
        { name: "updated_at", typeName: "timestamptz" },
      ],
      rows: [
        [integer(1), text(`${table} — alpha`), timestamp("2026-11-28T08:40:00Z")],
        [integer(2), text(`${table} — beta`), timestamp("2026-11-28T08:41:00Z")],
      ],
      total: 2,
      durationMs: 4,
    };
  }

  function revenueSet(index) {
    return {
      index,
      sql: "select country, sum(net_revenue) as net_revenue from analytics.daily_revenue group by country",
      columns: [
        { name: "country", typeName: "varchar" },
        { name: "net_revenue", typeName: "numeric" },
        { name: "recent_days", typeName: "int8" },
      ],
      rows: [
        [text("United States"), decimal("51290.00"), integer(30)],
        [text("Brazil"), decimal("48230.50"), integer(26)],
        [text("Germany"), decimal("41980.00"), integer(24)],
        [text("Japan"), decimal("39210.75"), integer(30)],
        [text("United Kingdom"), decimal("36840.25"), integer(28)],
        [text("Singapore"), decimal("27860.40"), integer(22)],
      ],
      rowCount: 6,
      affectedRows: 0,
      lastInsertId: null,
      durationMs: 16,
      truncated: false,
      error: null,
    };
  }

  function countSet(index) {
    return {
      index,
      sql: "select count(*) as revenue_rows from analytics.daily_revenue",
      columns: [{ name: "revenue_rows", typeName: "int8" }],
      rows: [[integer(12480)]],
      rowCount: 1,
      affectedRows: 0,
      lastInsertId: null,
      durationMs: 2,
      truncated: false,
      error: null,
    };
  }

  function tableSet(index) {
    return {
      index,
      sql: "select * from analytics.daily_revenue",
      columns: [
        { name: "id", typeName: "int4" },
        { name: "day", typeName: "date" },
        { name: "country", typeName: "varchar(2)" },
        { name: "gross_revenue", typeName: "numeric(12,2)" },
        { name: "refunds", typeName: "numeric(12,2)" },
        { name: "net_revenue", typeName: "numeric(12,2)" },
        { name: "orders", typeName: "int4" },
      ],
      rows: [
        [
          integer(1),
          text("2026-11-30"),
          text("US"),
          decimal("64000.00"),
          decimal("3210.00"),
          decimal("60790.00"),
          integer(184),
        ],
      ],
      rowCount: 1,
      affectedRows: 0,
      lastInsertId: null,
      durationMs: 9,
      truncated: false,
      error: null,
    };
  }

  function resultOf(sets) {
    const last = sets[sets.length - 1];
    return {
      columns: last.columns,
      rows: last.rows,
      rowCount: last.rowCount,
      affectedRows: last.affectedRows,
      lastInsertId: last.lastInsertId,
      durationMs: sets.reduce((total, set) => total + set.durationMs, 0),
      statements: sets.length,
      notices: [],
      results: sets,
      error: null,
    };
  }

  function mongoDocuments() {
    return [
      {
        _id: "66f1a2c4e9b1f7a8d4c3b210",
        path: "/pricing",
        referrer: "https://google.com/search?q=analytics",
        geo: { country: "SG", city: "Singapore" },
        device: { type: "mobile", os: "iOS" },
        duration_ms: 1840,
        created_at: "2026-11-30T09:12:44Z",
      },
      {
        _id: "66f1a2c4e9b1f7a8d4c3b211",
        path: "/docs/quickstart",
        referrer: "https://news.ycombinator.com",
        geo: { country: "US", city: "San Francisco" },
        device: { type: "desktop", os: "macOS" },
        duration_ms: 4210,
        created_at: "2026-11-30T09:14:02Z",
      },
      {
        _id: "66f1a2c4e9b1f7a8d4c3b212",
        path: "/pricing",
        referrer: "https://producthunt.com",
        geo: { country: "DE", city: "Berlin" },
        device: { type: "desktop", os: "Windows" },
        duration_ms: 2380,
        created_at: "2026-11-30T09:15:38Z",
      },
    ];
  }

  function graph() {
    return {
      tables: [
        {
          name: "daily_revenue",
          columns: [
            { name: "id", typeName: "int4", primaryKey: true },
            { name: "day", typeName: "date", primaryKey: false },
            { name: "country", typeName: "varchar(2)", primaryKey: false },
            { name: "net_revenue", typeName: "numeric(12,2)", primaryKey: false },
          ],
        },
        {
          name: "revenue_by_country",
          columns: [
            { name: "country", typeName: "varchar(2)", primaryKey: true },
            { name: "net_revenue", typeName: "numeric(12,2)", primaryKey: false },
          ],
        },
        {
          name: "session_funnel",
          columns: [
            { name: "id", typeName: "int8", primaryKey: true },
            { name: "user_id", typeName: "int8", primaryKey: false },
            { name: "step", typeName: "varchar(24)", primaryKey: false },
          ],
        },
        {
          name: "user_signups",
          columns: [
            { name: "id", typeName: "int8", primaryKey: true },
            { name: "email", typeName: "varchar(160)", primaryKey: false },
            { name: "country", typeName: "varchar(2)", primaryKey: false },
          ],
        },
      ],
      relationships: [
        {
          name: "daily_revenue_country_fkey",
          fromTable: "daily_revenue",
          fromColumns: ["country"],
          toTable: "revenue_by_country",
          toColumns: ["country"],
        },
        {
          name: "session_funnel_user_fkey",
          fromTable: "session_funnel",
          fromColumns: ["user_id"],
          toTable: "user_signups",
          toColumns: ["id"],
        },
      ],
      truncated: false,
    };
  }

  const savedQueries = [
    {
      id: "sq_top_customers",
      connectionId: "pg-prod",
      name: "Top customers",
      sql: "select country, sum(net_revenue) as net_revenue from analytics.daily_revenue group by country order by net_revenue desc",
      database: "appdb",
      schema: "analytics",
      dialect: null,
      updatedAt: createdAt,
    },
    {
      id: "sq_active_sessions",
      connectionId: null,
      name: "Active sessions",
      sql: "select pid, state, query from pg_stat_activity where state = 'active'",
      database: null,
      schema: null,
      dialect: "postgres",
      updatedAt: createdAt,
    },
  ];

  function route(command, args = {}) {
    switch (command) {
      case "app_info":
        return { version: "0.1.0", platform: "macos" };

      case "list_connections":
        return profiles;

      case "connect_connection": {
        const id = args.id;
        if (!databases[id]) throw { code: "not_found", message: `Unknown connection ${id}.` };
        connected.set(id, true);
        return info(id);
      }

      case "disconnect_connection":
        connected.delete(args.id);
        return null;

      case "test_connection":
      case "probe_ssh_host_key":
        return {
          serverVersion: "PostgreSQL 16.4",
          databases: ["appdb", "reporting", "staging"],
          namespaceLabel: "schema",
          latencyMs: 18,
        };

      case "list_databases":
        return databases[args.id] ?? [];

      case "list_schemas":
        return schemas[`${args.id}:${args.database}`] ?? [];

      case "list_objects": {
        const key = `${args.id}:${args.database}:${args.schema}`;
        if (objects[key]) return objects[key];
        if (args.schema === "public") {
          return [
            { name: "audit_log", kind: "table", detail: "1,204 rows", comment: null },
            { name: "settings", kind: "table", detail: "12 rows", comment: null },
            { name: "v_recent_activity", kind: "view", detail: "48 rows", comment: null },
          ];
        }
        return [];
      }

      case "get_table_schema": {
        const key = `${args.id}:${args.database}:${args.schema}:${args.table}`;
        return tableSchemas[key] ?? genericSchema(args.table);
      }

      case "fetch_rows": {
        if (args.table === "customers") return customerRows();
        if (args.table === "daily_revenue") return dailyRevenueRows();
        return genericRows(args.table);
      }

      case "query_target": {
        const statement = String(args.sql ?? "").toLowerCase();
        if (
          statement.includes("join") ||
          statement.includes("group by") ||
          statement.includes("distinct") ||
          statement.includes("union") ||
          !statement.includes("from")
        ) {
          return null;
        }
        if (statement.includes("select * from analytics.daily_revenue")) {
          return {
            database: "appdb",
            schema: "analytics",
            table: "daily_revenue",
            columns: null,
          };
        }
        return null;
      }

      case "execute_query": {
        const statement = String(args.sql ?? "");
        if (statement.toLowerCase().includes("select * from analytics.daily_revenue")) {
          return resultOf([tableSet(1)]);
        }
        if (statement.toLowerCase().includes("daily_revenue")) {
          return resultOf([revenueSet(1), countSet(2)]);
        }
        return resultOf([
          {
            index: 1,
            sql: statement,
            columns: [{ name: "?column?", typeName: "int4" }],
            rows: [[integer(1)]],
            rowCount: 1,
            affectedRows: 0,
            lastInsertId: null,
            durationMs: 2,
            truncated: false,
            error: null,
          },
        ]);
      }

      case "scan_query_parameters": {
        const statement = String(args.sql ?? "");
        if (statement.includes("$1") || statement.includes("?")) {
          return { positional: 1, named: [], mixed: false };
        }
        return { positional: 0, named: [], mixed: false };
      }

      case "preview_table_design":
      case "apply_table_design":
        return {
          statements: [
            'ALTER TABLE "analytics"."daily_revenue" ADD COLUMN "region" character varying(32);',
            'CREATE INDEX "daily_revenue_region_idx" ON "analytics"."daily_revenue" ("region");',
          ],
          warnings: [],
        };

      case "get_schema_graph":
        return graph();

      case "mongo_find": {
        const docs = mongoDocuments();
        return { docs, total: 1204884, durationMs: 7 };
      }

      case "mongo_list_indexes":
        return [
          { name: "_id_", keys: { _id: 1 }, unique: true },
          { name: "path_1", keys: { path: 1 }, unique: false },
          { name: "created_at_-1", keys: { created_at: -1 }, unique: false },
        ];

      case "list_saved_queries":
        return savedQueries;

      case "save_saved_query": {
        const query = args.query ?? {};
        return {
          ...query,
          id: query.id ?? "sq_mock",
          updatedAt: createdAt,
        };
      }

      case "delete_saved_query":
        return null;

      case "preview_rename_object":
      case "apply_rename_object": {
        const name = String(args.name ?? "");
        const next = String(args.newName ?? "");
        const schema = String(args.schema ?? "public");
        const statement =
          args.objectKind === "database"
            ? `ALTER DATABASE "${name}" RENAME TO "${next}"`
            : `ALTER TABLE "${schema}"."${name}" RENAME TO "${next}"`;
        return { statements: [statement], warnings: [] };
      }

      case "list_jobs":
      case "list_job_runs":
      case "list_db_users":
      case "list_grants":
        return [];

      case "cancel_query":
      case "terminate_query":
        return { cancelled: true, message: "Cancelled on the server." };

      case "disconnect":
        return null;

      default:
        throw { code: "unsupported", message: `mock-ipc has no response for ${command}` };
    }
  }

  let nextCallback = 1;
  const callbacks = new Map();

  window.__TAURI_INTERNALS__ = {
    invoke: (command, args) => Promise.resolve().then(() => route(command, args ?? {})),
    transformCallback(callback, once = false) {
      const id = nextCallback++;
      callbacks.set(id, { callback, once });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
  };
})();
