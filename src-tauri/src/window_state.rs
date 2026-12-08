//! Remembers whether the library and the editor were maximized, so they reopen the same way.
//! Kept apart from Settings: the Settings dialog saves its whole draft and would overwrite a change made meanwhile.

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::settings::write_json;
use crate::windows::{EDITOR, LIBRARY};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowState {
    pub library_maximized: bool,
    pub editor_maximized: bool,
}

impl WindowState {
    /// Records the state of one window; returns whether anything changed (and so needs saving).
    pub fn set_maximized(&mut self, label: &str, maximized: bool) -> bool {
        let slot = match label {
            LIBRARY => &mut self.library_maximized,
            EDITOR => &mut self.editor_maximized,
            _ => return false,
        };
        let changed = *slot != maximized;
        *slot = maximized;
        changed
    }
}

/// A missing or corrupt file just means windows open at their normal size.
pub fn load(path: &Path) -> WindowState {
    fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub fn save(path: &Path, state: &WindowState) -> Result<(), String> {
    write_json(path, state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_corrupt_file_opens_windows_normally() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(load(&tmp.path().join("none.json")), WindowState::default());
        let bad = tmp.path().join("bad.json");
        fs::write(&bad, b"{oops").unwrap();
        assert_eq!(load(&bad), WindowState::default());
    }

    #[test]
    fn set_reports_changes_only_for_known_windows() {
        let mut s = WindowState::default();
        assert!(s.set_maximized(EDITOR, true));
        assert!(!s.set_maximized(EDITOR, true));
        assert!(!s.set_maximized("overlay-0", true));
        assert_eq!(s, WindowState { library_maximized: false, editor_maximized: true });
    }

    #[test]
    fn save_then_load_round_trips() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("cfg").join("window-state.json");
        let s = WindowState { library_maximized: true, editor_maximized: false };
        save(&p, &s).unwrap();
        assert_eq!(load(&p), s);
    }
}
