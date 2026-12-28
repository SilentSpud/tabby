//! Child process and working-directory detection, replacing `native-process-working-directory`,
//! `macos-native-processlist`, `@tabby-gang/windows-process-tree` and the `ps --ppid` parser in
//! `tabby-electron/src/linuxProcess.ts`.
//!
//! Linux reads `/proc` directly; macOS and Windows use `sysinfo` (libproc / NT APIs underneath).

use serde::Serialize;
use std::path::PathBuf;

/// Same shape as `ChildProcess` in `plugins/tabby-local/src/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: u32,
    pub ppid: u32,
    /// Executable path or name (`argv[0]` on Linux, process name elsewhere).
    pub command: String,
    /// Remaining command-line arguments where available.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub arguments: Vec<String>,
}

/// Direct children of `pid`.
pub fn children(pid: u32) -> Vec<ProcessInfo> {
    if pid == 0 {
        return Vec::new();
    }
    #[cfg(target_os = "linux")]
    {
        linux::children(pid)
    }
    #[cfg(not(target_os = "linux"))]
    {
        sysinfo_impl::children(pid)
    }
}

/// Current working directory of `pid`, if it can be read.
pub fn cwd(pid: u32) -> Option<PathBuf> {
    if pid == 0 {
        return None;
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
    }
    #[cfg(not(target_os = "linux"))]
    {
        sysinfo_impl::cwd(pid)
    }
}

/// Whether a process with this pid exists.
pub fn is_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        // Signal 0 only checks for existence/permission.
        let r = unsafe { libc::kill(pid as libc::pid_t, 0) };
        r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(unix))]
    {
        sysinfo_impl::is_alive(pid)
    }
}

/// Follow a chain of single children down from `pid` (e.g. a login shell that `exec`s or
/// wraps the real shell), like `getTruePID` in `tabby-electron/src/pty.ts`.
pub fn true_pid(pid: u32) -> u32 {
    let mut pid = pid;
    // Guard against cycles from pid reuse.
    for _ in 0..32 {
        let kids = children(pid);
        if kids.len() != 1 || kids[0].pid == 0 || kids[0].pid == pid {
            break;
        }
        pid = kids[0].pid;
    }
    pid
}

#[cfg(target_os = "linux")]
mod linux {
    use super::ProcessInfo;

    /// Parse `/proc/<pid>/stat` and return `(comm, ppid)`. `comm` may contain spaces and
    /// parentheses, so split at the last `)`.
    pub(super) fn parse_stat(stat: &str) -> Option<(String, u32)> {
        let open = stat.find('(')?;
        let close = stat.rfind(')')?;
        let comm = stat.get(open + 1..close)?.to_string();
        let mut rest = stat.get(close + 1..)?.split_whitespace();
        let _state = rest.next()?;
        let ppid = rest.next()?.parse().ok()?;
        Some((comm, ppid))
    }

    fn cmdline(pid: u32) -> Vec<String> {
        std::fs::read(format!("/proc/{pid}/cmdline"))
            .map(|b| {
                b.split(|c| *c == 0)
                    .filter(|s| !s.is_empty())
                    .map(|s| String::from_utf8_lossy(s).into_owned())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(super) fn children(parent: u32) -> Vec<ProcessInfo> {
        let Ok(dir) = std::fs::read_dir("/proc") else {
            return Vec::new();
        };
        let mut result = Vec::new();
        for entry in dir.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else {
                continue;
            };
            let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
                continue;
            };
            let Some((comm, ppid)) = parse_stat(&stat) else {
                continue;
            };
            if ppid != parent {
                continue;
            }
            let mut argv = cmdline(pid);
            let command = if argv.is_empty() {
                comm
            } else {
                argv.remove(0)
            };
            result.push(ProcessInfo {
                pid,
                ppid,
                command,
                arguments: argv,
            });
        }
        result.sort_by_key(|p| p.pid);
        result
    }
}

#[cfg(not(target_os = "linux"))]
mod sysinfo_impl {
    use super::ProcessInfo;
    use std::path::PathBuf;
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    pub(super) fn children(parent: u32) -> Vec<ProcessInfo> {
        let Ok(mut sys) = System::new() else {
            return vec![];
        };
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet),
        );
        let parent_pid = Pid::from_u32(parent);
        let mut result: Vec<ProcessInfo> = sys
            .processes()
            .iter()
            .filter(|(_, p)| p.parent() == Some(parent_pid))
            .map(|(pid, p)| ProcessInfo {
                pid: pid.as_u32(),
                ppid: parent,
                command: p.name().to_string_lossy().into_owned(),
                arguments: p
                    .cmd()
                    .iter()
                    .skip(1)
                    .map(|a| a.to_string_lossy().into_owned())
                    .collect(),
            })
            .collect();
        result.sort_by_key(|p| p.pid);
        result
    }

    pub(super) fn cwd(pid: u32) -> Option<PathBuf> {
        let pid = Pid::from_u32(pid);
        let mut sys = System::new().ok()?;
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            false,
            ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always),
        );
        sys.process(pid)
            .and_then(|p| p.cwd())
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_path_buf())
    }

    #[cfg(not(unix))]
    pub(super) fn is_alive(pid: u32) -> bool {
        let pid = Pid::from_u32(pid);
        let Ok(mut sys) = System::new() else {
            return false;
        };
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            false,
            ProcessRefreshKind::nothing(),
        );
        sys.process(pid).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn parses_stat_with_odd_comm() {
        let stat = "1234 (a (weird) name) S 42 1234 1234 0 -1 4194560";
        assert_eq!(
            linux::parse_stat(stat),
            Some(("a (weird) name".to_string(), 42))
        );
    }

    #[cfg(unix)]
    #[test]
    fn finds_children_and_cwd() {
        let dir = tempfile::tempdir().unwrap();
        let mut child = std::process::Command::new("sleep")
            .arg("5")
            .current_dir(dir.path())
            .spawn()
            .unwrap();
        let me = std::process::id();
        let kids = children(me);
        let found = kids.iter().find(|p| p.pid == child.id()).expect("child listed");
        assert_eq!(found.ppid, me);
        assert!(found.command.ends_with("sleep"), "{found:?}");
        assert_eq!(
            cwd(child.id()).unwrap().canonicalize().unwrap(),
            dir.path().canonicalize().unwrap()
        );
        assert!(is_alive(child.id()));
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(!is_alive(child.id()));
    }

    #[cfg(unix)]
    #[test]
    fn true_pid_descends_single_children() {
        // sh -> sleep: sh waits for sleep (no exec because of the trailing `; true`).
        let mut sh = std::process::Command::new("sh")
            .args(["-c", "sleep 5; true"])
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while children(sh.id()).is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        let t = true_pid(sh.id());
        assert_ne!(t, sh.id());
        assert!(children(sh.id()).iter().any(|p| p.pid == t));
        sh.kill().unwrap();
        sh.wait().unwrap();
        unsafe { libc::kill(t as i32, libc::SIGKILL) };
    }

    #[test]
    fn pid_zero_is_nothing() {
        assert!(children(0).is_empty());
        assert!(cwd(0).is_none());
        assert!(!is_alive(0));
    }
}
