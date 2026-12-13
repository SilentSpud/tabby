//! Local accounts (plan §3.4a): only an admin creates them and sets their passwords; there is no sign-up.
//!
//! All of it needs a superuser: a password is the whole account, so plain staff setting one could become anyone.
use sea_orm::{ActiveModelTrait, ActiveValue::Set, ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use sea_orm::{IntoActiveModel, PaginatorTrait, TransactionTrait};
use serde_json::json;

use super::users::{UserSummary, load, summaries};
use crate::audit::{self, Actor};
use crate::entities::{social_auth, user};
use crate::{CoreError, CoreResult, passwords, util};

const USERNAME_MAX: usize = 150;

/// Django's username rule: 1 to 150 of letters, digits and `@.+-_`.
fn check_username(name: &str) -> CoreResult<()> {
    let ok = !name.is_empty()
        && name.chars().count() <= USERNAME_MAX
        && name.chars().all(|c| c.is_alphanumeric() || "@.+-_".contains(c));
    if ok { Ok(()) } else { Err(CoreError::field("username", "Use 1 to 150 letters, digits and @ . + - _ only.")) }
}

/// A new active, non-staff user with no password and no social link yet.
pub async fn create_local_user(
    db: &DatabaseConnection,
    actor: &Actor,
    username: &str,
    email: &str,
) -> CoreResult<UserSummary> {
    actor.require_superuser()?;
    let username = username.trim();
    let email = email.trim();
    check_username(username)?;
    if email.chars().count() > 254 || (!email.is_empty() && !email.contains('@')) {
        return Err(CoreError::field("email", "Enter a valid email address."));
    }
    let txn = db.begin().await?;
    if user::Entity::find().filter(user::Column::Username.eq(username)).one(&txn).await?.is_some() {
        return Err(CoreError::field("username", "A user with that username already exists."));
    }
    let now = util::now();
    let u = user::ActiveModel {
        password: Set(util::unusable_password()),
        last_login: Set(None),
        is_superuser: Set(false),
        username: Set(username.to_owned()),
        first_name: Set(String::new()),
        last_name: Set(String::new()),
        email: Set(email.to_owned()),
        is_staff: Set(false),
        is_active: Set(true),
        date_joined: Set(now),
        active_version: Set(None),
        custom_connection_gateway: Set(None),
        custom_connection_gateway_token: Set(None),
        created_at: Set(now),
        modified_at: Set(now),
        active_config_id: Set(None),
        config_sync_token: Set(util::hash_sync_token(&util::new_sync_token())),
        force_pro: Set(false),
        ..Default::default()
    }
    .insert(&txn)
    .await?;
    audit::record(&txn, actor, "user.create", "user", Some(u.id.to_string()), json!({"username": u.username})).await?;
    txn.commit().await?;
    Ok(summaries(db, vec![u]).await?.remove(0))
}

/// Sets `id`'s password and ends their browser sessions, so whoever knew the old one is out.
pub async fn set_password(db: &DatabaseConnection, actor: &Actor, id: i64, password: &str) -> CoreResult<()> {
    actor.require_superuser()?;
    passwords::check_policy(password)?;
    let owned = password.to_owned();
    let hashed = tokio::task::spawn_blocking(move || passwords::hash(&owned))
        .await
        .map_err(|e| CoreError::Other(e.into()))??;
    let txn = db.begin().await?;
    let u = load(&txn, id).await?;
    let had = passwords::is_usable(&u.password);
    let mut m = u.into_active_model();
    m.password = Set(hashed);
    m.modified_at = Set(util::now());
    m.update(&txn).await?;
    let sessions = crate::users::end_sessions(&txn, id).await?;
    audit::record(
        &txn,
        actor,
        "user.set_password",
        "user",
        Some(id.to_string()),
        json!({"replaced": had, "sessions_ended": sessions}),
    )
    .await?;
    txn.commit().await.map_err(Into::into)
}

/// Back to Django's unusable form: the user logs in through a provider only, so one must be linked.
pub async fn clear_password(db: &DatabaseConnection, actor: &Actor, id: i64) -> CoreResult<()> {
    actor.require_superuser()?;
    let txn = db.begin().await?;
    let u = load(&txn, id).await?;
    if !passwords::is_usable(&u.password) {
        return Err(CoreError::field("password", "This user has no password."));
    }
    if social_auth::Entity::find().filter(social_auth::Column::UserId.eq(id)).count(&txn).await? == 0 {
        return Err(CoreError::field("password", "This is the user's last way to log in."));
    }
    let mut m = u.into_active_model();
    m.password = Set(util::unusable_password());
    m.modified_at = Set(util::now());
    m.update(&txn).await?;
    audit::record(&txn, actor, "user.clear_password", "user", Some(id.to_string()), json!({})).await?;
    txn.commit().await.map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usernames() {
        assert!(check_username("alice.b+c@d-e_f").is_ok());
        assert!(check_username("").is_err());
        assert!(check_username("has space").is_err());
        assert!(check_username(&"a".repeat(151)).is_err());
    }
}
