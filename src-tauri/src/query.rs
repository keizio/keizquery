use std::collections::BTreeMap;
use std::time::Instant;

use base64::Engine;
use sqlx::mysql::MySqlRow;
use sqlx::postgres::PgRow;
use sqlx::{Column, Row, TypeInfo, ValueRef};

use crate::db::{self, PoolKind};
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::state::AppState;
use crate::types::*;

const HARD_ROW_CAP: usize = 50_000;

// ---------------------------------------------------------------- identifiers

pub fn quote_ident(dialect: Dialect, name: &str) -> String {
    match dialect {
        Dialect::Mysql | Dialect::Mariadb => format!("`{}`", name.replace('`', "``")),
        _ => format!("\"{}\"", name.replace('"', "\"\"")),
    }
}

pub fn qualify(dialect: Dialect, database: &str, table: &str) -> String {
    format!(
        "{}.{}",
        quote_ident(dialect, database),
        quote_ident(dialect, table)
    )
}

// ------------------------------------------------------------------- literals

fn quote_str(dialect: Dialect, value: &str) -> String {
    let escaped = match dialect {
        Dialect::Mysql | Dialect::Mariadb => value.replace('\\', "\\\\").replace('\'', "''"),
        _ => value.replace('\'', "''"),
    };
    format!("'{escaped}'")
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn numeric(raw: &str) -> AppResult<&str> {
    let ok = !raw.is_empty()
        && raw
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '-' | '+' | '.' | 'e' | 'E'));
    if ok {
        Ok(raw)
    } else {
        Err(AppError::validation(format!("Invalid numeric value: {raw}")))
    }
}

pub fn literal(dialect: Dialect, cell: &Cell) -> AppResult<String> {
    Ok(match cell {
        Cell::Null => "NULL".to_string(),
        Cell::Int { v } => numeric(v)?.to_string(),
        Cell::Dec { v } => numeric(v)?.to_string(),
        Cell::Float { v } => {
            if !v.is_finite() {
                return Err(AppError::validation("Non-finite float value."));
            }
            format!("{v}")
        }
        Cell::Bool { v } => {
            if *v {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        Cell::Text { v } => quote_str(dialect, v),
        Cell::Time { v } => quote_str(dialect, v),
        Cell::Uuid { v } => quote_str(dialect, v),
        Cell::Json { v } => quote_str(dialect, &serde_json::to_string(v)?),
        Cell::Bytes { v } => {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(v)
                .map_err(|e| AppError::validation(format!("Invalid base64 cell: {e}")))?;
            match dialect {
                Dialect::Mysql | Dialect::Mariadb => format!("X'{}'", hex(&bytes)),
                _ => format!("decode('{}','hex')", hex(&bytes)),
            }
        }
    })
}

// ---------------------------------------------------------------- statements

fn is_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

pub fn split_statements(sql: &str) -> Vec<String> {
    let chars: Vec<char> = sql.chars().collect();
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '\'' | '"' | '`' => {
                let quote = c;
                buf.push(c);
                i += 1;
                while i < chars.len() {
                    let ch = chars[i];
                    buf.push(ch);
                    if ch == '\\' && quote != '`' && i + 1 < chars.len() {
                        i += 1;
                        buf.push(chars[i]);
                    } else if ch == quote {
                        if i + 1 < chars.len() && chars[i + 1] == quote {
                            i += 1;
                            buf.push(chars[i]);
                        } else {
                            break;
                        }
                    }
                    i += 1;
                }
            }
            '-' if i + 1 < chars.len() && chars[i + 1] == '-' => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
                buf.push(' ');
                continue;
            }
            '#' => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
                buf.push(' ');
                continue;
            }
            '/' if i + 1 < chars.len() && chars[i + 1] == '*' => {
                i += 2;
                while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                    i += 1;
                }
                i = (i + 2).min(chars.len());
                buf.push(' ');
                continue;
            }
            '$' => {
                // PostgreSQL dollar-quoted string: $$...$$ or $tag$...$tag$
                let mut j = i + 1;
                while j < chars.len() && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                if j < chars.len() && chars[j] == '$' {
                    let tag: String = chars[i..=j].iter().collect();
                    buf.push_str(&tag);
                    let mut k = j + 1;
                    let tag_chars: Vec<char> = tag.chars().collect();
                    while k < chars.len() {
                        if chars[k] == '$' {
                            let end = k + tag_chars.len();
                            if end <= chars.len() && chars[k..end] == tag_chars[..] {
                                for ch in &chars[k..end] {
                                    buf.push(*ch);
                                }
                                k = end;
                                break;
                            }
                        }
                        buf.push(chars[k]);
                        k += 1;
                    }
                    i = k;
                    continue;
                }
                buf.push(c);
            }
            ';' => {
                let trimmed = buf.trim();
                if !trimmed.is_empty() {
                    out.push(trimmed.to_string());
                }
                buf.clear();
            }
            _ => buf.push(c),
        }
        i += 1;
    }
    let trimmed = buf.trim();
    if !trimmed.is_empty() {
        out.push(trimmed.to_string());
    }
    out
}

fn starts_with_keyword(sql: &str, keyword: &str) -> bool {
    let head: String = sql
        .trim_start()
        .chars()
        .take(keyword.len())
        .collect::<String>()
        .to_uppercase();
    head == keyword
        && sql
            .trim_start()
            .chars()
            .nth(keyword.len())
            .map(|c| !is_word_char(c))
            .unwrap_or(true)
}

pub fn looks_write(sql: &str) -> bool {
    const WRITES: [&str; 14] = [
        "INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "ALTER", "TRUNCATE", "RENAME", "GRANT",
        "REVOKE", "VACUUM", "REINDEX", "COMMENT", "MERGE",
    ];
    let head = sql.trim_start();
    for w in WRITES {
        if starts_with_keyword(head, w) {
            return true;
        }
    }
    if starts_with_keyword(head, "WITH") || starts_with_keyword(head, "EXPLAIN") {
        let upper = head.to_uppercase();
        for w in [" INSERT ", " UPDATE ", " DELETE ", " MERGE "] {
            if upper.contains(w) {
                return true;
            }
        }
    }
    false
}

fn is_select_like(sql: &str) -> bool {
    ["SELECT", "SHOW", "DESCRIBE", "DESC", "EXPLAIN", "VALUES", "TABLE", "WITH"]
        .iter()
        .any(|k| starts_with_keyword(sql, k))
}

// ------------------------------------------------------------------ decoding

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn decode_mysql(row: &MySqlRow, idx: usize) -> Cell {
    let raw = match row.try_get_raw(idx) {
        Ok(v) => v,
        Err(_) => return Cell::Null,
    };
    if raw.is_null() {
        return Cell::Null;
    }
    let name = raw.type_info().name().to_uppercase();
    match name.as_str() {
        "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "INTEGER" | "BIGINT" | "INT UNSIGNED"
        | "BIGINT UNSIGNED" | "TINYINT UNSIGNED" | "SMALLINT UNSIGNED" | "MEDIUMINT UNSIGNED"
        | "YEAR" => {
            if let Ok(v) = row.try_get::<i64, _>(idx) {
                return Cell::Int { v: v.to_string() };
            }
            if let Ok(v) = row.try_get::<u64, _>(idx) {
                return Cell::Int { v: v.to_string() };
            }
        }
        "DECIMAL" | "NUMERIC" => {
            if let Ok(v) = row.try_get::<sqlx::types::BigDecimal, _>(idx) {
                return Cell::Dec { v: v.to_string() };
            }
        }
        "FLOAT" => {
            if let Ok(v) = row.try_get::<f32, _>(idx) {
                return Cell::Float { v: v as f64 };
            }
        }
        "DOUBLE" => {
            if let Ok(v) = row.try_get::<f64, _>(idx) {
                return Cell::Float { v };
            }
        }
        "BIT" => {
            if let Ok(v) = row.try_get::<Vec<u8>, _>(idx) {
                return Cell::Bytes { v: b64(&v) };
            }
        }
        "JSON" => {
            if let Ok(v) = row.try_get::<serde_json::Value, _>(idx) {
                return Cell::Json { v };
            }
        }
        "BLOB" | "TINYBLOB" | "MEDIUMBLOB" | "LONGBLOB" | "BINARY" | "VARBINARY" | "GEOMETRY" => {
            if let Ok(v) = row.try_get::<Vec<u8>, _>(idx) {
                return Cell::Bytes { v: b64(&v) };
            }
        }
        "DATE" => {
            if let Ok(v) = row.try_get::<chrono::NaiveDate, _>(idx) {
                return Cell::Time {
                    v: v.format("%Y-%m-%d").to_string(),
                };
            }
        }
        "DATETIME" | "TIMESTAMP" => {
            if let Ok(v) = row.try_get::<chrono::NaiveDateTime, _>(idx) {
                return Cell::Time {
                    v: v.format("%Y-%m-%dT%H:%M:%S%.f").to_string(),
                };
            }
        }
        "TIME" => {
            if let Ok(v) = row.try_get::<chrono::NaiveTime, _>(idx) {
                return Cell::Time {
                    v: v.format("%H:%M:%S%.f").to_string(),
                };
            }
        }
        _ => {}
    }
    if let Ok(v) = row.try_get::<String, _>(idx) {
        return Cell::Text { v };
    }
    if let Ok(v) = row.try_get::<Vec<u8>, _>(idx) {
        return Cell::Bytes { v: b64(&v) };
    }
    Cell::Text {
        v: format!("<undecodable {}>", name),
    }
}

fn decode_pg(row: &PgRow, idx: usize) -> Cell {
    let raw = match row.try_get_raw(idx) {
        Ok(v) => v,
        Err(_) => return Cell::Null,
    };
    if raw.is_null() {
        return Cell::Null;
    }
    let name = raw.type_info().name().to_uppercase();
    match name.as_str() {
        "INT2" => {
            if let Ok(v) = row.try_get::<i16, _>(idx) {
                return Cell::Int { v: v.to_string() };
            }
        }
        "INT4" | "OID" => {
            if let Ok(v) = row.try_get::<i32, _>(idx) {
                return Cell::Int { v: v.to_string() };
            }
        }
        "INT8" => {
            if let Ok(v) = row.try_get::<i64, _>(idx) {
                return Cell::Int { v: v.to_string() };
            }
        }
        "NUMERIC" | "MONEY" => {
            if let Ok(v) = row.try_get::<sqlx::types::BigDecimal, _>(idx) {
                return Cell::Dec { v: v.to_string() };
            }
        }
        "FLOAT4" => {
            if let Ok(v) = row.try_get::<f32, _>(idx) {
                return Cell::Float { v: v as f64 };
            }
        }
        "FLOAT8" => {
            if let Ok(v) = row.try_get::<f64, _>(idx) {
                return Cell::Float { v };
            }
        }
        "BOOL" => {
            if let Ok(v) = row.try_get::<bool, _>(idx) {
                return Cell::Bool { v };
            }
        }
        "JSON" | "JSONB" => {
            if let Ok(v) = row.try_get::<serde_json::Value, _>(idx) {
                return Cell::Json { v };
            }
        }
        "BYTEA" => {
            if let Ok(v) = row.try_get::<Vec<u8>, _>(idx) {
                return Cell::Bytes { v: b64(&v) };
            }
        }
        "UUID" => {
            if let Ok(v) = row.try_get::<uuid::Uuid, _>(idx) {
                return Cell::Uuid { v: v.to_string() };
            }
        }
        "DATE" => {
            if let Ok(v) = row.try_get::<chrono::NaiveDate, _>(idx) {
                return Cell::Time {
                    v: v.format("%Y-%m-%d").to_string(),
                };
            }
        }
        "TIMESTAMP" => {
            if let Ok(v) = row.try_get::<chrono::NaiveDateTime, _>(idx) {
                return Cell::Time {
                    v: v.format("%Y-%m-%dT%H:%M:%S%.f").to_string(),
                };
            }
        }
        "TIMESTAMPTZ" => {
            if let Ok(v) = row.try_get::<chrono::DateTime<chrono::Utc>, _>(idx) {
                return Cell::Time {
                    v: v.to_rfc3339(),
                };
            }
        }
        "TIME" => {
            if let Ok(v) = row.try_get::<chrono::NaiveTime, _>(idx) {
                return Cell::Time {
                    v: v.format("%H:%M:%S%.f").to_string(),
                };
            }
        }
        _ => {}
    }
    if let Ok(v) = row.try_get::<String, _>(idx) {
        return Cell::Text { v };
    }
    if let Ok(v) = row.try_get::<Vec<u8>, _>(idx) {
        return Cell::Bytes { v: b64(&v) };
    }
    Cell::Text {
        v: format!("<undecodable {}>", name),
    }
}

fn columns_mysql(rows: &[MySqlRow]) -> Vec<ResultColumn> {
    rows.first()
        .map(|row| {
            row.columns()
                .iter()
                .map(|c| ResultColumn {
                    name: c.name().to_string(),
                    type_name: c.type_info().name().to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn columns_pg(rows: &[PgRow]) -> Vec<ResultColumn> {
    rows.first()
        .map(|row| {
            row.columns()
                .iter()
                .map(|c| ResultColumn {
                    name: c.name().to_string(),
                    type_name: c.type_info().name().to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

// ------------------------------------------------------------------ execution

fn ensure_writable(profile: &ConnectionProfile) -> AppResult<()> {
    if profiles::is_read_only(profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to run writes.",
        ));
    }
    Ok(())
}

pub async fn execute(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    sql: &str,
    limit: Option<u32>,
) -> AppResult<QueryResult> {
    execute_with_cancel(state, connection_id, database, schema, sql, limit, None).await
}

pub async fn execute_with_cancel(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    sql: &str,
    limit: Option<u32>,
    query_id: Option<&str>,
) -> AppResult<QueryResult> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "SQL queries are not available for MongoDB connections.",
        ));
    }
    let statements = split_statements(sql);
    if statements.is_empty() {
        return Err(AppError::validation("Nothing to run."));
    }
    for st in &statements {
        if looks_write(st) {
            ensure_writable(&profile)?;
        }
    }
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let cap = limit.unwrap_or(500).clamp(1, 5000) as usize;
    let started = Instant::now();
    let total = statements.len();

    let result = match &kind {
        PoolKind::MySql(pool) => {
            let mut conn = pool.acquire().await?;
            let connection_server_id: u64 = sqlx::query_scalar("SELECT CONNECTION_ID()")
                .fetch_one(&mut *conn)
                .await?;
            crate::cancel::register(
                state,
                query_id,
                connection_id,
                crate::cancel::BackendRef::MySql(connection_server_id),
            );
            run_script_mysql(state, query_id, &mut conn, &statements, cap, total, started).await
        }
        PoolKind::Pg(pool) => {
            let mut conn = pool.acquire().await?;
            if !schema.trim().is_empty() {
                let set_path = format!(
                    "SET search_path TO {}",
                    quote_ident(Dialect::Postgres, schema)
                );
                sqlx::query(&set_path).execute(&mut *conn).await?;
            }
            let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
                .fetch_one(&mut *conn)
                .await?;
            crate::cancel::register(
                state,
                query_id,
                connection_id,
                crate::cancel::BackendRef::Postgres(pid),
            );
            run_script_pg(state, query_id, &mut conn, &statements, cap, total, started).await
        }
        PoolKind::Mongo(_) => Err(AppError::unsupported(
            "SQL queries are not available for MongoDB connections.",
        )),
    };
    crate::cancel::remove(state, query_id);
    result
}

fn cancelled() -> AppError {
    AppError::new("cancelled", "Query cancelled.")
}

fn finish(
    mut last: QueryResult,
    notices: Vec<String>,
    total: usize,
    started: Instant,
) -> QueryResult {
    last.statements = total;
    last.duration_ms = started.elapsed().as_millis() as u64;
    last.notices.extend(notices);
    last
}

async fn run_script_mysql(
    state: &AppState,
    query_id: Option<&str>,
    conn: &mut sqlx::MySqlConnection,
    statements: &[String],
    cap: usize,
    total: usize,
    started: Instant,
) -> AppResult<QueryResult> {
    let mut notices = Vec::new();
    let mut last = QueryResult::empty();
    for (i, st) in statements.iter().enumerate() {
        if crate::cancel::is_cancelled(state, query_id) {
            return Err(cancelled());
        }
        let one = run_mysql(conn, st, cap).await?;
        if total > 1 {
            notices.push(format!(
                "{}: {} row(s), {} affected",
                i + 1,
                one.row_count,
                one.affected_rows
            ));
        }
        if one.row_count > cap {
            notices.push(format!(
                "Showing the first {cap} of {} row(s).",
                one.row_count
            ));
        }
        last = one;
    }
    Ok(finish(last, notices, total, started))
}

async fn run_script_pg(
    state: &AppState,
    query_id: Option<&str>,
    conn: &mut sqlx::PgConnection,
    statements: &[String],
    cap: usize,
    total: usize,
    started: Instant,
) -> AppResult<QueryResult> {
    let mut notices = Vec::new();
    let mut last = QueryResult::empty();
    for (i, st) in statements.iter().enumerate() {
        if crate::cancel::is_cancelled(state, query_id) {
            return Err(cancelled());
        }
        let one = run_pg(conn, st, cap).await?;
        if total > 1 {
            notices.push(format!(
                "{}: {} row(s), {} affected",
                i + 1,
                one.row_count,
                one.affected_rows
            ));
        }
        if one.row_count > cap {
            notices.push(format!(
                "Showing the first {cap} of {} row(s).",
                one.row_count
            ));
        }
        last = one;
    }
    Ok(finish(last, notices, total, started))
}

async fn run_mysql(
    conn: &mut sqlx::MySqlConnection,
    sql: &str,
    cap: usize,
) -> AppResult<QueryResult> {
    let started = Instant::now();
    let mut result = if is_select_like(sql) {
        let rows = sqlx::query(sql).fetch_all(&mut *conn).await?;
        let columns = columns_mysql(&rows);
        let mut data: Vec<Vec<Cell>> = rows
            .iter()
            .map(|r| (0..r.columns().len()).map(|i| decode_mysql(r, i)).collect())
            .collect();
        let fetched = data.len();
        if data.len() > cap {
            data.truncate(cap);
        }
        QueryResult {
            columns,
            row_count: fetched,
            rows: data,
            affected_rows: 0,
            last_insert_id: None,
            duration_ms: started.elapsed().as_millis() as u64,
            statements: 1,
            notices: vec![],
        }
    } else {
        let res = sqlx::query(sql).execute(&mut *conn).await?;
        QueryResult {
            columns: vec![],
            rows: vec![],
            row_count: 0,
            affected_rows: res.rows_affected(),
            last_insert_id: if res.last_insert_id() > 0 {
                Some(res.last_insert_id().to_string())
            } else {
                None
            },
            duration_ms: started.elapsed().as_millis() as u64,
            statements: 1,
            notices: vec![],
        }
    };
    if result.rows.len() == HARD_ROW_CAP {
        result
            .notices
            .push(format!("Result capped at {HARD_ROW_CAP} rows."));
    }
    Ok(result)
}

async fn run_pg(
    conn: &mut sqlx::PgConnection,
    sql: &str,
    cap: usize,
) -> AppResult<QueryResult> {
    let started = Instant::now();
    let mut result = if is_select_like(sql) {
        let rows = sqlx::query(sql).fetch_all(&mut *conn).await?;
        let columns = columns_pg(&rows);
        let mut data: Vec<Vec<Cell>> = rows
            .iter()
            .map(|r| (0..r.columns().len()).map(|i| decode_pg(r, i)).collect())
            .collect();
        let fetched = data.len();
        if data.len() > cap {
            data.truncate(cap);
        }
        QueryResult {
            columns,
            row_count: fetched,
            rows: data,
            affected_rows: 0,
            last_insert_id: None,
            duration_ms: started.elapsed().as_millis() as u64,
            statements: 1,
            notices: vec![],
        }
    } else {
        let res = sqlx::query(sql).execute(&mut *conn).await?;
        QueryResult {
            columns: vec![],
            rows: vec![],
            row_count: 0,
            affected_rows: res.rows_affected(),
            last_insert_id: None,
            duration_ms: started.elapsed().as_millis() as u64,
            statements: 1,
            notices: vec![],
        }
    };
    if result.rows.len() == HARD_ROW_CAP {
        result
            .notices
            .push(format!("Result capped at {HARD_ROW_CAP} rows."));
    }
    Ok(result)
}

// --------------------------------------------------------------- table access

fn where_clause(dialect: Dialect, filters: &[Filter]) -> AppResult<String> {
    if filters.is_empty() {
        return Ok(String::new());
    }
    let mut parts = Vec::new();
    for f in filters {
        let col = quote_ident(dialect, &f.column);
        let part = match f.op.as_str() {
            "eq" => format!("{col} = {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "ne" => format!("{col} <> {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "gt" => format!("{col} > {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "gte" => format!("{col} >= {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "lt" => format!("{col} < {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "lte" => format!("{col} <= {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "like" => format!("{col} LIKE {}", literal(dialect, f.value.as_ref().ok_or_else(|| AppError::validation("Filter value missing."))?)?),
            "isNull" => format!("{col} IS NULL"),
            "notNull" => format!("{col} IS NOT NULL"),
            other => return Err(AppError::validation(format!("Unsupported filter operator: {other}"))),
        };
        parts.push(part);
    }
    Ok(format!(" WHERE {}", parts.join(" AND ")))
}

pub async fn fetch_rows(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    query: RowQuery,
) -> AppResult<TablePage> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported("Use the collection view for MongoDB."));
    }
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let dialect = profile.dialect;
    let target = qualify(dialect, schema, table);
    let limit = query.limit.clamp(1, 1000);
    let where_sql = where_clause(dialect, &query.filters)?;
    let started = Instant::now();

    let mut order_sql = String::new();
    if !query.order_by.is_empty() {
        let parts: Vec<String> = query
            .order_by
            .iter()
            .map(|o| {
                let dir = if o.dir.eq_ignore_ascii_case("desc") {
                    "DESC"
                } else {
                    "ASC"
                };
                format!("{} {}", quote_ident(dialect, &o.column), dir)
            })
            .collect();
        order_sql = format!(" ORDER BY {}", parts.join(", "));
    }

    let sql = format!("SELECT * FROM {target}{where_sql}{order_sql} LIMIT {limit} OFFSET {}", query.offset);
    let count_sql = format!("SELECT COUNT(*) FROM {target}{where_sql}");

    match kind {
        PoolKind::MySql(pool) => {
            let rows = sqlx::query(&sql).fetch_all(&pool).await?;
            let columns = columns_mysql(&rows);
            let data = rows
                .iter()
                .map(|r| (0..r.columns().len()).map(|i| decode_mysql(r, i)).collect())
                .collect();
            let total = sqlx::query_scalar::<_, i64>(&count_sql)
                .fetch_optional(&pool)
                .await
                .ok()
                .flatten();
            Ok(TablePage {
                columns,
                rows: data,
                total,
                duration_ms: started.elapsed().as_millis() as u64,
            })
        }
        PoolKind::Pg(pool) => {
            let rows = sqlx::query(&sql).fetch_all(&pool).await?;
            let columns = columns_pg(&rows);
            let data = rows
                .iter()
                .map(|r| (0..r.columns().len()).map(|i| decode_pg(r, i)).collect())
                .collect();
            let total = sqlx::query_scalar::<_, i64>(&count_sql)
                .fetch_optional(&pool)
                .await
                .ok()
                .flatten();
            Ok(TablePage {
                columns,
                rows: data,
                total,
                duration_ms: started.elapsed().as_millis() as u64,
            })
        }
        PoolKind::Mongo(_) => Err(AppError::unsupported("Use the collection view for MongoDB.")),
    }
}

async fn run_write(
    state: &AppState,
    connection_id: &str,
    database: &str,
    sql: String,
) -> AppResult<WriteResult> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported("Use the document editor for MongoDB."));
    }
    ensure_writable(&profile)?;
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    match kind {
        PoolKind::MySql(pool) => {
            let res = sqlx::query(&sql).execute(&pool).await?;
            Ok(WriteResult {
                affected_rows: res.rows_affected(),
            })
        }
        PoolKind::Pg(pool) => {
            let res = sqlx::query(&sql).execute(&pool).await?;
            Ok(WriteResult {
                affected_rows: res.rows_affected(),
            })
        }
        PoolKind::Mongo(_) => Err(AppError::unsupported("Use the document editor for MongoDB.")),
    }
}

fn key_clause(dialect: Dialect, key: &BTreeMap<String, Cell>) -> AppResult<String> {
    if key.is_empty() {
        return Err(AppError::validation(
            "A primary key is required to change this row.",
        ));
    }
    let parts: Vec<String> = key
        .iter()
        .map(|(col, cell)| Ok(format!("{} = {}", quote_ident(dialect, col), literal(dialect, cell)?)))
        .collect::<AppResult<Vec<_>>>()?;
    Ok(parts.join(" AND "))
}

pub async fn insert_row(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    values: BTreeMap<String, Cell>,
) -> AppResult<WriteResult> {
    let profile = db::profile(state, connection_id)?;
    if values.is_empty() {
        return Err(AppError::validation("No values to insert."));
    }
    let dialect = profile.dialect;
    let cols: Vec<String> = values.keys().map(|c| quote_ident(dialect, c)).collect();
    let vals: Vec<String> = values
        .values()
        .map(|v| literal(dialect, v))
        .collect::<AppResult<Vec<_>>>()?;
    let sql = format!(
        "INSERT INTO {}({}) VALUES ({})",
        qualify(dialect, schema, table),
        cols.join(", "),
        vals.join(", ")
    );
    run_write(state, connection_id, database, sql).await
}

pub async fn update_row(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    values: BTreeMap<String, Cell>,
    key: BTreeMap<String, Cell>,
) -> AppResult<WriteResult> {
    let profile = db::profile(state, connection_id)?;
    if values.is_empty() {
        return Err(AppError::validation("No values to update."));
    }
    let dialect = profile.dialect;
    let sets: Vec<String> = values
        .iter()
        .map(|(c, v)| Ok(format!("{} = {}", quote_ident(dialect, c), literal(dialect, v)?)))
        .collect::<AppResult<Vec<_>>>()?;
    let sql = format!(
        "UPDATE {} SET {} WHERE {}",
        qualify(dialect, schema, table),
        sets.join(", "),
        key_clause(dialect, &key)?
    );
    run_write(state, connection_id, database, sql).await
}

pub async fn delete_row(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    key: BTreeMap<String, Cell>,
) -> AppResult<WriteResult> {
    let profile = db::profile(state, connection_id)?;
    let dialect = profile.dialect;
    let sql = format!(
        "DELETE FROM {} WHERE {}",
        qualify(dialect, schema, table),
        key_clause(dialect, &key)?
    );
    run_write(state, connection_id, database, sql).await
}

// ---------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_semicolons_outside_strings_and_comments() {
        let sql = "SELECT ';' AS a; -- trailing ;\nSELECT 2; /* ; */ SELECT 3";
        let parts = split_statements(sql);
        assert_eq!(parts, vec!["SELECT ';' AS a", "SELECT 2", "SELECT 3"]);
    }

    #[test]
    fn keeps_dollar_quoted_bodies() {
        let sql = "CREATE FUNCTION f() RETURNS int AS $$ BEGIN; RETURN 1; END; $$ LANGUAGE plpgsql; SELECT 1";
        let parts = split_statements(sql);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].contains("END;"));
    }

    #[test]
    fn escapes_mysql_values() {
        let cell = Cell::Text {
            v: r"it's a \ test".into(),
        };
        assert_eq!(
            literal(Dialect::Mysql, &cell).unwrap(),
            r"'it''s a \\ test'"
        );
        assert_eq!(
            literal(Dialect::Postgres, &cell).unwrap(),
            r"'it''s a \ test'"
        );
    }

    #[test]
    fn detects_writes_behind_ctes() {
        assert!(looks_write("WITH x AS (SELECT 1) DELETE FROM t"));
        assert!(!looks_write("WITH x AS (SELECT 1) SELECT * FROM x"));
        assert!(looks_write("insert into t values (1)"));
    }

    #[test]
    fn quotes_identifiers_per_dialect() {
        assert_eq!(quote_ident(Dialect::Mysql, "a`b"), "`a``b`");
        assert_eq!(quote_ident(Dialect::Postgres, "a\"b"), "\"a\"\"b\"");
    }
}
