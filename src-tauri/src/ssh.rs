//! SSH jump-host tunnels.
//!
//! Each tunnelled profile gets a loopback listener. The database driver connects
//! to that listener as if it were the server; every accepted socket becomes an
//! SSH `direct-tcpip` channel to the real database host. Secrets never enter the
//! profile: the SSH password and the key passphrase are separate keychain
//! entries.

use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh::Disconnect;
use tokio::net::TcpListener;

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::types::{ConnectionProfile, SshAuth, SshHostKeyInfo};

pub struct TunnelEntry {
    pub local_port: u16,
    pub fingerprint: String,
    pub handle: Arc<Handle<TunnelHandler>>,
    pub join: tokio::task::JoinHandle<()>,
}

impl Drop for TunnelEntry {
    fn drop(&mut self) {
        self.join.abort();
    }
}

#[derive(Clone)]
pub struct TunnelHandler {
    expected: Option<String>,
    allow_unknown: bool,
    observed: Arc<StdMutex<Option<(String, String)>>>,
}

impl client::Handler for TunnelHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let key = server_public_key.public_key();
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let algorithm = key.algorithm().as_str().to_string();
        if let Ok(mut slot) = self.observed.lock() {
            *slot = Some((fingerprint.clone(), algorithm));
        }
        Ok(match &self.expected {
            Some(expected) => expected == &fingerprint,
            None => self.allow_unknown,
        })
    }
}

fn client_config() -> Arc<client::Config> {
    Arc::new(client::Config {
        nodelay: true,
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        ..Default::default()
    })
}

fn ssh_error(context: &str, err: impl std::fmt::Display) -> AppError {
    AppError::new("db", format!("SSH {context} failed: {err}"))
}

fn validate(config: &crate::types::SshConfig) -> AppResult<()> {
    if config.host.trim().is_empty() {
        return Err(AppError::validation("SSH host is required."));
    }
    if config.username.trim().is_empty() {
        return Err(AppError::validation("SSH username is required."));
    }
    if config.port == 0 {
        return Err(AppError::validation("SSH port must be 1-65535."));
    }
    if matches!(config.auth, SshAuth::Key)
        && config
            .key_path
            .as_deref()
            .map(|path| path.trim().is_empty())
            .unwrap_or(true)
    {
        return Err(AppError::validation(
            "Choose a private key file for SSH key authentication.",
        ));
    }
    Ok(())
}

async fn connect_handler(
    profile: &ConnectionProfile,
    ssh_password: Option<&str>,
    passphrase: Option<&str>,
    expected: Option<String>,
    allow_unknown: bool,
    authenticate: bool,
) -> AppResult<(Handle<TunnelHandler>, String, String)> {
    let config = profile
        .ssh
        .as_ref()
        .ok_or_else(|| AppError::validation("SSH is not configured for this connection."))?;
    validate(config)?;
    if profile
        .connection_string
        .as_deref()
        .map(|uri| uri.to_ascii_lowercase().starts_with("mongodb+srv://"))
        .unwrap_or(false)
    {
        return Err(AppError::unsupported(
            "SSH tunneling is not supported with mongodb+srv:// connection strings.",
        ));
    }
    let observed = Arc::new(StdMutex::new(None));
    let handler = TunnelHandler {
        expected,
        allow_unknown,
        observed: observed.clone(),
    };
    let mut handle = client::connect(
        client_config(),
        (config.host.as_str(), config.port),
        handler,
    )
    .await
    .map_err(|err| ssh_error("connection", err))?;

    let (fingerprint, algorithm) = observed
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .ok_or_else(|| AppError::new("db", "SSH server did not present a host key."))?;

    if authenticate {
        let success = match config.auth {
            SshAuth::Password => {
                let password = ssh_password.ok_or_else(|| {
                    AppError::validation("SSH password is required for this connection.")
                })?;
                handle
                    .authenticate_password(config.username.clone(), password)
                    .await
                    .map_err(|err| ssh_error("authentication", err))?
                    .success()
            }
            SshAuth::Key => {
                let path = config
                    .key_path
                    .as_deref()
                    .ok_or_else(|| AppError::validation("SSH private key path is required."))?;
                let key = load_secret_key(path, passphrase)
                    .map_err(|err| ssh_error("key load", err))?;
                let hash = handle
                    .best_supported_rsa_hash()
                    .await
                    .map_err(|err| ssh_error("RSA negotiation", err))?
                    .flatten();
                handle
                    .authenticate_publickey(
                        config.username.clone(),
                        PrivateKeyWithHashAlg::new(Arc::new(key), hash),
                    )
                    .await
                    .map_err(|err| ssh_error("authentication", err))?
                    .success()
            }
        };
        if !success {
            let _ = handle
                .disconnect(Disconnect::ByApplication, "authentication failed", "")
                .await;
            return Err(AppError::new(
                "db",
                "SSH authentication failed. Check the username and secret.",
            ));
        }
    }

    Ok((handle, fingerprint, algorithm))
}

/// Probe the jump host's key without authenticating. The UI shows this to the
/// user before the fingerprint is pinned to the profile.
pub async fn probe_host_key(
    profile: &ConnectionProfile,
    ssh_password: Option<&str>,
    passphrase: Option<&str>,
) -> AppResult<SshHostKeyInfo> {
    let (handle, fingerprint, algorithm) =
        connect_handler(profile, ssh_password, passphrase, None, true, false).await?;
    let _ = handle
        .disconnect(Disconnect::ByApplication, "probe complete", "")
        .await;
    Ok(SshHostKeyInfo {
        fingerprint,
        algorithm,
    })
}

pub(crate) async fn open_tunnel(
    profile: &ConnectionProfile,
    ssh_password: Option<&str>,
    passphrase: Option<&str>,
) -> AppResult<TunnelEntry> {
    if profile.dialect == crate::types::Dialect::Mongodb && crate::connstr::is_srv(profile) {
        return Err(AppError::validation(
            "A mongodb+srv:// connection cannot use an SSH tunnel; use mongodb:// with the host and port.",
        ));
    }
    let config = profile
        .ssh
        .as_ref()
        .ok_or_else(|| AppError::validation("SSH is not configured for this connection."))?;
    let pinned = config
        .host_key_fingerprint
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| {
            AppError::validation(
                "This SSH host key is not trusted yet. Probe and confirm the fingerprint first.",
            )
        })?;
    let (handle, fingerprint, _algorithm) =
        connect_handler(profile, ssh_password, passphrase, Some(pinned.clone()), false, true)
            .await?;
    if fingerprint != pinned {
        let _ = handle
            .disconnect(Disconnect::ByApplication, "host key changed", "")
            .await;
        return Err(AppError::new(
            "db",
            "The SSH host key changed. Refusing to connect; verify the server and update the pinned fingerprint.",
        ));
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|err| AppError::new("io", format!("Could not open the SSH tunnel: {err}")))?;
    let local_port = listener
        .local_addr()
        .map_err(|err| AppError::new("io", format!("Could not read the tunnel port: {err}")))?
        .port();
    let remote_host = config.remote_host(profile).to_string();
    let remote_port = config.remote_port(profile);
    let handle = Arc::new(handle);
    let accept_handle = handle.clone();

    let join = tokio::spawn(async move {
        loop {
            let (mut socket, origin) = match listener.accept().await {
                Ok(pair) => pair,
                Err(_) => break,
            };
            let handle = accept_handle.clone();
            let remote_host = remote_host.clone();
            tokio::spawn(async move {
                let channel = handle
                    .channel_open_direct_tcpip(
                        remote_host,
                        remote_port as u32,
                        origin.ip().to_string(),
                        origin.port() as u32,
                    )
                    .await;
                let Ok(channel) = channel else {
                    return;
                };
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
            });
        }
    });

    Ok(TunnelEntry {
        local_port,
        fingerprint,
        handle,
        join,
    })
}

/// Return the loopback port for a profile's tunnel, opening it on first use.
/// Concurrent callers are serialized per profile so only one listener exists.
pub async fn ensure_tunnel(state: &AppState, profile: &ConnectionProfile) -> AppResult<u16> {
    let config = profile
        .ssh
        .as_ref()
        .filter(|config| config.enabled)
        .ok_or_else(|| AppError::validation("SSH is not enabled for this connection."))?;
    validate(config)?;

    if let Some(entry) = state.tunnels.lock().await.get(&profile.id) {
        return Ok(entry.local_port);
    }

    let build_lock = {
        let mut builds = state
            .tunnel_builds
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        builds
            .entry(profile.id.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    let _guard = build_lock.lock().await;

    if let Some(entry) = state.tunnels.lock().await.get(&profile.id) {
        return Ok(entry.local_port);
    }

    let ssh_password = crate::profiles::ssh_password_async(&profile.id).await;
    let passphrase = crate::profiles::ssh_passphrase_async(&profile.id).await;
    let entry = open_tunnel(profile, ssh_password.as_deref(), passphrase.as_deref()).await?;
    let port = entry.local_port;
    state
        .tunnels
        .lock()
        .await
        .insert(profile.id.clone(), entry);
    Ok(port)
}

/// Close a profile's tunnel and its database pool.
pub async fn close_tunnel(state: &AppState, id: &str) {
    let entry = state.tunnels.lock().await.remove(id);
    if let Some(entry) = entry {
        entry.join.abort();
        let _ = entry
            .handle
            .disconnect(Disconnect::ByApplication, "tunnel closed", "")
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::SshConfig;

    #[test]
    fn ssh_config_port_defaults_and_validation() {
        let profile = ConnectionProfile {
            id: "p".into(),
            name: "test".into(),
            dialect: crate::types::Dialect::Mysql,
            host: "db.internal".into(),
            port: 3306,
            username: "root".into(),
            database: None,
            ssl: crate::types::SslMode::Prefer,
            ssl_files: None,
            color: None,
            read_only: false,
            created_at: String::new(),
            connection_string: None,
            ssh: None,
        };
        let config = SshConfig {
            enabled: true,
            host: "jump.example.com".into(),
            port: 22,
            username: "alice".into(),
            auth: SshAuth::Password,
            key_path: None,
            remote_host: None,
            remote_port: None,
            host_key_fingerprint: None,
        };
        assert_eq!(config.remote_host(&profile), "db.internal");
        assert_eq!(config.remote_port(&profile), 3306);
        assert!(validate(&config).is_ok());
        let mut bad = config.clone();
        bad.username.clear();
        assert_eq!(validate(&bad).unwrap_err().code, "validation");
    }
}
