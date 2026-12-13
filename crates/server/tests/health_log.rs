//! Probes stay out of the request log. Its own binary for the reason `redaction.rs` is one.
mod common;

use std::sync::{Arc, Mutex};

use common::*;
use http::StatusCode;

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn probes_are_not_logged() {
    let env = env().await;
    let captured = Captured::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .with_writer(move || writer.clone())
        .finish();
    {
        let _guard = tracing::subscriber::set_default(subscriber);
        assert_eq!(call(&env.app, "GET", "/healthz", None, None).await.0, StatusCode::OK);
        assert_eq!(call(&env.app, "GET", "/readyz", None, None).await.0, StatusCode::OK);
        // The control: other requests are logged, so the absence below means something
        call(&env.app, "GET", "/api/1/user", None, None).await;
    }
    let logs = String::from_utf8(captured.0.lock().unwrap().clone()).unwrap();
    assert!(logs.contains("/api/1/user"), "request log missing: {logs}");
    assert!(!logs.contains("healthz") && !logs.contains("readyz"), "probe logged: {logs}");
}
