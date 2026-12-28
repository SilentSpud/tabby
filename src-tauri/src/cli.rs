//! Command line parsing, port of `app/lib/cli.ts` (yargs). Produces the same `argv` object the
//! frontend's `CLIHandler`s read: `{ _: [command, ...], $0, <options and positionals> }`.
//!
//! ```text
//! tabby [command] [arguments]
//!   open [directory]                      open a shell in a directory (default: cwd)
//!   run [command...]   (alias /k)         run a command in the terminal
//!   profile [profileName]                 open a tab with specified profile
//!   paste [text] [-e|--escape]            paste stdin into the active tab
//!   recent [index]                        open a tab with a recent profile
//!   quickConnect <providerId> <query>     open a tab for a quick connect provider
//!   toggle-window                         show or hide the windows, like the global hotkey
//! a lone existing directory is `open <directory>` (`tabby .`)
//! options: -d/--debug (DevTools), --hidden (start minimized), --version, --help
//! ```

use rust_i18n::t;
use serde_json::{json, Map, Value};
use std::path::Path;

/// Handled by the app shell itself (`windows::handle_second_instance`), not the frontend.
pub const TOGGLE_WINDOW: &str = "toggle-window";

/// How an option's value is parsed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OptType {
    String,
    Number,
    Boolean,
    Array,
}

/// One command line option or typed positional.
#[derive(Debug, Clone)]
pub struct OptSpec {
    pub name: &'static str,
    pub alias: Option<&'static str>,
    pub ty: OptType,
    pub describe: &'static str,
}

/// One subcommand of the command line.
#[derive(Debug, Clone)]
pub struct CommandSpec {
    /// Primary name, e.g. `open`.
    pub name: &'static str,
    pub aliases: &'static [&'static str],
    pub usage: &'static str,
    pub description: &'static str,
    /// Positionals in order; the last one may be variadic.
    pub positionals: &'static [(&'static str, OptType, bool)],
    pub variadic: bool,
    /// Options and positionals with a type (yargs `options` + `positionals`), used for both
    /// argv and `tabby://` URL parsing.
    pub options: Vec<OptSpec>,
}

const fn opt(name: &'static str, alias: Option<&'static str>, ty: OptType, describe: &'static str) -> OptSpec {
    OptSpec {
        name,
        alias,
        ty,
        describe,
    }
}

/// The command table of `createParserConfig`.
pub fn commands() -> Vec<CommandSpec> {
    use OptType::*;
    vec![
        CommandSpec {
            name: "open",
            aliases: &[],
            usage: "open [directory]",
            description: "open a shell in a directory",
            positionals: &[("directory", String, false)],
            variadic: false,
            options: vec![opt("directory", None, String, "")],
        },
        CommandSpec {
            name: "run",
            aliases: &["/k"],
            usage: "run [command...]",
            description: "run a command in the terminal",
            positionals: &[("command", Array, false)],
            variadic: true,
            options: vec![opt("command", None, Array, "")],
        },
        CommandSpec {
            name: "profile",
            aliases: &[],
            usage: "profile [profileName]",
            description: "open a tab with specified profile",
            positionals: &[("profileName", String, false)],
            variadic: false,
            options: vec![opt("profileName", None, String, "")],
        },
        CommandSpec {
            name: "paste",
            aliases: &[],
            usage: "paste [text]",
            description: "paste stdin into the active tab",
            positionals: &[("text", String, false)],
            variadic: false,
            options: vec![
                opt("escape", Some("e"), Boolean, "Perform shell escaping"),
                opt("text", None, String, ""),
            ],
        },
        CommandSpec {
            name: "recent",
            aliases: &[],
            usage: "recent [index]",
            description: "open a tab with a recent profile",
            positionals: &[("index", Number, false)],
            variadic: false,
            options: vec![opt("profileNumber", None, Number, "")],
        },
        CommandSpec {
            name: "quickConnect",
            aliases: &[],
            usage: "quickConnect <providerId> <query>",
            description: "open a tab for specified quick connect provider",
            positionals: &[("providerId", String, true), ("query", String, true)],
            variadic: false,
            options: vec![
                opt("providerId", None, String, "The name of a quick connect profile provider"),
                opt("query", None, String, "The quick connect query string"),
            ],
        },
        CommandSpec {
            name: TOGGLE_WINDOW,
            aliases: &[],
            usage: TOGGLE_WINDOW,
            description: "show or hide the Tabby windows, like the global hotkey",
            positionals: &[],
            variadic: false,
            options: vec![],
        },
    ]
}

/// Global options.
pub fn global_options() -> Vec<OptSpec> {
    vec![
        opt("debug", Some("d"), OptType::Boolean, "Show DevTools on start"),
        opt("hidden", None, OptType::Boolean, "Start minimized"),
    ]
}

/// What the caller should do besides handing `argv` to the frontend.
#[derive(Debug, Clone, PartialEq)]
pub enum Parsed {
    Argv(Value),
    /// `--help`: print this and exit.
    Help(String),
    /// `--version`: print the version and exit.
    Version,
}

fn camel(s: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for c in s.chars() {
        if c == '-' {
            upper = true;
        } else if upper {
            out.extend(c.to_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

fn coerce(ty: OptType, raw: &str) -> Value {
    match ty {
        OptType::String => Value::String(raw.to_string()),
        OptType::Number => raw
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(|n| {
                if n.as_f64().is_some_and(|f| f.fract() == 0.0 && f.abs() < 9e15) {
                    Value::from(n.as_f64().unwrap() as i64)
                } else {
                    Value::Number(n)
                }
            })
            .unwrap_or(Value::Null),
        OptType::Boolean => Value::Bool(!matches!(raw, "false" | "0" | "no")),
        OptType::Array => Value::Array(vec![Value::String(raw.to_string())]),
    }
}

/// `--version` and `--help`, listed after [`global_options`] in the help text.
const BUILTIN_OPTIONS: [(&str, &str); 2] =
    [("version", "Show version number"), ("help", "Show help")];

/// The descriptions [`help_text`] translates: keys in `locales/en-US.yml`.
pub fn translatable_texts() -> Vec<&'static str> {
    commands()
        .into_iter()
        .map(|c| c.description)
        .chain(global_options().into_iter().map(|o| o.describe))
        .chain(BUILTIN_OPTIONS.iter().map(|(_, describe)| *describe))
        .collect()
}

/// Help text in the spirit of yargs' output, in the current language ([`crate::i18n`]).
pub fn help_text(version: &str) -> String {
    let mut s = format!("tabby [command] [arguments]\n\n{}\n", t!("Commands:"));
    for c in commands() {
        let alias = if c.aliases.is_empty() {
            String::new()
        } else {
            format!(
                "  {}",
                t!("[aliases: %{aliases}]", aliases = c.aliases.join(", "))
            )
        };
        s.push_str(&format!(
            "  tabby {:<34} {}{alias}\n",
            c.usage,
            t!(c.description)
        ));
    }
    s.push_str(&format!("\n{}\n", t!("Options:")));
    let options = global_options()
        .into_iter()
        .map(|o| (o.alias, o.name, o.describe))
        .chain(
            BUILTIN_OPTIONS
                .iter()
                .map(|(name, describe)| (None, *name, *describe)),
        );
    for (alias, name, describe) in options {
        let flag = match alias {
            Some(a) => format!("-{a}, --{name}"),
            None => format!("    --{name}"),
        };
        s.push_str(&format!("  {flag:<16} {:<32} [boolean]\n", t!(describe)));
    }
    s.push_str(&format!("\nTabby {version}\n"));
    s
}

/// Parse a full argv (including the executable at index 0), like `parseArgs` in `cli.ts`.
pub fn parse_args(argv: &[String], cwd: &str, version: &str) -> Parsed {
    // `electron .` in development passes an extra script argument; a Tauri binary doesn't.
    let args: &[String] = if argv.is_empty() { argv } else { &argv[1..] };
    parse(args, cwd, version)
}

/// Like [`parse_args`], but a `tabby://` URL anywhere in argv wins (a URL handler launch, or a
/// second instance started by `xdg-open` / the Windows protocol handler). An unknown URL gives
/// an empty argv.
pub fn parse_args_or_url(argv: &[String], cwd: &str, version: &str) -> Parsed {
    let skip = usize::from(!argv.is_empty());
    match argv.iter().skip(skip).find(|a| crate::url_handler::is_tabby_url(a)) {
        Some(url) => Parsed::Argv(crate::url_handler::parse_tabby_url(url).unwrap_or_else(empty_argv)),
        None => parse_args(argv, cwd, version),
    }
}

/// Parse arguments (without the executable).
pub fn parse(args: &[String], cwd: &str, version: &str) -> Parsed {
    parse_with(args, cwd, version, &|p| p.is_dir())
}

/// [`parse`] with the directory check injected, for testing.
fn parse_with(args: &[String], cwd: &str, version: &str, is_dir: &dyn Fn(&Path) -> bool) -> Parsed {
    let cmds = commands();
    let globals = global_options();
    let mut out = Map::new();
    let mut positional: Vec<String> = vec![];
    let mut rest_after_dashdash = false;

    // Find the command first so its options are known.
    let command = args
        .iter()
        .find(|a| !a.starts_with('-') || a.as_str() == "-")
        .and_then(|first| cmds.iter().find(|c| c.name == first || c.aliases.contains(&first.as_str())))
        .cloned();
    let mut known: Vec<OptSpec> = globals.clone();
    if let Some(c) = &command {
        known.extend(c.options.iter().cloned());
    }
    let lookup = |name: &str| -> Option<OptSpec> {
        known
            .iter()
            .find(|o| o.name == name || o.alias == Some(name) || camel(name) == o.name)
            .cloned()
    };

    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        i += 1;
        if rest_after_dashdash {
            positional.push(a.clone());
            continue;
        }
        if a == "--" {
            rest_after_dashdash = true;
            continue;
        }
        if a == "--help" {
            return Parsed::Help(help_text(version));
        }
        if a == "--version" {
            return Parsed::Version;
        }
        if let Some(body) = a.strip_prefix("--").filter(|b| !b.is_empty()) {
            let (name, inline) = match body.split_once('=') {
                Some((n, v)) => (n.to_string(), Some(v.to_string())),
                None => (body.to_string(), None),
            };
            if let Some(negated) = name.strip_prefix("no-").filter(|_| inline.is_none()) {
                if let Some(spec) = lookup(negated).filter(|s| s.ty == OptType::Boolean) {
                    set_opt(&mut out, &spec, Value::Bool(false));
                    continue;
                }
            }
            let spec = lookup(&name);
            let ty = spec.as_ref().map(|s| s.ty).unwrap_or(OptType::String);
            let value = match (inline, ty) {
                (Some(v), t) => coerce(t, &v),
                (None, OptType::Boolean) => Value::Bool(true),
                (None, t) => match args.get(i).filter(|n| !n.starts_with('-')) {
                    Some(n) => {
                        i += 1;
                        coerce(t, n)
                    }
                    None if spec.is_none() => Value::Bool(true),
                    None => Value::String(String::new()),
                },
            };
            match spec {
                Some(s) => set_opt(&mut out, &s, value),
                None => {
                    out.insert(camel(&name), value.clone());
                    if camel(&name) != name {
                        out.insert(name, value);
                    }
                }
            }
            continue;
        }
        if let Some(flags) = a.strip_prefix('-').filter(|f| !f.is_empty() && !f.starts_with('-')) {
            // Short flags, possibly grouped (`-de`).
            for (n, ch) in flags.chars().enumerate() {
                let name = ch.to_string();
                match lookup(&name) {
                    Some(spec) if spec.ty == OptType::Boolean => set_opt(&mut out, &spec, Value::Bool(true)),
                    Some(spec) => {
                        let rest = &flags[n + ch.len_utf8()..];
                        let value = if !rest.is_empty() {
                            coerce(spec.ty, rest)
                        } else if let Some(next) = args.get(i).filter(|x| !x.starts_with('-')) {
                            i += 1;
                            coerce(spec.ty, next)
                        } else {
                            Value::String(String::new())
                        };
                        set_opt(&mut out, &spec, value);
                        break;
                    }
                    None => {
                        out.insert(name, Value::Bool(true));
                    }
                }
            }
            continue;
        }
        positional.push(a.clone());
    }

    let mut underscore: Vec<Value> = vec![];
    match &command {
        Some(cmd) => {
            // `_[0]` is the command; `/k` is normalised to `run` so the `run` handler sees it.
            let pos = positional.iter().position(|p| p == cmd.name || cmd.aliases.contains(&p.as_str()));
            let mut rest: Vec<String> = positional.clone();
            if let Some(p) = pos {
                rest.remove(p);
            }
            underscore.push(Value::String(cmd.name.to_string()));
            let mut rest = rest.into_iter();
            for (idx, (name, ty, _required)) in cmd.positionals.iter().enumerate() {
                let is_last = idx + 1 == cmd.positionals.len();
                if is_last && cmd.variadic {
                    let all: Vec<Value> = rest.by_ref().map(Value::String).collect();
                    out.insert((*name).to_string(), Value::Array(all));
                } else if let Some(v) = rest.next() {
                    out.insert((*name).to_string(), coerce(*ty, &v));
                }
            }
            underscore.extend(rest.map(Value::String));
            if cmd.name == "open" && !out.contains_key("directory") {
                out.insert("directory".into(), Value::String(cwd.to_string()));
            }
            // `recent [index]` declares `profileNumber`, which the handler reads; accept the
            // positional for it too.
            if cmd.name == "recent" && !out.contains_key("profileNumber") {
                if let Some(index) = out.get("index").cloned() {
                    out.insert("profileNumber".into(), index);
                }
            }
        }
        // `tabby .`, `tabby ~/src`: a desktop's "open in terminal" or a shell alias passes a bare
        // directory, which yargs left as an unknown command.
        None if positional.len() == 1 && is_dir(&Path::new(cwd).join(&positional[0])) => {
            underscore.push(Value::String("open".into()));
            out.insert("directory".into(), Value::String(positional.remove(0)));
        }
        None => underscore.extend(positional.into_iter().map(Value::String)),
    }
    out.insert("_".into(), Value::Array(underscore));
    out.insert("$0".into(), Value::String("tabby".into()));
    Parsed::Argv(Value::Object(out))
}

fn set_opt(out: &mut Map<String, Value>, spec: &OptSpec, value: Value) {
    let value = match (spec.ty, out.get(spec.name)) {
        (OptType::Array, Some(Value::Array(prev))) => {
            let mut v = prev.clone();
            if let Value::Array(new) = value {
                v.extend(new);
            }
            Value::Array(v)
        }
        _ => value,
    };
    out.insert(spec.name.to_string(), value.clone());
    if let Some(alias) = spec.alias {
        out.insert(alias.to_string(), value);
    }
}

/// Convenience accessors.
pub fn flag(argv: &Value, name: &str) -> bool {
    argv.get(name).and_then(Value::as_bool).unwrap_or(false)
}

/// The command an argv runs (`_[0]`).
pub fn command(argv: &Value) -> Option<&str> {
    argv.get("_")?.get(0)?.as_str()
}

/// An empty argv (no command).
pub fn empty_argv() -> Value {
    json!({ "_": [], "$0": "tabby" })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(args: &[&str]) -> Value {
        let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        match parse(&args, "/home/me", "1.0.0") {
            Parsed::Argv(v) => v,
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn no_args() {
        assert_eq!(p(&[]), json!({"_": [], "$0": "tabby"}));
    }

    #[test]
    fn open_defaults_to_cwd() {
        assert_eq!(p(&["open"])["directory"], "/home/me");
        assert_eq!(p(&["open"])["_"], json!(["open"]));
        assert_eq!(p(&["open", "/tmp"])["directory"], "/tmp");
    }

    #[test]
    fn run_collects_the_command() {
        let v = p(&["run", "ls", "-la"]);
        // yargs would treat `-la` as flags; Tabby users pass the command after `run`, so keep
        // everything after the command name.
        assert_eq!(v["_"], json!(["run"]));
        assert_eq!(v["command"], json!(["ls"]));
        let v = p(&["run", "--", "ls", "-la"]);
        assert_eq!(v["command"], json!(["ls", "-la"]));
        let v = p(&["/k", "echo", "hi"]);
        assert_eq!(v["_"], json!(["run"]));
        assert_eq!(v["command"], json!(["echo", "hi"]));
    }

    #[test]
    fn paste_with_escape() {
        let v = p(&["paste", "hello world", "-e"]);
        assert_eq!(v["text"], "hello world");
        assert_eq!(v["escape"], true);
        assert_eq!(v["e"], true);
        let v = p(&["paste", "--escape", "x"]);
        assert_eq!(v["escape"], true);
        assert_eq!(v["text"], "x");
    }

    #[test]
    fn profile_recent_quick_connect() {
        assert_eq!(p(&["profile", "My SSH"])["profileName"], "My SSH");
        let v = p(&["recent", "2"]);
        assert_eq!(v["index"], 2);
        assert_eq!(v["profileNumber"], 2);
        let v = p(&["quickConnect", "ssh", "user@host"]);
        assert_eq!(v["providerId"], "ssh");
        assert_eq!(v["query"], "user@host");
    }

    #[test]
    fn global_flags() {
        let v = p(&["--hidden", "-d"]);
        assert_eq!(v["hidden"], true);
        assert_eq!(v["debug"], true);
        assert_eq!(v["d"], true);
        assert_eq!(v["_"], json!([]));
        let v = p(&["open", "--debug"]);
        assert_eq!(v["debug"], true);
        assert_eq!(v["directory"], "/home/me");
    }

    #[test]
    fn unknown_args_are_positionals_and_options() {
        let v = p(&["/some/path"]);
        assert_eq!(v["_"], json!(["/some/path"]));
        let v = p(&["--some-flag=1", "--other"]);
        assert_eq!(v["someFlag"], "1");
        assert_eq!(v["some-flag"], "1");
        assert_eq!(v["other"], true);
    }

    #[test]
    fn bare_directory_opens_it() {
        let parse_in = |args: &[&str], dirs: &'static [&'static str]| {
            let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
            let is_dir = |p: &Path| dirs.iter().any(|d| p == Path::new(d));
            match parse_with(&args, "/home/me", "1", &is_dir) {
                Parsed::Argv(v) => v,
                other => panic!("unexpected {other:?}"),
            }
        };
        let v = parse_in(&["."], &["/home/me/."]);
        assert_eq!(v["_"], json!(["open"]));
        assert_eq!(v["directory"], ".");
        let v = parse_in(&["--hidden", "/srv"], &["/srv"]);
        assert_eq!(v["_"], json!(["open"]));
        assert_eq!(v["directory"], "/srv");
        assert_eq!(v["hidden"], true);
        // A file, a missing path or a second argument stay positionals.
        assert_eq!(parse_in(&["script.sh"], &[])["_"], json!(["script.sh"]));
        assert_eq!(parse_in(&["/srv", "x"], &["/srv"])["_"], json!(["/srv", "x"]));
        // A directory named like a command is still the command.
        assert_eq!(parse_in(&["profile"], &["/home/me/profile"])["_"], json!(["profile"]));
    }

    #[test]
    fn toggle_window() {
        let v = p(&["toggle-window"]);
        assert_eq!(command(&v), Some(TOGGLE_WINDOW));
        assert_eq!(command(&p(&[])), None);
    }

    #[test]
    fn help_and_version() {
        let args = vec!["--help".to_string()];
        assert!(matches!(parse(&args, "/", "1"), Parsed::Help(h) if h.contains("quickConnect <providerId> <query>")));
        // The tests leave the locale at rust-i18n's default, which falls back to en-US.
        let help = help_text("1");
        assert!(help.contains("Commands:\n"));
        assert!(help.contains("run a command in the terminal  [aliases: /k]"));
        assert!(help.contains("      --help       Show help"), "{help}");
        let args = vec!["--version".to_string()];
        assert_eq!(parse(&args, "/", "1"), Parsed::Version);
    }

    #[test]
    fn urls_win_over_arguments() {
        let args: Vec<String> = ["/usr/bin/tabby", "tabby://profile?profileName=Prod"].iter().map(|s| s.to_string()).collect();
        match parse_args_or_url(&args, "/", "1") {
            Parsed::Argv(v) => {
                assert_eq!(v["_"], json!(["profile"]));
                assert_eq!(v["profileName"], "Prod");
            }
            other => panic!("unexpected {other:?}"),
        }
        let args: Vec<String> = ["/usr/bin/tabby", "tabby://nope"].iter().map(|s| s.to_string()).collect();
        assert_eq!(parse_args_or_url(&args, "/", "1"), Parsed::Argv(empty_argv()));
        // The executable itself is never taken for a URL.
        let args = vec!["tabby://run".to_string()];
        assert_eq!(parse_args_or_url(&args, "/", "1"), Parsed::Argv(empty_argv()));
    }

    #[test]
    fn parse_args_skips_executable() {
        let args = vec!["/usr/bin/tabby".to_string(), "profile".to_string(), "x".to_string()];
        match parse_args(&args, "/", "1") {
            Parsed::Argv(v) => assert_eq!(v["profileName"], "x"),
            _ => panic!(),
        }
    }
}
