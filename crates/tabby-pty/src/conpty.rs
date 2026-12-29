//! The newer ConPTY from the Windows Terminal project, downloaded on demand (docs/conpty.md).
//!
//! Lives in `<local app data>/conpty/<version>/<arch>/` (per user: a non-admin user of an
//! all-users install can't write next to the exe). A directory there is only ever made by
//! renaming a fully extracted and verified `<arch>.partial`, so its presence means a good install.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tabby_stream::{Error, Result};

/// A file taken from the package.
#[derive(Debug, Clone, Copy)]
pub struct PackedFile {
    /// Exact entry name in the .nupkg.
    pub entry: &'static str,
    /// File name in the install directory.
    pub name: &'static str,
    pub sha256: &'static str,
}

/// A pinned nuget package: where to get it and what must come out of it.
#[derive(Debug, Clone, Copy)]
pub struct Package {
    pub version: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
    /// The files per architecture (`x64`, `arm64`).
    pub files: &'static [(&'static str, [PackedFile; 2])],
}

/// `Microsoft.Windows.Console.ConPTY` from nuget.org, MIT licensed. Bumping it: docs/conpty.md.
pub const PINNED: Package = Package {
    version: "1.25.261109001",
    url: "https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/1.25.261109001/microsoft.windows.console.conpty.1.25.261109001.nupkg",
    sha256: "3d77f535df848e44225c2a8912ac844fecb23f3057732b639f3034b587496f09",
    size: 1_763_943,
    files: &[
        (
            "x64",
            [
                PackedFile {
                    entry: "runtimes/win-x64/native/conpty.dll",
                    name: DLL,
                    sha256: "e971856f89748dc3b458125e9afdd79b5e9574a7c937676116d3cbbd3b71f492",
                },
                PackedFile {
                    entry: "build/native/runtimes/x64/OpenConsole.exe",
                    name: HOST,
                    sha256: "b17e48b07ef153b420f0a6e178bacd31fb4c3390e21ae746586213fc0719a775",
                },
            ],
        ),
        (
            "arm64",
            [
                PackedFile {
                    entry: "runtimes/win-arm64/native/conpty.dll",
                    name: DLL,
                    sha256: "3608cef830a1c4fbbf3981594ad3f64ebe2df6db98fe43a48a4ca7d2875d8959",
                },
                PackedFile {
                    entry: "build/native/runtimes/arm64/OpenConsole.exe",
                    name: HOST,
                    sha256: "c04334f450b5731930b63a28ac4da8a058367242dbcf2fb9b323ea25e5a23252",
                },
            ],
        ),
    ],
};

/// File name of the library in an install directory.
pub const DLL: &str = "conpty.dll";
/// conpty.dll starts the OpenConsole.exe next to it.
pub const HOST: &str = "OpenConsole.exe";
/// Left by [`remove`] when a loaded DLL kept the files; the next [`housekeeping`] finishes.
const REMOVE_MARKER: &str = "remove-pending";
const PARTIAL: &str = "partial";
/// Far above any real file in the package; stops a bad archive from filling the disk.
const MAX_FILE_SIZE: u64 = 16 * 1024 * 1024;

/// The architecture name used by the package for this build of Tabby: the DLL is loaded into
/// this process, so it follows the process, not the OS.
pub fn current_arch() -> Option<&'static str> {
    if cfg!(target_arch = "x86_64") {
        Some("x64")
    } else if cfg!(target_arch = "aarch64") {
        Some("arm64")
    } else {
        None
    }
}

impl Package {
    /// The files to install for `arch`, or `None` if the package has none.
    pub fn files_for(&self, arch: &str) -> Option<&'static [PackedFile; 2]> {
        self.files.iter().find(|(a, _)| *a == arch).map(|(_, f)| f)
    }

    /// `<base>/conpty/<version>/<arch>`.
    pub fn install_dir(&self, base: &Path, arch: &str) -> PathBuf {
        root(base).join(self.version).join(arch)
    }
}

/// `<base>/conpty`, where `base` is the per-user local app data dir.
pub fn root(base: &Path) -> PathBuf {
    base.join("conpty")
}

fn partial_of(dir: &Path) -> PathBuf {
    let mut name = dir.file_name().unwrap_or_default().to_os_string();
    name.push(".");
    name.push(PARTIAL);
    dir.with_file_name(name)
}

/// Lowercase hex SHA-256.
pub fn sha256_hex(data: impl AsRef<[u8]>) -> String {
    hex(&Sha256::digest(data))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256_reader(mut reader: impl Read) -> io::Result<String> {
    let mut hasher = Sha256::new();
    let mut buf = [0; 16 * 1024];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => return Ok(hex(&hasher.finalize())),
            Ok(n) => hasher.update(&buf[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
}

fn sha256_file(path: &Path) -> io::Result<String> {
    sha256_reader(fs::File::open(path)?)
}

fn integrity(message: impl Into<String>) -> Error {
    Error::new("integrity", message)
}

/// Whether `dir` holds exactly the expected files.
pub fn verify_dir(dir: &Path, files: &[PackedFile]) -> bool {
    files
        .iter()
        .all(|f| sha256_file(&dir.join(f.name)).is_ok_and(|h| h == f.sha256))
}

/// File names are constants, but a bad one must never write outside the install dir.
fn is_plain_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', ':'])
}

/// Extract `files` from the package at `nupkg` into `dir`, through `<dir>.partial`.
///
/// Only the named entries are read, each by its exact name, and written under its fixed name:
/// nothing else in the archive, and no path from it, reaches the disk.
pub fn extract(nupkg: &Path, dir: &Path, files: &[PackedFile]) -> Result<()> {
    if let Some(bad) = files.iter().find(|f| !is_plain_name(f.name)) {
        return Err(Error::invalid_argument(format!("bad file name {:?}", bad.name)));
    }
    let partial = partial_of(dir);
    remove_path(&partial)?;
    fs::create_dir_all(&partial)?;
    let result = (|| -> Result<()> {
        let mut archive = zip::ZipArchive::new(fs::File::open(nupkg)?)
            .map_err(|e| integrity(format!("not a valid package: {e}")))?;
        for file in files {
            let entry = archive
                .by_name(file.entry)
                .map_err(|_| integrity(format!("{} is missing from the package", file.entry)))?;
            if entry.size() > MAX_FILE_SIZE {
                return Err(integrity(format!("{} is too large", file.entry)));
            }
            let path = partial.join(file.name);
            let mut out = fs::File::create(&path)?;
            let mut hasher = Sha256::new();
            let mut reader = entry.take(MAX_FILE_SIZE + 1);
            let mut buf = vec![0u8; 64 * 1024];
            let mut written = 0u64;
            loop {
                let n = reader.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                written += n as u64;
                if written > MAX_FILE_SIZE {
                    return Err(integrity(format!("{} is too large", file.entry)));
                }
                hasher.update(&buf[..n]);
                out.write_all(&buf[..n])?;
            }
            out.sync_all()?;
            if hex(&hasher.finalize()) != file.sha256 {
                return Err(integrity(format!("{} does not match its pinned hash", file.entry)));
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_dir_all(&partial);
        return Err(e);
    }
    remove_path(dir)?;
    fs::rename(&partial, dir)?;
    Ok(())
}

fn remove_path(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

/// Download progress: bytes so far and the expected total.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub received: u64,
    pub total: u64,
}

/// Stream `package` from its URL into `dest`, refusing anything but its pinned size and hash.
/// `dest` is deleted unless it verified.
pub async fn download(
    client: &reqwest::Client,
    package: &Package,
    dest: &Path,
    mut progress: impl FnMut(Progress),
) -> Result<()> {
    if !package.url.starts_with("https://") {
        return Err(Error::invalid_argument("the ConPTY package URL must be HTTPS"));
    }
    let result = async {
        let network = |e: reqwest::Error| Error::new("network", e.to_string());
        let mut response = client
            .get(package.url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(network)?;
        let mut out = tokio::fs::File::create(dest).await?;
        let mut hasher = Sha256::new();
        let mut received = 0u64;
        progress(Progress { received, total: package.size });
        while let Some(chunk) = response.chunk().await.map_err(network)? {
            received += chunk.len() as u64;
            if received > package.size {
                return Err(integrity("the ConPTY package is larger than expected"));
            }
            hasher.update(&chunk);
            tokio::io::AsyncWriteExt::write_all(&mut out, &chunk).await?;
            progress(Progress { received, total: package.size });
        }
        tokio::io::AsyncWriteExt::flush(&mut out).await?;
        out.sync_all().await?;
        check_package_hash(package, &hex(&hasher.finalize()))
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(dest).await;
    }
    result
}

/// The hash check of a downloaded package.
pub fn check_package_hash(package: &Package, actual: &str) -> Result<()> {
    if actual.eq_ignore_ascii_case(package.sha256) {
        Ok(())
    } else {
        Err(integrity(format!(
            "the downloaded ConPTY package does not match its pinned SHA-256 (got {actual})"
        )))
    }
}

/// Verify a package file on disk against its pinned hash; deletes it on a mismatch.
pub fn verify_package_file(package: &Package, path: &Path) -> Result<()> {
    let result = check_package_hash(package, &sha256_file(path)?);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

/// What `conpty_status` reports.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Windows on x64 or arm64.
    pub supported: bool,
    pub installed: bool,
    pub version: String,
    /// The install directory, once installed.
    pub path: Option<String>,
    /// Another version is downloaded: the user agreed before, so a newly pinned version may
    /// be fetched without asking again.
    pub previous: bool,
    pub download_size: u64,
    pub source: String,
}

/// What is installed under `base`. Blocking: hashes the installed files.
pub fn status(base: &Path, package: &Package) -> Status {
    let arch = current_arch().filter(|_| cfg!(windows));
    let dir = arch.and_then(|a| Some((package.install_dir(base, a), package.files_for(a)?)));
    let installed = dir.as_ref().filter(|(d, files)| verify_dir(d, &files[..]));
    Status {
        supported: arch.is_some(),
        installed: installed.is_some(),
        version: package.version.into(),
        path: installed.map(|(d, _)| d.to_string_lossy().into_owned()),
        previous: other_versions(base, package).next().is_some(),
        download_size: package.size,
        source: package.url.into(),
    }
}

/// Install directories of versions other than `package`'s.
fn other_versions<'a>(base: &Path, package: &'a Package) -> impl Iterator<Item = PathBuf> + 'a {
    fs::read_dir(root(base))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name() != package.version && e.path().is_dir())
        .map(|e| e.path())
}

/// Drop leftovers of interrupted installs, plus other versions once `package` is installed,
/// or everything after a [`remove`] the loaded DLL kept from finishing. Best effort: files in
/// use stay for next time.
pub fn housekeeping(base: &Path, package: &Package, drop_other_versions: bool) {
    let root = root(base);
    if root.join(REMOVE_MARKER).exists() {
        let _ = fs::remove_dir_all(&root);
        return;
    }
    if drop_other_versions {
        for dir in other_versions(base, package) {
            let _ = remove_path(&dir);
        }
    }
    let Ok(entries) = fs::read_dir(&root) else { return };
    for entry in entries.flatten() {
        let Ok(inner) = fs::read_dir(entry.path()) else { continue };
        for e in inner.flatten() {
            if e.file_name().to_string_lossy().ends_with(&format!(".{PARTIAL}")) {
                let _ = remove_path(&e.path());
            }
        }
    }
}

/// Install `package` for `arch` under `base` unless a verified copy is there.
pub async fn install(
    client: &reqwest::Client,
    base: &Path,
    package: &Package,
    arch: &str,
    progress: impl FnMut(Progress),
) -> Result<PathBuf> {
    let files = package
        .files_for(arch)
        .ok_or_else(|| Error::unsupported(format!("no ConPTY for {arch}")))?;
    let dir = package.install_dir(base, arch);
    let root = root(base);
    // A re-enable after a deferred removal keeps the files.
    let _ = fs::remove_file(root.join(REMOVE_MARKER));
    let check = dir.clone();
    if tabby_stream::blocking(move || Ok(verify_dir(&check, files))).await? {
        return Ok(dir);
    }
    let version_dir = root.join(package.version);
    tokio::fs::create_dir_all(&version_dir).await?;
    let nupkg = version_dir.join(format!("{arch}.nupkg.{PARTIAL}"));
    download(client, package, &nupkg, progress).await?;
    let target = dir.clone();
    let source = nupkg.clone();
    let extracted = tabby_stream::blocking(move || extract(&source, &target, files)).await;
    let _ = tokio::fs::remove_file(&nupkg).await;
    extracted?;
    let base = base.to_path_buf();
    let package = *package;
    let _ = tabby_stream::blocking(move || {
        housekeeping(&base, &package, true);
        Ok(())
    })
    .await;
    Ok(dir)
}

/// What `conpty_remove` did.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    /// Files in use (the DLL stays loaded until Tabby exits) are removed on the next start.
    pub pending_restart: bool,
}

/// Deletes every installed version. Files in use are left to the next start (`pending_restart`).
pub fn remove(base: &Path) -> Result<Removed> {
    let root = root(base);
    if remove_path(&root).is_ok() {
        return Ok(Removed { pending_restart: false });
    }
    fs::create_dir_all(&root)?;
    fs::write(root.join(REMOVE_MARKER), b"")?;
    Ok(Removed { pending_restart: true })
}

/// A verified install whose files stay open without write or delete sharing, so they can't be
/// swapped between the hash check and loading conpty.dll or starting OpenConsole.exe.
#[derive(Debug)]
pub struct LockedInstall {
    pub dir: PathBuf,
    _files: Vec<fs::File>,
}

#[cfg(windows)]
fn open_locked(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
    fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(path)
}

#[cfg(not(windows))]
fn open_locked(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

/// Opens `files` in `dir` locked and checks them through those handles.
pub fn lock_install(dir: &Path, files: &[PackedFile]) -> Option<LockedInstall> {
    let mut open = Vec::with_capacity(files.len());
    for f in files {
        let mut file = open_locked(&dir.join(f.name)).ok()?;
        if sha256_reader(&mut file).ok()? != f.sha256 {
            return None;
        }
        open.push(file);
    }
    Some(LockedInstall { dir: dir.to_path_buf(), _files: open })
}

/// Whether this process runs elevated. Unknown counts as elevated.
#[cfg(windows)]
pub fn process_is_elevated() -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use std::sync::OnceLock;
    static ELEVATED: OnceLock<bool> = OnceLock::new();
    *ELEVATED.get_or_init(|| unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return true;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            (&mut elevation as *mut TOKEN_ELEVATION).cast(),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        );
        CloseHandle(token);
        ok == 0 || elevation.TokenIsElevated != 0
    })
}

/// Always `false` off Windows.
#[cfg(not(windows))]
pub fn process_is_elevated() -> bool {
    false
}

/// The bundled ConPTY only when asked for, never in an elevated process (the files are
/// user-writable: a UAC bypass), and only once `open` verifies it.
pub fn choose<T>(
    requested: bool,
    elevated: bool,
    dir: Option<PathBuf>,
    open: impl FnOnce(&Path) -> Option<T>,
) -> Option<T> {
    if !requested || elevated {
        return None;
    }
    open(&dir?)
}

/// [`choose`] for `pty_spawn`: hold the result until the terminal has started.
pub fn choose_for_spawn(requested: bool, base: Option<&Path>) -> Option<LockedInstall> {
    let arch = current_arch().filter(|_| cfg!(windows));
    let dir = base.zip(arch).map(|(b, a)| PINNED.install_dir(b, a));
    let elevated = requested && process_is_elevated();
    let choice = choose(requested, elevated, dir, |dir| {
        lock_install(dir, &arch.and_then(|a| PINNED.files_for(a))?[..])
    });
    if elevated {
        fall_back_once("Tabby runs as administrator");
    } else if requested && choice.is_none() {
        fall_back_once("it is not installed or did not verify");
    }
    choice
}

/// The ConPTY a terminal runs on, as `pty_spawn` reports it: xterm only reflows on the bundled one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    System,
    Bundled,
}

/// The pty system for a terminal: the DLL in `dir` from [`choose_for_spawn`], else the system's.
/// The kind is `None` off Windows.
pub fn pty_system(dir: Option<&Path>) -> (Box<dyn portable_pty::PtySystem + Send>, Option<Kind>) {
    #[cfg(windows)]
    {
        if let Some(dir) = dir {
            match crate::conpty_sys::DllPtySystem::load(&dir.join(DLL)) {
                Ok(system) => return (Box::new(system), Some(Kind::Bundled)),
                Err(e) => fall_back_once(&format!("loading it failed: {e}")),
            }
        }
        (portable_pty::native_pty_system(), Some(Kind::System))
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        (portable_pty::native_pty_system(), None)
    }
}

/// Logs the first fallback to the system ConPTY only: every terminal would repeat it.
pub fn fall_back_once(reason: &str) {
    static LOGGED: AtomicBool = AtomicBool::new(false);
    if !LOGGED.swap(true, Ordering::Relaxed) {
        log::warn!("Using the system ConPTY instead of the downloaded one: {reason}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn leak(s: String) -> &'static str {
        Box::leak(s.into_boxed_str())
    }

    /// A package with two wanted files among others, plus its description.
    fn fake_package(extra: &[(&str, &[u8])]) -> (Vec<u8>, Package) {
        let dll = b"fake conpty.dll".as_slice();
        let host = b"fake OpenConsole.exe".as_slice();
        let mut data = Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut data);
            let options = zip::write::SimpleFileOptions::default();
            let entries = [
                ("runtimes/win-x64/native/conpty.dll", dll),
                ("build/native/runtimes/x64/OpenConsole.exe", host),
                ("runtimes/win-x86/native/conpty.dll", b"x86".as_slice()),
                ("inc/conpty.h", b"header".as_slice()),
            ];
            for (name, content) in entries.iter().chain(extra.iter()) {
                zip.start_file(*name, options).unwrap();
                zip.write_all(content).unwrap();
            }
            zip.finish().unwrap();
        }
        let data = data.into_inner();
        let files: &'static [(&'static str, [PackedFile; 2])] = Box::leak(Box::new([(
            "x64",
            [
                PackedFile {
                    entry: "runtimes/win-x64/native/conpty.dll",
                    name: DLL,
                    sha256: leak(sha256_hex(dll)),
                },
                PackedFile {
                    entry: "build/native/runtimes/x64/OpenConsole.exe",
                    name: HOST,
                    sha256: leak(sha256_hex(host)),
                },
            ],
        )]));
        let package = Package {
            version: "1.0.0",
            url: "https://example.invalid/conpty.nupkg",
            sha256: leak(sha256_hex(&data)),
            size: data.len() as u64,
            files,
        };
        (data, package)
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn pinned_package_is_https_and_covers_both_arches() {
        assert!(PINNED.url.starts_with("https://api.nuget.org/"));
        assert!(PINNED.url.contains(PINNED.version));
        for arch in ["x64", "arm64"] {
            let files = PINNED.files_for(arch).unwrap();
            assert_eq!(files.map(|f| f.name), [DLL, HOST]);
            assert!(files.iter().all(|f| f.entry.contains(arch) && f.sha256.len() == 64));
        }
        assert!(PINNED.files_for("x86").is_none());
    }

    #[test]
    fn package_hash_is_checked() {
        let dir = tempfile::tempdir().unwrap();
        let (data, package) = fake_package(&[]);
        let good = dir.path().join("good.nupkg");
        fs::write(&good, &data).unwrap();
        verify_package_file(&package, &good).unwrap();
        assert!(good.exists());

        let bad = dir.path().join("bad.nupkg");
        let mut tampered = data.clone();
        *tampered.last_mut().unwrap() ^= 1;
        fs::write(&bad, &tampered).unwrap();
        let err = verify_package_file(&package, &bad).unwrap_err();
        assert_eq!(err.kind, "integrity");
        assert!(!bad.exists(), "a package that failed verification is deleted");
        assert!(check_package_hash(&package, &package.sha256.to_uppercase()).is_ok());
    }

    #[test]
    fn extracts_only_the_wanted_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, package) = fake_package(&[
            ("../escape.dll", b"evil"),
            ("runtimes/win-x64/native/../../../../evil.dll", b"evil"),
        ]);
        let nupkg = tmp.path().join("p.nupkg");
        fs::write(&nupkg, data).unwrap();
        let dir = package.install_dir(tmp.path(), "x64");
        extract(&nupkg, &dir, package.files_for("x64").unwrap()).unwrap();
        assert_eq!(names(&dir), ["OpenConsole.exe", "conpty.dll"]);
        assert_eq!(fs::read(dir.join(DLL)).unwrap(), b"fake conpty.dll");
        assert!(verify_dir(&dir, package.files_for("x64").unwrap()));
        // Nothing beside the install: no partial, no escaped entry.
        assert_eq!(names(dir.parent().unwrap()), ["x64"]);
        assert_eq!(names(tmp.path()), ["conpty", "p.nupkg"]);
    }

    #[test]
    fn rejects_traversal_and_tampered_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, package) = fake_package(&[]);
        let nupkg = tmp.path().join("p.nupkg");
        fs::write(&nupkg, data).unwrap();
        let dir = package.install_dir(tmp.path(), "x64");
        let good = *package.files_for("x64").unwrap();

        for name in ["../conpty.dll", "..", "a/b.dll", "a\\b.dll", "C:evil.dll", ""] {
            let mut files = good;
            files[0].name = name;
            let err = extract(&nupkg, &dir, &files).unwrap_err();
            assert_eq!(err.kind, "invalidArgument", "{name}");
        }

        let mut files = good;
        files[1].sha256 = leak("0".repeat(64));
        assert_eq!(extract(&nupkg, &dir, &files).unwrap_err().kind, "integrity");

        let mut files = good;
        files[0].entry = "runtimes/win-x64/native/../native/conpty.dll";
        assert_eq!(extract(&nupkg, &dir, &files).unwrap_err().kind, "integrity");

        // Failures leave neither the install nor its partial directory.
        assert!(!dir.exists());
        assert_eq!(names(dir.parent().unwrap()), Vec::<String>::new());
        assert!(!tmp.path().join("escape.dll").exists());
    }

    #[test]
    fn install_layout_and_partial_rename() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, package) = fake_package(&[]);
        let dir = package.install_dir(tmp.path(), "x64");
        assert_eq!(dir, tmp.path().join("conpty").join("1.0.0").join("x64"));
        assert_eq!(partial_of(&dir), tmp.path().join("conpty/1.0.0/x64.partial"));

        let nupkg = tmp.path().join("p.nupkg");
        fs::write(&nupkg, data).unwrap();
        // A leftover partial and a corrupt install are both replaced.
        fs::create_dir_all(partial_of(&dir)).unwrap();
        fs::write(partial_of(&dir).join("junk"), b"x").unwrap();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(DLL), b"truncated").unwrap();
        assert!(!verify_dir(&dir, package.files_for("x64").unwrap()));

        extract(&nupkg, &dir, package.files_for("x64").unwrap()).unwrap();
        assert!(verify_dir(&dir, package.files_for("x64").unwrap()));
        assert!(!partial_of(&dir).exists());
    }

    #[test]
    fn housekeeping_drops_partials_and_then_old_versions() {
        let tmp = tempfile::tempdir().unwrap();
        let (_, package) = fake_package(&[]);
        let root = root(tmp.path());
        for p in ["0.9.0/x64", "1.0.0/x64", "1.0.0/arm64.partial"] {
            fs::create_dir_all(root.join(p)).unwrap();
        }
        fs::write(root.join("1.0.0/x64.nupkg.partial"), b"x").unwrap();
        assert!(status(tmp.path(), &package).previous);
        // Until the new version is in, the old one is kept as the record of consent.
        housekeeping(tmp.path(), &package, false);
        assert_eq!(names(&root), ["0.9.0", "1.0.0"]);
        assert_eq!(names(&root.join("1.0.0")), ["x64"]);
        housekeeping(tmp.path(), &package, true);
        assert_eq!(names(&root), ["1.0.0"]);
        assert!(!status(tmp.path(), &package).previous);

        fs::write(root.join(REMOVE_MARKER), b"").unwrap();
        housekeeping(tmp.path(), &package, false);
        assert!(!root.exists());
    }

    #[test]
    fn remove_deletes_everything() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(root(tmp.path()).join("1.0.0/x64")).unwrap();
        assert!(!remove(tmp.path()).unwrap().pending_restart);
        assert!(!root(tmp.path()).exists());
        assert!(!remove(tmp.path()).unwrap().pending_restart);
    }

    #[test]
    fn falls_back_unless_requested_and_verified() {
        let dir = PathBuf::from("conpty/1/x64");
        let found = |d: &Path| Some(d.to_path_buf());
        assert_eq!(choose(false, false, Some(dir.clone()), found), None);
        assert_eq!(choose(true, false, None, found), None);
        assert_eq!(choose(true, false, Some(dir.clone()), |_| None::<PathBuf>), None);
        assert_eq!(choose(true, false, Some(dir.clone()), found), Some(dir.clone()));
        // Not installed: nothing to load.
        let tmp = tempfile::tempdir().unwrap();
        assert!(choose_for_spawn(true, Some(tmp.path())).is_none());
        assert!(choose_for_spawn(false, Some(tmp.path())).is_none());
    }

    #[test]
    fn reports_the_conpty_it_loaded() {
        let expected = cfg!(windows).then_some(Kind::System);
        assert_eq!(pty_system(None).1, expected);
        // A DLL that doesn't load falls back to the system ConPTY, and says so.
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join(DLL), b"not a dll").unwrap();
        assert_eq!(pty_system(Some(tmp.path())).1, expected);
        assert_eq!(serde_json::to_value(Kind::Bundled).unwrap(), "bundled");
        assert_eq!(serde_json::to_value(Kind::System).unwrap(), "system");
    }

    #[test]
    fn an_elevated_process_never_opens_the_download() {
        let dir = PathBuf::from("conpty/1/x64");
        let opened = std::cell::Cell::new(false);
        let open = |d: &Path| {
            opened.set(true);
            Some(d.to_path_buf())
        };
        assert_eq!(choose(true, true, Some(dir), open), None);
        assert!(!opened.get());
    }

    #[test]
    fn locks_the_files_it_verified() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, package) = fake_package(&[]);
        let nupkg = tmp.path().join("p.nupkg");
        fs::write(&nupkg, data).unwrap();
        let dir = package.install_dir(tmp.path(), "x64");
        let files = package.files_for("x64").unwrap();
        extract(&nupkg, &dir, files).unwrap();

        let locked = lock_install(&dir, files).unwrap();
        assert_eq!(locked.dir, dir);
        if cfg!(windows) {
            for f in files {
                assert!(fs::write(dir.join(f.name), b"swapped").is_err(), "{}", f.name);
                assert!(fs::rename(dir.join(f.name), dir.join("moved")).is_err(), "{}", f.name);
                assert!(fs::read(dir.join(f.name)).is_ok(), "{}", f.name);
            }
        }
        drop(locked);
        fs::write(dir.join(HOST), b"swapped").unwrap();
        assert!(lock_install(&dir, files).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn locked_files_still_load_and_start() {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::FreeLibrary;
        use windows_sys::Win32::System::LibraryLoader::{LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32};
        let system32 = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        let tmp = tempfile::tempdir().unwrap();
        let (dll, exe) = (tmp.path().join(DLL), tmp.path().join(HOST));
        fs::copy(system32.join("version.dll"), &dll).unwrap();
        fs::copy(system32.join("cmd.exe"), &exe).unwrap();
        let files = [&dll, &exe].map(|p| PackedFile {
            entry: "",
            name: leak(p.file_name().unwrap().to_string_lossy().into_owned()),
            sha256: leak(sha256_file(p).unwrap()),
        });
        let _locked = lock_install(tmp.path(), &files).unwrap();

        let wide: Vec<u16> = dll.as_os_str().encode_wide().chain(Some(0)).collect();
        let module = unsafe { LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32) };
        assert!(!module.is_null(), "{}", io::Error::last_os_error());
        unsafe { FreeLibrary(module) };
        let status = std::process::Command::new(&exe).args(["/d", "/c", "exit 4"]).status().unwrap();
        assert_eq!(status.code(), Some(4));
    }

    #[test]
    fn status_reports_the_pinned_package() {
        let tmp = tempfile::tempdir().unwrap();
        let s = status(tmp.path(), &PINNED);
        assert!(!s.installed);
        assert_eq!(s.path, None);
        assert_eq!(s.version, PINNED.version);
        assert_eq!(s.download_size, PINNED.size);
        assert_eq!(s.supported, cfg!(windows) && current_arch().is_some());
    }

    /// Download, install, and run PowerShell through the downloaded conpty.dll, checking that
    /// its OpenConsole.exe hosts it. `TABBY_CONPTY_E2E_BASE` picks the base dir (default: temp).
    #[cfg(windows)]
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "downloads the package from nuget.org"]
    async fn downloads_installs_and_runs_powershell() {
        use std::os::windows::ffi::OsStrExt;
        use std::sync::Arc;
        use std::time::{Duration, Instant};
        use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
        use tabby_stream::{MemorySink, StreamRegistry};

        let tmp = tempfile::tempdir().unwrap();
        let base = std::env::var_os("TABBY_CONPTY_E2E_BASE").map_or(tmp.path().to_path_buf(), PathBuf::from);
        let client = reqwest::Client::builder().https_only(true).build().unwrap();
        let mut last = None;
        let arch = current_arch().unwrap();
        remove(&base).unwrap();
        let dir = install(&client, &base, &PINNED, arch, |p| last = Some(p)).await.unwrap();
        assert_eq!(last.unwrap().received, PINNED.size);
        assert_eq!(dir, base.join("conpty").join(PINNED.version).join(arch));
        assert!(status(&base, &PINNED).installed);
        assert_eq!(names(&dir), ["OpenConsole.exe", "conpty.dll"]);

        let chosen = choose_for_spawn(true, Some(&base)).expect("not chosen");
        let registry = StreamRegistry::new();
        let sink = MemorySink::new();
        let options = crate::SpawnOptions {
            command: "powershell.exe".into(),
            args: ["-NoLogo", "-NoProfile", "-Command", "Write-Output ('e2e-' + 'ok'); Start-Sleep 3; exit 5"]
                .map(String::from)
                .into(),
            conpty_dll: Some(chosen.dir.clone()),
            ..Default::default()
        };
        let (id, stream) = crate::spawn(&registry, Arc::new(sink.clone()), options).unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        while !String::from_utf8_lossy(&sink.data()).contains("\x1b[6n") {
            assert!(Instant::now() < deadline, "no cursor query");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        registry.write(id, b"\x1b[1;1R").unwrap();
        while !String::from_utf8_lossy(&sink.data()).contains("e2e-ok") {
            assert!(Instant::now() < deadline, "no output: {:?}", String::from_utf8_lossy(&sink.data()));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        // The DLL is the one from the install dir, and its OpenConsole.exe hosts the shell.
        let dll: Vec<u16> = dir.join(DLL).as_os_str().encode_wide().chain(Some(0)).collect();
        assert!(!unsafe { windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(dll.as_ptr()) }.is_null());
        let mut sys = System::new().unwrap();
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_exe(UpdateKind::Always),
        );
        let me = Pid::from_u32(std::process::id());
        let hosts: Vec<PathBuf> = sys
            .processes()
            .values()
            .filter(|p| p.parent() == Some(me) && p.name().eq_ignore_ascii_case("OpenConsole.exe"))
            .filter_map(|p| p.exe().map(Path::to_path_buf))
            .collect();
        eprintln!("OpenConsole.exe children: {hosts:?}, shell pid {}", stream.pid());
        // Compared by suffix and content: a packaged (MSIX) parent redirects LOCALAPPDATA.
        let suffix = Path::new("conpty").join(PINNED.version).join(arch).join(HOST);
        let host_hash = PINNED.files_for(arch).unwrap()[1].sha256;
        assert!(
            hosts.iter().any(|h| h.ends_with(&suffix) && sha256_file(h).unwrap() == host_hash),
            "{hosts:?}"
        );
        assert!(!sys.processes().values().any(|p| p.parent() == Some(me) && p.name().eq_ignore_ascii_case("conhost.exe")));

        sink.wait_closed(Duration::from_secs(30)).await;
        let code = sink
            .events()
            .iter()
            .find(|e| e.event == "exit")
            .and_then(|e| e.data.as_ref()?.get("code")?.as_i64());
        assert_eq!(code, Some(5));

        // Installed: no second download.
        let again = install(&client, &base, &PINNED, arch, |_| panic!("downloaded again")).await;
        assert_eq!(again.unwrap(), dir);
    }
}
