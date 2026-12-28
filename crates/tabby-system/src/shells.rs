//! Shell discovery, ported from `tabby-electron/src/shells/*.ts`, in the same provider order as
//! `tabby-electron/src/index.ts`: Windows default, macOS default, Linux default, Windows stock
//! (clink, cmd, PowerShell), PowerShell Core, Cmder, Cygwin 32/64, Git Bash, POSIX
//! (`/etc/shells`), MSYS2, WSL, Visual Studio developer prompts.
//!
//! The Windows logic is written against [`RegistryReader`] and [`Probe`] so it is unit-tested on
//! every OS; [`detect`] wires it to the real registry (`winreg`) and file system.
//!
//! `icon` holds an icon key instead of the SVG the TypeScript providers `require`d: `cmder`,
//! `cmder-powershell`, `cygwin`, `git-bash`, `msys2`, `clink`, `cmd`, `powershell`,
//! `powershell-core`, `vs2017`/`vs2019`/`vs2022`, `wsl:<distro name>` (the frontend maps it with
//! `wslIconMap`, falling back to `Linux`), or the Font Awesome class `fas fa-terminal`.

use crate::registry::{Hive, RegValue, RegistryReader};
use serde::Serialize;
use std::collections::BTreeMap;

pub use crate::registry::NoRegistry;

/// Windows build from which `wsl.exe -d <distro>` works.
pub const WIN_BUILD_WSL_EXE_DISTRO_FLAG: u32 = 17763;
/// Windows build from which `wsl.exe --cd ~` works.
pub const WIN_BUILD_WSL_EXE_CD_FLAG: u32 = 19041;

/// Same shape as `Shell` in `plugins/tabby-local/src/api.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Shell {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    pub env: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fs_base: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub home_dir_args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell_type: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn env(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

/// File system and environment access used by the providers.
pub trait Probe {
    /// Environment variable (case-insensitive on Windows).
    fn env(&self, name: &str) -> Option<String>;
    /// Whether anything exists at `path`.
    fn exists(&self, path: &str) -> bool;
    /// Whether `path` is a directory.
    fn is_dir(&self, path: &str) -> bool;
    /// Names of the entries of a directory.
    fn list_dir(&self, path: &str) -> Vec<String>;
    /// The file as UTF-8 text; `None` if it can't be read.
    fn read_to_string(&self, path: &str) -> Option<String>;
    /// Look an executable up on `PATH`.
    fn which(&self, name: &str) -> Option<String>;
    /// Windows build number (`None` elsewhere).
    fn windows_build(&self) -> Option<u32>;
    /// Run a command and return its stdout (macOS `dscl`).
    fn run(&self, program: &str, args: &[&str]) -> Option<String>;
    /// The path with every symlink resolved (`None` if it can't be resolved).
    fn canonicalize(&self, _path: &str) -> Option<String> {
        None
    }
}

/// Everything the providers need besides the OS.
pub struct Context<'a> {
    pub platform: &'a str,
    pub registry: &'a dyn RegistryReader,
    pub probe: &'a dyn Probe,
    /// Directory of the app executable (for the bundled clink).
    pub exe_dir: String,
    /// Process architecture as Node names it (`x64`, `arm64`, `ia32`).
    pub arch: String,
    /// `TABBY_DEV` mode: clink is taken from the source tree.
    pub dev: bool,
    /// `terminal.identification` from the config (`wt`, `cygwin`, ...).
    pub identification: Option<String>,
}

impl Context<'_> {
    fn is_windows(&self) -> bool {
        self.platform == "win32"
    }

    fn is_windows_build(&self, build: u32) -> bool {
        self.probe.windows_build().is_some_and(|b| b >= build)
    }

    fn env_or(&self, name: &str, default: &str) -> String {
        self.probe.env(name).unwrap_or_else(|| default.to_string())
    }

    /// `WindowsBaseShellProvider.getEnvironment`.
    fn windows_terminal_env(&self) -> BTreeMap<String, String> {
        match self.identification.as_deref() {
            Some("wt") => env(&[("WT_SESSION", "0")]),
            Some("cygwin") => env(&[("TERM", "cygwin")]),
            _ => BTreeMap::new(),
        }
    }

    /// `WindowsBaseShellProvider.fileExists`: also matches App Execution Aliases, which fail
    /// `stat`, by listing the parent directory.
    fn file_exists(&self, path: &str) -> bool {
        if self.probe.exists(path) {
            return true;
        }
        let (dir, name) = split_win(path);
        let name = name.to_lowercase();
        self.probe
            .list_dir(dir)
            .iter()
            .any(|n| n.to_lowercase() == name)
    }

    /// `WindowsBaseShellProvider.findExecutable`.
    fn find_executable(&self, well_known: &[String], name: &str) -> Option<String> {
        well_known
            .iter()
            .find(|p| self.file_exists(p))
            .cloned()
            .or_else(|| self.probe.which(name))
    }

    fn reg_str(&self, hive: Hive, path: &str, name: &str) -> Option<String> {
        match self.registry.value(hive, path, name)? {
            RegValue::Str(s) if !s.is_empty() => Some(s),
            _ => None,
        }
    }
}

/// Join Windows path components with `\`, independent of the host OS.
pub fn win_join(base: &str, parts: &[&str]) -> String {
    let mut out = base.trim_end_matches(['\\', '/']).to_string();
    for p in parts {
        let p = p.trim_matches(['\\', '/']);
        if p.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push('\\');
        }
        out.push_str(p);
    }
    out
}

fn split_win(path: &str) -> (&str, &str) {
    match path.rfind(['\\', '/']) {
        Some(i) => (&path[..i], &path[i + 1..]),
        None => ("", path),
    }
}

/// The `slugify` npm package as the providers call it: whitespace runs become `-`, leading and
/// trailing whitespace is dropped, and characters are removed either by the package's default
/// rule (anything but `[A-Za-z0-9_]`, whitespace and `$*_+~.()'"!-:@`) or, when `remove` is
/// given, only those characters. (The package's transliteration map is not reproduced.)
pub fn slugify(s: &str, remove: &[char]) -> String {
    let kept: String = s
        .chars()
        .filter(|c| {
            if remove.is_empty() {
                c.is_alphanumeric() || c.is_whitespace() || "_$*+~.()'\"!-:@".contains(*c)
            } else {
                !remove.contains(c)
            }
        })
        .collect();
    kept.split_whitespace().collect::<Vec<_>>().join("-")
}

// --- providers -------------------------------------------------------------------------------

/// `WindowsDefaultShellProvider`: the last shell of the first non-empty list among PowerShell
/// Core, WSL and the stock shells.
fn windows_default(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    for list in [powershell_core(ctx), wsl(ctx), windows_stock(ctx)] {
        if let Some(shell) = list.last() {
            return vec![Shell {
                id: "default".into(),
                name: format!("OS default ({})", shell.name),
                hidden: true,
                ..shell.clone()
            }];
        }
    }
    vec![]
}

fn macos_default(ctx: &Context) -> Vec<Shell> {
    if ctx.platform != "darwin" {
        return vec![];
    }
    let user = ctx.probe.env("LOGNAME").or_else(|| ctx.probe.env("USER")).unwrap_or_default();
    let shell = ctx
        .probe
        .run("/usr/bin/dscl", &[".", "-read", &format!("/Users/{user}"), "UserShell"])
        .and_then(|out| out.split(' ').nth(1).map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/bin/bash".into());
    vec![Shell {
        id: "default".into(),
        name: "OS default".into(),
        command: shell,
        args: Some(strings(&["--login"])),
        hidden: true,
        shell_type: Some("unix".into()),
        ..Default::default()
    }]
}

fn linux_default(ctx: &Context) -> Vec<Shell> {
    if ctx.platform != "linux" {
        return vec![];
    }
    let user = ctx.probe.env("LOGNAME").unwrap_or_default();
    let line = ctx.probe.read_to_string("/etc/passwd").and_then(|passwd| {
        passwd
            .lines()
            .find(|l| l.starts_with(&format!("{user}:")))
            .map(str::to_string)
    });
    match line.and_then(|l| l.split(':').nth(6).map(str::to_string)) {
        Some(shell) if !shell.is_empty() => vec![Shell {
            id: "default".into(),
            name: "User default".into(),
            command: shell,
            args: Some(strings(&["--login"])),
            hidden: true,
            shell_type: Some("unix".into()),
            ..Default::default()
        }],
        _ => {
            log::warn!("Could not detect user shell");
            vec![Shell {
                id: "default".into(),
                name: "User default".into(),
                command: "/bin/sh".into(),
                shell_type: Some("unix".into()),
                ..Default::default()
            }]
        }
    }
}

fn windows_stock(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    let clink = if ctx.dev {
        win_join(&ctx.exe_dir, &["..", "..", "..", "extras", "clink", &format!("clink_{}.exe", ctx.arch)])
    } else {
        win_join(&ctx.exe_dir, &["resources", "extras", "clink", &format!("clink_{}.exe", ctx.arch)])
    };
    let mut shells = vec![
        Shell {
            id: "clink".into(),
            name: "CMD (clink)".into(),
            command: "cmd.exe".into(),
            args: Some(vec!["/k".into(), clink, "inject".into()]),
            // Tell clink not to emulate ANSI handling
            env: env(&[("WT_SESSION", "0")]),
            icon: Some("clink".into()),
            shell_type: Some("cmd".into()),
            ..Default::default()
        },
        Shell {
            id: "cmd".into(),
            name: "CMD (stock)".into(),
            command: "cmd.exe".into(),
            icon: Some("cmd".into()),
            shell_type: Some("cmd".into()),
            ..Default::default()
        },
    ];
    let root = ctx.env_or("SystemRoot", "C:\\Windows");
    let ps = ctx.find_executable(
        &[
            win_join(&root, &["System32", "WindowsPowerShell", "v1.0", "powershell.exe"]),
            win_join(&root, &["System32", "powershell.exe"]),
        ],
        "powershell.exe",
    );
    if let Some(ps) = ps {
        shells.push(Shell {
            id: "powershell".into(),
            name: "PowerShell".into(),
            command: ps,
            args: Some(strings(&["-nologo"])),
            env: ctx.windows_terminal_env(),
            icon: Some("powershell".into()),
            shell_type: Some("powershell".into()),
            ..Default::default()
        });
    }
    shells
}

fn powershell_core(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    const APP_PATH: &str = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\pwsh.exe";
    let path = ctx
        .reg_str(Hive::LocalMachine, APP_PATH, "")
        .or_else(|| ctx.reg_str(Hive::CurrentUser, APP_PATH, ""))
        .or_else(|| {
            ctx.find_executable(
                &[
                    win_join(&ctx.env_or("USERPROFILE", ""), &["AppData", "Local", "Microsoft", "WindowsApps", "pwsh.exe"]),
                    win_join(&ctx.env_or("ProgramFiles", ""), &["PowerShell", "7", "pwsh.exe"]),
                    win_join(&ctx.env_or("ProgramFiles(x86)", ""), &["PowerShell", "7", "pwsh.exe"]),
                ],
                "pwsh.exe",
            )
        });
    let Some(path) = path else { return vec![] };
    vec![Shell {
        id: "powershell-core".into(),
        name: "PowerShell Core".into(),
        command: path,
        args: Some(strings(&["-nologo"])),
        env: ctx.windows_terminal_env(),
        icon: Some("powershell-core".into()),
        shell_type: Some("powershell".into()),
        ..Default::default()
    }]
}

fn cmder(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    let Some(root) = ctx.probe.env("CMDER_ROOT").filter(|s| !s.is_empty()) else {
        return vec![];
    };
    vec![
        Shell {
            id: "cmder".into(),
            name: "Cmder".into(),
            command: "cmd.exe".into(),
            args: Some(vec!["/k".into(), win_join(&root, &["vendor", "init.bat"])]),
            env: env(&[("TERM", "cygwin")]),
            icon: Some("cmder".into()),
            shell_type: Some("cmd".into()),
            ..Default::default()
        },
        Shell {
            id: "cmderps".into(),
            name: "Cmder PowerShell".into(),
            command: "powershell.exe".into(),
            args: Some(vec![
                "-ExecutionPolicy".into(),
                "Bypass".into(),
                "-nologo".into(),
                "-noprofile".into(),
                "-noexit".into(),
                "-command".into(),
                format!(
                    "Invoke-Expression '. ''{}'''",
                    win_join(&root, &["vendor", "profile.ps1"])
                ),
            ]),
            icon: Some("cmder-powershell".into()),
            shell_type: Some("powershell".into()),
            ..Default::default()
        },
    ]
}

fn cygwin(ctx: &Context, key: &str, id: &str, name: &str) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    let Some(root) = ctx.reg_str(Hive::LocalMachine, key, "rootdir") else {
        return vec![];
    };
    vec![Shell {
        id: id.into(),
        name: name.into(),
        command: win_join(&root, &["bin", "bash.exe"]),
        args: Some(strings(&["--login", "-i"])),
        env: env(&[("TERM", "cygwin")]),
        icon: Some("cygwin".into()),
        shell_type: Some("unix".into()),
        ..Default::default()
    }]
}

fn git_bash(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    let path = ctx
        .reg_str(Hive::LocalMachine, "Software\\GitForWindows", "InstallPath")
        .or_else(|| ctx.reg_str(Hive::CurrentUser, "Software\\GitForWindows", "InstallPath"));
    let Some(path) = path else { return vec![] };
    vec![Shell {
        id: "git-bash".into(),
        name: "Git Bash".into(),
        command: win_join(&path, &["bin", "bash.exe"]),
        args: Some(strings(&["--login", "-i"])),
        env: ctx.windows_terminal_env(),
        icon: Some("git-bash".into()),
        shell_type: Some("unix".into()),
        ..Default::default()
    }]
}

fn posix(ctx: &Context) -> Vec<Shell> {
    if ctx.is_windows() {
        return vec![];
    }
    let content = ctx
        .probe
        .read_to_string("/etc/shells")
        // Solus Linux
        .or_else(|| ctx.probe.read_to_string("/usr/share/defaults/etc/shells"))
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        // With merged /usr, `/bin/bash` and `/usr/bin/bash` are the same file and `/etc/shells`
        // lists both. Keep the first. Only the folder is resolved: `rbash` or `sh` may be links
        // to another shell, but they behave differently and stay separate entries.
        .filter(|path| {
            let key = match path.rsplit_once('/') {
                Some((dir, name)) if !dir.is_empty() => ctx
                    .probe
                    .canonicalize(dir)
                    .map_or_else(|| path.to_string(), |dir| format!("{dir}/{name}")),
                _ => path.to_string(),
            };
            seen.insert(key)
        })
        .map(|path| Shell {
            id: slugify(path, &[]),
            name: path.rsplit('/').next().unwrap_or(path).to_string(),
            icon: Some("fas fa-terminal".into()),
            command: path.to_string(),
            args: Some(strings(&["-l"])),
            shell_type: Some("unix".into()),
            ..Default::default()
        })
        .collect()
}

fn msys2(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    // path.resolve(SystemRoot, '../msys64'): the msys64 folder on the system drive.
    let root = ctx.env_or("SystemRoot", "C:\\Windows");
    let (drive, _) = split_win(root.trim_end_matches('\\'));
    let msys = win_join(drive, &["msys64"]);
    if !ctx.probe.exists(&msys) {
        return vec![];
    }
    // The TypeScript provider re-checks the msys2 folder instead of the home folder, so the
    // home path is always set; keep that.
    let home = win_join(&msys, &["home", &ctx.env_or("USERNAME", "")]);
    ["msys", "mingw64", "clang64", "ucrt64"]
        .iter()
        .map(|e| Shell {
            id: format!("msys2-{e}"),
            name: format!("MSYS2 ({})", e.to_uppercase()),
            command: win_join(&msys, &["msys2_shell.cmd"]),
            args: Some(vec![
                "-defterm".into(),
                "-here".into(),
                "-no-start".into(),
                format!("-{e}"),
            ]),
            icon: Some("msys2".into()),
            cwd: Some(home.clone()),
            shell_type: Some("unix".into()),
            ..Default::default()
        })
        .collect()
}

fn wsl(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    const LXSS: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
    let windir = ctx.env_or("windir", "C:\\Windows");
    let bash_path = win_join(&windir, &["system32", "bash.exe"]);
    let wsl_path = win_join(&windir, &["system32", "wsl.exe"]);
    let wsl_env = env(&[("TERM", "xterm-color"), ("COLORTERM", "truecolor")]);
    let home_dir_args = ctx
        .is_windows_build(WIN_BUILD_WSL_EXE_CD_FLAG)
        .then(|| strings(&["--cd", "~"]));

    let distro_name = |key: &str| ctx.reg_str(Hive::CurrentUser, key, "DistributionName");
    // Windows path backing the distro's rootfs, so a POSIX cwd from the guest can be resolved.
    // Flags bit 3 marks a WSL2 distro (files served over \\wsl$); WSL1 lives under BasePath.
    let fs_base = |key: &str| -> Option<String> {
        let flags = match ctx.registry.value(Hive::CurrentUser, key, "Flags") {
            Some(RegValue::Dword(f)) => f,
            _ => 0,
        };
        if flags & 8 != 0 {
            distro_name(key).map(|n| format!("\\\\wsl$\\{n}"))
        } else {
            ctx.reg_str(Hive::CurrentUser, key, "BasePath")
                .map(|b| format!("{b}\\rootfs"))
        }
    };

    let default_distribution = ctx.reg_str(Hive::CurrentUser, LXSS, "DefaultDistribution");
    let mut shells = vec![];
    if let Some(default) = &default_distribution {
        let key = format!("{LXSS}\\{default}");
        if let Some(name) = distro_name(&key) {
            shells.push(Shell {
                id: "wsl".into(),
                name: "WSL / Default distro".into(),
                command: wsl_path.clone(),
                home_dir_args: home_dir_args.clone(),
                env: wsl_env.clone(),
                shell_type: Some("unix".into()),
                fs_base: fs_base(&key),
                icon: Some(format!("wsl:{name}")),
                ..Default::default()
            });
        }
    }

    if default_distribution.is_none() || !ctx.is_windows_build(WIN_BUILD_WSL_EXE_DISTRO_FLAG) {
        if ctx.probe.exists(&bash_path) {
            return vec![Shell {
                id: "wsl".into(),
                name: "WSL / Bash on Windows".into(),
                icon: Some("wsl:Linux".into()),
                command: bash_path,
                env: wsl_env,
                shell_type: Some("unix".into()),
                ..Default::default()
            }];
        }
        return vec![];
    }

    for child in ctx.registry.subkeys(Hive::CurrentUser, LXSS) {
        let key = format!("{LXSS}\\{child}");
        let Some(name) = distro_name(&key) else { continue };
        if ctx.reg_str(Hive::CurrentUser, &key, "BasePath").is_none() {
            continue;
        }
        shells.push(Shell {
            id: format!("wsl-{}", slugify(&name, &[':', '.'])),
            name: format!("WSL / {name}"),
            command: wsl_path.clone(),
            args: Some(vec!["-d".into(), name.clone()]),
            home_dir_args: home_dir_args.clone(),
            fs_base: fs_base(&key),
            env: wsl_env.clone(),
            shell_type: Some("unix".into()),
            icon: Some(format!("wsl:{name}")),
            ..Default::default()
        });
    }
    shells
}

fn visual_studio(ctx: &Context) -> Vec<Shell> {
    if !ctx.is_windows() {
        return vec![];
    }
    let parents = [
        win_join(&ctx.env_or("programfiles(x86)", "C:\\Program Files (x86)"), &["Microsoft Visual Studio"]),
        win_join(&ctx.env_or("programfiles", "C:\\Program Files"), &["Microsoft Visual Studio"]),
    ];
    let mut result = vec![];
    for parent in parents {
        if !ctx.probe.is_dir(&parent) {
            continue;
        }
        let mut versions = ctx.probe.list_dir(&parent);
        versions.sort();
        for version in versions {
            let bat = win_join(&parent, &[&version, "Community\\Common7\\Tools\\VsDevCmd.bat"]);
            if !ctx.probe.exists(&bat) {
                continue;
            }
            let icon = matches!(version.as_str(), "2017" | "2019" | "2022").then(|| format!("vs{version}"));
            result.push(Shell {
                id: format!("vs-cmd-{version}"),
                name: format!("Developer Prompt for VS {version}"),
                command: "cmd.exe".into(),
                args: Some(vec!["/k".into(), bat]),
                icon,
                shell_type: Some("cmd".into()),
                ..Default::default()
            });
        }
    }
    result
}

/// All shells, in provider order.
pub fn detect_with(ctx: &Context) -> Vec<Shell> {
    let mut shells = vec![];
    shells.extend(windows_default(ctx));
    shells.extend(macos_default(ctx));
    shells.extend(linux_default(ctx));
    shells.extend(windows_stock(ctx));
    shells.extend(powershell_core(ctx));
    shells.extend(cmder(ctx));
    shells.extend(cygwin(ctx, "Software\\WOW6432Node\\Cygwin\\setup", "cygwin32", "Cygwin (32 bit)"));
    shells.extend(cygwin(ctx, "Software\\Cygwin\\setup", "cygwin64", "Cygwin"));
    shells.extend(git_bash(ctx));
    shells.extend(posix(ctx));
    shells.extend(msys2(ctx));
    shells.extend(wsl(ctx));
    shells.extend(visual_studio(ctx));
    shells
}

/// The real OS.
pub struct SystemProbe;

impl Probe for SystemProbe {
    fn env(&self, name: &str) -> Option<String> {
        // Case-insensitive on Windows (std handles that).
        std::env::var(name).ok()
    }
    fn exists(&self, path: &str) -> bool {
        std::fs::metadata(path).is_ok()
    }
    fn is_dir(&self, path: &str) -> bool {
        std::path::Path::new(path).is_dir()
    }
    fn list_dir(&self, path: &str) -> Vec<String> {
        std::fs::read_dir(path)
            .map(|d| {
                d.flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default()
    }
    fn read_to_string(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }
    fn which(&self, name: &str) -> Option<String> {
        which::which(name)
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    }
    fn windows_build(&self) -> Option<u32> {
        crate::info::windows_build()
    }
    fn run(&self, program: &str, args: &[&str]) -> Option<String> {
        let out = std::process::Command::new(program).args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    }
    fn canonicalize(&self, path: &str) -> Option<String> {
        std::fs::canonicalize(path)
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    }
}

/// Inside a Flatpak sandbox: the host's files and programs, through `flatpak-spawn --host`, since
/// the shells it lists are started there (the sandbox's `/etc/passwd` always says `/bin/sh`).
#[derive(Default)]
pub struct HostProbe {
    resolved: std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
}

impl HostProbe {
    fn host(&self, args: &[&str]) -> Option<String> {
        let out = std::process::Command::new(tabby_pty::flatpak::FLATPAK_SPAWN)
            .arg("--host")
            .args(args)
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    }
}

impl Probe for HostProbe {
    fn env(&self, name: &str) -> Option<String> {
        SystemProbe.env(name)
    }
    fn exists(&self, path: &str) -> bool {
        self.host(&["test", "-e", path]).is_some()
    }
    fn is_dir(&self, path: &str) -> bool {
        self.host(&["test", "-d", path]).is_some()
    }
    fn list_dir(&self, path: &str) -> Vec<String> {
        self.host(&["ls", "-A", path])
            .map(|out| out.lines().map(str::to_string).collect())
            .unwrap_or_default()
    }
    fn read_to_string(&self, path: &str) -> Option<String> {
        self.host(&["cat", path])
    }
    fn which(&self, name: &str) -> Option<String> {
        self.host(&["sh", "-c", "command -v \"$1\"", "sh", name])
            .map(|out| out.trim().to_string())
            .filter(|p| !p.is_empty())
    }
    fn windows_build(&self) -> Option<u32> {
        None
    }
    fn run(&self, program: &str, args: &[&str]) -> Option<String> {
        let mut all = vec![program];
        all.extend_from_slice(args);
        self.host(&all)
    }
    fn canonicalize(&self, path: &str) -> Option<String> {
        // `/etc/shells` repeats the same few folders; each lookup is a D-Bus round trip.
        let mut cache = self.resolved.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .entry(path.to_string())
            .or_insert_with(|| {
                self.host(&["readlink", "-f", path])
                    .map(|out| out.trim().to_string())
                    .filter(|p| !p.is_empty())
            })
            .clone()
    }
}

/// Detect the shells installed on this machine.
pub fn detect(identification: Option<String>) -> Vec<Shell> {
    let registry = crate::registry::system_registry();
    let host_probe;
    let probe: &dyn Probe = if tabby_pty::flatpak::is_sandboxed() {
        host_probe = HostProbe::default();
        &host_probe
    } else {
        &SystemProbe
    };
    let ctx = Context {
        platform: crate::info::node_platform(),
        registry: registry.as_ref(),
        probe,
        exe_dir: std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|p| p.to_string_lossy().into_owned()))
            .unwrap_or_default(),
        arch: crate::info::node_arch().to_string(),
        dev: std::env::var_os("TABBY_DEV").is_some_and(|v| !v.is_empty()),
        identification,
    };
    detect_with(&ctx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{HashMap, HashSet};

    #[derive(Default)]
    struct FakeRegistry {
        values: HashMap<(Hive, String, String), RegValue>,
        subkeys: HashMap<(Hive, String), Vec<String>>,
    }

    impl FakeRegistry {
        fn set(&mut self, hive: Hive, path: &str, name: &str, v: RegValue) {
            self.values.insert((hive, path.to_lowercase(), name.to_lowercase()), v);
        }
    }

    impl RegistryReader for FakeRegistry {
        fn value(&self, hive: Hive, path: &str, name: &str) -> Option<RegValue> {
            self.values
                .get(&(hive, path.to_lowercase(), name.to_lowercase()))
                .cloned()
        }
        fn subkeys(&self, hive: Hive, path: &str) -> Vec<String> {
            self.subkeys
                .get(&(hive, path.to_lowercase()))
                .cloned()
                .unwrap_or_default()
        }
        fn values(&self, _: Hive, _: &str) -> Option<Vec<(String, RegValue)>> {
            None
        }
    }

    #[derive(Default)]
    struct FakeProbe {
        env: HashMap<String, String>,
        files: HashSet<String>,
        dirs: HashMap<String, Vec<String>>,
        contents: HashMap<String, String>,
        build: Option<u32>,
        path: HashMap<String, String>,
        run: Option<String>,
        links: HashMap<String, String>,
    }

    impl Probe for FakeProbe {
        fn env(&self, name: &str) -> Option<String> {
            self.env
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))
                .map(|(_, v)| v.clone())
        }
        fn exists(&self, path: &str) -> bool {
            self.files.contains(path) || self.dirs.contains_key(path)
        }
        fn is_dir(&self, path: &str) -> bool {
            self.dirs.contains_key(path)
        }
        fn list_dir(&self, path: &str) -> Vec<String> {
            self.dirs.get(path).cloned().unwrap_or_default()
        }
        fn read_to_string(&self, path: &str) -> Option<String> {
            self.contents.get(path).cloned()
        }
        fn which(&self, name: &str) -> Option<String> {
            self.path.get(name).cloned()
        }
        fn windows_build(&self) -> Option<u32> {
            self.build
        }
        fn run(&self, _: &str, _: &[&str]) -> Option<String> {
            self.run.clone()
        }
        fn canonicalize(&self, path: &str) -> Option<String> {
            Some(self.links.get(path).cloned().unwrap_or_else(|| path.to_string()))
        }
    }

    fn ctx<'a>(platform: &'a str, reg: &'a FakeRegistry, probe: &'a FakeProbe) -> Context<'a> {
        Context {
            platform,
            registry: reg,
            probe,
            exe_dir: "C:\\Program Files\\Tabby".into(),
            arch: "x64".into(),
            dev: false,
            identification: None,
        }
    }

    fn ids(shells: &[Shell]) -> Vec<&str> {
        shells.iter().map(|s| s.id.as_str()).collect()
    }

    fn windows_probe() -> FakeProbe {
        let mut p = FakeProbe {
            build: Some(22631),
            ..Default::default()
        };
        for (k, v) in [
            ("SystemRoot", "C:\\Windows"),
            ("windir", "C:\\Windows"),
            ("USERPROFILE", "C:\\Users\\me"),
            ("USERNAME", "me"),
            ("ProgramFiles", "C:\\Program Files"),
            ("ProgramFiles(x86)", "C:\\Program Files (x86)"),
        ] {
            p.env.insert(k.into(), v.into());
        }
        p.files
            .insert("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe".into());
        p
    }

    #[test]
    fn linux_default_and_posix() {
        let reg = FakeRegistry::default();
        let mut probe = FakeProbe::default();
        probe.env.insert("LOGNAME".into(), "me".into());
        probe.contents.insert(
            "/etc/passwd".into(),
            "root:x:0:0:root:/root:/bin/bash\nme:x:1000:1000::/home/me:/usr/bin/zsh\n".into(),
        );
        probe.contents.insert(
            "/etc/shells".into(),
            "# /etc/shells\n/bin/sh\n/usr/bin/zsh\n\n/usr/bin/fish \n".into(),
        );
        let shells = detect_with(&ctx("linux", &reg, &probe));
        assert_eq!(ids(&shells), ["default", "binsh", "usrbinzsh", "usrbinfish"]);
        assert_eq!(shells[0].command, "/usr/bin/zsh");
        assert!(shells[0].hidden);
        assert_eq!(shells[0].args.as_deref(), Some(&strings(&["--login"])[..]));
        assert_eq!(shells[2].name, "zsh");
        assert_eq!(shells[2].args.as_deref(), Some(&strings(&["-l"])[..]));
        assert_eq!(shells[2].icon.as_deref(), Some("fas fa-terminal"));
    }

    #[test]
    fn posix_skips_merged_usr_duplicates() {
        let reg = FakeRegistry::default();
        let mut probe = FakeProbe::default();
        probe.env.insert("LOGNAME".into(), "me".into());
        probe.links.insert("/bin".into(), "/usr/bin".into());
        probe.contents.insert(
            "/etc/shells".into(),
            "/bin/sh\n/usr/bin/sh\n/bin/bash\n/usr/bin/bash\n/bin/rbash\n/usr/bin/rbash\n/usr/bin/dash\n/usr/bin/tmux\n".into(),
        );
        let shells = detect_with(&ctx("linux", &reg, &probe));
        assert_eq!(ids(&shells), ["default", "binsh", "binbash", "binrbash", "usrbindash", "usrbintmux"]);
    }

    #[test]
    fn linux_unknown_user_falls_back_to_sh() {
        let reg = FakeRegistry::default();
        let mut probe = FakeProbe::default();
        probe.env.insert("LOGNAME".into(), "ghost".into());
        probe.contents.insert("/etc/passwd".into(), "root:x:0:0::/root:/bin/bash\n".into());
        let shells = detect_with(&ctx("linux", &reg, &probe));
        assert_eq!(shells[0].command, "/bin/sh");
        assert!(!shells[0].hidden);
    }

    #[test]
    fn macos_default_from_dscl() {
        let reg = FakeRegistry::default();
        let probe = FakeProbe {
            run: Some("UserShell: /opt/homebrew/bin/fish\n".into()),
            ..Default::default()
        };
        let shells = detect_with(&ctx("darwin", &reg, &probe));
        assert_eq!(shells[0].id, "default");
        assert_eq!(shells[0].command, "/opt/homebrew/bin/fish");
        let probe = FakeProbe::default();
        assert_eq!(detect_with(&ctx("darwin", &reg, &probe))[0].command, "/bin/bash");
    }

    #[test]
    fn windows_stock_and_default() {
        let reg = FakeRegistry::default();
        let probe = windows_probe();
        let shells = detect_with(&ctx("win32", &reg, &probe));
        assert_eq!(ids(&shells), ["default", "clink", "cmd", "powershell"]);
        assert_eq!(shells[0].name, "OS default (PowerShell)");
        assert_eq!(
            shells[1].args.as_ref().unwrap()[1],
            "C:\\Program Files\\Tabby\\resources\\extras\\clink\\clink_x64.exe"
        );
        assert_eq!(shells[1].env["WT_SESSION"], "0");
    }

    #[test]
    fn terminal_identification_env() {
        let reg = FakeRegistry::default();
        let probe = windows_probe();
        let mut c = ctx("win32", &reg, &probe);
        c.identification = Some("wt".into());
        let shells = detect_with(&c);
        let ps = shells.iter().find(|s| s.id == "powershell").unwrap();
        assert_eq!(ps.env["WT_SESSION"], "0");
        c.identification = Some("cygwin".into());
        let shells = detect_with(&c);
        let ps = shells.iter().find(|s| s.id == "powershell").unwrap();
        assert_eq!(ps.env["TERM"], "cygwin");
    }

    #[test]
    fn registry_based_shells() {
        let mut reg = FakeRegistry::default();
        reg.set(
            Hive::LocalMachine,
            "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\pwsh.exe",
            "",
            RegValue::Str("C:\\Program Files\\PowerShell\\7\\pwsh.exe".into()),
        );
        reg.set(Hive::CurrentUser, "Software\\GitForWindows", "InstallPath", RegValue::Str("C:\\Git".into()));
        reg.set(Hive::LocalMachine, "Software\\Cygwin\\setup", "rootdir", RegValue::Str("C:\\cygwin64".into()));
        reg.set(
            Hive::LocalMachine,
            "Software\\WOW6432Node\\Cygwin\\setup",
            "rootdir",
            RegValue::Str("C:\\cygwin".into()),
        );
        let mut probe = windows_probe();
        probe.env.insert("CMDER_ROOT".into(), "C:\\cmder".into());
        let shells = detect_with(&ctx("win32", &reg, &probe));
        assert_eq!(
            ids(&shells),
            ["default", "clink", "cmd", "powershell", "powershell-core", "cmder", "cmderps", "cygwin32", "cygwin64", "git-bash"]
        );
        assert_eq!(shells[0].name, "OS default (PowerShell Core)");
        assert_eq!(shells[0].command, "C:\\Program Files\\PowerShell\\7\\pwsh.exe");
        let git = shells.iter().find(|s| s.id == "git-bash").unwrap();
        assert_eq!(git.command, "C:\\Git\\bin\\bash.exe");
        let cyg = shells.iter().find(|s| s.id == "cygwin64").unwrap();
        assert_eq!(cyg.command, "C:\\cygwin64\\bin\\bash.exe");
        let cmderps = shells.iter().find(|s| s.id == "cmderps").unwrap();
        assert_eq!(
            cmderps.args.as_ref().unwrap().last().unwrap(),
            "Invoke-Expression '. ''C:\\cmder\\vendor\\profile.ps1'''"
        );
    }

    #[test]
    fn pwsh_execution_alias_is_found_by_listing() {
        let reg = FakeRegistry::default();
        let mut probe = windows_probe();
        probe.dirs.insert(
            "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps".into(),
            vec!["PWSH.EXE".into()],
        );
        let shells = detect_with(&ctx("win32", &reg, &probe));
        let pwsh = shells.iter().find(|s| s.id == "powershell-core").unwrap();
        assert_eq!(pwsh.command, "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe");
    }

    #[test]
    fn wsl_distros() {
        const LXSS: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
        let mut reg = FakeRegistry::default();
        reg.set(Hive::CurrentUser, LXSS, "DefaultDistribution", RegValue::Str("{a}".into()));
        let a = format!("{LXSS}\\{{a}}");
        let b = format!("{LXSS}\\{{b}}");
        reg.set(Hive::CurrentUser, &a, "DistributionName", RegValue::Str("Ubuntu-22.04".into()));
        reg.set(Hive::CurrentUser, &a, "BasePath", RegValue::Str("C:\\wsl\\ubuntu".into()));
        reg.set(Hive::CurrentUser, &a, "Flags", RegValue::Dword(15));
        reg.set(Hive::CurrentUser, &b, "DistributionName", RegValue::Str("Debian".into()));
        reg.set(Hive::CurrentUser, &b, "BasePath", RegValue::Str("C:\\wsl\\debian".into()));
        reg.set(Hive::CurrentUser, &b, "Flags", RegValue::Dword(7));
        reg.subkeys.insert(
            (Hive::CurrentUser, LXSS.to_lowercase()),
            vec!["{a}".into(), "{b}".into()],
        );
        let probe = windows_probe();
        let shells = wsl(&ctx("win32", &reg, &probe));
        assert_eq!(ids(&shells), ["wsl", "wsl-Ubuntu-2204", "wsl-Debian"]);
        assert_eq!(shells[0].fs_base.as_deref(), Some("\\\\wsl$\\Ubuntu-22.04"));
        assert_eq!(shells[0].home_dir_args, Some(strings(&["--cd", "~"])));
        assert_eq!(shells[0].command, "C:\\Windows\\system32\\wsl.exe");
        assert_eq!(shells[1].args, Some(strings(&["-d", "Ubuntu-22.04"])));
        assert_eq!(shells[2].fs_base.as_deref(), Some("C:\\wsl\\debian\\rootfs"));
        assert_eq!(shells[2].icon.as_deref(), Some("wsl:Debian"));
        // The default shell prefers WSL when there is no PowerShell Core.
        let all = detect_with(&ctx("win32", &reg, &probe));
        assert_eq!(all[0].name, "OS default (WSL / Debian)");

        // Old builds: bash.exe only.
        let mut old = windows_probe();
        old.build = Some(17134);
        old.files.insert("C:\\Windows\\system32\\bash.exe".into());
        let shells = wsl(&ctx("win32", &reg, &old));
        assert_eq!(ids(&shells), ["wsl"]);
        assert_eq!(shells[0].name, "WSL / Bash on Windows");
    }

    #[test]
    fn msys2_and_vs() {
        let reg = FakeRegistry::default();
        let mut probe = windows_probe();
        probe.dirs.insert("C:\\msys64".into(), vec![]);
        probe.dirs.insert(
            "C:\\Program Files\\Microsoft Visual Studio".into(),
            vec!["2022".into(), "Shared".into()],
        );
        probe.files.insert(
            "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\Common7\\Tools\\VsDevCmd.bat".into(),
        );
        let shells = detect_with(&ctx("win32", &reg, &probe));
        let msys: Vec<_> = shells.iter().filter(|s| s.id.starts_with("msys2-")).collect();
        assert_eq!(msys.len(), 4);
        assert_eq!(msys[1].name, "MSYS2 (MINGW64)");
        assert_eq!(msys[1].command, "C:\\msys64\\msys2_shell.cmd");
        assert_eq!(msys[1].cwd.as_deref(), Some("C:\\msys64\\home\\me"));
        let vs = shells.iter().find(|s| s.id == "vs-cmd-2022").unwrap();
        assert_eq!(vs.icon.as_deref(), Some("vs2022"));
        assert_eq!(vs.name, "Developer Prompt for VS 2022");
    }

    #[test]
    fn slugify_matches_npm_slugify() {
        assert_eq!(slugify("/usr/bin/zsh", &[]), "usrbinzsh");
        assert_eq!(slugify("Ubuntu-22.04", &[':', '.']), "Ubuntu-2204");
        assert_eq!(slugify("My Distro", &[]), "My-Distro");
    }

    #[test]
    fn serializes_like_tabby_local_shell() {
        let s = Shell {
            id: "x".into(),
            name: "X".into(),
            command: "x".into(),
            fs_base: Some("b".into()),
            home_dir_args: Some(vec![]),
            shell_type: Some("unix".into()),
            ..Default::default()
        };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(
            v,
            serde_json::json!({"id":"x","name":"X","command":"x","env":{},"fsBase":"b","homeDirArgs":[],"shellType":"unix"})
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn detects_real_shells() {
        let shells = detect(None);
        assert_eq!(shells[0].id, "default");
    }
}
