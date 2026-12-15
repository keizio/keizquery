use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::db::{PoolEntry, PoolKey};
use crate::error::AppResult;
use crate::profiles::ProfileStore;

pub struct AppState {
    pub data_dir: std::path::PathBuf,
    pub profiles: ProfileStore,
    pub queries: crate::saved::SavedQueryStore,
    pub pools: Mutex<HashMap<PoolKey, PoolEntry>>,
    pub terminals: Mutex<HashMap<String, crate::terminal::TermHandle>>,
    pub tunnels: tokio::sync::Mutex<HashMap<String, crate::ssh::TunnelEntry>>,
    pub tunnel_builds: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub query_cancels: Mutex<HashMap<String, crate::cancel::CancelHandle>>,
    pub diffs: Mutex<HashMap<String, crate::compare::StoredDiff>>,
    pub scheduler: crate::scheduler::Scheduler,
}

impl AppState {
    pub fn load(data_dir: std::path::PathBuf) -> AppResult<Self> {
        let profiles = ProfileStore::load(&data_dir)?;
        let queries = crate::saved::SavedQueryStore::load(&data_dir)?;
        let scheduler = crate::scheduler::Scheduler::load(&data_dir)?;
        Ok(Self {
            data_dir,
            profiles,
            queries,
            pools: Mutex::new(HashMap::new()),
            terminals: Mutex::new(HashMap::new()),
            tunnels: tokio::sync::Mutex::new(HashMap::new()),
            tunnel_builds: Mutex::new(HashMap::new()),
            query_cancels: Mutex::new(HashMap::new()),
            diffs: Mutex::new(HashMap::new()),
            scheduler,
        })
    }
}
