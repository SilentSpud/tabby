//! A portable-pty [`PtySystem`] over a conpty.dll loaded from a given path.
//!
//! portable-pty 0.9 only sideloads `LoadLibrary("conpty.dll")` by bare name, once per process
//! (exe dir or DLL search path), so it can't use the per-user download or switch per terminal.
//! The command line, environment and directory are built as portable-pty's own ConPTY does.

use anyhow::{bail, Context};
use portable_pty::{
    Child, ChildKiller, CommandBuilder, ExitStatus, MasterPty, PtyPair, PtySize, PtySystem,
    SlavePty,
};
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::{mem, ptr};
use windows_sys::core::HRESULT;
use windows_sys::Win32::Foundation::{FreeLibrary, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0};
use windows_sys::Win32::System::Console::{COORD, HPCON};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::LibraryLoader::{
    GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
    LOAD_LIBRARY_SEARCH_SYSTEM32,
};
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess, GetProcessId,
    InitializeProcThreadAttributeList, TerminateProcess, UpdateProcThreadAttribute,
    WaitForSingleObject, CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, INFINITE,
    LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
    STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

// The flags portable-pty passes, so both ConPTYs behave alike.
const PSEUDOCONSOLE_INHERIT_CURSOR: u32 = 0x1;
const PSEUDOCONSOLE_RESIZE_QUIRK: u32 = 0x2;
const PSEUDOCONSOLE_WIN32_INPUT_MODE: u32 = 0x4;

type CreateFn = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HPCON) -> HRESULT;
type ResizeFn = unsafe extern "system" fn(HPCON, COORD) -> HRESULT;
type CloseFn = unsafe extern "system" fn(HPCON);

/// The pseudoconsole functions of one loaded conpty.dll. Never unloaded: consoles outlive
/// any one caller.
struct ConPtyDll {
    create: CreateFn,
    resize: ResizeFn,
    close: CloseFn,
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}

fn load(dll: &Path) -> io::Result<&'static ConPtyDll> {
    static LOADED: Mutex<Vec<(PathBuf, &'static ConPtyDll)>> = Mutex::new(Vec::new());
    let mut loaded = LOADED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, funcs)) = loaded.iter().find(|(p, _)| p == dll) {
        return Ok(funcs);
    }
    if !dll.is_absolute() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "conpty.dll path must be absolute"));
    }
    let path = wide(dll.as_os_str());
    // Its own imports come from its directory and System32 only, never the DLL search path.
    let module = unsafe {
        LoadLibraryExW(
            path.as_ptr(),
            ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    };
    if module.is_null() {
        return Err(io::Error::last_os_error());
    }
    let symbol = |name: &[u8]| unsafe { GetProcAddress(module, name.as_ptr()) };
    let (Some(create), Some(resize), Some(close)) = (
        symbol(b"CreatePseudoConsole\0"),
        symbol(b"ResizePseudoConsole\0"),
        symbol(b"ClosePseudoConsole\0"),
    ) else {
        unsafe { FreeLibrary(module) };
        return Err(io::Error::new(io::ErrorKind::InvalidData, "conpty.dll lacks the pseudoconsole functions"));
    };
    let funcs: &'static ConPtyDll = Box::leak(Box::new(unsafe {
        ConPtyDll {
            create: mem::transmute::<unsafe extern "system" fn() -> isize, CreateFn>(create),
            resize: mem::transmute::<unsafe extern "system" fn() -> isize, ResizeFn>(resize),
            close: mem::transmute::<unsafe extern "system" fn() -> isize, CloseFn>(close),
        }
    }));
    loaded.push((dll.to_path_buf(), funcs));
    Ok(funcs)
}

/// ConPTY from the conpty.dll at `dll`; OpenConsole.exe must sit next to it.
pub struct DllPtySystem {
    dll: &'static ConPtyDll,
}

impl DllPtySystem {
    pub fn load(dll: &Path) -> io::Result<Self> {
        Ok(Self { dll: load(dll)? })
    }
}

fn coord(size: &PtySize) -> COORD {
    COORD {
        X: size.cols as i16,
        Y: size.rows as i16,
    }
}

struct PseudoConsole {
    dll: &'static ConPtyDll,
    handle: HPCON,
}

impl Drop for PseudoConsole {
    fn drop(&mut self) {
        unsafe { (self.dll.close)(self.handle) };
    }
}

struct Inner {
    con: PseudoConsole,
    reader: File,
    writer: Option<File>,
    size: PtySize,
}

impl PtySystem for DllPtySystem {
    fn openpty(&self, size: PtySize) -> anyhow::Result<PtyPair> {
        let (in_read, in_write) = pipe()?;
        let (out_read, out_write) = pipe()?;
        let mut handle: HPCON = 0;
        let hr = unsafe {
            (self.dll.create)(
                coord(&size),
                in_read.as_raw_handle(),
                out_write.as_raw_handle(),
                PSEUDOCONSOLE_INHERIT_CURSOR | PSEUDOCONSOLE_RESIZE_QUIRK | PSEUDOCONSOLE_WIN32_INPUT_MODE,
                &mut handle,
            )
        };
        if hr != 0 {
            bail!("failed to create pseudo console: HRESULT {hr:#010x}");
        }
        // ConPTY holds its own duplicates of the far ends.
        drop((in_read, out_write));
        let inner = Arc::new(Mutex::new(Inner {
            con: PseudoConsole { dll: self.dll, handle },
            reader: out_read,
            writer: Some(in_write),
            size,
        }));
        Ok(PtyPair {
            master: Box::new(Master(inner.clone())),
            slave: Box::new(Slave(inner)),
        })
    }
}

/// An anonymous pipe, not inheritable: (read end, write end).
fn pipe() -> io::Result<(File, File)> {
    let (mut read, mut write): (HANDLE, HANDLE) = (ptr::null_mut(), ptr::null_mut());
    if unsafe { CreatePipe(&mut read, &mut write, ptr::null(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { (File::from_raw_handle(read), File::from_raw_handle(write)) })
}

struct Master(Arc<Mutex<Inner>>);
struct Slave(Arc<Mutex<Inner>>);

fn lock(inner: &Mutex<Inner>) -> std::sync::MutexGuard<'_, Inner> {
    inner.lock().unwrap_or_else(|e| e.into_inner())
}

impl MasterPty for Master {
    fn resize(&self, size: PtySize) -> anyhow::Result<()> {
        let mut inner = lock(&self.0);
        let hr = unsafe { (inner.con.dll.resize)(inner.con.handle, coord(&size)) };
        if hr != 0 {
            bail!("failed to resize console to {}x{}: HRESULT {hr:#010x}", size.cols, size.rows);
        }
        inner.size = size;
        Ok(())
    }

    fn get_size(&self) -> anyhow::Result<PtySize> {
        Ok(lock(&self.0).size)
    }

    fn try_clone_reader(&self) -> anyhow::Result<Box<dyn io::Read + Send>> {
        Ok(Box::new(lock(&self.0).reader.try_clone()?))
    }

    fn take_writer(&self) -> anyhow::Result<Box<dyn io::Write + Send>> {
        Ok(Box::new(lock(&self.0).writer.take().context("writer already taken")?))
    }
}

impl SlavePty for Slave {
    fn spawn_command(&self, cmd: CommandBuilder) -> anyhow::Result<Box<dyn Child + Send + Sync>> {
        let con = lock(&self.0).con.handle;
        Ok(Box::new(spawn(con, &cmd)?))
    }
}

struct AttributeList(Vec<u8>);

impl AttributeList {
    fn with_pseudoconsole(con: HPCON) -> io::Result<Self> {
        let mut size = 0usize;
        unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut size) };
        let mut list = Self(vec![0u8; size]);
        if unsafe { InitializeProcThreadAttributeList(list.ptr(), 1, 0, &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // The attribute's value is the HPCON itself, not a pointer to it.
        let ok = unsafe {
            UpdateProcThreadAttribute(
                list.ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                con as *const _,
                mem::size_of::<HPCON>(),
                ptr::null_mut(),
                ptr::null(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(list)
    }

    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr() as _
    }
}

impl Drop for AttributeList {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.ptr()) };
    }
}

fn spawn(con: HPCON, cmd: &CommandBuilder) -> anyhow::Result<ProcessChild> {
    let (exe, mut cmdline) = command_line(cmd)?;
    let exe = wide(&exe);
    let mut env = environment_block(cmd);
    let cwd = current_directory(cmd).map(|d| wide(&d));

    let mut attrs = AttributeList::with_pseudoconsole(con)?;
    let mut si: STARTUPINFOEXW = unsafe { mem::zeroed() };
    si.StartupInfo.cb = mem::size_of::<STARTUPINFOEXW>() as u32;
    // Without this the child can inherit Tabby's own redirected stdio instead of the console.
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
    si.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
    si.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
    si.lpAttributeList = attrs.ptr();

    let mut pi: PROCESS_INFORMATION = unsafe { mem::zeroed() };
    let ok = unsafe {
        CreateProcessW(
            exe.as_ptr(),
            cmdline.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env.as_mut_ptr() as *const _,
            cwd.as_ref().map_or(ptr::null(), |c| c.as_ptr()),
            &si.StartupInfo,
            &mut pi,
        )
    };
    if ok == 0 {
        let err = io::Error::last_os_error();
        bail!("CreateProcessW `{}` failed: {err}", String::from_utf16_lossy(&cmdline[..cmdline.len() - 1]));
    }
    drop(unsafe { OwnedHandle::from_raw_handle(pi.hThread) });
    Ok(ProcessChild(Arc::new(unsafe { OwnedHandle::from_raw_handle(pi.hProcess) })))
}

/// portable-pty's PATH lookup: the name as given, then with each PATHEXT extension.
fn search_path(cmd: &CommandBuilder, exe: &OsStr) -> OsString {
    if let Some(path) = cmd.get_env("PATH") {
        let extensions = cmd.get_env("PATHEXT").unwrap_or(OsStr::new(".EXE"));
        for dir in std::env::split_paths(path) {
            let candidate = dir.join(exe);
            if candidate.exists() {
                return candidate.into_os_string();
            }
            for ext in std::env::split_paths(extensions) {
                let Some(ext) = ext.to_str().and_then(|e| e.strip_prefix('.')) else { continue };
                let candidate = dir.join(exe).with_extension(ext);
                if candidate.exists() {
                    return candidate.into_os_string();
                }
            }
        }
    }
    exe.to_owned()
}

/// The executable and the NUL-terminated command line.
fn command_line(cmd: &CommandBuilder) -> anyhow::Result<(OsString, Vec<u16>)> {
    let argv = cmd.get_argv();
    let exe = match argv.first() {
        Some(program) => search_path(cmd, program),
        None => cmd.get_env("ComSpec").unwrap_or(OsStr::new("cmd.exe")).to_owned(),
    };
    let mut line = Vec::new();
    append_quoted(&exe, &mut line);
    for arg in argv.iter().skip(1) {
        if arg.encode_wide().any(|c| c == 0) {
            bail!("invalid encoding for command line argument {arg:?}");
        }
        line.push(' ' as u16);
        append_quoted(arg, &mut line);
    }
    line.push(0);
    Ok((exe, line))
}

/// Quoting per the MSVCRT argv rules (portable-pty's `append_quoted`).
fn append_quoted(arg: &OsStr, out: &mut Vec<u16>) {
    let arg: Vec<u16> = arg.encode_wide().collect();
    let special = [' ', '\t', '\n', '\x0b', '"'].map(|c| c as u16);
    if !arg.is_empty() && !arg.iter().any(|c| special.contains(c)) {
        out.extend(arg);
        return;
    }
    out.push('"' as u16);
    let mut backslashes = 0;
    for &c in &arg {
        if c == '\\' as u16 {
            backslashes += 1;
            continue;
        }
        let escape = if c == '"' as u16 { backslashes * 2 + 1 } else { backslashes };
        out.extend(std::iter::repeat_n('\\' as u16, escape));
        out.push(c);
        backslashes = 0;
    }
    out.extend(std::iter::repeat_n('\\' as u16, backslashes * 2));
    out.push('"' as u16);
}

fn environment_block(cmd: &CommandBuilder) -> Vec<u16> {
    let mut block = Vec::new();
    for (key, value) in cmd.iter_full_env_as_str() {
        block.extend(OsStr::new(key).encode_wide());
        block.push('=' as u16);
        block.extend(OsStr::new(value).encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

/// The working directory, else the user's profile, as portable-pty picks it.
fn current_directory(cmd: &CommandBuilder) -> Option<OsString> {
    let home = cmd.get_env("USERPROFILE").filter(|p| Path::new(p).is_dir());
    let cwd = cmd.get_cwd().map(OsString::as_os_str).filter(|p| Path::new(p).is_dir());
    let dir = Path::new(cwd.or(home)?);
    Some(match std::env::current_dir() {
        Ok(base) if dir.is_relative() => base.join(dir).into_os_string(),
        _ => dir.as_os_str().to_owned(),
    })
}

#[derive(Debug, Clone)]
struct ProcessChild(Arc<OwnedHandle>);

impl ProcessChild {
    fn exit_code(&self) -> io::Result<u32> {
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(self.0.as_raw_handle(), &mut code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(code)
    }
}

impl ChildKiller for ProcessChild {
    fn kill(&mut self) -> io::Result<()> {
        // Like portable-pty: a process that already exited is not an error.
        unsafe { TerminateProcess(self.0.as_raw_handle(), 1) };
        Ok(())
    }

    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
        Box::new(self.clone())
    }
}

impl Child for ProcessChild {
    fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        if unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) } != WAIT_OBJECT_0 {
            return Ok(None);
        }
        Ok(Some(ExitStatus::with_exit_code(self.exit_code()?)))
    }

    fn wait(&mut self) -> io::Result<ExitStatus> {
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), INFINITE) };
        Ok(ExitStatus::with_exit_code(self.exit_code()?))
    }

    fn process_id(&self) -> Option<u32> {
        match unsafe { GetProcessId(self.0.as_raw_handle()) } {
            0 => None,
            pid => Some(pid),
        }
    }

    fn as_raw_handle(&self) -> Option<RawHandle> {
        Some(self.0.as_raw_handle())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quoted(arg: &str) -> String {
        let mut out = Vec::new();
        append_quoted(OsStr::new(arg), &mut out);
        String::from_utf16(&out).unwrap()
    }

    #[test]
    fn quotes_like_portable_pty() {
        assert_eq!(quoted("plain"), "plain");
        assert_eq!(quoted(""), "\"\"");
        assert_eq!(quoted("a b"), "\"a b\"");
        assert_eq!(quoted(r#"say "hi""#), r#""say \"hi\"""#);
        assert_eq!(quoted(r"C:\dir with space\"), r#""C:\dir with space\\""#);
        assert_eq!(quoted(r"C:\no\space"), r"C:\no\space");
    }

    /// Runs `script` in cmd.exe on a ConPTY from `dll` until `marker` shows and it exits;
    /// returns the output and exit code.
    pub(crate) fn run_cmd(dll: &Path, script: &str, marker: &str) -> (String, u32) {
        use std::io::{Read, Write};
        use std::time::{Duration, Instant};
        let size = |cols, rows| PtySize { rows, cols, pixel_width: 0, pixel_height: 0 };
        let pair = DllPtySystem::load(dll).unwrap().openpty(size(100, 30)).unwrap();
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/d", "/c", script]);
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        assert!(child.process_id().is_some());
        pair.master.resize(size(120, 40)).unwrap();
        assert_eq!(pair.master.get_size().unwrap().cols, 120);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        assert!(pair.master.take_writer().is_err());
        let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n @ 1..) = reader.read(&mut buf) {
                if tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let deadline = Instant::now() + Duration::from_secs(20);
        let (mut out, mut answered) = (String::new(), false);
        while !(out.contains(marker) && child.try_wait().unwrap().is_some()) {
            assert!(Instant::now() < deadline, "timed out; output was {out:?}");
            if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(50)) {
                out.push_str(&String::from_utf8_lossy(&chunk));
            }
            // INHERIT_CURSOR: ConPTY waits for the answer to its cursor query.
            if !answered && out.contains("\x1b[6n") {
                writer.write_all(b"\x1b[1;1R").unwrap();
                answered = true;
            }
        }
        (out, child.wait().unwrap().exit_code())
    }

    #[test]
    fn spawns_through_a_loaded_dll() {
        // kernel32 exports the same three functions, so this runs without a download.
        let system32 = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        let (out, code) = run_cmd(&system32.join("kernel32.dll"), "echo dll-hello& exit 7", "dll-hello");
        assert!(out.contains("dll-hello"), "output was {out:?}");
        assert_eq!(code, 7);
    }

    #[test]
    fn rejects_a_bad_dll() {
        assert_eq!(DllPtySystem::load(Path::new("conpty.dll")).err().unwrap().kind(), io::ErrorKind::InvalidInput);
        let tmp = tempfile::tempdir().unwrap();
        let fake = tmp.path().join("conpty.dll");
        std::fs::write(&fake, b"not a dll").unwrap();
        assert!(DllPtySystem::load(&fake).is_err());
    }
}
