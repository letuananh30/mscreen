# Flow: pixelate
- Origin: new feature (PR #39, the blur's "Smooth" / "Blocks" look); Source of rules: user confirmation and redaction safety, approved by user 2026-12-22
- Entry point (src/editor/pixelate.ts): `pixelateRegion(img, rect, blockSize, covers = [], smooth = false): HTMLCanvasElement`
- Callers: the editor's pixelate shape and the PNG export.

## Rules
| ID | Rule (purpose) | Source | Basis |
|---|---|---|---|
| PX-1 | The "Blocks" look shows the region as coarse blocks with hard edges. | userConfirmed | Toolbar choice "Blocks" |
| PX-2 | The "Smooth" look blends the blocks into each other. It is drawn on top of the blocks, not in place of them, so the region stays fully covered where the blending fades at its edges. | userConfirmed | Toolbar choice "Smooth"; redaction must stay opaque |
| PX-3 | Redaction boxes inside the region are painted before it is blurred, and always in a solid colour: a see-through fill is painted black, so what is under a redaction never shows through the blur. | domainRule | redaction safety |

## Not tested
- The block averaging steps and the exact pixels produced.
