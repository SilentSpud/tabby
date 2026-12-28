//! Connection profiles administrators share through roles (Eugeny/tabby-web#26). The Tabby app lists them read-only
//! beside the user's own; they never enter a user's config.
//!
//! `options` is checked against an allowlist: everyone with the role can read a profile, so nothing that holds a
//! secret fits, and nothing that runs a command with the user's login does either.
use std::collections::{BTreeMap, BTreeSet};

use sea_orm::ActiveValue::Set;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, PaginatorTrait, QueryFilter, QueryOrder,
    TransactionSession, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::entities::user;
use crate::roles::{self, role};
use crate::{CoreError, CoreResult};

/// The `tabby_shared_profile` table.
pub mod profile {
    use sea_orm::entity::prelude::*;

    /// A stored shared profile.
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "tabby_shared_profile")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        #[sea_orm(unique)]
        pub name: String,
        pub kind: String,
        /// JSON object.
        #[sea_orm(column_type = "Text")]
        pub options: String,
    }

    /// No relations.
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// The `tabby_role_profile` table: which roles see which profile.
pub mod role_profile {
    use sea_orm::entity::prelude::*;

    /// One role that sees one profile.
    #[derive(Clone, Debug, PartialEq, Eq, DeriveEntityModel)]
    #[sea_orm(table_name = "tabby_role_profile")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub role_id: i64,
        #[sea_orm(primary_key, auto_increment = false)]
        pub profile_id: i64,
    }

    /// No relations.
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}

    impl ActiveModelBehavior for ActiveModel {}
}

/// A profile's options, as the app's profile of that type names them.
pub type Options = Map<String, Value>;

/// The profile types of the app that a browser can open.
pub const KINDS: [&str; 3] = ["ssh", "telnet", "websocket"];
const ID_PREFIX: &str = "shared:";
const TEXT_MAX: usize = 1000;

#[derive(Clone, Copy)]
enum Is {
    Text,
    Host,
    WsUrl,
    Port,
    Number,
    Bool,
    OneOf(&'static [&'static str]),
    /// Lists of names, by algorithm type
    Algorithms,
    Backspace,
    /// `shared:<id>` of another shared SSH profile
    JumpHost,
}

const INPUT_MODES: Is = Is::OneOf(&["local-echo", "readline", "readline-hex"]);
const OUTPUT_MODES: Is = Is::OneOf(&["hex"]);
const NEWLINES: Is = Is::OneOf(&["strip", "cr", "lf", "crlf", "implicit_cr", "implicit_lf"]);

fn allowed(kind: &str) -> Option<&'static [(&'static str, Is)]> {
    Some(match kind {
        "ssh" => &[
            ("host", Is::Host),
            ("port", Is::Port),
            ("user", Is::Text),
            ("auth", Is::OneOf(&["password", "publicKey", "keyboardInteractive"])),
            ("jumpHost", Is::JumpHost),
            ("socksProxyHost", Is::Host),
            ("socksProxyPort", Is::Port),
            ("httpProxyHost", Is::Host),
            ("httpProxyPort", Is::Port),
            ("keepaliveInterval", Is::Number),
            ("keepaliveCountMax", Is::Number),
            ("readyTimeout", Is::Number),
            ("skipBanner", Is::Bool),
            ("warnOnClose", Is::Bool),
            ("reuseSession", Is::Bool),
            ("algorithms", Is::Algorithms),
            ("term", Is::Text),
            ("input", Is::Backspace),
        ],
        "telnet" => &[
            ("host", Is::Host),
            ("port", Is::Port),
            ("inputMode", INPUT_MODES),
            ("outputMode", OUTPUT_MODES),
            ("inputNewlines", NEWLINES),
            ("outputNewlines", NEWLINES),
            ("input", Is::Backspace),
        ],
        "websocket" => &[
            ("url", Is::WsUrl),
            ("mode", Is::OneOf(&["raw", "ttyd", "k8s"])),
            ("subprotocol", Is::Text),
            ("inputFrames", Is::OneOf(&["text", "binary"])),
            // The others are headers, which a browser can't send
            ("auth", Is::OneOf(&["none", "query", "subprotocol"])),
            ("authParam", Is::Text),
            ("inputMode", INPUT_MODES),
            ("outputMode", OUTPUT_MODES),
            ("inputNewlines", NEWLINES),
            ("outputNewlines", NEWLINES),
            ("input", Is::Backspace),
        ],
        _ => return None,
    })
}

fn is_text(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.chars().count() <= TEXT_MAX && !s.contains(char::is_control))
}

/// What is wrong with `v`, if anything.
fn complaint(is: Is, v: &Value) -> Option<String> {
    let text = v.as_str().filter(|_| is_text(v));
    let ok = match is {
        Is::Text => text.is_some(),
        Is::Host => text.is_some_and(|s| !s.is_empty() && !s.contains(|c: char| c.is_whitespace() || "/@".contains(c))),
        Is::WsUrl => {
            return match text.and_then(|s| url::Url::parse(s).ok()) {
                Some(u) if !matches!(u.scheme(), "ws" | "wss") => Some("must start with ws:// or wss://".into()),
                Some(u) if !u.username().is_empty() || u.password().is_some() => {
                    Some("must not hold a user name or password".into())
                }
                Some(_) => None,
                None => Some("must be a ws:// or wss:// address".into()),
            };
        }
        Is::Port => v.as_u64().is_some_and(|n| (1..=65535).contains(&n)),
        Is::Number => v.as_u64().is_some_and(|n| n <= i32::MAX as u64),
        Is::Bool => v.is_boolean(),
        Is::OneOf(names) => {
            return (!text.is_some_and(|s| names.contains(&s))).then(|| format!("must be one of {}", names.join(", ")));
        }
        Is::Algorithms => v.as_object().is_some_and(|o| {
            o.iter().all(|(k, list)| {
                matches!(k.as_str(), "hmac" | "kex" | "cipher" | "serverHostKey" | "compression")
                    && list.as_array().is_some_and(|l| l.iter().all(is_text))
            })
        }),
        Is::Backspace => v.as_object().is_some_and(|o| {
            o.iter().all(|(k, v)| {
                k == "backspace" && matches!(v.as_str(), Some("ctrl-h" | "ctrl-?" | "delete" | "backspace"))
            })
        }),
        Is::JumpHost => text.is_some_and(|s| parse_id(s).is_some()),
    };
    (!ok).then(|| {
        match is {
            Is::Text => "must be text",
            Is::Host => "must be a host name or address",
            Is::Port => "must be a port from 1 to 65535",
            Is::Number => "must be a whole number",
            Is::Bool => "must be true or false",
            Is::Algorithms => "must be lists of names by type (kex, cipher, hmac, serverHostKey, compression)",
            Is::Backspace => "must be {\"backspace\": \"ctrl-h\", \"ctrl-?\", \"delete\" or \"backspace\"}",
            _ => "must be the ID of a shared SSH profile, such as shared:3",
        }
        .to_owned()
    })
}

/// Drops nulls (the app's own default applies) and refuses anything not on the kind's list.
fn checked(kind: &str, options: Options) -> CoreResult<Options> {
    let Some(allowed) = allowed(kind) else {
        return Err(CoreError::field("kind", format!("The type must be one of {}.", KINDS.join(", "))));
    };
    let mut out = Options::new();
    for (key, mut value) in options {
        if value.is_null() {
            continue;
        }
        let Some((_, is)) = allowed.iter().find(|(name, _)| *name == key) else {
            return Err(CoreError::field(
                "options",
                format!(
                    "{key:?} can't be shared in a profile of type {kind}. Possible options: {}.",
                    allowed.iter().map(|(n, _)| *n).collect::<Vec<_>>().join(", ")
                ),
            ));
        };
        if let Value::String(s) = &mut value {
            *s = s.trim().to_owned();
        }
        if let Some(why) = complaint(*is, &value) {
            return Err(CoreError::field("options", format!("{key:?} {why}.")));
        }
        out.insert(key, value);
    }
    let required = if kind == "websocket" { "url" } else { "host" };
    if !out.contains_key(required) {
        return Err(CoreError::field("options", format!("{required:?} is required.")));
    }
    Ok(out)
}

/// The id the app sees, which can't collide with a config's own profiles.
pub fn app_id(id: i64) -> String {
    format!("{ID_PREFIX}{id}")
}

fn parse_id(s: &str) -> Option<i64> {
    s.strip_prefix(ID_PREFIX)?.parse().ok()
}

/// Fields for creating or replacing a shared profile.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ProfileFields {
    pub name: String,
    pub kind: String,
    pub options: Options,
    /// Ids of the roles that see it.
    pub roles: BTreeSet<i64>,
}

/// A connection profile shared through roles.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SharedProfile {
    pub id: i64,
    pub name: String,
    pub kind: String,
    pub options: Options,
    /// Ids of the roles that see it.
    pub roles: BTreeSet<i64>,
}

impl SharedProfile {
    fn jump_host(&self) -> Option<i64> {
        self.options.get("jumpHost").and_then(Value::as_str).and_then(parse_id)
    }
}

/// By name.
pub async fn list<C: ConnectionTrait>(db: &C) -> CoreResult<Vec<SharedProfile>> {
    let mut roles: BTreeMap<i64, BTreeSet<i64>> = BTreeMap::new();
    for r in role_profile::Entity::find().all(db).await? {
        roles.entry(r.profile_id).or_default().insert(r.role_id);
    }
    profile::Entity::find()
        .order_by_asc(profile::Column::Name)
        .all(db)
        .await?
        .into_iter()
        .map(|p| {
            Ok(SharedProfile {
                options: serde_json::from_str(&p.options)
                    .map_err(|e| CoreError::Other(anyhow::anyhow!("options of shared profile {}: {e}", p.id)))?,
                roles: roles.remove(&p.id).unwrap_or_default(),
                id: p.id,
                name: p.name,
                kind: p.kind,
            })
        })
        .collect()
}

/// A profile by id, or [`CoreError::NotFound`].
pub async fn get<C: ConnectionTrait>(db: &C, id: i64) -> CoreResult<SharedProfile> {
    list(db).await?.into_iter().find(|p| p.id == id).ok_or(CoreError::NotFound)
}

/// A profile by its trimmed name, or [`CoreError::NotFound`].
pub async fn find<C: ConnectionTrait>(db: &C, name: &str) -> CoreResult<SharedProfile> {
    let name = name.trim();
    list(db).await?.into_iter().find(|p| p.name == name).ok_or(CoreError::NotFound)
}

/// What a user's roles give them, with the jump hosts those profiles go through. `None` is an anonymous visitor,
/// who has the default role.
pub async fn for_user<C: ConnectionTrait>(db: &C, user: Option<&user::Model>) -> CoreResult<Vec<SharedProfile>> {
    let all = list(db).await?;
    // Resolving roles may ask GitHub; nothing to share, nothing to resolve
    if all.is_empty() {
        return Ok(all);
    }
    let held: BTreeSet<i64> = roles::resolve(db, user).await?.roles.iter().map(|r| r.role.id).collect();
    let by_id: BTreeMap<i64, &SharedProfile> = all.iter().map(|p| (p.id, p)).collect();
    let mut seen = BTreeSet::new();
    let mut queue: Vec<&SharedProfile> = all.iter().filter(|p| !p.roles.is_disjoint(&held)).collect();
    while let Some(p) = queue.pop() {
        if seen.insert(p.id) {
            queue.extend(p.jump_host().and_then(|id| by_id.get(&id).copied()));
        }
    }
    Ok(all.into_iter().filter(|p| seen.contains(&p.id)).collect())
}

/// Fields as they are stored, or why they can't be. `id` is the profile being replaced.
async fn validate<C: ConnectionTrait>(db: &C, id: Option<i64>, mut fields: ProfileFields) -> CoreResult<ProfileFields> {
    fields.name = fields.name.trim().to_owned();
    if fields.name.is_empty() {
        return Err(CoreError::field("name", "This field may not be blank."));
    }
    if fields.name.chars().count() > 150 {
        return Err(CoreError::field("name", "Ensure this field has no more than 150 characters."));
    }
    fields.options = checked(&fields.kind, fields.options)?;
    let mut same_name = profile::Entity::find().filter(profile::Column::Name.eq(&fields.name));
    if let Some(id) = id {
        same_name = same_name.filter(profile::Column::Id.ne(id));
    }
    if same_name.count(db).await? > 0 {
        return Err(CoreError::field("name", "A shared profile with this name already exists."));
    }
    let known = role::Entity::find().filter(role::Column::Id.is_in(fields.roles.iter().copied())).count(db).await?;
    if known != fields.roles.len() as u64 {
        return Err(CoreError::field("roles", "One of the roles no longer exists."));
    }
    let all = list(db).await?;
    if fields.kind != "ssh" && id.is_some_and(|id| all.iter().any(|p| p.jump_host() == Some(id))) {
        return Err(CoreError::field("kind", "Another shared profile uses this one as its jump host."));
    }
    let jump = |id: i64| all.iter().find(|p| p.id == id && p.kind == "ssh");
    let mut next = fields.options.get("jumpHost").and_then(Value::as_str).and_then(parse_id);
    let mut seen: BTreeSet<i64> = id.into_iter().collect();
    while let Some(hop) = next {
        if !seen.insert(hop) {
            return Err(CoreError::field("options", "The jump hosts lead back to this profile."));
        }
        let p = jump(hop).ok_or_else(|| {
            CoreError::field("options", format!("The jump host {} is not a shared SSH profile.", app_id(hop)))
        })?;
        next = p.jump_host();
    }
    Ok(fields)
}

async fn set_roles<C: ConnectionTrait>(db: &C, id: i64, roles: &BTreeSet<i64>) -> CoreResult<()> {
    role_profile::Entity::delete_many().filter(role_profile::Column::ProfileId.eq(id)).exec(db).await?;
    for role_id in roles {
        role_profile::ActiveModel { role_id: Set(*role_id), profile_id: Set(id) }.insert(db).await?;
    }
    Ok(())
}

/// Validates and stores a profile; no audit, which [`crate::admin::add_profile`] adds.
pub async fn create<C: ConnectionTrait + TransactionTrait>(db: &C, fields: ProfileFields) -> CoreResult<SharedProfile> {
    let txn = db.begin().await?;
    let f = validate(&txn, None, fields).await?;
    let row = profile::ActiveModel {
        name: Set(f.name.clone()),
        kind: Set(f.kind.clone()),
        options: Set(Value::Object(f.options.clone()).to_string()),
        ..Default::default()
    }
    .insert(&txn)
    .await?;
    set_roles(&txn, row.id, &f.roles).await?;
    txn.commit().await?;
    Ok(SharedProfile { id: row.id, name: f.name, kind: f.kind, options: f.options, roles: f.roles })
}

/// Replaces every field of profile `id`, after validating them.
pub async fn update<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    id: i64,
    fields: ProfileFields,
) -> CoreResult<SharedProfile> {
    let txn = db.begin().await?;
    let row = profile::Entity::find_by_id(id).one(&txn).await?.ok_or(CoreError::NotFound)?;
    let f = validate(&txn, Some(id), fields).await?;
    let mut active: profile::ActiveModel = row.into();
    active.name = Set(f.name.clone());
    active.kind = Set(f.kind.clone());
    active.options = Set(Value::Object(f.options.clone()).to_string());
    active.update(&txn).await?;
    set_roles(&txn, id, &f.roles).await?;
    txn.commit().await?;
    Ok(SharedProfile { id, name: f.name, kind: f.kind, options: f.options, roles: f.roles })
}

/// Deletes a profile, unless another uses it as its jump host; returns what was deleted.
pub async fn remove<C: ConnectionTrait + TransactionTrait>(db: &C, id: i64) -> CoreResult<SharedProfile> {
    let txn = db.begin().await?;
    let all = list(&txn).await?;
    if let Some(user) = all.iter().find(|p| p.jump_host() == Some(id)) {
        return Err(CoreError::field("options", format!("{:?} uses this profile as its jump host.", user.name)));
    }
    let p = all.into_iter().find(|p| p.id == id).ok_or(CoreError::NotFound)?;
    // Not relying on ON DELETE CASCADE: SQLite only honours it with foreign_keys on
    role_profile::Entity::delete_many().filter(role_profile::Column::ProfileId.eq(id)).exec(&txn).await?;
    profile::Entity::delete_by_id(id).exec(&txn).await?;
    txn.commit().await?;
    Ok(p)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn check(kind: &str, options: Value) -> CoreResult<Options> {
        checked(kind, options.as_object().unwrap().clone())
    }

    #[test]
    fn options_are_checked_against_the_type() {
        let ok = check("ssh", json!({"host": " db.example.com ", "port": 2222, "user": "ops", "auth": null})).unwrap();
        assert_eq!(Value::Object(ok), json!({"host": "db.example.com", "port": 2222, "user": "ops"}));
        for (kind, options) in [
            ("telnet", json!({"host": "::1", "inputMode": "readline", "outputNewlines": "crlf"})),
            ("websocket", json!({"url": "wss://shell.example.com/ws", "mode": "ttyd"})),
            (
                "ssh",
                json!({"host": "h", "algorithms": {"kex": ["curve25519-sha256"]}, "input": {"backspace": "ctrl-h"}}),
            ),
        ] {
            assert!(check(kind, options.clone()).is_ok(), "{kind} {options}");
        }
        for (kind, options) in [
            ("ssh", json!({"port": 22})),
            ("ssh", json!({"host": ""})),
            ("ssh", json!({"host": "root@h"})),
            ("ssh", json!({"host": "h", "port": 0})),
            ("ssh", json!({"host": "h", "port": "22"})),
            ("ssh", json!({"host": "h", "user": "a\nb"})),
            ("ssh", json!({"host": "h", "auth": "agent"})),
            ("ssh", json!({"host": "h", "jumpHost": "ssh:custom:x"})),
            ("telnet", json!({"host": "h", "user": "x"})),
            ("websocket", json!({"url": "https://h/"})),
            ("websocket", json!({"url": "wss://u:p@h/"})),
            ("local", json!({"command": "sh"})),
        ] {
            assert!(matches!(check(kind, options.clone()), Err(CoreError::Invalid(_))), "{kind} {options}");
        }
    }

    #[test]
    fn secrets_and_commands_are_refused_without_being_repeated() {
        for key in ["password", "privateKeys", "scripts", "proxyCommand", "remoteCommand", "sftpServerCommand", "cwd"] {
            let Err(CoreError::Invalid(e)) = check("ssh", json!({"host": "h", key: "hunter2"})) else {
                panic!("{key} was accepted")
            };
            assert!(e["options"][0].contains(key) && !e["options"][0].contains("hunter2"));
        }
        assert!(check("websocket", json!({"url": "wss://h/", "headers": "Authorization: x"})).is_err());
    }
}
