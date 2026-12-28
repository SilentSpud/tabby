//! Safe extraction of npm tarballs.
//!
//! npm packs everything under one top-level folder (usually `package/`), which is stripped.
//! Only regular files and directories are extracted; links, devices and FIFOs are skipped, and
//! any path that is absolute or contains `..` fails the whole extraction.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use flate2::read::GzDecoder;

use crate::PluginError;

/// Cap on the unpacked size of one tarball, in bytes.
pub const MAX_EXTRACTED_BYTES: u64 = 1024 * 1024 * 1024;
/// Cap on the number of entries in one tarball.
pub const MAX_ENTRIES: usize = 200_000;

/// Returns the path below the top-level folder, or `None` for the folder itself.
pub fn sanitize_entry_path(path: &Path) -> Result<Option<PathBuf>, PluginError> {
    let mut out = PathBuf::new();
    let mut first = true;
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                if first {
                    first = false;
                    continue;
                }
                let s = part.to_string_lossy();
                if s.contains('\\') || s.contains(':') || s.contains('\0') {
                    return Err(PluginError::InvalidPackage(format!("unsafe path in tarball: {}", path.display())));
                }
                out.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(PluginError::InvalidPackage(format!("unsafe path in tarball: {}", path.display())));
            }
        }
    }
    Ok(if out.as_os_str().is_empty() { None } else { Some(out) })
}

/// Extracts a `.tgz` into `dest`, which must not exist yet.
pub fn extract_tgz(tgz: &[u8], dest: &Path) -> Result<(), PluginError> {
    std::fs::create_dir(dest)?;
    let mut archive = tar::Archive::new(GzDecoder::new(tgz));
    let mut total: u64 = 0;
    let mut count = 0usize;
    for entry in archive.entries()? {
        let mut entry = entry?;
        count += 1;
        if count > MAX_ENTRIES {
            return Err(PluginError::InvalidPackage("tarball has too many entries".into()));
        }
        let raw_path = entry.path()?.into_owned();
        let Some(relative) = sanitize_entry_path(&raw_path)? else { continue };
        let target = dest.join(&relative);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if kind.is_file() {
            total = total.saturating_add(entry.header().size()?);
            if total > MAX_EXTRACTED_BYTES {
                return Err(PluginError::InvalidPackage("tarball expands to too much data".into()));
            }
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut data = Vec::with_capacity(entry.header().size()? as usize);
            entry.read_to_end(&mut data)?;
            std::fs::write(&target, &data)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let executable = entry.header().mode().map(|m| m & 0o111 != 0).unwrap_or(false);
                std::fs::set_permissions(&target, std::fs::Permissions::from_mode(if executable { 0o755 } else { 0o644 }))?;
            }
        } else {
            log::warn!("skipping non-regular tarball entry {} ({kind:?})", raw_path.display());
        }
    }
    Ok(())
}
