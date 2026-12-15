import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Box, snapMove, snapPoint, snapResize } from "./snap";

const bigBox = fc.record({
  x: fc.integer({ min: -500, max: 500 }),
  y: fc.integer({ min: -500, max: 500 }),
  width: fc.integer({ min: 50, max: 300 }),
  height: fc.integer({ min: 50, max: 300 }),
});
const refs = fc.array(bigBox, { maxLength: 6 });
const tol = fc.integer({ min: 0, max: 10 });
const edges = fc.record({ left: fc.boolean(), right: fc.boolean(), top: fc.boolean(), bottom: fc.boolean() });
const lineX = (b: Box) => [b.x, b.x + b.width / 2, b.x + b.width];
const lineY = (b: Box) => [b.y, b.y + b.height / 2, b.y + b.height];
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe("snapPoint, for any references", () => {
  it("SN-1: each axis either stays or lands on a reference line", () => {
    fc.assert(
      fc.property(fc.integer({ min: -600, max: 800 }), fc.integer({ min: -600, max: 800 }), refs, tol, (x, y, rs, t) => {
        const r = snapPoint({ x, y }, rs, t);
        expect(r.x === x || rs.some((b) => lineX(b).includes(r.x))).toBe(true);
        expect(r.y === y || rs.some((b) => lineY(b).includes(r.y))).toBe(true);
      }),
    );
  });

  it("SN-2: the point never moves farther than the tolerance", () => {
    fc.assert(
      fc.property(fc.integer({ min: -600, max: 800 }), fc.integer({ min: -600, max: 800 }), refs, tol, (x, y, rs, t) => {
        const r = snapPoint({ x, y }, rs, t);
        expect(Math.abs(r.x - x)).toBeLessThanOrEqual(t + 1e-9);
        expect(Math.abs(r.y - y)).toBeLessThanOrEqual(t + 1e-9);
      }),
    );
  });

  it("SN-3: the result is as near as any reference line within tolerance", () => {
    fc.assert(
      fc.property(fc.integer({ min: -600, max: 800 }), refs, tol, (x, rs, t) => {
        const r = snapPoint({ x, y: 0 }, rs, t);
        const inRange = rs.flatMap(lineX).filter((l) => Math.abs(l - x) <= t);
        if (inRange.length > 0) {
          const best = Math.min(...inRange.map((l) => Math.abs(l - x)));
          expect(Math.abs(r.x - x)).toBeCloseTo(best, 9);
        } else {
          expect(r.x).toBe(x);
        }
      }),
    );
  });

  it("SN-11: it is deterministic and does not mutate its input", () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), refs, tol, (x, y, rs, t) => {
        const before = clone(rs);
        expect(snapPoint({ x, y }, rs, t)).toEqual(snapPoint({ x, y }, rs, t));
        expect(rs).toEqual(before);
      }),
    );
  });
});

describe("snapMove, for any box and references", () => {
  it("SN-4: the size never changes", () => {
    fc.assert(
      fc.property(bigBox, refs, tol, (b, rs, t) => {
        const r = snapMove(b, rs, t);
        expect(r.box.width).toBe(b.width);
        expect(r.box.height).toBe(b.height);
      }),
    );
  });

  it("SN-2: the box moves at most the tolerance on each axis", () => {
    fc.assert(
      fc.property(bigBox, refs, tol, (b, rs, t) => {
        const r = snapMove(b, rs, t);
        expect(Math.abs(r.box.x - b.x)).toBeLessThanOrEqual(t + 1e-9);
        expect(Math.abs(r.box.y - b.y)).toBeLessThanOrEqual(t + 1e-9);
      }),
    );
  });

  it("SN-11: with no references nothing changes and no guides appear", () => {
    fc.assert(
      fc.property(bigBox, tol, (b, t) => {
        expect(snapMove(b, [], t)).toEqual({ box: b, guides: [] });
      }),
    );
  });

  it("SN-11: it is deterministic and does not mutate its input", () => {
    fc.assert(
      fc.property(bigBox, refs, tol, (b, rs, t) => {
        const before = clone({ b, rs });
        expect(snapMove(b, rs, t)).toEqual(snapMove(b, rs, t));
        expect({ b, rs }).toEqual(before);
      }),
    );
  });
});

describe("snapResize, for any box, edges and references", () => {
  it("SN-6: the edges that do not follow the pointer stay exactly where they are", () => {
    fc.assert(
      fc.property(bigBox, edges, refs, tol, (b, e, rs, t) => {
        const r = snapResize(b, e, rs, t).box;
        if (e.left !== e.right) {
          if (e.left) expect(r.x + r.width).toBeCloseTo(b.x + b.width, 9);
          else expect(r.x).toBeCloseTo(b.x, 9);
        }
        if (e.top !== e.bottom) {
          if (e.top) expect(r.y + r.height).toBeCloseTo(b.y + b.height, 9);
          else expect(r.y).toBeCloseTo(b.y, 9);
        }
      }),
    );
  });

  it("SN-8: an axis with both or neither edge following is left alone", () => {
    fc.assert(
      fc.property(bigBox, edges, refs, tol, (b, e, rs, t) => {
        const r = snapResize(b, e, rs, t).box;
        if (e.left === e.right) {
          expect(r.x).toBe(b.x);
          expect(r.width).toBe(b.width);
        }
        if (e.top === e.bottom) {
          expect(r.y).toBe(b.y);
          expect(r.height).toBe(b.height);
        }
      }),
    );
  });

  it("SN-2: a following edge moves at most the tolerance", () => {
    fc.assert(
      fc.property(bigBox, edges, refs, tol, (b, e, rs, t) => {
        const r = snapResize(b, e, rs, t).box;
        expect(Math.abs(r.x - b.x)).toBeLessThanOrEqual(t + 1e-9);
        expect(Math.abs(r.x + r.width - (b.x + b.width))).toBeLessThanOrEqual(t + 1e-9);
        expect(Math.abs(r.y - b.y)).toBeLessThanOrEqual(t + 1e-9);
        expect(Math.abs(r.y + r.height - (b.y + b.height))).toBeLessThanOrEqual(t + 1e-9);
      }),
    );
  });

  it("SN-11: with no references nothing changes and no guides appear", () => {
    fc.assert(
      fc.property(bigBox, edges, tol, (b, e, t) => {
        expect(snapResize(b, e, [], t)).toEqual({ box: b, guides: [] });
      }),
    );
  });

  it("SN-11: it is deterministic and does not mutate its input", () => {
    fc.assert(
      fc.property(bigBox, edges, refs, tol, (b, e, rs, t) => {
        const before = clone({ b, e, rs });
        expect(snapResize(b, e, rs, t)).toEqual(snapResize(b, e, rs, t));
        expect({ b, e, rs }).toEqual(before);
      }),
    );
  });
});
