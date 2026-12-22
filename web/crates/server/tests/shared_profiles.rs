//! Connection profiles shared through roles (upstream Eugeny/tabby-web#26): who gets which from
//! `GET /api/1/shared-profiles`, and what the admin operations refuse and audit.
mod common;

use axum::Router;
use common::*;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder,
};
use serde_json::{Value, json};
use tabby_core::audit::{self, Actor};
use tabby_core::entities::{social_auth, user};
use tabby_core::roles::{RoleFields, RuleKind};
use tabby_core::shared_profiles::{self, ProfileFields, SharedProfile};
use tabby_core::{CoreError, CoreResult, admin, util};

async fn role(db: &DatabaseConnection, name: &str) -> i64 {
    admin::add_role(db, &Actor::cli(), RoleFields { name: name.into(), ..Default::default() }).await.unwrap().id
}

fn fields(name: &str, options: Value, roles: &[i64]) -> ProfileFields {
    ProfileFields {
        name: name.into(),
        kind: "ssh".into(),
        options: options.as_object().unwrap().clone(),
        roles: roles.iter().copied().collect(),
    }
}

async fn add(db: &DatabaseConnection, name: &str, options: Value, roles: &[i64]) -> SharedProfile {
    admin::add_profile(db, &Actor::cli(), fields(name, options, roles)).await.unwrap()
}

async fn seen(app: &Router, token: Option<&str>) -> Vec<String> {
    let (status, _, body) = call(app, "GET", "/api/1/shared-profiles", token, None).await;
    assert_eq!(status, 200);
    json(&body).as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap().to_owned()).collect()
}

fn refused<T: std::fmt::Debug>(r: CoreResult<T>, field: &str) {
    match r {
        Err(CoreError::Invalid(e)) => assert!(e.contains_key(field), "{field}: {e:?}"),
        other => panic!("{field}: {other:?}"),
    }
}

#[tokio::test]
async fn roles_decide_who_gets_a_profile() {
    let e = env().await;
    let cli = Actor::cli();
    let everyone = role(&e.db, "Everyone").await;
    let dba = role(&e.db, "DBA").await;
    assert!(seen(&e.app, None).await.is_empty());

    let bastion = add(&e.db, "Bastion", json!({"host": "bastion.example.com"}), &[]).await;
    let jump = shared_profiles::app_id(bastion.id);
    let database = add(&e.db, "Database", json!({"host": "db", "port": 2222, "jumpHost": jump}), &[dba]).await;
    add(&e.db, "Demo", json!({"host": "demo.example.com", "user": "demo"}), &[everyone]).await;
    add(&e.db, "Unassigned", json!({"host": "h"}), &[]).await;

    assert_eq!(seen(&e.app, None).await, ["Demo"], "visitors have the default role");
    assert_eq!(seen(&e.app, Some(ALICE)).await, ["Demo"]);

    // Through the identity provider's groups, which is how LDAP gets here
    let alice = user::Entity::find().filter(user::Column::Username.eq("alice")).one(&e.db).await.unwrap().unwrap();
    let now = util::now();
    social_auth::ActiveModel {
        provider: Set("oidc".into()),
        uid: Set("alice".into()),
        extra_data: Set(json!({"groups": ["dba"]}).to_string()),
        user_id: Set(alice.id),
        created: Set(now),
        modified: Set(now),
        ..Default::default()
    }
    .insert(&e.db)
    .await
    .unwrap();
    let rule = RuleKind::OidcGroup { provider: "oidc".into(), group: "dba".into() };
    admin::add_role_rule(&e.db, &cli, dba, rule).await.unwrap();
    assert_eq!(seen(&e.app, Some(ALICE)).await, ["Bastion", "Database", "Demo"], "with the jump host it needs");
    assert_eq!(seen(&e.app, Some(BOB)).await, ["Demo"]);

    let (_, _, body) = call(&e.app, "GET", "/api/1/shared-profiles", Some(ALICE), None).await;
    assert_eq!(
        json(&body)[1],
        json!({
            "id": shared_profiles::app_id(database.id), "type": "ssh", "name": "Database",
            "options": {"host": "db", "port": 2222, "jumpHost": jump},
        })
    );

    // The role goes, its profiles stay but nobody sees them
    admin::remove_role(&e.db, &cli, dba).await.unwrap();
    assert_eq!(seen(&e.app, Some(ALICE)).await, ["Demo"]);
    assert!(shared_profiles::get(&e.db, database.id).await.unwrap().roles.is_empty());
}

#[tokio::test]
async fn changes_are_checked_and_audited() {
    let e = env().await;
    let cli = Actor::cli();
    let ops = role(&e.db, "Ops").await;
    let a = add(&e.db, "A", json!({"host": "a"}), &[ops]).await;
    let b = add(&e.db, "B", json!({"host": "b", "jumpHost": shared_profiles::app_id(a.id)}), &[]).await;

    refused(admin::add_profile(&e.db, &cli, fields(" A ", json!({"host": "x"}), &[])).await, "name");
    refused(admin::add_profile(&e.db, &cli, fields("  ", json!({"host": "x"}), &[])).await, "name");
    refused(admin::add_profile(&e.db, &cli, fields("C", json!({"host": "x"}), &[ops + 99])).await, "roles");
    let nowhere = json!({"host": "x", "jumpHost": "shared:9999"});
    refused(admin::add_profile(&e.db, &cli, fields("C", nowhere, &[])).await, "options");
    let round = json!({"host": "a", "jumpHost": shared_profiles::app_id(b.id)});
    refused(admin::edit_profile(&e.db, &cli, a.id, fields("A", round, &[])).await, "options");
    let telnet = ProfileFields { kind: "telnet".into(), ..fields("A", json!({"host": "a"}), &[]) };
    refused(admin::edit_profile(&e.db, &cli, a.id, telnet).await, "kind");
    refused(admin::remove_profile(&e.db, &cli, a.id).await, "options");

    let same = fields("A", json!({"host": "a"}), &[ops]);
    admin::edit_profile(&e.db, &cli, a.id, same).await.unwrap();
    let edited = admin::edit_profile(&e.db, &cli, a.id, fields("A", json!({"host": "a2"}), &[])).await.unwrap();
    assert_eq!(edited, shared_profiles::find(&e.db, "A").await.unwrap());
    admin::remove_profile(&e.db, &cli, b.id).await.unwrap();
    admin::remove_profile(&e.db, &cli, a.id).await.unwrap();
    assert!(matches!(admin::remove_profile(&e.db, &cli, a.id).await, Err(CoreError::NotFound)));

    let rows = audit::entity::Entity::find()
        .filter(audit::entity::Column::TargetType.eq("profile"))
        .order_by_asc(audit::entity::Column::Id)
        .all(&e.db)
        .await
        .unwrap();
    let actions: Vec<&str> = rows.iter().map(|r| r.action.as_str()).collect();
    // The refused changes and the one that changed nothing left no entry
    assert_eq!(actions, ["profile.add", "profile.add", "profile.edit", "profile.remove", "profile.remove"]);
    let detail: Value = serde_json::from_str(&rows[2].detail).unwrap();
    assert_eq!(detail, json!({"options": ["host"], "roles": {"old": ["Ops"], "new": []}}));
}
