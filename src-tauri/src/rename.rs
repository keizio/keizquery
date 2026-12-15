use crate::db;
use crate::error::{AppError, AppResult};
use crate::query::{qualify, quote_ident};
use crate::state::AppState;
use crate::types::{ConnectionProfile, Dialect, DdlPreview};

fn checked_name(kind: &str, name: &str, new_name: &str) -> AppResult<String> {
    let name = name.trim();
    let new_name = new_name.trim();
    if name.is_empty() || new_name.is_empty() {
        return Err(AppError::validation(format!(
            "A {kind} name cannot be empty."
        )));
    }
    if name == new_name {
        return Err(AppError::validation(
            "The new name is the same as the old name.",
        ));
    }
    Ok(new_name.to_string())
}

pub fn build_rename(
    profile: &ConnectionProfile,
    _database: &str,
    schema: &str,
    object_kind: &str,
    name: &str,
    new_name_raw: &str,
) -> AppResult<DdlPreview> {
    let dialect = profile.dialect;
    match object_kind.trim().to_ascii_lowercase().as_str() {
        "table" => {
            if !dialect.is_sql() {
                return Err(AppError::unsupported(
                    "Tables can only be renamed for SQL connections.",
                ));
            }
            let new_name = checked_name("table", name, new_name_raw)?;
            let from = qualify(dialect, schema, name.trim());
            let to = qualify(dialect, schema, &new_name);
            let statement = match dialect {
                Dialect::Mysql | Dialect::Mariadb => {
                    format!("RENAME TABLE {from} TO {to}")
                }
                _ => format!(
                    "ALTER TABLE {from} RENAME TO {}",
                    quote_ident(dialect, &new_name)
                ),
            };
            Ok(DdlPreview {
                statements: vec![statement],
                warnings: vec![],
            })
        }
        "database" => {
            if dialect != Dialect::Postgres {
                return Err(AppError::validation(if dialect == Dialect::Mongodb {
                    "Databases can only be renamed for PostgreSQL connections."
                } else {
                    "MySQL/MariaDB cannot rename a database; create a new database and copy its tables."
                }));
            }
            let new_name = checked_name("database", name, new_name_raw)?;
            let old = name.trim();
            let statement = format!(
                "ALTER DATABASE {} RENAME TO {}",
                quote_ident(dialect, old),
                quote_ident(dialect, &new_name)
            );
            let mut warnings = Vec::new();
            if profile.database.as_deref() == Some(old) {
                warnings.push(format!(
                    "Connection “{}” defaults to database “{old}”; it will be updated to “{new_name}”.",
                    profile.name
                ));
            }
            if let Some(uri) = profile.connection_string.as_deref() {
                if crate::connstr::parse(uri)
                    .ok()
                    .and_then(|parsed| parsed.database)
                    .is_some_and(|named| named == old)
                {
                    warnings.push(format!(
                        "Connection “{}” names database “{old}” in its URI; edit the connection after renaming.",
                        profile.name
                    ));
                }
            }
            Ok(DdlPreview {
                statements: vec![statement],
                warnings,
            })
        }
        other => Err(AppError::validation(format!(
            "Cannot rename object kind “{other}”."
        ))),
    }
}

fn pick_maintenance(
    profile_database: Option<&str>,
    databases: &[String],
    old: &str,
) -> Option<String> {
    let available = |name: &str| {
        databases
            .iter()
            .any(|database| database.eq_ignore_ascii_case(name) && !database.eq_ignore_ascii_case(old))
    };
    if let Some(configured) = profile_database {
        if available(configured) {
            return databases
                .iter()
                .find(|database| database.eq_ignore_ascii_case(configured))
                .cloned();
        }
    }
    for candidate in ["postgres", "template1"] {
        if available(candidate) {
            return databases
                .iter()
                .find(|database| database.eq_ignore_ascii_case(candidate))
                .cloned();
        }
    }
    databases
        .iter()
        .find(|database| !database.eq_ignore_ascii_case(old))
        .cloned()
}

pub async fn apply_rename(
    state: &AppState,
    id: &str,
    database: &str,
    schema: &str,
    object_kind: &str,
    name: &str,
    new_name: &str,
) -> AppResult<DdlPreview> {
    let profile = db::profile(state, id)?;
    if profile.read_only {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to rename objects.",
        ));
    }
    let preview = build_rename(&profile, database, schema, object_kind, name, new_name)?;
    let is_database = object_kind.trim().eq_ignore_ascii_case("database");
    if is_database {
        let old = name.trim();
        db::close_pool(state, id, old).await;
        let info = db::connection_info(state, id).await?;
        let maintenance = pick_maintenance(profile.database.as_deref(), &info.databases, old)
            .ok_or_else(|| {
                AppError::validation(
                    "Connect to another PostgreSQL database to rename this one.",
                )
            })?;
        let kind = db::pool_for(state, id, Some(&maintenance)).await?;
        for statement in &preview.statements {
            match &kind {
                db::PoolKind::Pg(pool) => {
                    sqlx::query(statement).execute(pool).await?;
                }
                _ => unreachable!(),
            }
        }
        state
            .profiles
            .rename_database(id, old, new_name.trim())?;
        return Ok(preview);
    }

    let kind = db::pool_for(state, id, Some(database)).await?;
    for statement in &preview.statements {
        match &kind {
            db::PoolKind::MySql(pool) => {
                sqlx::query(statement).execute(pool).await?;
            }
            db::PoolKind::Pg(pool) => {
                sqlx::query(statement).execute(pool).await?;
            }
            db::PoolKind::Mongo(_) => unreachable!(),
        }
    }
    Ok(preview)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::SslMode;
    use std::fs;

    fn temp_dir() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("keizq-rename-{}", uuid::Uuid::new_v4()))
    }

    fn profile(dialect: Dialect, database: Option<&str>) -> ConnectionProfile {
        ConnectionProfile {
            id: "id".to_string(),
            name: "Connection".to_string(),
            dialect,
            host: "127.0.0.1".to_string(),
            port: 5432,
            username: "postgres".to_string(),
            database: database.map(str::to_string),
            ssl: SslMode::Prefer,
            ssl_files: None,
            color: None,
            read_only: false,
            created_at: String::new(),
            connection_string: None,
            ssh: None,
        }
    }

    #[test]
    fn builds_table_rename_per_engine() {
        let mysql = build_rename(
            &profile(Dialect::Mysql, Some("appdb")),
            "appdb",
            "appdb",
            "table",
            "old",
            " new ",
        )
        .expect("mysql");
        assert_eq!(
            mysql.statements,
            vec!["RENAME TABLE `appdb`.`old` TO `appdb`.`new`"]
        );

        let pg = build_rename(
            &profile(Dialect::Postgres, Some("appdb")),
            "appdb",
            "analytics",
            "table",
            "old",
            "new",
        )
        .expect("pg");
        assert_eq!(
            pg.statements,
            vec!["ALTER TABLE \"analytics\".\"old\" RENAME TO \"new\""]
        );
    }

    #[test]
    fn builds_postgres_database_rename_and_warns() {
        let preview = build_rename(
            &profile(Dialect::Postgres, Some("old")),
            "postgres",
            "public",
            "database",
            "old",
            "new",
        )
        .expect("database");
        assert_eq!(
            preview.statements,
            vec!["ALTER DATABASE \"old\" RENAME TO \"new\""]
        );
        assert!(preview.warnings.iter().any(|warning| warning.contains("updated")));

        let error = build_rename(
            &profile(Dialect::Mysql, Some("old")),
            "old",
            "old",
            "database",
            "old",
            "new",
        )
        .unwrap_err();
        assert!(error.message.contains("cannot rename a database"));

        let error = build_rename(
            &profile(Dialect::Postgres, Some("appdb")),
            "appdb",
            "public",
            "table",
            "same",
            "same",
        )
        .unwrap_err();
        assert!(error.message.contains("same as the old name"));
    }

    #[test]
    fn warns_when_a_uri_names_the_old_database() {
        let mut profile = profile(Dialect::Postgres, None);
        profile.connection_string =
            Some("postgres://user@host:5432/old?sslmode=require".to_string());
        let preview = build_rename(&profile, "postgres", "public", "database", "old", "new")
            .expect("database");
        assert!(preview
            .warnings
            .iter()
            .any(|warning| warning.contains("URI")));
    }

    #[test]
    fn updates_a_profile_database_without_touching_other_fields() {
        let dir = temp_dir();
        let store = crate::profiles::ProfileStore::load(&dir).expect("profiles");
        store
            .upsert(profile(Dialect::Postgres, Some("old")), None)
            .expect("profile");
        assert!(store.rename_database("id", "old", "new").expect("rename"));
        let updated = store.get("id").expect("updated");
        assert_eq!(updated.database.as_deref(), Some("new"));
        assert_eq!(updated.name, "Connection");
        assert!(!store.rename_database("id", "old", "other").expect("no match"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn picks_a_maintenance_database_other_than_the_target() {
        let databases = vec![
            "old".to_string(),
            "appdb".to_string(),
            "postgres".to_string(),
        ];
        assert_eq!(
            pick_maintenance(Some("old"), &databases, "old"),
            Some("postgres".to_string())
        );
        assert_eq!(
            pick_maintenance(Some("appdb"), &databases, "old"),
            Some("appdb".to_string())
        );
        assert_eq!(
            pick_maintenance(None, &databases, "old"),
            Some("postgres".to_string())
        );
        assert_eq!(pick_maintenance(None, &["old".to_string()], "old"), None);
    }
}
