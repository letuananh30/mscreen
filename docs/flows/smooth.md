# Flow: smooth
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/editor/smooth.ts). Points are flat `[x0,y0,x1,y1,...]` arrays in image pixels:
  - `stabilize(prev: Pt, raw: Pt, amount?: number): Pt` (live, while drawing)
  - `finishStroke(points: number[], zoom: number): number[]` (when the pen is released)
  - helpers: `simplify(points, epsilon)`, `chaikin(points, passes?)`, `splineResample(points, spacing)`, `movingAverage(points, radius)`
- Callers: EditorStage.tsx (stabilize per pointer move, finishStroke on pen release). Doc comment: "Freehand stroke smoothing for the pen tool".

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| SM-1 | While drawing, the point added trails the cursor: it lies between the previous point and the raw cursor, never beyond the cursor, to damp hand jitter. | userConfirmed | doc comment "pulls the cursor toward the previous point, damping hand jitter"; constant doc "how far each new point lags behind the cursor"; caller feeds previous + raw point |
| SM-2 | Stabilize amount 0 means raw input (point equals the cursor); amount 1 means the point never moves from the previous one. | userConfirmed | constant doc "0 = raw input, 1 = never moves"; parameter name `amount` |
| SM-3 | A finished stroke keeps its start and end points where the user began and ended (to within the 0.01 px trim); smoothing never shortens or shifts the stroke ends. | userConfirmed | docs of chaikin ("keeping both ends where they were") and movingAverage ("first and last points stay put"); finishStroke doc |
| SM-4 | Smoothing removes hand jitter: a noisy line becomes visibly less wobbly (smaller total deviation from its overall path) while staying near where the user drew it. | userConfirmed | finishStroke doc "hand jitter averaged out"; SMOOTH_RADIUS doc "wobble ... is hand jitter"; commit "smoother pen" |
| SM-5 | A very long stroke must be processed without failure (no stack overflow). | userConfirmed | comment "so a very long stroke cannot overflow the call stack"; name simplify used for freehand input of arbitrary length |
| SM-6 | Simplification thins points: a straight run of collinear points collapses to its two ends; any point farther than the tolerance from the simplified line is kept. Ends are always kept. | userConfirmed | simplify doc (Ramer-Douglas-Peucker, "drops points within epsilon ... ends are kept"); finishStroke doc "points thinned" |
| SM-7 | Simplification does not alter input and returns the same points for 1 or 2 point inputs. | userConfirmed | name/signature returns new array; doc "ends are kept" (a stroke of <=2 points has nothing to drop) |
| SM-8 | Corner rounding: sharp corners are cut so the result has more points and no sharp corner, yet stays within the original shape's extent (never overshoots outside its bounding box). Fewer than 3 points are returned unchanged. | userConfirmed | chaikin doc "rounds every corner"; name "corner cutting" is a known algorithm with the convex-hull property |
| SM-9 | A fast stroke made of few, far-apart samples is densified along a curve, not left as a polygon: output has more points than input, points are about the requested spacing apart, and the curve passes through every original sample and does not loop or overshoot between them (each stretch stays between the two samples it joins). | userConfirmed | splineResample doc "A curve rather than straight joins ... never loops or overshoots"; user chose 2026-12-15 to fix the code after a measured 5.65 px overshoot on a 100 px rise; finishStroke "evenly resampled" constant doc |
| SM-10 | Resampling keeps the stroke's first and last points, ignores repeated identical points, and returns the points as-is (de-duplicated) when there are fewer than 3 or spacing is not positive. | userConfirmed | doc "densifies ... roughly every spacing px"; guard clause visible only as behaviour so paired with name "resample" and caller passing zoom-derived spacing |
| SM-11 | Detail is judged in screen pixels, so the result at higher zoom keeps finer detail than at lower zoom (spacing and tolerance are expressed in screen pixels, converted to image pixels by zoom). | userConfirmed | constants named `*_SCREEN_PX` with docs "in screen pixels"; finishStroke takes `zoom` and caller passes view.zoom |
| SM-12 | Output coordinates are trimmed to two decimals (0.01 px) so saved strokes stay compact. | userConfirmed | finishStroke doc "trimmed to 0.01 px"; saved into capture documents |
| SM-13 | Moving average blends neighbours with nearer points counting more, so a constant or straight, evenly spaced input is unchanged and radius 0 returns the input. | userConfirmed | doc "Triangular moving average"; smoothing must not distort already smooth input |

## Outcomes
- A hand-drawn pen stroke is a smooth, compact polyline whose ends match what the user drew.
- Live preview while drawing lags slightly behind the cursor.

## No clear intent (not to be tested)
- Exact values of STABILIZE (0.35), RESAMPLE_SCREEN_PX (2), SMOOTH_RADIUS (4), SIMPLIFY_SCREEN_PX (0.5), CHAIKIN_PASSES (2): tuning constants, only the documented meaning is a rule.
- Exact weights/handling of the 2 Chaikin passes and exact output point count.
- Behaviour of malformed input (odd-length arrays, NaN).
