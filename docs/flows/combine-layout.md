# Flow: combine-layout
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/library/combineLayout.ts):
  - `layoutsFor(n: number): CombineLayout[]`  (`"row"|"column"|"grid"|"feature"`)
  - `gridColumns(n: number): number`
  - `compose(sizes: Size[], layout, gap: number, fit?: boolean): Composition` (`{width,height,placed:[{x,y,width,height}]}`)
- Callers: library/CombineDialog.tsx (preview and the numbers sent to Rust to build the saved picture).
- Header doc: same numbers draw the preview and make the picture ("what the dialog shows is what gets saved"); by default nothing is scaled, smaller shots centred in their cell; with `fit` smaller ones are enlarged to line up with the largest; nothing is ever made smaller.

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| CL-1 | Only meaningful layouts are offered: with 1 or 2 screenshots, just row and column (a grid is a row, "one big" is a row); with 3 or more, row, column, grid and feature. | userConfirmed | layoutsFor doc; caller builds layout picker from it |
| CL-2 | Grid columns are as square as the count allows (4 -> 2x2, 5 and 6 -> 3x2, 7 to 9 -> 3x3). | domainRule | doc comment states the product decision with examples; name gridColumns |
| CL-3 | Screenshots appear in the given order: row left to right, column top to bottom, grid row by row, feature = first one big then the rest in order. | userConfirmed | doc "in that order"; layout names |
| CL-4 | `gap` pixels separate screenshots and also surround the whole picture (outer margin equals the gap). | userConfirmed | doc "with `gap` pixels between them and around the edge"; caller exposes a "spacing" choice |
| CL-5 | Without fit, nothing is scaled: every placed rectangle has exactly its screenshot's width and height. | userConfirmed | header "By default nothing is scaled"; header "what the dialog shows is what gets saved" |
| CL-6 | Without fit, a smaller screenshot is centred in its cell (row: vertically, column: horizontally, grid: both, feature: the stack and the big one centred against the taller side), in whole pixels. | userConfirmed | header "sits in the middle of its cell"; centre helper doc "centres inner in outer, in whole pixels" |
| CL-7 | The composition size exactly encloses its placed items plus the gap margin; no placed rectangle overlaps another or leaves the canvas. | userConfirmed | Composition type; header "same numbers ... make the picture" requires a consistent canvas |
| CL-8 | Empty input gives an empty composition (0x0, nothing placed). | userConfirmed | explicit guard; name/signature handles `n === 0` for a dialog with nothing selected |
| CL-9 | With fit, nothing is made smaller: every screenshot is enlarged (or stays) so that no background shows except the gaps; row all same height (the tallest), column all same width (the widest). | userConfirmed | header "enlarged until they line up with the largest, leaving no background but the spacing. Nothing is ever made smaller"; composeFit doc |
| CL-10 | With fit, aspect ratio of each screenshot is preserved (within rounding to whole pixels). | domainRule | scaling a screenshot must not distort text; header says text must not become harder to read |
| CL-11 | With fit in grid, every row ends flush with the same total width, and with feature the two sides end up the same height; all rectangles use whole pixel sizes that add up exactly (no stray pixel gap at the end). | userConfirmed | comments "stretched ... so every row ends flush", "whichever side is shorter grows to the other's height"; splitExact doc "add up to exactly total" |
| CL-12 | A single screenshot composes to itself plus margin in every layout. | domainRule | combining one picture is a degenerate case that must not distort it; layoutsFor offers row/column for n=1 |

## Outcomes
- Combine dialog preview geometry equals the geometry used to render the saved image.

## No clear intent (not to be tested)
- Which rounding direction is used for sub-pixel enlargements, beyond "whole pixels and sums exact" (CL-11).
- Which cell a non-last screenshot takes when rounding leaves a remainder (only "last takes the rounding").
- Behaviour with zero-size screenshots or negative gap; `feature` with only one screenshot (unreachable from layoutsFor).
- Exactness of the 2x2/3x2 grid for n beyond 9 (only 4-9 documented).
