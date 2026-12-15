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

// ---------------------------------------------------------------- parameters

#[derive(Debug, Clone, PartialEq, Eq)]
enum Placeholder {
    Question,
    Dollar(usize),
    Named(String),
}

#[derive(Debug, Clone)]
struct Token {
    start: usize,
    end: usize,
    placeholder: Placeholder,
}

fn is_ident_start(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_'
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn skip_line(text: &str, start: usize) -> usize {
    match text[start..].find('\n') {
        Some(index) => start + index + 1,
        None => text.len(),
    }
}

fn skip_block(text: &str, start: usize) -> usize {
    match text[start + 2..].find("*/") {
        Some(index) => start + 2 + index + 2,
        None => text.len(),
    }
}

fn skip_quoted(text: &str, start: usize, quote: char) -> usize {
    let mut i = start + quote.len_utf8();
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap_or(' ');
        i += ch.len_utf8();
        if ch == '\\' && quote != '`' {
            if let Some(next) = text[i..].chars().next() {
                i += next.len_utf8();
            }
        } else if ch == quote {
            if text[i..].starts_with(quote) {
                i += quote.len_utf8();
            } else {
                return i;
            }
        }
    }
    i
}

fn dollar_quote(text: &str, start: usize) -> Option<usize> {
    let rest = &text[start + 1..];
    let mut tag_end = None;
    for (index, ch) in rest.char_indices() {
        if ch == '$' {
            tag_end = Some(index);
            break;
        }
        if !is_ident_char(ch) {
            return None;
        }
    }
    let tag_end = tag_end?;
    let closing = format!("${}$", &rest[..tag_end]);
    let body_start = start + 1 + tag_end + 1;
    Some(match text[body_start..].find(&closing) {
        Some(index) => body_start + index + closing.len(),
        None => text.len(),
    })
}

fn scan_tokens(dialect: Dialect, text: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut i = 0usize;
    let mut brackets = 0usize;
    while i < text.len() {
        let ch = match text[i..].chars().next() {
            Some(ch) => ch,
            None => break,
        };
        let len = ch.len_utf8();
        match ch {
            '\'' | '"' | '`' => i = skip_quoted(text, i, ch),
            '-' if text[i..].starts_with("--") => i = skip_line(text, i),
            '#' => i = skip_line(text, i),
            '/' if text[i..].starts_with("/*") => i = skip_block(text, i),
            '$' if dialect == Dialect::Postgres => {
                let digits = text[i + 1..]
                    .find(|c: char| !c.is_ascii_digit())
                    .unwrap_or(text.len() - i - 1);
                if digits > 0 {
                    let number = text[i + 1..i + 1 + digits].parse::<usize>().unwrap_or(0);
                    if number > 0 {
                        tokens.push(Token {
                            start: i,
                            end: i + 1 + digits,
                            placeholder: Placeholder::Dollar(number),
                        });
                    }
                    i += 1 + digits;
                } else if let Some(end) = dollar_quote(text, i) {
                    i = end;
                } else {
                    i += len;
                }
            }
            '?' if dialect != Dialect::Postgres => {
                tokens.push(Token {
                    start: i,
                    end: i + 1,
                    placeholder: Placeholder::Question,
                });
                i += 1;
            }
            ':' => {
                let next = text[i + 1..].chars().next();
                match next {
                    Some(':') | Some('=') => {
                        i += 1 + next.map(|c| c.len_utf8()).unwrap_or(0);
                    }
                    Some(name) if is_ident_start(name) && brackets == 0 => {
                        let mut end = i + 1;
                        while end < text.len() {
                            match text[end..].chars().next() {
                                Some(c) if is_ident_char(c) => end += c.len_utf8(),
                                _ => break,
                            }
                        }
                        tokens.push(Token {
                            start: i,
                            end,
                            placeholder: Placeholder::Named(text[i + 1..end].to_string()),
                        });
                        i = end;
                    }
                    _ => i += len,
                }
            }
            '[' => {
                brackets += 1;
                i += len;
            }
            ']' => {
                brackets = brackets.saturating_sub(1);
                i += len;
            }
            _ => i += len,
        }
    }
    tokens
}

/// Report the placeholders of a script without touching a database. The script is
/// split exactly like execution, then each statement is scanned while skipping
/// strings, comments, dollar quotes, casts and array slices.
pub fn scan_parameters(dialect: Dialect, sql: &str) -> QueryParameters {
    let mut positional = 0usize;
    let mut named: Vec<String> = Vec::new();
    let mut mixed = false;
    for statement in split_statements(sql) {
        let mut has_positional = false;
        let mut has_named = false;
        let mut questions = 0usize;
        for token in scan_tokens(dialect, &statement) {
            match token.placeholder {
                Placeholder::Question => {
                    questions += 1;
                    positional = positional.max(questions);
                    has_positional = true;
                }
                Placeholder::Dollar(number) => {
                    positional = positional.max(number);
                    has_positional = true;
                }
                Placeholder::Named(name) => {
                    has_named = true;
                    if !named.iter().any(|seen| *seen == name) {
                        named.push(name);
                    }
                }
            }
        }
        if has_positional && has_named {
            mixed = true;
        }
    }
    QueryParameters {
        positional,
        named,
        mixed,
    }
}

fn substitute(
    dialect: Dialect,
    statement: &str,
    params: Option<&QueryParams>,
) -> AppResult<String> {
    let tokens = scan_tokens(dialect, statement);
    if tokens.is_empty() {
        return Ok(statement.to_string());
    }
    let mut out = String::with_capacity(statement.len() + 8);
    let mut last = 0usize;
    let mut questions = 0usize;
    let mut has_positional = false;
    let mut has_named = false;
    for token in tokens {
        let (cell, label) = match &token.placeholder {
            Placeholder::Question => {
                has_positional = true;
                questions += 1;
                (
                    params.and_then(|p| p.positional.get(questions - 1)),
                    questions.to_string(),
                )
            }
            Placeholder::Dollar(number) => {
                has_positional = true;
                (
                    params.and_then(|p| p.positional.get(number - 1)),
                    format!("${number}"),
                )
            }
            Placeholder::Named(name) => {
                has_named = true;
                (params.and_then(|p| p.named.get(name)), format!(":{name}"))
            }
        };
        if has_positional && has_named {
            return Err(AppError::validation(
                "Use either positional or named parameters in a statement, not both.",
            ));
        }
        let Some(cell) = cell else {
            return Err(AppError::validation(format!(
                "Parameter {label} needs a value."
            )));
        };
        out.push_str(&statement[last..token.start]);
        out.push_str(&literal(dialect, cell)?);
        last = token.end;
    }
    out.push_str(&statement[last..]);
    Ok(out)
}

fn unused_notices(params: Option<&QueryParams>, scan: &QueryParameters) -> Vec<String> {
    let Some(params) = params else {
        return vec![];
    };
    let mut notices = Vec::new();
    if params.positional.len() > scan.positional {
        for index in (scan.positional + 1)..=params.positional.len() {
            notices.push(format!(
                "Positional parameter {index} is not used by the script."
            ));
        }
    }
    for name in params.named.keys() {
        if !scan.named.iter().any(|seen| seen == name) {
            notices.push(format!(
                "Named parameter :{name} is not used by the script."
            ));
        }
    }
    notices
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
    execute_with_cancel(
        state,
        connection_id,
        database,
        schema,
        sql,
        limit,
        None,
        None,
    )
    .await
}

pub async fn execute_with_cancel(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    sql: &str,
    limit: Option<u32>,
    query_id: Option<&str>,
    params: Option<&QueryParams>,
) -> AppResult<QueryResult> {
    let profile = db::profile(state, connection_id)?;
    let dialect = profile.dialect;
    if !dialect.is_sql() {
        return Err(AppError::unsupported(
            "SQL queries are not available for MongoDB connections.",
        ));
    }
    let raw = split_statements(sql);
    if raw.is_empty() {
        return Err(AppError::validation("Nothing to run."));
    }
    let scan = scan_parameters(dialect, sql);
    if scan.mixed {
        return Err(AppError::validation(
            "Use either positional or named parameters in a statement, not both.",
        ));
    }
    let statements: Vec<String> = raw
        .iter()
        .map(|statement| substitute(dialect, statement, params))
        .collect::<AppResult<Vec<_>>>()?;
    for st in &statements {
        if looks_write(st) {
            ensure_writable(&profile)?;
        }
    }
    let notices = unused_notices(params, &scan);
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let cap = limit.unwrap_or(500).clamp(1, 5000) as usize;
    let started = Instant::now();

    let run = match &kind {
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
            run_script_mysql(state, query_id, &mut conn, &statements, cap).await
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
            run_script_pg(state, query_id, &mut conn, &statements, cap).await
        }
        PoolKind::Mongo(_) => Err(AppError::unsupported(
            "SQL queries are not available for MongoDB connections.",
        )),
    };
    crate::cancel::remove(state, query_id);
    let run = run?;
    Ok(finish(run, notices, started))
}

fn cancelled() -> AppError {
    AppError::new("cancelled", "Query cancelled.")
}

struct ScriptRun {
    sets: Vec<ResultSet>,
    error: Option<QueryError>,
    notices: Vec<String>,
}

const TOTAL_ROW_BUDGET: usize = 20_000;

fn query_error(index: usize, error: AppError) -> QueryError {
    QueryError {
        index,
        code: error.code,
        message: error.message,
    }
}

fn apply_row_budget(set: &mut ResultSet, budget: &mut usize, notices: &mut Vec<String>) {
    if set.truncated {
        notices.push(format!(
            "Statement {} shows the first {} of {} row(s).",
            set.index,
            set.rows.len(),
            set.row_count
        ));
    }
    if set.row_count == 0 {
        return;
    }
    let capped = |notices: &mut Vec<String>| {
        if !notices
            .iter()
            .any(|notice| notice.starts_with("Result rows are capped"))
        {
            notices.push(format!(
                "Result rows are capped at {TOTAL_ROW_BUDGET}; later sets keep their columns only."
            ));
        }
    };
    if *budget == 0 {
        set.rows.clear();
        set.truncated = true;
        capped(notices);
    } else if set.rows.len() > *budget {
        set.rows.truncate(*budget);
        set.truncated = true;
        capped(notices);
    }
    *budget = budget.saturating_sub(set.rows.len());
}

fn finish(run: ScriptRun, mut notices: Vec<String>, started: Instant) -> QueryResult {
    notices.extend(run.notices);
    let mut result = QueryResult::empty();
    result.duration_ms = started.elapsed().as_millis() as u64;
    result.error = run.error;
    result.results = run.sets;
    result.statements = result.results.len();
    if let Some(last) = result.results.iter().rev().find(|set| set.error.is_none()) {
        result.columns = last.columns.clone();
        result.rows = last.rows.clone();
        result.row_count = last.row_count;
        result.affected_rows = last.affected_rows;
        result.last_insert_id = last.last_insert_id.clone();
    }
    result.notices = notices;
    result
}

async fn run_script_mysql(
    state: &AppState,
    query_id: Option<&str>,
    conn: &mut sqlx::MySqlConnection,
    statements: &[String],
    cap: usize,
) -> AppResult<ScriptRun> {
    let mut sets = Vec::new();
    let mut notices = Vec::new();
    let mut error = None;
    let mut budget = TOTAL_ROW_BUDGET;
    for (i, st) in statements.iter().enumerate() {
        if crate::cancel::is_cancelled(state, query_id) {
            return Err(cancelled());
        }
        let index = i + 1;
        match run_mysql(conn, st, cap, index).await {
            Ok(mut set) => {
                apply_row_budget(&mut set, &mut budget, &mut notices);
                sets.push(set);
            }
            Err(err) => {
                let failure = query_error(index, err);
                let mut set = ResultSet::empty(index, st.clone());
                set.error = Some(failure.clone());
                sets.push(set);
                error = Some(failure);
                break;
            }
        }
    }
    Ok(ScriptRun {
        sets,
        error,
        notices,
    })
}

async fn run_script_pg(
    state: &AppState,
    query_id: Option<&str>,
    conn: &mut sqlx::PgConnection,
    statements: &[String],
    cap: usize,
) -> AppResult<ScriptRun> {
    let mut sets = Vec::new();
    let mut notices = Vec::new();
    let mut error = None;
    let mut budget = TOTAL_ROW_BUDGET;
    for (i, st) in statements.iter().enumerate() {
        if crate::cancel::is_cancelled(state, query_id) {
            return Err(cancelled());
        }
        let index = i + 1;
        match run_pg(conn, st, cap, index).await {
            Ok(mut set) => {
                apply_row_budget(&mut set, &mut budget, &mut notices);
                sets.push(set);
            }
            Err(err) => {
                let failure = query_error(index, err);
                let mut set = ResultSet::empty(index, st.clone());
                set.error = Some(failure.clone());
                sets.push(set);
                error = Some(failure);
                break;
            }
        }
    }
    Ok(ScriptRun {
        sets,
        error,
        notices,
    })
}

async fn run_mysql(
    conn: &mut sqlx::MySqlConnection,
    sql: &str,
    cap: usize,
    index: usize,
) -> AppResult<ResultSet> {
    let started = Instant::now();
    if is_select_like(sql) {
        let rows = sqlx::query(sql).fetch_all(&mut *conn).await?;
        let columns = columns_mysql(&rows);
        let mut data: Vec<Vec<Cell>> = rows
            .iter()
            .map(|r| (0..r.columns().len()).map(|i| decode_mysql(r, i)).collect())
            .collect();
        let fetched = data.len();
        let truncated = fetched > cap;
        if truncated {
            data.truncate(cap);
        }
        Ok(ResultSet {
            index,
            sql: sql.to_string(),
            columns,
            rows: data,
            row_count: fetched,
            affected_rows: 0,
            last_insert_id: None,
            duration_ms: started.elapsed().as_millis() as u64,
            truncated,
            error: None,
        })
    } else {
        let res = sqlx::query(sql).execute(&mut *conn).await?;
        Ok(ResultSet {
            index,
            sql: sql.to_string(),
            columns: vec![],
            rows: vec![],
            row_count: 0,
            affected_rows: res.rows_affected(),
            last_insert_id: (res.last_insert_id() > 0).then(|| res.last_insert_id().to_string()),
            duration_ms: started.elapsed().as_millis() as u64,
            truncated: false,
            error: None,
        })
    }
}

async fn run_pg(
    conn: &mut sqlx::PgConnection,
    sql: &str,
    cap: usize,
    index: usize,
) -> AppResult<ResultSet> {
    let started = Instant::now();
    if is_select_like(sql) {
        let rows = sqlx::query(sql).fetch_all(&mut *conn).await?;
        let columns = columns_pg(&rows);
        let mut data: Vec<Vec<Cell>> = rows
            .iter()
            .map(|r| (0..r.columns().len()).map(|i| decode_pg(r, i)).collect())
            .collect();
        let fetched = data.len();
        let truncated = fetched > cap;
        if truncated {
            data.truncate(cap);
        }
        Ok(ResultSet {
            index,
            sql: sql.to_string(),
            columns,
            rows: data,
            row_count: fetched,
            affected_rows: 0,
            last_insert_id: None,
            duration_ms: started.elapsed().as_millis() as u64,
            truncated,
            error: None,
        })
    } else {
        let res = sqlx::query(sql).execute(&mut *conn).await?;
        Ok(ResultSet {
            index,
            sql: sql.to_string(),
            columns: vec![],
            rows: vec![],
            row_count: 0,
            affected_rows: res.rows_affected(),
            last_insert_id: None,
            duration_ms: started.elapsed().as_millis() as u64,
            truncated: false,
            error: None,
        })
    }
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
            "eq" => format!(
                "{col} = {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "ne" => format!(
                "{col} <> {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "gt" => format!(
                "{col} > {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "gte" => format!(
                "{col} >= {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "lt" => format!(
                "{col} < {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "lte" => format!(
                "{col} <= {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "like" => format!(
                "{col} LIKE {}",
                literal(
                    dialect,
                    f.value
                        .as_ref()
                        .ok_or_else(|| AppError::validation("Filter value missing."))?
                )?
            ),
            "isNull" => format!("{col} IS NULL"),
            "notNull" => format!("{col} IS NOT NULL"),
            other => {
                return Err(AppError::validation(format!(
                    "Unsupported filter operator: {other}"
                )));
            }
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
        return Err(AppError::unsupported(
            "Use the collection view for MongoDB.",
        ));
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

    let sql = format!(
        "SELECT * FROM {target}{where_sql}{order_sql} LIMIT {limit} OFFSET {}",
        query.offset
    );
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
        PoolKind::Mongo(_) => Err(AppError::unsupported(
            "Use the collection view for MongoDB.",
        )),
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
        return Err(AppError::unsupported(
            "Use the document editor for MongoDB.",
        ));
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
        PoolKind::Mongo(_) => Err(AppError::unsupported(
            "Use the document editor for MongoDB.",
        )),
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
        .map(|(col, cell)| {
            Ok(format!(
                "{} = {}",
                quote_ident(dialect, col),
                literal(dialect, cell)?
            ))
        })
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
        .map(|(c, v)| {
            Ok(format!(
                "{} = {}",
                quote_ident(dialect, c),
                literal(dialect, v)?
            ))
        })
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

    #[test]
    fn scans_mysql_parameters() {
        let scan = scan_parameters(Dialect::Mysql, "SELECT ?; SELECT ?, ?");
        assert_eq!(scan.positional, 2);
        assert!(scan.named.is_empty());
        assert!(!scan.mixed);
    }

    #[test]
    fn scans_postgres_parameters_and_skips_operators() {
        let scan = scan_parameters(
            Dialect::Postgres,
            "SELECT data ? 'key', $1::text, arr[lo:hi] FROM t WHERE $2 = 1",
        );
        assert_eq!(scan.positional, 2);
        assert!(scan.named.is_empty());
        let scan = scan_parameters(Dialect::Postgres, "SELECT :name, $1");
        assert!(scan.mixed);
        assert_eq!(scan.named, vec!["name".to_string()]);
    }

    #[test]
    fn scans_named_and_ignores_casts_and_assignments() {
        let scan = scan_parameters(Dialect::Mysql, "SELECT :a, @x := 1, ':b', `c:d`");
        assert_eq!(scan.named, vec!["a".to_string()]);
        let scan = scan_parameters(Dialect::Postgres, "SELECT x::text, :a FROM t");
        assert_eq!(scan.named, vec!["a".to_string()]);
        assert_eq!(scan.positional, 0);
    }

    #[test]
    fn skips_dollar_quotes_and_casts() {
        let scan = scan_parameters(
            Dialect::Postgres,
            "SELECT $$ ? $1 :x $$, x::text, $1 FROM t",
        );
        assert_eq!(scan.positional, 1);
        assert!(scan.named.is_empty());
    }

    #[test]
    fn substitutes_typed_values_per_statement() {
        let params = QueryParams {
            positional: vec![Cell::Text { v: "a;b".into() }],
            named: BTreeMap::new(),
        };
        assert_eq!(
            substitute(Dialect::Mysql, "SELECT ?", Some(&params)).unwrap(),
            "SELECT 'a;b'"
        );
        let params = QueryParams {
            positional: vec![Cell::Int { v: "5".into() }],
            named: BTreeMap::from([("name".to_string(), Cell::Text { v: "x".into() })]),
        };
        assert_eq!(
            substitute(Dialect::Postgres, "SELECT $1", Some(&params)).unwrap(),
            "SELECT 5"
        );
        assert_eq!(
            substitute(Dialect::Postgres, "SELECT :name", Some(&params)).unwrap(),
            "SELECT 'x'"
        );
    }

    #[test]
    fn refuses_a_missing_parameter_value() {
        let err = substitute(Dialect::Mysql, "SELECT ?", None).unwrap_err();
        assert_eq!(err.code, "validation");
        assert!(err.message.contains("Parameter 1"));
        let err = substitute(Dialect::Postgres, "SELECT $3", None).unwrap_err();
        assert!(err.message.contains("$3"));
    }

    #[test]
    fn refuses_mixed_styles_in_one_statement() {
        let params = QueryParams {
            positional: vec![Cell::Int { v: "1".into() }],
            named: BTreeMap::from([("a".to_string(), Cell::Int { v: "2".into() })]),
        };
        let err = substitute(Dialect::Mysql, "SELECT ?, :a", Some(&params)).unwrap_err();
        assert!(err.message.contains("not both"));
    }

    #[test]
    fn reports_unused_parameters() {
        let scan = scan_parameters(Dialect::Mysql, "SELECT ?");
        let params = QueryParams {
            positional: vec![Cell::Int { v: "1".into() }, Cell::Int { v: "2".into() }],
            named: BTreeMap::from([("a".to_string(), Cell::Int { v: "3".into() })]),
        };
        let notices = unused_notices(Some(&params), &scan);
        assert_eq!(notices.len(), 2);
    }

    #[test]
    fn spends_and_drops_the_row_budget() {
        let mut budget = 2usize;
        let mut notices = Vec::new();
        let mut first = ResultSet::empty(1, "SELECT 1".into());
        first.row_count = 3;
        first.rows = vec![vec![Cell::Null]; 3];
        apply_row_budget(&mut first, &mut budget, &mut notices);
        assert_eq!(first.rows.len(), 2);
        assert!(first.truncated);
        assert_eq!(budget, 0);

        let mut second = ResultSet::empty(2, "SELECT 2".into());
        second.row_count = 5;
        second.rows = vec![vec![Cell::Null]; 5];
        apply_row_budget(&mut second, &mut budget, &mut notices);
        assert!(second.rows.is_empty());
        assert!(second.truncated);
        assert_eq!(
            notices
                .iter()
                .filter(|notice| notice.starts_with("Result rows are capped"))
                .count(),
            1
        );
    }
}
