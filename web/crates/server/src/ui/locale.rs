//! The language a page is served in. The server writes it into `<html lang>`, and the page (`webapp/src/page/i18n.ts`)
//! takes its translations by that.
use http::{HeaderMap, header};

/// Set by the language picker; wins over `Accept-Language`.
pub const COOKIE: &str = "tabby-lang";
/// Locale used when the browser asks for none we have.
pub const DEFAULT: &str = "en-US";

/// The desktop app's locale codes; `webapp/src/page/languages.json` has their names. For a bare language tag, the
/// first entry with that language wins.
pub const LANGUAGES: &[&str] = &[
    "af-ZA", "bg-BG", "cs-CZ", "da-DK", "de-DE", "en-US", "en-GB", "es-ES", "fr-FR", "hr-HR", "id-ID", "it-IT",
    "ja-JP", "ko-KR", "pl-PL", "pt-PT", "pt-BR", "ru-RU", "sr-SP", "sv-SE", "tr-TR", "uk-UA", "zh-CN", "zh-TW",
];

/// A supported code, matched exactly but case-insensitively.
pub fn supported(tag: &str) -> Option<&'static str> {
    LANGUAGES.iter().copied().find(|c| c.eq_ignore_ascii_case(tag.trim()))
}

/// The supported locale closest to one BCP 47 tag: exact, then traditional Chinese, then by language.
pub fn best_match(tag: &str) -> Option<&'static str> {
    let tag = tag.trim().replace('_', "-");
    if let Some(c) = supported(&tag) {
        return Some(c);
    }
    let lower = tag.to_ascii_lowercase();
    let lang = lower.split('-').next().unwrap_or_default();
    if lang == "zh" && ["-hant", "-tw", "-hk", "-mo"].iter().any(|s| lower.contains(s)) {
        return Some("zh-TW");
    }
    LANGUAGES.iter().copied().find(|c| c.split('-').next().is_some_and(|l| l.eq_ignore_ascii_case(lang)))
}

/// The cookie if it names a supported locale, else the best `Accept-Language` match by weight, else [`DEFAULT`].
pub fn negotiate(cookie: Option<&str>, accept_language: Option<&str>) -> &'static str {
    if let Some(c) = cookie.and_then(supported) {
        return c;
    }
    let mut ranges: Vec<(f32, &str)> = accept_language
        .unwrap_or_default()
        .split(',')
        .filter_map(|part| {
            let mut it = part.split(';');
            let tag = it.next()?.trim();
            let q = it.find_map(|p| p.trim().strip_prefix("q=")).map_or(Some(1.0), |q| q.trim().parse::<f32>().ok())?;
            (!tag.is_empty() && tag != "*" && q > 0.0).then_some((q, tag))
        })
        .collect();
    // Stable, so equal weights keep the header's order
    ranges.sort_by(|a, b| b.0.total_cmp(&a.0));
    ranges.into_iter().find_map(|(_, tag)| best_match(tag)).unwrap_or(DEFAULT)
}

/// The locale a request's page is served in.
pub fn of_request(headers: &HeaderMap) -> &'static str {
    let get = |name| headers.get(name).and_then(|v| v.to_str().ok());
    let cookie = get(header::COOKIE).and_then(|all| {
        all.split(';').find_map(|kv| kv.trim().split_once('=').filter(|(k, _)| *k == COOKIE).map(|(_, v)| v.trim()))
    });
    negotiate(cookie, get(header::ACCEPT_LANGUAGE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negotiation_prefers_cookie_then_weighted_accept_language() {
        assert_eq!(negotiate(None, None), "en-US");
        assert_eq!(negotiate(Some("de-de"), Some("fr")), "de-DE");
        assert_eq!(negotiate(Some("xx-YY"), Some("fr-CA,fr;q=0.9")), "fr-FR");
        assert_eq!(negotiate(None, Some("en;q=0.5, ja;q=0.8")), "ja-JP");
        assert_eq!(negotiate(None, Some("nl-NL, pt-BR;q=0.9")), "pt-BR");
        assert_eq!(negotiate(None, Some("pt")), "pt-PT");
        assert_eq!(negotiate(None, Some("en")), "en-US");
        assert_eq!(negotiate(None, Some("zh-Hant-TW")), "zh-TW");
        assert_eq!(negotiate(None, Some("zh-HK")), "zh-TW");
        assert_eq!(negotiate(None, Some("zh")), "zh-CN");
        assert_eq!(negotiate(None, Some("sr-Latn-RS")), "sr-SP");
        assert_eq!(negotiate(None, Some("de;q=0, *")), "en-US");
        assert_eq!(negotiate(None, Some("garbage;q=x")), "en-US");
    }

    #[test]
    fn the_page_offers_the_same_languages() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../webapp/src/page/languages.json");
        let names: Vec<(String, String)> = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(names.iter().map(|(code, _)| code.as_str()).collect::<Vec<_>>(), LANGUAGES);
    }
}
