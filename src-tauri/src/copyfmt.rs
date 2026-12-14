//! Clipboard formatters for grid copy actions.
//!
//! SQL text is rendered here, not in the webview, so identifiers and values use
//! the same quoting and escaping as exports and query execution. MongoDB shell
//! snippets use EJSON so ObjectId, dates and binary values survive a paste.

use tauri::State;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::types::*;
use crate::query;

fn ensure_target(database: &str, object: &str) -> AppResult<()> {
    if database.trim().is_empty() {
        return Err(AppError::validation("Choose a database."));
    }
    if object.trim().is_empty() {
        return Err(AppError::validation("Choose a table."));
    }
    Ok(())
}

fn ensure_columns(columns: &[String]) -> AppResult<()> {
    if columns.is_empty() {
        return Err(AppError::validation("Choose at least one column."));
    }
    if columns.iter().any(|column| column.trim().is_empty()) {
        return Err(AppError::validation("Column names cannot be empty."));
    }
    Ok(())
}

pub fn render_sql(
    dialect: Dialect,
    schema: &str,
    table: &str,
    mode: &str,
    columns: &[String],
    rows: &[Vec<Cell>],
    keys: &[String],
) -> AppResult<CopyTextResult> {
    ensure_target(schema, table)?;
    ensure_columns(columns)?;
    if rows.is_empty() {
        return Err(AppError::validation("Select at least one row."));
    }
    if rows.iter().any(|row| row.len() != columns.len()) {
        return Err(AppError::validation(
            "The selected rows do not match the copied columns.",
        ));
    }
    let target = query::qualify(dialect, schema, table);

    match mode {
        "insert" => {
            let column_sql = columns
                .iter()
                .map(|column| query::quote_ident(dialect, column))
                .collect::<Vec<_>>()
                .join(", ");
            let mut values = Vec::with_capacity(rows.len());
            for row in rows {
                let rendered = row
                    .iter()
                    .map(|cell| query::literal(dialect, cell))
                    .collect::<AppResult<Vec<_>>>()?;
                values.push(format!("  ({})", rendered.join(", ")));
            }
            Ok(CopyTextResult {
                text: format!(
                    "INSERT INTO {target} ({column_sql}) VALUES\n{};\n",
                    values.join(",\n")
                ),
                rows: rows.len(),
            })
        }
        "update" => {
            if keys.is_empty() {
                return Err(AppError::validation(
                    "UPDATE needs a primary key column.",
                ));
            }
            for key in keys {
                if !columns.iter().any(|column| column == key) {
                    return Err(AppError::validation(format!(
                        "Key column {key} is not in the copied columns."
                    )));
                }
            }
            let set_columns: Vec<&String> = columns
                .iter()
                .filter(|column| !keys.iter().any(|key| key == *column))
                .collect();
            if set_columns.is_empty() {
                return Err(AppError::validation(
                    "There is nothing to update outside the key columns.",
                ));
            }

            let mut statements = Vec::with_capacity(rows.len());
            for row in rows {
                let assignments = set_columns
                    .iter()
                    .map(|column| {
                        let index = columns
                            .iter()
                            .position(|candidate| candidate == *column)
                            .expect("column came from the same list");
                        Ok(format!(
                            "{} = {}",
                            query::quote_ident(dialect, column),
                            query::literal(dialect, &row[index])?
                        ))
                    })
                    .collect::<AppResult<Vec<_>>>()?
                    .join(", ");
                let predicate = keys
                    .iter()
                    .map(|key| {
                        let index = columns
                            .iter()
                            .position(|candidate| candidate == key)
                            .expect("key was checked against the columns");
                        let cell = &row[index];
                        if cell.is_null() {
                            Ok(format!("{} IS NULL", query::quote_ident(dialect, key)))
                        } else {
                            Ok(format!(
                                "{} = {}",
                                query::quote_ident(dialect, key),
                                query::literal(dialect, cell)?
                            ))
                        }
                    })
                    .collect::<AppResult<Vec<_>>>()?
                    .join(" AND ");
                statements.push(format!("UPDATE {target} SET {assignments} WHERE {predicate};"));
            }
            Ok(CopyTextResult {
                text: format!("{}\n", statements.join("\n")),
                rows: rows.len(),
            })
        }
        other => Err(AppError::validation(format!(
            "Unsupported copy mode: {other}. Use insert or update."
        ))),
    }
}

fn ejson(value: &serde_json::Value) -> AppResult<String> {
    let pretty = serde_json::to_string_pretty(value)?;
    let literal = serde_json::to_string(&pretty)?;
    Ok(format!("EJSON.parse({literal})"))
}

pub fn render_mongo(
    database: &str,
    collection: &str,
    mode: &str,
    docs: &[serde_json::Value],
) -> AppResult<CopyTextResult> {
    ensure_target(database, collection)?;
    if docs.is_empty() {
        return Err(AppError::validation("Select at least one document."));
    }
    let namespace = format!(
        "db.getSiblingDB({}).getCollection({})",
        serde_json::to_string(database)?,
        serde_json::to_string(collection)?
    );

    match mode {
        "insert" => {
            if docs.len() == 1 {
                Ok(CopyTextResult {
                    text: format!("{namespace}.insertOne({});\n", ejson(&docs[0])?),
                    rows: 1,
                })
            } else {
                let items = docs
                    .iter()
                    .map(ejson)
                    .collect::<AppResult<Vec<_>>>()?
                    .join(",\n  ");
                Ok(CopyTextResult {
                    text: format!("{namespace}.insertMany([\n  {items}\n]);\n"),
                    rows: docs.len(),
                })
            }
        }
        "update" => {
            let mut statements = Vec::with_capacity(docs.len());
            for doc in docs {
                let Some(object) = doc.as_object() else {
                    return Err(AppError::validation(
                        "MongoDB documents must be JSON objects.",
                    ));
                };
                let Some(id) = object.get("_id") else {
                    return Err(AppError::validation(
                        "Every document needs an _id to copy an UPDATE.",
                    ));
                };
                statements.push(format!(
                    "{namespace}.replaceOne({{ _id: {} }}, {});",
                    ejson(id)?,
                    ejson(doc)?
                ));
            }
            Ok(CopyTextResult {
                text: format!("{}\n", statements.join("\n")),
                rows: docs.len(),
            })
        }
        other => Err(AppError::validation(format!(
            "Unsupported copy mode: {other}. Use insert or update."
        ))),
    }
}

#[tauri::command]
pub fn copy_sql(
    state: State<'_, AppState>,
    request: CopySqlRequest,
) -> AppResult<CopyTextResult> {
    let profile = db::profile(&state, &request.connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Copy as SQL is available for SQL connections only.",
        ));
    }
    let schema = if request.schema.trim().is_empty() {
        &request.database
    } else {
        &request.schema
    };
    render_sql(
        profile.dialect,
        schema,
        &request.table,
        &request.mode,
        &request.columns,
        &request.rows,
        &request.keys,
    )
}

#[tauri::command]
pub fn mongo_copy(
    state: State<'_, AppState>,
    request: MongoCopyRequest,
) -> AppResult<CopyTextResult> {
    let profile = db::profile(&state, &request.connection_id)?;
    if profile.dialect != Dialect::Mongodb {
        return Err(AppError::validation(
            "This command needs a MongoDB connection.",
        ));
    }
    render_mongo(
        &request.database,
        &request.collection,
        &request.mode,
        &request.docs,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Cell {
        Cell::Text { v: value.to_string() }
    }

    #[test]
    fn mysql_insert_quotes_and_preserves_null() {
        let columns = vec!["id".to_string(), "name".to_string(), "note".to_string()];
        let rows = vec![
            vec![Cell::Int { v: "1".into() }, text("a'b"), Cell::Null],
            vec![Cell::Int { v: "2".into() }, text("c"), text("x")],
        ];
        let result = render_sql(Dialect::Mysql, "db", "t", "insert", &columns, &rows, &[]).unwrap();
        assert_eq!(result.rows, 2);
        assert_eq!(
            result.text,
            "INSERT INTO `db`.`t` (`id`, `name`, `note`) VALUES\n  (1, 'a''b', NULL),\n  (2, 'c', 'x');\n"
        );
    }

    #[test]
    fn postgres_update_uses_composite_keys() {
        let columns = vec![
            "id".to_string(),
            "tenant".to_string(),
            "name".to_string(),
        ];
        let rows = vec![vec![
            Cell::Int { v: "7".into() },
            text("acme"),
            text("new name"),
        ]];
        let keys = vec!["id".to_string(), "tenant".to_string()];
        let result =
            render_sql(Dialect::Postgres, "public", "t", "update", &columns, &rows, &keys).unwrap();
        assert_eq!(
            result.text,
            "UPDATE \"public\".\"t\" SET \"name\" = 'new name' WHERE \"id\" = 7 AND \"tenant\" = 'acme';\n"
        );
    }

    #[test]
    fn update_handles_null_keys_and_rejects_missing_keys() {
        let columns = vec!["id".to_string(), "name".to_string()];
        let rows = vec![vec![Cell::Null, text("x")]];
        let keys = vec!["id".to_string()];
        let result =
            render_sql(Dialect::Mysql, "db", "t", "update", &columns, &rows, &keys).unwrap();
        assert!(result.text.contains("WHERE `id` IS NULL"));

        let error =
            render_sql(Dialect::Mysql, "db", "t", "update", &columns, &rows, &[]).unwrap_err();
        assert_eq!(error.code, "validation");
        let only_keys = vec!["id".to_string()];
        let error = render_sql(
            Dialect::Mysql,
            "db",
            "t",
            "update",
            &only_keys,
            &[vec![Cell::Int { v: "1".into() }]],
            &only_keys,
        )
        .unwrap_err();
        assert!(error.message.contains("nothing to update"));
    }

    #[test]
    fn rejects_bad_shapes_and_modes() {
        let columns = vec!["a".to_string()];
        let rows = vec![vec![Cell::Int { v: "1".into() }, Cell::Null]];
        assert_eq!(
            render_sql(Dialect::Mysql, "db", "t", "insert", &columns, &rows, &[])
                .unwrap_err()
                .code,
            "validation"
        );
        assert_eq!(
            render_sql(Dialect::Mysql, "db", "t", "upsert", &columns, &rows, &[])
                .unwrap_err()
                .code,
            "validation"
        );
        assert_eq!(
            render_sql(Dialect::Mysql, "", "t", "insert", &columns, &rows, &[])
                .unwrap_err()
                .code,
            "validation"
        );
    }

    #[test]
    fn mongo_insert_one_and_many() {
        let one = serde_json::json!({"_id": {"$oid": "507f1f77bcf86cd799439011"}, "name": "a"});
        let result = render_mongo("app", "events", "insert", &[one]).unwrap();
        assert!(result.text.contains("db.getSiblingDB(\"app\").getCollection(\"events\")"));
        assert!(result.text.contains("insertOne(EJSON.parse("));
        assert_eq!(result.rows, 1);

        let two = serde_json::json!({"name": "b"});
        let result = render_mongo("app", "events", "insert", &[two.clone(), two]).unwrap();
        assert!(result.text.contains("insertMany(["));
        assert_eq!(result.rows, 2);
    }

    #[test]
    fn mongo_update_requires_id() {
        let doc = serde_json::json!({"_id": 5, "name": "a"});
        let result = render_mongo("app", "events", "update", &[doc]).unwrap();
        assert!(result.text.contains("replaceOne({ _id: EJSON.parse("));
        assert!(result.text.contains("EJSON.parse(\"{"));

        let error = render_mongo("app", "events", "update", &[serde_json::json!({"name": "a"})])
            .unwrap_err();
        assert_eq!(error.code, "validation");
        assert!(error.message.contains("_id"));

        let error = render_mongo("app", "events", "update", &[serde_json::json!(5)]).unwrap_err();
        assert!(error.message.contains("JSON objects"));
    }
}
