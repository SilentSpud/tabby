//! Files the user copied in the system file manager (`clipboard_read_files`).
//!
//! The webview clipboard only offers text, and the clipboard-manager plugin only text and
//! images, so the SFTP panel's "paste local files" reads the file list here: `text/uri-list`
//! on X11 and Wayland, `CF_HDROP` on Windows, `NSFilenames` on macOS (all through arboard).

use std::path::PathBuf;

/// Local paths on the clipboard; empty when it holds anything else or cannot be read.
pub fn read_files() -> Vec<String> {
    let files = arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get().file_list());
    paths_to_strings(files.unwrap_or_default())
}

/// Absolute paths only, each once, in clipboard order.
fn paths_to_strings(paths: Vec<PathBuf>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for path in paths {
        if !path.is_absolute() {
            continue;
        }
        let text = path.to_string_lossy().into_owned();
        if !out.contains(&text) {
            out.push(text);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_absolute_paths_once() {
        let root = std::env::temp_dir();
        let a = root.join("a b.txt");
        let b = root.join("c");
        let got = paths_to_strings(vec![a.clone(), PathBuf::from("relative"), b.clone(), a.clone()]);
        assert_eq!(got, vec![a.to_string_lossy().into_owned(), b.to_string_lossy().into_owned()]);
    }
}
