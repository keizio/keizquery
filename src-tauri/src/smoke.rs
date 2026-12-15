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
        ssl_files: None,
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
                let database = if profile.dialect == Dialect::Postgres {
                    profile
                        .database
                        .clone()
                        .unwrap_or_else(|| "postgres".to_string())
                } else {
                    String::new()
                };
                state.pools.lock().unwrap().insert(
                    db::PoolKey {
                        connection_id: label.to_string(),
                        database,
                    },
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
        foreign_keys: vec![],
        comment: None,
        engine: Some("InnoDB".into()),
        charset: Some("utf8mb4".into()),
    }
}

async fn crud_roundtrip(state: &AppState, id: &str, database: &str, namespace: &str, table: &str) {
    let dialect = db::profile(state, id).expect("profile").dialect;
    let drop = format!(
        "DROP TABLE IF EXISTS {}",
        query::qualify(dialect, namespace, table)
    );
    query::execute(state, id, database, namespace, &drop, None)
        .await
        .expect("cleanup");

    let preview = ddl::preview_design(state, id, database, namespace, &design(table))
        .await
        .expect("preview");
    assert!(!preview.statements.is_empty());
    ddl::apply_design(state, id, database, namespace, &design(table))
        .await
        .expect("create");

    let mut table_schema = schema::get_table_schema(state, id, database, namespace, table)
        .await
        .expect("schema");
    assert_eq!(table_schema.columns.len(), 3);
    assert!(table_schema.columns[0].primary_key);

    let mut values = std::collections::BTreeMap::new();
    values.insert("name".to_string(), text("alpha"));
    values.insert("note".to_string(), Cell::Null);
    let written = query::insert_row(state, id, database, namespace, table, values)
        .await
        .expect("insert");
    assert_eq!(written.affected_rows, 1);

    let mut q = RowQuery {
        limit: 50,
        offset: 0,
        order_by: vec![],
        filters: vec![],
    };
    let page = query::fetch_rows(state, id, database, namespace, table, q.clone())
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
    let res = query::update_row(state, id, database, namespace, table, updated, key.clone())
        .await
        .expect("update");
    assert_eq!(res.affected_rows, 1);

    q.filters = vec![Filter {
        column: "name".into(),
        op: "eq".into(),
        value: Some(text("beta")),
    }];
    let filtered = query::fetch_rows(state, id, database, namespace, table, q)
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
    ddl::apply_design(state, id, database, namespace, &altered)
        .await
        .expect("alter");
    table_schema = schema::get_table_schema(state, id, database, namespace, table)
        .await
        .expect("schema after alter");
    assert!(table_schema.columns.iter().any(|c| c.name == "qty"));
    assert!(table_schema
        .indexes
        .iter()
        .any(|i| i.name == format!("idx_{table}_name")));

    let deleted = query::delete_row(state, id, database, namespace, table, key)
        .await
        .expect("delete");
    assert_eq!(deleted.affected_rows, 1);
    let page = query::fetch_rows(
        state,
        id,
        database,
        namespace,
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

    schema::drop_table(state, id, database, namespace, table)
        .await
        .expect("drop");
}

fn live_design(schema: &TableSchema, table: &str) -> TableDesign {
    TableDesign {
        name: table.to_string(),
        original_name: Some(table.to_string()),
        columns: schema
            .columns
            .iter()
            .map(|column| ColumnDesign {
                name: column.name.clone(),
                original_name: Some(column.name.clone()),
                type_name: column.type_name.clone(),
                nullable: column.nullable,
                default_value: column.default_value.clone(),
                primary_key: column.primary_key,
                auto_increment: column.auto_increment,
                unique: false,
                comment: column.comment.clone(),
            })
            .collect(),
        indexes: schema
            .indexes
            .iter()
            .filter(|index| !index.primary)
            .map(|index| IndexDesign {
                name: index.name.clone(),
                columns: index.columns.clone(),
                unique: index.unique,
            })
            .collect(),
        foreign_keys: vec![],
        comment: schema.comment.clone(),
        engine: None,
        charset: None,
    }
}

async fn fk_roundtrip(state: &AppState, id: &str, database: &str, schema: &str) {
    let parent = "keiz_fk_parent";
    let child = "keiz_fk_child";
    let _ = schema::drop_table(state, id, database, schema, child).await;
    let _ = schema::drop_table(state, id, database, schema, parent).await;

    ddl::apply_design(state, id, database, schema, &design(parent))
        .await
        .expect("parent table");
    let mut child_design = design(child);
    child_design.columns.push(ColumnDesign {
        name: "parent_id".into(),
        original_name: None,
        type_name: "int".into(),
        nullable: true,
        default_value: None,
        primary_key: false,
        auto_increment: false,
        unique: false,
        comment: None,
    });
    child_design.foreign_keys.push(ForeignKeyDesign {
        name: "fk_child_parent".into(),
        original_name: None,
        columns: vec!["parent_id".into()],
        ref_schema: Some(schema.to_string()),
        ref_table: parent.into(),
        ref_columns: vec!["id".into()],
        on_delete: Some("SET NULL".into()),
        on_update: Some("NO ACTION".into()),
    });
    ddl::apply_design(state, id, database, schema, &child_design)
        .await
        .expect("child with foreign key");

    let loaded = schema::get_table_schema(state, id, database, schema, child)
        .await
        .expect("child schema");
    let fk = loaded
        .foreign_keys
        .iter()
        .find(|fk| fk.name == "fk_child_parent")
        .expect("foreign key loaded");
    assert_eq!(fk.ref_table, parent);
    assert_eq!(fk.ref_schema, schema);
    assert_eq!(fk.ref_columns, vec!["id".to_string()]);

    let mut without_fk = live_design(&loaded, child);
    without_fk.foreign_keys.clear();
    ddl::apply_design(state, id, database, schema, &without_fk)
        .await
        .expect("drop foreign key");
    let after = schema::get_table_schema(state, id, database, schema, child)
        .await
        .expect("schema after drop");
    assert!(after.foreign_keys.is_empty());

    schema::drop_table(state, id, database, schema, child)
        .await
        .expect("drop child");
    schema::drop_table(state, id, database, schema, parent)
        .await
        .expect("drop parent");
}

async fn rename_roundtrip(state: &AppState, id: &str, database: &str, schema: &str) {
    let old = "keiz_ren_a";
    let new = "keiz_ren_b";
    let _ = schema::drop_table(state, id, database, schema, old).await;
    let _ = schema::drop_table(state, id, database, schema, new).await;
    ddl::apply_design(state, id, database, schema, &design(old))
        .await
        .expect("rename fixture");
    let preview = crate::rename::apply_rename(
        state, id, database, schema, "table", old, new,
    )
    .await
    .expect("rename table");
    assert_eq!(preview.statements.len(), 1);
    assert!(schema::get_table_schema(state, id, database, schema, old)
        .await
        .is_err());
    assert!(schema::get_table_schema(state, id, database, schema, new)
        .await
        .is_ok());
    crate::rename::apply_rename(state, id, database, schema, "table", new, old)
        .await
        .expect("rename back");
    assert!(schema::get_table_schema(state, id, database, schema, old)
        .await
        .is_ok());
    schema::drop_table(state, id, database, schema, old)
        .await
        .expect("drop rename fixture");
}

#[tokio::test]
#[ignore]
async fn smoke_mysql() {
    let state = state_with("smoke-mysql", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-mysql";

    let info = db::connection_info(&state, id).await.expect("connection info");
    assert!(info.server_version.contains('8') || !info.server_version.is_empty());
    assert!(info.databases.iter().any(|d| d == "keizdb"));

    let one = query::execute(&state, id, "keizdb", "keizdb", "SELECT 1 AS x, 'a' AS y", None)
        .await
        .expect("select");
    assert_eq!(one.row_count, 1);
    assert_eq!(one.columns.len(), 2);

    crud_roundtrip(&state, id, "keizdb", "keizdb", "keiz_smoke").await;
    fk_roundtrip(&state, id, "keizdb", "keizdb").await;
    rename_roundtrip(&state, id, "keizdb", "keizdb").await;

    query::execute(
        &state,
        id,
        "keizdb",
        "keizdb",
        "CREATE TABLE keiz_demo (id INT PRIMARY KEY)",
        None,
    )
    .await
    .expect("fixture table");

    let objects = schema::list_objects(&state, id, "keizdb", "keizdb").await.expect("objects");
    assert!(
        objects.iter().all(|o| !o.name.is_empty()),
        "object names must not be empty: {objects:?}"
    );
    assert!(objects.iter().any(|o| o.name == "keiz_demo"));
    assert!(objects.iter().all(|o| o.name != "keiz_smoke"));

    schema::drop_table(&state, id, "keizdb", "keizdb", "keiz_demo")
        .await
        .expect("drop fixture");

    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_mariadb() {
    let state = state_with("smoke-mariadb", Dialect::Mariadb, 13307, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-mariadb";
    let info = db::connection_info(&state, id).await.expect("connection info");
    assert!(info.databases.iter().any(|d| d == "keizdb"));
    let one = query::execute(&state, id, "keizdb", "keizdb", "SELECT 2 AS x", None)
        .await
        .expect("select");
    assert_eq!(one.row_count, 1);
    crud_roundtrip(&state, id, "keizdb", "keizdb", "keiz_smoke_maria").await;
    fk_roundtrip(&state, id, "keizdb", "keizdb").await;
    rename_roundtrip(&state, id, "keizdb", "keizdb").await;
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_postgres() {
    let state = state_with("smoke-pg", Dialect::Postgres, 15432, "keizdb", "postgres", Some("rootpw")).await;
    let id = "smoke-pg";
    let info = db::connection_info(&state, id).await.expect("connection info");
    assert!(!info.server_version.is_empty());
    assert!(info.databases.iter().any(|d| d == "keizdb"));
    assert!(db::list_schemas(&state, id, "keizdb").await.expect("schemas").iter().any(|d| d == "public"));
    let one = query::execute(&state, id, "keizdb", "public", "SELECT 3 AS x", None)
        .await
        .expect("select");
    assert_eq!(one.row_count, 1);
    crud_roundtrip(&state, id, "keizdb", "public", "keiz_smoke_pg").await;
    fk_roundtrip(&state, id, "keizdb", "public").await;
    rename_roundtrip(&state, id, "keizdb", "public").await;
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_postgres_multi_database() {
    let state = state_with(
        "smoke-pg-multi",
        Dialect::Postgres,
        15432,
        "keizdb",
        "postgres",
        Some("rootpw"),
    )
    .await;
    let id = "smoke-pg-multi";
    let database = "keiz_multi";
    let schema = "app";
    let table = "keiz_multi_table";
    let _ = schema::drop_database_impl(&state, id, database).await;
    schema::create_database_impl(&state, id, database)
        .await
        .expect("create database");
    let profile = db::profile(&state, id).expect("profile");
    let kind = db::build_pool_at(
        &profile,
        Some("rootpw"),
        "127.0.0.1",
        15432,
        Some(database),
    )
    .await
    .expect("other database pool");
    state.pools.lock().unwrap().insert(
        db::PoolKey {
            connection_id: id.to_string(),
            database: database.to_string(),
        },
        db::PoolEntry {
            kind,
            last_used: Instant::now(),
        },
    );
    let dbs = db::list_databases(&db::pool_for(&state, id, None).await.expect("pool"))
        .await
        .expect("list databases");
    assert!(dbs.iter().any(|name| name == database));
    schema::create_schema_impl(&state, id, database, schema)
        .await
        .expect("create schema");
    let schemas = db::list_schemas(&state, id, database)
        .await
        .expect("list schemas");
    assert!(schemas.iter().any(|name| name == schema));

    let mut created = design(table);
    created.engine = None;
    created.charset = None;
    ddl::apply_design(&state, id, database, schema, &created)
        .await
        .expect("create table in other database");

    let mut values = std::collections::BTreeMap::new();
    values.insert("name".to_string(), text("across databases"));
    values.insert("note".to_string(), Cell::Null);
    query::insert_row(&state, id, database, schema, table, values)
        .await
        .expect("insert in other database");

    let page = query::fetch_rows(
        &state,
        id,
        database,
        schema,
        table,
        RowQuery {
            limit: 50,
            offset: 0,
            order_by: vec![],
            filters: vec![],
        },
    )
    .await
    .expect("read other database");
    assert_eq!(page.rows.len(), 1);

    let current = query::execute(
        &state,
        id,
        database,
        schema,
        "SELECT current_schema()",
        None,
    )
    .await
    .expect("current schema");
    assert_eq!(
        current.rows.first().and_then(|row| row.first()),
        Some(&text("app"))
    );

    let objects = schema::list_objects(&state, id, database, schema)
        .await
        .expect("objects");
    assert!(objects.iter().any(|object| object.name == table));

    schema::drop_schema_impl(&state, id, database, schema)
        .await
        .expect("drop schema");
    schema::drop_database_impl(&state, id, database)
        .await
        .expect("drop database");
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
    let err = query::execute(&state, id, "keizdb", "keizdb", "CREATE TABLE nope (id int)", None)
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
            db,
            &format!("DROP TABLE IF EXISTS `keizdb`.`{t}`"),
            None,
        )
        .await;
    }

    ddl::apply_design(&state, id, db, db, &design(src))
        .await
        .expect("create source");
    for name in ["one", "two", "three"] {
        let mut values = std::collections::BTreeMap::new();
        values.insert("name".to_string(), text(name));
        values.insert("note".to_string(), text("with,comma and \"quote\""));
        query::insert_row(&state, id, db, db, src, values)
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
            schema: db.into(),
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
            schema: db.into(),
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
            schema: db.into(),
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
    let dbs = db::list_databases(&db::pool_for(&state, id, None).await.expect("pool"))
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
    let dbs = db::list_databases(&db::pool_for(&state, id, None).await.expect("pool"))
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

    // PostgreSQL: databases and schemas are separate levels.
    let state = state_with("smoke-dbadmin-pg", Dialect::Postgres, 15432, "keizdb", "postgres", Some("rootpw")).await;
    let id = "smoke-dbadmin-pg";
    let database = "keiz_created_db";
    let _ = schema::drop_database_impl(&state, id, database).await;
    schema::create_database_impl(&state, id, database)
        .await
        .expect("create database");
    let dbs = db::list_databases(&db::pool_for(&state, id, None).await.expect("pool"))
        .await
        .expect("list databases");
    assert!(dbs.iter().any(|d| d == database));
    let schema_name = "keiz_schema";
    let _ = schema::drop_schema_impl(&state, id, "keizdb", schema_name).await;
    schema::create_schema_impl(&state, id, "keizdb", schema_name)
        .await
        .expect("create schema");
    let schemas = db::list_schemas(&state, id, "keizdb")
        .await
        .expect("list schemas");
    assert!(schemas.iter().any(|d| d == schema_name));
    schema::drop_schema_impl(&state, id, "keizdb", schema_name)
        .await
        .expect("drop schema");
    let schemas = db::list_schemas(&state, id, "keizdb")
        .await
        .expect("list schemas after drop");
    assert!(!schemas.iter().any(|d| d == schema_name));
    schema::drop_database_impl(&state, id, database)
        .await
        .expect("drop database");
    let dbs = db::list_databases(&db::pool_for(&state, id, None).await.expect("pool"))
        .await
        .expect("list databases after drop");
    assert!(!dbs.iter().any(|d| d == database));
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
        ssl_files: None,
        color: None,
        read_only: false,
        created_at: chrono::Utc::now().to_rfc3339(),
        connection_string: None,
        ssh: None,
    };
    state.profiles.upsert(profile.clone(), None).expect("second profile");
    let kind = db::build_pool(&profile, password).await.expect("second pool");
    let database = if profile.dialect == Dialect::Postgres {
        profile
            .database
            .clone()
            .unwrap_or_else(|| "postgres".to_string())
    } else {
        String::new()
    };
    state.pools.lock().unwrap().insert(
        db::PoolKey {
            connection_id: id.to_string(),
            database,
        },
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
            "keizdb",
            &format!(
                "DROP TABLE IF EXISTS {}",
                query::qualify(dialect, "keizdb", table)
            ),
            None,
        )
        .await;
    }

    ddl::apply_design(&state, "smoke-xfer", "keizdb", "keizdb", &design(source))
        .await
        .expect("source table");
    for name in ["one", "two", "three"] {
        let mut values = std::collections::BTreeMap::new();
        values.insert("name".to_string(), text(name));
        values.insert("note".to_string(), Cell::Null);
        query::insert_row(&state, "smoke-xfer", "keizdb", "keizdb", source, values)
            .await
            .expect("seed");
    }

    let request = TransferRequest {
        source_connection_id: "smoke-xfer".into(),
        source_database: "keizdb".into(),
        source_schema: "keizdb".into(),
        source_table: source.into(),
        target_connection_id: "smoke-xfer-target".into(),
        target_database: "keizdb".into(),
        target_schema: "keizdb".into(),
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

// ------------------------------------------------- scripts, parameters, TLS

#[tokio::test]
#[ignore]
async fn smoke_script_multi_results_mysql() {
    let state = state_with("smoke-multi-mysql", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-multi-mysql";
    let result = query::execute(&state, id, "keizdb", "keizdb", "SELECT 1 AS a; SELECT 2 AS b", None)
        .await
        .expect("script");
    assert_eq!(result.results.len(), 2);
    assert_eq!(result.results[0].row_count, 1);
    assert_eq!(result.results[1].columns[0].name, "b");
    assert!(result.error.is_none());
    assert_eq!(result.statements, 2);
    assert_eq!(result.columns[0].name, "b");

    let failure = query::execute(
        &state,
        id,
        "keizdb",
        "keizdb",
        "SELECT 1; SELECT * FROM keiz_missing_table",
        None,
    )
    .await
    .expect("partial results");
    assert_eq!(failure.results.len(), 2);
    assert_eq!(failure.results[0].row_count, 1);
    let error = failure.error.expect("statement error");
    assert_eq!(error.index, 2);
    assert_eq!(error.code, "db");
    assert!(failure.results[1].error.is_some());
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_script_multi_results_postgres() {
    let state = state_with("smoke-multi-pg", Dialect::Postgres, 15432, "keizdb", "postgres", Some("rootpw")).await;
    let id = "smoke-multi-pg";
    let result = query::execute(&state, id, "keizdb", "public", "SELECT 1 AS a; SELECT 2 AS b", None)
        .await
        .expect("script");
    assert_eq!(result.results.len(), 2);
    assert_eq!(result.results[1].columns[0].name, "b");
    assert!(result.error.is_none());
    assert_eq!(result.statements, 2);

    let failure = query::execute(
        &state,
        id,
        "keizdb",
        "public",
        "SELECT 1; SELECT * FROM keiz_missing_table",
        None,
    )
    .await
    .expect("partial results");
    assert_eq!(failure.results.len(), 2);
    assert_eq!(failure.error.expect("statement error").index, 2);
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_query_params_mysql() {
    let state = state_with("smoke-params-mysql", Dialect::Mysql, 13306, "keizdb", "root", Some("rootpw")).await;
    let id = "smoke-params-mysql";
    let params = QueryParams {
        positional: vec![Cell::Int { v: "1".into() }],
        named: std::collections::BTreeMap::from([(
            "name".to_string(),
            Cell::Text { v: "beta".into() },
        )]),
    };
    let result = query::execute_with_cancel(
        &state,
        id,
        "keizdb",
        "keizdb",
        "SELECT ? AS a; SELECT :name AS b",
        None,
        None,
        Some(&params),
    )
    .await
    .expect("parameterized script");
    assert_eq!(result.results[0].rows[0][0], Cell::Int { v: "1".into() });
    assert_eq!(result.results[1].rows[0][0], Cell::Text { v: "beta".into() });

    let scan = query::scan_parameters(Dialect::Mysql, "SELECT ? AS a; SELECT :name AS b");
    assert_eq!(scan.positional, 1);
    assert_eq!(scan.named, vec!["name".to_string()]);
    assert!(!scan.mixed);

    let missing = query::execute_with_cancel(
        &state,
        id,
        "keizdb",
        "keizdb",
        "SELECT ? AS a",
        None,
        None,
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(missing.code, "validation");
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_query_params_postgres() {
    let state = state_with("smoke-params-pg", Dialect::Postgres, 15432, "keizdb", "postgres", Some("rootpw")).await;
    let id = "smoke-params-pg";
    let params = QueryParams {
        positional: vec![Cell::Int { v: "1".into() }],
        named: std::collections::BTreeMap::from([(
            "name".to_string(),
            Cell::Text { v: "beta".into() },
        )]),
    };
    let result = query::execute_with_cancel(
        &state,
        id,
        "keizdb",
        "public",
        "SELECT $1::int AS a; SELECT :name::text AS b",
        None,
        None,
        Some(&params),
    )
    .await
    .expect("parameterized script");
    assert_eq!(result.results[0].rows[0][0], Cell::Int { v: "1".into() });
    assert_eq!(result.results[1].rows[0][0], Cell::Text { v: "beta".into() });

    let operator = query::execute(
        &state,
        id,
        "keizdb",
        "public",
        "SELECT '{\"a\": 1}'::jsonb ? 'a' AS has",
        None,
    )
    .await
    .expect("jsonb operator");
    assert_eq!(operator.rows[0][0], Cell::Bool { v: true });
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

fn tls_dir() -> Option<String> {
    std::env::var("KEIZQ_TLS_DIR")
        .ok()
        .filter(|value| !value.trim().is_empty())
}

async fn tls_state(label: &str) -> AppState {
    let dir = std::env::temp_dir().join(format!("keizq-smoke-{label}-{}", uuid::Uuid::new_v4()));
    AppState::load(dir).expect("state")
}

fn tls_profile(
    label: &str,
    dialect: Dialect,
    port: u16,
    user: &str,
    mode: SslMode,
    dir: &str,
) -> ConnectionProfile {
    ConnectionProfile {
        id: label.to_string(),
        name: label.to_string(),
        dialect,
        host: "127.0.0.1".to_string(),
        port,
        username: user.to_string(),
        database: Some("keizdb".to_string()),
        ssl: mode,
        ssl_files: Some(SslFiles {
            ca_path: Some(format!("{dir}/ca.pem")),
            client_cert_path: Some(format!("{dir}/client-cert.pem")),
            client_key_path: Some(format!("{dir}/client-key.pem")),
        }),
        color: None,
        read_only: false,
        created_at: chrono::Utc::now().to_rfc3339(),
        connection_string: None,
        ssh: None,
    }
}

#[tokio::test]
#[ignore]
async fn smoke_tls_mysql() {
    let Some(dir) = tls_dir() else {
        eprintln!("Set KEIZQ_TLS_DIR to the generated PKI directory to run the TLS tests.");
        return;
    };
    let id = "smoke-tls-mysql";
    let profile = tls_profile(id, Dialect::Mysql, 13406, "keizq_tls", SslMode::VerifyFull, &dir);
    let state = tls_state(id).await;
    state.profiles.upsert(profile.clone(), Some("rootpw")).expect("profile");

    let kind = db::build_pool(&profile, Some("rootpw")).await.expect("verify-full connects");
    drop(kind);

    let mut verify_ca = profile.clone();
    verify_ca.ssl = SslMode::VerifyCa;
    db::build_pool(&verify_ca, Some("rootpw")).await.expect("verify-ca connects");

    let mut without_cert = profile.clone();
    without_cert.ssl = SslMode::Require;
    without_cert.ssl_files = None;
    let err = db::build_pool(&without_cert, Some("rootpw")).await.err().expect("tls should fail");
    assert_eq!(err.code, "db");

    let mut wrong_ca = profile.clone();
    if let Some(files) = wrong_ca.ssl_files.as_mut() {
        files.ca_path = Some(format!("{dir}/client-cert.pem"));
    }
    let err = db::build_pool(&wrong_ca, Some("rootpw")).await.err().expect("tls should fail");
    assert_eq!(err.code, "db");
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_tls_postgres_ca() {
    let Some(dir) = tls_dir() else {
        eprintln!("Set KEIZQ_TLS_DIR to the generated PKI directory to run the TLS tests.");
        return;
    };
    let id = "smoke-tls-pg";
    let mut profile = tls_profile(id, Dialect::Postgres, 15433, "postgres", SslMode::VerifyCa, &dir);
    profile.ssl_files = Some(SslFiles {
        ca_path: Some(format!("{dir}/ca.pem")),
        client_cert_path: None,
        client_key_path: None,
    });
    let state = tls_state(id).await;
    state.profiles.upsert(profile.clone(), Some("rootpw")).expect("profile");

    db::build_pool(&profile, Some("rootpw")).await.expect("verify-ca connects");

    let mut verify_full = profile.clone();
    verify_full.ssl = SslMode::VerifyFull;
    db::build_pool(&verify_full, Some("rootpw")).await.expect("verify-full connects");

    let mut wrong_ca = profile.clone();
    if let Some(files) = wrong_ca.ssl_files.as_mut() {
        files.ca_path = Some(format!("{dir}/server-cert.pem"));
    }
    let err = db::build_pool(&wrong_ca, Some("rootpw")).await.err().expect("tls should fail");
    assert_eq!(err.code, "db");
    let _ = std::fs::remove_dir_all(&state.data_dir);
}

#[tokio::test]
#[ignore]
async fn smoke_rename_postgres_database() {
    let state = state_with(
        "smoke-rename-db",
        Dialect::Postgres,
        15432,
        "keizdb",
        "postgres",
        Some("rootpw"),
    )
    .await;
    let id = "smoke-rename-db";
    let mut maintenance = state.profiles.get(id).expect("profile");
    maintenance.database = Some("postgres".to_string());
    let maintenance_pool = db::build_pool(&maintenance, Some("rootpw"))
        .await
        .expect("maintenance pool");
    state.pools.lock().unwrap().insert(
        db::PoolKey {
            connection_id: id.to_string(),
            database: "postgres".to_string(),
        },
        db::PoolEntry {
            kind: maintenance_pool,
            last_used: Instant::now(),
        },
    );
    let old = "keiz_ren_db_a";
    let new = "keiz_ren_db_b";
    for name in [old, new] {
        query::execute(
            &state,
            id,
            "postgres",
            "public",
            &format!("DROP DATABASE IF EXISTS \"{name}\""),
            None,
        )
        .await
        .expect("cleanup database");
    }
    query::execute(
        &state,
        id,
        "postgres",
        "public",
        &format!("CREATE DATABASE \"{old}\""),
        None,
    )
    .await
    .expect("create old database");

    let preview = crate::rename::apply_rename(
        &state,
        id,
        "postgres",
        "public",
        "database",
        old,
        new,
    )
    .await
    .expect("rename database");
    assert_eq!(preview.statements.len(), 1);
    let info = db::connection_info(&state, id).await.expect("info");
    assert!(info.databases.iter().any(|database| database == new));
    assert!(info.databases.iter().all(|database| database != old));

    query::execute(
        &state,
        id,
        "postgres",
        "public",
        &format!("DROP DATABASE \"{new}\""),
        None,
    )
    .await
    .expect("drop new database");
    let _ = std::fs::remove_dir_all(&state.data_dir);
}
