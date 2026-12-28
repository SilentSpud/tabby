//! Config CRUD, always scoped to the owner (plan §3.5).
use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, Condition, ConnectionTrait, DatabaseConnection, DbBackend,
    EntityTrait, QueryFilter, QueryOrder, TransactionTrait,
};

use crate::entities::{config, user};
use crate::setting_changes::{self, Change, DocumentError};
use crate::{CoreError, CoreResult, util};

/// Longest config name, in characters.
pub const NAME_MAX: usize = 255;
/// Longest `last_used_with_version`, in characters.
pub const VERSION_MAX: usize = 32;

/// Fields a caller may set; `None` leaves a field as it is (or at its default on create).
#[derive(Clone, Debug, Default)]
pub struct ConfigInput {
    pub name: Option<String>,
    pub content: Option<String>,
    pub last_used_with_version: Option<Option<String>>,
}

impl ConfigInput {
    fn validate(&self) -> CoreResult<()> {
        let mut errors = BTreeMap::new();
        let mut check = |field: &str, value: Option<&str>, max: usize| {
            if let Some(v) = value
                && v.chars().count() > max
            {
                errors.insert(field.to_owned(), vec![format!("Ensure this field has no more than {max} characters.")]);
            }
        };
        check("name", self.name.as_deref(), NAME_MAX);
        check("last_used_with_version", self.last_used_with_version.as_ref().and_then(|v| v.as_deref()), VERSION_MAX);
        if errors.is_empty() { Ok(()) } else { Err(CoreError::Invalid(errors)) }
    }
}

/// `Config.save()` named a blank config after the day it was saved.
pub fn default_name() -> String {
    format!("Unnamed config ({})", util::now().format("%Y-%m-%d"))
}

/// The user's configs, by id.
pub async fn list(db: &impl ConnectionTrait, user_id: i64) -> CoreResult<Vec<config::Model>> {
    Ok(config::Entity::find()
        .filter(config::Column::UserId.eq(user_id))
        .order_by_asc(config::Column::Id)
        .all(db)
        .await?)
}

/// [`CoreError::NotFound`] unless `user_id` owns config `id`.
pub async fn get(db: &impl ConnectionTrait, user_id: i64, id: i64) -> CoreResult<config::Model> {
    config::Entity::find_by_id(id).filter(config::Column::UserId.eq(user_id)).one(db).await?.ok_or(CoreError::NotFound)
}

/// Creates a config for `user_id`; without a name or content it gets a default name and `{}`.
pub async fn create(db: &impl ConnectionTrait, user_id: i64, input: ConfigInput) -> CoreResult<config::Model> {
    input.validate()?;
    let now = util::now();
    let model = config::ActiveModel {
        user_id: Set(user_id),
        name: Set(input.name.filter(|n| !n.is_empty()).unwrap_or_else(default_name)),
        content: Set(input.content.unwrap_or_else(|| "{}".to_owned())),
        last_used_with_version: Set(input.last_used_with_version.flatten()),
        created_at: Set(now),
        modified_at: Set(now),
        ..Default::default()
    };
    Ok(model.insert(db).await?)
}

/// Saves `input` over a config. Only a changed name or content is a new revision (`modified_at`); with `expected`,
/// the write happens only while the row is still at that revision, in one conditional `UPDATE`.
pub async fn update(
    db: &impl ConnectionTrait,
    user_id: i64,
    id: i64,
    input: ConfigInput,
    expected: Option<DateTime<Utc>>,
) -> CoreResult<config::Model> {
    let existing = get(db, user_id, id).await?;
    input.validate()?;
    if expected.is_some_and(|at| at != existing.modified_at) {
        return Err(CoreError::RevisionChanged);
    }
    let name =
        input.name.map(|n| if n.is_empty() { default_name() } else { n }).unwrap_or_else(|| existing.name.clone());
    let content = input.content.unwrap_or_else(|| existing.content.clone());
    let version = input.last_used_with_version.unwrap_or_else(|| existing.last_used_with_version.clone());
    let changed = name != existing.name || content != existing.content;
    if !changed && version == existing.last_used_with_version {
        return Ok(existing);
    }
    let mut query = config::Entity::update_many()
        .col_expr(config::Column::Name, Expr::value(name))
        .col_expr(config::Column::Content, Expr::value(content))
        .col_expr(config::Column::LastUsedWithVersion, Expr::value(version))
        .filter(config::Column::Id.eq(id))
        .filter(config::Column::UserId.eq(user_id));
    if changed {
        query = query.col_expr(config::Column::ModifiedAt, Expr::value(util::now()));
    }
    if expected.is_some() {
        query = query.filter(at_revision(db.get_database_backend(), existing.modified_at));
    }
    if query.exec(db).await?.rows_affected == 0 {
        // Deleted meanwhile is a 404, anything else a newer revision
        get(db, user_id, id).await?;
        return Err(CoreError::RevisionChanged);
    }
    get(db, user_id, id).await
}

/// How often [`apply_changes`] starts over when another write lands between its read and its write.
const CHANGE_ATTEMPTS: usize = 8;

/// Applies per-setting changes to a config's document. Each attempt reads the row and writes it back with one
/// `UPDATE` conditional on the revision it read, so a concurrent write is never lost: the changes are re-applied
/// on top of it instead. Without changes the config is returned as it is.
pub async fn apply_changes(
    db: &impl ConnectionTrait,
    user_id: i64,
    id: i64,
    changes: &[Change],
    last_used_with_version: Option<Option<String>>,
) -> CoreResult<config::Model> {
    let input = ConfigInput { last_used_with_version, ..Default::default() };
    input.validate()?;
    for _ in 0..CHANGE_ATTEMPTS {
        let existing = get(db, user_id, id).await?;
        if changes.is_empty() {
            return Ok(existing);
        }
        let before = setting_changes::parse_document(&existing.content).map_err(|e| match e {
            DocumentError::Encrypted => CoreError::Conflict("encrypted"),
            DocumentError::Unreadable(_) => CoreError::Conflict("unreadable"),
        })?;
        let mut after = before.clone();
        setting_changes::apply_changes(&mut after, changes).map_err(|e| CoreError::field("changes", e.to_string()))?;
        let version = input.last_used_with_version.clone().unwrap_or_else(|| existing.last_used_with_version.clone());
        // Equal documents keep the stored text and its formatting, and are no new revision (B17)
        let changed = after != before;
        if !changed && version == existing.last_used_with_version {
            return Ok(existing);
        }
        let mut query = config::Entity::update_many()
            .col_expr(config::Column::LastUsedWithVersion, Expr::value(version))
            .filter(config::Column::Id.eq(id))
            .filter(config::Column::UserId.eq(user_id))
            .filter(at_revision(db.get_database_backend(), existing.modified_at));
        if changed {
            query = query
                .col_expr(config::Column::Content, Expr::value(setting_changes::serialize_document(&after)))
                .col_expr(config::Column::ModifiedAt, Expr::value(util::now()));
        }
        if query.exec(db).await?.rows_affected > 0 {
            return get(db, user_id, id).await;
        }
    }
    Err(CoreError::RevisionChanged)
}

/// `modified_at = at`. SQLite stores text, and rows Django wrote use its own format (`2026-01-02 03:04:05.678901`).
fn at_revision(backend: DbBackend, at: DateTime<Utc>) -> Condition {
    let same = Condition::any().add(config::Column::ModifiedAt.eq(at));
    if backend != DbBackend::Sqlite {
        return same;
    }
    let django = if at.timestamp_subsec_micros() == 0 { "%Y-%m-%d %H:%M:%S" } else { "%Y-%m-%d %H:%M:%S%.6f" };
    same.add(config::Column::ModifiedAt.eq(at.format(django).to_string()))
}

/// Deletes a config and clears any `active_config` pointing at it (Django's `SET_NULL`, done in the ORM, so
/// the database constraint doesn't do it for us).
pub async fn delete(db: &DatabaseConnection, user_id: i64, id: i64) -> CoreResult<()> {
    let txn = db.begin().await?;
    get(&txn, user_id, id).await?;
    user::Entity::update_many()
        .col_expr(user::Column::ActiveConfigId, sea_orm::sea_query::Expr::value(Option::<i64>::None))
        .filter(user::Column::ActiveConfigId.eq(id))
        .exec(&txn)
        .await?;
    config::Entity::delete_by_id(id).exec(&txn).await?;
    txn.commit().await?;
    Ok(())
}
