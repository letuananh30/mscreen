# Flow: dom
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/lib/dom.ts): `isTextEntry(target: EventTarget | null): boolean`, `isOnButton(target: EventTarget | null): boolean`
- Callers: Editor.tsx, Library.tsx, QuickPanel.tsx, VideoEditor.tsx key handlers. Pattern: `if (isTextEntry(e.target)) return;` and `(key === " " || key === "Enter") && isOnButton(e.target)` to skip window-wide shortcuts.
- Docs: "Toolbar checkboxes and color pickers keep focus after a click; shortcuts must still work then." / "A focused button takes Enter and Space itself; a window-wide shortcut on those keys must leave them to it."

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| DO-1 | Typing in a text field must not trigger window-wide shortcuts: text areas, selects and text-like inputs (text, search, number, etc. - any input that is not a checkbox or colour picker) count as text entry. | userConfirmed | name isTextEntry; callers return early from shortcut handlers; doc |
| DO-2 | Checkbox and colour-picker inputs do not count as text entry, because they keep focus after a click and shortcuts must still work. | userConfirmed | doc comment states it; callers' shortcut handlers would otherwise die after toggling a toolbar checkbox |
| DO-3 | An element nested inside a text-entry element (or the entry itself) counts: the check applies to the target's ancestors, not only the target. | userConfirmed | use with event targets which may be inner nodes; doc scoped to "target" of a keyboard event (domainRule: events bubble from descendants) |
| DO-4 | A focused button, link with href, summary, or element with role button/menuitem (or anything inside one) is "on a button": it takes Enter and Space itself, so shortcuts leave them alone. | userConfirmed | doc comment; callers check only for Enter/Space |
| DO-5 | Plain elements (div, span, body, an anchor without href) are not buttons; plain text-less elements are not text entry. | userConfirmed | selector `a[href]` explicit (anchor without href is not interactive); names |
| DO-6 | A null target or a target that is not a DOM Element (e.g. window, document) is neither text entry nor on a button. | userConfirmed | signature accepts `EventTarget | null`; callers pass `e.target` straight from events |

## Outcomes
- Keyboard shortcuts keep working after toolbar clicks but never steal keys from typing or from focused buttons.

## No clear intent (not to be tested)
- Contenteditable elements (not handled either way).
- Disabled controls, hidden inputs, or `role=` values other than button/menuitem.
- Shadow DOM boundaries and iframes.
