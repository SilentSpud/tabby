//! Local password login (`LOCAL_LOGIN`, plan §3.4a): argon2id hashes in `app_user.password`.
//!
//! Only `$argon2id$` PHC strings are usable. Django's forms (`!…` unusable, `pbkdf2_sha256$…`, `argon2$…`) never
//! verify, so no account carried over from Django gains a password it didn't have here.
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};

use argon2::{Argon2, PasswordHasher, PasswordVerifier};
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter};

use crate::entities::user;
use crate::{CoreError, CoreResult};

/// Shortest password accepted, in characters.
pub const MIN_LENGTH: usize = 12;
/// Bytes. Hashing cost grows with the input, and nobody types more.
pub const MAX_LENGTH: usize = 1024;
const PREFIX: &str = "$argon2id$";

/// Verified against when there is no usable hash, so an unknown user costs what a wrong password does.
static DUMMY: LazyLock<String> = LazyLock::new(|| hash("dummy password for unknown users").expect("argon2 hashes"));

/// argon2 verifications run, for the tests that check unknown users take the same path.
static VERIFICATIONS: AtomicU64 = AtomicU64::new(0);

/// Argon2 verifications this process has run, so tests can see that every login attempt costs one.
pub fn verifications() -> u64 {
    VERIFICATIONS.load(Ordering::Relaxed)
}

/// Rejects what [`hash`] would refuse to store, as a field error on `password`.
pub fn check_policy(password: &str) -> CoreResult<()> {
    if password.chars().count() < MIN_LENGTH {
        return Err(CoreError::field("password", format!("Use at least {MIN_LENGTH} characters.")));
    }
    if password.len() > MAX_LENGTH {
        return Err(CoreError::field("password", format!("Use at most {MAX_LENGTH} bytes.")));
    }
    Ok(())
}

/// A fresh argon2id PHC string (OWASP's m=19 MiB, t=2, p=1), random salt. Slow on purpose: call it off the
/// async runtime.
pub fn hash(password: &str) -> CoreResult<String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| CoreError::Other(anyhow::anyhow!("hashing a password: {e}")))
}

/// Whether `stored` is a password hash that can be logged in with.
pub fn is_usable(stored: &str) -> bool {
    stored.starts_with(PREFIX)
}

/// Exactly one argon2 run whatever `stored` holds.
pub fn verify(stored: Option<&str>, password: &str) -> bool {
    VERIFICATIONS.fetch_add(1, Ordering::Relaxed);
    let (target, usable) = match stored.filter(|s| is_usable(s)) {
        Some(s) => (s, true),
        None => (DUMMY.as_str(), false),
    };
    let password = if password.len() > MAX_LENGTH { "" } else { password };
    let ok = Argon2::default().verify_password(password.as_bytes(), target).is_ok();
    ok && usable
}

/// The account behind a login attempt, by exact username as Django's `ModelBackend` matched.
pub async fn find_for_login(db: &impl ConnectionTrait, username: &str) -> CoreResult<Option<user::Model>> {
    Ok(user::Entity::find().filter(user::Column::Username.eq(username)).one(db).await?)
}

/// Checks `password` for `username` with a constant amount of hashing: unknown, inactive and password-less
/// accounts verify against `DUMMY`. Runs the hash on a blocking thread.
pub async fn authenticate(
    db: &impl ConnectionTrait,
    username: &str,
    password: &str,
) -> CoreResult<Option<user::Model>> {
    let account = find_for_login(db, username).await?;
    let stored = account.as_ref().filter(|u| u.is_active).map(|u| u.password.clone());
    let password = password.to_owned();
    let ok = tokio::task::spawn_blocking(move || verify(stored.as_deref(), &password))
        .await
        .map_err(|e| CoreError::Other(e.into()))?;
    Ok(account.filter(|_| ok))
}

/// Django's `update_last_login`.
pub async fn record_login(db: &impl ConnectionTrait, id: i64) -> CoreResult<()> {
    user::Entity::update_many()
        .col_expr(user::Column::LastLogin, sea_orm::sea_query::Expr::value(Some(crate::util::now())))
        .filter(user::Column::Id.eq(id))
        .exec(db)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_verify() {
        let h = hash("correct horse battery").unwrap();
        assert!(h.starts_with(PREFIX) && h.len() <= 128, "{h}");
        assert!(verify(Some(&h), "correct horse battery"));
        assert!(!verify(Some(&h), "correct horse batterY"));
        assert_ne!(h, hash("correct horse battery").unwrap(), "salted");
    }

    #[test]
    fn django_forms_never_verify() {
        assert!(!is_usable("!abcdef"));
        assert!(!is_usable("pbkdf2_sha256$600000$salt$hash"));
        assert!(!is_usable("argon2$argon2id$v=19$m=102400,t=2,p=8$c2FsdA$aGFzaA"));
        // The dummy's own password still fails when the account has no usable hash
        assert!(!verify(Some("!unusable"), "dummy password for unknown users"));
        assert!(!verify(None, "dummy password for unknown users"));
    }

    #[test]
    fn policy() {
        assert!(check_policy("short").is_err());
        assert!(check_policy("twelve chars").is_ok());
        assert!(check_policy(&"x".repeat(MAX_LENGTH + 1)).is_err());
    }
}
