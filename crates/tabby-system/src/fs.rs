//! File system helpers behind the `fs_*` commands (SFTP transfers, linkifier, drag-out, editor
//! launcher).

use serde::Serialize;
use std::path::Path;
use std::time::SystemTime;
use tabby_stream::{Error, Result};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileStat {
    pub is_file: bool,
    pub is_directory: bool,
    pub is_symlink: bool,
    pub size: u64,
    /// Milliseconds since the epoch, like `Stats.mtimeMs`.
    pub mtime_ms: Option<f64>,
    pub atime_ms: Option<f64>,
    pub birthtime_ms: Option<f64>,
    /// Unix permission bits (`Stats.mode`), if available.
    pub mode: Option<u32>,
    pub readonly: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub is_file: bool,
    pub is_directory: bool,
    pub is_symlink: bool,
}

fn ms(t: std::io::Result<SystemTime>) -> Option<f64> {
    t.ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
}

fn ctx(e: std::io::Error, path: &Path) -> Error {
    Error::from(e).context(path.display())
}

/// `stat`, following symlinks unless `lstat` (then `is_symlink` describes the link itself).
pub fn stat(path: &Path, lstat: bool) -> Result<FileStat> {
    let link = std::fs::symlink_metadata(path).map_err(|e| ctx(e, path))?;
    let meta = if lstat || !link.file_type().is_symlink() {
        link.clone()
    } else {
        std::fs::metadata(path).map_err(|e| ctx(e, path))?
    };
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode())
    };
    #[cfg(not(unix))]
    let mode = None;
    Ok(FileStat {
        is_file: meta.is_file(),
        is_directory: meta.is_dir(),
        is_symlink: link.file_type().is_symlink(),
        size: meta.len(),
        mtime_ms: ms(meta.modified()),
        atime_ms: ms(meta.accessed()),
        birthtime_ms: ms(meta.created()),
        mode,
        readonly: meta.permissions().readonly(),
    })
}

pub fn read_dir(path: &Path) -> Result<Vec<DirEntry>> {
    let mut entries = vec![];
    for entry in std::fs::read_dir(path).map_err(|e| ctx(e, path))? {
        let entry = entry.map_err(|e| ctx(e, path))?;
        let ft = entry.file_type().map_err(|e| ctx(e, path))?;
        let (is_file, is_directory) = if ft.is_symlink() {
            std::fs::metadata(entry.path())
                .map(|m| (m.is_file(), m.is_dir()))
                .unwrap_or((false, false))
        } else {
            (ft.is_file(), ft.is_dir())
        };
        entries.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            is_file,
            is_directory,
            is_symlink: ft.is_symlink(),
        });
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

pub fn read_file(path: &Path) -> Result<Vec<u8>> {
    std::fs::read(path).map_err(|e| ctx(e, path))
}

/// Read `length` bytes (or up to the end) starting at `offset`; whole file when both are `None`.
pub fn read_file_range(path: &Path, offset: Option<u64>, length: Option<u64>) -> Result<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    if offset.is_none() && length.is_none() {
        return read_file(path);
    }
    let mut f = std::fs::File::open(path).map_err(|e| ctx(e, path))?;
    f.seek(SeekFrom::Start(offset.unwrap_or(0))).map_err(|e| ctx(e, path))?;
    let mut buf = Vec::new();
    match length {
        Some(n) => f.take(n).read_to_end(&mut buf),
        None => f.read_to_end(&mut buf),
    }
    .map_err(|e| ctx(e, path))?;
    Ok(buf)
}

/// Write (or append to) a file, creating parent directories. `mode` sets Unix permissions of a
/// newly created file.
pub fn write_file(path: &Path, data: &[u8], append: bool, mode: Option<u32>) -> Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| ctx(e, parent))?;
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true);
    if append {
        opts.append(true);
    } else {
        opts.truncate(true);
    }
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut f = opts.open(path).map_err(|e| ctx(e, path))?;
    f.write_all(data).map_err(|e| ctx(e, path))?;
    Ok(())
}

pub fn mkdir(path: &Path, recursive: bool) -> Result<()> {
    if recursive {
        std::fs::create_dir_all(path)
    } else {
        std::fs::create_dir(path)
    }
    .map_err(|e| ctx(e, path))
}

/// Create a directory only the current user can use (temporary copies of remote files).
///
/// Missing components are created with mode 0700. If `path` already exists it must be a real
/// directory (not a symlink) owned by the current user; its permissions are then reset to 0700.
/// Under a shared temp directory (`/tmp`) anyone can create the name first, so an existing
/// directory owned by someone else is an error rather than a place to put files.
pub fn mkdir_private(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path)
            .map_err(|e| ctx(e, path))?;
        let meta = std::fs::symlink_metadata(path).map_err(|e| ctx(e, path))?;
        // SAFETY: geteuid has no preconditions and cannot fail.
        let uid = unsafe { libc::geteuid() };
        if !meta.file_type().is_dir() || meta.uid() != uid {
            return Err(Error::new(
                "permissionDenied",
                format!("{} is not a directory owned by the current user", path.display()),
            ));
        }
        if meta.permissions().mode() & 0o077 != 0 {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| ctx(e, path))?;
        }
        Ok(())
    }
    #[cfg(not(unix))]
    {
        // The temp directory is per user on Windows.
        std::fs::create_dir_all(path).map_err(|e| ctx(e, path))
    }
}

/// Remove a file, symlink or (with `recursive`) a directory tree. Missing paths are fine.
pub fn remove(path: &Path, recursive: bool) -> Result<()> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(ctx(e, path)),
    };
    if meta.is_dir() {
        if recursive {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_dir(path)
        }
    } else {
        std::fs::remove_file(path)
    }
    .map_err(|e| ctx(e, path))
}

pub fn exists(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

pub fn rename(from: &Path, to: &Path) -> Result<()> {
    std::fs::rename(from, to).map_err(|e| ctx(e, from))
}

pub fn realpath(path: &Path) -> Result<String> {
    let p = std::fs::canonicalize(path).map_err(|e| ctx(e, path))?;
    let s = p.to_string_lossy().into_owned();
    // Strip Windows' verbatim prefix so paths look like Node's.
    Ok(s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s))
}

/// Decode `encodeURIComponent` output (used for paths in request headers).
pub fn percent_decode(s: &str) -> Result<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or_else(|| Error::invalid_argument("bad percent-encoding"))?;
            out.push(hex);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| Error::invalid_argument("path is not UTF-8"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_file_range_reads_a_slice() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("f");
        std::fs::write(&p, b"0123456789").unwrap();
        assert_eq!(read_file_range(&p, None, None).unwrap(), b"0123456789");
        assert_eq!(read_file_range(&p, Some(3), Some(4)).unwrap(), b"3456");
        assert_eq!(read_file_range(&p, Some(8), None).unwrap(), b"89");
        assert_eq!(read_file_range(&p, Some(20), Some(4)).unwrap(), b"");
    }

    #[test]
    fn file_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let f = tmp.path().join("a/b/c.bin");
        write_file(&f, &[0, 1, 2, 255], false, Some(0o600)).unwrap();
        write_file(&f, &[9], true, None).unwrap();
        assert_eq!(read_file(&f).unwrap(), vec![0, 1, 2, 255, 9]);
        let st = stat(&f, false).unwrap();
        assert!(st.is_file && !st.is_directory);
        assert_eq!(st.size, 5);
        assert!(st.mtime_ms.unwrap() > 0.0);
        #[cfg(unix)]
        assert_eq!(st.mode.unwrap() & 0o777, 0o600);
        let entries = read_dir(&tmp.path().join("a/b")).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "c.bin");
        rename(&f, &tmp.path().join("a/d.bin")).unwrap();
        assert!(!exists(&f));
        assert!(exists(&tmp.path().join("a/d.bin")));
        remove(&tmp.path().join("a"), true).unwrap();
        assert!(!exists(&tmp.path().join("a")));
        remove(&tmp.path().join("a"), true).unwrap();
        assert_eq!(stat(&f, false).unwrap_err().kind, "notFound");
    }

    #[cfg(unix)]
    #[test]
    fn symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("dir")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("dir"), tmp.path().join("link")).unwrap();
        let st = stat(&tmp.path().join("link"), false).unwrap();
        assert!(st.is_directory && st.is_symlink);
        let st = stat(&tmp.path().join("link"), true).unwrap();
        assert!(!st.is_directory && st.is_symlink);
        let e = read_dir(tmp.path()).unwrap();
        assert!(e.iter().any(|e| e.name == "link" && e.is_symlink && e.is_directory));
        assert_eq!(
            realpath(&tmp.path().join("link")).unwrap(),
            tmp.path().join("dir").canonicalize().unwrap().to_string_lossy()
        );
    }

    #[cfg(unix)]
    #[test]
    fn private_directories() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;

        // New: 0700, parents included
        let dir = tmp.path().join("a/b");
        mkdir_private(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&tmp.path().join("a")), 0o700);

        // Existing and too open: tightened
        let open = tmp.path().join("open");
        std::fs::create_dir(&open).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).unwrap();
        mkdir_private(&open).unwrap();
        assert_eq!(mode(&open), 0o700);

        // A symlink planted at the name is refused, not followed
        let link = tmp.path().join("link");
        std::os::unix::fs::symlink(&open, &link).unwrap();
        assert_eq!(mkdir_private(&link).unwrap_err().kind, "permissionDenied");
        // So is a file
        let file = tmp.path().join("file");
        std::fs::write(&file, b"").unwrap();
        assert!(mkdir_private(&file).is_err());
    }

    #[test]
    fn decodes_uri_components() {
        assert_eq!(percent_decode("C%3A%5CUsers%5Cm%C3%A9%20x").unwrap(), "C:\\Users\\mé x");
        assert!(percent_decode("%zz").is_err());
    }
}
