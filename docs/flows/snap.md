# Flow: snap
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/editor/snap.ts), all in image pixels; `Box = {x,y,width,height}`, `Edges = {left,right,top,bottom}`:
  - `snapPoint(p, refs: Box[], tolerance): {x,y}` (start of a new box)
  - `snapMove(box, refs, tolerance): {box, guides: Guide[]}` (moving a box)
  - `snapResize(box, edges, refs, tolerance): {box, guides}` (drawing / resizing)
  - Guides: `LineGuide {kind:"line", vertical, pos, from, to}`, `SizeGuide {kind:"size", axis, value, boxes}`
- Callers: EditorStage.tsx (new box with Alt held disables snapping; refs are the other boxes and the image).
- Header doc: "while a box is drawn, resized or moved, its edges and centre snap to the edges and centres of the other boxes and of the image, and its width or height snaps to another box's".

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| SN-1 | A new box's start point moves onto a nearby edge or centre line of a reference box, independently per axis; if nothing is within tolerance the point is unchanged. | userConfirmed | snapPoint doc; caller snaps pointer-down for box tools |
| SN-2 | Snapping only happens within the tolerance (distance in image pixels); farther than that, nothing moves. A reference exactly at tolerance still snaps (tolerance is inclusive). | userConfirmed | parameter name `tolerance`; doc "within tolerance" on nearest-stop helper; caller passes a zoom-based tolerance |
| SN-3 | When several candidates are in range the nearest one wins. | userConfirmed | helper doc "The nearest stop"; header "snap" implies one result |
| SN-4 | Moving a box lines up its left, centre or right (and top, middle or bottom) with a reference's left/centre/right (top/middle/bottom); the box's size does not change, only its position. | userConfirmed | snapMove doc; name "Move" + header doc |
| SN-5 | After a move, a guide line is reported for every line the box now sits on, including when two references line up at once; each guide spans the box and the aligned references. No alignment means no guides. | userConfirmed | linesOn doc "Every line the box now sits on, so two references lined up at once both show"; LineGuide doc (from/to extent); guides consumed by the stage to draw lines |
| SN-6 | Resizing moves only the edges that follow the pointer; the opposite edges stay exactly where they are. | userConfirmed | snapResize doc "The edges opposite stay where they are"; Edges doc "Which edges follow the pointer" |
| SN-7 | A resizing edge snaps either onto a reference's edge/centre line or to the position that makes the box as wide (or tall) as a reference, whichever is nearer. | userConfirmed | snapResize doc; header "its width or height snaps to another box's" |
| SN-8 | When the whole box moves (both opposite edges flagged) or neither edge of an axis follows, that axis is left alone by snapResize. | userConfirmed | in-code comment "Both edges move when the whole box moves"; Edges doc |
| SN-9 | After a resize, guides report everything the box matches, whether it snapped or was already in place: aligned edges/centres, and a size guide with the (rounded) common width/height listing the box plus all equal-sized references. | userConfirmed | in-code comment "Show everything the box now matches, snapped or already in place"; SizeGuide doc "Boxes that now have the same width (or height)" |
| SN-10 | Equal-size and alignment detection treats values within half a pixel as the same (sub-pixel differences do not count as different). | domainRule | sub-pixel rounding of image pixels; guides must agree with what a user sees on a pixel grid; consistent half-pixel threshold in alignment and size comparison |
| SN-11 | Results are pure and deterministic: inputs are not mutated, and with no references nothing changes and no guides appear. | userConfirmed | header doc "Pure geometry ... can be checked without a canvas"; empty refs is the natural no-op |

## Outcomes
- Boxes line up with each other and the image edges easily; visible guide lines/measures show what matched.

## No clear intent (not to be tested)
- Exact half-pixel threshold values (0.5) beyond "sub-pixel counts as equal" (SN-10 states the purpose only).
- Which of several equal-distance candidates wins (tie order).
- Behaviour with negative or zero tolerance, or zero-size reference boxes except that a zero-size reference is ignored for size matching (unspecified).
- Order of guides in the returned list.
