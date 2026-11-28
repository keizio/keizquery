use std::time::{Duration, Instant};

use sqlx::mysql::{MySqlConnectOptions, MySqlPool, MySqlPoolOptions, MySqlSslMode};
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgSslMode};
use sqlx::{ConnectOptions, Row};

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::types::{ConnectionInfo, ConnectionProfile, Dialect, SslMode};

const IDLE_TTL: Duration = Duration::from_secs(600);

#[derive(Clone)]
pub enum PoolKind {
    MySql(MySqlPool),
    Pg(PgPool),
    Mongo(mongodb::Client),
}

pub struct PoolEntry {
    pub kind: PoolKind,
    pub last_used: Instant,
}

pub fn profile(state: &AppState, id: &str) -> AppResult<ConnectionProfile> {
    state
        .profiles
        .get(id)
        .ok_or_else(|| AppError::not_found(format!("Connection {id} not found.")))
}

pub async fn pool_for(state: &AppState, id: &str) -> AppResult<PoolKind> {
    {
        let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = pools.get_mut(id) {
            if entry.last_used.elapsed() < IDLE_TTL {
                entry.last_used = Instant::now();
                return Ok(entry.kind.clone());
            }
            pools.remove(id);
        }
    }

    let profile = profile(state, id)?;
    let password = crate::profiles::password_async(id).await;
    let kind = build_pool(&profile, password.as_deref()).await?;
    let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
    pools.insert(
        id.to_string(),
        PoolEntry {
            kind: kind.clone(),
            last_used: Instant::now(),
        },
    );
    Ok(kind)
}

pub async fn drop_pool(state: &AppState, id: &str) {
    let entry = {
        let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
        pools.remove(id)
    };
    if let Some(entry) = entry {
        match entry.kind {
            PoolKind::MySql(pool) => pool.close().await,
            PoolKind::Pg(pool) => pool.close().await,
            PoolKind::Mongo(_) => {}
        }
    }
}

fn mysql_ssl(mode: SslMode) -> MySqlSslMode {
    match mode {
        SslMode::Disable => MySqlSslMode::Disabled,
        SslMode::Prefer => MySqlSslMode::Preferred,
        SslMode::Require => MySqlSslMode::Required,
    }
}

fn pg_ssl(mode: SslMode) -> PgSslMode {
    match mode {
        SslMode::Disable => PgSslMode::Disable,
        SslMode::Prefer => PgSslMode::Prefer,
        SslMode::Require => PgSslMode::Require,
    }
}

pub fn mongo_uri(profile: &ConnectionProfile, password: Option<&str>) -> String {
    let mut auth = String::new();
    if !profile.username.is_empty() {
        auth.push_str(&urlencoding::encode(&profile.username));
        if let Some(pw) = password {
            if !pw.is_empty() {
                auth.push(':');
                auth.push_str(&urlencoding::encode(pw));
            }
        }
        auth.push('@');
    }
    let db = profile.database.clone().unwrap_or_default();
    let auth_source = if db.is_empty() { "admin" } else { db.as_str() };
    let mut uri = format!("mongodb://{auth}{}:{}", profile.host, profile.port);
    if !db.is_empty() {
        uri.push('/');
        uri.push_str(&urlencoding::encode(&db));
    }
    uri.push_str(&format!(
        "?authSource={}&appName=keizquery&serverSelectionTimeoutMS=8000",
        urlencoding::encode(auth_source)
    ));
    uri
}

pub async fn build_pool(
    profile: &ConnectionProfile,
    password: Option<&str>,
) -> AppResult<PoolKind> {
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            let mut opts = MySqlConnectOptions::new()
                .host(&profile.host)
                .port(profile.port)
                .username(&profile.username)
                .ssl_mode(mysql_ssl(profile.ssl));
            if let Some(pw) = password {
                opts = opts.password(pw);
            }
            if let Some(db) = &profile.database {
                opts = opts.database(db);
            }
            opts = opts.disable_statement_logging();
            let pool = MySqlPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(10))
                .connect_with(opts)
                .await?;
            Ok(PoolKind::MySql(pool))
        }
        Dialect::Postgres => {
            let db = profile
                .database
                .clone()
                .unwrap_or_else(|| "postgres".to_string());
            let mut opts = PgConnectOptions::new()
                .host(&profile.host)
                .port(profile.port)
                .username(&profile.username)
                .database(&db)
                .ssl_mode(pg_ssl(profile.ssl));
            if let Some(pw) = password {
                opts = opts.password(pw);
            }
            opts = opts.disable_statement_logging();
            let pool = PgPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(10))
                .connect_with(opts)
                .await?;
            Ok(PoolKind::Pg(pool))
        }
        Dialect::Mongodb => {
            let client = mongodb::Client::with_uri_str(mongo_uri(profile, password)).await?;
            Ok(PoolKind::Mongo(client))
        }
    }
}

pub async fn server_version(kind: &PoolKind) -> AppResult<String> {
    match kind {
        PoolKind::MySql(pool) => {
            let v: String = sqlx::query_scalar("SELECT VERSION()").fetch_one(pool).await?;
            Ok(v)
        }
        PoolKind::Pg(pool) => {
            let v: String = sqlx::query_scalar("SHOW server_version").fetch_one(pool).await?;
            Ok(v)
        }
        PoolKind::Mongo(client) => {
            let doc = client
                .database("admin")
                .run_command(mongodb::bson::doc! { "buildInfo": 1 })
                .await?;
            let version = doc
                .get_str("version")
                .map(|s| s.to_string())
                .unwrap_or_else(|_| "unknown".to_string());
            Ok(format!("MongoDB {version}"))
        }
    }
}

pub async fn list_databases(kind: &PoolKind) -> AppResult<Vec<String>> {
    match kind {
        PoolKind::MySql(pool) => {
            let rows = sqlx::query(
                "SELECT CAST(schema_name AS CHAR) AS name \
                 FROM information_schema.schemata ORDER BY schema_name",
            )
            .fetch_all(pool)
            .await?;
            Ok(rows
                .iter()
                .filter_map(|r| r.try_get::<String, _>(0).ok())
                .collect())
        }
        PoolKind::Pg(pool) => {
            let rows = sqlx::query(
                "SELECT schema_name FROM information_schema.schemata \
                 WHERE schema_name <> 'information_schema' \
                   AND schema_name NOT LIKE 'pg\\_%' \
                 ORDER BY schema_name",
            )
            .fetch_all(pool)
            .await?;
            Ok(rows
                .iter()
                .filter_map(|r| r.try_get::<String, _>(0).ok())
                .collect())
        }
        PoolKind::Mongo(client) => {
            let mut names = client.list_database_names().await?;
            names.sort();
            Ok(names)
        }
    }
}

pub async fn describe(kind: &PoolKind, dial: Dialect) -> AppResult<ConnectionInfo> {
    let started = Instant::now();
    let version = server_version(kind).await?;
    let databases = list_databases(kind).await?;
    Ok(ConnectionInfo {
        server_version: version,
        databases,
        namespace_label: if dial == Dialect::Postgres {
            "schema".to_string()
        } else {
            "database".to_string()
        },
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn connection_info(state: &AppState, id: &str) -> AppResult<ConnectionInfo> {
    let profile = profile(state, id)?;
    let kind = pool_for(state, id).await?;
    describe(&kind, profile.dialect).await
}

pub async fn test_profile(
    profile: &ConnectionProfile,
    password: Option<&str>,
) -> AppResult<ConnectionInfo> {
    let kind = build_pool(profile, password).await?;
    let info = describe(&kind, profile.dialect).await?;
    match kind {
        PoolKind::MySql(pool) => pool.close().await,
        PoolKind::Pg(pool) => pool.close().await,
        PoolKind::Mongo(_) => {}
    }
    Ok(info)
}
