//! `drag_out_start({paths, icon?, mode?})`: a native OS drag of local files out of the window,
//! replacing Electron's `webContents.startDrag()` and the loopback HTTP server
//! (`DownloadURL` drag) of `tabby-better-sidebar`.
//!
//! Built on the `drag` crate (CrabNebula, also behind `tauri-plugin-drag`). The command must
//! be called while the mouse button is held, from a `mousedown`/`dragstart` handler; it resolves
//! with `{ result: "dropped" | "cancelled" }` once the drag ends.
//!
//! Only files that already exist can be dragged: there is no delayed rendering, so remote (SFTP)
//! entries have to be downloaded to a temp folder first (the sidebar's "prepare, then drag" path).

use std::path::PathBuf;

use serde::{Deserialize, Serialize, Serializer};

mod commands;

pub use commands::command_set;

pub const MAX_PATHS: usize = 10_000;

/// The default drag image: a 32x32 sheet of paper (the icon the sidebar used with Electron).
pub const DEFAULT_ICON_PNG: &[u8] = include_bytes!("drag-icon.png");

#[derive(Debug, thiserror::Error)]
pub enum DragOutError {
    #[error("{0}")]
    InvalidArgs(String),
    #[error("{0}")]
    NotFound(String),
    #[error("could not start the drag: {0}")]
    Drag(String),
    #[error("{0}")]
    Tauri(#[from] tauri::Error),
}

impl DragOutError {
    pub fn kind(&self) -> &'static str {
        match self {
            DragOutError::InvalidArgs(_) => "invalidArgument",
            DragOutError::NotFound(_) => "notFound",
            DragOutError::Drag(_) => "drag",
            DragOutError::Tauri(_) => "tauri",
        }
    }
}

impl Serialize for DragOutError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("DragOutError", 2)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DragMode {
    #[default]
    Copy,
    Move,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DragOutcome {
    Dropped,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DragOutResult {
    pub result: DragOutcome,
}

/// Checks the paths: at least one, all absolute, all existing (files or folders).
pub fn validate_paths(paths: &[String]) -> Result<Vec<PathBuf>, DragOutError> {
    if paths.is_empty() {
        return Err(DragOutError::InvalidArgs("no paths to drag".into()));
    }
    if paths.len() > MAX_PATHS {
        return Err(DragOutError::InvalidArgs(format!("too many paths (at most {MAX_PATHS})")));
    }
    paths
        .iter()
        .map(|p| {
            let path = PathBuf::from(p);
            if !path.is_absolute() {
                return Err(DragOutError::InvalidArgs(format!("not an absolute path: {p}")));
            }
            if std::fs::symlink_metadata(&path).is_err() {
                return Err(DragOutError::NotFound(format!("no such file: {p}")));
            }
            Ok(path)
        })
        .collect()
}

/// Decodes an optional `data:image/png;base64,...` icon; `None` gives the default icon.
pub fn decode_icon(icon: Option<&str>) -> Result<Vec<u8>, DragOutError> {
    use base64::Engine;
    let Some(icon) = icon else { return Ok(DEFAULT_ICON_PNG.to_vec()) };
    let data = icon
        .strip_prefix("data:image/png;base64,")
        .ok_or_else(|| DragOutError::InvalidArgs("icon must be a data:image/png;base64 URL".into()))?;
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|e| DragOutError::InvalidArgs(format!("icon: {e}")))
}

#[cfg(test)]
mod tests;
