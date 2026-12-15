use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::types::{ConnectionProfile, Dialect, SavedQuery, SavedQueryInput};

/// Saved SQL queries, stored beside `connections.json` in the app data directory.
/// Queries with `connection_id: None` are shared across matching connections.
pub struct SavedQueryStore {
    path: PathBuf,
    items: Mutex<Vec<SavedQuery>>,
}

impl SavedQueryStore {
    pub fn load(data_dir: &Path) -> AppResult<Self> {
        fs::create_dir_all(data_dir)?;
        let path = data_dir.join("queries.json");
        let items = if path.exists() {
            let raw = fs::read_to_string(&path)?;
            if raw.trim().is_empty() {
                Vec::new()
            } else {
                serde_json::from_str(&raw).unwrap_or_default()
            }
        } else {
            Vec::new()
        };
        Ok(Self {
            path,
            items: Mutex::new(items),
        })
    }

    fn persist(&self, items: &[SavedQuery]) -> AppResult<()> {
        let tmp = self.path.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(items)?)?;
        fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    pub fn list(&self) -> Vec<SavedQuery> {
        let items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let mut queries = items.clone();
        drop(items);
        queries.sort_by(|left, right| {
            left.name
                .to_lowercase()
                .cmp(&right.name.to_lowercase())
                .then_with(|| left.id.cmp(&right.id))
        });
        queries
    }

    pub fn save(
        &self,
        input: SavedQueryInput,
        profiles: &[ConnectionProfile],
    ) -> AppResult<SavedQuery> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::validation("A saved query needs a name."));
        }
        let connection_id = input
            .connection_id
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(connection_id) = connection_id.as_deref() {
            if !profiles.iter().any(|profile| profile.id == connection_id) {
                return Err(AppError::validation(format!(
                    "Connection {connection_id} does not exist."
                )));
            }
        }
        if input.dialect == Some(Dialect::Mongodb) {
            return Err(AppError::validation(
                "Saved queries are available for SQL connections only.",
            ));
        }
        let id = input.id.unwrap_or_default();
        let database = input
            .database
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let schema = input
            .schema
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let updated = SavedQuery {
            id: if let Some(existing) = {
                let items = self.items.lock().unwrap_or_else(|e| e.into_inner());
                items
                    .iter()
                    .find(|query| query.id == id)
                    .map(|query| query.id.clone())
            } {
                existing
            } else if id.is_empty() {
                format!("sq_{}", uuid::Uuid::new_v4())
            } else {
                id.clone()
            },
            connection_id,
            name,
            sql: input.sql,
            database,
            schema,
            dialect: input.dialect,
            updated_at: chrono::Utc::now().to_rfc3339(),
        };
        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let duplicate = items.iter().any(|query| {
            query.connection_id == updated.connection_id
                && query.id != updated.id
                && query.name.to_lowercase() == updated.name.to_lowercase()
        });
        if duplicate {
            return Err(AppError::validation(if updated.connection_id.is_some() {
                format!(
                    "A saved query named “{}” already exists for this connection.",
                    updated.name
                )
            } else {
                format!("A shared query named “{}” already exists.", updated.name)
            }));
        }
        match items.iter().position(|query| query.id == updated.id) {
            Some(index) => items[index] = updated.clone(),
            None => items.push(updated.clone()),
        }
        self.persist(&items)?;
        Ok(updated)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let before = items.len();
        items.retain(|query| query.id != id);
        if items.len() != before {
            self.persist(&items)?;
        }
        Ok(())
    }

    pub fn remove_connection(&self, connection_id: &str) -> AppResult<()> {
        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let before = items.len();
        items.retain(|query| query.connection_id.as_deref() != Some(connection_id));
        if items.len() != before {
            self.persist(&items)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::SslMode;

    fn temp_dir() -> PathBuf {
        std::env::temp_dir().join(format!("keizq-saved-{}", uuid::Uuid::new_v4()))
    }

    fn profile(id: &str) -> ConnectionProfile {
        ConnectionProfile {
            id: id.to_string(),
            name: id.to_string(),
            dialect: Dialect::Postgres,
            host: "127.0.0.1".to_string(),
            port: 5432,
            username: "postgres".to_string(),
            database: Some("appdb".to_string()),
            ssl: SslMode::Prefer,
            ssl_files: None,
            color: None,
            read_only: false,
            created_at: String::new(),
            connection_string: None,
            ssh: None,
        }
    }

    fn input(
        id: Option<&str>,
        connection_id: Option<&str>,
        name: &str,
        sql: &str,
    ) -> SavedQueryInput {
        SavedQueryInput {
            id: id.map(str::to_string),
            connection_id: connection_id.map(str::to_string),
            name: name.to_string(),
            sql: sql.to_string(),
            database: None,
            schema: None,
            dialect: None,
        }
    }

    #[test]
    fn saves_updates_and_sorts_per_connection_and_shared() {
        let dir = temp_dir();
        let profiles = vec![profile("one"), profile("two")];
        let store = SavedQueryStore::load(&dir).expect("load");
        let first = store
            .save(input(None, Some("one"), "  Top customers ", "select 1"), &profiles)
            .expect("save");
        assert_eq!(first.name, "Top customers");
        assert!(first.id.starts_with("sq_"));
        assert!(!first.updated_at.is_empty());

        let updated = store
            .save(
                input(Some(&first.id), Some("one"), "All customers", "select 2"),
                &profiles,
            )
            .expect("update");
        assert_eq!(updated.id, first.id);
        assert_eq!(updated.sql, "select 2");

        store
            .save(input(Some("custom-id"), Some("two"), "Top customers", "select 3"), &profiles)
            .expect("same name other connection");
        let shared = store
            .save(input(None, None, "Top customers", "select 4"), &profiles)
            .expect("shared");
        assert_eq!(shared.connection_id, None);

        let names: Vec<(String, Option<String>)> = store
            .list()
            .into_iter()
            .map(|query| (query.name, query.connection_id))
            .collect();
        assert_eq!(
            names,
            vec![
                ("All customers".to_string(), Some("one".to_string())),
                ("Top customers".to_string(), Some("two".to_string())),
                ("Top customers".to_string(), None),
            ]
        );

        let reloaded = SavedQueryStore::load(&dir).expect("reload");
        assert_eq!(reloaded.list().len(), 3);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validates_names_scope_and_connection() {
        let dir = temp_dir();
        let profiles = vec![profile("one")];
        let store = SavedQueryStore::load(&dir).expect("load");
        let first = store
            .save(input(None, Some("one"), "Daily", "select 1"), &profiles)
            .expect("save");

        let error = store
            .save(input(None, Some("one"), " daily ", "select 2"), &profiles)
            .unwrap_err();
        assert_eq!(error.code, "validation");
        assert!(error.message.contains("already exists"));

        store
            .save(input(Some(&first.id), Some("one"), "Daily", "select 2"), &profiles)
            .expect("same id updates");

        let error = store
            .save(input(None, Some("missing"), "Other", "select 1"), &profiles)
            .unwrap_err();
        assert!(error.message.contains("does not exist"));
        let error = store
            .save(input(None, Some("one"), "   ", "select 1"), &profiles)
            .unwrap_err();
        assert!(error.message.contains("needs a name"));

        let mut mongo = input(None, None, "Mongo", "select 1");
        mongo.dialect = Some(Dialect::Mongodb);
        let error = store.save(mongo, &profiles).unwrap_err();
        assert!(error.message.contains("SQL connections"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn deletes_a_query_and_its_connection_queries() {
        let dir = temp_dir();
        let profiles = vec![profile("one"), profile("two")];
        let store = SavedQueryStore::load(&dir).expect("load");
        let one = store
            .save(input(None, Some("one"), "One", "select 1"), &profiles)
            .expect("save");
        store
            .save(input(None, Some("two"), "Two", "select 2"), &profiles)
            .expect("save");
        store
            .save(input(None, None, "Shared", "select 3"), &profiles)
            .expect("save");

        store.delete(&one.id).expect("delete");
        assert_eq!(store.list().len(), 2);
        store.delete("missing").expect("delete idempotent");
        store.remove_connection("two").expect("remove connection");
        let remaining = store.list();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].name, "Shared");
        let _ = fs::remove_dir_all(&dir);
    }
}
