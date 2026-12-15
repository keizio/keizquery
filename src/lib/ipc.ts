/**
 * keizquery IPC layer.
 *
 * Types below are copied verbatim from docs/contract.md (binding). Do not rename
 * a command, argument or enum variant without the Tech Lead.
 */
import { Channel, invoke } from "@tauri-apps/api/core";

/* ------------------------------------------------------------------ types */

export type Dialect = "mysql" | "mariadb" | "postgres" | "mongodb";
export type SslMode =
  | "disable"
  | "prefer"
  | "require"
  | "verify-ca"
  | "verify-full";
export type SshAuth = "password" | "key";

export interface SslFiles {
  caPath: string | null; // PEM CA / chain used for verification
  clientCertPath: string | null; // PEM client certificate
  clientKeyPath: string | null; // unencrypted PEM private key
}

export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  auth: SshAuth;
  keyPath?: string | null;
  remoteHost?: string | null;
  remotePort?: number | null;
  hostKeyFingerprint?: string | null;
}

export interface SshHostKeyInfo {
  fingerprint: string;
  algorithm: string;
}

export interface ConnectionProfile {
  id: string;
  name: string;
  dialect: Dialect;
  host: string;
  port: number;
  username: string;
  database: string | null;
  ssl: SslMode;
  sslFiles?: SslFiles | null;
  color: string | null;
  readOnly: boolean;
  /** Sanitized URI (password removed); present when added from a connection string. */
  connectionString?: string | null;
  ssh?: SshConfig | null;
  createdAt: string; // ISO-8601
}

export interface ConnectionInput {
  id?: string | null; // present = update
  name: string;
  dialect: Dialect;
  host: string;
  port: number;
  username: string;
  password?: string | null; // write-only, optional on update
  database?: string | null;
  ssl?: SslMode;
  sslFiles?: SslFiles | null;
  color?: string | null;
  readOnly?: boolean;
  /** Raw URI on input; Rust strips the password before storing it. */
  connectionString?: string | null;
  ssh?: SshConfig | null;
  sshPassword?: string | null;
  sshKeyPassphrase?: string | null;
}

export interface ConnectionInfo {
  serverVersion: string;
  databases: string[];
  namespaceLabel: "database" | "schema";
  latencyMs: number;
}

export interface DbObject {
  name: string;
  kind: "table" | "view" | "collection";
  detail?: string | null; // e.g. "12 rows" or engine
  comment?: string | null;
}

export type Cell =
  | { k: "null" }
  | { k: "int"; v: string } // i64/u64 as exact decimal string
  | { k: "float"; v: number }
  | { k: "dec"; v: string } // NUMERIC/DECIMAL, exact
  | { k: "bool"; v: boolean }
  | { k: "text"; v: string }
  | { k: "json"; v: unknown }
  | { k: "bytes"; v: string } // base64
  | { k: "time"; v: string } // ISO-8601
  | { k: "uuid"; v: string };

export interface ResultColumn {
  name: string;
  typeName: string;
}

export interface QueryParams {
  positional?: Cell[]; // nth ? (MySQL) or $n (PostgreSQL, index n-1)
  named?: Record<string, Cell>; // :name
}

export interface QueryParameters {
  positional: number; // highest positional index used, 0 when none
  named: string[]; // unique names, first-appearance order
  mixed: boolean; // positional and named in the same statement
}

export interface QueryError {
  index: number; // 1-based statement index that failed
  code: string; // same codes as IpcError
  message: string;
}

export interface QueryTarget {
  database: string;
  schema: string;
  table: string;
  /** Source columns in select-list order; null for `SELECT *`. */
  columns: string[] | null;
}

export interface ResultSet {
  index: number; // 1-based statement index in the script
  sql: string; // statement text as executed (parameters substituted)
  columns: ResultColumn[];
  rows: Cell[][];
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | null;
  durationMs: number;
  truncated: boolean; // per-set cap or row budget reached
  error: QueryError | null;
}

export interface QueryResult {
  columns: ResultColumn[]; // mirrors the last successful set
  rows: Cell[][];
  rowCount: number;
  affectedRows: number;
  lastInsertId: string | null;
  durationMs: number; // wall time for the whole script
  statements: number; // statements attempted
  notices: string[];
  results: ResultSet[];
  error: QueryError | null; // first failed statement, null on success
}

export type FilterOp =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "like"
  | "isNull"
  | "notNull";

export interface Filter {
  column: string;
  op: FilterOp;
  value?: Cell; // omitted for isNull/notNull
}

export interface RowQuery {
  limit: number; // 1..1000
  offset: number; // >= 0
  orderBy?: { column: string; dir: "asc" | "desc" }[];
  filters?: Filter[];
}

export interface TablePage {
  columns: ResultColumn[];
  rows: Cell[][];
  total: number | null; // null when COUNT(*) was skipped
  durationMs: number;
}

export interface WriteResult {
  affectedRows: number;
}

export interface TableSchema {
  name: string;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  comment: string | null;
}

export interface ColumnInfo {
  name: string;
  typeName: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue: string | null;
  autoIncrement: boolean;
  comment: string | null;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refSchema: string;
  refTable: string;
  refColumns: string[];
  onDelete: string | null;
  onUpdate: string | null;
}

export interface SavedQuery {
  id: string;
  connectionId: string | null; // null = shared query
  name: string;
  sql: string;
  database: string | null;
  schema: string | null;
  dialect: Dialect | null; // null = any SQL
  updatedAt: string; // ISO-8601
}

export interface SavedQueryInput {
  id?: string | null; // set = update
  connectionId?: string | null;
  name: string;
  sql: string;
  database?: string | null;
  schema?: string | null;
  dialect?: Dialect | null;
}

export interface ColumnDesign {
  name: string;
  typeName: string;
  nullable: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
  autoIncrement: boolean;
  unique: boolean;
  comment: string | null;
}

export interface IndexDesign {
  name: string;
  columns: string[];
  unique: boolean;
}

export interface ForeignKeyDesign {
  name: string;
  originalName: string | null;
  columns: string[];
  refSchema: string | null; // current schema when null
  refTable: string;
  refColumns: string[];
  onDelete: string | null; // default NO ACTION
  onUpdate: string | null;
}

export interface TableDesign {
  name: string;
  originalName: string | null; // null = create, set = alter
  columns: ColumnDesign[];
  indexes: IndexDesign[];
  foreignKeys: ForeignKeyDesign[];
  comment: string | null;
  engine: string | null; // MySQL only
  charset: string | null; // MySQL only
}

export interface DdlPreview {
  statements: string[];
  warnings: string[];
}

export type TransferFormat = "csv" | "json" | "sql" | "xlsx" | "xml";

export interface ExportRequest {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  format: TransferFormat;
  path: string; // absolute, chosen with the dialog plugin
  delimiter: string; // one char, CSV only
  includeHeader: boolean;
  limit: number | null;
}

export interface ExportResult {
  path: string;
  rows: number;
  bytes: number;
}

export interface ImportRequest {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  format: TransferFormat;
  path: string;
  delimiter: string;
  hasHeader: boolean;
  mode: "append" | "truncate";
  createTable: boolean;
}

export interface ImportResult {
  inserted: number;
  skipped: number;
  errors: string[];
  createdTable: boolean;
}

export type CopyMode = "insert" | "update";

export interface CopySqlRequest {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
  mode: CopyMode;
  columns: string[];
  rows: Cell[][];
  keys?: string[];
}

export interface MongoCopyRequest {
  connectionId: string;
  database: string;
  collection: string;
  mode: CopyMode;
  docs: unknown[];
}

export interface CopyTextResult {
  text: string;
  rows: number;
}

export interface TransferRequest {
  sourceConnectionId: string;
  sourceDatabase: string;
  sourceSchema: string;
  sourceTable: string;
  targetConnectionId: string;
  targetDatabase: string;
  targetSchema: string;
  targetTable: string;
  mode: "append" | "truncate";
  createTable: boolean;
}

export interface TransferResult {
  rows: number;
  skipped: number;
  createdTable: boolean;
  durationMs: number;
  warnings: string[];
  errors: string[];
}

export interface CancelResult {
  requested: boolean;
}

export interface CompareTableRequest {
  sourceConnectionId: string;
  sourceDatabase: string;
  sourceSchema: string;
  sourceTable: string;
  targetConnectionId: string;
  targetDatabase: string;
  targetSchema: string;
  targetTable: string;
  keyColumns?: string[] | null;
  maxRows: number;
  includeDeletes: boolean;
}

export interface RowChange {
  kind: "insert" | "update" | "delete";
  key: Cell[];
  before?: Cell[] | null;
  after?: Cell[] | null;
  changedColumns?: string[] | null;
}

export interface RowDiffPreview {
  columns: string[];
  inserts: number;
  updates: number;
  deletes: number;
  unchanged: number;
  truncated: boolean;
  keyColumns: string[];
  sample: RowChange[];
  diffId: string;
}

export interface SchemaDiffRequest {
  sourceConnectionId: string;
  sourceDatabase: string;
  sourceSchema: string;
  targetConnectionId: string;
  targetDatabase: string;
  targetSchema: string;
}

export interface SchemaDiffTable {
  name: string;
  status: "create" | "drop" | "alter" | "same";
  statements: string[];
  warnings: string[];
}

export interface SchemaDiffPreview {
  tables: SchemaDiffTable[];
  diffId: string;
}

export interface DiffApplyResult {
  statements: number;
  affectedRows: number;
  diffId: string;
}

export interface BackupRequest {
  connectionId: string;
  database: string;
  schema: string;
  path: string;
  includeSchema: boolean;
  includeData: boolean;
  tables?: string[] | null;
}

export interface BackupResult {
  path: string;
  tables: number;
  rows: number;
  bytes: number;
  warnings: string[];
  durationMs: number;
}

export interface RestoreRequest {
  connectionId: string;
  database: string;
  schema: string;
  path: string;
}

export interface RestoreResult {
  statements: number;
  errors: string[];
  durationMs: number;
}

export interface ScheduledJob {
  id: string;
  name: string;
  connectionId: string;
  database: string;
  schema: string;
  sql: string;
  intervalMinutes: number;
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
}

export interface JobRun {
  jobId: string;
  jobName: string;
  at: string;
  ok: boolean;
  rows: number;
  error?: string | null;
}

export interface DbUser {
  name: string;
  host?: string | null;
  isRole: boolean;
  canLogin: boolean;
  superuser: boolean;
  attributes: string[];
}

export interface GrantEntry {
  text: string;
}

export interface CreateDbUserRequest {
  connectionId: string;
  name: string;
  host?: string | null;
  password?: string | null;
  canLogin: boolean;
  superuser: boolean;
}

export interface DropDbUserRequest {
  connectionId: string;
  name: string;
  host?: string | null;
}

export interface GrantsRequest {
  connectionId: string;
  name: string;
  host?: string | null;
}

export interface PrivilegeRequest {
  connectionId: string;
  name: string;
  host?: string | null;
  privilege: string;
  database: string;
  schema?: string | null;
  table?: string | null;
}

export interface GraphColumn {
  name: string;
  typeName: string;
  primaryKey: boolean;
}

export interface GraphTable {
  name: string;
  columns: GraphColumn[];
}

export interface GraphRelationship {
  name: string;
  fromTable: string;
  fromColumns: string[];
  toTable: string;
  toColumns: string[];
}

export interface SchemaGraph {
  tables: GraphTable[];
  relationships: GraphRelationship[];
  truncated: boolean;
}

export interface MongoFindRequest {
  connectionId: string;
  database: string;
  collection: string;
  filter: string; // relaxed JSON, "" = {}
  sort: string; // relaxed JSON, "" = {}
  limit: number; // 1..500
  skip: number;
}

export interface MongoPage {
  docs: unknown[]; // relaxed extended JSON
  total: number;
  durationMs: number;
}

export interface MongoWriteRequest {
  connectionId: string;
  database: string;
  collection: string;
  id: string | null; // JSON scalar of _id for update/delete
  doc: string; // relaxed JSON document
}

export interface MongoIndex {
  name: string;
  keys: unknown;
  unique: boolean;
}

export type TerminalEvent =
  | { type: "data"; data: string } // base64 bytes
  | { type: "exit"; code: number | null };

export interface TerminalOptions {
  cwd: string | null;
  cols: number;
  rows: number;
  profileId: string | null; // inject DB env vars into the shell
}

export interface AppInfo {
  version: string;
  platform: string;
}

/* ----------------------------------------------------------------- errors */

export type IpcErrorCode =
  | "db"
  | "config"
  | "validation"
  | "not_found"
  | "unsupported"
  | "io"
  | "cancelled"
  | "internal";

export class IpcError extends Error {
  readonly code: IpcErrorCode | string;
  readonly detail?: string;

  constructor(code: IpcErrorCode | string, message: string, detail?: string) {
    super(message);
    this.name = "IpcError";
    this.code = code;
    this.detail = detail;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Turn anything Tauri rejects with into one predictable shape. */
export function toIpcError(error: unknown): IpcError {
  if (error instanceof IpcError) return error;
  if (isRecord(error)) {
    const code = typeof error.code === "string" ? error.code : "internal";
    const message =
      typeof error.message === "string"
        ? error.message
        : typeof error.error === "string"
          ? error.error
          : String(error);
    const detail = typeof error.detail === "string" ? error.detail : undefined;
    return new IpcError(code, message, detail);
  }
  if (typeof error === "string") return new IpcError("internal", error);
  if (error instanceof Error) {
    return new IpcError("internal", error.message);
  }
  return new IpcError("internal", "The command failed without a message.");
}

export function errorText(error: unknown): string {
  const e = toIpcError(error);
  return e.code ? `${e.code}: ${e.message}` : e.message;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw toIpcError(error);
  }
}

/* ---------------------------------------------------------------- app info */

export function appInfo(): Promise<AppInfo> {
  return call<AppInfo>("app_info");
}

/* -------------------------------------------------------------- connections */

export function listConnections(): Promise<ConnectionProfile[]> {
  return call<ConnectionProfile[]>("list_connections");
}

export function saveConnection(input: ConnectionInput): Promise<ConnectionProfile> {
  return call<ConnectionProfile>("save_connection", { input });
}

export function deleteConnection(id: string): Promise<void> {
  return call<void>("delete_connection", { id });
}

export function testConnection(input: ConnectionInput): Promise<ConnectionInfo> {
  return call<ConnectionInfo>("test_connection", { input });
}

export function probeSshHostKey(input: ConnectionInput): Promise<SshHostKeyInfo> {
  return call<SshHostKeyInfo>("probe_ssh_host_key", { input });
}

export function connectConnection(id: string): Promise<ConnectionInfo> {
  return call<ConnectionInfo>("connect_connection", { id });
}

export function disconnectConnection(id: string): Promise<void> {
  return call<void>("disconnect_connection", { id });
}

export function listDatabases(id: string): Promise<string[]> {
  return call<string[]>("list_databases", { id });
}

/* ---------------------------------------------------------- objects/schema */

export function listSchemas(id: string, database: string): Promise<string[]> {
  return call<string[]>("list_schemas", { id, database });
}

export function listObjects(
  id: string,
  database: string,
  schema: string,
): Promise<DbObject[]> {
  return call<DbObject[]>("list_objects", { id, database, schema });
}

export function getTableSchema(
  id: string,
  database: string,
  schema: string,
  table: string,
): Promise<TableSchema> {
  return call<TableSchema>("get_table_schema", { id, database, schema, table });
}

export function dropTable(
  id: string,
  database: string,
  schema: string,
  table: string,
): Promise<void> {
  return call<void>("drop_table", { id, database, schema, table });
}

export function createSchema(
  id: string,
  database: string,
  schema: string,
): Promise<void> {
  return call<void>("create_schema", { id, database, schema });
}

export function dropSchema(
  id: string,
  database: string,
  schema: string,
): Promise<void> {
  return call<void>("drop_schema", { id, database, schema });
}

export function createDatabase(id: string, database: string): Promise<void> {
  return call<void>("create_database", { id, database });
}

export function dropDatabase(id: string, database: string): Promise<void> {
  return call<void>("drop_database", { id, database });
}

/* ------------------------------------------------------------ query / grid */

export function scanQueryParameters(id: string, sql: string): Promise<QueryParameters> {
  return call<QueryParameters>("scan_query_parameters", { id, sql });
}

export function queryTarget(
  id: string,
  database: string,
  schema: string,
  sql: string,
): Promise<QueryTarget | null> {
  return call<QueryTarget | null>("query_target", { id, database, schema, sql });
}

export function executeQuery(
  id: string,
  database: string,
  schema: string,
  sql: string,
  limit?: number,
  queryId?: string | null,
  params?: QueryParams | null,
): Promise<QueryResult> {
  return call<QueryResult>("execute_query", {
    id,
    database,
    schema,
    sql,
    limit,
    queryId,
    params,
  });
}

export function cancelQuery(queryId: string): Promise<CancelResult> {
  return call<CancelResult>("cancel_query", { queryId });
}

export function terminateQuery(queryId: string): Promise<CancelResult> {
  return call<CancelResult>("terminate_query", { queryId });
}

export function fetchRows(
  id: string,
  database: string,
  schema: string,
  table: string,
  query: RowQuery,
): Promise<TablePage> {
  return call<TablePage>("fetch_rows", { id, database, schema, table, query });
}

export function insertRow(
  id: string,
  database: string,
  schema: string,
  table: string,
  values: Record<string, Cell>,
): Promise<WriteResult> {
  return call<WriteResult>("insert_row", { id, database, schema, table, values });
}

export function updateRow(
  id: string,
  database: string,
  schema: string,
  table: string,
  values: Record<string, Cell>,
  key: Record<string, Cell>,
): Promise<WriteResult> {
  return call<WriteResult>("update_row", { id, database, schema, table, values, key });
}

export function deleteRow(
  id: string,
  database: string,
  schema: string,
  table: string,
  key: Record<string, Cell>,
): Promise<WriteResult> {
  return call<WriteResult>("delete_row", { id, database, schema, table, key });
}

/* ---------------------------------------------------------- table designer */

export function previewTableDesign(
  id: string,
  database: string,
  schema: string,
  design: TableDesign,
): Promise<DdlPreview> {
  return call<DdlPreview>("preview_table_design", { id, database, schema, design });
}

export function applyTableDesign(
  id: string,
  database: string,
  schema: string,
  design: TableDesign,
): Promise<DdlPreview> {
  return call<DdlPreview>("apply_table_design", { id, database, schema, design });
}

/* ----------------------------------------------------------- import/export */

export function exportData(request: ExportRequest): Promise<ExportResult> {
  return call<ExportResult>("export_data", { request });
}

export function transferTable(request: TransferRequest): Promise<TransferResult> {
  return call<TransferResult>("transfer_table", { request });
}

export function importData(request: ImportRequest): Promise<ImportResult> {
  return call<ImportResult>("import_data", { request });
}

/* -------------------------------------------------------------- comparison */

export function compareTable(request: CompareTableRequest): Promise<RowDiffPreview> {
  return call<RowDiffPreview>("compare_table", { request });
}

export function compareSchema(request: SchemaDiffRequest): Promise<SchemaDiffPreview> {
  return call<SchemaDiffPreview>("compare_schema", { request });
}

export function applyDiff(diffId: string): Promise<DiffApplyResult> {
  return call<DiffApplyResult>("apply_diff", { diffId });
}

/* ----------------------------------------------------------- backup/restore */

export function backupDatabase(request: BackupRequest): Promise<BackupResult> {
  return call<BackupResult>("backup_database", { request });
}

export function restoreDatabase(request: RestoreRequest): Promise<RestoreResult> {
  return call<RestoreResult>("restore_database", { request });
}

/* ------------------------------------------------------------- jobs */

export function listJobs(): Promise<ScheduledJob[]> {
  return call<ScheduledJob[]>("list_jobs");
}

export function saveJob(job: ScheduledJob): Promise<ScheduledJob> {
  return call<ScheduledJob>("save_job", { job });
}

export function deleteJob(id: string): Promise<void> {
  return call<void>("delete_job", { id });
}

export function runJobNow(id: string): Promise<JobRun> {
  return call<JobRun>("run_job_now", { id });
}

export function listJobRuns(): Promise<JobRun[]> {
  return call<JobRun[]>("list_job_runs");
}

/* --------------------------------------------------------- users / roles */

export function listDbUsers(connectionId: string): Promise<DbUser[]> {
  return call<DbUser[]>("list_db_users", { connectionId });
}

export function createDbUser(request: CreateDbUserRequest): Promise<void> {
  return call<void>("create_db_user", { request });
}

export function dropDbUser(request: DropDbUserRequest): Promise<void> {
  return call<void>("drop_db_user", { request });
}

export function listGrants(request: GrantsRequest): Promise<GrantEntry[]> {
  return call<GrantEntry[]>("list_grants", { request });
}

export function grantPrivilege(request: PrivilegeRequest): Promise<void> {
  return call<void>("grant_privilege", { request });
}

export function revokePrivilege(request: PrivilegeRequest): Promise<void> {
  return call<void>("revoke_privilege", { request });
}

/* ------------------------------------------------------------ ER graph */

export function getSchemaGraph(
  id: string,
  database: string,
  schema: string,
): Promise<SchemaGraph> {
  return call<SchemaGraph>("get_schema_graph", { id, database, schema });
}

/* --------------------------------------------------------------- clipboard */

export function copySql(request: CopySqlRequest): Promise<CopyTextResult> {
  return call<CopyTextResult>("copy_sql", { request });
}

export function mongoCopy(request: MongoCopyRequest): Promise<CopyTextResult> {
  return call<CopyTextResult>("mongo_copy", { request });
}

/* ------------------------------------------------------------------ mongo */

export function mongoFind(request: MongoFindRequest): Promise<MongoPage> {
  return call<MongoPage>("mongo_find", { request });
}

export function mongoInsert(request: MongoWriteRequest): Promise<{ insertedId: string }> {
  return call<{ insertedId: string }>("mongo_insert", { request });
}

export function mongoUpdate(
  request: MongoWriteRequest,
): Promise<{ matched: number; modified: number }> {
  return call<{ matched: number; modified: number }>("mongo_update", { request });
}

export function mongoDelete(request: MongoWriteRequest): Promise<{ deleted: number }> {
  return call<{ deleted: number }>("mongo_delete", { request });
}

export function mongoListIndexes(
  connectionId: string,
  database: string,
  collection: string,
): Promise<MongoIndex[]> {
  return call<MongoIndex[]>("mongo_list_indexes", { connectionId, database, collection });
}

export function mongoDropIndex(
  connectionId: string,
  database: string,
  collection: string,
  name: string,
): Promise<void> {
  return call<void>("mongo_drop_index", { connectionId, database, collection, name });
}

export function mongoCreateIndex(
  connectionId: string,
  database: string,
  collection: string,
  keys: string,
  unique: boolean,
): Promise<{ name: string }> {
  return call<{ name: string }>("mongo_create_index", {
    connectionId,
    database,
    collection,
    keys,
    unique,
  });
}

export function mongoCreateCollection(
  connectionId: string,
  database: string,
  collection: string,
): Promise<void> {
  return call<void>("mongo_create_collection", { connectionId, database, collection });
}

export function mongoCreateDatabase(
  connectionId: string,
  database: string,
  collection: string,
): Promise<void> {
  return call<void>("mongo_create_database", { connectionId, database, collection });
}

export function mongoDropCollection(
  connectionId: string,
  database: string,
  collection: string,
): Promise<void> {
  return call<void>("mongo_drop_collection", { connectionId, database, collection });
}

export function mongoDropDatabase(connectionId: string, database: string): Promise<void> {
  return call<void>("mongo_drop_database", { connectionId, database });
}

export function mongoRenameCollection(
  connectionId: string,
  database: string,
  collection: string,
  newName: string,
): Promise<void> {
  return call<void>("mongo_rename_collection", {
    connectionId,
    database,
    collection,
    newName,
  });
}

/* --------------------------------------------------------------- terminal */

export function terminalOpen(
  options: TerminalOptions,
  onEvent: Channel<TerminalEvent>,
): Promise<{ sessionId: string }> {
  return call<{ sessionId: string }>("terminal_open", { options, onEvent });
}

export function terminalWrite(sessionId: string, data: string): Promise<void> {
  return call<void>("terminal_write", { sessionId, data });
}

export function terminalResize(sessionId: string, cols: number, rows: number): Promise<void> {
  return call<void>("terminal_resize", { sessionId, cols, rows });
}

export function terminalClose(sessionId: string): Promise<void> {
  return call<void>("terminal_close", { sessionId });
}

export function listSavedQueries(): Promise<SavedQuery[]> {
  return call<SavedQuery[]>("list_saved_queries", {});
}

export function saveSavedQuery(query: SavedQueryInput): Promise<SavedQuery> {
  return call<SavedQuery>("save_saved_query", { query });
}

export function deleteSavedQuery(id: string): Promise<void> {
  return call<void>("delete_saved_query", { id });
}

export function previewRenameObject(
  id: string,
  database: string,
  schema: string,
  objectKind: string,
  name: string,
  newName: string,
): Promise<DdlPreview> {
  return call<DdlPreview>("preview_rename_object", {
    id,
    database,
    schema,
    objectKind,
    name,
    newName,
  });
}

export function applyRenameObject(
  id: string,
  database: string,
  schema: string,
  objectKind: string,
  name: string,
  newName: string,
): Promise<DdlPreview> {
  return call<DdlPreview>("apply_rename_object", {
    id,
    database,
    schema,
    objectKind,
    name,
    newName,
  });
}
