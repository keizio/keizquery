//! Live smoke tests against the Docker databases.
//! Run with: cargo test --lib smoke -- --ignored --nocapture
//! They are ignored by default so the normal test suite needs no Docker.

use std::time::{Duration, Instant};

use crate::db::{self, PoolKind};
use crate::state::AppState;
use crate::types::*;
use crate::{ddl, query, schema};

async fn state_with(
    label: &str,
    dialect: Dialect,
    port: u16,
    database: &str,
    user: &str,
    password: Option<&str>,
) -> AppState {
    let dir = std::env::temp_dir().join(format!(
        "keizq-smoke-{label}-{}",
        uuid::Uuid::new_v4()
    ));
    let state = AppState::load(dir).expect("state");
    let profile = ConnectionProfile {
        id: label.to_string(),
        name: label.to_string(),
        dialect,
        host: "127.0.0.1".to_string(),
        port,
        username: user.to_string(),
        database: Some(database.to_string()),
        ssl: SslMode::Disable,
        color: None,
        read_only: false,
        created_at: chrono::Utc::now().to_rfc3339(),
        connection_string: None,
        ssh: None,
    };
    state.profiles.upsert(profile.clone(), None).expect("profile");

    let mut last_err = String::new();
    for _ in 0..15 {
        match db::build_pool(&profile, password).await {
            Ok(kind) => {
                state.pools.lock().unwrap().insert(
                    label.to_string(),
                    db::PoolEntry {
                        kind,
                        last_used: Instant::now(),
                    },
                );
                return state;
            }
            Err(err) => {
                last_err = err.message;
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    panic!("{label} not reachable: {last_err}");
}

fn text(v: &str) -> Cell {
    Cell::Text { v: v.to_string() }
}

fn design(name: &str) -> TableDesign {
    TableDesign {
        name: name.to_string(),
        original_name: None,
        columns: vec![
            ColumnDesign {
                name: "id".into(),
                original_name: None,
                type_name: "int".into(),
                nullable: false,
                default_value: None,
                primary_key: true,
                auto_increment: true,
                unique: false,
                comment: None,
            },
            ColumnDesign {
                name: "name".into(),
                original_name: None,
                type_name: "varchar(50)".into(),
                nullable: false,
                default_value: None,
                primary_key: false,
                auto_increment: false,
                unique: false,
                comment: None,
            },
            ColumnDesign {
                name: "note".into(),
                original_name: None,
                type_name: "text".into(),
                nullable: true,
                default_value: None,
                primary_key: false,
                auto_increment: false,
                unique: false,
                comment: None,
            },
        ],
        indexes: vec![],
        comment: None,
        engine: Some("InnoDB".into()),
        charset: Some("utf8mb4".into()),
    }
}

async fn crud_roundtrip(state: &AppState, id: &str, database: &str, table: &str) {
    let dialect = db::profile(state, id).expect("profile").dialect;
    let drop = format!(
        "DROP TABLE IF EXISTS {}",
        query::qualify(dialect, database, table)
    );
    query::execute(state, id, database, &drop, None)
        .await
        .expect("cleanup");

    let preview = ddl::preview_design(state, id, database, &design(table))
        .await
        .expect("preview");
    assert!(!preview.statements.is_empty());
    ddl::apply_design(state, id, database, &design(table))
        .await
        .expect("create");

    let mut schema = schema::get_table_schema(state, id, database, table)
        .await
        .expect("schema");
    assert_eq!(schema.columns.len(), 3);
    assert!(schema.columns[0].primary_key);

    let mut values = std::collections::BTreeMap::new();
    values.insert("name".to_string(), text("alpha"));
    values.insert("note".to_string(), Cell::Null);
    let written = query::insert_row(state, id, database, table, values)
        .await
        .expect("insert");
    assert_eq!(written.affected_rows, 1);

    let mut q = RowQuery {
        limit: 50,
        offset: 0,
        order_by: vec![],
        filters: vec![],
    };
    let page = query::fetch_rows(state, id, database, table, q.clone())
        .await
        .expect("fetch");
    assert_eq!(page.rows.len(), 1);
    assert_eq!(page.total, Some(1));

    let id_cell = page.rows[0][0].clone();
    assert!(matches!(id_cell, Cell::Int { .. }), "id should be int");

    let mut key = std::collections::BTreeMap::new();
    key.insert("id".to_string(), id_cell);
    let mut updated = std::collections::BTreeMap::new();
    updated.insert("name".to_string(), text("beta"));
    let res = query::update_row(state, id, database, table, updated, key.clone())
        .await
        .expect("update");
    assert_eq!(res.affected_rows, 1);

    q.filters = vec![Filter {
        column: "name".into(),
        op: "eq".into(),
        value: Some(text("beta")),
    }];
    let filtered = query::fetch_rows(state, id, database, table, q)
        .await
        .expect("filtered");
    assert_eq!(filtered.rows.len(), 1);

    // Alter: add a column and an index.
    let mut altered = design(table);
    altered.original_name = Some(table.to_string());
    altered.columns.push(ColumnDesign {
        name: "qty".into(),
        original_name: None,
        type_name: "int".into(),
        nullable: true,
        default_value: None,
        primary_key: false,
        auto_increment: false,
        unique: false,
        comment: None,
    });
    altered.indexes.push(IndexDesign {
        name: format!("idx_{table}_name"),
        columns: vec!["name".into()],
        unique: false,
    });
    altered.engine = None;
    altered.charset = None;
    ddl::apply_design(state, id, database, &altered)
        .await
        .expect("alter");
    schema = schema::get_table_schema(state, id, database, table)
        .await
        .expect("schema after alter");
    assert!(schema.columns.iter().any(|c| c.name == "qty"));
    assert!(schema
        .indexes
        .iter()
        .any(|i| i.name == format!("idx_{table}_name")));

    let deleted = query::delete_row(state, id, database, table, key)
        .await
        .expect("delete");
    assert_eq!(deleted.affected_rows, 1);
    let page = query::fetch_rows(
        state,
        id,
        database,
        table,
        RowQuery {
            limit: 10,
            offset: 0,
            order_by: vec![],
            filters: vec![],
        },
    )
    .await
    .expect("fetch after delete");
    assert_eq!(page.rows.len(), 0);

    schema::drop_table(state, id, database, table)
        .await
        .expect("drop");
}

#[tokio::test]
#[ignore]
async fn smoke_mysql() {
    let state = state_with("smoke-mysql", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-mysql";

    let info = db::connection_info(&state, id).await.expect("connection info");
    assert!(info.server_version.contains('8') || !info.server_version.is_empty());
    assert!(info.databases.iter().any(|d| d == "keizdb"));

    let one = query::execute(&state, id, "keizdb", "SELECT 1 AS x, 'a' AS y", None)
        .await
        .expect("select");
    assert_eq!(one.row_count, 1);
    assert_eq!(one.columns.len(), 2);

    crud_roundtrip(&state, id, "keizdb", "keiz_smoke").await;

    let objects = schema::list_objects(&state, id, "keizdb").await.expect("objects");
    assert!(
        objects.iter().all(|o| !o.name.is_empty()),
        "object names must not be empty: {objects:?}"
    );
    assert!(objects.iter().any(|o| o.name == "keiz_demo"));
    assert!(objects.iter().all(|o| o.name != "keiz_smoke"));

    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_mariadb() {
    let state = state_with("smoke-mariadb", Dialect::Mariadb, 13307, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-mariadb";
    let info = db::connection_info(&state, id).await.expect("connection info");
    assert!(info.databases.iter().any(|d| d == "keizdb"));
    let one = query::execute(&state, id, "keizdb", "SELECT 2 AS x", None)
        .await
        .expect("select");
    assert_eq!(one.row_count, 1);
    crud_roundtrip(&state, id, "keizdb", "keiz_smoke_maria").await;
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_postgres() {
    let state = state_with("smoke-pg", Dialect::Postgres, 15432, "keizdb", "postgres", Some("rootpw")).await;
    let id = "smoke-pg";
    let info = db::connection_info(&state, id).await.expect("connection info");
    assert!(!info.server_version.is_empty());
    assert!(info.databases.iter().any(|d| d == "public"));
    let one = query::execute(&state, id, "public", "SELECT 3 AS x", None)
        .await
        .expect("select");
    assert_eq!(one.row_count, 1);
    crud_roundtrip(&state, id, "public", "keiz_smoke_pg").await;
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_read_only_blocks_writes() {
    let state = state_with("smoke-ro", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-ro";
    let mut profile = state.profiles.get(id).expect("profile");
    profile.read_only = true;
    state.profiles.upsert(profile, None).expect("update");
    let err = query::execute(&state, id, "keizdb", "CREATE TABLE nope (id int)", None)
        .await
        .expect_err("must fail");
    assert_eq!(err.code, "validation");
    assert!(err.message.contains("read-only"));
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

// Silence unused import warning for PoolKind in builds without DB tests.
#[allow(dead_code)]
fn _pool_kind(_: PoolKind) {}

#[tokio::test]
#[ignore]
async fn smoke_mongo_crud() {
    use crate::mongo;
    let state = state_with("smoke-mongo", Dialect::Mongodb, 17017, "keizdb", "", None).await;
    let id = "smoke-mongo";
    let coll = "keiz_smoke_docs";
    let _ = mongo::drop_collection(&state, id.into(), "keizdb".into(), coll.into()).await;

    let inserted = mongo::insert_doc(
        &state,
        MongoWriteRequest {
            connection_id: id.into(),
            database: "keizdb".into(),
            collection: coll.into(),
            id: None,
            doc: r#"{"name":"alpha","n":1,"flag":true}"#.into(),
        },
    )
    .await
    .expect("insert");
    assert!(inserted.get("insertedId").and_then(|v| v.as_str()).is_some());

    let page = mongo::find_docs(
        &state,
        MongoFindRequest {
            connection_id: id.into(),
            database: "keizdb".into(),
            collection: coll.into(),
            filter: String::new(),
            sort: String::new(),
            limit: 50,
            skip: 0,
        },
    )
    .await
    .expect("find");
    assert_eq!(page.total, 1);
    assert_eq!(page.docs.len(), 1);
    assert_eq!(page.docs[0]["name"], "alpha");

    let id_json = serde_json::to_string(&page.docs[0]["_id"]).unwrap();
    let updated = mongo::update_doc(
        &state,
        MongoWriteRequest {
            connection_id: id.into(),
            database: "keizdb".into(),
            collection: coll.into(),
            id: Some(id_json.clone()),
            doc: r#"{"name":"beta","n":2}"#.into(),
        },
    )
    .await
    .expect("update");
    assert_eq!(updated["matched"], 1);

    let filtered = mongo::find_docs(
        &state,
        MongoFindRequest {
            connection_id: id.into(),
            database: "keizdb".into(),
            collection: coll.into(),
            filter: r#"{"name":"beta"}"#.into(),
            sort: r#"{"n":-1}"#.into(),
            limit: 50,
            skip: 0,
        },
    )
    .await
    .expect("filtered");
    assert_eq!(filtered.total, 1);

    let indexes = mongo::list_indexes(&state, id.into(), "keizdb".into(), coll.into())
        .await
        .expect("indexes");
    assert!(indexes.iter().any(|i| i.name == "_id_"));

    let created = mongo::create_index(
        &state,
        id.into(),
        "keizdb".into(),
        coll.into(),
        r#"{"n":1}"#.into(),
        false,
    )
    .await
    .expect("create index");
    assert!(created.get("name").is_some());

    mongo::drop_index(&state, id.into(), "keizdb".into(), coll.into(), "n_1".into())
        .await
        .expect("drop index");
    let indexes = mongo::list_indexes(&state, id.into(), "keizdb".into(), coll.into())
        .await
        .expect("indexes after drop");
    assert!(!indexes.iter().any(|i| i.name == "n_1"));

    let deleted = mongo::delete_doc(
        &state,
        MongoWriteRequest {
            connection_id: id.into(),
            database: "keizdb".into(),
            collection: coll.into(),
            id: Some(id_json),
            doc: String::new(),
        },
    )
    .await
    .expect("delete");
    assert_eq!(deleted["deleted"], 1);

    mongo::drop_collection(&state, id.into(), "keizdb".into(), coll.into())
        .await
        .expect("drop");
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_transfer_roundtrip() {
    use crate::transfer;
    let state = state_with("smoke-transfer", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-transfer";
    let db = "keizdb";
    let src = "keiz_tr_src";
    let copy = "keiz_tr_copy";

    for t in [src, copy] {
        let _ = query::execute(
            &state,
            id,
            db,
            &format!("DROP TABLE IF EXISTS `keizdb`.`{t}`"),
            None,
        )
        .await;
    }

    ddl::apply_design(&state, id, db, &design(src))
        .await
        .expect("create source");
    for name in ["one", "two", "three"] {
        let mut values = std::collections::BTreeMap::new();
        values.insert("name".to_string(), text(name));
        values.insert("note".to_string(), text("with,comma and \"quote\""));
        query::insert_row(&state, id, db, src, values)
            .await
            .expect("seed");
    }

    let dir = std::env::temp_dir().join(format!("keizq-transfer-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let csv_path = dir.join("rows.csv");
    let json_path = dir.join("rows.json");

    let exported = transfer::export(
        &state,
        ExportRequest {
            connection_id: id.into(),
            database: db.into(),
            table: src.into(),
            format: "csv".into(),
            path: csv_path.to_string_lossy().to_string(),
            delimiter: ",".into(),
            include_header: true,
            limit: None,
        },
    )
    .await
    .expect("csv export");
    assert_eq!(exported.rows, 3);
    assert!(exported.bytes > 0);

    let imported = transfer::import(
        &state,
        ImportRequest {
            connection_id: id.into(),
            database: db.into(),
            table: copy.into(),
            format: "csv".into(),
            path: csv_path.to_string_lossy().to_string(),
            delimiter: ",".into(),
            has_header: true,
            mode: "append".into(),
            create_table: true,
        },
    )
    .await
    .expect("csv import");
    assert_eq!(imported.inserted, 3);
    assert!(imported.created_table);

    let page = query::fetch_rows(
        &state,
        id,
        db,
        copy,
        RowQuery {
            limit: 50,
            offset: 0,
            order_by: vec![],
            filters: vec![],
        },
    )
    .await
    .expect("read copy");
    assert_eq!(page.total, Some(3));

    transfer::export(
        &state,
        ExportRequest {
            connection_id: id.into(),
            database: db.into(),
            table: src.into(),
            format: "json".into(),
            path: json_path.to_string_lossy().to_string(),
            delimiter: ",".into(),
            include_header: true,
            limit: Some(2),
        },
    )
    .await
    .expect("json export");
    let json_text = std::fs::read_to_string(&json_path).unwrap();
    assert!(json_text.trim_start().starts_with('['));

    for t in [src, copy] {
        let _ = query::execute(
            &state,
            id,
            db,
            &format!("DROP TABLE IF EXISTS `keizdb`.`{t}`"),
            None,
        )
        .await;
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_sql_database_admin() {
    // MySQL / MariaDB path.
    let state = state_with("smoke-dbadmin-my", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-dbadmin-my";
    let name = "keiz_createdb";
    let _ = schema::drop_database_impl(&state, id, name).await;
    schema::create_database_impl(&state, id, name)
        .await
        .expect("create database");
    let dbs = db::list_databases(&db::pool_for(&state, id).await.expect("pool"))
        .await
        .expect("list");
    assert!(dbs.iter().any(|d| d == name));
    let dup = schema::create_database_impl(&state, id, name)
        .await
        .expect_err("duplicate must fail");
    assert_eq!(dup.code, "db");
    schema::drop_database_impl(&state, id, name)
        .await
        .expect("drop database");
    let dbs = db::list_databases(&db::pool_for(&state, id).await.expect("pool"))
        .await
        .expect("list after drop");
    assert!(!dbs.iter().any(|d| d == name));

    let mut profile = state.profiles.get(id).expect("profile");
    profile.read_only = true;
    state.profiles.upsert(profile, None).expect("read-only profile");
    let refused = schema::create_database_impl(&state, id, "keiz_nope")
        .await
        .expect_err("read-only must refuse");
    assert_eq!(refused.code, "validation");
    let _ = std::fs::remove_dir_all(&state.data_dir);

    // PostgreSQL uses schemas for the same UI concept.
    let state = state_with("smoke-dbadmin-pg", Dialect::Postgres, 15432, "keizdb", "postgres", Some("rootpw")).await;
    let id = "smoke-dbadmin-pg";
    let name = "keiz_schema";
    let _ = schema::drop_database_impl(&state, id, name).await;
    schema::create_database_impl(&state, id, name)
        .await
        .expect("create schema");
    let dbs = db::list_databases(&db::pool_for(&state, id).await.expect("pool"))
        .await
        .expect("list schemas");
    assert!(dbs.iter().any(|d| d == name));
    schema::drop_database_impl(&state, id, name)
        .await
        .expect("drop schema");
    let dbs = db::list_databases(&db::pool_for(&state, id).await.expect("pool"))
        .await
        .expect("list schemas after drop");
    assert!(!dbs.iter().any(|d| d == name));
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

async fn add_profile(
    state: &AppState,
    id: &str,
    dialect: Dialect,
    port: u16,
    database: &str,
    user: &str,
    password: Option<&str>,
) {
    let profile = ConnectionProfile {
        id: id.to_string(),
        name: id.to_string(),
        dialect,
        host: "127.0.0.1".to_string(),
        port,
        username: user.to_string(),
        database: Some(database.to_string()),
        ssl: SslMode::Disable,
        color: None,
        read_only: false,
        created_at: chrono::Utc::now().to_rfc3339(),
        connection_string: None,
        ssh: None,
    };
    state.profiles.upsert(profile.clone(), None).expect("second profile");
    let kind = db::build_pool(&profile, password).await.expect("second pool");
    state.pools.lock().unwrap().insert(
        id.to_string(),
        db::PoolEntry {
            kind,
            last_used: Instant::now(),
        },
    );
}

#[tokio::test]
#[ignore]
async fn smoke_table_transfer() {
    use crate::datatransfer;
    let state = state_with("smoke-xfer", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    add_profile(&state, "smoke-xfer-target", Dialect::Mariadb, 13307, "keizdb", "root", Some("rootpw")).await;

    let source = "keiz_xfer_src";
    let target = "keiz_xfer_dst";
    for (conn, table) in [("smoke-xfer", source), ("smoke-xfer-target", target)] {
        let dialect = db::profile(&state, conn).unwrap().dialect;
        let _ = query::execute(
            &state,
            conn,
            "keizdb",
            &format!(
                "DROP TABLE IF EXISTS {}",
                query::qualify(dialect, "keizdb", table)
            ),
            None,
        )
        .await;
    }

    ddl::apply_design(&state, "smoke-xfer", "keizdb", &design(source))
        .await
        .expect("source table");
    for name in ["one", "two", "three"] {
        let mut values = std::collections::BTreeMap::new();
        values.insert("name".to_string(), text(name));
        values.insert("note".to_string(), Cell::Null);
        query::insert_row(&state, "smoke-xfer", "keizdb", source, values)
            .await
            .expect("seed");
    }

    let request = TransferRequest {
        source_connection_id: "smoke-xfer".into(),
        source_database: "keizdb".into(),
        source_table: source.into(),
        target_connection_id: "smoke-xfer-target".into(),
        target_database: "keizdb".into(),
        target_table: target.into(),
        mode: "append".into(),
        create_table: true,
    };
    let first = datatransfer::transfer(&state, &request)
        .await
        .expect("transfer");
    assert_eq!(first.rows, 3);
    assert!(first.created_table);

    let page = query::fetch_rows(
        &state,
        "smoke-xfer-target",
        "keizdb",
        target,
        RowQuery { limit: 50, offset: 0, order_by: vec![], filters: vec![] },
    )
    .await
    .expect("target rows");
    assert_eq!(page.total, Some(3));

    let mut truncate = request.clone();
    truncate.mode = "truncate".into();
    truncate.create_table = false;
    let second = datatransfer::transfer(&state, &truncate)
        .await
        .expect("truncate transfer");
    assert_eq!(second.rows, 3);
    let page = query::fetch_rows(
        &state,
        "smoke-xfer-target",
        "keizdb",
        target,
        RowQuery { limit: 50, offset: 0, order_by: vec![], filters: vec![] },
    )
    .await
    .expect("target rows after truncate");
    assert_eq!(page.total, Some(3));

    for (conn, table) in [("smoke-xfer", source), ("smoke-xfer-target", target)] {
        let dialect = db::profile(&state, conn).unwrap().dialect;
        let _ = query::execute(
            &state,
            conn,
            "keizdb",
            &format!(
                "DROP TABLE IF EXISTS {}",
                query::qualify(dialect, "keizdb", table)
            ),
            None,
        )
        .await;
    }
    let _ = std::fs::remove_dir_all(&state.data_dir);
}
