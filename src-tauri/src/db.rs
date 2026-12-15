use std::str::FromStr;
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

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub struct PoolKey {
    pub connection_id: String,
    pub database: String,
}

pub struct PoolEntry {
    pub kind: PoolKind,
    pub last_used: Instant,
}

fn database_key(profile: &ConnectionProfile, database: Option<&str>) -> String {
    match profile.dialect {
        Dialect::Postgres => database
            .filter(|value| !value.trim().is_empty())
            .map(str::to_string)
            .or_else(|| profile.database.clone())
            .unwrap_or_else(|| "postgres".to_string()),
        _ => String::new(),
    }
}

async fn prune_expired(state: &AppState) {
    let entries = {
        let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<PoolKey> = pools
            .iter()
            .filter(|(_, entry)| entry.last_used.elapsed() >= IDLE_TTL)
            .map(|(key, _)| key.clone())
            .collect();
        keys.into_iter()
            .filter_map(|key| pools.remove(&key))
            .collect::<Vec<_>>()
    };
    for entry in entries {
        close_entry(entry).await;
    }
}

async fn close_entry(entry: PoolEntry) {
    match entry.kind {
        PoolKind::MySql(pool) => pool.close().await,
        PoolKind::Pg(pool) => pool.close().await,
        PoolKind::Mongo(_) => {}
    }
}

pub fn profile(state: &AppState, id: &str) -> AppResult<ConnectionProfile> {
    state
        .profiles
        .get(id)
        .ok_or_else(|| AppError::not_found(format!("Connection {id} not found.")))
}

pub async fn pool_for(
    state: &AppState,
    id: &str,
    database: Option<&str>,
) -> AppResult<PoolKind> {
    prune_expired(state).await;
    let profile = profile(state, id)?;
    let database = database_key(&profile, database);
    let key = PoolKey {
        connection_id: id.to_string(),
        database: database.clone(),
    };
    {
        let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = pools.get_mut(&key) {
            entry.last_used = Instant::now();
            return Ok(entry.kind.clone());
        }
    }

    let password = crate::profiles::password_async(id).await;
    let (host, port) = endpoint_for(state, &profile).await?;
    let database_arg = if database.is_empty() {
        None
    } else {
        Some(database.as_str())
    };
    let kind =
        build_pool_at(&profile, password.as_deref(), &host, port, database_arg).await?;
    let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
    pools.insert(
        key,
        PoolEntry {
            kind: kind.clone(),
            last_used: Instant::now(),
        },
    );
    Ok(kind)
}

pub async fn close_pool(state: &AppState, id: &str, database: &str) {
    let key = PoolKey {
        connection_id: id.to_string(),
        database: database.to_string(),
    };
    let entry = {
        let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
        pools.remove(&key)
    };
    if let Some(entry) = entry {
        close_entry(entry).await;
    }
}

/// Resolve where the driver should connect. With SSH enabled this is the local
/// forwarding listener; otherwise it is the configured server.
pub async fn endpoint_for(
    state: &AppState,
    profile: &ConnectionProfile,
) -> AppResult<(String, u16)> {
    if let Some(ssh) = profile.ssh.as_ref().filter(|config| config.enabled) {
        let port = crate::ssh::ensure_tunnel(state, profile).await?;
        let _ = ssh;
        Ok(("127.0.0.1".to_string(), port))
    } else {
        Ok((profile.host.clone(), profile.port))
    }
}

pub async fn drop_pool(state: &AppState, id: &str) {
    let entries = {
        let mut pools = state.pools.lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<PoolKey> = pools
            .keys()
            .filter(|key| key.connection_id == id)
            .cloned()
            .collect();
        keys.into_iter()
            .filter_map(|key| pools.remove(&key))
            .collect::<Vec<_>>()
    };
    for entry in entries {
        close_entry(entry).await;
    }
}

fn mysql_ssl(mode: SslMode) -> MySqlSslMode {
    match mode {
        SslMode::Disable => MySqlSslMode::Disabled,
        SslMode::Prefer => MySqlSslMode::Preferred,
        SslMode::Require => MySqlSslMode::Required,
        SslMode::VerifyCa => MySqlSslMode::VerifyCa,
        SslMode::VerifyFull => MySqlSslMode::VerifyIdentity,
    }
}

fn pg_ssl(mode: SslMode) -> PgSslMode {
    match mode {
        SslMode::Disable => PgSslMode::Disable,
        SslMode::Prefer => PgSslMode::Prefer,
        SslMode::Require => PgSslMode::Require,
        SslMode::VerifyCa => PgSslMode::VerifyCa,
        SslMode::VerifyFull => PgSslMode::VerifyFull,
    }
}

fn with_mysql_tls(
    mut opts: MySqlConnectOptions,
    profile: &ConnectionProfile,
) -> AppResult<MySqlConnectOptions> {
    crate::tls::validate(profile)?;
    if let Some(files) = crate::tls::files(profile) {
        if let Some(path) = files.ca_path.filter(|p| !p.trim().is_empty()) {
            opts = opts.ssl_ca(path);
        }
        if let Some(path) = files.client_cert_path.filter(|p| !p.trim().is_empty()) {
            opts = opts.ssl_client_cert(path);
        }
        if let Some(path) = files.client_key_path.filter(|p| !p.trim().is_empty()) {
            opts = opts.ssl_client_key(path);
        }
    }
    Ok(opts)
}

fn with_pg_tls(
    mut opts: PgConnectOptions,
    profile: &ConnectionProfile,
) -> AppResult<PgConnectOptions> {
    crate::tls::validate(profile)?;
    if let Some(files) = crate::tls::files(profile) {
        if let Some(path) = files.ca_path.filter(|p| !p.trim().is_empty()) {
            opts = opts.ssl_root_cert(path);
        }
        if let Some(path) = files.client_cert_path.filter(|p| !p.trim().is_empty()) {
            opts = opts.ssl_client_cert(path);
        }
        if let Some(path) = files.client_key_path.filter(|p| !p.trim().is_empty()) {
            opts = opts.ssl_client_key(path);
        }
    }
    Ok(opts)
}

pub fn mongo_uri(profile: &ConnectionProfile, password: Option<&str>) -> String {
    mongo_uri_at(profile, password, None)
}

fn rewrite_uri_endpoint(uri: &str, host: &str, port: u16) -> String {
    let Some(scheme_end) = uri.find("://") else {
        return uri.to_string();
    };
    let auth_start = scheme_end + 3;
    let auth_end = uri[auth_start..]
        .find(['/', '?', '#'])
        .map(|index| auth_start + index)
        .unwrap_or(uri.len());
    let authority = &uri[auth_start..auth_end];
    let userinfo = authority
        .rfind('@')
        .map(|at| &authority[..=at])
        .unwrap_or("");
    let host_text = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    format!(
        "{}{}{}:{}{}",
        &uri[..auth_start],
        userinfo,
        host_text,
        port,
        &uri[auth_end..]
    )
}

fn mongo_uri_at(
    profile: &ConnectionProfile,
    password: Option<&str>,
    endpoint: Option<(&str, u16)>,
) -> String {
    if let Some(uri) = profile
        .connection_string
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        let mut uri = crate::connstr::with_password(uri, &profile.username, password.unwrap_or(""));
        if let Some((host, port)) = endpoint {
            uri = rewrite_uri_endpoint(&uri, host, port);
        }
        if !uri_has_param(&uri, "appName") {
            uri = append_uri_param(&uri, "appName=keizquery");
        }
        if !uri_has_param(&uri, "serverSelectionTimeoutMS") {
            uri = append_uri_param(&uri, "serverSelectionTimeoutMS=8000");
        }
        return uri;
    }
    let (host, port) = endpoint.unwrap_or((&profile.host, profile.port));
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
    let host_text = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let mut uri = format!("mongodb://{auth}{host_text}:{port}");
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

fn uri_has_param(uri: &str, key: &str) -> bool {
    let Some((_, query)) = uri.split_once('?') else {
        return false;
    };
    let query = query.split('#').next().unwrap_or("");
    query
        .split('&')
        .filter_map(|pair| pair.split_once('=').map(|(name, _)| name))
        .any(|found| found.eq_ignore_ascii_case(key))
}

fn append_uri_param(uri: &str, param: &str) -> String {
    let separator = if uri.contains('?') { '&' } else { '?' };
    format!("{uri}{separator}{param}")
}

fn mongo_auth<'a>(
    profile: &ConnectionProfile,
    password: Option<&'a str>,
) -> AppResult<Option<&'a str>> {
    if profile.username.trim().is_empty() {
        return Ok(None);
    }
    if password.is_some_and(|value| !value.is_empty()) {
        return Ok(password);
    }
    if profile
        .connection_string
        .as_deref()
        .is_some_and(crate::connstr::has_password)
    {
        return Ok(None);
    }
    Err(AppError::validation(
        "MongoDB needs the password for this user. Unlock the Keychain and allow access, or edit the connection and enter the password.",
    ))
}

/// Keep a direct SRV connection's URI untouched: the profile port is only the
/// parsed default. A tunnel endpoint cannot be expressed in an SRV URI, so it is
/// refused instead of silently connecting around the tunnel.
fn mongo_endpoint<'a>(
    profile: &ConnectionProfile,
    host: &'a str,
    port: u16,
) -> AppResult<Option<(&'a str, u16)>> {
    if !crate::connstr::is_srv(profile) {
        return Ok(Some((host, port)));
    }
    if host == profile.host && port == profile.port {
        return Ok(None);
    }
    Err(AppError::validation(
        "A mongodb+srv:// connection cannot use an SSH tunnel; use mongodb:// with the host and port.",
    ))
}

pub async fn build_pool(
    profile: &ConnectionProfile,
    password: Option<&str>,
) -> AppResult<PoolKind> {
    build_pool_at(profile, password, &profile.host, profile.port, None).await
}

pub async fn build_pool_at(
    profile: &ConnectionProfile,
    password: Option<&str>,
    host: &str,
    port: u16,
    database: Option<&str>,
) -> AppResult<PoolKind> {
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            let mut opts = match profile.connection_string.as_deref() {
                Some(uri) if !uri.trim().is_empty() => MySqlConnectOptions::from_str(uri)
                    .map_err(|err| {
                        AppError::validation(format!(
                            "Invalid MySQL/MariaDB connection string: {err}"
                        ))
                    })?,
                _ => MySqlConnectOptions::new()
                    .host(host)
                    .port(port)
                    .username(&profile.username)
                    .ssl_mode(mysql_ssl(profile.ssl)),
            };
            opts = opts.host(host).port(port);
            if let Some(pw) = password {
                opts = opts.password(pw);
            }
            if let Some(db) = &profile.database {
                opts = opts.database(db);
            }
            opts = with_mysql_tls(opts, profile)?;
            opts = opts.disable_statement_logging();
            let pool = MySqlPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(10))
                .connect_with(opts)
                .await?;
            Ok(PoolKind::MySql(pool))
        }
        Dialect::Postgres => {
            let mut opts = match profile.connection_string.as_deref() {
                Some(uri) if !uri.trim().is_empty() => PgConnectOptions::from_str(uri)
                    .map_err(|err| {
                        AppError::validation(format!("Invalid PostgreSQL connection string: {err}"))
                    })?,
                _ => PgConnectOptions::new()
                    .host(host)
                    .port(port)
                    .username(&profile.username)
                    .database(
                        database
                            .or(profile.database.as_deref())
                            .unwrap_or("postgres"),
                    )
                    .ssl_mode(pg_ssl(profile.ssl)),
            };
            opts = opts.host(host).port(port);
            if let Some(pw) = password {
                opts = opts.password(pw);
            }
            if let Some(db) = database.or(profile.database.as_deref()) {
                opts = opts.database(db);
            } else if profile.connection_string.is_none() {
                opts = opts.database("postgres");
            }
            opts = with_pg_tls(opts, profile)?;
            opts = opts.disable_statement_logging();
            let pool = PgPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(10))
                .connect_with(opts)
                .await?;
            Ok(PoolKind::Pg(pool))
        }
        Dialect::Mongodb => {
            let password = mongo_auth(profile, password)?;
            let endpoint = mongo_endpoint(profile, host, port)?;
            let client =
                mongodb::Client::with_uri_str(mongo_uri_at(profile, password, endpoint)).await?;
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
                "SELECT datname FROM pg_catalog.pg_database \
                 WHERE datallowconn AND NOT datistemplate \
                   AND has_database_privilege(datname, 'CONNECT') \
                 ORDER BY datname",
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

pub async fn list_schemas(
    state: &AppState,
    id: &str,
    database: &str,
) -> AppResult<Vec<String>> {
    let profile = profile(state, id)?;
    if profile.dialect != Dialect::Postgres {
        return Ok(vec![]);
    }
    let kind = pool_for(state, id, Some(database)).await?;
    let PoolKind::Pg(pool) = kind else {
        return Err(AppError::unsupported("PostgreSQL pool expected."));
    };
    let rows = sqlx::query(
        "SELECT schema_name FROM information_schema.schemata \
         WHERE schema_name <> 'information_schema' \
           AND schema_name NOT LIKE 'pg\\_%' \
         ORDER BY schema_name",
    )
    .fetch_all(&pool)
    .await?;
    Ok(rows
        .iter()
        .filter_map(|r| r.try_get::<String, _>(0).ok())
        .collect())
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
    let kind = pool_for(state, id, None).await?;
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

#[cfg(test)]
mod live_connstr {
    use super::*;
    use crate::types::{ConnectionInput, Dialect};

    async fn check(uri: &str) {
        let input = ConnectionInput {
            id: None,
            name: "live-connstr".into(),
            dialect: Dialect::Mysql,
            host: String::new(),
            port: 0,
            username: String::new(),
            password: None,
            database: None,
            ssl: None,
            ssl_files: None,
            color: None,
            read_only: None,
            connection_string: Some(uri.into()),
            ssh: None,
            ssh_password: None,
            ssh_key_passphrase: None,
        };
        let (input, password) = crate::connstr::normalize_input(input).expect("normalize");
        let profile = crate::profiles::new_profile(input);
        let info = test_profile(&profile, password.as_deref())
            .await
            .unwrap_or_else(|err| panic!("{uri}: {err}"));
        assert!(!info.server_version.is_empty(), "{uri}");
    }

    #[tokio::test]
    #[ignore]
    async fn sql_and_mongo_connection_strings() {
        for uri in [
            "mysql://root:rootpw@127.0.0.1:13306/keizdb?ssl-mode=DISABLED",
            "mariadb://root:rootpw@127.0.0.1:13307/keizdb?ssl-mode=DISABLED",
            "postgres://postgres:rootpw@127.0.0.1:15432/keizdb?sslmode=disable",
            "mongodb://127.0.0.1:17017/keizdb",
        ] {
            check(uri).await;
        }
    }
}

#[cfg(test)]
mod mongo_uri_tests {
    use super::*;
    use crate::types::{ConnectionProfile, Dialect, SslMode};

    fn srv_profile() -> ConnectionProfile {
        ConnectionProfile {
            id: "srv".to_string(),
            name: "srv".to_string(),
            dialect: Dialect::Mongodb,
            host: "cluster0.example.net".to_string(),
            port: 27017,
            username: "alice".to_string(),
            database: Some("app".to_string()),
            ssl: SslMode::Prefer,
            ssl_files: None,
            color: None,
            read_only: false,
            created_at: String::new(),
            connection_string: Some(
                "mongodb+srv://alice@cluster0.example.net/app?retryWrites=true".to_string(),
            ),
            ssh: None,
        }
    }

    #[test]
    fn keeps_the_endpoint_for_non_srv_profiles() {
        let mut profile = srv_profile();
        profile.connection_string = Some("mongodb://alice@db.example.net/app".to_string());
        assert_eq!(
            mongo_endpoint(&profile, "127.0.0.1", 27018).unwrap(),
            Some(("127.0.0.1", 27018))
        );
    }

    #[test]
    fn leaves_a_direct_srv_uri_without_a_port() {
        let profile = srv_profile();
        assert_eq!(
            mongo_endpoint(&profile, &profile.host, profile.port).unwrap(),
            None
        );
        let uri = mongo_uri(&profile, Some("secret"));
        assert!(uri.starts_with("mongodb+srv://"));
        assert!(!uri.contains(":27017"));
    }

    #[test]
    fn refuses_an_srv_tunnel_endpoint() {
        let profile = srv_profile();
        let error = mongo_endpoint(&profile, "127.0.0.1", 27018).unwrap_err();
        assert_eq!(error.code, "validation");
        assert!(error.message.contains("SSH tunnel"));
    }

    #[test]
    fn refuses_a_missing_password_instead_of_scram_failure() {
        let profile = srv_profile();
        let error = mongo_auth(&profile, None).unwrap_err();
        assert_eq!(error.code, "validation");
        assert!(error.message.contains("Keychain"));
        assert_eq!(mongo_auth(&profile, Some("secret")).unwrap(), Some("secret"));

        let mut anonymous = srv_profile();
        anonymous.username.clear();
        assert_eq!(mongo_auth(&anonymous, None).unwrap(), None);

        let mut embedded = profile;
        embedded.connection_string =
            Some("mongodb+srv://alice:secret@cluster0.example.net/app".to_string());
        assert_eq!(mongo_auth(&embedded, None).unwrap(), None);
    }
}
