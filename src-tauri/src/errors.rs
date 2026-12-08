//! Crash handling, port of `app/lib/sentry.ts` and the `uncaughtException` handler in
//! `app/lib/index.ts`: panics are appended to `<configDir>/main-process-errors.log`. With the
//! `sentry` feature and `SENTRY_DSN` set at build or run time, they are reported to Sentry too.

use std::io::Write;
use std::path::PathBuf;

/// Install the panic hook. Keep the returned guard alive for the life of the process.
pub fn install(log_path: PathBuf) -> Guard {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let backtrace = std::backtrace::Backtrace::force_capture();
        let line = format!(
            "[{}] panic: {info}\n{backtrace}\n",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0)
        );
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_path) {
            let _ = f.write_all(line.as_bytes());
        }
        previous(info);
    }));
    Guard::init()
}

/// Keeps the Sentry client alive (empty without the `sentry` feature).
pub struct Guard {
    #[cfg(feature = "sentry")]
    _sentry: Option<sentry::ClientInitGuard>,
}

impl Guard {
    #[cfg(feature = "sentry")]
    fn init() -> Self {
        let dsn = std::env::var("SENTRY_DSN")
            .ok()
            .or_else(|| option_env!("SENTRY_DSN").map(str::to_string))
            .filter(|d| !d.is_empty());
        let guard = dsn.map(|dsn| {
            sentry::init((
                dsn,
                sentry::ClientOptions {
                    release: Some(env!("CARGO_PKG_VERSION").into()),
                    ..Default::default()
                },
            ))
        });
        Self { _sentry: guard }
    }

    #[cfg(not(feature = "sentry"))]
    fn init() -> Self {
        Self {}
    }
}
