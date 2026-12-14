//! MongoDB document layer.
//!
//! Every command rejects SQL connections and every write honours the profile's
//! read-only flag. Documents and `_id` values are exchanged as relaxed extended
//! JSON, so ObjectId, dates and binary data survive a round trip.

use futures::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use mongodb::options::IndexOptions;
use mongodb::results::CollectionType;
use mongodb::IndexModel;
use tauri::State;

use crate::db::{self, PoolKind};
use crate::error::{AppError, AppResult};
use crate::profiles;
use crate::state::AppState;
use crate::types::*;

async fn mongo_client(state: &AppState, connection_id: &str) -> AppResult<mongodb::Client> {
    let profile = db::profile(state, connection_id)?;
    if profile.dialect != Dialect::Mongodb {
        return Err(AppError::validation(
            "This command needs a MongoDB connection.",
        ));
    }
    match db::pool_for(state, connection_id, None).await? {
        PoolKind::Mongo(client) => Ok(client),
        _ => Err(AppError::validation(
            "This command needs a MongoDB connection.",
        )),
    }
}

fn ensure_writable(state: &AppState, connection_id: &str) -> AppResult<()> {
    let profile = db::profile(state, connection_id)?;
    if profiles::is_read_only(&profile) {
        return Err(AppError::validation(
            "This connection is read-only. Disable the read-only flag to write.",
        ));
    }
    Ok(())
}

fn ensure_database_name(database: &str) -> AppResult<()> {
    if database.trim().is_empty() {
        return Err(AppError::validation("Database name is required."));
    }
    if database.len() > 63 {
        return Err(AppError::validation(
            "MongoDB database names are limited to 63 bytes.",
        ));
    }
    if let Some(bad) = database
        .chars()
        .find(|c| matches!(c, '/' | '\\' | '.' | '"' | '$' | '*' | '<' | '>' | ':' | '|' | '?' | ' ' | '\0'))
    {
        return Err(AppError::validation(if bad == ' ' {
            "Database names cannot contain spaces.".to_string()
        } else {
            format!("Database names cannot contain '{bad}'.")
        }));
    }
    Ok(())
}

fn ensure_namespace(database: &str, collection: &str) -> AppResult<()> {
    ensure_database_name(database)?;
    if collection.trim().is_empty() {
        return Err(AppError::validation("Collection name is required."));
    }
    if collection.contains('\0') {
        return Err(AppError::validation(
            "Collection names cannot contain a null character.",
        ));
    }
    if collection.contains('$') || collection.starts_with("system.") {
        return Err(AppError::validation(
            "Collection names cannot contain '$' or start with 'system.'.",
        ));
    }
    if database.len() + 1 + collection.len() > 255 {
        return Err(AppError::validation(
            "Collection name is too long for this database (255 bytes maximum).",
        ));
    }
    Ok(())
}

fn action_error(action: &str, object: &str, err: mongodb::error::Error) -> AppError {
    AppError::new("db", format!("Could not {action} {object}: {err}"))
}

fn ensure_drop_allowed(database: &str) -> AppResult<()> {
    if matches!(database, "admin" | "config" | "local") {
        return Err(AppError::validation(format!(
            "{database} is a MongoDB system database and cannot be dropped from this client."
        )));
    }
    Ok(())
}

/// Parse a relaxed extended JSON object. Empty input means "use the default"
/// (an empty filter or sort).
fn parse_object(raw: &str, default: Document) -> AppResult<Document> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(default);
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|e| AppError::validation(format!("Invalid JSON: {e}")))?;
    let bson =
        Bson::try_from(value).map_err(|e| AppError::validation(format!("Invalid BSON: {e}")))?;
    match bson {
        Bson::Document(d) => Ok(d),
        _ => Err(AppError::validation(
            "Expected a JSON object, for example {\"name\":\"value\"}.",
        )),
    }
}

/// Parse the `id` field: a JSON scalar or a relaxed extended JSON value such as
/// `{"$oid":"..."}`.
fn parse_id(raw: &str) -> AppResult<Bson> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("A document _id is required."));
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|e| AppError::validation(format!("Invalid _id JSON: {e}")))?;
    if value.is_null() {
        return Err(AppError::validation("A document _id is required."));
    }
    Bson::try_from(value).map_err(|e| AppError::validation(format!("Invalid _id: {e}")))
}

/// Human-readable `_id` for the `insertedId` reply. ObjectIds become their hex
/// form so the UI does not show `[object Object]`.
fn id_text(value: &Bson) -> String {
    match value {
        Bson::ObjectId(oid) => oid.to_hex(),
        Bson::String(s) => s.clone(),
        other => other.clone().into_relaxed_extjson().to_string(),
    }
}

/// Collections for the object tree. Views and time-series collections are
/// reported as collections with a `detail` so the Mongo tree stays one group.
pub async fn list_collections(client: &mongodb::Client, database: &str) -> AppResult<Vec<DbObject>> {
    let mut cursor = client.database(database).list_collections().await?;
    let mut out = Vec::new();
    while let Some(spec) = cursor.try_next().await? {
        if spec.name.starts_with("system.") {
            continue;
        }
        let detail = match spec.collection_type {
            CollectionType::View => Some("view".to_string()),
            CollectionType::Timeseries => Some("time series".to_string()),
            _ => None,
        };
        out.push(DbObject {
            name: spec.name,
            kind: "collection".to_string(),
            detail,
            comment: None,
        });
    }
    Ok(out)
}

pub async fn find_docs(state: &AppState, request: MongoFindRequest) -> AppResult<MongoPage> {
    let started = std::time::Instant::now();
    ensure_namespace(&request.database, &request.collection)?;
    let client = mongo_client(state, &request.connection_id).await?;
    let collection = client
        .database(&request.database)
        .collection::<Document>(&request.collection);
    let filter = parse_object(&request.filter, doc! {})?;
    let sort = parse_object(&request.sort, doc! {})?;
    let limit = request.limit.clamp(1, 500) as i64;
    let skip = request.skip as u64;

    let total = collection.count_documents(filter.clone()).await?;

    let mut find = collection.find(filter);
    if !sort.is_empty() {
        find = find.sort(sort);
    }
    let cursor = find.skip(skip).limit(limit).await?;
    let docs: Vec<Document> = cursor.try_collect().await?;
    let docs: Vec<serde_json::Value> = docs
        .into_iter()
        .map(|d| Bson::Document(d).into_relaxed_extjson())
        .collect();

    // An open tab for a dropped database/collection would otherwise look like
    // an empty result. Only pay for this check when a page is empty.
    if docs.is_empty() {
        let names = client.list_database_names().await?;
        if !names.iter().any(|name| name == &request.database) {
            return Err(AppError::not_found(format!(
                "Database {} not found.",
                request.database
            )));
        }
        let collections = client
            .database(&request.database)
            .list_collection_names()
            .await?;
        if !collections.iter().any(|name| name == &request.collection) {
            return Err(AppError::not_found(format!(
                "Collection {} not found.",
                request.collection
            )));
        }
    }

    Ok(MongoPage {
        docs,
        total,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn insert_doc(
    state: &AppState,
    request: MongoWriteRequest,
) -> AppResult<serde_json::Value> {
    ensure_namespace(&request.database, &request.collection)?;
    ensure_writable(state, &request.connection_id)?;
    let client = mongo_client(state, &request.connection_id).await?;
    let collection = client
        .database(&request.database)
        .collection::<Document>(&request.collection);
    let mut doc = parse_object(&request.doc, doc! {})?;
    if doc.is_empty() {
        return Err(AppError::validation(
            "The document is empty. Add at least one field.",
        ));
    }
    // MongoDB assigns the _id; an empty _id from the editor is not wanted.
    doc.remove("_id");
    let result = collection.insert_one(doc).await?;
    Ok(serde_json::json!({ "insertedId": id_text(&result.inserted_id) }))
}

pub async fn update_doc(
    state: &AppState,
    request: MongoWriteRequest,
) -> AppResult<serde_json::Value> {
    ensure_namespace(&request.database, &request.collection)?;
    ensure_writable(state, &request.connection_id)?;
    let id = request
        .id
        .as_deref()
        .ok_or_else(|| AppError::validation("A document _id is required."))?;
    let client = mongo_client(state, &request.connection_id).await?;
    let collection = client
        .database(&request.database)
        .collection::<Document>(&request.collection);
    let mut replacement = parse_object(&request.doc, doc! {})?;
    if replacement.is_empty() {
        return Err(AppError::validation(
            "The document is empty. Add at least one field.",
        ));
    }
    // The _id is immutable; replace_one must not try to change it.
    replacement.remove("_id");
    let result = collection
        .replace_one(doc! { "_id": parse_id(id)? }, replacement)
        .await?;
    Ok(serde_json::json!({
        "matched": result.matched_count,
        "modified": result.modified_count,
    }))
}

pub async fn delete_doc(
    state: &AppState,
    request: MongoWriteRequest,
) -> AppResult<serde_json::Value> {
    ensure_namespace(&request.database, &request.collection)?;
    ensure_writable(state, &request.connection_id)?;
    let id = request
        .id
        .as_deref()
        .ok_or_else(|| AppError::validation("A document _id is required."))?;
    let client = mongo_client(state, &request.connection_id).await?;
    let collection = client
        .database(&request.database)
        .collection::<Document>(&request.collection);
    let result = collection.delete_one(doc! { "_id": parse_id(id)? }).await?;
    Ok(serde_json::json!({ "deleted": result.deleted_count }))
}

pub async fn list_indexes(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<Vec<MongoIndex>> {
    ensure_namespace(&database, &collection)?;
    let client = mongo_client(state, &connection_id).await?;
    let coll = client.database(&database).collection::<Document>(&collection);
    let mut cursor = coll.list_indexes().await?;
    let mut out = Vec::new();
    while let Some(idx) = cursor.try_next().await? {
        let options = idx.options.unwrap_or_default();
        out.push(MongoIndex {
            name: options.name.unwrap_or_default(),
            keys: Bson::Document(idx.keys).into_relaxed_extjson(),
            unique: options.unique.unwrap_or(false),
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub async fn create_index(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
    keys: String,
    unique: bool,
) -> AppResult<serde_json::Value> {
    ensure_namespace(&database, &collection)?;
    ensure_writable(state, &connection_id)?;
    let client = mongo_client(state, &connection_id).await?;
    let coll = client.database(&database).collection::<Document>(&collection);
    let keys = parse_object(&keys, doc! {})?;
    if keys.is_empty() {
        return Err(AppError::validation(
            "Give the index at least one key, for example {\"email\":1}.",
        ));
    }
    let model = IndexModel::builder()
        .keys(keys)
        .options(IndexOptions::builder().unique(unique).build())
        .build();
    let created = coll.create_index(model).await?;
    Ok(serde_json::json!({ "name": created.index_name }))
}

/// Create a MongoDB database by creating its first collection. There is no
/// server-side createDatabase, so an "already exists" check is what gives the
/// UI a useful message.
pub async fn create_database(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<()> {
    ensure_namespace(&database, &collection)?;
    ensure_writable(state, &connection_id)?;
    let client = mongo_client(state, &connection_id).await?;
    let names = client
        .list_database_names()
        .await
        .map_err(|err| action_error("create database", &database, err))?;
    if names.iter().any(|name| name == &database) {
        return Err(AppError::validation(format!(
            "Database {database} already exists."
        )));
    }
    let existing = client
        .database(&database)
        .list_collection_names()
        .await
        .map_err(|err| action_error("create database", &database, err))?;
    if existing.iter().any(|name| name == &collection) {
        return Err(AppError::validation(format!(
            "Collection {collection} already exists."
        )));
    }
    client
        .database(&database)
        .create_collection(&collection)
        .await
        .map_err(|err| action_error("create database", &database, err))?;
    Ok(())
}

pub async fn create_collection(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<()> {
    ensure_namespace(&database, &collection)?;
    ensure_writable(state, &connection_id)?;
    let client = mongo_client(state, &connection_id).await?;
    let names = client
        .database(&database)
        .list_collection_names()
        .await
        .map_err(|err| action_error("create collection", &collection, err))?;
    if names.iter().any(|name| name == &collection) {
        return Err(AppError::validation(format!(
            "Collection {collection} already exists."
        )));
    }
    client
        .database(&database)
        .create_collection(&collection)
        .await
        .map_err(|err| action_error("create collection", &collection, err))?;
    Ok(())
}

pub async fn drop_collection(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<()> {
    ensure_namespace(&database, &collection)?;
    ensure_writable(state, &connection_id)?;
    let client = mongo_client(state, &connection_id).await?;
    let names = client
        .database(&database)
        .list_collection_names()
        .await
        .map_err(|err| action_error("drop collection", &collection, err))?;
    if !names.iter().any(|name| name == &collection) {
        return Err(AppError::not_found(format!(
            "Collection {collection} not found."
        )));
    }
    client
        .database(&database)
        .collection::<Document>(&collection)
        .drop()
        .await
        .map_err(|err| action_error("drop collection", &collection, err))?;
    Ok(())
}

/// Rename a collection inside the same database. MongoDB's rename command is
/// admin-only, refuses views/time-series, and cannot rename across databases
/// for a regular user, so this deliberately stays inside one database.
pub async fn rename_collection(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
    new_name: String,
) -> AppResult<()> {
    ensure_namespace(&database, &collection)?;
    ensure_namespace(&database, &new_name)?;
    ensure_writable(state, &connection_id)?;
    if collection == new_name {
        return Err(AppError::validation("Enter a different name."));
    }
    let client = mongo_client(state, &connection_id).await?;

    let mut cursor = client
        .database(&database)
        .list_collections()
        .await
        .map_err(|err| action_error("rename collection", &collection, err))?;
    let mut source_type = None;
    while let Some(spec) = cursor.try_next().await? {
        if spec.name == collection {
            source_type = Some(spec.collection_type);
            break;
        }
    }
    match source_type {
        None => {
            return Err(AppError::not_found(format!(
                "Collection {collection} not found."
            )))
        }
        Some(CollectionType::View) | Some(CollectionType::Timeseries) => {
            return Err(AppError::validation(
                "Views and time-series collections cannot be renamed.",
            ))
        }
        _ => {}
    }

    let names = client
        .database(&database)
        .list_collection_names()
        .await
        .map_err(|err| action_error("rename collection", &collection, err))?;
    if names.iter().any(|name| name == &new_name) {
        return Err(AppError::validation(format!(
            "Collection {new_name} already exists."
        )));
    }

    client
        .database("admin")
        .run_command(doc! {
            "renameCollection": format!("{database}.{collection}"),
            "to": format!("{database}.{new_name}"),
        })
        .await
        .map_err(|err| action_error("rename collection", &collection, err))?;
    Ok(())
}

/// Drop a whole MongoDB database. MongoDB has no create-database command, but
/// it does have dropDatabase; system databases are never offered here.
pub async fn drop_database(
    state: &AppState,
    connection_id: String,
    database: String,
) -> AppResult<()> {
    ensure_database_name(&database)?;
    ensure_drop_allowed(&database)?;
    ensure_writable(state, &connection_id)?;
    let client = mongo_client(state, &connection_id).await?;
    let names = client
        .list_database_names()
        .await
        .map_err(|err| action_error("drop database", &database, err))?;
    if !names.iter().any(|name| name == &database) {
        return Err(AppError::not_found(format!(
            "Database {database} not found."
        )));
    }
    client
        .database(&database)
        .drop()
        .await
        .map_err(|err| action_error("drop database", &database, err))?;
    Ok(())
}

// --------------------------------------------------------------- Tauri shell
// Thin wrappers with the exact command names from docs/contract.md.

#[tauri::command]
pub async fn mongo_find(
    state: State<'_, AppState>,
    request: MongoFindRequest,
) -> AppResult<MongoPage> {
    find_docs(&state, request).await
}

#[tauri::command]
pub async fn mongo_insert(
    state: State<'_, AppState>,
    request: MongoWriteRequest,
) -> AppResult<serde_json::Value> {
    insert_doc(&state, request).await
}

#[tauri::command]
pub async fn mongo_update(
    state: State<'_, AppState>,
    request: MongoWriteRequest,
) -> AppResult<serde_json::Value> {
    update_doc(&state, request).await
}

#[tauri::command]
pub async fn mongo_delete(
    state: State<'_, AppState>,
    request: MongoWriteRequest,
) -> AppResult<serde_json::Value> {
    delete_doc(&state, request).await
}

#[tauri::command]
pub async fn mongo_list_indexes(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<Vec<MongoIndex>> {
    list_indexes(&state, connection_id, database, collection).await
}

#[tauri::command]
pub async fn mongo_create_index(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
    keys: String,
    unique: bool,
) -> AppResult<serde_json::Value> {
    create_index(&state, connection_id, database, collection, keys, unique).await
}

#[tauri::command]
pub async fn mongo_create_collection(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<()> {
    create_collection(&state, connection_id, database, collection).await
}

#[tauri::command]
pub async fn mongo_create_database(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<()> {
    create_database(&state, connection_id, database, collection).await
}

#[tauri::command]
pub async fn mongo_drop_collection(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
) -> AppResult<()> {
    drop_collection(&state, connection_id, database, collection).await
}

#[tauri::command]
pub async fn mongo_drop_database(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
) -> AppResult<()> {
    drop_database(&state, connection_id, database).await
}

#[tauri::command]
pub async fn mongo_rename_collection(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
    new_name: String,
) -> AppResult<()> {
    rename_collection(&state, connection_id, database, collection, new_name).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use mongodb::bson::oid::ObjectId;

    #[test]
    fn empty_filter_uses_default() {
        assert!(parse_object("", doc! {}).unwrap().is_empty());
        assert!(parse_object("   ", doc! {}).unwrap().is_empty());
    }

    #[test]
    fn filter_parses_operators() {
        let filter = parse_object(r#"{"age":{"$gt":30},"name":"a"}"#, doc! {}).unwrap();
        assert_eq!(filter.get_document("age").unwrap().get_i32("$gt").unwrap(), 30);
        assert_eq!(filter.get_str("name").unwrap(), "a");
    }

    #[test]
    fn filter_rejects_non_object_and_bad_json() {
        assert_eq!(parse_object("[1,2]", doc! {}).unwrap_err().code, "validation");
        assert_eq!(parse_object("{oops", doc! {}).unwrap_err().code, "validation");
    }

    #[test]
    fn id_parses_object_id_extended_json() {
        let raw = r#"{"$oid":"507f1f77bcf86cd799439011"}"#;
        let parsed = parse_id(raw).unwrap();
        assert!(matches!(parsed, Bson::ObjectId(_)));
        assert_eq!(
            id_text(&parsed),
            "507f1f77bcf86cd799439011".to_string()
        );
    }

    #[test]
    fn id_parses_scalars() {
        assert_eq!(parse_id("42").unwrap(), Bson::Int32(42));
        assert_eq!(parse_id("\"abc\"").unwrap(), Bson::String("abc".into()));
        assert_eq!(parse_id("").unwrap_err().code, "validation");
        assert_eq!(parse_id("null").unwrap_err().code, "validation");
    }

    #[test]
    fn inserted_id_text_is_readable() {
        let oid = ObjectId::parse_str("507f1f77bcf86cd799439011").unwrap();
        assert_eq!(id_text(&Bson::ObjectId(oid)), "507f1f77bcf86cd799439011");
        assert_eq!(id_text(&Bson::String("abc".into())), "abc");
        assert_eq!(id_text(&Bson::Int64(9007199254740993)), "9007199254740993");
    }

    #[test]
    fn namespace_validation() {
        assert!(ensure_namespace("db", "coll").is_ok());
        assert_eq!(ensure_namespace("", "coll").unwrap_err().code, "validation");
        assert_eq!(ensure_namespace("db", " ").unwrap_err().code, "validation");
        assert_eq!(
            ensure_namespace("bad.db", "coll").unwrap_err().code,
            "validation"
        );
        assert_eq!(
            ensure_namespace(&"x".repeat(64), "coll").unwrap_err().code,
            "validation"
        );
    }

    #[test]
    fn drop_guard_rejects_system_databases() {
        for database in ["admin", "config", "local"] {
            let err = ensure_drop_allowed(database).unwrap_err();
            assert_eq!(err.code, "validation");
            assert!(err.message.contains("system database"));
        }
        assert!(ensure_drop_allowed("keizdb").is_ok());
    }

    #[test]
    fn database_name_rules() {
        assert!(ensure_database_name("keizdb").is_ok());
        assert_eq!(
            ensure_database_name("").unwrap_err().message,
            "Database name is required."
        );
        assert_eq!(
            ensure_database_name("my db").unwrap_err().message,
            "Database names cannot contain spaces."
        );
        assert_eq!(
            ensure_database_name("bad/name").unwrap_err().code,
            "validation"
        );
        assert_eq!(
            ensure_database_name(&"x".repeat(64)).unwrap_err().code,
            "validation"
        );
    }

    #[test]
    fn collection_rules_use_the_namespace_budget() {
        assert!(ensure_namespace("keizdb", "events").is_ok());
        for bad in ["a$b", "system.views"] {
            assert_eq!(ensure_namespace("keizdb", bad).unwrap_err().code, "validation");
        }
        assert_eq!(
            ensure_namespace("keizdb", "a\0b").unwrap_err().code,
            "validation"
        );

        let exactly_255 = "x".repeat(255 - "keizdb".len() - 1);
        assert!(ensure_namespace("keizdb", &exactly_255).is_ok());
        let over_255 = "x".repeat(256 - "keizdb".len() - 1);
        assert_eq!(
            ensure_namespace("keizdb", &over_255).unwrap_err().code,
            "validation"
        );
    }
}

pub async fn drop_index(
    state: &AppState,
    connection_id: String,
    database: String,
    collection: String,
    name: String,
) -> AppResult<()> {
    ensure_writable(state, &connection_id)?;
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::validation("Index name is required."));
    }
    if name == "_id_" {
        return Err(AppError::validation("The _id index cannot be dropped."));
    }
    let client = mongo_client(state, &connection_id).await?;
    client
        .database(&database)
        .collection::<Document>(&collection)
        .drop_index(name)
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn mongo_drop_index(
    state: State<'_, AppState>,
    connection_id: String,
    database: String,
    collection: String,
    name: String,
) -> AppResult<()> {
    drop_index(&state, connection_id, database, collection, name).await
}
