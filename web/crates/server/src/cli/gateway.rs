//! `tabby gateway serve`, with the options of `Eugeny/tabby-connection-gateway` so its command lines carry over.
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, bail};
use clap::Args;
use tabby_core::gateways::server::{GatewayServer, Targets, bind, tls_acceptor};

/// Options of `tabby gateway serve`.
#[derive(Args)]
pub struct ServeArgs {
    /// Address to listen on
    #[arg(long, default_value = "127.0.0.1")]
    pub host: String,
    #[arg(long, default_value_t = 9000)]
    pub port: u16,
    /// PEM certificate chain; clients then connect with wss://
    #[arg(long, value_name = "PATH", requires = "private_key")]
    pub certificate: Option<PathBuf>,
    #[arg(long, value_name = "PATH", requires = "certificate")]
    pub private_key: Option<PathBuf>,
    /// PEM CA certificates; clients must present a certificate signed by one
    #[arg(long, value_name = "PATH", requires = "certificate")]
    pub ca: Option<PathBuf>,
    /// Accept the token in TABBY_AUTH_TOKEN
    #[arg(long)]
    pub token_auth: bool,
    /// Accept anyone who can reach the port
    #[arg(long, conflicts_with = "token_auth")]
    pub no_auth: bool,
    /// Address to listen on for Tabby Web's requests for client tokens
    #[arg(long, default_value = "127.0.0.1")]
    pub admin_host: String,
    /// Listen for Tabby Web's requests; needs the three --admin files
    #[arg(long, requires_all = ["admin_certificate", "admin_private_key", "admin_ca"])]
    pub admin_port: Option<u16>,
    #[arg(long, value_name = "PATH")]
    pub admin_certificate: Option<PathBuf>,
    #[arg(long, value_name = "PATH")]
    pub admin_private_key: Option<PathBuf>,
    /// PEM CA certificates that sign Tabby Web's client certificate
    #[arg(long, value_name = "PATH")]
    pub admin_ca: Option<PathBuf>,
    /// Only connect to these addresses or CIDR blocks; `private` is every loopback, link-local and private network
    #[arg(long, value_name = "NET", value_delimiter = ',')]
    pub allow: Vec<String>,
    /// Never connect to these, even if allowed
    #[arg(long, value_name = "NET", value_delimiter = ',')]
    pub block: Vec<String>,
}

/// Runs the gateway until a shutdown signal; `token` is `TABBY_AUTH_TOKEN`.
pub async fn serve(args: Box<ServeArgs>, token: Option<String>) -> anyhow::Result<()> {
    if args.token_auth && token.is_none() {
        bail!("--token-auth needs TABBY_AUTH_TOKEN");
    }
    if !args.token_auth && !args.no_auth && args.admin_port.is_none() {
        bail!("choose how clients authenticate: --token-auth, --admin-port or --no-auth");
    }
    let targets = Targets::parse(&args.allow, &args.block)?;
    let server = Arc::new(if args.no_auth {
        tracing::warn!("--no-auth: anyone who can reach this gateway can connect through it");
        GatewayServer::without_auth(targets)
    } else {
        GatewayServer::new(token, targets)
    });
    let tls = match (&args.certificate, &args.private_key) {
        (Some(cert), Some(key)) => Some(tls_acceptor(cert, key, args.ca.as_deref())?),
        _ => None,
    };
    let admin = match (args.admin_port, &args.admin_certificate, &args.admin_private_key, &args.admin_ca) {
        (Some(port), Some(cert), Some(key), Some(ca)) => {
            let acceptor = tls_acceptor(cert, key, Some(ca)).context("admin port")?;
            Some((bind(&args.admin_host, port).await?, acceptor))
        }
        _ => None,
    };
    let listener = bind(&args.host, args.port).await?;
    let shutdown = crate::serve::shutdown_signal().context("installing signal handlers")?;
    let scheme = if tls.is_some() { "wss" } else { "ws" };
    tracing::info!("gateway listening on {scheme}://{}", listener.local_addr()?);
    let clients = tokio::spawn(server.clone().run_clients(listener, tls));
    let admin = match admin {
        Some((listener, acceptor)) => {
            tracing::info!("gateway admin port on wss://{}", listener.local_addr()?);
            tokio::spawn(server.run_admin(listener, acceptor))
        }
        None => tokio::spawn(std::future::pending()),
    };
    // Neither loop returns; a panic in one shouldn't leave half a gateway running
    tokio::select! {
        () = shutdown => Ok(()),
        r = clients => Err(anyhow::anyhow!("gateway listener stopped: {r:?}")),
        r = admin => Err(anyhow::anyhow!("gateway admin listener stopped: {r:?}")),
    }
}
