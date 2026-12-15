mod backup;
mod cancel;
mod compare;
mod connstr;
mod copyfmt;
mod datatransfer;
mod db;
mod ddl;
mod er;
mod error;
mod mongo;
mod profiles;
mod query;
mod rename;
mod qtarget;
mod scheduler;
mod schema;
mod saved;
#[cfg(test)]
mod smoke;
mod ssh;
mod state;
mod terminal;
mod tls;
mod transfer;
mod types;
mod users;

use std::collections::BTreeMap;

use tauri::{Manager, State};

use crate::error::{AppError, AppResult};
use crate::profiles::new_profile;
use crate::state::AppState;
use crate::types::*;

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
    }
}

#[tauri::command]
fn list_connections(state: State<'_, AppState>) -> Vec<ConnectionProfile> {
    state.profiles.list()
}

#[tauri::command]
fn save_connection(
    state: State<'_, AppState>,
    input: ConnectionInput,
) -> AppResult<ConnectionProfile> {
    let ssh_password = input
        .ssh_password
        .clone()
        .filter(|password| !password.is_empty());
    let ssh_passphrase = input
        .ssh_key_passphrase
        .clone()
        .filter(|passphrase| !passphrase.is_empty());
    let (input, uri_password) = connstr::normalize_input(input)?;
    let mut profile = new_profile(input);
    if let Some(existing) = state.profiles.get(&profile.id) {
        profile.created_at = existing.created_at;
        if profile.database.is_none() {
            profile.database = existing.database;
        }
        if profile.ssh.is_none() {
            profile.ssh = existing.ssh;
        }
        if profile.ssl_files.is_none() {
            profile.ssl_files = existing.ssl_files;
        }
    }
    if let Some(password) = ssh_password.as_deref() {
        profiles::set_ssh_password(&profile.id, password)?;
    }
    if let Some(passphrase) = ssh_passphrase.as_deref() {
        profiles::set_ssh_passphrase(&profile.id, passphrase)?;
    }
    state
        .profiles
        .upsert(profile, uri_password.as_deref())
        .map_err(|e| e)
}

#[tauri::command]
async fn delete_connection(state: State<'_, AppState>, id: String) -> AppResult<()> {
    ssh::close_tunnel(&state, &id).await;
    db::drop_pool(&state, &id).await;
    state.queries.remove_connection(&id)?;
    state.profiles.remove(&id)
}

#[tauri::command]
fn preview_rename_object(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    object_kind: String,
    name: String,
    new_name: String,
) -> AppResult<DdlPreview> {
    let profile = db::profile(&state, &id)?;
    rename::build_rename(
        &profile,
        &database,
        &schema,
        &object_kind,
        &name,
        &new_name,
    )
}

#[tauri::command]
async fn apply_rename_object(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    object_kind: String,
    name: String,
    new_name: String,
) -> AppResult<DdlPreview> {
    rename::apply_rename(
        &state,
        &id,
        &database,
        &schema,
        &object_kind,
        &name,
        &new_name,
    )
    .await
}

#[tauri::command]
fn list_saved_queries(state: State<'_, AppState>) -> Vec<SavedQuery> {
    state.queries.list()
}

#[tauri::command]
fn save_saved_query(
    state: State<'_, AppState>,
    query: SavedQueryInput,
) -> AppResult<SavedQuery> {
    let profiles = state.profiles.list();
    state.queries.save(query, &profiles)
}

#[tauri::command]
fn delete_saved_query(state: State<'_, AppState>, id: String) -> AppResult<()> {
    state.queries.delete(&id)
}

#[tauri::command]
async fn test_connection(input: ConnectionInput) -> AppResult<ConnectionInfo> {
    let ssh_password = input.ssh_password.clone().filter(|value| !value.is_empty());
    let ssh_passphrase = input
        .ssh_key_passphrase
        .clone()
        .filter(|value| !value.is_empty());
    let existing_id = input.id.clone();
    let (input, uri_password) = connstr::normalize_input(input)?;
    let password = match uri_password {
        Some(pw) => Some(pw),
        None => match existing_id.as_deref() {
            Some(id) => crate::profiles::password_async(id).await,
            None => None,
        },
    };
    let profile = new_profile(input);
    if let Some(ssh) = profile.ssh.as_ref().filter(|ssh| ssh.enabled) {
        let _ = ssh;
        let ssh_password = match ssh_password {
            Some(value) => Some(value),
            None => match existing_id.as_deref() {
                Some(id) => crate::profiles::ssh_password_async(id).await,
                None => None,
            },
        };
        let passphrase = match ssh_passphrase {
            Some(value) => Some(value),
            None => match existing_id.as_deref() {
                Some(id) => crate::profiles::ssh_passphrase_async(id).await,
                None => None,
            },
        };
        let tunnel = ssh::open_tunnel(&profile, ssh_password.as_deref(), passphrase.as_deref()).await?;
        let kind = db::build_pool_at(&profile, password.as_deref(), "127.0.0.1", tunnel.local_port, None).await?;
        let info = db::describe(&kind, profile.dialect).await;
        let _ = tunnel
            .handle
            .disconnect(russh::Disconnect::ByApplication, "test complete", "")
            .await;
        info
    } else {
        db::test_profile(&profile, password.as_deref()).await
    }
}

#[tauri::command]
async fn probe_ssh_host_key(input: ConnectionInput) -> AppResult<SshHostKeyInfo> {
    let ssh_password = input.ssh_password.clone().filter(|value| !value.is_empty());
    let ssh_passphrase = input
        .ssh_key_passphrase
        .clone()
        .filter(|value| !value.is_empty());
    let existing_id = input.id.clone();
    let (input, _) = connstr::normalize_input(input)?;
    let profile = new_profile(input);
    let ssh_password = match ssh_password {
        Some(value) => Some(value),
        None => match existing_id.as_deref() {
            Some(id) => crate::profiles::ssh_password_async(id).await,
            None => None,
        },
    };
    let passphrase = match ssh_passphrase {
        Some(value) => Some(value),
        None => match existing_id.as_deref() {
            Some(id) => crate::profiles::ssh_passphrase_async(id).await,
            None => None,
        },
    };
    ssh::probe_host_key(&profile, ssh_password.as_deref(), passphrase.as_deref()).await
}

#[tauri::command]
async fn connect_connection(
    state: State<'_, AppState>,
    id: String,
) -> AppResult<ConnectionInfo> {
    db::connection_info(&state, &id).await
}

#[tauri::command]
async fn disconnect_connection(state: State<'_, AppState>, id: String) -> AppResult<()> {
    ssh::close_tunnel(&state, &id).await;
    db::drop_pool(&state, &id).await;
    Ok(())
}

#[tauri::command]
async fn list_databases(state: State<'_, AppState>, id: String) -> AppResult<Vec<String>> {
    db::profile(&state, &id)?;
    let kind = db::pool_for(&state, &id, None).await?;
    db::list_databases(&kind).await
}

#[tauri::command]
async fn list_schemas(
    state: State<'_, AppState>,
    id: String,
    database: String,
) -> AppResult<Vec<String>> {
    db::list_schemas(&state, &id, &database).await
}

#[tauri::command]
async fn list_objects(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
) -> AppResult<Vec<DbObject>> {
    crate::schema::list_objects(&state, &id, &database, &schema).await
}

#[tauri::command]
async fn get_table_schema(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    table: String,
) -> AppResult<TableSchema> {
    crate::schema::get_table_schema(&state, &id, &database, &schema, &table).await
}

#[tauri::command]
async fn drop_table(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    table: String,
) -> AppResult<()> {
    crate::schema::drop_table(&state, &id, &database, &schema, &table).await
}

#[tauri::command]
async fn execute_query(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    sql: String,
    limit: Option<u32>,
    query_id: Option<String>,
    params: Option<QueryParams>,
) -> AppResult<QueryResult> {
    query::execute_with_cancel(
        &state,
        &id,
        &database,
        &schema,
        &sql,
        limit,
        query_id.as_deref(),
        params.as_ref(),
    )
    .await
}

#[tauri::command]
fn scan_query_parameters(
    state: State<'_, AppState>,
    id: String,
    sql: String,
) -> AppResult<QueryParameters> {
    let profile = db::profile(&state, &id)?;
    Ok(query::scan_parameters(profile.dialect, &sql))
}

#[tauri::command]
fn query_target(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    sql: String,
) -> AppResult<Option<QueryTarget>> {
    let profile = db::profile(&state, &id)?;
    Ok(qtarget::target(profile.dialect, &database, &schema, &sql))
}

#[tauri::command]
async fn fetch_rows(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    table: String,
    query: RowQuery,
) -> AppResult<TablePage> {
    query::fetch_rows(&state, &id, &database, &schema, &table, query).await
}

#[tauri::command]
async fn insert_row(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    table: String,
    values: BTreeMap<String, Cell>,
) -> AppResult<WriteResult> {
    query::insert_row(&state, &id, &database, &schema, &table, values).await
}

#[tauri::command]
async fn update_row(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    table: String,
    values: BTreeMap<String, Cell>,
    key: BTreeMap<String, Cell>,
) -> AppResult<WriteResult> {
    query::update_row(&state, &id, &database, &schema, &table, values, key).await
}

#[tauri::command]
async fn delete_row(
    state: State<'_, AppState>,
    id: String,
    database: String,
    schema: String,
    table: String,
    key: BTreeMap<String, Cell>,
) -> AppResult<WriteResult> {
    query::delete_row(&state, &id, &database, &schema, &table, key).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let state = AppState::load(dir).map_err(|e| {
                Box::<dyn std::error::Error>::from(std::io::Error::other(e.message))
            })?;
            app.manage(state);
            scheduler::spawn(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            list_connections,
            save_connection,
            delete_connection,
            list_saved_queries,
            save_saved_query,
            delete_saved_query,
            preview_rename_object,
            apply_rename_object,
            test_connection,
            probe_ssh_host_key,
            connect_connection,
            disconnect_connection,
            list_databases,
            list_schemas,
            list_objects,
            get_table_schema,
            drop_table,
            schema::create_database,
            schema::drop_database,
            schema::create_schema,
            schema::drop_schema,
            execute_query,
            scan_query_parameters,
            query_target,
            fetch_rows,
            insert_row,
            update_row,
            delete_row,
            cancel::cancel_query,
            cancel::terminate_query,
            compare::compare_table,
            compare::compare_schema,
            compare::apply_diff,
            backup::backup_database,
            backup::restore_database,
            scheduler::list_jobs,
            scheduler::save_job,
            scheduler::delete_job,
            scheduler::run_job_now,
            scheduler::list_job_runs,
            users::list_db_users,
            users::create_db_user,
            users::drop_db_user,
            users::list_grants,
            users::grant_privilege,
            users::revoke_privilege,
            er::get_schema_graph,
            ddl::preview_table_design,
            ddl::apply_table_design,
            datatransfer::transfer_table,
            transfer::export_data,
            transfer::import_data,
            copyfmt::copy_sql,
            copyfmt::mongo_copy,
            mongo::mongo_find,
            mongo::mongo_insert,
            mongo::mongo_update,
            mongo::mongo_delete,
            mongo::mongo_list_indexes,
            mongo::mongo_drop_index,
            mongo::mongo_create_index,
            mongo::mongo_create_collection,
            mongo::mongo_create_database,
            mongo::mongo_drop_collection,
            mongo::mongo_drop_database,
            mongo::mongo_rename_collection,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running keizquery");
}

#[allow(dead_code)]
fn _unused(_: AppError) {}
