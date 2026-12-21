# Flow: annotation-clipboard
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/editor/annotationClipboard.ts):
  - `copiesOf(shapes: Shape[], offset: number, area: Rect, existing: Shape[]): Shape[]` (pure)
  - `storeAnnotations(shapes: Shape[])`, `storedAnnotations(): Shape[]` (localStorage key `mscreen.copiedAnnotations`)
  - `PASTE_STEP` (16, exported; each paste lands one step further)
- Callers: Editor.tsx (Ctrl+C stores, Ctrl+V and context menu paste with offset = PASTE_STEP * paste count, Duplicate with one step; the Paste menu item is disabled when nothing is stored).
- Header doc: annotations stay inside mscreen; the system clipboard keeps its image/text; localStorage lets them be pasted into another screenshot, even after a restart.

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| AC-1 | Copies are new, independent annotations: every copy gets a fresh unique id, differing from the source and from each other; originals are untouched. | userConfirmed | copiesOf doc "new ids"; caller inserts them next to originals (duplicate would clash otherwise) |
| AC-2 | A paste never lands exactly on the one before it: the copies are moved by the given offset in both directions, so overlapping copies do not hide each other. | userConfirmed | PASTE_STEP doc "so pasted copies never hide each other"; Editor comment "each one lands a step further" |
| AC-3 | Copies keep the shapes' look and relative arrangement; only their position (and id, and step number) changes. | userConfirmed | doc "Copies of shapes ... moved by offset"; used for Duplicate where the user expects an identical shape |
| AC-4 | If the moved group would fall entirely outside the image area (it came from a bigger screenshot), it is placed in the middle of the area instead, keeping its relative arrangement; if it is larger than the area it is aligned to the area's top-left. | userConfirmed | doc "moved into its middle instead"; header "pasted into another screenshot" |
| AC-5 | A group still partly inside the area after the offset is just moved by the offset (not re-centred). | userConfirmed | doc "Copies that would land outside area ... instead" (only outside case recentres) |
| AC-6 | Text annotations have no known size until drawn, so they count as a point for placement. | userConfirmed | roughBox doc "text has no size until drawn, so it counts as a point" |
| AC-7 | Step (numbered) annotations carry on after the highest step number already on the image, in the order copied, so the displayed order stays readable. | userConfirmed | doc "Step numbers carry on after the highest one already on the image"; domain: numbered callouts must not repeat |
| AC-8 | Copying nothing pastes nothing (empty input gives an empty result). | userConfirmed | explicit empty guard; caller disables Paste when nothing stored |
| AC-9 | Stored annotations round-trip: what was stored is what is loaded later (including after a restart), in the same order. | userConfirmed | header "even after a restart"; names store/stored |
| AC-10 | Nothing stored (or storage unavailable, or corrupt/non-array content) loads as an empty list and never throws; storing when storage is unavailable fails silently. | userConfirmed | comment "Storage can be unavailable; then there is simply nothing to paste"; try/catch in both; Paste menu disabled on empty list |
| AC-11 | Loading ignores entries that are not annotation objects (anything without a `type`), keeping the valid ones. | userConfirmed | filter on object-with-type; storage is user-writable/old-version data so must be tolerated (domainRule) |
| AC-12 | Copying does not touch the system clipboard. | userConfirmed | header doc; tests can assert no clipboard API use |

## Outcomes
- Ctrl+C / Ctrl+V / Duplicate on annotations behave predictably across images and restarts.

## No clear intent (not to be tested)
- The numeric value of PASTE_STEP (16) beyond "non-zero so copies do not coincide".
- The "partly inside" test details at exact edges (touching the edge counts as outside or inside).
- Exact bounding box of arrows/lines/pen (points only, stroke width ignored) and of shapes with `width/height` negative.
- Which fields of Shape types besides position/id/step number are preserved (type-specific, covered by translateShape in geometry, out of this area).
