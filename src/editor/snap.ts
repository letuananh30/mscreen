// Snapping for box shapes in the editor: while a box is drawn, resized or moved, its edges and centre
// snap to the edges and centres of the other boxes and of the image, and its width or height snaps to
// another box's. Pure geometry in image pixels, so it can be checked without a canvas.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A line the box lines up with, in image pixels: vertical lines sit at x = pos, from y = from to y = to. */
export interface LineGuide {
  kind: "line";
  vertical: boolean;
  pos: number;
  from: number;
  to: number;
}

/** Boxes that now have the same width (or height): each gets a measure with the value. */
export interface SizeGuide {
  kind: "size";
  axis: "width" | "height";
  value: number;
  boxes: Box[];
}

export type Guide = LineGuide | SizeGuide;

/** Which edges follow the pointer while resizing or drawing. */
export interface Edges {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

interface Axis {
  start: (b: Box) => number;
  size: (b: Box) => number;
  /** The other axis, for the extent of a line guide. */
  crossStart: (b: Box) => number;
  crossSize: (b: Box) => number;
  vertical: boolean;
  sizeName: "width" | "height";
}

const X: Axis = {
  start: (b) => b.x,
  size: (b) => b.width,
  crossStart: (b) => b.y,
  crossSize: (b) => b.height,
  vertical: true,
  sizeName: "width",
};
const Y: Axis = {
  start: (b) => b.y,
  size: (b) => b.height,
  crossStart: (b) => b.x,
  crossSize: (b) => b.width,
  vertical: false,
  sizeName: "height",
};

/** Start, centre and end of a box along an axis. */
const stops = (a: Axis, b: Box) => [a.start(b), a.start(b) + a.size(b) / 2, a.start(b) + a.size(b)];

interface Hit {
  /** How far the moving edge travels to snap. */
  shift: number;
  size?: number;
}

const better = (a: Hit | null, b: Hit | null) => (!a ? b : !b ? a : Math.abs(b.shift) < Math.abs(a.shift) ? b : a);

/** The nearest stop of the references to any of `points`, within `tolerance`. */
function nearestStop(a: Axis, points: number[], refs: Box[], tolerance: number): Hit | null {
  let best: Hit | null = null;
  for (const ref of refs) {
    for (const pos of stops(a, ref)) {
      for (const p of points) {
        const shift = pos - p;
        if (Math.abs(shift) <= tolerance) best = better(best, { shift });
      }
    }
  }
  return best;
}

/** Every line the box now sits on, so two references lined up at once both show. */
function linesOn(a: Axis, box: Box, refs: Box[]): LineGuide[] {
  const out: LineGuide[] = [];
  for (const p of stops(a, box)) {
    const hits = refs.filter((r) => stops(a, r).some((s) => Math.abs(s - p) < 0.5));
    if (hits.length) {
      const from = Math.min(a.crossStart(box), ...hits.map(a.crossStart));
      const to = Math.max(a.crossStart(box) + a.crossSize(box), ...hits.map((r) => a.crossStart(r) + a.crossSize(r)));
      out.push({ kind: "line", vertical: a.vertical, pos: p, from, to });
    }
  }
  return out;
}

function sizeGuide(a: Axis, box: Box, refs: Box[]): SizeGuide | null {
  const same = refs.filter((r) => Math.abs(a.size(r) - a.size(box)) < 0.5);
  return same.length ? { kind: "size", axis: a.sizeName, value: Math.round(a.size(box)), boxes: [box, ...same] } : null;
}

/** The point where a new box starts, moved onto a nearby edge or centre line of a reference. */
export function snapPoint(p: { x: number; y: number }, refs: Box[], tolerance: number): { x: number; y: number } {
  const dx = nearestStop(X, [p.x], refs, tolerance)?.shift ?? 0;
  const dy = nearestStop(Y, [p.y], refs, tolerance)?.shift ?? 0;
  return { x: p.x + dx, y: p.y + dy };
}

/** Moves the box so its left, centre or right (and top, middle or bottom) lines up with a reference. */
export function snapMove(box: Box, refs: Box[], tolerance: number): { box: Box; guides: Guide[] } {
  const dx = nearestStop(X, stops(X, box), refs, tolerance)?.shift ?? 0;
  const dy = nearestStop(Y, stops(Y, box), refs, tolerance)?.shift ?? 0;
  const out = { ...box, x: box.x + dx, y: box.y + dy };
  return { box: out, guides: [...linesOn(X, out, refs), ...linesOn(Y, out, refs)] };
}

/**
 * Resizes the box so each edge that follows the pointer either lines up with a reference or makes the
 * box as wide (or tall) as one, whichever is nearer. The edges opposite stay where they are.
 */
export function snapResize(box: Box, edges: Edges, refs: Box[], tolerance: number): { box: Box; guides: Guide[] } {
  let out = { ...box };
  const guides: Guide[] = [];
  for (const [a, low, high] of [
    [X, edges.left, edges.right],
    [Y, edges.top, edges.bottom],
  ] as const) {
    // Both edges move when the whole box moves; one edge only for a resize along this axis.
    if (low === high) continue;
    const start = a.start(out);
    const end = start + a.size(out);
    const moving = high ? end : start;
    const fixed = high ? start : end;
    let hit = nearestStop(a, [moving], refs, tolerance);
    for (const ref of refs) {
      const target = high ? fixed + a.size(ref) : fixed - a.size(ref);
      const shift = target - moving;
      if (Math.abs(shift) <= tolerance && a.size(ref) > 0) hit = better(hit, { shift, size: a.size(ref) });
    }
    if (!hit) continue;
    const edge = moving + hit.shift;
    const [s, e] = high ? [fixed, edge] : [edge, fixed];
    out = a === X ? { ...out, x: s, width: e - s } : { ...out, y: s, height: e - s };
  }
  // Show everything the box now matches, snapped or already in place: edges and centres that line up
  // (a box started on another's edge shows it too) and sizes equal to another box.
  for (const [a, low, high] of [
    [X, edges.left, edges.right],
    [Y, edges.top, edges.bottom],
  ] as const) {
    if (low === high) continue;
    guides.push(...linesOn(a, out, refs));
    const same = sizeGuide(a, out, refs);
    if (same) guides.push(same);
  }
  return { box: out, guides };
}
