//! A local pseudo-terminal as a [`StreamBackend`].

use crate::elevated::Control;
use crate::{flatpak, process};
use parking_lot::{Condvar, Mutex};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, OnceLock};
use std::time::Duration;
use tabby_stream::{
    Error, Result, StreamBackend, StreamEvent, StreamOptions, StreamOutput, StreamRegistry,
    StreamSink,
};

/// How long to wait for the remaining output after the process exited before the stream is
/// finished anyway (a background process may keep the terminal open).
const EXIT_GRACE: Duration = Duration::from_secs(1);
/// When the "true" pid (innermost single child) is determined after spawning, as in
/// `tabby-electron/src/pty.ts`: late enough for login wrappers to have started the real shell.
pub const TRUE_PID_DELAY: Duration = Duration::from_secs(2);

/// Options for [`spawn`], the payload of `pty_spawn` minus the channels.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnOptions {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    /// The complete environment of the new process (as with node-pty). When absent the app's
    /// environment is inherited.
    pub env: Option<HashMap<String, String>>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    /// Windows: run elevated ("Run as administrator"), through Tabby's own executable in its
    /// elevated host mode (see [`crate::elevated`]).
    #[serde(default)]
    pub elevated: bool,
    /// Windows: the verified install of the downloaded ConPTY to use (see [`crate::conpty`]).
    /// Never sent to the elevated host, which must not load a DLL from a user-writable dir.
    #[serde(skip)]
    pub conpty_dll: Option<std::path::PathBuf>,
}

/// Result of `pty_spawn`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawned {
    pub id: u32,
    pub pid: u32,
    /// Windows: the ConPTY it runs on, which may differ from the one asked for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conpty: Option<crate::conpty::Kind>,
}

#[derive(Default)]
struct ExitState {
    eof: bool,
}

/// A running pty session.
pub struct PtyStream {
    output: StreamOutput,
    pid: u32,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    /// Elevated terminals: resizes and kills go to the elevated host over its control pipe.
    control: Option<Control>,
    exited: AtomicBool,
    true_pid: OnceLock<u32>,
    /// Started on the host through `flatpak-spawn`, whose pid namespace the sandbox can't see.
    on_host: bool,
    conpty: Option<crate::conpty::Kind>,
}

impl PtyStream {
    /// Process id of the spawned command (0 if unknown).
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// The stream's output handle.
    pub fn output(&self) -> &StreamOutput {
        &self.output
    }

    /// The innermost process in the chain of single children found [`TRUE_PID_DELAY`] after
    /// spawning (the "real" shell behind login wrappers). Until then, the spawned pid.
    pub fn true_pid(&self) -> u32 {
        self.true_pid.get().copied().unwrap_or(self.pid)
    }

    /// Determine the true pid now instead of after [`TRUE_PID_DELAY`].
    pub fn resolve_true_pid(&self) -> u32 {
        *self.true_pid.get_or_init(|| process::true_pid(self.pid))
    }

    /// Windows: the ConPTY the terminal runs on.
    pub fn conpty(&self) -> Option<crate::conpty::Kind> {
        self.conpty
    }

    /// Whether the process has exited.
    pub fn has_exited(&self) -> bool {
        self.exited.load(Ordering::SeqCst)
    }

    /// Working directory of the shell.
    pub fn cwd(&self) -> Option<String> {
        if self.on_host {
            return None;
        }
        process::cwd(self.true_pid()).map(|p| p.to_string_lossy().into_owned())
    }

    /// Children of the shell (what the "process is still running" prompt checks).
    pub fn children(&self) -> Vec<process::ProcessInfo> {
        if self.has_exited() || self.on_host {
            return Vec::new();
        }
        process::children(self.true_pid())
    }

    /// SIGTERM, then SIGKILL after `timeout` if the process is still alive (Windows: terminate).
    pub fn graceful_kill(self: &Arc<Self>, timeout: Duration) -> Result<()> {
        #[cfg(unix)]
        {
            self.kill(Some("SIGTERM"))?;
            let this = self.clone();
            std::thread::spawn(move || {
                std::thread::sleep(timeout);
                if !this.has_exited() && process::is_alive(this.pid) {
                    let _ = this.kill(Some("SIGKILL"));
                }
            });
            Ok(())
        }
        #[cfg(not(unix))]
        {
            let _ = timeout;
            self.kill(None)
        }
    }

    fn drop_master(&self) {
        self.master.lock().take();
    }
}

#[cfg(unix)]
pub(crate) fn signal_number(name: &str) -> Option<i32> {
    let n = name.trim().to_ascii_uppercase();
    let n = n.strip_prefix("SIG").unwrap_or(&n);
    Some(match n {
        "HUP" => libc::SIGHUP,
        "INT" => libc::SIGINT,
        "QUIT" => libc::SIGQUIT,
        "KILL" => libc::SIGKILL,
        "TERM" => libc::SIGTERM,
        "USR1" => libc::SIGUSR1,
        "USR2" => libc::SIGUSR2,
        "STOP" => libc::SIGSTOP,
        "CONT" => libc::SIGCONT,
        "TSTP" => libc::SIGTSTP,
        "WINCH" => libc::SIGWINCH,
        "ALRM" => libc::SIGALRM,
        "PIPE" => libc::SIGPIPE,
        other => return other.parse().ok(),
    })
}

impl StreamBackend for PtyStream {
    fn kind(&self) -> &'static str {
        "pty"
    }

    fn write(&self, data: &[u8]) -> Result<()> {
        match &*self.writer.lock() {
            Some(tx) => tx
                .send(data.to_vec())
                .map_err(|_| Error::closed("the terminal is closed")),
            None => Err(Error::closed("the terminal is closed")),
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        if cols == 0 || rows == 0 {
            return Err(Error::invalid_argument("terminal size must be positive"));
        }
        if let Some(control) = &self.control {
            if self.has_exited() {
                return Ok(());
            }
            return control.resize(cols, rows);
        }
        match &*self.master.lock() {
            Some(m) => m
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| Error::other(e.to_string())),
            // Exited: like node-pty, ignore resizes of a closed pty.
            None => Ok(()),
        }
    }

    fn close(&self) -> Result<()> {
        self.kill(None)
    }

    /// Unix: send `signal` (default SIGHUP, as node-pty does) to the process. Windows:
    /// terminate it.
    fn kill(&self, signal: Option<&str>) -> Result<()> {
        if self.has_exited() {
            return Ok(());
        }
        if let Some(control) = &self.control {
            let _ = signal;
            return control.kill();
        }
        #[cfg(unix)]
        if self.pid != 0 {
            let sig = match signal {
                Some(s) => signal_number(s)
                    .ok_or_else(|| Error::invalid_argument(format!("unknown signal {s}")))?,
                None => libc::SIGHUP,
            };
            let r = unsafe { libc::kill(self.pid as libc::pid_t, sig) };
            if r != 0 {
                let e = std::io::Error::last_os_error();
                if e.raw_os_error() != Some(libc::ESRCH) {
                    return Err(e.into());
                }
            }
            return Ok(());
        }
        let _ = signal;
        match &mut *self.killer.lock() {
            Some(killer) => killer.kill().map_err(Into::into),
            None => Ok(()),
        }
    }

    fn as_any(self: Arc<Self>) -> Arc<dyn std::any::Any + Send + Sync> {
        self
    }
}

/// The command line, environment and working directory of `options` for portable-pty.
pub(crate) fn command_builder(options: &SpawnOptions) -> Result<CommandBuilder> {
    if options.command.is_empty() {
        return Err(Error::invalid_argument("no command given"));
    }
    if runs_on_host(options) {
        return host_command_builder(options);
    }
    let mut cmd = CommandBuilder::new(&options.command);
    cmd.args(&options.args);
    if let Some(env) = &options.env {
        cmd.env_clear();
        for (k, v) in env {
            if !k.is_empty() {
                cmd.env(k, v);
            }
        }
    }
    if let Some(cwd) = options.cwd.as_ref().filter(|c| !c.is_empty()) {
        if !std::path::Path::new(cwd).is_dir() {
            return Err(Error::new(
                "spawnFailed",
                format!("the working directory does not exist (working directory: {cwd})"),
            ));
        }
        cmd.cwd(cwd);
    }
    Ok(cmd)
}

/// Whether `options` is a host program started from inside a Flatpak sandbox.
fn runs_on_host(options: &SpawnOptions) -> bool {
    flatpak::is_sandboxed() && !flatpak::runs_in_sandbox(&options.command)
}

/// `flatpak-spawn --host` for `options`. The sandbox environment stays as it is for
/// `flatpak-spawn` itself (it needs the session bus); the shell gets the host's plus the changes.
fn host_command_builder(options: &SpawnOptions) -> Result<CommandBuilder> {
    // flatpak-spawn reads its own options up to the first argument without a leading dash.
    if options.command.starts_with('-') {
        return Err(Error::invalid_argument("the command can't start with a dash"));
    }
    let mut cmd = CommandBuilder::new(flatpak::FLATPAK_SPAWN);
    // The host side makes the pty the shell's controlling terminal, which fails while
    // flatpak-spawn's own session holds it: no job control, Ctrl+C or SIGWINCH for the shell.
    cmd.set_controlling_tty(false);
    cmd.args(flatpak::host_args(
        &options.command,
        &options.args,
        options.cwd.as_deref(),
        options.env.as_ref(),
        |k| std::env::var(k).ok(),
    ));
    Ok(cmd)
}

/// The initial size of the terminal in `options` (80x30 by default).
pub(crate) fn initial_size(options: &SpawnOptions) -> PtySize {
    PtySize {
        rows: options.rows.filter(|r| *r > 0).unwrap_or(30),
        cols: options.cols.filter(|c| *c > 0).unwrap_or(80),
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Spawn `options.command` in a new pty and register it as a stream.
pub fn spawn(
    registry: &StreamRegistry,
    sink: Arc<dyn StreamSink>,
    options: SpawnOptions,
) -> Result<(u32, Arc<PtyStream>)> {
    if options.elevated {
        #[cfg(windows)]
        return crate::elevated::spawn(registry, sink, options);
        #[cfg(not(windows))]
        return Err(Error::unsupported(
            "elevated terminals are only available on Windows",
        ));
    }
    let cmd = command_builder(&options)?;
    let on_host = runs_on_host(&options);
    let (system, conpty) = crate::conpty::pty_system(options.conpty_dll.as_deref());
    let pair = system
        .openpty(initial_size(&options))
        .map_err(|e| Error::new("spawnFailed", e.to_string()))?;

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
        let mut message = e.to_string();
        if let Some(cwd) = &options.cwd {
            message = format!("{message} (working directory: {cwd})");
        }
        Error::new("spawnFailed", message)
    })?;
    // The child has its own copy of the slave side; ours must go so we see EOF on exit.
    drop(pair.slave);

    let pid = child.process_id().unwrap_or(0);
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| Error::new("spawnFailed", e.to_string()))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| Error::new("spawnFailed", e.to_string()))?;
    let killer = child.clone_killer();

    open_stream(
        registry,
        sink,
        StreamParts {
            pid,
            master: Some(pair.master),
            killer: Some(killer),
            control: None,
            on_host,
            conpty,
            reader,
            writer,
            wait: Box::new(move || match child.wait() {
                Ok(status) => StreamEvent::exit(
                    Some(status.exit_code() as i32),
                    status.signal().map(str::to_string),
                ),
                Err(e) => StreamEvent::error(e.to_string()),
            }),
        },
    )
}

/// What [`open_stream`] needs to run a terminal, local or elevated.
pub(crate) struct StreamParts {
    pub pid: u32,
    pub master: Option<Box<dyn MasterPty + Send>>,
    pub killer: Option<Box<dyn ChildKiller + Send + Sync>>,
    pub control: Option<Control>,
    pub on_host: bool,
    pub conpty: Option<crate::conpty::Kind>,
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    /// Blocks until the process exits and returns its exit event.
    pub wait: Box<dyn FnOnce() -> StreamEvent + Send>,
}

/// Register a running terminal as a stream and start its threads.
pub(crate) fn open_stream(
    registry: &StreamRegistry,
    sink: Arc<dyn StreamSink>,
    parts: StreamParts,
) -> Result<(u32, Arc<PtyStream>)> {
    let StreamParts {
        pid,
        master,
        killer,
        control,
        on_host,
        conpty,
        mut reader,
        mut writer,
        wait,
    } = parts;

    registry.open(sink, StreamOptions::terminal(), move |output| {
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let stream = Arc::new(PtyStream {
            output: output.clone(),
            pid,
            master: Mutex::new(master),
            writer: Mutex::new(Some(tx)),
            killer: Mutex::new(killer),
            control,
            exited: AtomicBool::new(false),
            true_pid: OnceLock::new(),
            on_host,
            conpty,
        });
        let weak = Arc::downgrade(&stream);
        std::thread::Builder::new()
            .name(format!("pty-{}-true-pid", output.id()))
            .spawn(move || {
                std::thread::sleep(TRUE_PID_DELAY);
                if let Some(s) = weak.upgrade() {
                    if !s.has_exited() {
                        s.resolve_true_pid();
                    }
                }
            })
            .map_err(Error::from)?;

        // Writer thread: keeps slow writes (big pastes into a busy program) off the IPC thread
        // and preserves their order.
        std::thread::Builder::new()
            .name(format!("pty-{}-writer", output.id()))
            .spawn(move || {
                for data in rx {
                    if writer.write_all(&data).and_then(|_| writer.flush()).is_err() {
                        break;
                    }
                }
            })
            .map_err(Error::from)?;

        let exit_state = Arc::new((Mutex::new(ExitState::default()), Condvar::new()));

        // Reader thread: blocks on credit (backpressure) before reading more.
        let reader_output = output.clone();
        let reader_exit = exit_state.clone();
        std::thread::Builder::new()
            .name(format!("pty-{}-reader", output.id()))
            .spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    if !reader_output.wait_writable_blocking() {
                        break;
                    }
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if !reader_output.try_push(buf[..n].to_vec()) {
                                break;
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        // EIO on Linux once the child side is closed.
                        Err(_) => break,
                    }
                }
                let (lock, cond) = &*reader_exit;
                lock.lock().eof = true;
                cond.notify_all();
            })
            .map_err(Error::from)?;

        // Waiter thread: reports the exit status once the output is drained.
        let waiter_stream = Arc::downgrade(&stream);
        let waiter_output = output.clone();
        std::thread::Builder::new()
            .name(format!("pty-{}-waiter", output.id()))
            .spawn(move || {
                let event = wait();
                if let Some(s) = waiter_stream.upgrade() {
                    s.exited.store(true, Ordering::SeqCst);
                    // ConPTY only reports EOF to the reader once the pseudoconsole is closed.
                    #[cfg(windows)]
                    s.drop_master();
                }
                {
                    let (lock, cond) = &*exit_state;
                    let mut st = lock.lock();
                    if !st.eof {
                        cond.wait_for(&mut st, EXIT_GRACE);
                    }
                }
                if let Some(s) = waiter_stream.upgrade() {
                    s.drop_master();
                    s.writer.lock().take();
                }
                waiter_output.finish(Some(event));
            })
            .map_err(Error::from)?;

        Ok(stream)
    })
}
