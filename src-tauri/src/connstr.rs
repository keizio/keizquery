//! Connection-string handling shared by the profile store and the pools.
//!
//! A URI is never stored with its password: the password is returned separately
//! for the keychain, and the profile keeps the URI with the userinfo password
//! removed. `mongodb+srv://` is passed through to the MongoDB driver, which
//! resolves the SRV/TXT records itself.

use crate::error::{AppError, AppResult};
use crate::types::{ConnectionInput, ConnectionProfile, Dialect, SslMode};

#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    pub dialect: Dialect,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: Option<String>,
    pub database: Option<String>,
    pub ssl: Option<SslMode>,
    /// Original URI with the password removed, all query parameters kept.
    pub sanitized: String,
}

fn validation(message: impl Into<String>) -> AppError {
    AppError::validation(message)
}

fn decode(value: &str) -> String {
    urlencoding::decode(value)
        .map(|value| value.into_owned())
        .unwrap_or_else(|_| value.to_string())
}

/// Split `user:password@host` into the sanitized URI and the decoded password.
fn strip_password(raw: &str) -> (String, Option<String>) {
    let Some(scheme_end) = raw.find("://") else {
        return (raw.to_string(), None);
    };
    let auth_start = scheme_end + 3;
    let auth_end = raw[auth_start..]
        .find(['/', '?', '#'])
        .map(|index| auth_start + index)
        .unwrap_or(raw.len());
    let authority = &raw[auth_start..auth_end];
    let Some(at) = authority.rfind('@') else {
        return (raw.to_string(), None);
    };
    let userinfo = &authority[..at];
    let Some(colon) = userinfo.find(':') else {
        return (raw.to_string(), None);
    };
    let user = &userinfo[..colon];
    let encoded_password = &userinfo[colon + 1..];
    let password = if encoded_password.is_empty() {
        None
    } else {
        Some(decode(encoded_password))
    };
    let sanitized = format!(
        "{}{}{}{}",
        &raw[..auth_start],
        user,
        &authority[at..],
        &raw[auth_end..]
    );
    (sanitized, password)
}

pub fn has_password(uri: &str) -> bool {
    strip_password(uri).1.is_some()
}

/// Put (or replace) a password in a sanitized URI. Used for the terminal's
/// `MONGODB_URI` and never persisted.
pub fn with_password(uri: &str, username: &str, password: &str) -> String {
    if password.is_empty() {
        return uri.to_string();
    }
    let Some(scheme_end) = uri.find("://") else {
        return uri.to_string();
    };
    let auth_start = scheme_end + 3;
    let auth_end = uri[auth_start..]
        .find(['/', '?', '#'])
        .map(|index| auth_start + index)
        .unwrap_or(uri.len());
    let authority = &uri[auth_start..auth_end];
    let (user, host) = match authority.rsplit_once('@') {
        Some((userinfo, host)) => (
            userinfo.split(':').next().unwrap_or("").to_string(),
            host.to_string(),
        ),
        None => (username.to_string(), authority.to_string()),
    };
    if user.is_empty() {
        return uri.to_string();
    }
    let auth = format!(
        "{}:{}@{}",
        urlencoding::encode(&user),
        urlencoding::encode(password),
        host
    );
    format!("{}{}{}", &uri[..auth_start], auth, &uri[auth_end..])
}

fn parse_port(raw: &str) -> AppResult<u16> {
    let port: u16 = raw
        .parse()
        .map_err(|_| validation(format!("Invalid port in the connection string: {raw}")))?;
    if port == 0 {
        return Err(validation("Port 0 is not a valid server port."));
    }
    Ok(port)
}

fn split_host_port(raw: &str, default_port: u16, srv: bool) -> AppResult<(String, u16)> {
    if raw.is_empty() {
        return Err(validation("Host is missing from the connection string."));
    }
    if raw.contains(',') {
        return Err(validation(
            "Multiple hosts are not supported; use a single host or a mongodb+srv URI.",
        ));
    }
    if let Some(rest) = raw.strip_prefix('[') {
        let (host, after) = rest
            .split_once(']')
            .ok_or_else(|| validation("Invalid IPv6 host in the connection string."))?;
        if host.is_empty() {
            return Err(validation("Host is missing from the connection string."));
        }
        let port = match after.strip_prefix(':') {
            Some(value) => {
                if srv {
                    return Err(validation(
                        "mongodb+srv:// connection strings do not take a port.",
                    ));
                }
                parse_port(value)?
            }
            None => default_port,
        };
        return Ok((host.to_string(), port));
    }
    if let Some((host, value)) = raw.rsplit_once(':') {
        if !host.is_empty()
            && !value.is_empty()
            && value.chars().all(|c| c.is_ascii_digit())
        {
            if srv {
                return Err(validation(
                    "mongodb+srv:// connection strings do not take a port.",
                ));
            }
            return Ok((host.to_string(), parse_port(value)?));
        }
    }
    Ok((raw.to_string(), default_port))
}

fn ssl_mode(value: &str) -> Option<SslMode> {
    match value.to_ascii_lowercase().as_str() {
        "disable" | "disabled" | "false" => Some(SslMode::Disable),
        "allow" | "prefer" | "preferred" => Some(SslMode::Prefer),
        "require" | "required" | "true" => Some(SslMode::Require),
        "verify-ca" | "verify_ca" => Some(SslMode::VerifyCa),
        "verify-full" | "verify_identity" | "verify-identity" => Some(SslMode::VerifyFull),
        _ => None,
    }
}

fn ssl_from_query(tail: &str, dialect: Dialect) -> Option<SslMode> {
    let query = tail.split_once('?')?.1.split('#').next().unwrap_or("");
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = decode(key).to_ascii_lowercase();
        let value = decode(value);
        match key.as_str() {
            "sslmode" | "ssl-mode" => {
                if let Some(mode) = ssl_mode(&value) {
                    return Some(mode);
                }
            }
            "tls" | "ssl" if dialect == Dialect::Mongodb => {
                if let Some(mode) = ssl_mode(&value) {
                    return Some(mode);
                }
            }
            _ => {}
        }
    }
    None
}

pub fn parse(raw: &str) -> AppResult<Parsed> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(validation("Paste a connection string."));
    }
    let (scheme, _) = trimmed.split_once("://").ok_or_else(|| {
        validation("A connection string must start with a scheme, for example postgres://user@host/db.")
    })?;
    let (dialect, srv) = match scheme.to_ascii_lowercase().as_str() {
        "mysql" => (Dialect::Mysql, false),
        "mariadb" => (Dialect::Mariadb, false),
        "postgres" | "postgresql" => (Dialect::Postgres, false),
        "mongodb" => (Dialect::Mongodb, false),
        "mongodb+srv" => (Dialect::Mongodb, true),
        other => {
            return Err(validation(format!(
                "Unsupported scheme '{other}'. Use mysql, mariadb, postgres, mongodb or mongodb+srv."
            )))
        }
    };

    let (sanitized, password) = strip_password(trimmed);
    let rest = &sanitized[scheme.len() + 3..];
    let (authority, tail) = match rest.find(['/', '?', '#']) {
        Some(index) => (&rest[..index], &rest[index..]),
        None => (rest, ""),
    };
    let (userinfo, hostport) = match authority.rsplit_once('@') {
        Some((userinfo, hostport)) => (Some(userinfo), hostport),
        None => (None, authority),
    };
    let username = userinfo
        .map(|userinfo| decode(userinfo.split(':').next().unwrap_or("")))
        .unwrap_or_default();
    let (host, port) = split_host_port(hostport, dialect.default_port(), srv)?;

    let database = tail.strip_prefix('/').and_then(|path| {
        let path = path.split(['?', '#']).next().unwrap_or("");
        if path.is_empty() {
            None
        } else {
            Some(decode(path))
        }
    });

    Ok(Parsed {
        dialect,
        host,
        port,
        username,
        password,
        database,
        ssl: ssl_from_query(tail, dialect),
        sanitized,
    })
}

/// Fill the separate profile fields from a URI and return the password that
/// belongs in the keychain. An explicit `password` is used only when the URI
/// does not contain one.
pub fn normalize_input(mut input: ConnectionInput) -> AppResult<(ConnectionInput, Option<String>)> {
    let explicit = input.password.take().filter(|value| !value.is_empty());
    let raw = input
        .connection_string
        .take()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let Some(raw) = raw else {
        return Ok((input, explicit));
    };
    let parsed = parse(&raw)?;
    input.dialect = parsed.dialect;
    input.host = parsed.host;
    input.port = parsed.port;
    input.username = parsed.username;
    input.connection_string = Some(parsed.sanitized);
    if parsed.database.is_some() {
        input.database = parsed.database;
    }
    if parsed.ssl.is_some() {
        input.ssl = parsed.ssl;
    }
    let password = parsed.password.or(explicit);
    Ok((input, password))
}

fn srv_uri(uri: &str) -> bool {
    uri.trim_start()
        .to_ascii_lowercase()
        .starts_with("mongodb+srv:")
}

/// True when the profile keeps a `mongodb+srv://` URI. That URI reaches the
/// driver unchanged; the profile port (27017 after parsing) is display-only and
/// must never be appended, or the driver rejects it.
pub fn is_srv(profile: &ConnectionProfile) -> bool {
    profile.dialect == Dialect::Mongodb
        && profile
            .connection_string
            .as_deref()
            .is_some_and(srv_uri)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(uri: &str) -> ConnectionInput {
        ConnectionInput {
            id: None,
            name: "test".into(),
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
        }
    }

    #[test]
    fn parses_postgres_uri_and_strips_password() {
        let parsed = parse("postgres://alice:p%40ss@db.example.com:5433/app?sslmode=require").unwrap();
        assert_eq!(parsed.dialect, Dialect::Postgres);
        assert_eq!(parsed.host, "db.example.com");
        assert_eq!(parsed.port, 5433);
        assert_eq!(parsed.username, "alice");
        assert_eq!(parsed.password.as_deref(), Some("p@ss"));
        assert_eq!(parsed.database.as_deref(), Some("app"));
        assert_eq!(parsed.ssl, Some(SslMode::Require));
        assert_eq!(
            parsed.sanitized,
            "postgres://alice@db.example.com:5433/app?sslmode=require"
        );
        assert!(!has_password(&parsed.sanitized));
    }

    #[test]
    fn parses_mysql_and_mariadb_defaults() {
        let mysql = parse("mysql://root@127.0.0.1/keizdb?ssl-mode=DISABLED").unwrap();
        assert_eq!(mysql.dialect, Dialect::Mysql);
        assert_eq!(mysql.port, 3306);
        assert_eq!(mysql.username, "root");
        assert_eq!(mysql.ssl, Some(SslMode::Disable));

        let maria = parse("mariadb://root:rootpw@127.0.0.1:13307/keizdb").unwrap();
        assert_eq!(maria.dialect, Dialect::Mariadb);
        assert_eq!(maria.port, 13307);
        assert_eq!(maria.password.as_deref(), Some("rootpw"));
    }

    #[test]
    fn parses_mongodb_srv_without_port() {
        let parsed = parse(
            "mongodb+srv://alice:secret@cluster0.example.net/app?retryWrites=true&w=majority",
        )
        .unwrap();
        assert_eq!(parsed.dialect, Dialect::Mongodb);
        assert_eq!(parsed.host, "cluster0.example.net");
        assert_eq!(parsed.port, 27017);
        assert_eq!(parsed.username, "alice");
        assert_eq!(parsed.password.as_deref(), Some("secret"));
        assert_eq!(parsed.database.as_deref(), Some("app"));
        assert_eq!(
            parsed.sanitized,
            "mongodb+srv://alice@cluster0.example.net/app?retryWrites=true&w=majority"
        );
    }

    #[test]
    fn parses_mongodb_tls_and_ipv6() {
        let tls = parse("mongodb://u:p@[::1]:27018/admin?tls=true").unwrap();
        assert_eq!(tls.host, "::1");
        assert_eq!(tls.port, 27018);
        assert_eq!(tls.ssl, Some(SslMode::Require));
        assert_eq!(tls.database.as_deref(), Some("admin"));
    }

    #[test]
    fn rejects_bad_schemes_hosts_and_srv_ports() {
        assert_eq!(parse("").unwrap_err().code, "validation");
        assert_eq!(parse("not a uri").unwrap_err().code, "validation");
        assert_eq!(parse("redis://host").unwrap_err().code, "validation");
        assert_eq!(parse("postgres://").unwrap_err().code, "validation");
        assert_eq!(
            parse("mongodb+srv://user@cluster.example.net:27017/db")
                .unwrap_err()
                .code,
            "validation"
        );
        assert_eq!(parse("mysql://host:0/db").unwrap_err().code, "validation");
        assert_eq!(
            parse("mongodb://user@host1,host2/db")
                .unwrap_err()
                .code,
            "validation"
        );
    }

    #[test]
    fn normalize_fills_profile_fields() {
        let (input, password) = normalize_input(input(
            "postgresql://bob:pw@pg.example.com:6432/keizdb?sslmode=prefer",
        ))
        .unwrap();
        assert_eq!(input.dialect, Dialect::Postgres);
        assert_eq!(input.host, "pg.example.com");
        assert_eq!(input.port, 6432);
        assert_eq!(input.username, "bob");
        assert_eq!(input.database.as_deref(), Some("keizdb"));
        assert_eq!(input.ssl, Some(SslMode::Prefer));
        assert_eq!(password.as_deref(), Some("pw"));
        let stored = input.connection_string.unwrap();
        assert!(!has_password(&stored));
        assert_eq!(
            stored,
            "postgresql://bob@pg.example.com:6432/keizdb?sslmode=prefer"
        );
    }

    #[test]
    fn explicit_password_is_kept_without_uri_password() {
        let mut raw = input("mysql://root@127.0.0.1/keizdb");
        raw.password = Some("typed".into());
        let (_, password) = normalize_input(raw).unwrap();
        assert_eq!(password.as_deref(), Some("typed"));
    }

    #[test]
    fn with_password_round_trips() {
        let uri = "mongodb+srv://alice@cluster0.example.net/app?retryWrites=true";
        let full = with_password(uri, "", "p@ss word");
        assert_eq!(
            full,
            "mongodb+srv://alice:p%40ss%20word@cluster0.example.net/app?retryWrites=true"
        );
        let parsed = parse(&full).unwrap();
        assert_eq!(parsed.password.as_deref(), Some("p@ss word"));
        assert_eq!(parsed.sanitized, uri);
    }

    #[test]
    fn verify_modes_are_not_collapsed_into_require() {
        assert_eq!(
            parse("postgres://u@h/db?sslmode=verify-ca").unwrap().ssl,
            Some(SslMode::VerifyCa)
        );
        assert_eq!(
            parse("postgres://u@h/db?sslmode=verify-full").unwrap().ssl,
            Some(SslMode::VerifyFull)
        );
        assert_eq!(
            parse("mysql://u@h/db?ssl-mode=VERIFY_CA").unwrap().ssl,
            Some(SslMode::VerifyCa)
        );
        assert_eq!(
            parse("mysql://u@h/db?ssl-mode=verify_identity").unwrap().ssl,
            Some(SslMode::VerifyFull)
        );
    }

    #[test]
    fn detects_srv_uris_case_insensitively() {
        assert!(srv_uri("mongodb+srv://u@cluster.example.net/db"));
        assert!(srv_uri("  MONGODB+SRV://u@cluster.example.net/db"));
        assert!(!srv_uri("mongodb://u@host:27017/db"));
        assert!(!srv_uri(""));
    }
}
