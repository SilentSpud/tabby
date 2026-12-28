//! Elevated ("Run as administrator") terminals on Windows, without a separate helper program.
//!
//! Tabby starts its own executable again through the "runas" verb, which shows the UAC prompt:
//! `tabby.exe --uac-host <pipe base> <tabby pid>`. Before anything else starts, `main` hands
//! that process to [`run_host_if_requested`]. The elevated host opens a ConPTY with the shell
//! in it and relays it over four one-way named pipes, which the unelevated Tabby creates:
//!
//! * `<base>-in`: terminal input, Tabby to host.
//! * `<base>-out`: terminal output, host to Tabby.
//! * `<base>-down`: control messages ([`ToHost`]), one JSON object per line.
//! * `<base>-up`: control replies ([`FromHost`]), one JSON object per line.
//!
//! The pipes are one-way because synchronous reads and writes on one pipe handle wait for each
//! other on Windows.
//!
//! Who may connect:
//! * The pipe names end in 128 random bits, and each pipe takes a single client.
//! * Their access list only allows SYSTEM and Administrators, so programs running without
//!   elevation can't connect, even as the same user. Remote clients are refused.
//! * Tabby checks that every client is the host process it started, and the host checks that
//!   every pipe belongs to the Tabby process named on its command line. Another program can't
//!   pose as Tabby to get an elevated shell, or pose as the host to read a tab's input.

use crate::pty::SpawnOptions;
use parking_lot::Mutex;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::io::{self, BufRead, Read, Write};
use tabby_stream::{Error, Result};

/// The command-line flag that starts Tabby as the elevated host.
pub const HOST_FLAG: &str = "--uac-host";

/// The start of every pipe name. The rest is 32 hex digits.
pub const PIPE_PREFIX: &str = r"\\.\pipe\tabby-uac-";

/// The longest control message either side accepts (a spawn request with a large environment).
const MAX_MESSAGE: u64 = 4 * 1024 * 1024;

/// Control messages from Tabby to the elevated host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ToHost {
    /// Start the shell. Always the first message, and only once.
    Spawn {
        options: SpawnOptions,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Kill,
}

/// Control messages from the elevated host to Tabby.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FromHost {
    /// The shell started with this process id.
    Spawned { pid: u32 },
    /// The shell could not start.
    Error { message: String },
    /// The shell exited.
    Exit { code: Option<i32> },
}

/// Write one control message as a line of JSON.
pub fn write_message<W: Write, T: Serialize>(w: &mut W, message: &T) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    w.write_all(&line)?;
    w.flush()
}

/// Read one control message. `None` at the end of the pipe.
pub fn read_message<R: BufRead, T: DeserializeOwned>(r: &mut R) -> io::Result<Option<T>> {
    let mut line = Vec::new();
    let n = (&mut *r).take(MAX_MESSAGE).read_until(b'\n', &mut line)?;
    if n == 0 {
        return Ok(None);
    }
    if line.last() != Some(&b'\n') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "control message too long or cut off",
        ));
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

/// The pipe base name and Tabby's process id, if `args` (as from `std::env::args`) start the
/// elevated host.
pub fn host_args(args: &[String]) -> Option<(String, u32)> {
    if args.len() != 4 || args[1] != HOST_FLAG {
        return None;
    }
    let base = &args[2];
    let suffix = base.strip_prefix(PIPE_PREFIX)?;
    if suffix.len() != 32 || !suffix.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let pid = args[3].parse().ok().filter(|p| *p != 0)?;
    Some((base.clone(), pid))
}

/// Quote arguments into a Windows command line, so that `CommandLineToArgvW` (and the C
/// runtime) reads them back unchanged.
pub fn quote_args(args: &[String]) -> String {
    let mut line = String::new();
    for (i, arg) in args.iter().enumerate() {
        if i > 0 {
            line.push(' ');
        }
        if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\x0b', '"']) {
            line.push_str(arg);
            continue;
        }
        line.push('"');
        let mut backslashes = 0;
        for c in arg.chars() {
            match c {
                '\\' => backslashes += 1,
                '"' => {
                    // Escape the backslashes before a quote, then the quote itself.
                    line.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                    line.push('"');
                    backslashes = 0;
                }
                _ => {
                    line.extend(std::iter::repeat_n('\\', backslashes));
                    line.push(c);
                    backslashes = 0;
                }
            }
        }
        // Backslashes before the closing quote are doubled so they don't escape it.
        line.extend(std::iter::repeat_n('\\', backslashes * 2));
        line.push('"');
    }
    line
}

/// The control pipe to an elevated host, held by its [`crate::PtyStream`].
pub struct Control {
    pipe: Mutex<Box<dyn Write + Send>>,
}

impl Control {
    /// Wraps the write end of the pipe to the host.
    pub fn new(pipe: Box<dyn Write + Send>) -> Self {
        Control {
            pipe: Mutex::new(pipe),
        }
    }

    fn send(&self, message: &ToHost) -> Result<()> {
        write_message(&mut *self.pipe.lock(), message)
            .map_err(|_| Error::closed("the terminal is closed"))
    }

    /// Sends the new size to the host. Errors with `closed` once the pipe is gone.
    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.send(&ToHost::Resize { cols, rows })
    }

    /// Asks the host to kill the process. Errors with `closed` once the pipe is gone.
    pub fn kill(&self) -> Result<()> {
        self.send(&ToHost::Kill)
    }
}

/// If this process was started as the elevated host, run it and return its exit code. Call it
/// first thing in `main`, before any window or runtime starts.
pub fn run_host_if_requested() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    let (base, parent) = host_args(&args)?;
    #[cfg(windows)]
    return Some(win::run_host(&base, parent));
    #[cfg(not(windows))]
    {
        let _ = (base, parent);
        Some(1)
    }
}

#[cfg(windows)]
pub use win::{spawn, spawn_detached};

#[cfg(windows)]
mod win {
    use super::*;
    use crate::pty::{command_builder, initial_size, open_stream, PtyStream, StreamParts};
    use portable_pty::{native_pty_system, PtySize};
    use std::ffi::OsStr;
    use std::fs::{File, OpenOptions};
    use std::io::BufReader;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use std::time::{Duration, Instant};
    use tabby_stream::{StreamEvent, StreamRegistry, StreamSink};
    use windows_sys::Win32::Foundation::{
        LocalFree, ERROR_CANCELLED, ERROR_OPERATION_ABORTED, ERROR_PIPE_CONNECTED, GENERIC_READ,
        GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::Cryptography::{
        BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
    };
    use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_READ_ATTRIBUTES, PIPE_ACCESS_INBOUND,
        PIPE_ACCESS_OUTBOUND,
    };
    use windows_sys::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId,
        GetNamedPipeServerProcessId, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, GetCurrentThreadId, GetProcessId, OpenThread, WaitForSingleObject,
        THREAD_TERMINATE,
    };
    use windows_sys::Win32::System::IO::CancelSynchronousIo;
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS,
        SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{SW_HIDE, SW_SHOWNORMAL};

    /// The UAC prompt itself has no time limit (ShellExecuteEx waits for the answer); this is
    /// how long the started host then has to connect.
    const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
    /// How long the host waits for the last output after the shell exited.
    const EXIT_GRACE: Duration = Duration::from_secs(1);
    /// Pipe buffer size.
    const PIPE_BUFFER: u32 = 64 * 1024;
    /// SYSTEM and Administrators only, not inherited from the parent.
    const PIPE_SDDL: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)";

    fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
        s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
    }

    fn spawn_failed(message: impl std::fmt::Display) -> Error {
        Error::new("spawnFailed", message.to_string())
    }

    fn random_pipe_base() -> io::Result<String> {
        let mut bytes = [0u8; 16];
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status != 0 {
            return Err(io::Error::other(format!(
                "BCryptGenRandom failed: {status:#x}"
            )));
        }
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        Ok(format!("{PIPE_PREFIX}{hex}"))
    }

    struct SecurityDescriptor(PSECURITY_DESCRIPTOR);

    impl SecurityDescriptor {
        fn from_sddl(sddl: &str) -> io::Result<Self> {
            let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
            let ok = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    wide(sddl).as_ptr(),
                    SDDL_REVISION_1,
                    &mut sd,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(SecurityDescriptor(sd))
        }
    }

    impl Drop for SecurityDescriptor {
        fn drop(&mut self) {
            unsafe { LocalFree(self.0 as _) };
        }
    }

    /// Create the server end of a one-way pipe. `outbound`: Tabby writes to it.
    fn create_pipe(name: &str, outbound: bool, sd: &SecurityDescriptor) -> io::Result<File> {
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: 0,
        };
        let access = if outbound {
            PIPE_ACCESS_OUTBOUND
        } else {
            PIPE_ACCESS_INBOUND
        };
        let handle = unsafe {
            CreateNamedPipeW(
                wide(name).as_ptr(),
                access | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                1,
                PIPE_BUFFER,
                PIPE_BUFFER,
                0,
                &sa,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { File::from_raw_handle(handle as RawHandle) })
    }

    /// Start `file` with the "runas" verb, which shows the UAC prompt and waits for the answer.
    /// Returns the started process.
    fn run_as_admin(
        file: &OsStr,
        parameters: &str,
        directory: Option<&str>,
        show: i32,
    ) -> io::Result<OwnedHandle> {
        let verb = wide("runas");
        let file = wide(file);
        let parameters = wide(parameters);
        let directory = directory.map(wide);
        // ShellExecuteEx may hand the request to shell extensions, which expect COM.
        let com = unsafe {
            CoInitializeEx(
                std::ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            )
        };
        let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = parameters.as_ptr();
        info.lpDirectory = directory.as_ref().map_or(std::ptr::null(), |d| d.as_ptr());
        info.nShow = show;
        let ok = unsafe { ShellExecuteExW(&mut info) };
        let error = io::Error::last_os_error();
        if com >= 0 {
            unsafe { CoUninitialize() };
        }
        if ok == 0 {
            return Err(error);
        }
        if info.hProcess.is_null() {
            return Err(io::Error::other("no process was started"));
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(info.hProcess as RawHandle) })
    }

    fn elevation_error(e: io::Error) -> Error {
        if e.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            Error::new("cancelled", "the administrator prompt was cancelled")
        } else {
            spawn_failed(format!("could not start as administrator: {e}"))
        }
    }

    /// Wait for `host` to connect to every pipe, in order. Gives up when `host` exits or after
    /// [`CONNECT_TIMEOUT`].
    fn connect_all(pipes: &[&File], host: &OwnedHandle) -> io::Result<()> {
        let thread: HANDLE = unsafe { OpenThread(THREAD_TERMINATE, 0, GetCurrentThreadId()) };
        if thread.is_null() {
            return Err(io::Error::last_os_error());
        }
        let thread = unsafe { OwnedHandle::from_raw_handle(thread as RawHandle) };
        let done = Arc::new(AtomicBool::new(false));
        let gave_up = Arc::new(AtomicBool::new(false));
        let watchdog = {
            let done = done.clone();
            let gave_up = gave_up.clone();
            let host = host.as_raw_handle() as usize;
            let thread = thread.as_raw_handle() as usize;
            std::thread::spawn(move || {
                let start = Instant::now();
                while !done.load(Ordering::SeqCst) {
                    let exited =
                        unsafe { WaitForSingleObject(host as HANDLE, 50) } == WAIT_OBJECT_0;
                    if exited || start.elapsed() > CONNECT_TIMEOUT {
                        gave_up.store(true, Ordering::SeqCst);
                        // Keep cancelling: the connecting thread may be between two pipes.
                        unsafe { CancelSynchronousIo(thread as HANDLE) };
                        std::thread::sleep(Duration::from_millis(20));
                    }
                }
            })
        };
        let mut result = Ok(());
        for pipe in pipes {
            if gave_up.load(Ordering::SeqCst) {
                result = Err(io::Error::from_raw_os_error(ERROR_OPERATION_ABORTED as i32));
                break;
            }
            let ok =
                unsafe { ConnectNamedPipe(pipe.as_raw_handle() as HANDLE, std::ptr::null_mut()) };
            if ok == 0 {
                let e = io::Error::last_os_error();
                if e.raw_os_error() != Some(ERROR_PIPE_CONNECTED as i32) {
                    result = Err(e);
                    break;
                }
            }
        }
        done.store(true, Ordering::SeqCst);
        let _ = watchdog.join();
        drop(thread);
        result
    }

    fn client_pid(pipe: &File) -> io::Result<u32> {
        let mut pid = 0;
        if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle() as HANDLE, &mut pid) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(pid)
    }

    fn server_pid(pipe: &File) -> io::Result<u32> {
        let mut pid = 0;
        if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle() as HANDLE, &mut pid) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(pid)
    }

    /// Start an elevated terminal through the host and register it as a stream.
    pub fn spawn(
        registry: &StreamRegistry,
        sink: Arc<dyn StreamSink>,
        options: SpawnOptions,
    ) -> Result<(u32, Arc<PtyStream>)> {
        spawn_via(registry, sink, options, PIPE_SDDL, |base| {
            let exe = std::env::current_exe()?;
            let parameters = format!("{HOST_FLAG} {base} {}", unsafe { GetCurrentProcessId() });
            run_as_admin(exe.as_os_str(), &parameters, None, SW_HIDE)
        })
    }

    /// [`spawn`] with the pipes' access list and the way the host is started given, so tests
    /// can run the host in-process without elevation.
    fn spawn_via(
        registry: &StreamRegistry,
        sink: Arc<dyn StreamSink>,
        mut options: SpawnOptions,
        sddl: &str,
        launch: impl FnOnce(&str) -> io::Result<OwnedHandle>,
    ) -> Result<(u32, Arc<PtyStream>)> {
        if options.command.is_empty() {
            return Err(Error::invalid_argument("no command given"));
        }
        options.elevated = false;

        let base = random_pipe_base()?;
        let sd = SecurityDescriptor::from_sddl(sddl)?;
        let input = create_pipe(&format!("{base}-in"), true, &sd)?;
        let output = create_pipe(&format!("{base}-out"), false, &sd)?;
        let down = create_pipe(&format!("{base}-down"), true, &sd)?;
        let up = create_pipe(&format!("{base}-up"), false, &sd)?;
        drop(sd);

        let host = launch(&base).map_err(elevation_error)?;
        let host_pid = unsafe { GetProcessId(host.as_raw_handle() as HANDLE) };

        connect_all(&[&down, &up, &input, &output], &host)
            .map_err(|e| spawn_failed(format!("the elevated terminal did not start: {e}")))?;
        for pipe in [&down, &up, &input, &output] {
            if client_pid(pipe)? != host_pid {
                return Err(spawn_failed(
                    "an unexpected process connected to the elevated terminal",
                ));
            }
        }

        let mut down = down;
        let mut up = BufReader::new(up);
        write_message(&mut down, &ToHost::Spawn { options })
            .map_err(|e| spawn_failed(format!("the elevated terminal did not start: {e}")))?;
        let pid = match read_message::<_, FromHost>(&mut up) {
            Ok(Some(FromHost::Spawned { pid })) => pid,
            Ok(Some(FromHost::Error { message })) => return Err(spawn_failed(message)),
            Ok(_) => {
                return Err(spawn_failed(
                    "the elevated terminal closed before it started",
                ))
            }
            Err(e) => {
                return Err(spawn_failed(format!(
                    "the elevated terminal did not start: {e}"
                )))
            }
        };

        open_stream(
            registry,
            sink,
            StreamParts {
                pid,
                master: None,
                killer: None,
                control: Some(Control::new(Box::new(down))),
                on_host: false,
                conpty: Some(crate::conpty::Kind::System),
                reader: Box::new(output),
                writer: Box::new(input),
                wait: Box::new(move || {
                    // Keep the host's handle until it has exited.
                    let _host = host;
                    loop {
                        match read_message::<_, FromHost>(&mut up) {
                            Ok(Some(FromHost::Exit { code })) => {
                                return StreamEvent::exit(code, None)
                            }
                            Ok(Some(_)) => continue,
                            Ok(None) | Err(_) => return StreamEvent::exit(None, None),
                        }
                    }
                }),
            },
        )
    }

    /// `uac_spawn`: start `command` elevated and detached, without a terminal. Returns its pid.
    pub fn spawn_detached(command: &str, args: &[String], cwd: Option<&str>) -> Result<u32> {
        let process = run_as_admin(
            OsStr::new(command),
            &quote_args(args),
            cwd.filter(|c| !c.is_empty()),
            SW_SHOWNORMAL,
        )
        .map_err(elevation_error)?;
        Ok(unsafe { GetProcessId(process.as_raw_handle() as HANDLE) })
    }

    /// Open the client end of one of Tabby's pipes and check that Tabby (`parent`) owns it.
    fn open_pipe(name: &str, write: bool, parent: u32) -> io::Result<File> {
        let access = if write { GENERIC_WRITE } else { GENERIC_READ };
        let pipe = OpenOptions::new()
            .access_mode(access | FILE_READ_ATTRIBUTES)
            .open(name)?;
        if server_pid(&pipe)? != parent {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "the pipe does not belong to Tabby",
            ));
        }
        Ok(pipe)
    }

    /// The elevated host: run the shell in a ConPTY and relay it over Tabby's pipes.
    pub fn run_host(base: &str, parent: u32) -> i32 {
        match host(base, parent) {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("tabby {HOST_FLAG}: {e}");
                1
            }
        }
    }

    fn host(base: &str, parent: u32) -> io::Result<()> {
        // Same order as Tabby connects them.
        let down = open_pipe(&format!("{base}-down"), false, parent)?;
        let mut up = open_pipe(&format!("{base}-up"), true, parent)?;
        let mut input = open_pipe(&format!("{base}-in"), false, parent)?;
        let mut output = open_pipe(&format!("{base}-out"), true, parent)?;
        let mut down = BufReader::new(down);

        let options = match read_message::<_, ToHost>(&mut down)? {
            Some(ToHost::Spawn { options }) => options,
            Some(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "expected a spawn request",
                ))
            }
            None => return Ok(()),
        };

        let started = (|| -> Result<_> {
            let cmd = command_builder(&options)?;
            let pair = native_pty_system()
                .openpty(initial_size(&options))
                .map_err(spawn_failed)?;
            let child = pair.slave.spawn_command(cmd).map_err(|e| {
                let mut message = e.to_string();
                if let Some(cwd) = &options.cwd {
                    message = format!("{message} (working directory: {cwd})");
                }
                spawn_failed(message)
            })?;
            drop(pair.slave);
            let reader = pair.master.try_clone_reader().map_err(spawn_failed)?;
            let writer = pair.master.take_writer().map_err(spawn_failed)?;
            Ok((pair.master, child, reader, writer))
        })();
        let (master, mut child, mut reader, mut writer) = match started {
            Ok(s) => s,
            Err(e) => {
                write_message(&mut up, &FromHost::Error { message: e.message })?;
                return Ok(());
            }
        };
        write_message(
            &mut up,
            &FromHost::Spawned {
                pid: child.process_id().unwrap_or(0),
            },
        )?;

        let master = Arc::new(Mutex::new(Some(master)));
        let mut killer = child.clone_killer();

        // Input: Tabby -> shell.
        std::thread::spawn(move || {
            let _ = io::copy(&mut input, &mut writer);
        });

        // Output: shell -> Tabby. Signals when the ConPTY has no more output.
        let (eof_tx, eof_rx) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if output.write_all(&buf[..n]).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            let _ = eof_tx.send(());
        });

        // Control: resizes and kills. When Tabby goes away the shell goes with it.
        let control_master = master.clone();
        std::thread::spawn(move || loop {
            match read_message::<_, ToHost>(&mut down) {
                Ok(Some(ToHost::Resize { cols, rows })) => {
                    if cols > 0 && rows > 0 {
                        if let Some(m) = &*control_master.lock() {
                            let _ = m.resize(PtySize {
                                rows,
                                cols,
                                pixel_width: 0,
                                pixel_height: 0,
                            });
                        }
                    }
                }
                Ok(Some(ToHost::Spawn { .. })) => {}
                Ok(Some(ToHost::Kill)) | Ok(None) | Err(_) => {
                    let _ = killer.kill();
                    break;
                }
            }
        });

        let status = child.wait();
        // ConPTY only ends the output once the pseudoconsole is closed.
        master.lock().take();
        let _ = eof_rx.recv_timeout(EXIT_GRACE);
        let code = status.ok().map(|s| s.exit_code() as i32);
        write_message(&mut up, &FromHost::Exit { code })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::time::Duration;
        use tabby_stream::{MemorySink, StreamRegistry};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        };

        const T: Duration = Duration::from_secs(20);
        /// The real access list plus the pipes' owner, so this unelevated test can connect.
        const TEST_SDDL: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;OW)";

        /// Run the host on a thread of this process instead of an elevated `tabby.exe`.
        fn in_process(base: &str) -> io::Result<OwnedHandle> {
            let base = base.to_string();
            let parent = unsafe { GetCurrentProcessId() };
            std::thread::spawn(move || {
                let _ = host(&base, parent);
            });
            let handle = unsafe {
                OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                    0,
                    GetCurrentProcessId(),
                )
            };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
        }

        fn cmd(script: &str) -> SpawnOptions {
            SpawnOptions {
                command: "cmd.exe".into(),
                args: vec!["/d".into(), "/c".into(), script.into()],
                cols: Some(100),
                rows: Some(30),
                elevated: true,
                ..Default::default()
            }
        }

        /// ConPTY asks for the cursor position (`ESC[6n`) and waits for the answer, which xterm
        /// gives in the app.
        async fn answer_cursor_query(registry: &StreamRegistry, id: u32, sink: &MemorySink) {
            let deadline = std::time::Instant::now() + T;
            while !String::from_utf8_lossy(&sink.data()).contains("\x1b[6n") {
                if sink.events().iter().any(|e| e.is_closed()) {
                    return;
                }
                assert!(std::time::Instant::now() < deadline, "no cursor query");
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            let _ = registry.write(id, b"\x1b[1;1R");
        }

        fn exit_code(sink: &MemorySink) -> Option<i64> {
            sink.events()
                .iter()
                .find(|e| e.event == "exit")
                .and_then(|e| e.data.as_ref()?.get("code")?.as_i64())
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn relays_output_and_exit_code() {
            let registry = StreamRegistry::new();
            let sink = MemorySink::new();
            let (id, stream) = spawn_via(
                &registry,
                Arc::new(sink.clone()),
                cmd("echo elevated-hello& exit 3"),
                TEST_SDDL,
                in_process,
            )
            .unwrap();
            assert!(stream.pid() > 0);
            answer_cursor_query(&registry, id, &sink).await;
            sink.wait_closed(T).await;
            let out = String::from_utf8_lossy(&sink.data()).into_owned();
            assert!(out.contains("elevated-hello"), "output was {out:?}");
            assert_eq!(exit_code(&sink), Some(3));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn relays_input_resize_and_kill() {
            let registry = StreamRegistry::new();
            let sink = MemorySink::new();
            let mut opts = cmd("");
            opts.args = vec!["/d".into(), "/q".into(), "/k".into()];
            let (id, stream) = spawn_via(
                &registry,
                Arc::new(sink.clone()),
                opts,
                TEST_SDDL,
                in_process,
            )
            .unwrap();
            answer_cursor_query(&registry, id, &sink).await;
            registry.resize(id, 120, 40).unwrap();
            // The shell expands the variable, so this proves the input ran, and `mode con`
            // shows the new width.
            registry
                .write(id, b"echo typed-%COMSPEC:~0,1%& mode con\r")
                .unwrap();
            let deadline = std::time::Instant::now() + T;
            let done = |out: &str| out.contains("typed-C") && out.contains("120");
            while !done(&String::from_utf8_lossy(&sink.data())) {
                assert!(
                    std::time::Instant::now() < deadline,
                    "no echo: {:?}",
                    String::from_utf8_lossy(&sink.data())
                );
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            registry.kill(id, None).unwrap();
            sink.wait_closed(T).await;
            assert!(stream.has_exited());
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn reports_spawn_failures() {
            let registry = StreamRegistry::new();
            let err = spawn_via(
                &registry,
                Arc::new(MemorySink::new()),
                SpawnOptions {
                    command: r"C:\no\such\program.exe".into(),
                    elevated: true,
                    ..Default::default()
                },
                TEST_SDDL,
                in_process,
            )
            .err()
            .unwrap();
            assert_eq!(err.kind, "spawnFailed");
            assert!(registry.is_empty());
        }

        #[test]
        fn gives_up_when_the_host_never_connects() {
            let registry = StreamRegistry::new();
            // A process that exits at once and never opens the pipes.
            let err = spawn_via(
                &registry,
                Arc::new(MemorySink::new()),
                cmd("exit"),
                TEST_SDDL,
                |_| {
                    let child = std::process::Command::new("cmd.exe")
                        .args(["/c", "exit"])
                        .spawn()?;
                    let handle = unsafe {
                        OpenProcess(
                            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                            0,
                            child.id(),
                        )
                    };
                    if handle.is_null() {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(unsafe { OwnedHandle::from_raw_handle(handle as RawHandle) })
                },
            )
            .err()
            .unwrap();
            assert_eq!(err.kind, "spawnFailed");
            assert!(err.message.contains("did not start"), "{}", err.message);
        }

        #[test]
        fn unelevated_clients_are_refused() {
            let is_admin = std::process::Command::new("net")
                .arg("session")
                .output()
                .is_ok_and(|o| o.status.success());
            if is_admin {
                return; // Administrators may connect by design.
            }
            let base = random_pipe_base().unwrap();
            let sd = SecurityDescriptor::from_sddl(PIPE_SDDL).unwrap();
            let name = format!("{base}-in");
            let _server = create_pipe(&name, true, &sd).unwrap();
            let err = OpenOptions::new().read(true).open(&name).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::PermissionDenied, "{err}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn messages_round_trip() {
        let mut buf = Vec::new();
        let spawn = ToHost::Spawn {
            options: SpawnOptions {
                command: "cmd.exe".into(),
                args: vec!["/k".into()],
                cwd: Some(r"C:\Users".into()),
                env: Some([("A".to_string(), "b".to_string())].into()),
                cols: Some(120),
                rows: Some(40),
                elevated: false,
                conpty_dll: None,
            },
        };
        write_message(&mut buf, &spawn).unwrap();
        write_message(&mut buf, &ToHost::Resize { cols: 10, rows: 5 }).unwrap();
        write_message(&mut buf, &ToHost::Kill).unwrap();
        let mut r = Cursor::new(buf);
        assert_eq!(read_message::<_, ToHost>(&mut r).unwrap(), Some(spawn));
        assert_eq!(
            read_message::<_, ToHost>(&mut r).unwrap(),
            Some(ToHost::Resize { cols: 10, rows: 5 })
        );
        assert_eq!(
            read_message::<_, ToHost>(&mut r).unwrap(),
            Some(ToHost::Kill)
        );
        assert_eq!(read_message::<_, ToHost>(&mut r).unwrap(), None);

        let mut buf = Vec::new();
        write_message(&mut buf, &FromHost::Exit { code: Some(3) }).unwrap();
        assert_eq!(
            String::from_utf8_lossy(&buf),
            "{\"type\":\"exit\",\"code\":3}\n"
        );
    }

    #[test]
    fn never_sends_the_downloaded_conpty_to_the_host() {
        let options = SpawnOptions {
            command: "cmd.exe".into(),
            conpty_dll: Some(r"C:\Users\me\AppData\Local\conpty".into()),
            ..Default::default()
        };
        let mut buf = Vec::new();
        write_message(&mut buf, &ToHost::Spawn { options }).unwrap();
        assert!(!String::from_utf8(buf).unwrap().contains("conpty"));
    }

    #[test]
    fn rejects_bad_messages() {
        let mut r = Cursor::new(b"{\"type\":\"nope\"}\n".to_vec());
        assert!(read_message::<_, ToHost>(&mut r).is_err());
        // Cut off before the newline.
        let mut r = Cursor::new(b"{\"type\":\"kill\"}".to_vec());
        assert!(read_message::<_, ToHost>(&mut r).is_err());
    }

    #[test]
    fn parses_host_args() {
        let base = format!("{PIPE_PREFIX}{}", "0123456789abcdef0123456789ABCDEF");
        assert_eq!(
            host_args(&args(&["tabby.exe", HOST_FLAG, &base, "42"])),
            Some((base.clone(), 42))
        );
        assert_eq!(host_args(&args(&["tabby.exe"])), None);
        assert_eq!(
            host_args(&args(&["tabby.exe", "--other", &base, "42"])),
            None
        );
        assert_eq!(
            host_args(&args(&["tabby.exe", HOST_FLAG, &base, "0"])),
            None
        );
        assert_eq!(
            host_args(&args(&["tabby.exe", HOST_FLAG, &base, "x"])),
            None
        );
        assert_eq!(
            host_args(&args(&["tabby.exe", HOST_FLAG, &base, "42", "more"])),
            None
        );
        assert_eq!(
            host_args(&args(&[
                "tabby.exe",
                HOST_FLAG,
                r"\\.\pipe\other-0123",
                "42"
            ])),
            None
        );
        assert_eq!(
            host_args(&args(&[
                "tabby.exe",
                HOST_FLAG,
                &format!("{PIPE_PREFIX}0123456789abcdef0123456789abcdeg"),
                "42"
            ])),
            None
        );
    }

    #[test]
    fn quotes_windows_arguments() {
        assert_eq!(quote_args(&args(&["a", "b"])), "a b");
        assert_eq!(quote_args(&args(&[""])), "\"\"");
        assert_eq!(quote_args(&args(&["a b"])), "\"a b\"");
        assert_eq!(quote_args(&args(&[r#"say "hi""#])), r#""say \"hi\"""#);
        assert_eq!(quote_args(&args(&[r"C:\dir\"])), r"C:\dir\");
        assert_eq!(quote_args(&args(&[r"C:\my dir\"])), r#""C:\my dir\\""#);
        assert_eq!(quote_args(&args(&[r#"a\"b"#])), r#""a\\\"b""#);
    }
}
