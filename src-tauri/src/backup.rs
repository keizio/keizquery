//! Pure-Rust logical backup and restore.
//!
//! The dump is a `.sql` file: schema statements followed by batched `INSERT`s.
//! MySQL/MariaDB use `SHOW CREATE TABLE`; PostgreSQL is reconstructed from
//! catalogs through the existing designer. Views, routines, triggers,
//! extensions and ownership are deliberately out of scope and reported as
//! warnings.

use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use tauri::State;

use crate::db::{self, PoolKind};
use crate::ddl;
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::query;
use crate::schema;
use crate::state::AppState;
use crate::types::*;

const PAGE: u32 = 1000;
const BATCH: usize = 200;

fn absolute_path(raw: &str) -> AppResult<PathBuf> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(AppError::validation("Choose an absolute file path."));
    }
    Ok(path)
}

fn tmp_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "backup.sql".to_string());
    path.with_file_name(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()))
}

fn design_from(schema: &TableSchema, dialect: Dialect) -> TableDesign {
    TableDesign {
        name: schema.name.clone(),
        original_name: None,
        columns: schema
            .columns
            .iter()
            .map(|column| ColumnDesign {
                name: column.name.clone(),
                original_name: None,
                type_name: column.type_name.clone(),
                nullable: column.nullable,
                default_value: column.default_value.clone(),
                primary_key: column.primary_key,
                auto_increment: column.auto_increment,
                unique: false,
                comment: column.comment.clone(),
            })
            .collect(),
        indexes: schema
            .indexes
            .iter()
            .filter(|index| !index.primary)
            .map(|index| IndexDesign {
                name: index.name.clone(),
                columns: index.columns.clone(),
                unique: index.unique,
            })
            .collect(),
        foreign_keys: vec![],
        comment: schema.comment.clone(),
        engine: if matches!(dialect, Dialect::Mysql | Dialect::Mariadb) {
            Some("InnoDB".to_string())
        } else {
            None
        },
        charset: if matches!(dialect, Dialect::Mysql | Dialect::Mariadb) {
            Some("utf8mb4".to_string())
        } else {
            None
        },
    }
}

async fn table_names(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    requested: Option<&[String]>,
) -> AppResult<Vec<String>> {
    if let Some(requested) = requested.filter(|tables| !tables.is_empty()) {
        return Ok(requested.to_vec());
    }
    let objects = schema::list_objects(state, connection_id, database, schema).await?;
    let mut names: Vec<String> = objects
        .into_iter()
        .filter(|object| object.kind == "table")
        .map(|object| object.name)
        .collect();
    names.sort();
    Ok(names)
}

async fn schema_sql(
    state: &AppState,
    profile: &ConnectionProfile,
    database: &str,
    schema: &str,
    table: &str,
    warnings: &mut Vec<String>,
) -> AppResult<Vec<String>> {
    let target = query::qualify(profile.dialect, schema, table);
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            let kind = db::pool_for(state, &profile.id, Some(database)).await?;
            let PoolKind::MySql(pool) = kind else {
                return Err(AppError::unsupported("MySQL pool expected."));
            };
            let row = sqlx::query(&format!("SHOW CREATE TABLE {target}"))
                .fetch_one(&pool)
                .await?;
            use sqlx::Row;
            let create: String = row
                .try_get(1)
                .map_err(|_| AppError::new("db", format!("Could not read DDL for {table}.")))?;
            Ok(vec![format!("DROP TABLE IF EXISTS {target}"), create])
        }
        _ => {
            let table_schema =
                schema::get_table_schema(state, &profile.id, database, schema, table).await?;
            let design = design_from(&table_schema, profile.dialect);
            let preview = ddl::build_ddl(profile.dialect, schema, &design, None)?;
            warnings.extend(preview.warnings);
            let mut statements = vec![format!("DROP TABLE IF EXISTS {target}")];
            statements.extend(preview.statements);
            Ok(statements)
        }
    }
}

fn write_inserts(
    out: &mut impl Write,
    dialect: Dialect,
    database: &str,
    table: &str,
    columns: &[String],
    rows: &[Vec<Cell>],
) -> AppResult<()> {
    let target = query::qualify(dialect, database, table);
    let names: Vec<String> = columns
        .iter()
        .map(|column| query::quote_ident(dialect, column))
        .collect();
    for chunk in rows.chunks(BATCH) {
        writeln!(
            out,
            "INSERT INTO {target} ({}) VALUES",
            names.join(", ")
        )
        .map_err(|err| AppError::new("io", err.to_string()))?;
        for (index, row) in chunk.iter().enumerate() {
            let values: Vec<String> = row
                .iter()
                .map(|cell| query::literal(dialect, cell))
                .collect::<AppResult<Vec<_>>>()?;
            writeln!(
                out,
                "  ({}){}",
                values.join(", "),
                if index + 1 == chunk.len() { ";" } else { "," }
            )
            .map_err(|err| AppError::new("io", err.to_string()))?;
        }
        writeln!(out).map_err(|err| AppError::new("io", err.to_string()))?;
    }
    Ok(())
}

pub async fn backup(state: &AppState, request: &BackupRequest) -> AppResult<BackupResult> {
    let started = Instant::now();
    let profile = db::profile(state, &request.connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Backup is available for SQL connections only.",
        ));
    }
    if request.database.trim().is_empty() {
        return Err(AppError::validation("Choose a database."));
    }
    if !request.include_schema && !request.include_data {
        return Err(AppError::validation(
            "Choose schema, data or both for the backup.",
        ));
    }
    let path = absolute_path(&request.path)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp = tmp_path(&path);
    let file = File::create(&temp)?;
    let mut out = BufWriter::new(file);
    let mut warnings = Vec::new();
    let mut rows_written = 0u64;
    let tables = table_names(
        state,
        &request.connection_id,
        &request.database,
        &request.schema,
        request.tables.as_deref(),
    )
    .await?;

    writeln!(
        out,
        "-- keizquery backup\n-- connection: {}\n-- database: {}\n-- schema: {}\n-- engine: {}\n-- created: {}\n",
        profile.name,
        request.database,
        request.schema,
        profile.dialect.label(),
        chrono::Utc::now().to_rfc3339()
    )
    .map_err(|err| AppError::new("io", err.to_string()))?;

    for table in &tables {
        if request.include_schema {
            for statement in schema_sql(
                state,
                &profile,
                &request.database,
                &request.schema,
                table,
                &mut warnings,
            )
            .await?
            {
                writeln!(out, "{statement};\n").map_err(|err| AppError::new("io", err.to_string()))?;
            }
        }
        if request.include_data {
            let schema = schema::get_table_schema(
                state,
                &profile.id,
                &request.database,
                &request.schema,
                table,
            )
            .await?;
            let columns: Vec<String> = schema
                .columns
                .iter()
                .map(|column| column.name.clone())
                .collect();
            let order_by: Vec<OrderBy> = schema
                .columns
                .iter()
                .filter(|column| column.primary_key)
                .map(|column| OrderBy {
                    column: column.name.clone(),
                    dir: "asc".to_string(),
                })
                .collect();
            let mut offset = 0u32;
            loop {
                let page = query::fetch_rows(
                    state,
                    &request.connection_id,
                    &request.database,
                    &request.schema,
                    table,
                    RowQuery {
                        limit: PAGE,
                        offset,
                        order_by: order_by.clone(),
                        filters: vec![],
                    },
                )
                .await?;
                if page.rows.is_empty() {
                    break;
                }
                let got = page.rows.len();
                write_inserts(
                    &mut out,
                    profile.dialect,
                    &request.schema,
                    table,
                    &columns,
                    &page.rows,
                )?;
                rows_written += got as u64;
                if got < PAGE as usize {
                    break;
                }
                offset += got as u32;
            }
        }
    }
    out.flush().map_err(|err| AppError::new("io", err.to_string()))?;
    drop(out);
    fs::rename(&temp, &path)?;
    let bytes = fs::metadata(&path)?.len();
    Ok(BackupResult {
        path: path.to_string_lossy().to_string(),
        tables: tables.len(),
        rows: rows_written,
        bytes,
        warnings,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn restore(state: &AppState, request: &RestoreRequest) -> AppResult<RestoreResult> {
    let started = Instant::now();
    let profile = db::profile(state, &request.connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Restore is available for SQL connections only.",
        ));
    }
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to restore.",
        ));
    }
    let path = absolute_path(&request.path)?;
    if !path.is_file() {
        return Err(AppError::validation(format!(
            "File not found: {}",
            path.to_string_lossy()
        )));
    }
    let raw = fs::read_to_string(&path)?;
    let statements = query::split_statements(&raw);
    let mut errors = Vec::new();
    let mut count = 0usize;
    for statement in &statements {
        if statement.trim().is_empty() {
            continue;
        }
        match query::execute(
            state,
            &request.connection_id,
            &request.database,
            &request.schema,
            statement,
            None,
        )
        .await
        {
            Ok(_) => count += 1,
            Err(err) => {
                errors.push(format!(
                    "statement {}: {}",
                    count + 1,
                    err.message
                ));
                break;
            }
        }
    }
    Ok(RestoreResult {
        statements: count,
        errors,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn backup_database(
    state: State<'_, AppState>,
    request: BackupRequest,
) -> AppResult<BackupResult> {
    backup(&state, &request).await
}

#[tauri::command]
pub async fn restore_database(
    state: State<'_, AppState>,
    request: RestoreRequest,
) -> AppResult<RestoreResult> {
    restore(&state, &request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_renderer_batches_and_quotes() {
        let mut out = Vec::new();
        let rows = vec![
            vec![Cell::Int { v: "1".into() }, Cell::Text { v: "a'b".into() }],
            vec![Cell::Null, Cell::Text { v: "x".into() }],
        ];
        write_inserts(
            &mut out,
            Dialect::Mysql,
            "db",
            "t",
            &["id".to_string(), "name".to_string()],
            &rows,
        )
        .unwrap();
        let sql = String::from_utf8(out).unwrap();
        assert!(sql.contains("INSERT INTO `db`.`t` (`id`, `name`) VALUES"));
        assert!(sql.contains("(1, 'a''b')"));
        assert!(sql.contains("(NULL, 'x')"));
    }

    #[test]
    fn absolute_paths_only() {
        assert_eq!(
            absolute_path("backup.sql").unwrap_err().code,
            "validation"
        );
        assert!(absolute_path("/tmp/backup.sql").is_ok());
    }
}
