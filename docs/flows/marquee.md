# Flow: marquee
- Origin: new feature (PR #39, "the library's drag-to-select"); Source of rules: user confirmation and the Windows Explorer convention, approved by user 2026-12-22
- Actors / entry points (src/library/useMarquee.ts):
  - `useMarquee(selection, onSelect) -> { box, onPointerDown, consumeDrag }`, used on the library's scrolling list
  - `pathsUnder(host, box): string[]`, the items marked `data-path` that the box touches
- Callers: Library.tsx (the capture grid).

## Rules
| ID | Rule (purpose) | Source | Basis |
|---|---|---|---|
| MQ-1 | Dragging on the blank of the list draws a box; every capture the box touches is selected, and the selection follows the box while it is dragged. | userConfirmed | PR notes: drag-to-select |
| MQ-2 | A press on a capture card, not on the blank, never starts a box: that is the card's own drag. Only the left button starts a box, and a press on the list's scrollbar does not. | userConfirmed | PR notes; Explorer |
| MQ-3 | A press that barely moves (under a few pixels) is a click, not a drag: no box shows and the click still clears the selection. | domainRule | Explorer: a click on the blank clears |
| MQ-4 | With Ctrl (Cmd on a Mac) held at the start, the box adds to the selection there was before; without it, the box replaces the selection. | domainRule | Explorer |
| MQ-5 | The click the browser sends when a drag ends does not clear the selection; only that one click is ignored. | userConfirmed | follows MQ-1 |
| MQ-6 | The box goes away when the button is released, the press is cancelled, or the window loses focus; the selection it made stays. | userConfirmed | follows MQ-1 |
| MQ-7 | While the pointer rests near the top or bottom edge of the list during a drag, the list scrolls on its own (faster nearer the edge, up to a limit) and the box grows to reach captures out of view. | domainRule | Explorer |
| MQ-8 | The box is anchored in the list's content, so scrolling during a drag keeps its start where it was. | domainRule | Explorer |
| MQ-9 | The selection is reported only when it changes, not again on every pointer move with the same result. | userConfirmed | performance: the whole library re-renders per report |

## Outcomes
- Several captures can be selected at once by dragging across them, as in Explorer.

## Not tested
- Exact pixel thresholds (drag distance, edge band, scroll step); only "small", "near" and "limited".
