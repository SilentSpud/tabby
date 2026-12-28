//! `tabby profile ...`: connection profiles shared through roles.
use std::collections::{BTreeMap, BTreeSet};

use clap::{Args, Subcommand, ValueEnum};
use sea_orm::DatabaseConnection;
use serde_json::Value;
use tabby_core::audit::Actor;
use tabby_core::config::Settings;
use tabby_core::shared_profiles::{self, Options, ProfileFields};
use tabby_core::{admin, roles};

use super::roles::{explain, not_found};

/// The `profile` command.
#[derive(Subcommand)]
pub enum Command {
    /// Manage the connection profiles shared through roles
    #[command(alias = "profiles")]
    Profile {
        #[command(subcommand)]
        cmd: ProfileCommand,
    },
}

/// The `profile` subcommands.
#[derive(Subcommand)]
pub enum ProfileCommand {
    /// List shared profiles with the roles that see them
    List,
    /// Share a new profile
    Add {
        name: String,
        #[arg(long = "type", value_enum, default_value_t = Kind::Ssh)]
        kind: Kind,
        #[command(flatten)]
        options: OptionArgs,
        /// Role that sees it; repeat for more. The default role covers visitors who aren't logged in too
        #[arg(long = "role")]
        roles: Vec<String>,
    },
    /// Change a shared profile; options left out keep their value
    Edit {
        name: String,
        #[arg(long)]
        rename: Option<String>,
        #[command(flatten)]
        options: OptionArgs,
        /// Go back to the app's default for an option; repeat for more
        #[arg(long, value_name = "OPTION")]
        unset: Vec<String>,
    },
    /// Stop sharing a profile
    Rm { name: String },
    /// Let a role see a profile
    Share { name: String, role: String },
    /// Hide a profile from a role
    Unshare { name: String, role: String },
}

/// The profile types that can be shared.
#[derive(Clone, Copy, ValueEnum)]
pub enum Kind {
    Ssh,
    Telnet,
    Websocket,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Ssh => "ssh",
            Kind::Telnet => "telnet",
            Kind::Websocket => "websocket",
        }
    }
}

/// Profile options given on the command line; only the ones given are applied.
#[derive(Args)]
pub struct OptionArgs {
    #[arg(long)]
    host: Option<String>,
    #[arg(long)]
    port: Option<u16>,
    /// SSH user name; the app asks for one when left out
    #[arg(long)]
    user: Option<String>,
    /// WebSocket address (ws:// or wss://)
    #[arg(long)]
    url: Option<String>,
    /// Name of the shared SSH profile to connect through
    #[arg(long)]
    jump_host: Option<String>,
    /// Another option of the app's profile, its value as JSON or plain text; repeat for more
    #[arg(long = "option", value_name = "NAME=VALUE", value_parser = option)]
    options: Vec<(String, Value)>,
}

fn option(s: &str) -> Result<(String, Value), String> {
    let (name, value) = s.split_once('=').ok_or("expected NAME=VALUE")?;
    let value = serde_json::from_str(value).unwrap_or_else(|_| Value::String(value.to_owned()));
    Ok((name.trim().to_owned(), value))
}

impl OptionArgs {
    async fn apply(self, conn: &DatabaseConnection, to: &mut Options) -> anyhow::Result<()> {
        for (key, value) in [("host", self.host), ("user", self.user), ("url", self.url)] {
            if let Some(value) = value {
                to.insert(key.into(), value.into());
            }
        }
        if let Some(port) = self.port {
            to.insert("port".into(), port.into());
        }
        if let Some(name) = self.jump_host {
            let p = shared_profiles::find(conn, &name).await.map_err(|e| not_found(e, "shared profile", &name))?;
            to.insert("jumpHost".into(), shared_profiles::app_id(p.id).into());
        }
        to.extend(self.options);
        Ok(())
    }
}

async fn role_id(conn: &DatabaseConnection, name: &str) -> anyhow::Result<i64> {
    Ok(roles::find(conn, name).await.map_err(|e| not_found(e, "role", name))?.id)
}

/// Runs a `profile` command.
pub async fn run(cmd: Command, settings: Settings) -> anyhow::Result<()> {
    let Command::Profile { cmd } = cmd;
    let conn = super::roles::connect(&settings).await?;
    let actor = Actor::cli();
    let load = async |name: &str| {
        let p = shared_profiles::find(&conn, name).await.map_err(|e| not_found(e, "shared profile", name))?;
        anyhow::Ok((p.id, ProfileFields { name: p.name, kind: p.kind, options: p.options, roles: p.roles }))
    };
    match cmd {
        ProfileCommand::List => list(&conn).await?,
        ProfileCommand::Add { name, kind, options, roles } => {
            let mut fields = ProfileFields { name, kind: kind.name().into(), ..Default::default() };
            options.apply(&conn, &mut fields.options).await?;
            for role in &roles {
                fields.roles.insert(role_id(&conn, role).await?);
            }
            let p = admin::add_profile(&conn, &actor, fields).await.map_err(explain)?;
            println!("added shared profile {} ({})", p.name, shared_profiles::app_id(p.id));
            if p.roles.is_empty() {
                println!("no role sees it yet: `tabby profile share`");
            }
        }
        ProfileCommand::Edit { name, rename, options, unset } => {
            let (id, mut fields) = load(&name).await?;
            fields.name = rename.unwrap_or(fields.name);
            for key in unset {
                fields.options.remove(&key);
            }
            options.apply(&conn, &mut fields.options).await?;
            let p = admin::edit_profile(&conn, &actor, id, fields).await.map_err(explain)?;
            println!("updated shared profile {}", p.name);
        }
        ProfileCommand::Rm { name } => {
            let (id, _) = load(&name).await?;
            let p = admin::remove_profile(&conn, &actor, id).await.map_err(explain)?;
            println!("removed shared profile {}", p.name);
        }
        ProfileCommand::Share { name, role } => {
            let (id, mut fields) = load(&name).await?;
            if fields.roles.insert(role_id(&conn, &role).await?) {
                admin::edit_profile(&conn, &actor, id, fields).await.map_err(explain)?;
                println!("shared {name} with {role}");
            } else {
                println!("{role} already saw {name}");
            }
        }
        ProfileCommand::Unshare { name, role } => {
            let (id, mut fields) = load(&name).await?;
            if fields.roles.remove(&role_id(&conn, &role).await?) {
                admin::edit_profile(&conn, &actor, id, fields).await.map_err(explain)?;
                println!("{role} no longer sees {name}");
            } else {
                println!("{role} didn't see {name}");
            }
        }
    }
    Ok(())
}

async fn list(conn: &DatabaseConnection) -> anyhow::Result<()> {
    let names: BTreeMap<i64, String> =
        roles::list(conn).await.map_err(explain)?.into_iter().map(|r| (r.role.id, r.role.name)).collect();
    for p in admin::list_profiles(conn).await.map_err(explain)? {
        let seen_by: BTreeSet<&str> = p.roles.iter().filter_map(|id| names.get(id)).map(String::as_str).collect();
        let seen_by = if seen_by.is_empty() { "no role".to_owned() } else { Vec::from_iter(seen_by).join(", ") };
        println!("{} ({}, {}, seen by {seen_by})", p.name, p.kind, shared_profiles::app_id(p.id));
        for (key, value) in &p.options {
            println!("  {key} = {value}");
        }
    }
    Ok(())
}
