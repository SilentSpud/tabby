//! `tabby serve | migrate | <admin commands>`. Admin and role commands live in their own modules.
use std::time::Duration;

use anyhow::Context;
use clap::{Parser, Subcommand};
use tabby_core::config::Settings;
use tabby_core::db;

use crate::{AppState, router, session};

pub mod admin;
pub mod gateway;
pub mod profiles;
pub mod roles;

/// The `tabby` command line.
#[derive(Parser)]
#[command(name = "tabby", version, about = "Tabby Web server and admin tool")]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

/// The subcommands of `tabby`.
#[derive(Subcommand)]
pub enum Command {
    /// Run the web server (migrates first unless --no-migrate)
    Serve {
        #[arg(long)]
        no_migrate: bool,
    },
    /// Bring the database schema up to date
    Migrate,
    /// Exit 0 if the server on PORT answers /readyz with 200, else 1 (the image's HEALTHCHECK; it has no curl)
    Healthcheck,
    #[command(flatten)]
    Roles(roles::Command),
    #[command(flatten)]
    Profiles(profiles::Command),
    #[command(flatten)]
    Admin(admin::Command),
}

/// Runs the command; only `healthcheck` and `gateway serve` skip reading the full configuration.
pub async fn run(cli: Cli) -> anyhow::Result<()> {
    if let Command::Healthcheck = cli.command {
        return healthcheck(Settings::port_from_process_env()?).await;
    }
    if let Command::Admin(admin::Command::Gateway { cmd: admin::GatewayCmd::Serve(args), .. }) = cli.command {
        return gateway::serve(args, Settings::gateway_token_from_process_env()).await;
    }
    let settings = Settings::from_process_env().context("reading configuration")?;
    for var in &settings.ignored {
        tracing::warn!("{var} is no longer used and is ignored");
    }
    match cli.command {
        Command::Serve { no_migrate } => serve(settings, !no_migrate).await,
        Command::Migrate => {
            let conn = db::connect(&settings.database_url).await?;
            db::migrate(&conn).await?;
            Ok(())
        }
        Command::Healthcheck => unreachable!("handled above"),
        Command::Roles(cmd) => roles::run(cmd, settings).await,
        Command::Profiles(cmd) => profiles::run(cmd, settings).await,
        Command::Admin(cmd) => admin::run(cmd, settings).await,
    }
}

/// The server binds 0.0.0.0, so loopback reaches it inside the container.
pub async fn healthcheck(port: u16) -> anyhow::Result<()> {
    let url = format!("http://127.0.0.1:{port}{}", crate::health::READY_PATH);
    let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build()?;
    let status = client.get(&url).send().await.with_context(|| format!("requesting {url}"))?.status();
    anyhow::ensure!(status.is_success(), "{url} answered {status}");
    Ok(())
}

async fn serve(settings: Settings, migrate: bool) -> anyhow::Result<()> {
    let conn = db::connect(&settings.database_url).await.context("connecting to the database")?;
    if migrate {
        db::migrate(&conn).await.context("migrating the database")?;
    }
    roles::startup(&conn, &settings).await;
    let cleanup = conn.clone();
    tokio::spawn(async move {
        // Often enough that a login nobody finished is gone within the half hour after its hour is up
        let mut tick = tokio::time::interval(Duration::from_secs(1800));
        loop {
            tick.tick().await;
            if let Err(e) = session::delete_expired(&cleanup).await {
                tracing::warn!("expired session cleanup failed: {e}");
            }
        }
    });
    let addr = std::net::SocketAddr::from(([0, 0, 0, 0], settings.port));
    let timeouts = settings.http.clone();
    let app = router::build(AppState::new(settings, conn));
    let shutdown = crate::serve::shutdown_signal().context("installing signal handlers")?;
    let listener = tokio::net::TcpListener::bind(addr).await.with_context(|| format!("binding {addr}"))?;
    tracing::info!("listening on http://{addr}");
    crate::serve::run(listener, app, timeouts, shutdown).await;
    Ok(())
}
