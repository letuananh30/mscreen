# Flow: settings-normalize
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src-tauri/src/settings.rs): `Settings::normalized(self, default_root: &Path) -> Settings`; also reached through `settings::load(path, default_root)` (reads a JSON file, falls back to defaults, then normalises) and the `save_settings` command (commands.rs:229), which normalises what the Settings UI sends.
- Reachability: private-module `#[cfg(test)] mod tests` already exists in settings.rs (`use super::*`). Seam for a blind tester: `Settings` (all pub fields, `Default`, `PartialEq`, `Debug`), `Settings::default()`, `normalized`, `sanitize_ticket` (pub, library.rs). Fields: `library_root: String`, `active_ticket: Option<String>`, `hotkey_region/fullscreen/record/region_copy: String`, `microphone_name: Option<String>`, `attachment_limit_mb`, `record_fps`, `record_countdown`, `quick_panel_seconds: u32`, `export_quality: u8`.
- Doc comment on `normalized`: "Fills blanks with defaults and cleans values coming from the UI or a hand-edited file."
## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| SE-1 | A blank (empty or whitespace-only) library folder is replaced by the caller's default folder, so the app always has somewhere to save. A real folder is kept, minus surrounding whitespace. | userConfirmed | doc "Fills blanks with defaults"; `default_root` parameter exists only for this; existing test `missing_or_corrupt_file_gives_defaults_with_root` (root comes from caller) |
| SE-2 | A blank hotkey (area, screen, record, area-to-clipboard) falls back to that action's own default hotkey, so no action is left without a key; each action gets its own default (they are not interchangeable). | userConfirmed | doc "Fills blanks with defaults"; Default values are distinct per action; hotkeys.rs reports duplicate keys as errors, so a blank must not become a shared value |
| SE-3 | A non-blank hotkey is kept as the user wrote it, only trimmed of surrounding whitespace (no validity check here; invalid keys are reported later by the hotkey layer). | userConfirmed | hotkeys.rs `parse` produces the "not a valid key combination" message, so validation lives there; existing test keeps `"F9"`; doc "cleans values" |
| SE-4 | An active ticket is made a safe folder name; if nothing is left of it (blank, only dots/underscores/spaces) the ticket is cleared (None, meaning Inbox) rather than kept as an empty name. | userConfirmed | existing test (" AX/12 " becomes "AX-12"); tray/UI show "Inbox" for no ticket (`ticket_label`, RecorderBar `ticket ?? "Inbox"`) |
| SE-5 | A blank or whitespace-only microphone name means "the Windows default microphone" (None); a real name is kept, trimmed. | userConfirmed | field doc "None: the Windows default microphone"; name-trimming mirrors the other text fields |
| SE-6 | Recording frame rate is kept within a sensible range: absurdly low or high values from a hand-edited file are pulled to the nearest limit; values inside the range are untouched. | userConfirmed | name `record_fps`; Settings UI offers only 15/24/30/60 (all must survive unchanged) |
| SE-7 | Export quality is a percent that never exceeds 100 and never drops to an unusable low value; values in range stay as they are (UI slider 10 to 100: both ends must be accepted unchanged). | userConfirmed | field doc "Percent kept by lossy exports"; SettingsPanel slider `min={10} max={100}` and "100% keeps the recording as it is" |
| SE-8 | Recording countdown is a small number of seconds; larger values are cut to the limit; 0 stays 0 (start at once). All UI choices (0,1,2,3,5,10) survive unchanged. | userConfirmed | field doc "Seconds counted down ... 0 starts at once"; SettingsPanel options 0..10 |
| SE-9 | Quick panel dwell time is limited to a maximum; 0 stays 0 (stays open until closed). All UI choices (3,5,10,15,30,60,0) survive unchanged. | userConfirmed | field doc "0 keeps it open"; SettingsPanel options up to 60 and "until closed" |
| SE-10 | Tracker attachment limit in MB is capped at the maximum the Settings UI offers (4096 MB); 0 (limit off) stays 0; values up to the cap stay. | userConfirmed | SettingsPanel `max={4096}` and hint "0 turns it off"; field doc "0 turns it off" |
| SE-11 | Normalising is idempotent and leaves every other setting (flags, theme, hint-seen flags) untouched. | userConfirmed | `load` normalises every start and `save_settings` again; existing test expects "Everything the file leaves out is the default" |
## Outcomes
- Whatever the file or UI sends, the app ends up with a usable folder, four working hotkeys, a safe ticket name and numeric settings inside the ranges the Settings panel offers.
## No clear intent (not to be tested)
- Lower bound of record_fps (5) and upper bound (60) as exact numbers: UI offers 15 to 60 only; the lower bound has no stated product decision (test only "in-range UI values unchanged, absurd values clamp into some range").
- Lower bound of export quality (10) only stated by slider min; ok as product value (UI) but not for values below it beyond "raised to a usable value".
- Exact countdown cap (10) and quick panel cap (60): consistent with UI maxima, stated only by UI options.
- Whether library_root is validated (existence, writability): not done, no intent.
- Hotkey duplicates/validity: not normalised here.
