use std::collections::BTreeMap;

use sqlx::Row;
use tauri::State;

use crate::db::{self, PoolKind};
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::query::{qualify, quote_ident};
use crate::state::AppState;
use crate::types::*;

pub async fn list_objects(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
) -> AppResult<Vec<DbObject>> {
    let profile = db::profile(state, connection_id)?;
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    match kind {
        PoolKind::MySql(pool) => {
            let rows = sqlx::query(
                "SELECT CAST(table_name AS CHAR) AS table_name, \
                        CAST(table_type AS CHAR) AS table_type, \
                        table_rows AS table_rows, \
                        CAST(table_comment AS CHAR) AS table_comment, \
                        CAST(engine AS CHAR) AS engine \
                 FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name",
            )
            .bind(database)
            .fetch_all(&pool)
            .await?;
            Ok(rows
                .iter()
                .map(|r| {
                    let table_type: String = r.try_get("table_type").unwrap_or_default();
                    let name: String = r.try_get("table_name").unwrap_or_default();
                    let rows: Option<u64> = r.try_get::<Option<u64>, _>("table_rows").ok().flatten();
                    let engine: Option<String> = r.try_get("engine").ok().flatten();
                    let comment: Option<String> = r.try_get("table_comment").ok().flatten();
                    DbObject {
                        name,
                        kind: if table_type.eq_ignore_ascii_case("VIEW") {
                            "view".into()
                        } else {
                            "table".into()
                        },
                        detail: match (rows, engine) {
                            (Some(n), _) => Some(format!("~{n} rows")),
                            (None, Some(e)) => Some(e),
                            _ => None,
                        },
                        comment: comment.filter(|c| !c.is_empty()),
                    }
                })
                .collect())
        }
        PoolKind::Pg(pool) => {
            let rows = sqlx::query(
                "SELECT table_name, table_type FROM information_schema.tables \
                 WHERE table_schema = $1 ORDER BY table_name",
            )
            .bind(schema)
            .fetch_all(&pool)
            .await?;
            Ok(rows
                .iter()
                .map(|r| {
                    let table_type: String = r.try_get("table_type").unwrap_or_default();
                    let name: String = r.try_get("table_name").unwrap_or_default();
                    DbObject {
                        name,
                        kind: if table_type.eq_ignore_ascii_case("VIEW") {
                            "view".into()
                        } else {
                            "table".into()
                        },
                        detail: None,
                        comment: None,
                    }
                })
                .collect())
        }
        PoolKind::Mongo(client) => crate::mongo::list_collections(&client, database).await,
    }
    .map(|mut v| {
        let _ = profile;
        v.sort_by(|a, b| a.name.cmp(&b.name));
        v
    })
}

pub async fn get_table_schema(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
) -> AppResult<TableSchema> {
    let profile = db::profile(state, connection_id)?;
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    match kind {
        PoolKind::MySql(pool) => {
            let rows = sqlx::query(
                "SELECT column_name AS column_name, \
                        CAST(column_type AS CHAR) AS column_type, \
                        CAST(is_nullable AS CHAR) AS is_nullable, \
                        CAST(column_default AS CHAR) AS column_default, \
                        CAST(column_key AS CHAR) AS column_key, \
                        CAST(extra AS CHAR) AS extra, \
                        CAST(column_comment AS CHAR) AS column_comment, \
                        CAST(data_type AS CHAR) AS data_type \
                 FROM information_schema.columns \
                 WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
            )
            .bind(database)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            if rows.is_empty() {
                return Err(AppError::not_found(format!("Table {table} not found.")));
            }
            let mut columns = Vec::new();
            for r in &rows {
                let extra: String = r.try_get("extra").unwrap_or_default();
                let column_key: String = r.try_get("column_key").unwrap_or_default();
                let comment: Option<String> = r.try_get("column_comment").ok().flatten();
                columns.push(ColumnInfo {
                    name: r.try_get("column_name").unwrap_or_default(),
                    type_name: r.try_get("column_type").unwrap_or_default(),
                    nullable: r
                        .try_get::<String, _>("is_nullable")
                        .map(|s| s.eq_ignore_ascii_case("YES"))
                        .unwrap_or(true),
                    primary_key: column_key == "PRI",
                    default_value: r.try_get("column_default").ok().flatten(),
                    auto_increment: extra.to_lowercase().contains("auto_increment"),
                    comment: comment.filter(|c| !c.is_empty()),
                });
            }

            let idx_rows = sqlx::query(
                "SELECT index_name AS index_name, non_unique AS non_unique, \
                        seq_in_index AS seq_in_index, column_name AS column_name \
                 FROM information_schema.statistics \
                 WHERE table_schema = ? AND table_name = ? ORDER BY index_name, seq_in_index",
            )
            .bind(database)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            let mut idx_map: BTreeMap<String, IndexInfo> = BTreeMap::new();
            for r in &idx_rows {
                let name: String = r.try_get("index_name").unwrap_or_default();
                let non_unique: i64 = r.try_get("non_unique").unwrap_or(1);
                let col: Option<String> = r.try_get("column_name").ok().flatten();
                let entry = idx_map.entry(name.clone()).or_insert(IndexInfo {
                    name: name.clone(),
                    columns: vec![],
                    unique: non_unique == 0,
                    primary: name == "PRIMARY",
                });
                if let Some(c) = col {
                    entry.columns.push(c);
                }
            }

            let fk_rows = sqlx::query(
                "SELECT CAST(k.constraint_name AS CHAR) AS constraint_name, \
                        CAST(k.column_name AS CHAR) AS column_name, \
                        CAST(k.referenced_table_schema AS CHAR) AS ref_schema, \
                        CAST(k.referenced_table_name AS CHAR) AS referenced_table_name, \
                        CAST(k.referenced_column_name AS CHAR) AS referenced_column_name, \
                        CAST(rc.delete_rule AS CHAR) AS delete_rule, \
                        CAST(rc.update_rule AS CHAR) AS update_rule \
                 FROM information_schema.key_column_usage k \
                 JOIN information_schema.referential_constraints rc \
                   ON rc.constraint_schema = k.constraint_schema \
                  AND rc.constraint_name = k.constraint_name \
                 WHERE k.table_schema = ? AND k.table_name = ? \
                   AND k.referenced_table_name IS NOT NULL \
                 ORDER BY k.constraint_name, k.ordinal_position",
            )
            .bind(database)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            let mut fk_map: BTreeMap<String, ForeignKeyInfo> = BTreeMap::new();
            for r in &fk_rows {
                let name: String = r.try_get("constraint_name").unwrap_or_default();
                let entry = fk_map.entry(name.clone()).or_insert(ForeignKeyInfo {
                    name,
                    columns: vec![],
                    ref_schema: r
                        .try_get::<String, _>("ref_schema")
                        .unwrap_or_else(|_| database.to_string()),
                    ref_table: r.try_get("referenced_table_name").unwrap_or_default(),
                    ref_columns: vec![],
                    on_delete: r.try_get("delete_rule").ok(),
                    on_update: r.try_get("update_rule").ok(),
                });
                entry.columns.push(r.try_get("column_name").unwrap_or_default());
                entry
                    .ref_columns
                    .push(r.try_get("referenced_column_name").unwrap_or_default());
            }

            let comment: Option<String> = sqlx::query_scalar::<_, Option<String>>(
                "SELECT CAST(table_comment AS CHAR) FROM information_schema.tables \
                 WHERE table_schema = ? AND table_name = ?",
            )
            .bind(database)
            .bind(table)
            .fetch_one(&pool)
            .await?;

            Ok(TableSchema {
                name: table.to_string(),
                columns,
                indexes: idx_map.into_values().collect(),
                foreign_keys: fk_map.into_values().collect(),
                comment: comment.filter(|c| !c.is_empty()),
            })
        }
        PoolKind::Pg(pool) => {
            let rows = sqlx::query(
                "SELECT column_name, data_type, udt_name, character_maximum_length, \
                        numeric_precision, numeric_scale, is_nullable, column_default, \
                        is_identity, is_generated, \
                        col_description((quote_ident(table_schema) || '.' || quote_ident(table_name))::regclass::oid, ordinal_position) AS column_comment \
                 FROM information_schema.columns \
                 WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
            )
            .bind(schema)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            if rows.is_empty() {
                return Err(AppError::not_found(format!("Table {table} not found.")));
            }
            let mut columns = Vec::new();
            for r in &rows {
                let data_type: String = r.try_get("data_type").unwrap_or_default();
                let udt: String = r.try_get("udt_name").unwrap_or_default();
                let char_len: Option<i32> = r.try_get("character_maximum_length").ok();
                let precision: Option<i32> = r.try_get("numeric_precision").ok();
                let scale: Option<i32> = r.try_get("numeric_scale").ok();
                let type_name = if let Some(len) = char_len {
                    format!("{data_type}({len})")
                } else if data_type == "numeric" {
                    match (precision, scale) {
                        (Some(p), Some(s)) => format!("numeric({p},{s})"),
                        _ => data_type.clone(),
                    }
                } else if data_type == "USER-DEFINED" || data_type == "ARRAY" {
                    udt.clone()
                } else {
                    data_type.clone()
                };
                let identity: String = r.try_get("is_identity").unwrap_or_default();
                let default: Option<String> = r.try_get("column_default").ok().flatten();
                let auto = identity.eq_ignore_ascii_case("YES")
                    || default
                        .as_deref()
                        .map(|d| d.starts_with("nextval("))
                        .unwrap_or(false);
                columns.push(ColumnInfo {
                    name: r.try_get("column_name").unwrap_or_default(),
                    type_name,
                    nullable: r
                        .try_get::<String, _>("is_nullable")
                        .map(|s| s.eq_ignore_ascii_case("YES"))
                        .unwrap_or(true),
                    primary_key: false,
                    default_value: default,
                    auto_increment: auto,
                    comment: r.try_get("column_comment").ok().flatten(),
                });
            }

            let pk_rows = sqlx::query(
                "SELECT kcu.column_name \
                 FROM information_schema.table_constraints tc \
                 JOIN information_schema.key_column_usage kcu \
                   ON kcu.constraint_name = tc.constraint_name \
                  AND kcu.table_schema = tc.table_schema \
                 WHERE tc.table_schema = $1 AND tc.table_name = $2 \
                   AND tc.constraint_type = 'PRIMARY KEY'",
            )
            .bind(schema)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            let pks: Vec<String> = pk_rows
                .iter()
                .filter_map(|r| r.try_get::<String, _>("column_name").ok())
                .collect();
            for c in columns.iter_mut() {
                c.primary_key = pks.contains(&c.name);
            }

            let idx_rows = sqlx::query(
                "SELECT i.relname AS index_name, ix.indisunique, ix.indisprimary, a.attname \
                 FROM pg_index ix \
                 JOIN pg_class i ON i.oid = ix.indexrelid \
                 JOIN pg_class t ON t.oid = ix.indrelid \
                 JOIN pg_namespace n ON n.oid = t.relnamespace \
                 JOIN unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true \
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum \
                 WHERE n.nspname = $1 AND t.relname = $2 \
                 ORDER BY index_name, k.ord",
            )
            .bind(schema)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            let mut idx_map: BTreeMap<String, IndexInfo> = BTreeMap::new();
            for r in &idx_rows {
                let name: String = r.try_get("index_name").unwrap_or_default();
                let entry = idx_map.entry(name.clone()).or_insert(IndexInfo {
                    name: name.clone(),
                    columns: vec![],
                    unique: r.try_get("indisunique").unwrap_or(false),
                    primary: r.try_get("indisprimary").unwrap_or(false),
                });
                entry
                    .columns
                    .push(r.try_get::<String, _>("attname").unwrap_or_default());
            }

            let fk_rows = sqlx::query(
                "SELECT con.conname, att.attname AS col, rn.nspname AS ref_schema, \
                        rt.relname AS ref_table, \
                        ratt.attname AS ref_col, con.confdeltype, con.confupdtype \
                 FROM pg_constraint con \
                 JOIN pg_class t ON t.oid = con.conrelid \
                 JOIN pg_namespace n ON n.oid = t.relnamespace \
                 JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true \
                 JOIN pg_attribute att ON att.attrelid = t.oid AND att.attnum = k.attnum \
                 JOIN unnest(con.confkey) WITH ORDINALITY AS fk(attnum, ord2) ON fk.ord2 = k.ord \
                 JOIN pg_attribute ratt ON ratt.attrelid = con.confrelid AND ratt.attnum = fk.attnum \
                 JOIN pg_class rt ON rt.oid = con.confrelid \
                 JOIN pg_namespace rn ON rn.oid = rt.relnamespace \
                 WHERE con.contype = 'f' AND n.nspname = $1 AND t.relname = $2 \
                 ORDER BY con.conname, k.ord",
            )
            .bind(schema)
            .bind(table)
            .fetch_all(&pool)
            .await?;
            let mut fk_map: BTreeMap<String, ForeignKeyInfo> = BTreeMap::new();
            for r in &fk_rows {
                let name: String = r.try_get("conname").unwrap_or_default();
                let del: String = r.try_get("confdeltype").unwrap_or_default();
                let upd: String = r.try_get("confupdtype").unwrap_or_default();
                let entry = fk_map.entry(name.clone()).or_insert(ForeignKeyInfo {
                    name,
                    columns: vec![],
                    ref_schema: r.try_get("ref_schema").unwrap_or_default(),
                    ref_table: r.try_get("ref_table").unwrap_or_default(),
                    ref_columns: vec![],
                    on_delete: Some(fk_action(&del)),
                    on_update: Some(fk_action(&upd)),
                });
                entry
                    .columns
                    .push(r.try_get::<String, _>("col").unwrap_or_default());
                entry
                    .ref_columns
                    .push(r.try_get::<String, _>("ref_col").unwrap_or_default());
            }

            let comment: Option<String> = sqlx::query_scalar(
                "SELECT obj_description((quote_ident($1) || '.' || quote_ident($2))::regclass, 'pg_class')",
            )
            .bind(schema)
            .bind(table)
            .fetch_optional(&pool)
            .await?
            .flatten();

            Ok(TableSchema {
                name: table.to_string(),
                columns,
                indexes: idx_map.into_values().collect(),
                foreign_keys: fk_map.into_values().collect(),
                comment,
            })
        }
        PoolKind::Mongo(_) => Err(AppError::unsupported(
            "MongoDB collections do not have a SQL schema.",
        )),
    }
    .map(|s| {
        let _ = profile;
        s
    })
}

fn fk_action(code: &str) -> String {
    match code {
        "a" => "NO ACTION",
        "r" => "RESTRICT",
        "c" => "CASCADE",
        "n" => "SET NULL",
        "d" => "SET DEFAULT",
        _ => "NO ACTION",
    }
    .to_string()
}

pub async fn drop_table(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    table: &str,
) -> AppResult<()> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Use drop collection for MongoDB connections.",
        ));
    }
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to run writes.",
        ));
    }
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let target = qualify(profile.dialect, schema, table);
    let sql = format!("DROP TABLE {target}");
    match kind {
        PoolKind::MySql(pool) => {
            sqlx::query(&sql).execute(&pool).await?;
        }
        PoolKind::Pg(pool) => {
            sqlx::query(&sql).execute(&pool).await?;
        }
        PoolKind::Mongo(_) => unreachable!(),
    }
    Ok(())
}

fn valid_identifier(dialect: Dialect, raw: &str, label: &str) -> AppResult<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(AppError::validation(format!("{label} name is required.")));
    }
    if name.chars().any(|c| c.is_control()) {
        return Err(AppError::validation(format!(
            "{label} name contains control characters."
        )));
    }
    let limit = if dialect == Dialect::Postgres { 63 } else { 64 };
    if name.len() > limit {
        return Err(AppError::validation(format!(
            "{label} name must be at most {limit} bytes."
        )));
    }
    Ok(name.to_string())
}

fn valid_database_name(dialect: Dialect, raw: &str) -> AppResult<String> {
    valid_identifier(dialect, raw, "Database")
}

fn valid_schema_name(dialect: Dialect, raw: &str) -> AppResult<String> {
    valid_identifier(dialect, raw, "Schema")
}

fn is_system_schema(name: &str) -> bool {
    name == "information_schema" || name.starts_with("pg_")
}

pub async fn create_database_impl(
    state: &AppState,
    connection_id: &str,
    database: &str,
) -> AppResult<()> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Use mongo_create_database for MongoDB connections.",
        ));
    }
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to write.",
        ));
    }
    let name = valid_database_name(profile.dialect, database)?;
    let kind = db::pool_for(state, connection_id, None).await?;
    let quoted = quote_ident(profile.dialect, &name);
    let sql = match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            format!("CREATE DATABASE {quoted} DEFAULT CHARACTER SET utf8mb4")
        }
        _ => format!("CREATE DATABASE {quoted}"),
    };
    match kind {
        PoolKind::MySql(pool) => {
            sqlx::query(&sql).execute(&pool).await?;
        }
        PoolKind::Pg(pool) => {
            sqlx::query(&sql).execute(&pool).await?;
        }
        PoolKind::Mongo(_) => unreachable!(),
    }
    Ok(())
}

pub async fn drop_database_impl(
    state: &AppState,
    connection_id: &str,
    database: &str,
) -> AppResult<()> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Use mongo_drop_database for MongoDB connections.",
        ));
    }
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to write.",
        ));
    }
    let name = valid_database_name(profile.dialect, database)?;
    let quoted = quote_ident(profile.dialect, &name);
    if profile.dialect == Dialect::Postgres {
        let kind = db::pool_for(state, connection_id, None).await?;
        let databases = db::list_databases(&kind).await?;
        let maintenance = match profile.database.as_deref() {
            Some(db) if db != name => db.to_string(),
            _ => databases
                .iter()
                .find(|db| db.as_str() != name)
                .cloned()
                .ok_or_else(|| {
                    AppError::validation(
                        "Cannot drop the only database this connection can reach.",
                    )
                })?,
        };
        db::close_pool(state, connection_id, &name).await;
        let kind = db::pool_for(state, connection_id, Some(&maintenance)).await?;
        let PoolKind::Pg(pool) = kind else {
            return Err(AppError::unsupported("PostgreSQL pool expected."));
        };
        sqlx::query(&format!("DROP DATABASE {quoted}"))
            .execute(&pool)
            .await?;
        return Ok(());
    }
    let sql = format!("DROP DATABASE {quoted}");
    let kind = db::pool_for(state, connection_id, None).await?;
    match kind {
        PoolKind::MySql(pool) => {
            sqlx::query(&sql).execute(&pool).await?;
        }
        PoolKind::Pg(_) => unreachable!(),
        PoolKind::Mongo(_) => unreachable!(),
    }
    Ok(())
}

pub async fn create_schema_impl(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
) -> AppResult<()> {
    let profile = db::profile(state, connection_id)?;
    if profile.dialect != Dialect::Postgres {
        return Err(AppError::unsupported(
            "Schemas are available for PostgreSQL connections only.",
        ));
    }
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to write.",
        ));
    }
    let name = valid_schema_name(profile.dialect, schema)?;
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let PoolKind::Pg(pool) = kind else {
        return Err(AppError::unsupported("PostgreSQL pool expected."));
    };
    sqlx::query(&format!("CREATE SCHEMA {}", quote_ident(profile.dialect, &name)))
        .execute(&pool)
        .await?;
    Ok(())
}

pub async fn drop_schema_impl(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
) -> AppResult<()> {
    let profile = db::profile(state, connection_id)?;
    if profile.dialect != Dialect::Postgres {
        return Err(AppError::unsupported(
            "Schemas are available for PostgreSQL connections only.",
        ));
    }
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to write.",
        ));
    }
    let name = valid_schema_name(profile.dialect, schema)?;
    if is_system_schema(&name) {
        return Err(AppError::validation(
            "System schemas cannot be dropped from this client.",
        ));
    }
    let kind = db::pool_for(state, connection_id, Some(database)).await?;
    let PoolKind::Pg(pool) = kind else {
        return Err(AppError::unsupported("PostgreSQL pool expected."));
    };
    sqlx::query(&format!(
        "DROP SCHEMA {} CASCADE",
        quote_ident(profile.dialect, &name)
    ))
    .execute(&pool)
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn create_database(
    state: State<'_, AppState>,
    id: String,
    database: String,
) -> AppResult<()> {
    create_database_impl(&state, &id, &database).await
}

#[tauri::command]
pub async fn drop_database(
    state: State<'_, AppState>,
    id: String,
    database: String,
) -> AppResult<()> {
    drop_database_impl(&state, &id, &database).await
}

#[tauri::command]
pub async fn create_schema(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
) -> AppResult<()> {
    create_schema_impl(&state, &id, &database, &schema).await
}

#[tauri::command]
pub async fn drop_schema(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
) -> AppResult<()> {
    drop_schema_impl(&state, &id, &database, &schema).await
}
