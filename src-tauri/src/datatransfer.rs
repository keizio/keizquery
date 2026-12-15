//! Copy a table between two SQL connections.
//!
//! v1 deliberately stays inside one dialect family (MySQL/MariaDB, or
//! PostgreSQL) so column types round-trip without a lossy mapping table.

use std::collections::BTreeMap;
use std::time::Instant;

use tauri::State;

use crate::db;
use crate::ddl;
use crate::error::{AppError, AppResult};
use crate::query;
use crate::schema;
use crate::state::AppState;
use crate::types::*;

const PAGE: u32 = 500;
const BATCH: usize = 200;
const MAX_ERRORS: usize = 10;

fn family(dialect: Dialect) -> &'static str {
    match dialect {
        Dialect::Mysql | Dialect::Mariadb => "mysql",
        Dialect::Postgres => "postgres",
        Dialect::Mongodb => "mongodb",
    }
}

fn design_from(source: &TableSchema, target: &str, dialect: Dialect) -> TableDesign {
    TableDesign {
        name: target.to_string(),
        original_name: None,
        columns: source
            .columns
            .iter()
            .map(|c| ColumnDesign {
                name: c.name.clone(),
                original_name: None,
                type_name: c.type_name.clone(),
                nullable: c.nullable,
                default_value: None,
                primary_key: c.primary_key,
                auto_increment: c.auto_increment,
                unique: false,
                comment: c.comment.clone(),
            })
            .collect(),
        indexes: vec![],
        foreign_keys: vec![],
        comment: source.comment.clone(),
        engine: if family(dialect) == "mysql" {
            Some("InnoDB".to_string())
        } else {
            None
        },
        charset: if family(dialect) == "mysql" {
            Some("utf8mb4".to_string())
        } else {
            None
        },
    }
}

async fn insert_rows(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    dialect: Dialect,
    columns: &[String],
    rows: &[(usize, BTreeMap<String, Cell>)],
) -> AppResult<u64> {
    if rows.is_empty() {
        return Ok(0);
    }
    let target = query::qualify(dialect, schema, table);
    let cols: Vec<String> = columns
        .iter()
        .map(|c| query::quote_ident(dialect, c))
        .collect();
    let mut tuples = Vec::with_capacity(rows.len());
    for (_, values) in rows {
        let mut literals = Vec::with_capacity(columns.len());
        for col in columns {
            literals.push(query::literal(
                dialect,
                values.get(col).unwrap_or(&Cell::Null),
            )?);
        }
        tuples.push(format!("({})", literals.join(", ")));
    }
    let sql = format!(
        "INSERT INTO {target} ({}) VALUES {}",
        cols.join(", "),
        tuples.join(", ")
    );
    let result = query::execute(state, connection_id, database, schema, &sql, None).await?;
    Ok(result.affected_rows)
}

pub async fn transfer(
    state: &AppState,
    request: &TransferRequest,
) -> AppResult<TransferResult> {
    let started = Instant::now();
    let source = db::profile(state, &request.source_connection_id)?;
    let target = db::profile(state, &request.target_connection_id)?;
    if !source.dialect.is_sql() || !target.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Data transfer is available for SQL connections only.",
        ));
    }
    if family(source.dialect) != family(target.dialect) {
        return Err(AppError::unsupported(
            "Transfer between MySQL/MariaDB and PostgreSQL is not supported yet. Pick a target in the same family.",
        ));
    }
    if target.read_only {
        return Err(AppError::validation(
            "The target connection is read-only. Disable the read-only flag to write.",
        ));
    }
    if request.mode != "append" && request.mode != "truncate" {
        return Err(AppError::validation("Mode must be append or truncate."));
    }

    let source_schema = schema::get_table_schema(
        state,
        &request.source_connection_id,
        &request.source_database,
        &request.source_schema,
        &request.source_table,
    )
    .await?;

    let mut warnings: Vec<String> = Vec::new();
    let existing = schema::get_table_schema(
        state,
        &request.target_connection_id,
        &request.target_database,
        &request.target_schema,
        &request.target_table,
    )
    .await;

    let target_columns: Vec<String>;
    let mut created_table = false;
    match existing {
        Ok(schema) => {
            target_columns = schema.columns.into_iter().map(|c| c.name).collect();
        }
        Err(err) if err.code == "not_found" => {
            if !request.create_table {
                return Err(AppError::not_found(format!(
                    "Target table {} does not exist. Enable create table.",
                    request.target_table
                )));
            }
            let design = design_from(&source_schema, &request.target_table, target.dialect);
            let preview = ddl::build_ddl(target.dialect, &request.target_schema, &design, None)?;
            for st in &preview.statements {
                query::execute(
                    state,
                    &request.target_connection_id,
                    &request.target_database,
                    &request.target_schema,
                    st,
                    None,
                )
                .await?;
            }
            target_columns = design.columns.iter().map(|c| c.name.clone()).collect();
            created_table = true;
            warnings.push(
                "Defaults and secondary indexes were not copied; primary key and columns were."
                    .to_string(),
            );
        }
        Err(err) => return Err(err),
    }

    // Only copy source columns the target actually has, by case-insensitive name.
    let mut source_indexes: Vec<(usize, String)> = Vec::new();
    for (idx, col) in source_schema.columns.iter().enumerate() {
        if let Some(target_col) = target_columns
            .iter()
            .find(|c| c.eq_ignore_ascii_case(&col.name))
        {
            source_indexes.push((idx, target_col.clone()));
        }
    }
    if source_indexes.is_empty() {
        return Err(AppError::validation(
            "The tables share no column names; nothing can be copied.",
        ));
    }
    if source_indexes.len() < source_schema.columns.len() {
        warnings.push(format!(
            "{} source column(s) have no target match and were skipped.",
            source_schema.columns.len() - source_indexes.len()
        ));
    }

    if request.mode == "truncate" {
        let target_table = query::qualify(
            target.dialect,
            &request.target_schema,
            &request.target_table,
        );
        query::execute(
            state,
            &request.target_connection_id,
            &request.target_database,
            &request.target_schema,
            &format!("TRUNCATE TABLE {target_table}"),
            None,
        )
        .await?;
    }

    let mut order_by: Vec<OrderBy> = source_schema
        .columns
        .iter()
        .filter(|c| c.primary_key)
        .map(|c| OrderBy {
            column: c.name.clone(),
            dir: "asc".to_string(),
        })
        .collect();
    if order_by.is_empty() {
        order_by = vec![OrderBy {
            column: source_schema.columns[0].name.clone(),
            dir: "asc".to_string(),
        }];
    }

    let mut copied = 0usize;
    let mut skipped = 0usize;
    let mut errors: Vec<String> = Vec::new();
    let mut offset = 0u32;

    loop {
        let page = query::fetch_rows(
            state,
            &request.source_connection_id,
            &request.source_database,
            &request.source_schema,
            &request.source_table,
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

        let mut mapped: Vec<(usize, BTreeMap<String, Cell>)> = Vec::with_capacity(got);
        for (n, row) in page.rows.iter().enumerate() {
            let mut values = BTreeMap::new();
            for (source_idx, target_name) in &source_indexes {
                if let Some(cell) = row.get(*source_idx) {
                    values.insert(target_name.clone(), cell.clone());
                }
            }
            mapped.push((offset as usize + n + 1, values));
        }

        for batch in mapped.chunks(BATCH) {
            match insert_rows(
                state,
                &request.target_connection_id,
                &request.target_database,
                &request.target_schema,
                &request.target_table,
                target.dialect,
                &target_columns,
                batch,
            )
            .await
            {
                Ok(n) => copied += n as usize,
                Err(batch_err) => {
                    for (row_no, values) in batch {
                        let one = [(*row_no, values.clone())];
                        match insert_rows(
                            state,
                            &request.target_connection_id,
                            &request.target_database,
                            &request.target_schema,
                            &request.target_table,
                            target.dialect,
                            &target_columns,
                            &one,
                        )
                        .await
                        {
                            Ok(n) => copied += n as usize,
                            Err(err) => {
                                skipped += 1;
                                if errors.len() < MAX_ERRORS {
                                    errors.push(format!("row {row_no}: {}", err.message));
                                }
                            }
                        }
                    }
                    let _ = batch_err;
                }
            }
        }

        if got < PAGE as usize {
            break;
        }
        offset += PAGE;
    }

    if !errors.is_empty() {
        warnings.push(format!(
            "{skipped} row(s) could not be copied; see errors."
        ));
    }

    Ok(TransferResult {
        rows: copied,
        skipped,
        created_table,
        duration_ms: started.elapsed().as_millis() as u64,
        warnings,
        errors,
    })
}

#[tauri::command]
pub async fn transfer_table(
    state: State<'_, AppState>,
    request: TransferRequest,
) -> AppResult<TransferResult> {
    transfer(&state, &request).await
}
