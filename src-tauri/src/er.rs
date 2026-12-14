//! Read-only relationship graph for the ER tab.

use tauri::State;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::schema;
use crate::state::AppState;
use crate::types::*;

const MAX_TABLES: usize = 200;

pub async fn graph(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
) -> AppResult<SchemaGraph> {
    let profile = db::profile(state, connection_id)?;
    if !profile.dialect.is_sql() {
        return Err(AppError::unsupported(
            "Relationship diagrams are available for SQL connections only.",
        ));
    }
    let objects = schema::list_objects(state, connection_id, database, schema).await?;
    let mut names: Vec<String> = objects
        .into_iter()
        .filter(|object| object.kind == "table")
        .map(|object| object.name)
        .collect();
    names.sort();
    let truncated = names.len() > MAX_TABLES;
    names.truncate(MAX_TABLES);

    let mut tables = Vec::new();
    let mut relationships = Vec::new();
    for name in &names {
        let table = schema::get_table_schema(state, connection_id, database, schema, name).await?;
        tables.push(GraphTable {
            name: table.name.clone(),
            columns: table
                .columns
                .iter()
                .map(|column| GraphColumn {
                    name: column.name.clone(),
                    type_name: column.type_name.clone(),
                    primary_key: column.primary_key,
                })
                .collect(),
        });
        for fk in table.foreign_keys {
            relationships.push(GraphRelationship {
                name: fk.name,
                from_table: table.name.clone(),
                from_columns: fk.columns,
                to_table: fk.ref_table,
                to_columns: fk.ref_columns,
            });
        }
    }

    Ok(SchemaGraph {
        tables,
        relationships,
        truncated,
    })
}

#[tauri::command]
pub async fn get_schema_graph(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
) -> AppResult<SchemaGraph> {
    graph(&state, &id, &database, &schema).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn cap_is_sane() {
        assert!(super::MAX_TABLES >= 50);
    }
}
