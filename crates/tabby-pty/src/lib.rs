//! # tabby-pty
//!
//! Local terminals: `portable-pty` sessions (ConPTY on Windows) registered as
//! [`tabby_stream`] streams, plus working-directory and child-process detection.
//!
//! Commands: `pty_spawn` (returns `{ id, pid, conpty? }`; output and events arrive on the channels as for
//! every stream), `pty_get_pid`, `pty_get_cwd`, `pty_has_children`, `pty_get_children`,
//! `pty_graceful_kill`, and `conpty_status`, `conpty_install`, `conpty_remove` for the downloaded
//! ConPTY. Writing, resizing, acking and killing go through the generic `stream_*` commands.
//!
//! With `elevated: true` (Windows), the terminal runs as administrator through Tabby's own
//! executable in its elevated host mode; see [`elevated`].
//!
//! `use_conpty_dll` (Windows) runs the terminal on the newer ConPTY downloaded by
//! `conpty_install`, if a verified copy is there; see [`conpty`].
//!
//! In a Flatpak sandbox, shells run on the host through `flatpak-spawn --host`; see [`flatpak`].

pub mod commands;
pub mod conpty;
#[cfg(windows)]
mod conpty_sys;
pub mod elevated;
pub mod flatpak;
pub mod process;
pub mod pty;

pub use pty::{spawn, PtyStream, SpawnOptions, Spawned, TRUE_PID_DELAY};

/// This crate's commands, for `tabby_stream::CommandRouter`.
pub fn command_set<R: tauri::Runtime>() -> tabby_stream::CommandSet<R> {
    tabby_stream::command_set!(commands; pty_spawn, pty_get_pid, pty_get_cwd, pty_has_children, pty_get_children, pty_graceful_kill, conpty_status, conpty_install, conpty_remove)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;
    use tabby_stream::{MemorySink, StreamRegistry};

    const T: Duration = Duration::from_secs(10);

    fn sh(script: &str) -> SpawnOptions {
        SpawnOptions {
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            ..Default::default()
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn elevated_is_windows_only() {
        let registry = StreamRegistry::new();
        let mut opts = sh("true");
        opts.elevated = true;
        let err = spawn(&registry, Arc::new(MemorySink::new()), opts).err().unwrap();
        assert_eq!(err.kind, "unsupported");
        assert!(registry.is_empty());
    }

    fn exit_code(sink: &MemorySink) -> Option<i64> {
        sink.events()
            .iter()
            .find(|e| e.event == "exit")
            .and_then(|e| e.data.as_ref()?.get("code")?.as_i64())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn runs_a_command_and_reports_exit() {
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        let (id, stream) = spawn(&registry, Arc::new(sink.clone()), sh("printf hello; exit 3")).unwrap();
        assert!(stream.pid() > 0);
        sink.wait_closed(T).await;
        assert_eq!(String::from_utf8_lossy(&sink.data()), "hello");
        assert_eq!(exit_code(&sink), Some(3));
        assert_eq!(sink.events().last().unwrap().event, "closed");
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!registry.contains(id));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn echoes_input_resizes_and_sets_env_and_cwd() {
        let dir = tempfile::tempdir().unwrap();
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        let mut opts = sh("stty -echo; read line; echo \"got:$line:$FOO:$(pwd):$(stty size)\"");
        opts.env = Some(
            [
                ("FOO".to_string(), "bar".to_string()),
                ("PATH".to_string(), std::env::var("PATH").unwrap()),
            ]
            .into(),
        );
        opts.cwd = Some(dir.path().to_string_lossy().into_owned());
        opts.cols = Some(100);
        opts.rows = Some(40);
        let (id, _stream) = spawn(&registry, Arc::new(sink.clone()), opts).unwrap();
        registry.resize(id, 120, 50).unwrap();
        // Give the shell time to run stty before typing.
        tokio::time::sleep(Duration::from_millis(300)).await;
        registry.write(id, b"ping\n").unwrap();
        sink.wait_closed(T).await;
        let out = String::from_utf8_lossy(&sink.data()).into_owned();
        let cwd = dir.path().canonicalize().unwrap();
        assert!(
            out.contains(&format!("got:ping:bar:{}:50 120", cwd.display())),
            "output was {out:?}"
        );
        assert_eq!(exit_code(&sink), Some(0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn cwd_and_children_and_kill() {
        let dir = tempfile::tempdir().unwrap();
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        let mut opts = sh("sleep 30; true");
        opts.cwd = Some(dir.path().to_string_lossy().into_owned());
        let (id, stream) = spawn(&registry, Arc::new(sink.clone()), opts).unwrap();
        let deadline = std::time::Instant::now() + T;
        // Until it execs, the forked child still shows as the shell.
        let is_sleep = |kids: &[process::ProcessInfo]| kids.first().is_some_and(|k| k.command.ends_with("sleep"));
        while !is_sleep(&process::children(stream.pid())) && std::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        // Before the true pid is resolved, children of the spawned shell are reported.
        let kids = process::children(stream.pid());
        assert_eq!(kids.len(), 1);
        assert!(kids[0].command.ends_with("sleep"));
        assert_eq!(stream.children(), kids);
        assert_eq!(stream.true_pid(), stream.pid());
        // The shell's only child is `sleep`, so it becomes the "true" pid.
        assert_eq!(stream.resolve_true_pid(), kids[0].pid);
        assert_eq!(stream.true_pid(), kids[0].pid);
        assert!(stream.children().is_empty());
        assert_eq!(
            std::path::PathBuf::from(stream.cwd().unwrap()),
            dir.path().canonicalize().unwrap()
        );
        assert!(registry.get_as::<PtyStream>(id).is_ok());

        let sleep_pid = kids[0].pid;
        registry.kill(id, Some("SIGKILL")).unwrap();
        sink.wait_closed(T).await;
        assert!(stream.has_exited());
        assert!(sink.events().iter().any(|e| e.event == "exit"));
        unsafe { libc::kill(sleep_pid as i32, libc::SIGKILL) };
        assert_eq!(
            registry.kill(id, Some("SIGBOGUS")).unwrap_err().kind,
            "notFound"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn graceful_kill_terminates() {
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        // Ignores SIGTERM, so SIGKILL must follow.
        let (_id, stream) =
            spawn(&registry, Arc::new(sink.clone()), sh("trap '' TERM; while :; do sleep 0.1; done")).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        stream.graceful_kill(Duration::from_millis(200)).unwrap();
        sink.wait_closed(T).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn bad_cwd_and_command_fail_cleanly() {
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        let mut opts = sh("true");
        opts.cwd = Some("/definitely/not/here".into());
        let err = spawn(&registry, Arc::new(sink.clone()), opts).err().unwrap();
        assert_eq!(err.kind, "spawnFailed");
        assert!(err.message.contains("working directory: /definitely/not/here"));

        let err = spawn(
            &registry,
            Arc::new(sink.clone()),
            SpawnOptions {
                command: "/no/such/binary".into(),
                ..Default::default()
            },
        )
        .err()
        .unwrap();
        assert_eq!(err.kind, "spawnFailed");
        assert!(registry.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn large_output_with_backpressure() {
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        // 12 MiB, well above MAX_UNACKED: the stream pauses until acked.
        let (id, stream) = spawn(
            &registry,
            Arc::new(sink.clone()),
            sh("head -c 12582912 /dev/zero"),
        )
        .unwrap();
        let start = std::time::Instant::now();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let output = registry.output(id).unwrap();
        assert!(output.flow().is_paused(), "should pause without acks");
        let stalled = sink.data().len();
        assert!(stalled <= tabby_stream::MAX_UNACKED + 128 * 1024, "{stalled}");

        let mut acked = 0usize;
        loop {
            let got = sink.chunks().iter().map(Vec::len).sum::<usize>();
            if got > acked {
                registry.ack(id, got - acked);
                acked = got;
            }
            if sink.events().iter().any(|e| e.is_closed()) {
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(30));
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
        let total = sink.data();
        // The pty may translate nothing here (all zero bytes), so the size is exact.
        assert_eq!(total.len(), 12 * 1024 * 1024);
        assert!(stream.has_exited());
    }
}
