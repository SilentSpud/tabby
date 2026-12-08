//! Detached processes (external editor), opening paths with the OS, and the Windows UAC
//! helper (`tabby-uac`, shipped as `extras/UAC.exe`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tabby_stream::{Error, Result};

/// Windows build from which the UAC helper works (`WIN_BUILD_CONPTY_SUPPORTED`).
pub const WIN_BUILD_CONPTY_SUPPORTED: u32 = 17692;

/// Start a process that outlives Tabby, without a console window or inherited stdio.
/// Returns its pid.
pub fn spawn_detached(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    env: Option<&HashMap<String, String>>,
) -> Result<u32> {
    let mut cmd = std::process::Command::new(command);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(cwd) = cwd.filter(|c| !c.is_empty()) {
        cmd.current_dir(cwd);
    }
    if let Some(env) = env {
        cmd.envs(env);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // New session: not killed with Tabby's process group or terminal.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| Error::from(e).context(format!("could not start {command}")))?;
    let pid = child.id();
    // Reap it in the background so it doesn't linger as a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(pid)
}

/// Open a file, folder or URL with the default application.
pub fn open_path(path: &str) -> Result<()> {
    open::that_detached(path).map_err(|e| Error::from(e).context(path))
}

/// Candidate locations of `UAC.exe`: next to the resources (installed app, like
/// `resources/extras/UAC.exe` in Electron) and the source tree's `extras/` in development.
pub fn uac_helper_candidates(resource_dir: Option<&Path>, exe_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut c = vec![];
    if let Some(r) = resource_dir {
        c.push(r.join("extras").join("UAC.exe"));
        c.push(r.join("resources").join("extras").join("UAC.exe"));
    }
    if let Some(e) = exe_dir {
        c.push(e.join("resources").join("extras").join("UAC.exe"));
    }
    if cfg!(debug_assertions) {
        c.push(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("..")
                .join("extras")
                .join("UAC.exe"),
        );
    }
    c
}

/// The command and args to run `command args` elevated through the helper
/// (`ElectronUACService.patchSessionOptionsForUAC`).
pub fn uac_wrap(helper: &Path, command: &str, args: &[String]) -> (String, Vec<String>) {
    let mut new_args = vec![command.to_string()];
    new_args.extend_from_slice(args);
    (helper.to_string_lossy().into_owned(), new_args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_for_uac() {
        let (cmd, args) = uac_wrap(Path::new("C:/T/UAC.exe"), "cmd.exe", &["/k".into()]);
        assert_eq!(cmd, "C:/T/UAC.exe");
        assert_eq!(args, vec!["cmd.exe", "/k"]);
    }

    #[cfg(unix)]
    #[test]
    fn spawns_detached() {
        let tmp = tempfile::tempdir().unwrap();
        let marker = tmp.path().join("ran");
        let pid = spawn_detached(
            "/bin/sh",
            &["-c".into(), format!("pwd > '{}'", marker.display())],
            Some(tmp.path().to_str().unwrap()),
            None,
        )
        .unwrap();
        assert!(pid > 0);
        for _ in 0..100 {
            if marker.exists() && !std::fs::read_to_string(&marker).unwrap().is_empty() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert_eq!(
            std::path::PathBuf::from(std::fs::read_to_string(&marker).unwrap().trim()),
            tmp.path().canonicalize().unwrap()
        );
        assert_eq!(
            spawn_detached("/no/such/thing", &[], None, None).unwrap_err().kind,
            "notFound"
        );
    }
}
