//! Server-side query cancellation.
//!
//! A script runs on one dedicated pooled session. That session's server-side
//! identifier is registered under a client-generated `queryId`; `cancel_query`
//! uses a second session to call `KILL QUERY` (MySQL/MariaDB) or
//! `pg_cancel_backend` (PostgreSQL). `terminate_query` is the heavier fallback.

use tauri::State;

use crate::db::{self, PoolKind};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::types::CancelResult;

#[derive(Debug, Clone, Copy)]
pub enum BackendRef {
    MySql(u64),
    Postgres(i32),
}

#[derive(Debug, Clone)]
pub struct CancelHandle {
    pub connection_id: String,
    pub backend: BackendRef,
    pub cancelled: bool,
}

pub fn register(
    state: &AppState,
    query_id: Option<&str>,
    connection_id: &str,
    backend: BackendRef,
) {
    let Some(query_id) = query_id.filter(|id| !id.trim().is_empty()) else {
        return;
    };
    let mut map = state
        .query_cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    map.insert(
        query_id.to_string(),
        CancelHandle {
            connection_id: connection_id.to_string(),
            backend,
            cancelled: false,
        },
    );
}

pub fn is_cancelled(state: &AppState, query_id: Option<&str>) -> bool {
    let Some(query_id) = query_id else {
        return false;
    };
    state
        .query_cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(query_id)
        .map(|handle| handle.cancelled)
        .unwrap_or(false)
}

pub fn remove(state: &AppState, query_id: Option<&str>) {
    let Some(query_id) = query_id else {
        return;
    };
    state
        .query_cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(query_id);
}

fn handle(state: &AppState, query_id: &str) -> AppResult<CancelHandle> {
    let mut map = state
        .query_cancels
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let entry = map
        .get_mut(query_id)
        .ok_or_else(|| AppError::not_found("Query is no longer running."))?;
    entry.cancelled = true;
    Ok(entry.clone())
}

async fn wait_for_handle(state: &AppState, query_id: &str) -> Option<CancelHandle> {
    for _ in 0..20 {
        {
            let mut map = state
                .query_cancels
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(entry) = map.get_mut(query_id) {
                entry.cancelled = true;
                return Some(entry.clone());
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    None
}

async fn run_cancel(
    state: &AppState,
    query_id: &str,
    terminate: bool,
) -> AppResult<CancelResult> {
    let Some(handle) = wait_for_handle(state, query_id).await else {
        return Ok(CancelResult { requested: false });
    };
    let kind = db::pool_for(state, &handle.connection_id, None).await?;
    match (kind, handle.backend) {
        (PoolKind::MySql(pool), BackendRef::MySql(id)) => {
            let sql = if terminate {
                format!("KILL {id}")
            } else {
                format!("KILL QUERY {id}")
            };
            let _ = sqlx::query(&sql).execute(&pool).await;
            Ok(CancelResult { requested: true })
        }
        (PoolKind::Pg(pool), BackendRef::Postgres(pid)) => {
            let sql = if terminate {
                "SELECT pg_terminate_backend($1)"
            } else {
                "SELECT pg_cancel_backend($1)"
            };
            let _ = sqlx::query(sql).bind(pid).execute(&pool).await;
            Ok(CancelResult { requested: true })
        }
        _ => Err(AppError::unsupported(
            "Cancellation is not available for this connection.",
        )),
    }
}

pub async fn cancel(state: &AppState, query_id: &str) -> AppResult<CancelResult> {
    run_cancel(state, query_id, false).await
}

pub async fn terminate(state: &AppState, query_id: &str) -> AppResult<CancelResult> {
    run_cancel(state, query_id, true).await
}

#[tauri::command]
pub async fn cancel_query(state: State<'_, AppState>, query_id: String) -> AppResult<CancelResult> {
    cancel(&state, &query_id).await
}

#[tauri::command]
pub async fn terminate_query(
    state: State<'_, AppState>,
    query_id: String,
) -> AppResult<CancelResult> {
    terminate(&state, &query_id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> AppState {
        AppState::load(std::env::temp_dir().join(format!(
            "keizq-cancel-{}",
            uuid::Uuid::new_v4()
        )))
        .expect("state")
    }

    #[test]
    fn registry_tracks_and_marks_cancel() {
        let state = state();
        register(&state, Some("q1"), "conn", BackendRef::MySql(42));
        assert!(!is_cancelled(&state, Some("q1")));
        let entry = handle(&state, "q1").expect("entry");
        assert!(entry.cancelled);
        assert!(is_cancelled(&state, Some("q1")));
        remove(&state, Some("q1"));
        assert!(!is_cancelled(&state, Some("q1")));
        assert_eq!(handle(&state, "q1").unwrap_err().code, "not_found");
    }

    #[test]
    fn empty_query_id_is_ignored() {
        let state = state();
        register(&state, None, "conn", BackendRef::Postgres(1));
        assert!(state
            .query_cancels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty());
    }
}
