//! Native UI text: startup errors, the macOS application menu, the tray menu, docking screen
//! names and `tabby --help`. Translated with `rust-i18n` from `src-tauri/locales/<lang>.yml`
//! (loaded by `i18n!` in `lib.rs`); keys are the English text, like `locale/*.json` for the
//! frontend. See `docs/TRANSLATING.md`.
//!
//! The language follows the frontend's choice (`LocaleService.refresh()`): the `language`
//! config setting, else the first system language Tabby has, else en-US. [`apply`] sets it at
//! startup (from the system before the config is read, then from the config) and again after
//! every config change; it returns `true` when the language changed so that already built
//! menus can be rebuilt.

/// The languages Tabby ships, the same codes as `ALL_LANGUAGES` in `plugins/tabby-core/src/ui/i18n.ts`
/// and `locale/*.json`.
pub const LANGUAGES: &[&str] = &[
    "af-ZA", "id-ID", "cs-CZ", "da-DK", "de-DE", "en-GB", "en-US", "es-ES", "fr-FR", "hr-HR",
    "it-IT", "pl-PL", "pt-PT", "pt-BR", "sv-SE", "tr-TR", "bg-BG", "ru-RU", "sr-SP", "uk-UA",
    "ja-JP", "ko-KR", "zh-CN", "zh-TW",
];

/// Source language and last resort.
pub const DEFAULT_LANGUAGE: &str = "en-US";

/// Which of [`LANGUAGES`] a language tag means: `de-DE`, `de_DE.UTF-8`, `zh-Hant-TW` or a bare
/// `de` (the region Tabby has for it). `None` for languages Tabby doesn't have, and `C`/`POSIX`.
pub fn match_language(tag: &str) -> Option<&'static str> {
    // POSIX locales: `language_TERRITORY.codeset@modifier`
    let tag = tag
        .split(['.', '@'])
        .next()
        .unwrap_or_default()
        .replace('_', "-");
    let parts: Vec<&str> = tag.split('-').filter(|p| !p.is_empty()).collect();
    let language = parts.first()?.to_ascii_lowercase();
    if let Some(exact) = LANGUAGES
        .iter()
        .find(|code| code.eq_ignore_ascii_case(&tag))
    {
        return Some(exact);
    }
    let has = |subtag: &str| parts.iter().skip(1).any(|p| p.eq_ignore_ascii_case(subtag));
    let preferred = match language.as_str() {
        "zh" if has("Hant") || has("TW") || has("HK") || has("MO") => "zh-TW",
        "zh" => "zh-CN",
        "pt" if has("PT") => "pt-PT",
        // Apple's and Android's bare `pt` is Brazilian Portuguese
        "pt" => "pt-BR",
        "en" if has("GB") => "en-GB",
        "en" => "en-US",
        // `sr-SP` is what the frontend calls Serbian (Cyrillic)
        "sr" => "sr-SP",
        _ => "",
    };
    if !preferred.is_empty() {
        return Some(preferred);
    }
    LANGUAGES
        .iter()
        .find(|code| code.split('-').next().is_some_and(|l| l == language))
        .copied()
}

/// The language for a `language` config value and the system's preferred languages, in order.
pub fn resolve<I, S>(configured: Option<&str>, system: I) -> &'static str
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    configured
        .filter(|c| !c.is_empty())
        .and_then(match_language)
        .or_else(|| {
            system
                .into_iter()
                .find_map(|tag| match_language(tag.as_ref()))
        })
        .unwrap_or(DEFAULT_LANGUAGE)
}

/// Switch the native UI to the `language` config value (`None`: follow the system). Returns
/// `true` if the language changed.
pub fn apply(configured: Option<&str>) -> bool {
    let language = resolve(configured, sys_locale::get_locales());
    if &*rust_i18n::locale() == language {
        return false;
    }
    log::debug!("native UI language: {language}");
    rust_i18n::set_locale(language);
    true
}

/// [`apply`] for a parsed config (`ConfigState::snapshot()` or an `on_change` value).
pub fn apply_config(config: &serde_json::Value) -> bool {
    apply(config.get("language").and_then(|v| v.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_i18n::t;
    use std::collections::BTreeMap;

    #[test]
    fn matches_tags_to_languages() {
        for (tag, expected) in [
            ("de-DE", Some("de-DE")),
            ("de_DE.UTF-8", Some("de-DE")),
            ("de_AT.UTF-8@euro", Some("de-DE")),
            ("DE", Some("de-DE")),
            ("en", Some("en-US")),
            ("en-AU", Some("en-US")),
            ("en_GB", Some("en-GB")),
            ("pt", Some("pt-BR")),
            ("pt-PT", Some("pt-PT")),
            ("zh-Hans-CN", Some("zh-CN")),
            ("zh-Hant", Some("zh-TW")),
            ("zh_HK", Some("zh-TW")),
            ("zh", Some("zh-CN")),
            ("sr-Cyrl-RS", Some("sr-SP")),
            ("ja", Some("ja-JP")),
            ("nl-NL", None),
            ("C", None),
            ("POSIX", None),
            ("", None),
        ] {
            assert_eq!(match_language(tag), expected, "{tag}");
        }
        for code in LANGUAGES {
            assert_eq!(match_language(code), Some(*code));
        }
    }

    #[test]
    fn config_wins_then_system_then_english() {
        assert_eq!(resolve(Some("fr-FR"), ["de-DE"]), "fr-FR");
        assert_eq!(resolve(None, ["nl-NL", "de-DE"]), "de-DE");
        assert_eq!(resolve(Some(""), ["ko-KR"]), "ko-KR");
        assert_eq!(resolve(Some("xx-XX"), ["ru_RU.UTF-8"]), "ru-RU");
        assert_eq!(resolve(None, Vec::<String>::new()), "en-US");
        assert_eq!(resolve(None, ["C"]), "en-US");
    }

    fn locale_file(lang: &str) -> BTreeMap<String, serde_yaml_ng::Value> {
        let path = format!("{}/locales/{lang}.yml", env!("CARGO_MANIFEST_DIR"));
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        let mut map: BTreeMap<String, serde_yaml_ng::Value> =
            serde_yaml_ng::from_str(&text).unwrap_or_else(|e| panic!("{path}: {e}"));
        map.remove("_version");
        map
    }

    /// Placeholders (`%{name}`) of a message.
    fn placeholders(s: &str) -> Vec<&str> {
        let mut out: Vec<&str> = s
            .split("%{")
            .skip(1)
            .filter_map(|rest| rest.split_once('}').map(|(name, _)| name))
            .collect();
        out.sort_unstable();
        out
    }

    #[test]
    fn locale_files_are_consistent() {
        let english = locale_file(DEFAULT_LANGUAGE);
        for (key, value) in &english {
            assert_eq!(
                value.as_str(),
                Some(key.as_str()),
                "en-US.yml: {key} must map to itself"
            );
        }
        let available = crate::_rust_i18n_available_locales();
        for lang in LANGUAGES {
            assert!(available.iter().any(|l| l == lang), "{lang} is not loaded");
            for (key, value) in locale_file(lang) {
                assert!(
                    english.contains_key(&key),
                    "{lang}.yml: {key:?} is not in en-US.yml"
                );
                let text = value
                    .as_str()
                    .unwrap_or_else(|| panic!("{lang}.yml: {key:?} is not a string"));
                assert!(
                    !text.trim().is_empty(),
                    "{lang}.yml: {key:?} is empty; comment it out instead"
                );
                assert_eq!(
                    placeholders(text),
                    placeholders(&key),
                    "{lang}.yml: {key:?} placeholders"
                );
            }
        }
    }

    /// Every literal key passed to `t!` in the crate's sources must be in en-US.yml, or the
    /// lookup would print `<lang>.<key>`.
    #[test]
    fn every_used_key_is_in_the_english_file() {
        let english = locale_file(DEFAULT_LANGUAGE);
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        let mut files = vec![std::path::PathBuf::from(dir)];
        let mut checked = 0;
        while let Some(path) = files.pop() {
            if path.is_dir() {
                files.extend(std::fs::read_dir(&path).unwrap().map(|e| e.unwrap().path()));
                continue;
            }
            if path.extension().is_none_or(|e| e != "rs") {
                continue;
            }
            let source = std::fs::read_to_string(&path).unwrap();
            let mut pieces = source.split("t!(\"");
            let mut before = pieces.next().unwrap_or_default();
            for rest in pieces {
                // Skip `format!("` and the like
                let macro_call = !before.ends_with(|c: char| c.is_alphanumeric() || c == '_');
                before = rest;
                if !macro_call {
                    continue;
                }
                let key = rest.split('"').next().unwrap();
                assert!(
                    english.contains_key(key),
                    "{}: {key:?} is not in en-US.yml",
                    path.display()
                );
                checked += 1;
            }
        }
        assert!(checked > 10, "found only {checked} keys");
        for key in crate::cli::translatable_texts() {
            assert!(
                english.contains_key(key),
                "cli: {key:?} is not in en-US.yml"
            );
        }
    }

    #[test]
    fn translates_and_falls_back() {
        assert_eq!(t!("Quit", locale = "de-DE"), "Beenden");
        // Not translated in de-DE.yml: English
        assert_eq!(t!("Preferences", locale = "de-DE"), "Preferences");
        assert_eq!(
            t!("Display %{number}", locale = "en-US", number = 2),
            "Display 2"
        );
    }
}
