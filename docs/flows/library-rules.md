# Flow: library-rules
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src-tauri/src/library.rs; `type Result<T> = std::result::Result<T, String>`):
  - `fn is_reserved_name(base: &str) -> bool` (private)
  - `fn ticket_folder(root: &Path, raw: &str) -> Result<PathBuf>` (private), `pub fn delete_ticket(root: &Path, name: &str) -> Result<()>` (refusal paths only; the success path sends a folder to the Recycle Bin and must not be tested)
  - `pub fn export_dir_for(root: &Path, image: &Path) -> PathBuf`
  - `pub fn is_video(path: &Path) -> bool`, `fn is_capture_file(path: &Path) -> bool` (private; touches the file system)
  - `fn free_name(dir: &Path, name: &str) -> PathBuf` (private; touches the file system)
  - Constants: `INBOX_DIR="_inbox"`, `EXPORTS_DIR="_exports"`, `BOARDS_DIR="_boards"`, `META_DIR=".mscreen"`, `VIDEO_EXT="mp4"`.
- Reachability: all are callable from the existing `#[cfg(test)] mod tests` in library.rs (`use super::*`, helpers `tempfile`, `create_capture`, `img`, `src`, `when`). Tests go there (or a second test module in that file).
## Already tested (do not duplicate)
- `sanitize_ticket_makes_safe_folder_names`: "con" gives "T-con", "COM3.log" gives "T-COM3.log", "COM0" unchanged (so reserved-name rules are covered only through sanitize; `is_reserved_name` direct cases LB-1/LB-2 below add nothing else).
- `ticket_folder_accepts_only_existing_tickets`: accepts an existing ticket; refuses "", a non-existent ticket, "_inbox", "_exports", "..", "../AX-1", "AX-1/.mscreen".
- `exports_are_listed_apart_from_captures_and_move_with_the_library`: `export_dir_for` for a ticket capture is `_exports/<ticket>`; `free_name` collision gets "-2" via move_library.
- list/rename tests cover `is_capture_file` for png and mp4 (listing, `rename_capture`), `ensure_within`.
## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| LB-1 | Windows device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9, any letter case) are reserved: Windows cannot create folders/files with them. COM0/LPT0 and longer or shorter lookalikes (COM10, COM, LPT) are NOT reserved. | domainRule | Windows reserved device names (MS docs); TS mirror `RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i` in src/lib/ticket.ts; existing sanitize test expects COM0 unchanged |
| LB-2 | Ordinary names that merely start with or contain a reserved word (e.g. "CONSOLE", "AUXILIARY", "COMX", "NULL") are not reserved. | domainRule | same Windows rule is about exact device names; blocking more would stop users naming tickets freely (ticket names are user-visible text, e.g. "Lỗi đăng nhập" test) |
| LB-3 | Ticket deletion only ever targets a real ticket folder: a name that is not already clean (sanitising would change it: path separators, `..`, trailing dots/spaces, illegal characters, over-long) is refused as "not a ticket" and nothing is touched. | userConfirmed | ticket_folder doc "Refuses the Inbox, the exports folder and anything outside the library"; `delete_ticket` doc; sanitising mirror used by UI; path traversal safety |
| LB-4 | The Inbox, the exports folder and the whiteboards folder cannot be deleted as tickets, even when they exist on disk. (Note: "_inbox"/"_exports"/"_boards" cannot pass LB-3 anyway because a leading underscore is stripped by sanitising; the observable result is a refusal either way. Test the refusal with the folder existing on disk and verify it still exists afterwards.) | userConfirmed | ticket_folder doc names Inbox and exports folder; `BOARDS_DIR` in the same list; delete_ticket doc "a ticket folder ... Its exports stay" |
| LB-5 | A ticket that does not exist is refused with a message naming it; deleting never creates anything. | userConfirmed | ticket_folder doc "The folder of an existing ticket"; error text "does not exist" |
| LB-6 | A refused deletion leaves the library unchanged (folders, captures, sidecars, exports all remain). | userConfirmed | `delete_ticket` doc; irreversible-action safety: refusals precede any Recycle Bin call |
| LB-7 | Exports of a capture go in the exports folder under a sub-folder named after the capture's own folder: same ticket name for ticket captures, the Inbox's folder name for Inbox captures; a path without a parent folder name also lands under the Inbox name. | userConfirmed | doc "the exports folder named after the capture's ticket folder"; `list_exports` reports `ticket: None, folder: "_inbox"` for it (existing test); Inbox is the default home, see `ticket_dir` |
| LB-8 | Export location depends only on the capture's folder name, not on the capture file name or its existence. | userConfirmed | signature takes a path and does no I/O; doc describes it by folder |
| LB-9 | A video is recognised by the mp4 extension regardless of letter case ("CLIP.MP4"); other extensions, no extension and a path ending in a dot are not videos. | userConfirmed | `VIDEO_EXT` constant; case-insensitive Windows file names; callers branch image vs video for export/thumbnails |
| LB-10 | A capture file is an existing png or mp4 (any letter case); a directory named "x.png", a missing file, or other types (.jpg, .txt, .json sidecars) are not captures, so listing and rename ignore them. | userConfirmed | `list` skips sidecars/metadata (existing test "skips metadata"); rename_capture refuses non-captures ("is not a capture"); doc on rename "a screenshot or video" |
| LB-11 | When a file name is free, it is used as is; when taken, a numbered variant "stem-2.ext", "stem-3.ext" is chosen, the first one free, keeping the extension; names without extension are numbered too. Existing files are never overwritten. | userConfirmed | doc "`dir/name`, or `dir/stem-2.ext`… whichever does not exist yet"; existing move test expects "shot-2.jpg" so a moved export is never lost |
## Outcomes
- Dangerous ticket-deletion targets are refused before anything is trashed; exports land in the right per-ticket folder; moved files never overwrite each other.
## No clear intent (not to be tested)
- Exact error message wording (only that an Err occurs and, for LB-5, that the name appears).
- `ticket_folder`'s `ensure_within` branch (symlink/junction escaping the root) needs OS support for links; skip.
- Behaviour of `is_reserved_name` for non-ASCII digits or an empty string (no stated intent beyond "not reserved").
- `free_name` when thousands of variants exist.
