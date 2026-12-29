//! Two-step login (plan §3.4b): an authenticator app (TOTP), codes by email, and one-time recovery codes.
//!
//! Authenticator secrets are sealed with a key derived from `SECRET_KEY`, so a database dump alone can't mint
//! codes; changing `SECRET_KEY` leaves them unreadable, and recovery codes (plain hashes) or an admin reset are
//! the way back in.
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::Duration;
use rand::RngExt;
use sea_orm::sea_query::{Expr, ExprTrait};
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, Condition, ConnectionTrait, DatabaseConnection, EntityTrait,
    PaginatorTrait, QueryFilter, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use totp_rs::{Builder, Totp};

use crate::config::Settings;
use crate::entities::user;
use crate::{CoreError, CoreResult, mail, util};

/// The two-step login tables.
pub mod entity {
    /// `tabby_mfa`: one row per user.
    pub mod settings {
        use chrono::{DateTime, Utc};
        use sea_orm::entity::prelude::*;

        /// A user's second-step secrets and failure count.
        #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
        #[sea_orm(table_name = "tabby_mfa")]
        pub struct Model {
            #[sea_orm(primary_key, auto_increment = false)]
            pub user_id: i64,
            /// Sealed (see `seal`); set once enrolment is confirmed.
            #[sea_orm(column_type = "Text", nullable)]
            pub totp_secret: Option<String>,
            /// Sealed; shown to the user, waiting for its first code.
            #[sea_orm(column_type = "Text", nullable)]
            pub totp_pending: Option<String>,
            /// The last time step accepted: a code works once (RFC 6238 §5.2).
            pub totp_last_step: Option<i64>,
            pub email_enabled: bool,
            /// Wrong codes in a row, across every place that asks for one.
            pub failures: i32,
            pub last_failure: Option<DateTime<Utc>>,
            pub updated_at: DateTime<Utc>,
        }

        /// No relations.
        #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
        pub enum Relation {}

        impl ActiveModelBehavior for ActiveModel {}
    }

    /// `tabby_mfa_recovery`: recovery codes.
    pub mod recovery {
        use chrono::{DateTime, Utc};
        use sea_orm::entity::prelude::*;

        /// One recovery code.
        #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
        #[sea_orm(table_name = "tabby_mfa_recovery")]
        pub struct Model {
            #[sea_orm(primary_key)]
            pub id: i64,
            pub user_id: i64,
            /// Never the code itself.
            pub code_hash: String,
            /// Set once spent.
            pub used_at: Option<DateTime<Utc>>,
        }

        /// No relations.
        #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
        pub enum Relation {}

        impl ActiveModelBehavior for ActiveModel {}
    }

    /// `tabby_mfa_code`: emailed codes.
    pub mod code {
        use chrono::{DateTime, Utc};
        use sea_orm::entity::prelude::*;

        /// The outstanding emailed code of a user, per purpose.
        #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
        #[sea_orm(table_name = "tabby_mfa_code")]
        pub struct Model {
            #[sea_orm(primary_key, auto_increment = false)]
            pub user_id: i64,
            #[sea_orm(primary_key, auto_increment = false)]
            pub purpose: String,
            pub code_hash: String,
            pub expires_at: DateTime<Utc>,
            pub attempts: i32,
        }

        /// No relations.
        #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
        pub enum Relation {}

        impl ActiveModelBehavior for ActiveModel {}
    }
}

use entity::{code, recovery, settings as mfa};

/// What authenticator apps list the account under.
pub const ISSUER: &str = "Tabby";
/// Recovery codes issued at a time.
pub const RECOVERY_COUNT: usize = 10;
/// 160 bits, RFC 4226's recommendation.
const SECRET_BYTES: usize = 20;
/// Seconds an emailed code stays valid.
pub const CODE_TTL: i64 = 600;
/// Seconds before another code may be sent, so the form can't be used to flood a mailbox.
pub const CODE_RESEND: i64 = 60;
/// Wrong entries after which an emailed code is dead.
pub const CODE_TRIES: i32 = 5;
/// Wrong codes allowed before waits start: 30 s, doubling to an hour. Six digits need ~500k guesses.
const FREE_FAILURES: i32 = 5;
const MAX_WAIT: i64 = 3600;
/// No 0/o, 1/l/i: recovery codes get typed from paper.
const RECOVERY_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

/// Which second steps a user has on.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub totp: bool,
    pub email: bool,
    /// Unused recovery codes.
    pub recovery_left: u64,
}

impl Status {
    /// Whether logging in asks for a code.
    pub fn enabled(&self) -> bool {
        self.totp || self.email
    }
}

/// The kind of code being entered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Totp,
    Email,
    Recovery,
}

/// What an emailed code is for; a code for one never passes for the other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    /// Logging in, or confirming a change to two-step login.
    Verify,
    /// Proving the mailbox works before email codes are turned on.
    Enrol,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Purpose::Verify => "verify",
            Purpose::Enrol => "enrol",
        }
    }
}

/// An authenticator waiting for its first code. Shown once; the secret isn't stored in the clear.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TotpSetup {
    /// Base32, for typing into an app that can't scan.
    pub secret: String,
    pub otpauth_url: String,
    /// The URL as a QR code.
    pub qr_svg: String,
}

/// Reads `user_id`'s two-step state.
pub async fn status(db: &impl ConnectionTrait, user_id: i64) -> CoreResult<Status> {
    let row = mfa::Entity::find_by_id(user_id).one(db).await?;
    let recovery_left = recovery::Entity::find()
        .filter(recovery::Column::UserId.eq(user_id))
        .filter(recovery::Column::UsedAt.is_null())
        .count(db)
        .await?;
    Ok(Status {
        totp: row.as_ref().is_some_and(|r| r.totp_secret.is_some()),
        email: row.as_ref().is_some_and(|r| r.email_enabled),
        recovery_left,
    })
}

// ----- sealing -----

const SEALED: &str = "v1:";

fn cipher(secret_key: &str) -> Aes256Gcm {
    let key = Sha256::new().chain_update(b"tabby-mfa-totp-v1\0").chain_update(secret_key.as_bytes()).finalize();
    Aes256Gcm::new(&key)
}

fn seal(secret_key: &str, plain: &[u8]) -> CoreResult<String> {
    let nonce: [u8; 12] = rand::rng().random();
    let sealed = cipher(secret_key)
        .encrypt(&Nonce::from(nonce), plain)
        .map_err(|_| CoreError::Other(anyhow::anyhow!("sealing an authenticator secret failed")))?;
    Ok(format!("{SEALED}{}", STANDARD.encode([&nonce[..], &sealed].concat())))
}

fn open(secret_key: &str, sealed: &str) -> CoreResult<Vec<u8>> {
    let raw = sealed.strip_prefix(SEALED).and_then(|b| STANDARD.decode(b).ok()).filter(|r| r.len() > 12);
    let plain = raw.and_then(|raw| {
        let (nonce, body) = raw.split_first_chunk::<12>()?;
        cipher(secret_key).decrypt(&Nonce::from(*nonce), body).ok()
    });
    plain.ok_or_else(|| {
        tracing::error!("an authenticator secret can't be opened; was SECRET_KEY changed?");
        CoreError::Unavailable(
            "Your authenticator can't be checked right now. Use a recovery code, or ask an administrator.".into(),
        )
    })
}

fn totp(secret: Vec<u8>, account: &str) -> CoreResult<Totp> {
    // Defaults: SHA-1, 6 digits, 30 s, one step of skew; the only settings every authenticator app honours
    Builder::new()
        .with_secret(secret.as_slice())
        .with_account_name(account.replace(':', "_"))
        .with_issuer(Some(ISSUER))
        .build()
        .map_err(|e| CoreError::Other(anyhow::anyhow!("building a TOTP: {e:?}")))
}

fn now_secs() -> u64 {
    u64::try_from(util::now().timestamp()).unwrap_or(0)
}

fn digits_only(code: &str) -> String {
    code.chars().filter(|c| !c.is_whitespace()).collect()
}

// ----- authenticator -----

/// A fresh secret for `user`, kept pending until [`confirm_totp`]. Replaces any earlier pending one.
pub async fn begin_totp(db: &impl ConnectionTrait, settings: &Settings, user: &user::Model) -> CoreResult<TotpSetup> {
    let row = mfa::Entity::find_by_id(user.id).one(db).await?;
    if row.as_ref().is_some_and(|r| r.totp_secret.is_some()) {
        return Err(CoreError::Conflict("totp_enabled"));
    }
    let secret: [u8; SECRET_BYTES] = rand::rng().random();
    let t = totp(secret.to_vec(), &user.username)?;
    let otpauth_url = t.to_url().map_err(|e| CoreError::Other(anyhow::anyhow!("otpauth URL: {e:?}")))?;
    let qr_svg = qrcode::QrCode::new(otpauth_url.as_bytes())
        .map_err(|e| CoreError::Other(anyhow::anyhow!("QR code: {e}")))?
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(200, 200)
        .quiet_zone(true)
        .build();
    let sealed = seal(&settings.secret_key, &secret)?;
    match row {
        Some(r) => {
            let mut m: mfa::ActiveModel = r.into();
            m.totp_pending = Set(Some(sealed));
            m.updated_at = Set(util::now());
            m.update(db).await?;
        }
        None => {
            mfa::ActiveModel {
                user_id: Set(user.id),
                totp_secret: Set(None),
                totp_pending: Set(Some(sealed)),
                totp_last_step: Set(None),
                email_enabled: Set(false),
                failures: Set(0),
                last_failure: Set(None),
                updated_at: Set(util::now()),
            }
            .insert(db)
            .await?;
        }
    }
    Ok(TotpSetup { secret: t.secret().to_base32(), otpauth_url, qr_svg })
}

/// Turns the pending authenticator on once it produces a valid code. Returns fresh recovery codes when this is
/// the user's first second step.
pub async fn confirm_totp(
    db: &DatabaseConnection,
    settings: &Settings,
    user: &user::Model,
    code: &str,
) -> CoreResult<Option<Vec<String>>> {
    let txn = db.begin().await?;
    let row = mfa::Entity::find_by_id(user.id).one(&txn).await?;
    let Some(pending) = row.as_ref().and_then(|r| r.totp_pending.clone()) else {
        return Err(CoreError::Conflict("totp_not_started"));
    };
    let row = row.expect("pending came from the row");
    let had = row.totp_secret.is_some() || row.email_enabled;
    let t = totp(open(&settings.secret_key, &pending)?, &user.username)?;
    let Some(step) = t.check(&digits_only(code), now_secs()) else {
        return Err(CoreError::field("code", "That code doesn't match. Check the time on your device and try again."));
    };
    let mut m: mfa::ActiveModel = row.into();
    m.totp_secret = Set(Some(pending));
    m.totp_pending = Set(None);
    m.totp_last_step = Set(Some(step as i64));
    m.updated_at = Set(util::now());
    m.update(&txn).await?;
    let codes = if had { None } else { Some(replace_recovery(&txn, user.id).await?) };
    txn.commit().await?;
    Ok(codes)
}

/// Removes the authenticator, pending or confirmed; drops every two-step row if nothing is left on.
pub async fn disable_totp(db: &DatabaseConnection, user_id: i64) -> CoreResult<()> {
    let txn = db.begin().await?;
    mfa::Entity::update_many()
        .col_expr(mfa::Column::TotpSecret, Expr::value(Option::<String>::None))
        .col_expr(mfa::Column::TotpPending, Expr::value(Option::<String>::None))
        .col_expr(mfa::Column::TotpLastStep, Expr::value(Option::<i64>::None))
        .col_expr(mfa::Column::UpdatedAt, Expr::value(util::now()))
        .filter(mfa::Column::UserId.eq(user_id))
        .exec(&txn)
        .await?;
    drop_if_off(&txn, user_id).await?;
    txn.commit().await.map_err(Into::into)
}

// ----- email codes -----

fn code_hash(settings: &Settings, user_id: i64, purpose: Purpose, code: &str) -> String {
    // Keyed: six digits are no secret to anyone holding a bare hash
    let digest = Sha256::new()
        .chain_update(settings.secret_key.as_bytes())
        .chain_update(format!("\0{user_id}\0{}\0{code}", purpose.as_str()))
        .finalize();
    hex::encode(digest)
}

/// A new six-digit code for `purpose`, replacing any earlier one. Refused within [`CODE_RESEND`] of the last.
async fn issue_code(
    db: &impl ConnectionTrait,
    settings: &Settings,
    user_id: i64,
    purpose: Purpose,
) -> CoreResult<String> {
    let now = util::now();
    let key = (user_id, purpose.as_str().to_owned());
    if let Some(old) = code::Entity::find_by_id(key.clone()).one(db).await? {
        let sent = old.expires_at - Duration::seconds(CODE_TTL);
        if now < sent + Duration::seconds(CODE_RESEND) {
            return Err(CoreError::Conflict("code_recently_sent"));
        }
        code::Entity::delete_by_id(key).exec(db).await?;
    }
    let value = format!("{:06}", rand::rng().random_range(0..1_000_000u32));
    code::ActiveModel {
        user_id: Set(user_id),
        purpose: Set(purpose.as_str().to_owned()),
        code_hash: Set(code_hash(settings, user_id, purpose, &value)),
        expires_at: Set(now + Duration::seconds(CODE_TTL)),
        attempts: Set(0),
    }
    .insert(db)
    .await?;
    Ok(value)
}

/// One use, [`CODE_TRIES`] guesses, [`CODE_TTL`] seconds.
async fn check_code(
    db: &impl ConnectionTrait,
    settings: &Settings,
    user_id: i64,
    purpose: Purpose,
    given: &str,
) -> CoreResult<bool> {
    let key = (user_id, purpose.as_str().to_owned());
    let Some(row) = code::Entity::find_by_id(key.clone()).one(db).await? else { return Ok(false) };
    if row.expires_at <= util::now() || row.attempts >= CODE_TRIES {
        code::Entity::delete_by_id(key).exec(db).await?;
        return Ok(false);
    }
    if util::secure_eq(&row.code_hash, &code_hash(settings, user_id, purpose, &digits_only(given))) {
        // Only the request whose delete lands wins a code sent once
        return Ok(code::Entity::delete_by_id(key).exec(db).await?.rows_affected == 1);
    }
    code::Entity::update_many()
        .col_expr(code::Column::Attempts, Expr::col(code::Column::Attempts).add(1))
        .filter(code::Column::UserId.eq(user_id))
        .filter(code::Column::Purpose.eq(purpose.as_str()))
        .exec(db)
        .await?;
    Ok(false)
}

fn mailbox(settings: &Settings, user: &user::Model) -> CoreResult<()> {
    if settings.smtp.is_none() {
        return Err(CoreError::Unavailable("Email codes aren't set up on this server.".into()));
    }
    if user.email.trim().is_empty() {
        return Err(CoreError::field("email", "Your account has no email address."));
    }
    Ok(())
}

async fn mail_code(settings: &Settings, user: &user::Model, code: &str, why: &str) -> CoreResult<()> {
    let smtp = settings.smtp.as_ref().expect("checked by mailbox()");
    let body = format!(
        "Your Tabby code is {code}\n\n{why} It expires in {} minutes.\n\nIf you didn't ask for it, someone may know \
         your password: change it, or ask your administrator.\n",
        CODE_TTL / 60
    );
    mail::send(smtp, user.email.trim(), &format!("Your Tabby code: {code}"), body).await
}

/// Mails a code that proves the address works, before [`confirm_email`] turns email codes on.
pub async fn begin_email(db: &impl ConnectionTrait, settings: &Settings, user: &user::Model) -> CoreResult<()> {
    mailbox(settings, user)?;
    let code = issue_code(db, settings, user.id, Purpose::Enrol).await?;
    mail_code(settings, user, &code, "Enter it in Tabby's settings to turn on email codes.").await
}

/// Turns email codes on if `given` matches the enrolment code; returns recovery codes if any were issued.
pub async fn confirm_email(
    db: &DatabaseConnection,
    settings: &Settings,
    user: &user::Model,
    given: &str,
) -> CoreResult<Option<Vec<String>>> {
    mailbox(settings, user)?;
    let txn = db.begin().await?;
    if !check_code(&txn, settings, user.id, Purpose::Enrol, given).await? {
        // The attempt count must stick even though the change doesn't happen
        txn.commit().await?;
        return Err(CoreError::field("code", "That code doesn't match, or it has expired."));
    }
    let row = mfa::Entity::find_by_id(user.id).one(&txn).await?;
    let had = row.as_ref().is_some_and(|r| r.totp_secret.is_some() || r.email_enabled);
    match row {
        Some(r) => {
            let mut m: mfa::ActiveModel = r.into();
            m.email_enabled = Set(true);
            m.updated_at = Set(util::now());
            m.update(&txn).await?;
        }
        None => {
            mfa::ActiveModel {
                user_id: Set(user.id),
                totp_secret: Set(None),
                totp_pending: Set(None),
                totp_last_step: Set(None),
                email_enabled: Set(true),
                failures: Set(0),
                last_failure: Set(None),
                updated_at: Set(util::now()),
            }
            .insert(&txn)
            .await?;
        }
    }
    let codes = if had { None } else { Some(replace_recovery(&txn, user.id).await?) };
    txn.commit().await?;
    Ok(codes)
}

/// Turns email codes off; drops every two-step row if nothing is left on.
pub async fn disable_email(db: &DatabaseConnection, user_id: i64) -> CoreResult<()> {
    let txn = db.begin().await?;
    mfa::Entity::update_many()
        .col_expr(mfa::Column::EmailEnabled, Expr::value(false))
        .col_expr(mfa::Column::UpdatedAt, Expr::value(util::now()))
        .filter(mfa::Column::UserId.eq(user_id))
        .exec(&txn)
        .await?;
    drop_if_off(&txn, user_id).await?;
    txn.commit().await.map_err(Into::into)
}

/// Mails a login (or confirmation) code, for a user with email codes on.
pub async fn send_code(db: &impl ConnectionTrait, settings: &Settings, user: &user::Model) -> CoreResult<()> {
    if !status(db, user.id).await?.email {
        return Err(CoreError::Conflict("email_not_enabled"));
    }
    mailbox(settings, user)?;
    let code = issue_code(db, settings, user.id, Purpose::Verify).await?;
    mail_code(settings, user, &code, "Enter it to finish logging in to Tabby.").await
}

// ----- recovery codes -----

fn normalize_recovery(code: &str) -> String {
    code.chars().filter(|c| c.is_ascii_alphanumeric()).map(|c| c.to_ascii_lowercase()).collect()
}

/// Recovery codes are random enough for a plain hash, and not keyed, so they still work after a `SECRET_KEY` change.
fn recovery_hash(code: &str) -> String {
    hex::encode(Sha256::digest(normalize_recovery(code).as_bytes()))
}

fn new_recovery_code() -> String {
    let mut rng = rand::rng();
    let mut pick = || RECOVERY_ALPHABET[rng.random_range(0..RECOVERY_ALPHABET.len())] as char;
    let first: String = (0..5).map(|_| pick()).collect();
    let second: String = (0..5).map(|_| pick()).collect();
    format!("{first}-{second}")
}

async fn replace_recovery(db: &impl ConnectionTrait, user_id: i64) -> CoreResult<Vec<String>> {
    recovery::Entity::delete_many().filter(recovery::Column::UserId.eq(user_id)).exec(db).await?;
    let codes: Vec<String> = (0..RECOVERY_COUNT).map(|_| new_recovery_code()).collect();
    recovery::Entity::insert_many(codes.iter().map(|c| recovery::ActiveModel {
        user_id: Set(user_id),
        code_hash: Set(recovery_hash(c)),
        used_at: Set(None),
        ..Default::default()
    }))
    .exec(db)
    .await?;
    Ok(codes)
}

/// A new set, the old ones void. Only while two-step login is on.
pub async fn regenerate_recovery(db: &DatabaseConnection, user_id: i64) -> CoreResult<Vec<String>> {
    let txn = db.begin().await?;
    if !status(&txn, user_id).await?.enabled() {
        return Err(CoreError::Conflict("mfa_not_enabled"));
    }
    let codes = replace_recovery(&txn, user_id).await?;
    txn.commit().await?;
    Ok(codes)
}

// ----- checking -----

/// Seconds until `row` may try another code, after too many wrong ones.
fn wait(row: &mfa::Model, now: chrono::DateTime<chrono::Utc>) -> Option<i64> {
    let over = row.failures - FREE_FAILURES;
    let last = row.last_failure?;
    if over < 0 {
        return None;
    }
    let span = Ord::min(30i64 << Ord::min(over, 7), MAX_WAIT);
    let left = span - (now - last).num_seconds();
    (left > 0).then_some(left)
}

/// Whether `code` is a valid second step for `user` by `method`. Each code works once, and wrong ones lock
/// checking for a while ([`CoreError::Conflict`]`("mfa_locked")`).
pub async fn verify(
    db: &impl ConnectionTrait,
    settings: &Settings,
    user: &user::Model,
    method: Method,
    given: &str,
) -> CoreResult<bool> {
    let row = mfa::Entity::find_by_id(user.id).one(db).await?;
    let Some(row) = row.filter(|r| r.totp_secret.is_some() || r.email_enabled) else { return Ok(false) };
    let now = util::now();
    if wait(&row, now).is_some() {
        return Err(CoreError::Conflict("mfa_locked"));
    }
    let ok = check(db, settings, user, &row, method, given).await?;
    let (failures, last_failure) =
        if ok { (Expr::value(0), None) } else { (Expr::col(mfa::Column::Failures).add(1), Some(now)) };
    mfa::Entity::update_many()
        .col_expr(mfa::Column::Failures, failures)
        .col_expr(mfa::Column::LastFailure, Expr::value(last_failure))
        .filter(mfa::Column::UserId.eq(user.id))
        .exec(db)
        .await?;
    Ok(ok)
}

async fn check(
    db: &impl ConnectionTrait,
    settings: &Settings,
    user: &user::Model,
    row: &mfa::Model,
    method: Method,
    given: &str,
) -> CoreResult<bool> {
    match method {
        Method::Totp => {
            let Some(sealed) = &row.totp_secret else { return Ok(false) };
            let t = totp(open(&settings.secret_key, sealed)?, &user.username)?;
            let Some(step) = t.check(&digits_only(given), now_secs()) else { return Ok(false) };
            let step = step as i64;
            // Conditional, so two requests racing with one code can't both pass
            let res = mfa::Entity::update_many()
                .col_expr(mfa::Column::TotpLastStep, Expr::value(Some(step)))
                .filter(mfa::Column::UserId.eq(user.id))
                .filter(
                    Condition::any().add(mfa::Column::TotpLastStep.is_null()).add(mfa::Column::TotpLastStep.lt(step)),
                )
                .exec(db)
                .await?;
            Ok(res.rows_affected == 1)
        }
        Method::Email => {
            if !row.email_enabled {
                return Ok(false);
            }
            check_code(db, settings, user.id, Purpose::Verify, given).await
        }
        Method::Recovery => {
            let res = recovery::Entity::update_many()
                .col_expr(recovery::Column::UsedAt, Expr::value(Some(util::now())))
                .filter(recovery::Column::UserId.eq(user.id))
                .filter(recovery::Column::CodeHash.eq(recovery_hash(given)))
                .filter(recovery::Column::UsedAt.is_null())
                .exec(db)
                .await?;
            Ok(res.rows_affected >= 1)
        }
    }
}

// ----- removal -----

/// With neither step left, recovery codes and pending codes mean nothing: two-step login is off.
async fn drop_if_off(db: &impl ConnectionTrait, user_id: i64) -> CoreResult<()> {
    let row = mfa::Entity::find_by_id(user_id).one(db).await?;
    if row.is_some_and(|r| r.totp_secret.is_some() || r.email_enabled) {
        return Ok(());
    }
    remove_all(db, user_id).await.map(|_| ())
}

/// Every two-step row `user_id` has: for an admin reset, a deleted user, or a merge's loser. Returns what was on.
pub async fn remove_all(db: &impl ConnectionTrait, user_id: i64) -> CoreResult<Status> {
    let was = status(db, user_id).await?;
    code::Entity::delete_many().filter(code::Column::UserId.eq(user_id)).exec(db).await?;
    recovery::Entity::delete_many().filter(recovery::Column::UserId.eq(user_id)).exec(db).await?;
    mfa::Entity::delete_many().filter(mfa::Column::UserId.eq(user_id)).exec(db).await?;
    Ok(was)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealing_round_trips_and_needs_the_key() {
        let sealed = seal("key one", b"secret bytes").unwrap();
        assert!(sealed.starts_with(SEALED));
        assert_ne!(seal("key one", b"secret bytes").unwrap(), sealed, "random nonce");
        assert_eq!(open("key one", &sealed).unwrap(), b"secret bytes");
        assert!(open("key two", &sealed).is_err());
        assert!(open("key one", "v1:AAAA").is_err());
        assert!(open("key one", "plain").is_err());
    }

    #[test]
    fn totp_checks_the_window() {
        let t = totp(vec![7; SECRET_BYTES], "alice").unwrap();
        let now = 1_800_000_000;
        let code = t.generate(now).to_string();
        assert_eq!(t.check(&code, now), Some(now / 30));
        assert!(t.check(&code, now + 30).is_some(), "one step of skew");
        assert!(t.check(&code, now + 90).is_none());
        assert!(t.to_url().unwrap().starts_with("otpauth://totp/Tabby:alice?"));
    }

    #[test]
    fn recovery_codes() {
        let c = new_recovery_code();
        assert_eq!(c.len(), 11);
        assert!(c.chars().all(|ch| ch == '-' || RECOVERY_ALPHABET.contains(&(ch as u8))));
        assert_eq!(recovery_hash(&c), recovery_hash(&format!(" {} ", c.to_uppercase().replace('-', ""))));
        assert_ne!(recovery_hash(&c), recovery_hash(&new_recovery_code()));
    }
}
