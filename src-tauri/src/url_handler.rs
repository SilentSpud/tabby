//! `tabby://` URLs, port of `app/lib/urlHandler.ts`: `tabby://<command>?<option>=<value>&...`
//! becomes the same `argv` object the command line produces. Values are typed by the
//! command's option table; array options (`run?command=...`) are split like a shell would,
//! keeping only plain words (operators, globs and variables are dropped as `shell-quote` did).

use crate::cli::{commands, OptType};
use serde_json::{Map, Value};

/// Set on every argv parsed from a URL: a web page can open one, so the frontend confirms
/// before acting on it.
pub const FROM_URL: &str = "fromUrl";

/// Whether an argument is a `tabby://` link, in any letter case.
pub fn is_tabby_url(arg: &str) -> bool {
    arg.len() >= 8 && arg[..8].eq_ignore_ascii_case("tabby://")
}

/// Parse a `tabby://` URL into an argv object; `None` if it isn't one or the command is
/// unknown.
pub fn parse_tabby_url(raw: &str) -> Option<Value> {
    if !is_tabby_url(raw) {
        return None;
    }
    let url = match url::Url::parse(raw) {
        Ok(u) => u,
        Err(e) => {
            log::error!("Failed to parse tabby:// URL: {e}");
            return None;
        }
    };
    // The host may have been lowercased (xdg-open); match case-insensitively.
    let command = match url.host_str().filter(|h| !h.is_empty()) {
        Some(h) => h.to_string(),
        None => url.path().trim_start_matches('/').to_string(),
    };
    let command = command.trim_end_matches('/');
    let Some(spec) = commands()
        .into_iter()
        .find(|c| c.name.eq_ignore_ascii_case(command))
    else {
        log::error!("Unknown command in tabby:// URL: {command}");
        return None;
    };
    let mut argv = Map::new();
    argv.insert("_".into(), Value::Array(vec![Value::String(spec.name.into())]));
    for (key, value) in url.query_pairs() {
        let ty = spec
            .options
            .iter()
            .find(|o| o.name == key)
            .map(|o| o.ty);
        let parsed = match ty {
            Some(OptType::Boolean) => Value::Bool(value == "true" || value.is_empty()),
            Some(OptType::Number) => parse_int(&value),
            Some(OptType::Array) => Value::Array(
                shell_words(&value)
                    .into_iter()
                    .map(Value::String)
                    .collect(),
            ),
            Some(OptType::String) | None => Value::String(value.to_string()),
        };
        argv.insert(key.to_string(), parsed);
    }
    // After the query, so a link can't clear it: the frontend asks before acting on a link.
    argv.insert(FROM_URL.into(), Value::Bool(true));
    // Not the URL itself: `paste?text=` and `run?command=` carry text the log file shouldn't keep.
    log::info!("URL Handler - parsed a tabby://{} URL", spec.name);
    Some(Value::Object(argv))
}

/// JavaScript `parseInt(value, 10)`: leading whitespace, optional sign, leading digits; `NaN`
/// (here `null`) if none.
fn parse_int(s: &str) -> Value {
    let t = s.trim_start();
    let (sign, digits) = match t.strip_prefix('-') {
        Some(rest) => (-1i64, rest),
        None => (1, t.strip_prefix('+').unwrap_or(t)),
    };
    let n: String = digits.chars().take_while(|c| c.is_ascii_digit()).collect();
    n.parse::<i64>()
        .map(|n| Value::from(sign * n))
        .unwrap_or(Value::Null)
}

/// A lenient shell-word splitter in the spirit of `shell-quote`'s `parse`, keeping only
/// string words: quotes and backslash escapes are honoured, `$VAR` / `${VAR}` outside single
/// quotes expand to nothing, and operators (`| & ; < > ( )`) and `#` comments are dropped.
pub fn shell_words(s: &str) -> Vec<String> {
    let mut words = vec![];
    let mut cur = String::new();
    let mut has_word = false;
    let mut chars = s.chars().peekable();
    let skip_var = |chars: &mut std::iter::Peekable<std::str::Chars>| {
        if chars.peek() == Some(&'{') {
            for c in chars.by_ref() {
                if c == '}' {
                    break;
                }
            }
        } else {
            while chars.peek().is_some_and(|c| c.is_alphanumeric() || *c == '_') {
                chars.next();
            }
        }
    };
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                has_word = true;
                for c in chars.by_ref() {
                    if c == '\'' {
                        break;
                    }
                    cur.push(c);
                }
            }
            '"' => {
                has_word = true;
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => {
                            if let Some(n) = chars.next() {
                                if !matches!(n, '"' | '\\' | '$' | '`') {
                                    cur.push('\\');
                                }
                                cur.push(n);
                            }
                        }
                        '$' if chars.peek().is_some_and(|c| c.is_alphanumeric() || *c == '_' || *c == '{') => {
                            skip_var(&mut chars)
                        }
                        c => cur.push(c),
                    }
                }
            }
            '\\' => {
                has_word = true;
                if let Some(n) = chars.next() {
                    cur.push(n);
                }
            }
            '$' if chars.peek().is_some_and(|c| c.is_alphanumeric() || *c == '_' || *c == '{') => {
                has_word = true;
                skip_var(&mut chars);
            }
            '#' if !has_word => break,
            c if c.is_whitespace() || "|&;<>()".contains(c) => {
                if has_word {
                    words.push(std::mem::take(&mut cur));
                    has_word = false;
                }
            }
            c => {
                has_word = true;
                cur.push(c);
            }
        }
    }
    if has_word {
        words.push(cur);
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recognises_urls() {
        assert!(is_tabby_url("TABBY://open"));
        assert!(!is_tabby_url("https://example.org"));
        assert_eq!(parse_tabby_url("https://x"), None);
    }

    #[test]
    fn typed_options() {
        assert_eq!(
            parse_tabby_url("tabby://open?directory=/tmp/a%20b").unwrap(),
            json!({"_": ["open"], "directory": "/tmp/a b", "fromUrl": true})
        );
        assert_eq!(
            parse_tabby_url("tabby://paste?text=hi&escape").unwrap(),
            json!({"_": ["paste"], "text": "hi", "escape": true, "fromUrl": true})
        );
        assert_eq!(
            parse_tabby_url("tabby://paste?escape=false").unwrap()["escape"],
            false
        );
        assert_eq!(
            parse_tabby_url("tabby://recent?profileNumber=3x").unwrap()["profileNumber"],
            3
        );
        assert_eq!(
            parse_tabby_url("tabby://run?command=ls%20-la%20%22my%20dir%22").unwrap()["command"],
            json!(["ls", "-la", "my dir"])
        );
    }

    #[test]
    fn command_matching_is_case_insensitive_and_canonical() {
        let v = parse_tabby_url("tabby://quickconnect?providerId=ssh&query=u@h").unwrap();
        assert_eq!(v["_"], json!(["quickConnect"]));
        assert_eq!(v["query"], "u@h");
        // Command in the path instead of the host.
        let v = parse_tabby_url("tabby:///profile?profileName=x").unwrap();
        assert_eq!(v["_"], json!(["profile"]));
        assert_eq!(parse_tabby_url("tabby://evil?x=1"), None);
    }

    #[test]
    fn marks_urls_and_the_link_cannot_unmark() {
        // Every command a link can run is confirmed on fromUrl (LinkConfirmationService)
        for url in [
            "tabby://open?directory=/x",
            "tabby://run?command=ls",
            "tabby://profile?profileName=A",
            "tabby://recent?profileNumber=0",
            "tabby://paste?text=x",
            "tabby://quickConnect?providerId=ssh&query=h",
        ] {
            assert_eq!(parse_tabby_url(url).unwrap()["fromUrl"], true, "{url}");
        }
        assert_eq!(parse_tabby_url("tabby://open?directory=/x").unwrap()["fromUrl"], true);
        assert_eq!(parse_tabby_url("tabby://open?fromUrl=false").unwrap()["fromUrl"], true);
        assert_eq!(parse_tabby_url("tabby://open?fromUrl").unwrap()["fromUrl"], true);
    }

    #[test]
    fn shell_words_like_shell_quote() {
        assert_eq!(shell_words("a 'b c' \"d e\" f\\ g"), ["a", "b c", "d e", "f g"]);
        assert_eq!(shell_words("echo hi | rm -rf / ; x"), ["echo", "hi", "rm", "-rf", "/", "x"]);
        assert_eq!(shell_words("echo $HOME ${X} '$Y'"), ["echo", "", "", "$Y"]);
        assert_eq!(shell_words("# comment"), Vec::<String>::new());
    }
}
