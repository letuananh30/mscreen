import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { intersect, normRect, snapAngle, squareCorner } from "./geometry";

// Pointer positions on a canvas: finite, and within any screen mscreen can capture.
const coord = fc.double({ min: -20_000, max: 20_000, noNaN: true });
const size = fc.integer({ min: 0, max: 20_000 });

describe("geometry, for any pointer positions", () => {
  it("normRect has no negative side, whichever way the drag went", () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, (x1, y1, x2, y2) => {
        const r = normRect(x1, y1, x2, y2);
        expect(r.width).toBeGreaterThanOrEqual(0);
        expect(r.height).toBeGreaterThanOrEqual(0);
        expect(normRect(x2, y2, x1, y1)).toEqual(r);
      }),
    );
  });

  it("squareCorner gives a square at least as large as the drag", () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, (x1, y1, x2, y2) => {
        const [x, y] = squareCorner(x1, y1, x2, y2);
        const w = Math.abs(x - x1);
        const h = Math.abs(y - y1);
        expect(w).toBeCloseTo(h, 6);
        expect(w).toBeGreaterThanOrEqual(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) - 1e-6);
      }),
    );
  });

  it("snapAngle keeps the length and lands on a 45 degree direction", () => {
    fc.assert(
      fc.property(coord, coord, coord, coord, (x1, y1, x2, y2) => {
        const [x, y] = snapAngle(x1, y1, x2, y2);
        const len = Math.hypot(x2 - x1, y2 - y1);
        expect(Math.hypot(x - x1, y - y1)).toBeCloseTo(len, 6);
        if (len > 1) {
          const steps = Math.atan2(y - y1, x - x1) / (Math.PI / 4);
          expect(steps).toBeCloseTo(Math.round(steps), 6);
        }
      }),
    );
  });

  it("intersect never reaches outside the image", () => {
    fc.assert(
      fc.property(coord, coord, size, size, size, size, (x, y, width, height, imageWidth, imageHeight) => {
        const r = intersect({ x, y, width, height }, imageWidth, imageHeight);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.width).toBeGreaterThanOrEqual(0);
        expect(r.height).toBeGreaterThanOrEqual(0);
        if (r.width > 0) expect(r.x + r.width).toBeLessThanOrEqual(imageWidth + 1e-9);
        if (r.height > 0) expect(r.y + r.height).toBeLessThanOrEqual(imageHeight + 1e-9);
      }),
    );
  });
});
