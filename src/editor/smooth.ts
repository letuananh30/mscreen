// Freehand stroke smoothing for the pen tool. Points are flat [x0, y0, x1, y1, …] arrays in image pixels.

export interface Pt {
  x: number;
  y: number;
}

/** How far each new point lags behind the cursor while drawing (0 = raw input, 1 = never moves). */
export const STABILIZE = 0.35;
/** Spacing of the evenly resampled stroke, in screen pixels. */
const RESAMPLE_SCREEN_PX = 2;
/** Moving-average reach on each side, in resampled points: wobble shorter than ~2×this×spacing is hand jitter. */
const SMOOTH_RADIUS = 4;
/** Simplification tolerance, in screen pixels, applied after the jitter is gone. */
const SIMPLIFY_SCREEN_PX = 0.5;
const CHAIKIN_PASSES = 2;

/** Pulls the cursor toward the previous point, damping hand jitter as the stroke is drawn. */
export function stabilize(prev: Pt, raw: Pt, amount = STABILIZE): Pt {
  return { x: prev.x + (raw.x - prev.x) * (1 - amount), y: prev.y + (raw.y - prev.y) * (1 - amount) };
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Ramer-Douglas-Peucker: drops points that lie within `epsilon` of the simplified line; ends are kept. */
export function simplify(points: number[], epsilon: number): number[] {
  const n = points.length / 2;
  if (n <= 2) return points.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  // Iterative, so a very long stroke cannot overflow the call stack.
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let worstDist = epsilon;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(points[i * 2], points[i * 2 + 1], points[a * 2], points[a * 2 + 1], points[b * 2], points[b * 2 + 1]);
      if (d > worstDist) {
        worst = i;
        worstDist = d;
      }
    }
    if (worst !== -1) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i * 2], points[i * 2 + 1]);
  return out;
}

/** Chaikin corner cutting: rounds every corner while keeping both ends of the stroke where they were. */
export function chaikin(points: number[], passes = CHAIKIN_PASSES): number[] {
  let pts = points;
  for (let p = 0; p < passes; p++) {
    const n = pts.length / 2;
    if (n < 3) return pts;
    const out = [pts[0], pts[1]];
    for (let i = 0; i < n - 1; i++) {
      const [ax, ay, bx, by] = [pts[i * 2], pts[i * 2 + 1], pts[i * 2 + 2], pts[i * 2 + 3]];
      out.push(0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by, 0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by);
    }
    out.push(pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
    pts = out;
  }
  return pts;
}

function lerp(a: Pt, b: Pt, ta: number, tb: number, t: number): Pt {
  const k = tb === ta ? 0 : (t - ta) / (tb - ta);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));

/**
 * Densifies the stroke along a centripetal Catmull-Rom spline, roughly every `spacing` px.
 * A curve rather than straight joins: a fast stroke arrives as few, far-apart samples, and joining them
 * straight would leave a polygon. The centripetal form never loops, and each stretch is kept between the two
 * samples it joins, so the curve never overshoots them.
 */
export function splineResample(points: number[], spacing: number): number[] {
  const pts: Pt[] = [];
  for (let i = 0; i < points.length; i += 2) {
    const p = { x: points[i], y: points[i + 1] };
    const last = pts[pts.length - 1];
    if (!last || last.x !== p.x || last.y !== p.y) pts.push(p);
  }
  const n = pts.length;
  if (n < 3 || spacing <= 0) return pts.flatMap((p) => [p.x, p.y]);
  // Mirrored ghost points give the first and last segments a direction to curve from.
  const ext = [
    { x: 2 * pts[0].x - pts[1].x, y: 2 * pts[0].y - pts[1].y },
    ...pts,
    { x: 2 * pts[n - 1].x - pts[n - 2].x, y: 2 * pts[n - 1].y - pts[n - 2].y },
  ];
  const out = [pts[0].x, pts[0].y];
  for (let i = 1; i < ext.length - 2; i++) {
    const [p0, p1, p2, p3] = [ext[i - 1], ext[i], ext[i + 1], ext[i + 2]];
    const t0 = 0;
    const t1 = t0 + Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const t2 = t1 + Math.sqrt(Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const t3 = t2 + Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y));
    const steps = Math.max(1, Math.ceil(Math.hypot(p2.x - p1.x, p2.y - p1.y) / spacing));
    for (let s = 1; s <= steps; s++) {
      const t = t1 + ((t2 - t1) * s) / steps;
      const a1 = lerp(p0, p1, t0, t1, t);
      const a2 = lerp(p1, p2, t1, t2, t);
      const a3 = lerp(p2, p3, t2, t3, t);
      const b1 = lerp(a1, a2, t0, t2, t);
      const b2 = lerp(a2, a3, t1, t3, t);
      const c = lerp(b1, b2, t1, t2, t);
      // The centripetal form avoids loops but can still bulge past a sample where the stroke levels off.
      out.push(clamp(c.x, p1.x, p2.x), clamp(c.y, p1.y, p2.y));
    }
  }
  return out;
}

/** Triangular moving average; the window shrinks toward the ends so the first and last points stay put. */
export function movingAverage(points: number[], radius: number): number[] {
  const n = points.length / 2;
  const out = new Array<number>(points.length);
  for (let i = 0; i < n; i++) {
    const r = Math.min(radius, i, n - 1 - i);
    let sx = 0;
    let sy = 0;
    let sw = 0;
    for (let k = -r; k <= r; k++) {
      const w = r + 1 - Math.abs(k);
      sx += points[(i + k) * 2] * w;
      sy += points[(i + k) * 2 + 1] * w;
      sw += w;
    }
    out[i * 2] = sx / sw;
    out[i * 2 + 1] = sy / sw;
  }
  return out;
}

/** The finished stroke: hand jitter averaged out, points thinned, corners rounded, trimmed to 0.01 px. */
export function finishStroke(points: number[], zoom: number): number[] {
  const even = splineResample(points, RESAMPLE_SCREEN_PX / zoom);
  const steady = movingAverage(even, SMOOTH_RADIUS);
  const smooth = chaikin(simplify(steady, SIMPLIFY_SCREEN_PX / zoom));
  return smooth.map((v) => Math.round(v * 100) / 100);
}
