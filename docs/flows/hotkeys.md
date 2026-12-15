# Flow: hotkeys
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src-tauri/src/hotkeys.rs): `fn parse(text: &str) -> Result<Shortcut, String>` (private; `Shortcut` is `tauri_plugin_global_shortcut::Shortcut`, which is Copy/PartialEq/Debug and implements `FromStr`).
- Reachability: hotkeys.rs has NO `#[cfg(test)]` module yet; the tester adds `#[cfg(test)] mod tests { use super::*; }` in that file, where private `parse` is callable. The tests can run without an AppHandle (pure string parsing). `crate::snip_key::is_print_screen(&Shortcut)` (see snip_key.rs) tells whether a shortcut is PrintScreen. Compare parsed shortcuts with `==` and parse the same text twice for equality; do not rely on private fields of `Shortcut`.
- Callers: `apply` parses every configured hotkey; the Err string becomes the per-action status shown in the library and Settings ("Why a hotkey is not active, per action").
## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| HK-1 | Every default hotkey the app ships must be accepted: "PrintScreen", "Ctrl+PrintScreen", "Shift+PrintScreen", "Ctrl+Shift+PrintScreen" (Settings::default values), otherwise a fresh install would start with dead hotkeys. | userConfirmed | `Settings::default()` hotkey values; `apply` registers these on first start |
| HK-2 | Every key combination that the Settings UI can produce is accepted: presets and recorded combos written as modifiers joined by "+" (Ctrl, Alt, Shift, Super) followed by a key code (e.g. "Ctrl+Alt+KeyA", "Ctrl+Shift+F9", "F12", "Alt+Digit1", "Ctrl+Space"). | userConfirmed | SettingsPanel `record()` builds "Ctrl+Alt+Shift+Super+<e.code>"; LONE_KEY accepts F1-F24 and PrintScreen alone; presets list (PRESETS in SettingsPanel.tsx) |
| HK-3 | Text that is not a key combination (empty text, garbage words, a modifier only like "Ctrl", two keys without modifier such as "A+B") is rejected with an error rather than silently becoming some other key. | userConfirmed | return type `Result<_, String>`; `apply` turns Err into a visible status for that action; hotkey fields can be hand-edited in the settings file |
| HK-4 | The error message quotes the offending text and says it is not a valid key combination, so the user can see which setting is wrong. | userConfirmed | message format "“{text}” is not a valid key combination"; shown per action in Settings (`status` notes) |
| HK-5 | Parsing is deterministic and does not depend on modifier order: "Ctrl+Shift+PrintScreen" and "Shift+Ctrl+PrintScreen" give the same shortcut; parsing the same text twice gives equal shortcuts. | domainRule | a key chord is a set of modifiers plus one key; `apply` compares shortcuts (`reg.region == Some(shortcut)` in `on_shortcut`) to find which action fired |
| HK-6 | Letter case of modifier names does not change the meaning ("ctrl+printscreen" equals "Ctrl+PrintScreen"), matching how duplicates are detected case-insensitively. | userConfirmed | `apply` uses `eq_ignore_ascii_case` to find duplicate hotkeys, so two texts differing only in case must be the same key; users hand-edit the file |
| HK-7 | PrintScreen is recognised as such after parsing (via `snip_key::is_print_screen`) for any modifier combination, so the keyboard hook can take it from Snipping Tool; other keys are not. | userConfirmed | `apply` branches on `is_print_screen(&shortcut)` to route PrtScn to the hook; git history "PrtScn opens mscreen, not Snipping Tool" (1231272) |
## Outcomes
- Valid configured hotkeys become shortcuts the app can register; invalid ones produce a readable error shown in the UI and the other hotkeys keep working.
## No clear intent (not to be tested)
- Which exotic key names the plugin accepts (media keys, numpad names, "Super" vs "Win"); delegated to the plugin.
- Whether a lone letter without modifier parses (plugin behaviour; the UI refuses it, `parse` has no stated rule).
- Exact text of the inner error `({e})`.
- Registering (OS side), conflicts with other apps.
