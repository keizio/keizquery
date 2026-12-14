//! MySQL/MariaDB and PostgreSQL user and role management.
//!
//! Only a small, safe subset is exposed: list users, create/drop a login,
//! show grants, and grant/revoke an allowlisted privilege at database or table
//! level. Passwords are rendered through `query::literal` and never logged.

use tauri::State;

use crate::db::{self, PoolKind};
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::query;
use crate::state::AppState;
use crate::types::*;

const PRIVILEGES: [&str; 10] = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "CREATE",
    "DROP",
    "ALTER",
    "INDEX",
    "REFERENCES",
    "ALL",
];

fn valid_privilege(raw: &str) -> AppResult<String> {
    let value = raw.trim().to_uppercase();
    let normalized = if value == "ALL PRIVILEGES" {
        "ALL".to_string()
    } else {
        value
    };
    if PRIVILEGES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(AppError::validation(format!(
            "Unsupported privilege: {raw}. Use one of {}.",
            PRIVILEGES.join(", ")
        )))
    }
}

fn mysql_account(request_name: &str, host: Option<&str>) -> AppResult<(String, String)> {
    let name = request_name.trim();
    if name.is_empty() {
        return Err(AppError::validation("User name is required."));
    }
    if name.contains('\'') || name.contains('\\') || name.contains('\0') {
        return Err(AppError::validation("User name contains unsupported characters."));
    }
    let host = host.unwrap_or("%").trim();
    if host.is_empty() {
        return Err(AppError::validation("Host is required."));
    }
    if host.contains('\'') || host.contains('\\') || host.contains('\0') {
        return Err(AppError::validation("Host contains unsupported characters."));
    }
    Ok((name.to_string(), host.to_string()))
}

fn ensure_writable(profile: &ConnectionProfile) -> AppResult<()> {
    if profiles::is_read_only(profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to manage users.",
        ));
    }
    Ok(())
}

async fn run_sql(
    state: &AppState,
    connection_id: &str,
    database: &str,
    schema: &str,
    sql: &str,
) -> AppResult<()> {
    query::execute(state, connection_id, database, schema, sql, None).await?;
    Ok(())
}

pub async fn list(state: &AppState, connection_id: &str) -> AppResult<Vec<DbUser>> {
    let profile = db::profile(state, connection_id)?;
    let kind = db::pool_for(state, connection_id, None).await?;
    match (kind, profile.dialect) {
        (PoolKind::MySql(pool), _) => {
            use sqlx::Row;
            let rows = match sqlx::query("SELECT User, Host, Super_priv FROM mysql.user").fetch_all(&pool).await {
                Ok(rows) => rows,
                Err(_) => sqlx::query("SELECT User, Host FROM mysql.user")
                    .fetch_all(&pool)
                    .await?,
            };
            Ok(rows
                .iter()
                .map(|row| {
                    let name: String = row.try_get(0).unwrap_or_default();
                    let host: String = row.try_get(1).unwrap_or_default();
                    let superuser: bool = row
                        .try_get::<String, _>(2)
                        .map(|value| value.eq_ignore_ascii_case("Y"))
                        .unwrap_or(false);
                    DbUser {
                        name,
                        host: Some(host),
                        is_role: false,
                        can_login: true,
                        superuser,
                        attributes: Vec::new(),
                    }
                })
                .collect())
        }
        (PoolKind::Pg(pool), _) => {
            use sqlx::Row;
            let rows = sqlx::query(
                "SELECT rolname, rolsuper, rolcanlogin FROM pg_roles \
                 WHERE rolname NOT LIKE 'pg\\_%' ORDER BY rolname",
            )
            .fetch_all(&pool)
            .await?;
            Ok(rows
                .iter()
                .map(|row| DbUser {
                    name: row.try_get("rolname").unwrap_or_default(),
                    host: None,
                    is_role: !row.try_get::<bool, _>("rolcanlogin").unwrap_or(false),
                    can_login: row.try_get("rolcanlogin").unwrap_or(false),
                    superuser: row.try_get("rolsuper").unwrap_or(false),
                    attributes: Vec::new(),
                })
                .collect())
        }
        (PoolKind::Mongo(_), _) => Err(AppError::unsupported(
            "User management is available for SQL connections only.",
        )),
    }
}

pub async fn create(
    state: &AppState,
    request: &CreateDbUserRequest,
) -> AppResult<()> {
    let profile = db::profile(state, &request.connection_id)?;
    ensure_writable(&profile)?;
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            let (name, host) = mysql_account(&request.name, request.host.as_deref())?;
            let mut sql = format!(
                "CREATE USER '{}'@'{}'",
                name.replace('\'', "''"),
                host.replace('\'', "''")
            );
            if let Some(password) = request.password.as_deref().filter(|pw| !pw.is_empty()) {
                sql.push_str(&format!(
                    " IDENTIFIED BY {}",
                    query::literal(profile.dialect, &Cell::Text { v: password.to_string() })?
                ));
            }
            run_sql(state, &request.connection_id, "", "", &sql).await?;
            if request.superuser {
                run_sql(
                    state,
                    &request.connection_id,
                    "",
                    "",
                    &format!(
                        "GRANT ALL PRIVILEGES ON *.* TO '{}'@'{}' WITH GRANT OPTION",
                        name.replace('\'', "''"),
                        host.replace('\'', "''")
                    ),
                )
                .await?;
            }
        }
        Dialect::Postgres => {
            let name = request.name.trim();
            if name.is_empty() {
                return Err(AppError::validation("User name is required."));
            }
            let ident = query::quote_ident(profile.dialect, name);
            let login = if request.can_login { "LOGIN" } else { "NOLOGIN" };
            let mut sql = format!("CREATE ROLE {ident} {login}");
            if request.superuser {
                sql.push_str(" SUPERUSER");
            }
            if let Some(password) = request.password.as_deref().filter(|pw| !pw.is_empty()) {
                sql.push_str(&format!(
                    " PASSWORD {}",
                    query::literal(profile.dialect, &Cell::Text { v: password.to_string() })?
                ));
            }
            run_sql(state, &request.connection_id, "", "", &sql).await?;
        }
        Dialect::Mongodb => {
            return Err(AppError::unsupported(
                "User management is available for SQL connections only.",
            ))
        }
    }
    Ok(())
}

pub async fn drop_user(state: &AppState, request: &DropDbUserRequest) -> AppResult<()> {
    let profile = db::profile(state, &request.connection_id)?;
    ensure_writable(&profile)?;
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            let (name, host) = mysql_account(&request.name, request.host.as_deref())?;
            run_sql(
                state,
                &request.connection_id,
                "",
                "",
                &format!(
                    "DROP USER '{}'@'{}'",
                    name.replace('\'', "''"),
                    host.replace('\'', "''")
                ),
            )
            .await
        }
        Dialect::Postgres => {
            let name = request.name.trim();
            if name.is_empty() {
                return Err(AppError::validation("User name is required."));
            }
            run_sql(
                state,
                &request.connection_id,
                "",
                "",
                &format!("DROP ROLE {}", query::quote_ident(profile.dialect, name)),
            )
            .await
        }
        Dialect::Mongodb => Err(AppError::unsupported(
            "User management is available for SQL connections only.",
        )),
    }
}

pub async fn grants(state: &AppState, request: &GrantsRequest) -> AppResult<Vec<GrantEntry>> {
    let profile = db::profile(state, &request.connection_id)?;
    let kind = db::pool_for(state, &request.connection_id, None).await?;
    match (kind, profile.dialect) {
        (PoolKind::MySql(pool), _) => {
            use sqlx::Row;
            let (name, host) = mysql_account(&request.name, request.host.as_deref())?;
            let rows = sqlx::query(&format!(
                "SHOW GRANTS FOR '{}'@'{}'",
                name.replace('\'', "''"),
                host.replace('\'', "''")
            ))
            .fetch_all(&pool)
            .await?;
            Ok(rows
                .iter()
                .filter_map(|row| row.try_get::<String, _>(0).ok())
                .map(|text| GrantEntry { text })
                .collect())
        }
        (PoolKind::Pg(pool), _) => {
            use sqlx::Row;
            let name = request.name.trim();
            let rows = sqlx::query(
                "SELECT privilege_type, table_schema, table_name \
                 FROM information_schema.role_table_grants \
                 WHERE grantee = $1 ORDER BY table_schema, table_name, privilege_type",
            )
            .bind(name)
            .fetch_all(&pool)
            .await?;
            Ok(rows
                .iter()
                .map(|row| GrantEntry {
                    text: format!(
                        "{} on {}.{}",
                        row.try_get::<String, _>("privilege_type").unwrap_or_default(),
                        row.try_get::<String, _>("table_schema").unwrap_or_default(),
                        row.try_get::<String, _>("table_name").unwrap_or_default()
                    ),
                })
                .collect())
        }
        (PoolKind::Mongo(_), _) => Err(AppError::unsupported(
            "User management is available for SQL connections only.",
        )),
    }
}

pub async fn set_privilege(
    state: &AppState,
    request: &PrivilegeRequest,
    grant: bool,
) -> AppResult<()> {
    let profile = db::profile(state, &request.connection_id)?;
    ensure_writable(&profile)?;
    let privilege = valid_privilege(&request.privilege)?;
    if request.database.trim().is_empty() {
        return Err(AppError::validation("Choose a database."));
    }
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            let (name, host) = mysql_account(&request.name, request.host.as_deref())?;
            let scope = match request.table.as_deref().filter(|table| !table.trim().is_empty()) {
                Some(table) => format!(
                    "{}.{}",
                    query::quote_ident(profile.dialect, &request.database),
                    query::quote_ident(profile.dialect, table)
                ),
                None => format!(
                    "{}.*",
                    query::quote_ident(profile.dialect, &request.database)
                ),
            };
            let verb = if grant { "GRANT" } else { "REVOKE" };
            run_sql(
                state,
                &request.connection_id,
                &request.database,
                "",
                &format!(
                    "{verb} {privilege} ON {scope} {} '{}'@'{}'",
                    if grant { "TO" } else { "FROM" },
                    name.replace('\'', "''"),
                    host.replace('\'', "''")
                ),
            )
            .await
        }
        Dialect::Postgres => {
            let name = request.name.trim();
            if name.is_empty() {
                return Err(AppError::validation("User name is required."));
            }
            let role = query::quote_ident(profile.dialect, name);
            let scope = match request.table.as_deref().filter(|table| !table.trim().is_empty()) {
                Some(table) => format!(
                    "TABLE {}.{}",
                    query::quote_ident(
                        profile.dialect,
                        request.schema.as_deref().unwrap_or("public")
                    ),
                    query::quote_ident(profile.dialect, table)
                ),
                None => format!(
                    "DATABASE {}",
                    query::quote_ident(profile.dialect, &request.database)
                ),
            };
            let verb = if grant { "GRANT" } else { "REVOKE" };
            run_sql(
                state,
                &request.connection_id,
                &request.database,
                request.schema.as_deref().unwrap_or("public"),
                &format!(
                    "{verb} {privilege} ON {scope} {} {role}",
                    if grant { "TO" } else { "FROM" }
                ),
            )
            .await
        }
        Dialect::Mongodb => Err(AppError::unsupported(
            "User management is available for SQL connections only.",
        )),
    }
}

#[tauri::command]
pub async fn list_db_users(
    state: State<'_, AppState>,
    connection_id: String,
) -> AppResult<Vec<DbUser>> {
    list(&state, &connection_id).await
}

#[tauri::command]
pub async fn create_db_user(
    state: State<'_, AppState>,
    request: CreateDbUserRequest,
) -> AppResult<()> {
    create(&state, &request).await
}

#[tauri::command]
pub async fn drop_db_user(
    state: State<'_, AppState>,
    request: DropDbUserRequest,
) -> AppResult<()> {
    drop_user(&state, &request).await
}

#[tauri::command]
pub async fn list_grants(
    state: State<'_, AppState>,
    request: GrantsRequest,
) -> AppResult<Vec<GrantEntry>> {
    grants(&state, &request).await
}

#[tauri::command]
pub async fn grant_privilege(
    state: State<'_, AppState>,
    request: PrivilegeRequest,
) -> AppResult<()> {
    set_privilege(&state, &request, true).await
}

#[tauri::command]
pub async fn revoke_privilege(
    state: State<'_, AppState>,
    request: PrivilegeRequest,
) -> AppResult<()> {
    set_privilege(&state, &request, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privilege_allowlist_is_case_insensitive() {
        assert_eq!(valid_privilege("select").unwrap(), "SELECT");
        assert_eq!(valid_privilege("all privileges").unwrap(), "ALL");
        assert_eq!(
            valid_privilege("GRANT OPTION").unwrap_err().code,
            "validation"
        );
    }

    #[test]
    fn mysql_account_rejects_quotes() {
        assert_eq!(mysql_account("a'b", None).unwrap_err().code, "validation");
        assert_eq!(
            mysql_account("alice", Some("10.0.0.%")).unwrap(),
            ("alice".to_string(), "10.0.0.%".to_string())
        );
    }
}
