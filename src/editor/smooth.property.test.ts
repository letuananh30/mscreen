import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { chaikin, finishStroke, simplify, stabilize } from "./smooth";

const coord = fc.double({ min: -5000, max: 5000, noNaN: true });
const stroke = fc
  .array(fc.tuple(coord, coord), { minLength: 2, maxLength: 60 })
  .map((ps) => ps.flatMap(([x, y]) => [x, y]));
const zoom = fc.double({ min: 0.1, max: 16, noNaN: true });

describe("stabilize, for any cursor", () => {
  it("SM-1: the point lies between the previous point and the cursor on both axes", () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, fc.double({ min: 0, max: 1, noNaN: true }), (px, py, rx, ry, a) => {
        const p = stabilize({ x: px, y: py }, { x: rx, y: ry }, a);
        const eps = 1e-6;
        expect(p.x).toBeGreaterThanOrEqual(Math.min(px, rx) - eps);
        expect(p.x).toBeLessThanOrEqual(Math.max(px, rx) + eps);
        expect(p.y).toBeGreaterThanOrEqual(Math.min(py, ry) - eps);
        expect(p.y).toBeLessThanOrEqual(Math.max(py, ry) + eps);
      }),
    );
  });

  it("SM-1: the default amount also trails the cursor", () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, (px, py, rx, ry) => {
        const p = stabilize({ x: px, y: py }, { x: rx, y: ry });
        const eps = 1e-6;
        expect(p.x).toBeGreaterThanOrEqual(Math.min(px, rx) - eps);
        expect(p.x).toBeLessThanOrEqual(Math.max(px, rx) + eps);
        expect(p.y).toBeGreaterThanOrEqual(Math.min(py, ry) - eps);
        expect(p.y).toBeLessThanOrEqual(Math.max(py, ry) + eps);
      }),
    );
  });

  it("SM-2: amount 0 is the cursor and amount 1 is the previous point", () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, (px, py, rx, ry) => {
        const raw = stabilize({ x: px, y: py }, { x: rx, y: ry }, 0);
        const held = stabilize({ x: px, y: py }, { x: rx, y: ry }, 1);
        expect(raw.x).toBeCloseTo(rx, 6);
        expect(raw.y).toBeCloseTo(ry, 6);
        expect(held.x).toBeCloseTo(px, 6);
        expect(held.y).toBeCloseTo(py, 6);
      }),
    );
  });
});

describe("simplify, for any stroke", () => {
  it("SM-6: the ends are kept and every kept point is an original point", () => {
    fc.assert(
      fc.property(stroke, fc.double({ min: 0, max: 50, noNaN: true }), (pts, eps) => {
        const out = simplify(pts, eps);
        expect(out.slice(0, 2)).toEqual(pts.slice(0, 2));
        expect(out.slice(-2)).toEqual(pts.slice(-2));
        expect(out.length).toBeLessThanOrEqual(pts.length);
        const originals = new Set<string>();
        for (let i = 0; i < pts.length; i += 2) originals.add(`${pts[i]},${pts[i + 1]}`);
        for (let i = 0; i < out.length; i += 2) expect(originals.has(`${out[i]},${out[i + 1]}`)).toBe(true);
      }),
    );
  });

  it("SM-7: the input is not altered", () => {
    fc.assert(
      fc.property(stroke, fc.double({ min: 0, max: 50, noNaN: true }), (pts, eps) => {
        const copy = [...pts];
        simplify(pts, eps);
        expect(pts).toEqual(copy);
      }),
    );
  });
});

describe("chaikin, for any stroke", () => {
  it("SM-8: the result stays within the bounding box of the input", () => {
    fc.assert(
      fc.property(stroke, (pts) => {
        const xs = pts.filter((_, i) => i % 2 === 0);
        const ys = pts.filter((_, i) => i % 2 === 1);
        const eps = 1e-6;
        const out = chaikin(pts);
        for (let i = 0; i < out.length; i += 2) {
          expect(out[i]).toBeGreaterThanOrEqual(Math.min(...xs) - eps);
          expect(out[i]).toBeLessThanOrEqual(Math.max(...xs) + eps);
          expect(out[i + 1]).toBeGreaterThanOrEqual(Math.min(...ys) - eps);
          expect(out[i + 1]).toBeLessThanOrEqual(Math.max(...ys) + eps);
        }
      }),
    );
  });

  it("SM-3: both ends stay where they were", () => {
    fc.assert(
      fc.property(stroke, (pts) => {
        const out = chaikin(pts);
        expect(out.slice(0, 2)).toEqual(pts.slice(0, 2));
        expect(out.slice(-2)).toEqual(pts.slice(-2));
      }),
    );
  });
});

describe("finishStroke, for any stroke", () => {
  it("SM-3: the ends stay within 0.01 px of where the user began and ended", () => {
    fc.assert(
      fc.property(stroke, zoom, (pts, z) => {
        const out = finishStroke(pts, z);
        expect(Math.abs(out[0] - pts[0])).toBeLessThanOrEqual(0.01);
        expect(Math.abs(out[1] - pts[1])).toBeLessThanOrEqual(0.01);
        expect(Math.abs(out[out.length - 2] - pts[pts.length - 2])).toBeLessThanOrEqual(0.01);
        expect(Math.abs(out[out.length - 1] - pts[pts.length - 1])).toBeLessThanOrEqual(0.01);
      }),
    );
  });

  it("SM-12: every coordinate is a multiple of 0.01", () => {
    fc.assert(
      fc.property(stroke, zoom, (pts, z) => {
        for (const v of finishStroke(pts, z)) expect(Math.abs(v * 100 - Math.round(v * 100))).toBeLessThan(1e-6);
      }),
    );
  });
});
