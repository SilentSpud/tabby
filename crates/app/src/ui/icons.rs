//! Glyphs of Symbols Nerd Font 3.5.1 (https://www.nerdfonts.com, MIT; its Font Awesome glyphs: OFL 1.1, CC BY 4.0).
//! `public/fonts/symbols-nerd-font-subset.woff2` holds only these: after adding one, regenerate it from the release's
//! `SymbolsNerdFont-Regular.ttf` with `pyftsubset <ttf> --unicodes=<every codepoint below> --flavor=woff2`.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Icon {
    Gear,
    SignIn,
    SignOut,
    Plus,
    File,
    Save,
    Warning,
    Copy,
    Trash,
    Circle,
    Close,
    Check,
    Heart,
    Gift,
    Key,
    Users,
    Shield,
    Merge,
    Server,
    Box,
    History,
    Back,
    Rotate,
    Plug,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Search,
    Github,
    Gitlab,
    Google,
    Microsoft,
    Openid,
}

impl Icon {
    /// The Nerd Font glyph name (`nf-fa-gear`, as in its cheat sheet) and codepoint.
    pub fn glyph(self) -> (&'static str, char) {
        match self {
            Icon::Gear => ("fa-gear", '\u{f013}'),
            Icon::SignIn => ("fa-right_to_bracket", '\u{f2f6}'),
            Icon::SignOut => ("fa-right_from_bracket", '\u{f2f5}'),
            Icon::Plus => ("fa-plus", '\u{f067}'),
            Icon::File => ("fa-file", '\u{f15b}'),
            Icon::Save => ("fa-floppy_disk", '\u{f0c7}'),
            Icon::Warning => ("fa-triangle_exclamation", '\u{f071}'),
            Icon::Copy => ("fa-copy", '\u{f0c5}'),
            Icon::Trash => ("fa-trash", '\u{f1f8}'),
            Icon::Circle => ("fa-circle", '\u{f111}'),
            Icon::Close => ("fa-xmark", '\u{f00d}'),
            Icon::Check => ("fa-check", '\u{f00c}'),
            Icon::Heart => ("fa-heart", '\u{f004}'),
            Icon::Gift => ("fa-gift", '\u{f06b}'),
            Icon::Key => ("fa-key", '\u{f084}'),
            Icon::Users => ("fa-users", '\u{f0c0}'),
            Icon::Shield => ("fa-shield_halved", '\u{ed25}'),
            Icon::Merge => ("fa-code_merge", '\u{f17f}'),
            Icon::Server => ("fa-server", '\u{f233}'),
            Icon::Box => ("fa-box", '\u{ed75}'),
            Icon::History => ("fa-clock_rotate_left", '\u{f1da}'),
            Icon::Back => ("fa-arrow_left", '\u{f060}'),
            Icon::Rotate => ("fa-rotate", '\u{f2f1}'),
            Icon::Plug => ("fa-plug", '\u{f1e6}'),
            Icon::ChevronDown => ("fa-chevron_down", '\u{f078}'),
            Icon::ChevronLeft => ("fa-chevron_left", '\u{f053}'),
            Icon::ChevronRight => ("fa-chevron_right", '\u{f054}'),
            Icon::Search => ("fa-magnifying_glass", '\u{f002}'),
            Icon::Github => ("fa-github", '\u{f09b}'),
            Icon::Gitlab => ("fa-gitlab", '\u{f296}'),
            Icon::Google => ("fa-google", '\u{f1a0}'),
            Icon::Microsoft => ("fa-microsoft", '\u{ed04}'),
            Icon::Openid => ("fa-openid", '\u{f19b}'),
        }
    }

    /// The login button icon for a provider's `icon` name from the providers list.
    pub fn for_provider(name: &str) -> Icon {
        match name {
            "github" => Icon::Github,
            "gitlab" => Icon::Gitlab,
            "google" => Icon::Google,
            "microsoft" => Icon::Microsoft,
            "openid" => Icon::Openid,
            _ => Icon::Key,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Icon;

    const ALL: [Icon; 33] = [
        Icon::Gear,
        Icon::SignIn,
        Icon::SignOut,
        Icon::Plus,
        Icon::File,
        Icon::Save,
        Icon::Warning,
        Icon::Copy,
        Icon::Trash,
        Icon::Circle,
        Icon::Close,
        Icon::Check,
        Icon::Heart,
        Icon::Gift,
        Icon::Key,
        Icon::Users,
        Icon::Shield,
        Icon::Merge,
        Icon::Server,
        Icon::Box,
        Icon::History,
        Icon::Back,
        Icon::Rotate,
        Icon::Plug,
        Icon::ChevronDown,
        Icon::ChevronLeft,
        Icon::ChevronRight,
        Icon::Search,
        Icon::Github,
        Icon::Gitlab,
        Icon::Google,
        Icon::Microsoft,
        Icon::Openid,
    ];

    #[test]
    fn glyphs_are_distinct_and_in_the_private_use_area() {
        let mut seen = std::collections::HashSet::new();
        for icon in ALL {
            let (name, c) = icon.glyph();
            assert!(('\u{e000}'..='\u{f8ff}').contains(&c), "{name}");
            assert!(seen.insert(c), "{name} repeats a glyph");
        }
    }
}
