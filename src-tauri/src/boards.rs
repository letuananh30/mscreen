//! Whiteboards, kept apart from captures and recordings: `<root>/_boards/<name>.excalidraw` is the drawing,
//! in the format excalidraw.com opens too, and `<root>/_boards/.mscreen/<name>.png` a picture of it for the
//! library card and the clipboard. The board window writes both; a board with nothing drawn has no picture.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::library::{self, Result, BOARDS_DIR, META_DIR};

pub const BOARD_EXT: &str = "excalidraw";
const DEFAULT_NAME: &str = "Untitled board";
/// Excalidraw's "Normal" font (Nunito), for text on new boards: the hand-drawn default lacks Vietnamese letters
/// with two marks (ặ, ữ, ượ), which then show in a fallback font in the middle of a word.
const NUNITO: u32 = 6;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardItem {
    pub path: String,
    pub name: String,
    /// The picture of the board; `None` until something is drawn on it.
    pub preview: Option<String>,
    pub modified_ms: u64,
    /// Bytes of the drawing file; pasted pictures make it grow.
    pub size: u64,
}

pub fn dir(root: &Path) -> PathBuf {
    root.join(BOARDS_DIR)
}

pub fn is_board(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(BOARD_EXT))
}

pub fn preview_of(board: &Path) -> PathBuf {
    let dir = board.parent().unwrap_or_else(|| Path::new("."));
    let stem = board.file_stem().unwrap_or_default().to_string_lossy();
    dir.join(META_DIR).join(format!("{stem}.png"))
}

fn board_path(dir: &Path, stem: &str) -> PathBuf {
    dir.join(format!("{stem}.{BOARD_EXT}"))
}

fn taken(dir: &Path, stem: &str) -> bool {
    let board = board_path(dir, stem);
    board.exists() || preview_of(&board).exists()
}

/// `base`, or `base-2`, `base-3`… whichever no board uses yet.
fn unique_stem(dir: &Path, base: &str) -> String {
    if !taken(dir, base) {
        return base.to_string();
    }
    (2..).map(|n| format!("{base}-{n}")).find(|s| !taken(dir, s)).expect("unbounded range")
}

fn empty_scene() -> Vec<u8> {
    let scene = serde_json::json!({
        "type": "excalidraw",
        "version": 2,
        "source": "mscreen",
        "elements": [],
        "appState": { "currentItemFontFamily": NUNITO },
        "files": {},
    });
    serde_json::to_vec_pretty(&scene).expect("a literal always serializes")
}

/// Every board, newest first.
pub fn list(root: &Path) -> Vec<BoardItem> {
    let Ok(entries) = fs::read_dir(dir(root)) else {
        return Vec::new();
    };
    let mut items: Vec<BoardItem> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_board(p))
        .map(|p| {
            let preview = preview_of(&p);
            BoardItem {
                name: p.file_stem().unwrap_or_default().to_string_lossy().to_string(),
                preview: preview.is_file().then(|| preview.to_string_lossy().to_string()),
                modified_ms: library::modified_ms(&p),
                size: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
                path: p.to_string_lossy().to_string(),
            }
        })
        .collect();
    items.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.cmp(&b.name)));
    items
}

/// Creates an empty board named `raw` ("Untitled board" when blank), adding "-2", "-3"… if the name is taken.
pub fn create(root: &Path, raw: &str) -> Result<PathBuf> {
    let dir = dir(root);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let base = if raw.trim().is_empty() { DEFAULT_NAME.to_string() } else { library::new_stem(raw)? };
    let path = board_path(&dir, &unique_stem(&dir, &base));
    library::write_atomic(&path, &empty_scene())?;
    Ok(path)
}

fn ensure_board(board: &Path) -> Result<()> {
    if !is_board(board) {
        return Err(format!("{} is not a board", board.display()));
    }
    if !board.is_file() {
        return Err(format!("The board {} no longer exists", board.display()));
    }
    Ok(())
}

pub fn load(board: &Path) -> Result<String> {
    ensure_board(board)?;
    fs::read_to_string(board).map_err(|e| format!("Could not read {}: {e}", board.display()))
}

/// Saves the drawing. Refuses anything but an Excalidraw scene, so a fault in the page can never replace a
/// board with garbage, and refuses a board that was deleted meanwhile rather than bringing it back.
pub fn save(board: &Path, json: &[u8]) -> Result<()> {
    ensure_board(board)?;
    let scene: Value = serde_json::from_slice(json).map_err(|e| format!("The board window sent broken data: {e}"))?;
    if scene.get("type").and_then(Value::as_str) != Some("excalidraw") {
        return Err("The board window sent data that is not a drawing".into());
    }
    library::write_atomic(board, json)
}

/// Writes the picture of the board, or removes it when there is nothing drawn (`None`).
pub fn save_preview(board: &Path, png: Option<&[u8]>) -> Result<()> {
    ensure_board(board)?;
    let preview = preview_of(board);
    match png {
        Some(bytes) => {
            if let Some(meta) = preview.parent() {
                fs::create_dir_all(meta).map_err(|e| format!("Could not create {}: {e}", meta.display()))?;
            }
            library::save_png(&preview, bytes)
        }
        None if preview.exists() => {
            fs::remove_file(&preview).map_err(|e| format!("Could not remove {}: {e}", preview.display()))
        }
        None => Ok(()),
    }
}

/// Renames a board and its picture. Returns the new path. A change of letter case alone is allowed.
pub fn rename(board: &Path, raw: &str) -> Result<PathBuf> {
    ensure_board(board)?;
    let stem = library::new_stem(raw)?;
    let old = board.file_stem().unwrap_or_default().to_string_lossy().to_string();
    if stem == old {
        return Ok(board.to_path_buf());
    }
    let dir = board.parent().ok_or("The board has no folder")?;
    if stem.to_lowercase() != old.to_lowercase() && taken(dir, &stem) {
        return Err(format!("“{stem}” is already used by another board"));
    }
    let target = board_path(dir, &stem);
    library::move_file(board, &target)?;
    let preview = preview_of(board);
    if preview.exists() {
        library::move_file(&preview, &preview_of(&target))?;
    }
    Ok(target)
}

/// Sends a board and its picture to the Recycle Bin.
pub fn delete(board: &Path) -> Result<()> {
    ensure_board(board)?;
    let existing: Vec<PathBuf> = [board.to_path_buf(), preview_of(board)].into_iter().filter(|p| p.exists()).collect();
    trash::delete_all(&existing).map_err(|e| format!("Could not move to the Recycle Bin: {e}"))
}

/// Moves every board with its picture into the library at `new`, renaming any whose name is taken there.
pub fn move_all(old: &Path, new: &Path) -> Result<()> {
    let boards = list(old);
    if boards.is_empty() {
        return Ok(());
    }
    let to = dir(new);
    fs::create_dir_all(to.join(META_DIR)).map_err(|e| format!("Could not create {}: {e}", to.display()))?;
    for b in &boards {
        let from = PathBuf::from(&b.path);
        let target = board_path(&to, &unique_stem(&to, &b.name));
        library::move_file(&from, &target)?;
        let preview = preview_of(&from);
        if preview.exists() {
            library::move_file(&preview, &preview_of(&target))?;
        }
    }
    let from = dir(old);
    let _ = fs::remove_dir(from.join(META_DIR));
    let _ = fs::remove_dir(&from);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nrest";

    #[test]
    fn create_names_boards_and_avoids_collisions() {
        let tmp = tempfile::tempdir().unwrap();
        let a = create(tmp.path(), "  ").unwrap();
        let b = create(tmp.path(), "").unwrap();
        let c = create(tmp.path(), "Luồng đăng nhập").unwrap();
        assert_eq!(a, tmp.path().join("_boards").join("Untitled board.excalidraw"));
        assert_eq!(b.file_name().unwrap(), "Untitled board-2.excalidraw");
        assert_eq!(c.file_name().unwrap(), "Luồng đăng nhập.excalidraw");
        let scene: Value = serde_json::from_str(&load(&a).unwrap()).unwrap();
        assert_eq!(scene["type"], "excalidraw");
        assert!(scene["elements"].as_array().unwrap().is_empty());
        assert_eq!(scene["appState"]["currentItemFontFamily"], NUNITO);
        assert!(create(tmp.path(), "a/b").unwrap().ends_with("a-b.excalidraw"));
    }

    #[test]
    fn boards_are_listed_apart_from_captures() {
        let tmp = tempfile::tempdir().unwrap();
        let board = create(tmp.path(), "Plan").unwrap();
        save_preview(&board, Some(PNG)).unwrap();
        create(tmp.path(), "Empty").unwrap();
        let listing = library::list(tmp.path()).unwrap();
        assert!(listing.items.is_empty() && listing.tickets.is_empty());
        let boards = list(tmp.path());
        assert_eq!(boards.len(), 2);
        let plan = boards.iter().find(|b| b.name == "Plan").unwrap();
        assert_eq!(plan.preview.as_deref(), Some(preview_of(&board).to_string_lossy().as_ref()));
        assert!(boards.iter().find(|b| b.name == "Empty").unwrap().preview.is_none());
        assert_eq!(plan.size, fs::metadata(&board).unwrap().len());
    }

    #[test]
    fn save_accepts_only_scenes_of_existing_boards() {
        let tmp = tempfile::tempdir().unwrap();
        let board = create(tmp.path(), "B").unwrap();
        let scene = br#"{"type":"excalidraw","version":2,"elements":[{"id":"x"}],"appState":{},"files":{}}"#;
        save(&board, scene).unwrap();
        assert_eq!(fs::read(&board).unwrap(), scene);
        assert!(save(&board, b"not json").is_err());
        assert!(save(&board, br#"{"type":"other"}"#).is_err());
        assert_eq!(fs::read(&board).unwrap(), scene);
        assert!(save(&board.with_file_name("gone.excalidraw"), scene).is_err());
        assert!(!board.with_file_name("gone.excalidraw").exists());
        assert!(save(&board.with_extension("json"), scene).is_err());
    }

    #[test]
    fn preview_is_written_and_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let board = create(tmp.path(), "B").unwrap();
        assert!(save_preview(&board, Some(b"no png")).is_err());
        save_preview(&board, Some(PNG)).unwrap();
        assert_eq!(fs::read(preview_of(&board)).unwrap(), PNG);
        save_preview(&board, None).unwrap();
        assert!(!preview_of(&board).exists());
        save_preview(&board, None).unwrap();
    }

    #[test]
    fn rename_takes_the_preview_and_refuses_used_names() {
        let tmp = tempfile::tempdir().unwrap();
        let a = create(tmp.path(), "A").unwrap();
        create(tmp.path(), "B").unwrap();
        save_preview(&a, Some(PNG)).unwrap();
        assert!(rename(&a, "B").is_err());
        assert!(rename(&a, "b").is_err());
        let c = rename(&a, "C").unwrap();
        assert_eq!(c.file_name().unwrap(), "C.excalidraw");
        assert!(!a.exists() && c.exists());
        assert!(preview_of(&c).exists() && !preview_of(&a).exists());
        assert_eq!(rename(&c, "C").unwrap(), c);
        let lower = rename(&c, "c").unwrap();
        assert_eq!(lower.file_name().unwrap(), "c.excalidraw");
    }

    #[test]
    fn move_library_carries_boards_and_their_previews() {
        let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let a = create(old.path(), "A").unwrap();
        save_preview(&a, Some(PNG)).unwrap();
        create(old.path(), "B").unwrap();
        create(new.path(), "A").unwrap();
        library::move_library(old.path(), new.path()).unwrap();
        assert!(list(old.path()).is_empty());
        assert!(!dir(old.path()).exists());
        let mut names: Vec<String> = list(new.path()).into_iter().map(|b| b.name).collect();
        names.sort();
        assert_eq!(names, ["A", "A-2", "B"]);
        assert!(preview_of(&dir(new.path()).join("A-2.excalidraw")).exists());
    }
}
