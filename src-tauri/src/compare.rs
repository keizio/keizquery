//! Data and schema comparison for one SQL dialect family.
//!
//! Data diffs are keyed by primary key (or an explicit key), capped in memory,
//! and stored server-side under a `diffId`. Applying consumes that stored diff
//! inside a transaction. Schema diffs reuse `ddl::build_ddl` and are stored the
//! same way.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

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
const SAMPLE: usize = 200;
const MAX_ROWS: u32 = 100_000;
const DIFF_TTL: Duration = Duration::from_secs(600);

pub enum StoredDiff {
    Rows {
        connection_id: String,
        database: String,
        schema: String,
        table: String,
        dialect: Dialect,
        columns: Vec<String>,
        key_columns: Vec<String>,
        changes: Vec<RowChange>,
        created: Instant,
    },
    Statements {
        connection_id: String,
        database: String,
        statements: Vec<String>,
        created: Instant,
    },
}

fn family(dialect: Dialect) -> &'static str {
    match dialect {
        Dialect::Mysql | Dialect::Mariadb => "mysql",
        Dialect::Postgres => "postgres",
        Dialect::Mongodb => "mongodb",
    }
}

fn require_family(
    source: &ConnectionProfile,
    target: &ConnectionProfile,
) -> AppResult<()> {
    if !source.dialect.is_sql() || !target.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Comparison is available for SQL connections only.",
        ));
    }
    if family(source.dialect) != family(target.dialect) {
        return Err(AppError::unsupported(
            "Compare two MySQL/MariaDB connections or two PostgreSQL connections; cross-engine comparison is not supported.",
        ));
    }
    Ok(())
}

fn key_string(cells: &[Cell]) -> AppResult<String> {
    for cell in cells {
        if cell.is_null() {
            return Err(AppError::validation(
                "A key column contains NULL; use a complete primary key.",
            ));
        }
    }
    Ok(serde_json::to_string(cells)?)
}

struct TableData {
    columns: Vec<String>,
    key_columns: Vec<String>,
    key_positions: Vec<usize>,
    rows: BTreeMap<String, Vec<Cell>>,
    truncated: bool,
}

async fn collect(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    key_columns: &[String],
    max_rows: u32,
) -> AppResult<TableData> {
    let table_schema =
        schema::get_table_schema(state, connection_id, database, schema, table).await?;
    let columns: Vec<String> = table_schema
        .columns
        .iter()
        .map(|column| column.name.clone())
        .collect();
    if columns.is_empty() {
        return Err(AppError::not_found(format!("Table {table} has no columns.")));
    }
    let mut key_positions = Vec::new();
    for key in key_columns {
        let position = table_schema
            .columns
            .iter()
            .position(|column| column.name == *key)
            .ok_or_else(|| {
                AppError::validation(format!("Key column {key} is not in table {table}."))
            })?;
        key_positions.push(position);
    }
    let order_by: Vec<OrderBy> = key_positions
        .iter()
        .map(|position| OrderBy {
            column: columns[*position].clone(),
            dir: "asc".to_string(),
        })
        .collect();

    let mut rows = BTreeMap::new();
    let mut offset = 0u32;
    let mut fetched = 0u32;
    let mut truncated = false;
    while fetched < max_rows {
        let want = (max_rows - fetched).min(PAGE);
        let page = query::fetch_rows(
            state,
            connection_id,
            database,
            schema,
            table,
            RowQuery {
                limit: want,
                offset,
                order_by: order_by.clone(),
                filters: vec![],
            },
        )
        .await?;
        let got = page.rows.len();
        for row in &page.rows {
            let cells: Vec<Cell> = key_positions
                .iter()
                .map(|position| row.get(*position).cloned().unwrap_or(Cell::Null))
                .collect();
            let key = key_string(&cells)?;
            if rows.insert(key, row.clone()).is_some() {
                return Err(AppError::validation(format!(
                    "The key columns are not unique in {table}; choose a unique key."
                )));
            }
        }
        fetched += got as u32;
        if got < want as usize {
            break;
        }
        offset += got as u32;
        if fetched >= max_rows {
            truncated = true;
        }
    }
    Ok(TableData {
        columns,
        key_columns: key_columns.to_vec(),
        key_positions,
        rows,
        truncated,
    })
}

async fn compare_rows(
    state: &AppState,
    request: &CompareTableRequest,
) -> AppResult<RowDiffPreview> {
    let source = db::profile(state, &request.source_connection_id)?;
    let target = db::profile(state, &request.target_connection_id)?;
    require_family(&source, &target)?;

    let source_schema = schema::get_table_schema(
        state,
        &request.source_connection_id,
        &request.source_database,
        &request.source_schema,
        &request.source_table,
    )
    .await?;
    let target_schema = schema::get_table_schema(
        state,
        &request.target_connection_id,
        &request.target_database,
        &request.target_schema,
        &request.target_table,
    )
    .await?;
    let mut key_columns: Vec<String> = request
        .key_columns
        .clone()
        .filter(|keys| !keys.is_empty())
        .unwrap_or_else(|| {
            source_schema
                .columns
                .iter()
                .filter(|column| column.primary_key)
                .map(|column| column.name.clone())
                .collect()
        });
    key_columns.retain(|key| !key.trim().is_empty());
    if key_columns.is_empty() {
        return Err(AppError::validation(
            "Data comparison needs a primary key. Add one or choose key columns.",
        ));
    }
    for key in &key_columns {
        if !target_schema
            .columns
            .iter()
            .any(|column| column.name == *key)
        {
            return Err(AppError::validation(format!(
                "Key column {key} is missing from the target table."
            )));
        }
    }

    let columns: Vec<String> = source_schema
        .columns
        .iter()
        .map(|column| column.name.clone())
        .filter(|name| {
            target_schema
                .columns
                .iter()
                .any(|column| column.name.eq_ignore_ascii_case(name))
        })
        .collect();
    if columns.is_empty() {
        return Err(AppError::validation(
            "The tables share no column names; nothing can be compared.",
        ));
    }
    for key in &key_columns {
        if !columns.iter().any(|column| column == key) {
            return Err(AppError::validation(format!(
                "Key column {key} is not present in both tables."
            )));
        }
    }

    let max_rows = request.max_rows.clamp(1, MAX_ROWS);
    let left = collect(
        state,
        &request.source_connection_id,
        &request.source_database,
        &request.source_schema,
        &request.source_table,
        &key_columns,
        max_rows,
    )
    .await?;
    let right = collect(
        state,
        &request.target_connection_id,
        &request.target_database,
        &request.target_schema,
        &request.target_table,
        &key_columns,
        max_rows,
    )
    .await?;

    let left_positions: Vec<usize> = columns
        .iter()
        .map(|name| {
            source_schema
                .columns
                .iter()
                .position(|column| column.name == *name)
                .unwrap_or(0)
        })
        .collect();
    let right_positions: Vec<usize> = columns
        .iter()
        .map(|name| {
            target_schema
                .columns
                .iter()
                .position(|column| column.name.eq_ignore_ascii_case(name))
                .unwrap_or(0)
        })
        .collect();

    let mut changes = Vec::new();
    let mut inserts = 0usize;
    let mut updates = 0usize;
    let mut deletes = 0usize;
    let mut unchanged = 0usize;

    for (key, left_row) in &left.rows {
        let left_values: Vec<Cell> = left_positions
            .iter()
            .map(|position| left_row.get(*position).cloned().unwrap_or(Cell::Null))
            .collect();
        match right.rows.get(key) {
            None => {
                inserts += 1;
                changes.push(RowChange {
                    kind: "insert".to_string(),
                    key: key_values(left_row, &left.key_positions),
                    before: None,
                    after: Some(left_values),
                    changed_columns: None,
                });
            }
            Some(right_row) => {
                let right_values: Vec<Cell> = right_positions
                    .iter()
                    .map(|position| right_row.get(*position).cloned().unwrap_or(Cell::Null))
                    .collect();
                if left_values == right_values {
                    unchanged += 1;
                } else {
                    updates += 1;
                    let changed: Vec<String> = columns
                        .iter()
                        .enumerate()
                        .filter(|(index, _)| left_values[*index] != right_values[*index])
                        .map(|(_, name)| name.clone())
                        .collect();
                    changes.push(RowChange {
                        kind: "update".to_string(),
                        key: key_values(left_row, &left.key_positions),
                        before: Some(right_values),
                        after: Some(left_values.clone()),
                        changed_columns: Some(changed),
                    });
                }
            }
        }
    }
    if request.include_deletes {
        for (key, right_row) in &right.rows {
            if !left.rows.contains_key(key) {
                deletes += 1;
                changes.push(RowChange {
                    kind: "delete".to_string(),
                    key: key_values(right_row, &right.key_positions),
                    before: Some(
                        right_positions
                            .iter()
                            .map(|position| right_row.get(*position).cloned().unwrap_or(Cell::Null))
                            .collect(),
                    ),
                    after: None,
                    changed_columns: None,
                });
            }
        }
    }

    let sample = changes.iter().take(SAMPLE).cloned().collect();
    let diff_id = uuid::Uuid::new_v4().to_string();
    let stored = StoredDiff::Rows {
        connection_id: request.target_connection_id.clone(),
        database: request.target_database.clone(),
        schema: request.target_schema.clone(),
        table: request.target_table.clone(),
        dialect: target.dialect,
        columns,
        key_columns: key_columns.clone(),
        changes,
        created: Instant::now(),
    };
    store_diff(state, diff_id.clone(), stored);

    Ok(RowDiffPreview {
        columns: source_schema
            .columns
            .iter()
            .map(|column| column.name.clone())
            .collect(),
        inserts,
        updates,
        deletes,
        unchanged,
        truncated: left.truncated || right.truncated,
        key_columns,
        sample,
        diff_id,
    })
}

fn key_values(row: &[Cell], positions: &[usize]) -> Vec<Cell> {
    positions
        .iter()
        .map(|position| row.get(*position).cloned().unwrap_or(Cell::Null))
        .collect()
}

fn design_from(schema: &TableSchema, dialect: Dialect) -> TableDesign {
    TableDesign {
        name: schema.name.clone(),
        original_name: Some(schema.name.clone()),
        columns: schema
            .columns
            .iter()
            .map(|column| ColumnDesign {
                name: column.name.clone(),
                original_name: Some(column.name.clone()),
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

async fn compare_schema_inner(
    state: &AppState,
    request: &SchemaDiffRequest,
) -> AppResult<SchemaDiffPreview> {
    let source = db::profile(state, &request.source_connection_id)?;
    let target = db::profile(state, &request.target_connection_id)?;
    require_family(&source, &target)?;

    let left = schema::list_objects(
        state,
        &request.source_connection_id,
        &request.source_database,
        &request.source_schema,
    )
    .await?;
    let right = schema::list_objects(
        state,
        &request.target_connection_id,
        &request.target_database,
        &request.target_schema,
    )
    .await?;
    let left_tables: BTreeSet<String> = left
        .into_iter()
        .filter(|object| object.kind == "table")
        .map(|object| object.name)
        .collect();
    let right_tables: BTreeSet<String> = right
        .into_iter()
        .filter(|object| object.kind == "table")
        .map(|object| object.name)
        .collect();
    let names: BTreeSet<String> = left_tables.union(&right_tables).cloned().collect();

    let mut tables = Vec::new();
    let mut statements: Vec<String> = Vec::new();
    for name in names {
        let in_left = left_tables.contains(&name);
        let in_right = right_tables.contains(&name);
        let mut table_statements = Vec::new();
        let mut warnings = Vec::new();
        let status;
        if in_left && in_right {
            let source_schema = schema::get_table_schema(
                state,
                &request.source_connection_id,
                &request.source_database,
                &request.source_schema,
                &name,
            )
            .await?;
            let target_schema = schema::get_table_schema(
                state,
                &request.target_connection_id,
                &request.target_database,
                &request.target_schema,
                &name,
            )
            .await?;
            let design = design_from(&source_schema, source.dialect);
            let preview = ddl::build_ddl(
                target.dialect,
                &request.target_schema,
                &design,
                Some(&target_schema),
            )?;
            table_statements = preview.statements;
            warnings = preview.warnings;
            status = if table_statements.is_empty() { "same" } else { "alter" };
        } else if in_left {
            let source_schema = schema::get_table_schema(
                state,
                &request.source_connection_id,
                &request.source_database,
                &request.source_schema,
                &name,
            )
            .await?;
            let design = design_from(&source_schema, source.dialect);
            let preview = ddl::build_ddl(
                target.dialect,
                &request.target_schema,
                &design,
                None,
            )?;
            table_statements = preview.statements;
            warnings = preview.warnings;
            warnings.push(
                "Foreign keys, triggers and defaults that the designer cannot express are not created."
                    .to_string(),
            );
            status = "create";
        } else {
            table_statements.push(format!(
                "DROP TABLE {}",
                query::qualify(target.dialect, &request.target_schema, &name)
            ));
            warnings.push("The target-only table will be dropped when this diff is applied.".into());
            status = "drop";
        }
        statements.extend(table_statements.iter().cloned());
        tables.push(SchemaDiffTable {
            name,
            status: status.to_string(),
            statements: table_statements,
            warnings,
        });
    }

    let diff_id = uuid::Uuid::new_v4().to_string();
    store_diff(
        state,
        diff_id.clone(),
        StoredDiff::Statements {
            connection_id: request.target_connection_id.clone(),
            database: request.target_database.clone(),
            statements,
            created: Instant::now(),
        },
    );
    Ok(SchemaDiffPreview { tables, diff_id })
}

fn store_diff(state: &AppState, id: String, diff: StoredDiff) {
    let mut diffs = state.diffs.lock().unwrap_or_else(|e| e.into_inner());
    diffs.retain(|_, value| match value {
        StoredDiff::Rows { created, .. } | StoredDiff::Statements { created, .. } => {
            created.elapsed() < DIFF_TTL
        }
    });
    diffs.insert(id, diff);
}

pub async fn apply(state: &AppState, diff_id: &str) -> AppResult<DiffApplyResult> {
    let diff = state
        .diffs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(diff_id)
        .ok_or_else(|| AppError::not_found("The diff expired. Compare again."))?;
    match diff {
        StoredDiff::Rows {
            connection_id,
            database,
            schema,
            table,
            dialect,
            columns,
            key_columns,
            changes,
            ..
        } => apply_rows(
            state,
            &connection_id,
            &database,
            &schema,
            &table,
            dialect,
            &columns,
            &key_columns,
            &changes,
            diff_id,
        )
        .await,
        StoredDiff::Statements {
            connection_id,
            database,
            statements,
            ..
        } => apply_statements(state, &connection_id, &database, &statements, diff_id).await,
    }
}

#[allow(clippy::too_many_arguments)]
async fn apply_rows(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
    dialect: Dialect,
    columns: &[String],
    key_columns: &[String],
    changes: &[RowChange],
    diff_id: &str,
) -> AppResult<DiffApplyResult> {
    let profile = db::profile(state, connection_id)?;
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "The target connection is read-only. Disable the read-only flag to apply the diff.",
        ));
    }
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let target = query::qualify(dialect, schema, table);
    let mut statements = 0usize;
    let mut affected = 0u64;
    match kind {
        PoolKind::MySql(pool) => {
            let mut tx = pool.begin().await?;
            for change in changes {
                let sql = row_sql(dialect, &target, columns, key_columns, change)?;
                let res = sqlx::query(&sql).execute(&mut *tx).await?;
                affected += res.rows_affected();
                statements += 1;
            }
            tx.commit().await?;
        }
        PoolKind::Pg(pool) => {
            let mut tx = pool.begin().await?;
            for change in changes {
                let sql = row_sql(dialect, &target, columns, key_columns, change)?;
                let res = sqlx::query(&sql).execute(&mut *tx).await?;
                affected += res.rows_affected();
                statements += 1;
            }
            tx.commit().await?;
        }
        PoolKind::Mongo(_) => {
            return Err(AppError::unsupported("Compare is available for SQL only."))
        }
    }
    Ok(DiffApplyResult {
        statements,
        affected_rows: affected,
        diff_id: diff_id.to_string(),
    })
}

fn row_sql(
    dialect: Dialect,
    target: &str,
    columns: &[String],
    key_columns: &[String],
    change: &RowChange,
) -> AppResult<String> {
    let key_clause = |key: &[Cell]| -> AppResult<String> {
        if key.len() != key_columns.len() {
            return Err(AppError::validation("Diff key does not match the key columns."));
        }
        let parts = key_columns
            .iter()
            .zip(key)
            .map(|(column, cell)| {
                Ok(format!(
                    "{} = {}",
                    query::quote_ident(dialect, column),
                    query::literal(dialect, cell)?
                ))
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok(parts.join(" AND "))
    };
    match change.kind.as_str() {
        "insert" => {
            let after = change
                .after
                .as_ref()
                .ok_or_else(|| AppError::validation("Insert diff has no values."))?;
            if after.len() != columns.len() {
                return Err(AppError::validation("Insert diff has the wrong width."));
            }
            let names: Vec<String> = columns
                .iter()
                .map(|column| query::quote_ident(dialect, column))
                .collect();
            let values: Vec<String> = after
                .iter()
                .map(|cell| query::literal(dialect, cell))
                .collect::<AppResult<Vec<_>>>()?;
            Ok(format!(
                "INSERT INTO {target} ({}) VALUES ({})",
                names.join(", "),
                values.join(", ")
            ))
        }
        "update" => {
            let after = change
                .after
                .as_ref()
                .ok_or_else(|| AppError::validation("Update diff has no values."))?;
            let changed = change
                .changed_columns
                .as_ref()
                .ok_or_else(|| AppError::validation("Update diff has no changed columns."))?;
            let sets = changed
                .iter()
                .map(|name| {
                    let position = columns
                        .iter()
                        .position(|column| column == name)
                        .ok_or_else(|| {
                            AppError::validation(format!("Unknown changed column {name}."))
                        })?;
                    Ok(format!(
                        "{} = {}",
                        query::quote_ident(dialect, name),
                        query::literal(dialect, &after[position])?
                    ))
                })
                .collect::<AppResult<Vec<_>>>()?;
            Ok(format!(
                "UPDATE {target} SET {} WHERE {}",
                sets.join(", "),
                key_clause(&change.key)?
            ))
        }
        "delete" => Ok(format!(
            "DELETE FROM {target} WHERE {}",
            key_clause(&change.key)?
        )),
        other => Err(AppError::validation(format!("Unknown diff kind: {other}"))),
    }
}

async fn apply_statements(
    state: &AppState,
    connection_id: &str,
    database: &str,
    statements: &[String],
    diff_id: &str,
) -> AppResult<DiffApplyResult> {
    let profile = db::profile(state, connection_id)?;
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "The target connection is read-only. Disable the read-only flag to apply the diff.",
        ));
    }
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let mut affected = 0u64;
    match kind {
        PoolKind::MySql(pool) => {
            let mut tx = pool.begin().await?;
            for (index, statement) in statements.iter().enumerate() {
                match sqlx::query(statement).execute(&mut *tx).await {
                    Ok(res) => affected += res.rows_affected(),
                    Err(err) => {
                        return Err(AppError::new("db", err.to_string()).with_detail(format!(
                            "Statement {} of {} failed: {statement}",
                            index + 1,
                            statements.len()
                        )))
                    }
                }
            }
            tx.commit().await?;
        }
        PoolKind::Pg(pool) => {
            let mut tx = pool.begin().await?;
            for (index, statement) in statements.iter().enumerate() {
                match sqlx::query(statement).execute(&mut *tx).await {
                    Ok(res) => affected += res.rows_affected(),
                    Err(err) => {
                        return Err(AppError::new("db", err.to_string()).with_detail(format!(
                            "Statement {} of {} failed: {statement}",
                            index + 1,
                            statements.len()
                        )))
                    }
                }
            }
            tx.commit().await?;
        }
        PoolKind::Mongo(_) => {
            return Err(AppError::unsupported("Compare is available for SQL only."))
        }
    }
    Ok(DiffApplyResult {
        statements: statements.len(),
        affected_rows: affected,
        diff_id: diff_id.to_string(),
    })
}

#[tauri::command]
pub async fn compare_table(
    state: State<'_, AppState>,
    request: CompareTableRequest,
) -> AppResult<RowDiffPreview> {
    compare_rows(&state, &request).await
}

#[tauri::command]
pub async fn compare_schema(
    state: State<'_, AppState>,
    request: SchemaDiffRequest,
) -> AppResult<SchemaDiffPreview> {
    compare_schema_inner(&state, &request).await
}

#[tauri::command]
pub async fn apply_diff(
    state: State<'_, AppState>,
    diff_id: String,
) -> AppResult<DiffApplyResult> {
    apply(&state, &diff_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Cell {
        Cell::Text {
            v: value.to_string(),
        }
    }

    #[test]
    fn key_clause_and_update_render_with_quoting() {
        let columns = vec!["id".to_string(), "name".to_string()];
        let keys = vec!["id".to_string()];
        let change = RowChange {
            kind: "update".to_string(),
            key: vec![Cell::Int { v: "7".into() }],
            before: Some(vec![Cell::Int { v: "7".into() }, text("old")]),
            after: Some(vec![Cell::Int { v: "7".into() }, text("new")]),
            changed_columns: Some(vec!["name".to_string()]),
        };
        let sql = row_sql(Dialect::Mysql, "`db`.`t`", &columns, &keys, &change).unwrap();
        assert_eq!(sql, "UPDATE `db`.`t` SET `name` = 'new' WHERE `id` = 7");
        let pg = row_sql(Dialect::Postgres, "\"public\".\"t\"", &columns, &keys, &change).unwrap();
        assert_eq!(pg, "UPDATE \"public\".\"t\" SET \"name\" = 'new' WHERE \"id\" = 7");
    }

    #[test]
    fn delete_and_insert_render() {
        let columns = vec!["id".to_string()];
        let keys = vec!["id".to_string()];
        let delete = RowChange {
            kind: "delete".to_string(),
            key: vec![Cell::Int { v: "3".into() }],
            before: None,
            after: None,
            changed_columns: None,
        };
        assert_eq!(
            row_sql(Dialect::Mysql, "`db`.`t`", &columns, &keys, &delete).unwrap(),
            "DELETE FROM `db`.`t` WHERE `id` = 3"
        );
        let insert = RowChange {
            kind: "insert".to_string(),
            key: vec![Cell::Int { v: "3".into() }],
            before: None,
            after: Some(vec![Cell::Int { v: "3".into() }]),
            changed_columns: None,
        };
        assert_eq!(
            row_sql(Dialect::Postgres, "\"public\".\"t\"", &columns, &keys, &insert).unwrap(),
            "INSERT INTO \"public\".\"t\" (\"id\") VALUES (3)"
        );
    }

    #[test]
    fn null_key_is_rejected() {
        assert_eq!(
            key_string(&[Cell::Null]).unwrap_err().code,
            "validation"
        );
    }
}
