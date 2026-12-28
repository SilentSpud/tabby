//! Installed font families (replaces `fontmanager-redux` and `fc-list :spacing=mono`).

use font_kit::source::SystemSource;
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use tabby_stream::{Error, Result};

/// An installed font family.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFamily {
    pub family: String,
    pub monospace: bool,
}

/// All font families with a monospace flag, monospace first, each group sorted
/// case-insensitively. Loading every family is slow-ish, so the result is cached.
pub fn list_detailed() -> Result<Vec<FontFamily>> {
    static CACHE: OnceLock<Vec<FontFamily>> = OnceLock::new();
    if let Some(c) = CACHE.get() {
        return Ok(c.clone());
    }
    let list = scan()?;
    Ok(CACHE.get_or_init(|| list).clone())
}

/// Family names, monospace first.
pub fn list() -> Result<Vec<String>> {
    Ok(list_detailed()?.into_iter().map(|f| f.family).collect())
}

fn scan() -> Result<Vec<FontFamily>> {
    let source = SystemSource::new();
    let families = source
        .all_families()
        .map_err(|e| Error::other(format!("could not list fonts: {e}")))?;
    let mut seen = BTreeMap::new();
    for family in families {
        let name = family.trim().to_string();
        if name.is_empty() || name.starts_with('.') || seen.contains_key(&name.to_lowercase()) {
            continue;
        }
        let monospace = source
            .select_family_by_name(&name)
            .ok()
            .and_then(|h| h.fonts().first().and_then(|f| f.load().ok()))
            .is_some_and(|font| font.is_monospace());
        seen.insert(name.to_lowercase(), FontFamily { family: name, monospace });
    }
    Ok(order(seen.into_values().collect()))
}

/// Monospace first, then alphabetical (case-insensitive) within each group.
pub fn order(mut fonts: Vec<FontFamily>) -> Vec<FontFamily> {
    fonts.sort_by(|a, b| {
        b.monospace
            .cmp(&a.monospace)
            .then_with(|| a.family.to_lowercase().cmp(&b.family.to_lowercase()))
    });
    fonts
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(name: &str, mono: bool) -> FontFamily {
        FontFamily {
            family: name.into(),
            monospace: mono,
        }
    }

    #[test]
    fn orders_monospace_first() {
        let ordered = order(vec![f("b", false), f("Mono Z", true), f("a", false), f("mono a", true)]);
        let names: Vec<_> = ordered.iter().map(|f| f.family.as_str()).collect();
        assert_eq!(names, ["mono a", "Mono Z", "a", "b"]);
    }

    #[test]
    fn lists_system_fonts() {
        let fonts = list_detailed().unwrap();
        // CI containers may have no fonts at all; when they do, monospace ones come first.
        if let Some(first_proportional) = fonts.iter().position(|f| !f.monospace) {
            assert!(fonts[first_proportional..].iter().all(|f| !f.monospace));
        }
    }
}
