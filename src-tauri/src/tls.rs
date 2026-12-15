//! TLS certificate files for a connection profile.
//!
//! Only paths are stored in `connections.json`; the files themselves are read
//! here so an unreadable path or an unencrypted-key mistake becomes one clear
//! `validation` error instead of a driver message.

use crate::error::{AppError, AppResult};
use crate::types::{ConnectionProfile, Dialect, SslFiles, SslMode};

fn read(path: &str, label: &str) -> AppResult<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(format!("{label} path is empty.")));
    }
    let text = std::fs::read_to_string(trimmed).map_err(|err| {
        AppError::validation(format!("{label} file {trimmed} cannot be read: {err}"))
    })?;
    if text.trim().is_empty() {
        return Err(AppError::validation(format!(
            "{label} file {trimmed} is empty."
        )));
    }
    Ok(text)
}

fn is_certificate(text: &str) -> bool {
    text.contains("-----BEGIN CERTIFICATE-----")
}

fn is_private_key(text: &str) -> bool {
    text.contains("-----BEGIN PRIVATE KEY-----")
        || text.contains("-----BEGIN RSA PRIVATE KEY-----")
        || text.contains("-----BEGIN EC PRIVATE KEY-----")
}

fn is_encrypted_key(text: &str) -> bool {
    text.contains("-----BEGIN ENCRYPTED PRIVATE KEY-----")
        || text
            .lines()
            .any(|line| line.trim().eq_ignore_ascii_case("Proc-Type: 4,ENCRYPTED"))
}

/// Validate the paths in `profile.ssl_files`. Called before saving, before a
/// connection test and before a pool is built, so every entry point refuses the
/// same problems with the same message.
pub fn validate(profile: &ConnectionProfile) -> AppResult<()> {
    let Some(files) = profile.ssl_files.as_ref() else {
        return Ok(());
    };
    if files.is_empty() {
        return Ok(());
    }
    if profile.dialect == Dialect::Mongodb {
        return Err(AppError::validation(
            "TLS certificate files are not supported for MongoDB connections.",
        ));
    }
    if profile.ssl == SslMode::Disable {
        return Err(AppError::validation(
            "TLS is disabled; remove the certificate files or choose a TLS mode.",
        ));
    }
    match (&files.client_cert_path, &files.client_key_path) {
        (Some(_), None) | (None, Some(_)) => {
            return Err(AppError::validation(
                "A client certificate and its key must be supplied together.",
            ));
        }
        _ => {}
    }
    if let Some(path) = files.ca_path.as_deref().filter(|p| !p.trim().is_empty()) {
        let text = read(path, "CA certificate")?;
        if !is_certificate(&text) {
            return Err(AppError::validation(format!(
                "CA file {path} does not contain a PEM certificate."
            )));
        }
    }
    if let Some(path) = files
        .client_cert_path
        .as_deref()
        .filter(|p| !p.trim().is_empty())
    {
        let text = read(path, "Client certificate")?;
        if !is_certificate(&text) {
            return Err(AppError::validation(format!(
                "Client certificate {path} does not contain a PEM certificate."
            )));
        }
    }
    if let Some(path) = files
        .client_key_path
        .as_deref()
        .filter(|p| !p.trim().is_empty())
    {
        let text = read(path, "Client key")?;
        if is_encrypted_key(&text) {
            return Err(AppError::validation(format!(
                "Client key {path} is encrypted; convert it with \
                 `openssl pkcs8 -topk8 -nocrypt -in key.pem -out key-unencrypted.pem`."
            )));
        }
        if !is_private_key(&text) {
            return Err(AppError::validation(format!(
                "Client key {path} does not contain an unencrypted PEM private key."
            )));
        }
    }
    Ok(())
}

/// Read the configured files again for the driver. Validation has already run.
pub fn files(profile: &ConnectionProfile) -> Option<SslFiles> {
    profile.ssl_files.clone().filter(|files| !files.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{Dialect, SslMode};
    use std::path::Path;

    fn write(dir: &Path, name: &str, body: &str) -> String {
        let path = dir.join(name);
        std::fs::write(&path, body).expect("write");
        path.to_string_lossy().to_string()
    }

    fn profile(files: SslFiles, mode: SslMode) -> ConnectionProfile {
        ConnectionProfile {
            id: "id".to_string(),
            name: "name".to_string(),
            dialect: Dialect::Postgres,
            host: "127.0.0.1".to_string(),
            port: 5432,
            username: "user".to_string(),
            database: None,
            ssl: mode,
            ssl_files: Some(files),
            color: None,
            read_only: false,
            created_at: String::new(),
            connection_string: None,
            ssh: None,
        }
    }

    const CERT: &str = "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n";
    const KEY: &str = "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n";

    #[test]
    fn accepts_a_matching_certificate_and_key() {
        let dir = std::env::temp_dir().join(format!("keizq-tls-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dir");
        let files = SslFiles {
            ca_path: Some(write(&dir, "ca.pem", CERT)),
            client_cert_path: Some(write(&dir, "cert.pem", CERT)),
            client_key_path: Some(write(&dir, "key.pem", KEY)),
        };
        assert!(validate(&profile(files, SslMode::VerifyCa)).is_ok());
    }

    #[test]
    fn refuses_a_missing_path() {
        let dir = std::env::temp_dir().join(format!("keizq-tls-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dir");
        let files = SslFiles {
            ca_path: Some(dir.join("nope.pem").to_string_lossy().to_string()),
            client_cert_path: None,
            client_key_path: None,
        };
        let err = validate(&profile(files, SslMode::VerifyCa)).unwrap_err();
        assert_eq!(err.code, "validation");
        assert!(err.message.contains("cannot be read"));
    }

    #[test]
    fn refuses_an_encrypted_key() {
        let dir = std::env::temp_dir().join(format!("keizq-tls-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dir");
        let files = SslFiles {
            ca_path: None,
            client_cert_path: Some(write(&dir, "cert.pem", CERT)),
            client_key_path: Some(write(
                &dir,
                "key.pem",
                "-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----\n",
            )),
        };
        let err = validate(&profile(files, SslMode::VerifyFull)).unwrap_err();
        assert!(err.message.contains("pkcs8"));
    }

    #[test]
    fn refuses_a_certificate_without_its_key() {
        let dir = std::env::temp_dir().join(format!("keizq-tls-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dir");
        let files = SslFiles {
            ca_path: None,
            client_cert_path: Some(write(&dir, "cert.pem", CERT)),
            client_key_path: None,
        };
        let err = validate(&profile(files, SslMode::VerifyCa)).unwrap_err();
        assert!(err.message.contains("together"));
    }

    #[test]
    fn refuses_files_when_tls_is_disabled() {
        let files = SslFiles {
            ca_path: Some("/tmp/ca.pem".to_string()),
            client_cert_path: None,
            client_key_path: None,
        };
        let err = validate(&profile(files, SslMode::Disable)).unwrap_err();
        assert!(err.message.contains("disabled"));
    }

    #[test]
    fn refuses_files_for_mongodb() {
        let mut profile = profile(
            SslFiles {
                ca_path: Some("/tmp/ca.pem".to_string()),
                client_cert_path: None,
                client_key_path: None,
            },
            SslMode::Require,
        );
        profile.dialect = Dialect::Mongodb;
        let err = validate(&profile).unwrap_err();
        assert!(err.message.contains("MongoDB"));
    }
}
