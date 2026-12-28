//! Shared profiles in the admin zone and CLI: `core::shared_profiles` changes, each audited in its own transaction.
//! Like defining roles, they need a superuser.
use std::collections::BTreeSet;

use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, TransactionTrait,
};
use serde_json::{Map, Value, json};

use crate::CoreResult;
use crate::audit::{self, Actor};
use crate::roles::role;
use crate::shared_profiles::{self, ProfileFields, SharedProfile};

async fn role_names<C: ConnectionTrait>(db: &C, ids: &BTreeSet<i64>) -> CoreResult<Vec<String>> {
    let rows = role::Entity::find()
        .filter(role::Column::Id.is_in(ids.iter().copied()))
        .order_by_asc(role::Column::Name)
        .all(db)
        .await?;
    Ok(rows.into_iter().map(|r| r.name).collect())
}

/// All shared profiles, by name.
pub async fn list_profiles<C: ConnectionTrait>(db: &C) -> CoreResult<Vec<SharedProfile>> {
    shared_profiles::list(db).await
}

/// Creates a shared profile and audits it. Superusers only.
pub async fn add_profile(db: &DatabaseConnection, actor: &Actor, fields: ProfileFields) -> CoreResult<SharedProfile> {
    actor.require_superuser()?;
    let txn = db.begin().await?;
    let p = shared_profiles::create(&txn, fields).await?;
    let detail = json!({"name": p.name, "type": p.kind, "roles": role_names(&txn, &p.roles).await?});
    audit::record(&txn, actor, "profile.add", "profile", Some(p.id.to_string()), detail).await?;
    txn.commit().await?;
    Ok(p)
}

/// Replaces every field; audits the ones that changed, options by name only (a URL may hold more than an address).
pub async fn edit_profile(
    db: &DatabaseConnection,
    actor: &Actor,
    id: i64,
    fields: ProfileFields,
) -> CoreResult<SharedProfile> {
    actor.require_superuser()?;
    let txn = db.begin().await?;
    let old = shared_profiles::get(&txn, id).await?;
    let new = shared_profiles::update(&txn, id, fields).await?;
    let mut detail = Map::new();
    for (field, before, after) in [("name", &old.name, &new.name), ("type", &old.kind, &new.kind)] {
        if before != after {
            detail.insert(field.into(), json!({"old": before, "new": after}));
        }
    }
    let changed: BTreeSet<&String> =
        old.options.keys().chain(new.options.keys()).filter(|k| old.options.get(*k) != new.options.get(*k)).collect();
    if !changed.is_empty() {
        detail.insert("options".into(), json!(changed));
    }
    if old.roles != new.roles {
        let (before, after) = (role_names(&txn, &old.roles).await?, role_names(&txn, &new.roles).await?);
        detail.insert("roles".into(), json!({"old": before, "new": after}));
    }
    if !detail.is_empty() {
        audit::record(&txn, actor, "profile.edit", "profile", Some(id.to_string()), Value::Object(detail)).await?;
    }
    txn.commit().await?;
    Ok(new)
}

/// Deletes a shared profile and audits it; refused while it is another's jump host. Superusers only.
pub async fn remove_profile(db: &DatabaseConnection, actor: &Actor, id: i64) -> CoreResult<SharedProfile> {
    actor.require_superuser()?;
    let txn = db.begin().await?;
    let p = shared_profiles::remove(&txn, id).await?;
    let detail = json!({"name": p.name, "type": p.kind});
    audit::record(&txn, actor, "profile.remove", "profile", Some(id.to_string()), detail).await?;
    txn.commit().await?;
    Ok(p)
}
