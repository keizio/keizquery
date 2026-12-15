//! CSV / JSON / SQL import and export.
//!
//! Export reads the table in pages so a large table never has to fit in memory
//! at once. Files are written to a sibling temp file and renamed into place.
//! Import maps CSV headers / JSON keys onto the destination columns and batches
//! inserts; values are rendered by `query::literal`, never trusted as SQL.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use calamine::{open_workbook_auto, Reader};
use rust_xlsxwriter::Workbook;
use tauri::State;

use crate::db;
use crate::ddl;
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::query;
use crate::schema;
use crate::state::AppState;
use crate::types::*;

const MAX_EXPORT_ROWS: usize = 50_000;
const PAGE: u32 = 1000;
/// Rows per INSERT statement in a SQL export.
const EXPORT_INSERT_BATCH: usize = 200;
/// Rows per INSERT statement in a CSV / JSON import.
const IMPORT_BATCH: usize = 500;
/// Keep one generated statement below common max_allowed_packet values.
const MAX_STATEMENT_BYTES: usize = 1_000_000;
const MAX_ERRORS: usize = 20;

fn sql_profile(state: &AppState, connection_id: &str) -> AppResult<ConnectionProfile> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Import/export is available for SQL connections only.",
        ));
    }
    Ok(profile)
}

fn ensure_writable(profile: &ConnectionProfile) -> AppResult<()> {
    if profiles::is_read_only(profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to write.",
        ));
    }
    Ok(())
}

fn ensure_target(database: &str, table: &str) -> AppResult<()> {
    if database.trim().is_empty() {
        return Err(AppError::validation("Choose a database."));
    }
    if table.trim().is_empty() {
        return Err(AppError::validation("Choose a table."));
    }
    Ok(())
}

fn absolute_path(raw: &str) -> AppResult<PathBuf> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(AppError::validation("Choose an absolute file path."));
    }
    Ok(path)
}

fn delimiter_byte(raw: &str) -> AppResult<u8> {
    let bytes = raw.as_bytes();
    if bytes.len() != 1 || bytes[0] == b'\n' || bytes[0] == b'\r' {
        return Err(AppError::validation(
            "The delimiter must be exactly one character.",
        ));
    }
    Ok(bytes[0])
}

fn check_format(format: &str) -> AppResult<()> {
    if matches!(format, "csv" | "json" | "sql" | "xlsx" | "xml") {
        Ok(())
    } else {
        Err(AppError::validation(format!(
            "Unsupported format: {format}. Use csv, json, sql, xlsx or xml."
        )))
    }
}

fn tmp_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "export".to_string());
    path.with_file_name(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()))
}

// ------------------------------------------------------------ cell conversion

fn cell_text(cell: &Cell) -> String {
    match cell {
        Cell::Null => String::new(),
        Cell::Int { v } | Cell::Dec { v } => v.clone(),
        Cell::Float { v } => v.to_string(),
        Cell::Bool { v } => v.to_string(),
        Cell::Text { v } | Cell::Time { v } | Cell::Uuid { v } | Cell::Bytes { v } => v.clone(),
        Cell::Json { v } => serde_json::to_string(v).unwrap_or_default(),
    }
}

fn cell_json(cell: &Cell) -> serde_json::Value {
    use serde_json::Value;
    match cell {
        Cell::Null => Value::Null,
        Cell::Int { v } => v
            .parse::<i64>()
            .map(Value::from)
            .or_else(|_| v.parse::<u64>().map(Value::from))
            .unwrap_or_else(|_| Value::String(v.clone())),
        Cell::Dec { v } => v
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or_else(|| Value::String(v.clone())),
        Cell::Float { v } => serde_json::Number::from_f64(*v)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Cell::Bool { v } => Value::Bool(*v),
        Cell::Text { v } | Cell::Time { v } | Cell::Uuid { v } | Cell::Bytes { v } => {
            Value::String(v.clone())
        }
        Cell::Json { v } => v.clone(),
    }
}

fn string_cell(raw: &str) -> Cell {
    if raw.is_empty() {
        Cell::Null
    } else {
        Cell::Text {
            v: raw.to_string(),
        }
    }
}

fn json_cell(value: &serde_json::Value) -> Cell {
    use serde_json::Value;
    match value {
        Value::Null => Cell::Null,
        Value::Bool(v) => Cell::Bool { v: *v },
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Cell::Int { v: i.to_string() }
            } else if let Some(u) = n.as_u64() {
                Cell::Int { v: u.to_string() }
            } else {
                Cell::Float {
                    v: n.as_f64().unwrap_or(0.0),
                }
            }
        }
        Value::String(v) => Cell::Text { v: v.clone() },
        other => Cell::Json { v: other.clone() },
    }
}

/// Map one CSV record onto destination columns. `headers = None` means the file
/// has no header and columns map by position.
fn map_csv_row(
    headers: Option<&[String]>,
    row: &[String],
    target_columns: &[String],
) -> BTreeMap<String, Cell> {
    let mut values = BTreeMap::new();
    match headers {
        Some(headers) => {
            for (name, raw) in headers.iter().zip(row.iter()) {
                if let Some(column) = target_columns
                    .iter()
                    .find(|c| c.eq_ignore_ascii_case(name))
                {
                    values.insert(column.clone(), string_cell(raw));
                }
            }
        }
        None => {
            for (column, raw) in target_columns.iter().zip(row.iter()) {
                values.insert(column.clone(), string_cell(raw));
            }
        }
    }
    values
}

/// Map one JSON object onto destination columns by key. Unknown keys are
/// skipped; absent keys stay NULL at insert time.
fn map_json_row(
    map: &serde_json::Map<String, serde_json::Value>,
    target_columns: &[String],
) -> BTreeMap<String, Cell> {
    let mut values = BTreeMap::new();
    for (key, value) in map {
        if let Some(column) = target_columns
            .iter()
            .find(|c| c.eq_ignore_ascii_case(key))
        {
            values.insert(column.clone(), json_cell(value));
        }
    }
    values
}

// -------------------------------------------------------------------- rendering

fn render_csv(
    headers: &[String],
    rows: &[Vec<Cell>],
    delimiter: u8,
    include_header: bool,
) -> AppResult<Vec<u8>> {
    let mut writer = csv::WriterBuilder::new()
        .delimiter(delimiter)
        .terminator(csv::Terminator::Any(b'\n'))
        .from_writer(Vec::new());
    if include_header {
        writer.write_record(headers)?;
    }
    for row in rows {
        writer.write_record(row.iter().map(cell_text))?;
    }
    writer.flush()?;
    writer
        .into_inner()
        .map_err(|e| AppError::new("io", format!("Could not finish the CSV file: {e}")))
}

fn render_json(headers: &[String], rows: &[Vec<Cell>]) -> AppResult<Vec<u8>> {
    let mut objects = Vec::with_capacity(rows.len());
    for row in rows {
        let mut obj = serde_json::Map::new();
        for (i, name) in headers.iter().enumerate() {
            if let Some(cell) = row.get(i) {
                obj.insert(name.clone(), cell_json(cell));
            }
        }
        objects.push(serde_json::Value::Object(obj));
    }
    let mut bytes = serde_json::to_vec_pretty(&objects)?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn comment_text(raw: &str) -> String {
    raw.replace(['\r', '\n'], " ")
}

fn render_sql(
    dialect: Dialect,
    schema: &str,
    table: &str,
    headers: &[String],
    rows: &[Vec<Cell>],
) -> AppResult<String> {
    let target = query::qualify(dialect, schema, table);
    let columns: Vec<String> = headers
        .iter()
        .map(|c| query::quote_ident(dialect, c))
        .collect();
    let mut sql = format!(
        "-- keizquery export\n-- table: {}.{}\n-- rows: {}\n\n",
        comment_text(schema),
        comment_text(table),
        rows.len()
    );
    for chunk in rows.chunks(EXPORT_INSERT_BATCH) {
        sql.push_str(&format!(
            "INSERT INTO {target} ({}) VALUES\n",
            columns.join(", ")
        ));
        for (i, row) in chunk.iter().enumerate() {
            let values: Vec<String> = row
                .iter()
                .map(|c| query::literal(dialect, c))
                .collect::<AppResult<Vec<_>>>()?;
            sql.push_str(&format!(
                "  ({}){}",
                values.join(", "),
                if i + 1 == chunk.len() { ";\n" } else { ",\n" }
            ));
        }
        sql.push('\n');
    }
    Ok(sql)
}

fn render_xlsx(headers: &[String], rows: &[Vec<Cell>]) -> AppResult<Vec<u8>> {
    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet();
    for (column, name) in headers.iter().enumerate() {
        sheet
            .write_string(0, column as u16, name.clone())
            .map_err(|err| AppError::new("io", format!("XLSX: {err}")))?;
    }
    for (row_index, row) in rows.iter().enumerate() {
        for (column, cell) in row.iter().enumerate() {
            let target_row = (row_index + 1) as u32;
            let target_column = column as u16;
            match cell {
                Cell::Null => {}
                Cell::Int { v } | Cell::Dec { v } => {
                    sheet
                        .write_string(target_row, target_column, v.clone())
                        .map_err(|err| AppError::new("io", format!("XLSX: {err}")))?;
                }
                Cell::Float { v } => {
                    sheet
                        .write_number(target_row, target_column, *v)
                        .map_err(|err| AppError::new("io", format!("XLSX: {err}")))?;
                }
                Cell::Bool { v } => {
                    sheet
                        .write_boolean(target_row, target_column, *v)
                        .map_err(|err| AppError::new("io", format!("XLSX: {err}")))?;
                }
                _ => {
                    sheet
                        .write_string(target_row, target_column, cell_text(cell))
                        .map_err(|err| AppError::new("io", format!("XLSX: {err}")))?;
                }
            }
        }
    }
    workbook
        .save_to_buffer()
        .map_err(|err| AppError::new("io", format!("XLSX: {err}")))
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn render_xml(headers: &[String], rows: &[Vec<Cell>]) -> AppResult<Vec<u8>> {
    let mut out = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<keizquery>\n");
    for row in rows {
        out.push_str("  <row>\n");
        for (index, name) in headers.iter().enumerate() {
            let cell = row.get(index).unwrap_or(&Cell::Null);
            if cell.is_null() {
                out.push_str(&format!(
                    "    <col name=\"{}\" null=\"true\"/>\n",
                    xml_escape(name)
                ));
            } else {
                out.push_str(&format!(
                    "    <col name=\"{}\">{}</col>\n",
                    xml_escape(name),
                    xml_escape(&cell_text(cell))
                ));
            }
        }
        out.push_str("  </row>\n");
    }
    out.push_str("</keizquery>\n");
    Ok(out.into_bytes())
}

fn read_xlsx_rows(path: &Path) -> AppResult<(Vec<String>, Vec<Vec<String>>)> {
    let mut workbook = open_workbook_auto(path)
        .map_err(|err| AppError::validation(format!("Could not open the workbook: {err}")))?;
    let range = workbook
        .worksheet_range_at(0)
        .ok_or_else(|| AppError::validation("The workbook has no worksheet."))?
        .map_err(|err| AppError::validation(format!("Could not read the worksheet: {err}")))?;
    let mut rows: Vec<Vec<String>> = range
        .rows()
        .map(|row| {
            row.iter()
                .map(|data| match data {
                    calamine::Data::Empty => String::new(),
                    other => other.to_string(),
                })
                .collect()
        })
        .collect();
    if rows.is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let headers = rows.remove(0);
    Ok((headers, rows))
}

fn xml_entity(name: &str) -> Option<char> {
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        _ if name.starts_with("#x") || name.starts_with("#X") => {
            u32::from_str_radix(&name[2..], 16).ok().and_then(char::from_u32)
        }
        _ if name.starts_with('#') => name[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

fn read_xml_rows(path: &Path) -> AppResult<(Vec<String>, Vec<Vec<String>>)> {
    use quick_xml::events::Event;
    let raw = fs::read_to_string(path)?;
    let mut reader = quick_xml::Reader::from_str(&raw);
    let mut headers: Vec<String> = Vec::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut current: Option<BTreeMap<String, String>> = None;
    let mut column_name: Option<String> = None;
    let mut column_value = String::new();
    let mut column_null = false;
    loop {
        match reader
            .read_event()
            .map_err(|err| AppError::validation(format!("Invalid XML: {err}")))?
        {
            Event::Start(event) => match event.name().as_ref() {
                "row" => current = Some(BTreeMap::new()),
                "col" => {
                    column_null = false;
                    column_name = None;
                    for attribute in event.attributes().with_checks(false) {
                        let attribute = attribute.map_err(|err| {
                            AppError::validation(format!("Invalid XML attribute: {err}"))
                        })?;
                        if attribute.key.as_ref() == "name" {
                            column_name = Some(attribute.value.to_string());
                        } else if attribute.key.as_ref() == "null"
                            && attribute.value.eq_ignore_ascii_case("true")
                        {
                            column_null = true;
                        }
                    }
                    column_value.clear();
                }
                _ => {}
            },
            Event::Empty(event) if event.name().as_ref() == "col" => {
                let mut name = String::new();
                for attribute in event.attributes().with_checks(false) {
                    let attribute = attribute.map_err(|err| {
                        AppError::validation(format!("Invalid XML attribute: {err}"))
                    })?;
                    if attribute.key.as_ref() == "name" {
                        name = attribute.value.to_string();
                    }
                }
                if let Some(row) = current.as_mut() {
                    row.insert(name.clone(), String::new());
                    if !headers.contains(&name) {
                        headers.push(name);
                    }
                }
            }
            Event::Text(text) => {
                column_value.push_str(&text.xml_content(quick_xml::XmlVersion::Implicit1_0));
            }
            Event::GeneralRef(entity) => {
                if let Some(value) = xml_entity(entity.as_ref()) {
                    column_value.push(value);
                }
            }
            Event::End(event) if event.name().as_ref() == "col" => {
                let name = column_name.take().unwrap_or_default();
                if let Some(row) = current.as_mut() {
                    row.insert(
                        name.clone(),
                        if column_null {
                            String::new()
                        } else {
                            column_value.clone()
                        },
                    );
                    if !headers.contains(&name) {
                        headers.push(name);
                    }
                }
                column_value.clear();
                column_null = false;
            }
            Event::End(event) if event.name().as_ref() == "row" => {
                if let Some(row) = current.take() {
                    rows.push(
                        headers
                            .iter()
                            .map(|name| row.get(name).cloned().unwrap_or_default())
                            .collect(),
                    );
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok((headers, rows))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let tmp = tmp_path(path);
    if let Err(err) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

// ----------------------------------------------------------------------- export

async fn collect_rows(
    state: &AppState,
    request: &ExportRequest,
    limit: usize,
) -> AppResult<(Vec<String>, Vec<Vec<Cell>>)> {
    let table_schema = schema::get_table_schema(
        state,
        &request.connection_id,
        &request.database,
        &request.schema,
        &request.table,
    )
    .await?;
    let headers: Vec<String> = table_schema
        .columns
        .iter()
        .map(|c| c.name.clone())
        .collect();
    if headers.is_empty() {
        return Err(AppError::not_found(format!(
            "Table {} has no readable columns.",
            request.table
        )));
    }

    // A stable order makes LIMIT/OFFSET paging deterministic.
    let order_by: Vec<OrderBy> = table_schema
        .columns
        .iter()
        .filter(|c| c.primary_key)
        .map(|c| OrderBy {
            column: c.name.clone(),
            dir: "asc".to_string(),
        })
        .collect();

    let mut rows: Vec<Vec<Cell>> = Vec::new();
    let mut offset = 0u32;
    while rows.len() < limit {
        let want = (limit - rows.len()).min(PAGE as usize) as u32;
        let page = query::fetch_rows(
            state,
            &request.connection_id,
            &request.database,
            &request.schema,
            &request.table,
            RowQuery {
                limit: want,
                offset,
                order_by: order_by.clone(),
                filters: vec![],
            },
        )
        .await?;
        let got = page.rows.len();
        rows.extend(page.rows);
        if got < want as usize {
            break;
        }
        offset += got as u32;
    }
    rows.truncate(limit);
    Ok((headers, rows))
}

pub async fn export(state: &AppState, request: ExportRequest) -> AppResult<ExportResult> {
    let profile = sql_profile(state, &request.connection_id)?;
    check_format(&request.format)?;
    ensure_target(&request.schema, &request.table)?;
    let path = absolute_path(&request.path)?;
    let delimiter = if request.format == "csv" {
        Some(delimiter_byte(&request.delimiter)?)
    } else {
        None
    };
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }

    let limit = request
        .limit
        .map(|l| l as usize)
        .unwrap_or(MAX_EXPORT_ROWS)
        .clamp(1, MAX_EXPORT_ROWS);
    let (headers, rows) = collect_rows(state, &request, limit).await?;

    let bytes = match request.format.as_str() {
        "csv" => render_csv(
            &headers,
            &rows,
            delimiter.unwrap_or(b','),
            request.include_header,
        )?,
        "json" => render_json(&headers, &rows)?,
        "xlsx" => render_xlsx(&headers, &rows)?,
        "xml" => render_xml(&headers, &rows)?,
        "sql" => render_sql(
            profile.dialect,
            &request.schema,
            &request.table,
            &headers,
            &rows,
        )?
        .into_bytes(),
        _ => unreachable!("format checked above"),
    };
    write_atomic(&path, &bytes)?;
    Ok(ExportResult {
        path: path.to_string_lossy().to_string(),
        rows: rows.len(),
        bytes: bytes.len() as u64,
    })
}

// ----------------------------------------------------------------------- import

fn read_csv_rows(
    path: &Path,
    delimiter: u8,
    has_header: bool,
) -> AppResult<(Vec<String>, Vec<Vec<String>>)> {
    let mut reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .has_headers(has_header)
        .flexible(true)
        .from_path(path)?;
    let headers: Vec<String> = if has_header {
        reader
            .headers()?
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let trimmed = h.trim();
                if i == 0 {
                    trimmed.trim_start_matches('\u{feff}').to_string()
                } else {
                    trimmed.to_string()
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    let mut rows = Vec::new();
    for record in reader.records() {
        let record = record?;
        rows.push(record.iter().map(|v| v.to_string()).collect());
    }
    Ok((headers, rows))
}

fn read_json_rows(path: &Path) -> AppResult<(Vec<String>, Vec<serde_json::Value>)> {
    let raw = fs::read_to_string(path)?;
    let value: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| AppError::validation(format!("Invalid JSON file: {e}")))?;
    let array = match value {
        serde_json::Value::Array(items) => items,
        obj @ serde_json::Value::Object(_) => vec![obj],
        _ => {
            return Err(AppError::validation(
                "JSON import expects an array of objects or one object.",
            ))
        }
    };
    let mut keys: Vec<String> = Vec::new();
    for item in &array {
        if let serde_json::Value::Object(map) = item {
            for key in map.keys() {
                if !keys.iter().any(|k| k == key) {
                    keys.push(key.clone());
                }
            }
        }
    }
    Ok((keys, array))
}

fn infer_design(table: &str, headers: &[String], rows: &[Vec<String>]) -> AppResult<TableDesign> {
    if headers.is_empty() {
        return Err(AppError::validation(
            "The file has no columns to create a table from.",
        ));
    }
    let mut columns = Vec::new();
    for (i, name) in headers.iter().enumerate() {
        let clean = if name.trim().is_empty() {
            format!("column_{}", i + 1)
        } else {
            name.trim().to_string()
        };
        let widest = rows
            .iter()
            .filter_map(|r| r.get(i))
            .map(|v| v.chars().count())
            .max()
            .unwrap_or(1)
            .clamp(1, 255);
        columns.push(ColumnDesign {
            name: clean,
            original_name: None,
            type_name: format!("varchar({widest})"),
            nullable: true,
            default_value: None,
            primary_key: false,
            auto_increment: false,
            unique: false,
            comment: None,
        });
    }
    Ok(TableDesign {
        name: table.to_string(),
        original_name: None,
        columns,
        indexes: vec![],
        foreign_keys: vec![],
        comment: None,
        engine: None,
        charset: None,
    })
}

async fn create_table(
    state: &AppState,
    profile: &ConnectionProfile,
    database: &str,
    schema: &str,
    design: &TableDesign,
) -> AppResult<()> {
    let preview = ddl::build_ddl(profile.dialect, schema, design, None)?;
    for statement in preview.statements {
        query::execute(state, &profile.id, database, schema, &statement, None).await?;
    }
    Ok(())
}

/// Rows are `(file row number, values)`. Values are only rendered once, so a
/// poisoned value fails just its own row.
async fn insert_batch(
    state: &AppState,
    profile: &ConnectionProfile,
    database: &str,
    schema: &str,
    table: &str,
    columns: &[String],
    rows: &[(usize, BTreeMap<String, Cell>)],
) -> AppResult<u64> {
    if rows.is_empty() {
        return Ok(0);
    }
    let target = query::qualify(profile.dialect, schema, table);
    let cols: Vec<String> = columns
        .iter()
        .map(|c| query::quote_ident(profile.dialect, c))
        .collect();
    let prefix = format!("INSERT INTO {target} ({}) VALUES ", cols.join(", "));

    let mut affected = 0u64;
    let mut sql = prefix.clone();
    let mut has_tuple = false;
    for (_, values) in rows {
        let mut rendered = Vec::with_capacity(columns.len());
        for column in columns {
            rendered.push(query::literal(
                profile.dialect,
                values.get(column).unwrap_or(&Cell::Null),
            )?);
        }
        let tuple = format!("({})", rendered.join(", "));
        if has_tuple && sql.len() + tuple.len() + 2 > MAX_STATEMENT_BYTES {
            let result =
                query::execute(state, &profile.id, database, schema, &sql, None).await?;
            affected += result.affected_rows;
            sql = prefix.clone();
            has_tuple = false;
        }
        if has_tuple {
            sql.push_str(", ");
        }
        sql.push_str(&tuple);
        has_tuple = true;
    }
    if has_tuple {
        let result = query::execute(state, &profile.id, database, schema, &sql, None).await?;
        affected += result.affected_rows;
    }
    Ok(affected)
}

fn statement_label(statement: &str) -> String {
    let flat = statement.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut label: String = flat.chars().take(80).collect();
    if flat.chars().count() > 80 {
        label.push('…');
    }
    label
}

async fn import_sql(
    state: &AppState,
    profile: &ConnectionProfile,
    database: &str,
    schema: &str,
    path: &Path,
) -> AppResult<ImportResult> {
    let raw = fs::read_to_string(path)?;
    let mut result = ImportResult {
        inserted: 0,
        skipped: 0,
        errors: Vec::new(),
        created_table: false,
    };
    for statement in query::split_statements(&raw) {
        if statement.trim().is_empty() {
            continue;
        }
        match query::execute(state, &profile.id, database, schema, &statement, None).await {
            Ok(res) => result.inserted += res.affected_rows as usize,
            Err(err) => {
                result.errors.push(format!(
                    "{}: {}",
                    statement_label(&statement),
                    err.message
                ));
                // A failed statement is a hard error: stop rather than cascade.
                break;
            }
        }
    }
    Ok(result)
}

pub async fn import(state: &AppState, request: ImportRequest) -> AppResult<ImportResult> {
    let profile = sql_profile(state, &request.connection_id)?;
    check_format(&request.format)?;
    ensure_target(&request.schema, &request.table)?;
    if !matches!(request.mode.as_str(), "append" | "truncate") {
        return Err(AppError::validation(
            "Import mode must be append or truncate.",
        ));
    }
    let path = absolute_path(&request.path)?;
    if !path.is_file() {
        return Err(AppError::validation(format!(
            "File not found: {}",
            path.to_string_lossy()
        )));
    }
    ensure_writable(&profile)?;

    if request.format == "sql" {
        return import_sql(state, &profile, &request.database, &request.schema, &path).await;
    }

    let delimiter = if request.format == "csv" {
        delimiter_byte(&request.delimiter)?
    } else {
        b','
    };

    let existing = match schema::get_table_schema(
        state,
        &profile.id,
        &request.database,
        &request.schema,
        &request.table,
    )
    .await
    {
        Ok(schema) => Some(schema),
        Err(err) if err.code == "not_found" => None,
        Err(err) => return Err(err),
    };

    let mut result = ImportResult {
        inserted: 0,
        skipped: 0,
        errors: Vec::new(),
        created_table: false,
    };
    let mut mapped: Vec<(usize, BTreeMap<String, Cell>)> = Vec::new();

    let target_columns: Vec<String> = match request.format.as_str() {
        "csv" => {
            let (headers, rows) = read_csv_rows(&path, delimiter, request.has_header)?;
            let mut create_headers = headers.clone();
            if !request.has_header {
                create_headers = match &existing {
                    Some(schema) => schema.columns.iter().map(|c| c.name.clone()).collect(),
                    None => {
                        let width = rows.iter().map(|r| r.len()).max().unwrap_or(0);
                        (1..=width).map(|i| format!("column_{i}")).collect()
                    }
                };
            }

            let target: Vec<String> = match (&existing, request.create_table) {
                (Some(schema), _) => schema.columns.iter().map(|c| c.name.clone()).collect(),
                (None, true) => {
                    let design = infer_design(&request.table, &create_headers, &rows)?;
                    create_table(
                        state,
                        &profile,
                        &request.database,
                        &request.schema,
                        &design,
                    )
                    .await?;
                    result.created_table = true;
                    design.columns.iter().map(|c| c.name.clone()).collect()
                }
                (None, false) => {
                    return Err(AppError::not_found(format!(
                        "Table {} does not exist. Enable create table or pick another.",
                        request.table
                    )))
                }
            };

            let header_slice = if request.has_header {
                Some(headers.as_slice())
            } else {
                None
            };
            for (i, row) in rows.iter().enumerate() {
                let values = map_csv_row(header_slice, row, &target);
                if values.is_empty() {
                    result.skipped += 1;
                } else {
                    mapped.push((i + 1, values));
                }
            }
            target
        }
        "xlsx" | "xml" => {
            let (headers, rows) = if request.format == "xlsx" {
                read_xlsx_rows(&path)?
            } else {
                read_xml_rows(&path)?
            };
            let target: Vec<String> = match (&existing, request.create_table) {
                (Some(schema), _) => schema.columns.iter().map(|c| c.name.clone()).collect(),
                (None, true) => {
                    let design = infer_design(&request.table, &headers, &rows)?;
                    create_table(
                        state,
                        &profile,
                        &request.database,
                        &request.schema,
                        &design,
                    )
                    .await?;
                    result.created_table = true;
                    design.columns.iter().map(|c| c.name.clone()).collect()
                }
                (None, false) => {
                    return Err(AppError::not_found(format!(
                        "Table {} does not exist. Enable create table or pick another.",
                        request.table
                    )))
                }
            };
            for (i, row) in rows.iter().enumerate() {
                let values = map_csv_row(Some(&headers), row, &target);
                if values.is_empty() {
                    result.skipped += 1;
                } else {
                    mapped.push((i + 1, values));
                }
            }
            target
        }
        "json" => {
            let (keys, items) = read_json_rows(&path)?;
            let target: Vec<String> = match (&existing, request.create_table) {
                (Some(schema), _) => schema.columns.iter().map(|c| c.name.clone()).collect(),
                (None, true) => {
                    let samples: Vec<Vec<String>> = items
                        .iter()
                        .map(|item| {
                            keys.iter()
                                .map(|k| match item.get(k) {
                                    Some(serde_json::Value::String(s)) => s.clone(),
                                    Some(other) => other.to_string(),
                                    None => String::new(),
                                })
                                .collect()
                        })
                        .collect();
                    let design = infer_design(&request.table, &keys, &samples)?;
                    create_table(
                        state,
                        &profile,
                        &request.database,
                        &request.schema,
                        &design,
                    )
                    .await?;
                    result.created_table = true;
                    design.columns.iter().map(|c| c.name.clone()).collect()
                }
                (None, false) => {
                    return Err(AppError::not_found(format!(
                        "Table {} does not exist. Enable create table or pick another.",
                        request.table
                    )))
                }
            };

            for (i, item) in items.iter().enumerate() {
                let serde_json::Value::Object(map) = item else {
                    result.skipped += 1;
                    continue;
                };
                let values = map_json_row(map, &target);
                if values.is_empty() {
                    result.skipped += 1;
                } else {
                    mapped.push((i + 1, values));
                }
            }
            target
        }
        _ => unreachable!("format checked above"),
    };

    if request.mode == "truncate" {
        let target = query::qualify(profile.dialect, &request.schema, &request.table);
        query::execute(
            state,
            &profile.id,
            &request.database,
            &request.schema,
            &format!("TRUNCATE TABLE {target}"),
            None,
        )
        .await?;
    }

    for batch in mapped.chunks(IMPORT_BATCH) {
        match insert_batch(
            state,
            &profile,
            &request.database,
            &request.schema,
            &request.table,
            &target_columns,
            batch,
        )
        .await
        {
            Ok(affected) => result.inserted += affected as usize,
            Err(_) => {
                // Isolate bad rows instead of dropping the whole batch.
                for (row_no, values) in batch {
                    let one = [(*row_no, values.clone())];
                    match insert_batch(
                        state,
                        &profile,
                        &request.database,
                        &request.schema,
                        &request.table,
                        &target_columns,
                        &one,
                    )
                    .await
                    {
                        Ok(affected) => result.inserted += affected as usize,
                        Err(err) => {
                            result.skipped += 1;
                            if result.errors.len() < MAX_ERRORS {
                                result.errors.push(format!("row {row_no}: {}", err.message));
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(result)
}

// --------------------------------------------------------------- Tauri shell

#[tauri::command]
pub async fn export_data(
    state: State<'_, AppState>,
    request: ExportRequest,
) -> AppResult<ExportResult> {
    export(&state, request).await
}

#[tauri::command]
pub async fn import_data(
    state: State<'_, AppState>,
    request: ImportRequest,
) -> AppResult<ImportResult> {
    import(&state, request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(v: &str) -> Cell {
        Cell::Text { v: v.to_string() }
    }

    #[test]
    fn csv_renders_null_empty_and_quotes() {
        let headers = vec!["id".to_string(), "note".to_string()];
        let rows = vec![
            vec![Cell::Int { v: "1".into() }, text("a,b")],
            vec![Cell::Null, text("line\nbreak \"quoted\"")],
        ];
        let bytes = render_csv(&headers, &rows, b',', true).unwrap();
        let raw = String::from_utf8(bytes.clone()).unwrap();
        assert!(raw.starts_with("id,note\n"));
        assert!(raw.contains("\"a,b\""));
        assert!(raw.contains("\"line\nbreak \"\"quoted\"\"\""));

        let mut reader = csv::ReaderBuilder::new()
            .has_headers(true)
            .from_reader(bytes.as_slice());
        let headers_read = reader.headers().unwrap().clone();
        assert_eq!(&headers_read[0], "id");
        let records: Vec<csv::StringRecord> = reader.records().map(|r| r.unwrap()).collect();
        assert_eq!(&records[0][0], "1");
        assert_eq!(&records[0][1], "a,b");
        assert_eq!(&records[1][0], "");
        assert_eq!(&records[1][1], "line\nbreak \"quoted\"");
    }

    #[test]
    fn csv_honours_custom_delimiter_and_skips_header() {
        let rows = vec![vec![text("a;b"), text("c")]];
        let bytes = render_csv(&["x".into(), "y".into()], &rows, b';', false).unwrap();
        let raw = String::from_utf8(bytes).unwrap();
        assert!(!raw.starts_with("x;y"));
        assert!(raw.starts_with("\"a;b\";c"));
    }

    #[test]
    fn json_renders_typed_values() {
        let headers = vec![
            "null".to_string(),
            "big".to_string(),
            "dec".to_string(),
            "float".to_string(),
            "bool".to_string(),
            "nested".to_string(),
            "bytes".to_string(),
        ];
        let rows = vec![vec![
            Cell::Null,
            Cell::Int {
                v: "9007199254740993".into(),
            },
            Cell::Dec { v: "1.20".into() },
            Cell::Float { v: 1.5 },
            Cell::Bool { v: true },
            Cell::Json {
                v: serde_json::json!({"a": [1, 2]}),
            },
            Cell::Bytes { v: "AAE=".into() },
        ]];
        let bytes = render_json(&headers, &rows).unwrap();
        assert_eq!(bytes.last(), Some(&b'\n'));
        let parsed: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let doc = &parsed[0];
        assert!(doc["null"].is_null());
        assert_eq!(doc["big"], serde_json::json!(9007199254740993i64));
        assert_eq!(doc["dec"], serde_json::json!(1.2));
        assert_eq!(doc["float"], serde_json::json!(1.5));
        assert_eq!(doc["bool"], serde_json::json!(true));
        assert_eq!(doc["nested"], serde_json::json!({"a": [1, 2]}));
        assert_eq!(doc["bytes"], serde_json::json!("AAE="));
    }

    #[test]
    fn sql_renders_dialect_identifiers_and_literals() {
        let headers = vec!["id".to_string(), "na\"me".to_string()];
        let rows = vec![vec![
            Cell::Int { v: "1".into() },
            text("a'b"),
        ]];
        let mysql = render_sql(Dialect::Mysql, "db", "t", &headers, &rows).unwrap();
        assert!(mysql.starts_with("-- keizquery export"));
        assert!(mysql.contains("INSERT INTO `db`.`t` (`id`, `na\"me`) VALUES"));
        assert!(mysql.contains("(1, 'a''b');"));

        let pg = render_sql(Dialect::Postgres, "public", "t", &headers, &rows).unwrap();
        assert!(pg.contains("INSERT INTO \"public\".\"t\" (\"id\", \"na\"\"me\") VALUES"));
    }

    #[test]
    fn sql_chunks_every_200_rows() {
        let headers = vec!["n".to_string()];
        let rows: Vec<Vec<Cell>> = (0..201)
            .map(|i| vec![Cell::Int { v: i.to_string() }])
            .collect();
        let sql = render_sql(Dialect::Mysql, "db", "t", &headers, &rows).unwrap();
        assert_eq!(sql.matches("INSERT INTO").count(), 2);
        assert!(sql.contains("-- rows: 201"));
    }

    #[test]
    fn infer_design_sizes_and_bounds_columns() {
        let headers = vec!["short".to_string(), "".to_string()];
        let rows = vec![
            vec!["x".repeat(300), String::new()],
            vec!["y".to_string(), "z".to_string()],
        ];
        let design = infer_design("t", &headers, &rows).unwrap();
        assert_eq!(design.columns[0].name, "short");
        assert_eq!(design.columns[0].type_name, "varchar(255)");
        assert_eq!(design.columns[1].name, "column_2");
        assert_eq!(design.columns[1].type_name, "varchar(1)");
        assert!(design.columns.iter().all(|c| c.nullable));
    }

    #[test]
    fn csv_mapping_matches_headers_case_insensitively() {
        let target = vec!["ID".to_string(), "name".to_string()];
        let headers = vec!["id".to_string(), "unknown".to_string()];
        let values = map_csv_row(Some(&headers), &["7".into(), "x".into()], &target);
        assert_eq!(values.len(), 1);
        assert!(matches!(&values["ID"], Cell::Text { v } if v == "7"));

        let values = map_csv_row(None, &["7".into(), String::new()], &target);
        assert!(matches!(&values["ID"], Cell::Text { v } if v == "7"));
        assert!(values["name"].is_null());
    }

    #[test]
    fn json_mapping_skips_unknown_keys() {
        let target = vec!["n".to_string()];
        let map = serde_json::json!({"N": 1, "extra": {"a": 1}});
        let serde_json::Value::Object(map) = map else {
            unreachable!()
        };
        let values = map_json_row(&map, &target);
        assert_eq!(values.len(), 1);
        assert!(matches!(&values["n"], Cell::Int { v } if v == "1"));
    }

    #[test]
    fn delimiter_must_be_one_visible_byte() {
        assert_eq!(delimiter_byte(",").unwrap(), b',');
        assert_eq!(delimiter_byte(";").unwrap(), b';');
        for bad in ["", ",,", "\n", "\r", "é"] {
            assert_eq!(delimiter_byte(bad).unwrap_err().code, "validation");
        }
    }

    #[test]
    fn string_cell_treats_empty_as_null() {
        assert!(string_cell("").is_null());
        assert!(matches!(string_cell("0"), Cell::Text { v } if v == "0"));
        assert!(matches!(string_cell(" "), Cell::Text { v } if v == " "));
    }

    #[test]
    fn json_cell_maps_numbers_and_objects() {
        assert!(matches!(
            json_cell(&serde_json::json!(-3)),
            Cell::Int { v } if v == "-3"
        ));
        assert!(matches!(
            json_cell(&serde_json::json!(18446744073709551615u64)),
            Cell::Int { v } if v == "18446744073709551615"
        ));
        assert!(matches!(
            json_cell(&serde_json::json!(1.25)),
            Cell::Float { v } if (v - 1.25).abs() < f64::EPSILON
        ));
        assert!(matches!(
            json_cell(&serde_json::json!({"a": 1})),
            Cell::Json { .. }
        ));
    }
}
