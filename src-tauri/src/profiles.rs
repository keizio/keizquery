use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::error::{AppError, AppResult};
use crate::types::{ConnectionProfile, Dialect};

const SERVICE: &str = "com.keiz.query";

pub struct ProfileStore {
    path: PathBuf,
    items: Mutex<Vec<ConnectionProfile>>,
}

impl ProfileStore {
    pub fn load(data_dir: &Path) -> AppResult<Self> {
        fs::create_dir_all(data_dir)?;
        let path = data_dir.join("connections.json");
        let items = if path.exists() {
            let raw = fs::read_to_string(&path)?;
            if raw.trim().is_empty() {
                Vec::new()
            } else {
                serde_json::from_str::<Vec<ConnectionProfile>>(&raw).unwrap_or_default()
            }
        } else {
            Vec::new()
        };
        Ok(Self {
            path,
            items: Mutex::new(items),
        })
    }

    fn persist(&self, items: &[ConnectionProfile]) -> AppResult<()> {
        let json = serde_json::to_string_pretty(items)
            .map_err(|e| AppError::new("internal", e.to_string()))?;
        let tmp = self.path.with_extension("json.tmp");
        fs::write(&tmp, json)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    pub fn list(&self) -> Vec<ConnectionProfile> {
        self.items
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn get(&self, id: &str) -> Option<ConnectionProfile> {
        self.items
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|p| p.id == id)
            .cloned()
    }

    pub fn upsert(
        &self,
        mut profile: ConnectionProfile,
        password: Option<&str>,
    ) -> AppResult<ConnectionProfile> {
        if profile.name.trim().is_empty() {
            return Err(AppError::validation("Connection name is required."));
        }
        if let Some(uri) = &profile.connection_string {
            if crate::connstr::has_password(uri) {
                return Err(AppError::validation(
                    "A connection string is stored without its password.",
                ));
            }
        }
        if profile.host.trim().is_empty() {
            return Err(AppError::validation("Host is required."));
        }
        if profile.username.trim().is_empty() && profile.dialect.is_sql() {
            return Err(AppError::validation("Username is required."));
        }
        if profile.port == 0 {
            profile.port = profile.dialect.default_port();
        }
        if profile.ssh.as_ref().is_some_and(|ssh| ssh.enabled) && crate::connstr::is_srv(&profile) {
            return Err(crate::error::AppError::validation(
                "A mongodb+srv:// connection cannot use an SSH tunnel; use mongodb:// with the host and port.",
            ));
        }
        crate::tls::validate(&profile)?;
        if profile.created_at.is_empty() {
            profile.created_at = chrono::Utc::now().to_rfc3339();
        }

        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let exists = items.iter().any(|p| p.id == profile.id);
        if exists {
            let pos = items.iter().position(|p| p.id == profile.id).unwrap();
            items[pos] = profile.clone();
        } else {
            items.push(profile.clone());
        }
        self.persist(&items)?;
        drop(items);

        if let Some(pw) = password {
            if !pw.is_empty() {
                set_password(&profile.id, pw)?;
            }
        }
        Ok(profile)
    }

    pub fn rename_database(&self, id: &str, old: &str, new: &str) -> AppResult<bool> {
        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        let Some(profile) = items.iter_mut().find(|p| p.id == id) else {
            return Ok(false);
        };
        if profile.database.as_deref() != Some(old) {
            return Ok(false);
        }
        profile.database = Some(new.to_string());
        self.persist(&items)?;
        Ok(true)
    }

    pub fn remove(&self, id: &str) -> AppResult<()> {
        let mut items = self.items.lock().unwrap_or_else(|e| e.into_inner());
        items.retain(|p| p.id != id);
        self.persist(&items)?;
        drop(items);
        let _ = delete_password(id);
        let _ = delete_ssh_password(id);
        let _ = delete_ssh_passphrase(id);
        Ok(())
    }

    pub fn password(&self, id: &str) -> Option<String> {
        get_password(id).ok().flatten()
    }
}

fn entry(id: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, id).map_err(AppError::from)
}

pub fn set_password(id: &str, password: &str) -> AppResult<()> {
    entry(id)?.set_password(password)?;
    Ok(())
}

pub fn get_password(id: &str) -> AppResult<Option<String>> {
    match entry(id)?.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(AppError::from(err)),
    }
}

/// Read a saved secret on a worker thread so a locked Keychain cannot freeze
/// the command. macOS can ask the user to allow a rebuilt app while the read is
/// blocked; give that prompt time to appear instead of silently connecting
/// without the password (which fails MongoDB SCRAM with "no password supplied").
async fn read_secret(
    account: String,
    get: fn(&str) -> AppResult<Option<String>>,
) -> Option<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let _ = tx.send(get(&account).ok().flatten());
    });
    match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(value)) => value,
        _ => None,
    }
}

/// Reads a saved password without letting a locked system keychain freeze the
/// command.
pub async fn password_async(id: &str) -> Option<String> {
    read_secret(id.to_string(), get_password).await
}

pub fn delete_password(id: &str) -> AppResult<()> {
    match entry(id)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::from(err)),
    }
}

fn ssh_entry(id: &str, kind: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, &format!("{id}:{kind}")).map_err(AppError::from)
}

pub fn set_ssh_password(id: &str, password: &str) -> AppResult<()> {
    ssh_entry(id, "ssh")?.set_password(password)?;
    Ok(())
}

pub fn get_ssh_password(id: &str) -> AppResult<Option<String>> {
    match ssh_entry(id, "ssh")?.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(AppError::from(err)),
    }
}

pub fn delete_ssh_password(id: &str) -> AppResult<()> {
    match ssh_entry(id, "ssh")?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::from(err)),
    }
}

pub fn set_ssh_passphrase(id: &str, passphrase: &str) -> AppResult<()> {
    ssh_entry(id, "ssh-key")?.set_password(passphrase)?;
    Ok(())
}

pub fn get_ssh_passphrase(id: &str) -> AppResult<Option<String>> {
    match ssh_entry(id, "ssh-key")?.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(AppError::from(err)),
    }
}

pub fn delete_ssh_passphrase(id: &str) -> AppResult<()> {
    match ssh_entry(id, "ssh-key")?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::from(err)),
    }
}

/// Read a saved SSH secret without letting a Keychain access prompt block the
/// command.
pub async fn ssh_password_async(id: &str) -> Option<String> {
    read_secret(format!("{id}:ssh"), get_ssh_password).await
}

pub async fn ssh_passphrase_async(id: &str) -> Option<String> {
    read_secret(format!("{id}:ssh-key"), get_ssh_passphrase).await
}

pub fn new_profile(input: crate::types::ConnectionInput) -> ConnectionProfile {
    ConnectionProfile {
        id: input.id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: input.name.trim().to_string(),
        dialect: input.dialect,
        host: input.host.trim().to_string(),
        port: if input.port == 0 {
            input.dialect.default_port()
        } else {
            input.port
        },
        username: input.username,
        database: input.database.filter(|d| !d.trim().is_empty()),
        ssl: input.ssl.unwrap_or_default(),
        ssl_files: input.ssl_files.filter(|files| !files.is_empty()),
        color: input.color,
        read_only: input.read_only.unwrap_or(false),
        connection_string: input.connection_string.filter(|uri| !uri.trim().is_empty()),
        ssh: input.ssh,
        created_at: String::new(),
    }
}

pub fn is_read_only(profile: &ConnectionProfile) -> bool {
    profile.read_only
}

pub fn default_port(dialect: Dialect) -> u16 {
    dialect.default_port()
}
