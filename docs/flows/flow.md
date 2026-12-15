# Flow: flow
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src-tauri/src/flow.rs):
  - `OverlayRect::around(rects: &[OverlayRect]) -> OverlayRect` (pub; `OverlayRect {x: i32, y: i32, width: u32, height: u32}`, derives Debug, Clone, Copy, PartialEq)
  - `fn video_metadata(ticket: Option<&str>, window: Option<&str>, app_name: Option<&str>, at: Moment) -> Vec<(&'static str, String)>` (private)
  - `Mode::records(self) -> bool` (private; `enum Mode {Region, RegionCopy, Fullscreen, RecordRegion, RecordFullscreen}`)
- Reachability: flow.rs has NO `#[cfg(test)]` module yet; a tester adds `#[cfg(test)] mod tests { use super::*; }` at the end of flow.rs, from where all three (including private ones) are callable. `Moment` and `clock::rfc3339(at)` come from crate::clock (see clock.rs for constructing a Moment; library.rs tests have a `when(sec)` helper pattern).
- Callers: `around` in begin_capture (flow.rs:167, bounds of the single overlay window); `video_metadata` in finish-recording (~631) and crash recovery (~721); `records` in begin_capture (~111).
## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| FL-1 | The overlay rectangle is the smallest rectangle containing every monitor, so one window can cover the whole virtual desktop. Every monitor lies inside it and no row/column outside the monitors is added. | userConfirmed | doc "The smallest rectangle holding every monitor: where the single overlay window goes"; caller assigns it to `bounds` of the overlay session |
| FL-2 | Monitors left of or above the primary one (negative coordinates) are handled: the rectangle starts at the most negative position and spans correctly to the far edge. | domainRule | Windows virtual desktop has negative coordinates for monitors left/above primary; `x`/`y` are `i32` while sizes are `u32`; struct doc "physical pixels on the virtual desktop" |
| FL-3 | One monitor gives exactly that monitor's rectangle; gaps between monitors (non-contiguous layouts) are included in the bounding area. | userConfirmed | "smallest rectangle holding every monitor" (bounding, not union); single-monitor machines are the common case for the caller |
| FL-4 | With no monitors the result is an empty rectangle (zero size) rather than a failure. | userConfirmed | signature returns a plain rectangle (no Result/Option); name "around" of an empty set has no extent; width/height are unsigned so can't be negative |
| FL-5 | A recording's file tags carry the ticket as its title so the file says which ticket it belongs to; with no ticket (Inbox) the title is empty rather than a placeholder word. | userConfirmed | doc "the ticket as its title"; return type `title` first; sibling PNG tagging records ticket provenance (commit 991e58c "provenance in files ... tracker-ready exports") |
| FL-6 | The comment tag says where the recording was made: the window title and the app name, each labelled, joined in one line; missing parts are left out; with neither, the comment is empty. | userConfirmed | doc "where it was recorded as its comment"; parameters are optional (`Option<&str>`); PNG window tags use the same two facts (WINDOW_TAG_KEYS "mscreen:window", "mscreen:app") |
| FL-7 | The recording's creation time tag is the moment the recording started, in RFC 3339 form, so file managers and trackers sort/date it correctly. | userConfirmed | parameter `at: Moment` named for time; `clock::rfc3339` used for it; callers pass `started_at` of the recording |
| FL-8 | Every recording is tagged as made by mscreen (encoder tag). | userConfirmed | provenance commit 991e58c; constant tag name "encoder" |
| FL-9 | Only the two record modes count as recording; screenshot modes (area, area-to-clipboard, full screen) do not. | userConfirmed | name `records`; its use: the record hotkey while recording stops instead of starting (toggle), which must not happen for screenshot hotkeys; enum variant names (Record*) |
## Outcomes
- One overlay window covers every monitor; recorded MP4 files carry ticket, source window/app and start time; hotkey toggle applies only to recording modes.
## No clear intent (not to be tested)
- Exact tag order and exact label text ("Window: ", "App: ", "; " separator) are formatting, not a stated product decision; test content presence (window title and app name appear, in a single string; empty when both absent) rather than exact punctuation, unless the user confirms the format.
- Ordering of the returned pairs.
- Overflow behaviour when coordinates exceed i32 range.
