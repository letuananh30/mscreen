# Flow: tray
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src-tauri/src/tray.rs): `pub fn ticket_label(ticket: Option<&str>) -> String`
- Reachability: tray.rs has NO `#[cfg(test)]` module; the tester adds one in the file (`use super::*;`). The function is pure (no AppHandle) and public.
- Callers: `create` (initial menu item text from `settings.active_ticket`) and `update_ticket` (text refreshed when the active ticket changes).
## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| TR-1 | The tray menu entry for the active ticket tells the user which ticket their next captures go to, in the form "Ticket: <name>", with the name shown exactly as given (no change of case, trimming or truncation). | userConfirmed | menu item id "ticket" opens the library, label is the "current ticket" indicator; QuickPanel/RecorderBar show the same ticket name; function name `ticket_label` |
| TR-2 | With no active ticket the entry says captures go to the Inbox ("Ticket: Inbox"), the same wording the rest of the UI uses for "no ticket". | userConfirmed | `Option<&str>` None = Inbox (ticket_dir uses `_inbox` for None); RecorderBar countdown shows `ticket ?? "Inbox"` and the Inbox is the library's default folder |
| TR-3 | Names with spaces, non-ASCII letters or long text are shown whole (labels are plain text, not formatted or escaped). | userConfirmed | tickets may be e.g. "Lỗi đăng nhập" (sanitize test), up to 80 characters (MAX_TICKET_LEN); label is only a menu text |
| TR-4 | The result is a single line starting with "Ticket: " for every input (stable prefix the menu relies on). | userConfirmed | `update_ticket` replaces the text of the same item, so every state must read consistently |
## Outcomes
- The tray menu always shows the destination of the next capture.
## No clear intent (not to be tested)
- An empty string ticket `Some("")` (settings normalisation turns blank into None, so this input is not expected; the function does no handling).
- Exact whitespace beyond the "Ticket: " prefix.
- Everything else in tray.rs (menu wiring, tooltips) needs an AppHandle.
