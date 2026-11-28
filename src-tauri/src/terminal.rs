use std::io::{Read, Write};
use std::sync::Mutex;

use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use tauri::ipc::Channel;
use tauri::State;

use crate::db;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::types::{Dialect, TerminalEvent, TerminalOpened, TerminalOptions};

pub struct TermHandle {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

fn shell_env(
    profile: &crate::types::ConnectionProfile,
    password: Option<String>,
) -> Vec<(String, String)> {
    let mut env = vec![
        ("TERM".to_string(), "xterm-256color".to_string()),
        ("COLORTERM".to_string(), "truecolor".to_string()),
    ];
    let pw = password.unwrap_or_default();
    match profile.dialect {
        Dialect::Mysql | Dialect::Mariadb => {
            env.push(("MYSQL_HOST".into(), profile.host.clone()));
            env.push(("MYSQL_TCP_PORT".into(), profile.port.to_string()));
            env.push(("MYSQL_USER".into(), profile.username.clone()));
            if !pw.is_empty() {
                env.push(("MYSQL_PWD".into(), pw));
            }
            if let Some(db) = &profile.database {
                env.push(("MYSQL_DATABASE".into(), db.clone()));
            }
        }
        Dialect::Postgres => {
            env.push(("PGHOST".into(), profile.host.clone()));
            env.push(("PGPORT".into(), profile.port.to_string()));
            env.push(("PGUSER".into(), profile.username.clone()));
            if !pw.is_empty() {
                env.push(("PGPASSWORD".into(), pw));
            }
            env.push((
                "PGDATABASE".into(),
                profile
                    .database
                    .clone()
                    .unwrap_or_else(|| "postgres".into()),
            ));
        }
        Dialect::Mongodb => {
            env.push(("MONGODB_URI".into(), db::mongo_uri(profile, Some(&pw))));
        }
    }
    env
}

#[tauri::command]
pub async fn terminal_open(
    state: State<'_, AppState>,
    options: TerminalOptions,
    on_event: Channel<TerminalEvent>,
) -> AppResult<TerminalOpened> {
    let cols = options.cols.max(20);
    let rows = options.rows.max(5);

    let mut env = Vec::new();
    if let Some(profile_id) = &options.profile_id {
        let profile = db::profile(&state, profile_id)?;
        let password = crate::profiles::password_async(profile_id).await;
        env = shell_env(&profile, password);
    }

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let mut cmd = CommandBuilder::new(&shell);
    if shell.ends_with("zsh") || shell.ends_with("bash") {
        cmd.arg("-l");
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    for (k, v) in env {
        cmd.env(k, v);
    }
    if let Some(cwd) = options.cwd.filter(|c| !c.trim().is_empty()) {
        if std::path::Path::new(&cwd).is_dir() {
            cmd.cwd(cwd);
        }
    }

    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::new("io", format!("openpty: {e}")))?;

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::new("io", format!("spawn shell: {e}")))?;
    drop(pair.slave);

    let master = pair.master;
    let mut reader = master
        .try_clone_reader()
        .map_err(|e| AppError::new("io", format!("pty reader: {e}")))?;
    let writer = master
        .take_writer()
        .map_err(|e| AppError::new("io", format!("pty writer: {e}")))?;

    let session_id = uuid::Uuid::new_v4().to_string();
    let sid = session_id.clone();
    let channel = on_event.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = base64::engine::general_purpose::STANDARD.encode(&buf[..n]);
                    if channel.send(TerminalEvent::Data { data }).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let _ = channel.send(TerminalEvent::Exit { code: None });
        let _ = sid;
    });

    let mut sessions = state
        .terminals
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    sessions.insert(
        session_id.clone(),
        TermHandle {
            master,
            writer,
            child,
        },
    );
    Ok(TerminalOpened { session_id })
}

#[tauri::command]
pub async fn terminal_write(
    state: State<'_, AppState>,
    session_id: String,
    data: String,
) -> AppResult<()> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| AppError::validation(format!("Invalid terminal payload: {e}")))?;
    let mut sessions = state
        .terminals
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let handle = sessions
        .get_mut(&session_id)
        .ok_or_else(|| AppError::not_found("Terminal session not found."))?;
    handle
        .writer
        .write_all(&bytes)
        .map_err(|e| AppError::new("io", e.to_string()))?;
    handle
        .writer
        .flush()
        .map_err(|e| AppError::new("io", e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, AppState>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    let sessions = state
        .terminals
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let handle = sessions
        .get(&session_id)
        .ok_or_else(|| AppError::not_found("Terminal session not found."))?;
    handle
        .master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::new("io", e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub async fn terminal_close(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
    let handle = {
        let mut sessions = state
            .terminals
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        sessions.remove(&session_id)
    };
    if let Some(mut handle) = handle {
        let _ = handle.child.kill();
    }
    Ok(())
}

#[allow(dead_code)]
fn _assert_send(_: &Mutex<()>) {}
