use std::collections::HashMap;
use std::sync::Mutex;

use crate::db::PoolEntry;
use crate::error::AppResult;
use crate::profiles::ProfileStore;

pub struct AppState {
    pub data_dir: std::path::PathBuf,
    pub profiles: ProfileStore,
    pub pools: Mutex<HashMap<String, PoolEntry>>,
    pub terminals: Mutex<HashMap<String, crate::terminal::TermHandle>>,
}

impl AppState {
    pub fn load(data_dir: std::path::PathBuf) -> AppResult<Self> {
        let profiles = ProfileStore::load(&data_dir)?;
        Ok(Self {
            data_dir,
            profiles,
            pools: Mutex::new(HashMap::new()),
            terminals: Mutex::new(HashMap::new()),
        })
    }
}
