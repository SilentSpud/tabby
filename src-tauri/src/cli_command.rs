//! `tabby` on PATH where no package puts it there: a symlink in `/usr/local/bin` on macOS
//! (like VS Code's "Install 'code' command") and in `~/.local/bin` for the Linux AppImage.
//! The Windows installer and the deb/rpm packages handle it themselves.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tabby_stream::{Error, Result};

/// State of the `tabby` command on PATH, for the settings page.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliCommandStatus {
    /// Where the link goes, e.g. `/usr/local/bin/tabby`
    pub link: String,
    /// What it points at: the app binary, or the AppImage file
    pub target: String,
    pub installed: bool,
    /// Something else already has the link's name
    pub conflict: bool,
    /// The link's folder is on this process's PATH
    pub on_path: bool,
}

/// The link and its target, or `None` where the app doesn't manage the command.
fn locations() -> Option<(PathBuf, PathBuf)> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
        Some((PathBuf::from("/usr/local/bin/tabby"), exe))
    }
    #[cfg(target_os = "linux")]
    {
        // Set by the AppImage runtime; current_exe is inside its temporary mount.
        let image = PathBuf::from(std::env::var_os("APPIMAGE")?);
        if !image.is_absolute() {
            return None;
        }
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        Some((home.join(".local/bin/tabby"), image))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        None
    }
}

fn status_of(link: &Path, target: &Path, path_env: Option<&std::ffi::OsStr>) -> CliCommandStatus {
    let points_at = std::fs::read_link(link).ok();
    let exists = std::fs::symlink_metadata(link).is_ok();
    let installed = points_at.as_deref() == Some(target);
    let on_path = match (link.parent(), path_env) {
        (Some(dir), Some(env)) => std::env::split_paths(env).any(|p| p == dir),
        _ => false,
    };
    CliCommandStatus {
        link: link.to_string_lossy().into_owned(),
        target: target.to_string_lossy().into_owned(),
        installed,
        conflict: exists && !installed,
        on_path,
    }
}

/// The state of the link; `None` where the app does not manage the command.
pub fn status() -> Option<CliCommandStatus> {
    let (link, target) = locations()?;
    let mut status = status_of(&link, &target, std::env::var_os("PATH").as_deref());
    // GUI apps get launchd's short PATH; terminals get /etc/paths, which lists /usr/local/bin.
    if cfg!(target_os = "macos") {
        status.on_path = true;
    }
    Some(status)
}

/// Only our own link or another symlink is replaced, never a file someone put there.
#[cfg(unix)]
fn check_replaceable(link: &Path) -> Result<()> {
    match std::fs::symlink_metadata(link) {
        Ok(meta) if !meta.file_type().is_symlink() => Err(Error::other(format!(
            "{} exists and is not a symbolic link",
            link.display()
        ))),
        _ => Ok(()),
    }
}

#[cfg(unix)]
fn link_unprivileged(link: &Path, target: &Path) -> std::io::Result<()> {
    if let Some(dir) = link.parent() {
        std::fs::create_dir_all(dir)?;
    }
    match std::fs::remove_file(link) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    std::os::unix::fs::symlink(target, link)
}

/// Runs `script` with `args` as root behind the system's password prompt. The arguments go
/// through argv, never into the script text.
#[cfg(target_os = "macos")]
fn run_as_admin(script: &str, args: &[&Path]) -> Result<()> {
    let prompt = rust_i18n::t!("Tabby wants to change the 'tabby' command in /usr/local/bin.");
    let apple = format!(
        "on run argv\n  set cmd to \"{script}\"\n  repeat with a in argv\n    set cmd to cmd & \" \" & quoted form of (a as text)\n  end repeat\n  do shell script cmd with prompt \"{}\" with administrator privileges\nend run",
        prompt.replace('\\', "\\\\").replace('"', "\\\"")
    );
    let output = std::process::Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(apple)
        .args(args)
        .output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(Error::other(String::from_utf8_lossy(&output.stderr).trim().to_string()))
    }
}

fn unsupported() -> Error {
    Error::unsupported("not available on this platform")
}

/// Not managed on this platform; always an error.
#[cfg(not(unix))]
pub fn install() -> Result<CliCommandStatus> {
    Err(unsupported())
}

/// Not managed on this platform; always an error.
#[cfg(not(unix))]
pub fn uninstall() -> Result<CliCommandStatus> {
    Err(unsupported())
}

/// Creates the link, asking for admin rights on macOS if needed. Refuses to replace a real file.
#[cfg(unix)]
pub fn install() -> Result<CliCommandStatus> {
    let (link, target) = locations().ok_or_else(unsupported)?;
    check_replaceable(&link)?;
    match link_unprivileged(&link, &target) {
        Ok(()) => {}
        #[cfg(target_os = "macos")]
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            run_as_admin("mkdir -p /usr/local/bin && ln -sfn", &[&target, &link])?;
        }
        Err(e) => return Err(e.into()),
    }
    status().ok_or_else(|| Error::other("no status"))
}

/// Removes the link if it points at this app; on macOS asks for admin rights if needed.
#[cfg(unix)]
pub fn uninstall() -> Result<CliCommandStatus> {
    let (link, target) = locations().ok_or_else(unsupported)?;
    // Leave a link to another installation alone.
    if std::fs::read_link(&link).ok().as_deref() == Some(target.as_path()) {
        match std::fs::remove_file(&link) {
            Ok(()) => {}
            #[cfg(target_os = "macos")]
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                run_as_admin("rm -f", &[&link])?;
            }
            Err(e) => return Err(e.into()),
        }
    }
    status().ok_or_else(|| Error::other("no status"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn link_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        let link = bin.join("tabby");
        let target = dir.path().join("Tabby.AppImage");
        std::fs::write(&target, b"").unwrap();
        let path_env = std::env::join_paths([Path::new("/usr/bin"), bin.as_path()]).unwrap();

        let s = status_of(&link, &target, Some(&path_env));
        assert!(!s.installed && !s.conflict && s.on_path);

        link_unprivileged(&link, &target).unwrap();
        let s = status_of(&link, &target, None);
        assert!(s.installed && !s.conflict && !s.on_path);

        // Another installation's link: replaceable, reported as a conflict
        let other = dir.path().join("other");
        link_unprivileged(&link, &other).unwrap();
        assert!(status_of(&link, &target, None).conflict);
        check_replaceable(&link).unwrap();

        std::fs::remove_file(&link).unwrap();
        std::fs::write(&link, b"#!/bin/sh").unwrap();
        assert!(status_of(&link, &target, None).conflict);
        assert!(check_replaceable(&link).is_err());
    }
}
