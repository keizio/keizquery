//! In-app scheduled SQL jobs.
//!
//! Jobs and their run log live under the app data directory. The scheduler runs
//! while the desktop app is open; it is not an OS daemon. A single-instance lock
//! file keeps two copies of the app from running the same job twice.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use chrono::{DateTime, Utc};
use tauri::{Emitter, State};

use crate::db;
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::query;
use crate::state::AppState;
use crate::types::{Dialect, JobRun, ScheduledJob};

const MAX_RUNS: usize = 200;
const TICK: Duration = Duration::from_secs(30);

pub struct Scheduler {
    jobs_path: PathBuf,
    runs_path: PathBuf,
    lock_path: PathBuf,
    jobs: Mutex<Vec<ScheduledJob>>,
    runs: Mutex<Vec<JobRun>>,
}

fn read_json<T: for<'de> serde::Deserialize<'de> + Default>(path: &Path) -> T {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn persist<T: serde::Serialize>(path: &Path, value: &T) -> AppResult<()> {
    let json = serde_json::to_string_pretty(value)
        .map_err(|err| AppError::new("internal", err.to_string()))?;
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

impl Scheduler {
    pub fn load(data_dir: &Path) -> AppResult<Self> {
        fs::create_dir_all(data_dir)?;
        let jobs_path = data_dir.join("jobs.json");
        let runs_path = data_dir.join("job-runs.json");
        let lock_path = data_dir.join("scheduler.lock");
        Ok(Self {
            jobs: Mutex::new(read_json(&jobs_path)),
            runs: Mutex::new(read_json(&runs_path)),
            jobs_path,
            runs_path,
            lock_path,
        })
    }

    pub fn list(&self) -> Vec<ScheduledJob> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn runs(&self) -> Vec<JobRun> {
        self.runs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn save(&self, mut job: ScheduledJob) -> AppResult<ScheduledJob> {
        if job.name.trim().is_empty() {
            return Err(AppError::validation("Job name is required."));
        }
        if job.sql.trim().is_empty() {
            return Err(AppError::validation("Job SQL is required."));
        }
        if job.connection_id.trim().is_empty() {
            return Err(AppError::validation("Choose a connection."));
        }
        if job.database.trim().is_empty() {
            return Err(AppError::validation("Choose a database."));
        }
        if job.interval_minutes < 1 || job.interval_minutes > 10_080 {
            return Err(AppError::validation(
                "The interval must be between 1 and 10080 minutes.",
            ));
        }
        if job.id.trim().is_empty() {
            job.id = uuid::Uuid::new_v4().to_string();
        }
        if job.created_at.trim().is_empty() {
            job.created_at = Utc::now().to_rfc3339();
        }
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        match jobs.iter_mut().find(|entry| entry.id == job.id) {
            Some(existing) => *existing = job.clone(),
            None => jobs.push(job.clone()),
        }
        persist(&self.jobs_path, &*jobs)?;
        Ok(job)
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        jobs.retain(|job| job.id != id);
        persist(&self.jobs_path, &*jobs)
    }

    fn due(&self, now: DateTime<Utc>) -> Vec<ScheduledJob> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|job| job.enabled)
            .filter(|job| {
                let anchor = job
                    .last_run_at
                    .as_deref()
                    .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
                    .map(|value| value.with_timezone(&Utc))
                    .or_else(|| {
                        DateTime::parse_from_rfc3339(&job.created_at)
                            .ok()
                            .map(|value| value.with_timezone(&Utc))
                    })
                    .unwrap_or(now);
                anchor + chrono::Duration::minutes(job.interval_minutes as i64) <= now
            })
            .cloned()
            .collect()
    }

    fn update_run(&self, job_id: &str, at: String, status: &str, error: Option<&str>) {
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = jobs.iter_mut().find(|job| job.id == job_id) {
            job.last_run_at = Some(at);
            job.last_status = Some(status.to_string());
            job.last_error = error.map(|value| value.to_string());
            let _ = persist(&self.jobs_path, &*jobs);
        }
    }

    fn record(&self, run: JobRun) -> AppResult<()> {
        let mut runs = self.runs.lock().unwrap_or_else(|e| e.into_inner());
        runs.insert(0, run);
        runs.truncate(MAX_RUNS);
        persist(&self.runs_path, &*runs)
    }

    fn acquire_lock(&self) -> bool {
        if let Ok(raw) = fs::read_to_string(&self.lock_path) {
            if let Ok(pid) = raw.trim().parse::<u32>() {
                if process_alive(pid) {
                    return false;
                }
            }
        }
        let _ = fs::write(&self.lock_path, std::process::id().to_string());
        true
    }
}

fn process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        std::process::Command::new("kill")
            .arg("-0")
            .arg(pid.to_string())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}

pub async fn run_job(state: &AppState, id: &str) -> AppResult<JobRun> {
    let job = state
        .scheduler
        .list()
        .into_iter()
        .find(|job| job.id == id)
        .ok_or_else(|| AppError::not_found("Scheduled job not found."))?;
    let profile = db::profile(state, &job.connection_id)?;
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. The scheduled job was not run.",
        ));
    }
    let at = Utc::now().to_rfc3339();
    let (database, schema) = if profile.dialect == Dialect::Postgres
        && job.schema.trim().is_empty()
    {
        (
            profile
                .database
                .clone()
                .unwrap_or_else(|| "postgres".to_string()),
            job.database.clone(),
        )
    } else {
        (job.database.clone(), job.schema.clone())
    };
    let result = query::execute(
        state,
        &job.connection_id,
        &database,
        &schema,
        &job.sql,
        None,
    )
    .await;
    let run = match result {
        Ok(result) => {
            state
                .scheduler
                .update_run(&job.id, at.clone(), "ok", None);
            JobRun {
                job_id: job.id.clone(),
                job_name: job.name.clone(),
                at,
                ok: true,
                rows: result.row_count as u64 + result.affected_rows,
                error: None,
            }
        }
        Err(err) => {
            state
                .scheduler
                .update_run(&job.id, at.clone(), "error", Some(&err.message));
            JobRun {
                job_id: job.id.clone(),
                job_name: job.name.clone(),
                at,
                ok: false,
                rows: 0,
                error: Some(err.message),
            }
        }
    };
    state.scheduler.record(run.clone())?;
    Ok(run)
}

pub async fn tick(state: &AppState, app: Option<&tauri::AppHandle>) {
    let due = state.scheduler.due(Utc::now());
    for job in due {
        match run_job(state, &job.id).await {
            Ok(run) => {
                if let Some(app) = app {
                    let _ = app.emit("scheduler://run", &run);
                }
            }
            Err(err) => {
                state.scheduler.update_run(
                    &job.id,
                    Utc::now().to_rfc3339(),
                    "error",
                    Some(&err.message),
                );
            }
        }
    }
}

pub fn spawn(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = {
            use tauri::Manager;
            app.state::<AppState>()
        };
        if !state.scheduler.acquire_lock() {
            return;
        }
        let mut ticker = tokio::time::interval(TICK);
        loop {
            ticker.tick().await;
            tick(&state, Some(&app)).await;
        }
    });
}

#[tauri::command]
pub fn list_jobs(state: State<'_, AppState>) -> Vec<ScheduledJob> {
    state.scheduler.list()
}

#[tauri::command]
pub fn save_job(state: State<'_, AppState>, job: ScheduledJob) -> AppResult<ScheduledJob> {
    state.scheduler.save(job)
}

#[tauri::command]
pub fn delete_job(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.scheduler.delete(&id)
}

#[tauri::command]
pub async fn run_job_now(state: State<'_, AppState>, id: String) -> AppResult<JobRun> {
    run_job(&state, &id).await
}

#[tauri::command]
pub fn list_job_runs(state: State<'_, AppState>) -> Vec<JobRun> {
    state.scheduler.runs()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn due_uses_the_interval_and_last_run() {
        let dir = std::env::temp_dir().join(format!("keizq-jobs-{}", uuid::Uuid::new_v4()));
        let scheduler = Scheduler::load(&dir).expect("scheduler");
        let now = Utc::now();
        scheduler
            .save(ScheduledJob {
                id: String::new(),
                name: "nightly".into(),
                connection_id: "c".into(),
                database: "db".into(),
                schema: "public".into(),
                sql: "SELECT 1".into(),
                interval_minutes: 5,
                enabled: true,
                created_at: (now - chrono::Duration::minutes(10)).to_rfc3339(),
                last_run_at: None,
                last_status: None,
                last_error: None,
            })
            .expect("save");
        assert_eq!(scheduler.due(now).len(), 1);
        assert_eq!(
            scheduler.save(ScheduledJob {
                id: "bad".into(),
                name: String::new(),
                connection_id: "c".into(),
                database: "db".into(),
                schema: "public".into(),
                sql: "SELECT 1".into(),
                interval_minutes: 5,
                enabled: true,
                created_at: String::new(),
                last_run_at: None,
                last_status: None,
                last_error: None,
            })
            .unwrap_err()
            .code,
            "validation"
        );
    }
}
