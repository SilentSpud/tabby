//! Inside a Flatpak sandbox, local shells are host programs started through `flatpak-spawn --host`
//! (`--talk-name=org.freedesktop.Flatpak`). The pty stays in the sandbox; flatpak-spawn forwards
//! HUP, INT and TERM to the shell, whose pid is in the host's pid namespace, out of our sight.

use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

/// The program that runs a command on the host.
pub const FLATPAK_SPAWN: &str = "flatpak-spawn";

/// Variables the sandbox sets for itself that must not leak into host shells.
const SANDBOX_ONLY: &[&str] = &[
    "FLATPAK_ID",
    "FLATPAK_SANDBOX_DIR",
    "container",
    "GIO_USE_VFS",
];

/// Whether this process runs inside a Flatpak sandbox.
pub fn is_sandboxed() -> bool {
    static SANDBOXED: OnceLock<bool> = OnceLock::new();
    *SANDBOXED.get_or_init(|| cfg!(target_os = "linux") && Path::new("/.flatpak-info").exists())
}

/// Whether `command` is meant to run inside the sandbox: `flatpak-spawn` itself (a profile that
/// wraps its own call) and the app's own files under `/app`.
pub fn runs_in_sandbox(command: &str) -> bool {
    command == FLATPAK_SPAWN || command.ends_with("/flatpak-spawn") || command.starts_with("/app/")
}

/// The `flatpak-spawn` arguments that run `command args` on the host. `env` starts from the
/// sandbox's own environment, whose `PATH` and `XDG_*` would break host shells, so only what differs
/// from `sandbox_env` is passed, on top of the host session's environment.
pub fn host_args(
    command: &str,
    args: &[String],
    cwd: Option<&str>,
    env: Option<&HashMap<String, String>>,
    sandbox_env: impl Fn(&str) -> Option<String>,
) -> Vec<String> {
    let mut out = vec!["--host".to_string(), "--watch-bus".to_string()];
    if let Some(cwd) = cwd.filter(|c| !c.is_empty()) {
        out.push(format!("--directory={cwd}"));
    }
    if let Some(env) = env {
        let mut vars: Vec<_> = env
            .iter()
            .filter(|(k, v)| {
                !k.is_empty()
                    && !k.contains('=')
                    && !SANDBOX_ONLY.contains(&k.as_str())
                    && sandbox_env(k).as_ref() != Some(*v)
            })
            .collect();
        vars.sort();
        out.extend(vars.into_iter().map(|(k, v)| format!("--env={k}={v}")));
    }
    out.push(command.to_string());
    out.extend(args.iter().cloned());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sandbox(name: &str) -> Option<String> {
        match name {
            "PATH" => Some("/app/bin:/usr/bin".into()),
            "HOME" => Some("/home/me".into()),
            "TERM" => Some("dumb".into()),
            _ => None,
        }
    }

    #[test]
    fn passes_cwd_and_changed_env_only() {
        let env: HashMap<String, String> = [
            ("PATH", "/app/bin:/usr/bin"),
            ("HOME", "/home/me"),
            ("TERM", "xterm-256color"),
            ("COLORTERM", "truecolor"),
            ("FLATPAK_ID", "io.github.silentspud.Tabby"),
            ("container", "flatpak"),
        ]
        .into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .collect();
        let args = host_args(
            "/bin/bash",
            &["-l".into()],
            Some("/home/me/src"),
            Some(&env),
            sandbox,
        );
        assert_eq!(
            args,
            [
                "--host",
                "--watch-bus",
                "--directory=/home/me/src",
                "--env=COLORTERM=truecolor",
                "--env=TERM=xterm-256color",
                "/bin/bash",
                "-l",
            ]
        );
    }

    #[test]
    fn no_cwd_or_env() {
        let args = host_args("zsh", &[], Some(""), None, sandbox);
        assert_eq!(args, ["--host", "--watch-bus", "zsh"]);
    }

    #[test]
    fn sandbox_commands() {
        assert!(runs_in_sandbox("flatpak-spawn"));
        assert!(runs_in_sandbox("/usr/bin/flatpak-spawn"));
        assert!(runs_in_sandbox("/app/bin/tabby"));
        assert!(!runs_in_sandbox("/bin/bash"));
        assert!(!runs_in_sandbox("bash"));
    }
}
