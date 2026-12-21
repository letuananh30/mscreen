import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Shape } from "../types";
import { copiesOf } from "./annotationClipboard";

const area = { x: 0, y: 0, width: 400, height: 300 };
const boxes = fc
  .uniqueArray(fc.tuple(fc.integer({ min: -800, max: 1200 }), fc.integer({ min: -800, max: 1200 }), fc.integer({ min: 5, max: 80 }), fc.integer({ min: 5, max: 80 })), {
    minLength: 1,
    maxLength: 6,
    selector: (t) => `${t[0]},${t[1]}`,
  })
  .map((ts): Shape[] =>
    ts.map(([x, y, width, height], i) => ({ id: `src${i}`, type: "rect", x, y, width, height, stroke: "#123456", strokeWidth: 3 })),
  );
const offset = fc.integer({ min: 1, max: 160 });

const bounds = (ss: Shape[]) => {
  const b = ss as unknown as { x: number; y: number; width: number; height: number }[];
  return {
    left: Math.min(...b.map((s) => s.x)),
    top: Math.min(...b.map((s) => s.y)),
    right: Math.max(...b.map((s) => s.x + s.width)),
    bottom: Math.max(...b.map((s) => s.y + s.height)),
  };
};

describe("copiesOf, for any annotations", () => {
  it("AC-1: copies have unique new ids and the originals are untouched", () => {
    fc.assert(
      fc.property(boxes, offset, (src, off) => {
        const before = JSON.parse(JSON.stringify(src));
        const copies = copiesOf(src, off, area, src);
        expect(copies).toHaveLength(src.length);
        const ids = copies.map((c) => c.id);
        expect(new Set(ids).size).toBe(ids.length);
        for (const id of ids) expect(src.some((s) => s.id === id)).toBe(false);
        expect(src).toEqual(before);
      }),
    );
  });

  it("AC-3: copies keep their look, size and relative arrangement", () => {
    fc.assert(
      fc.property(boxes, offset, (src, off) => {
        const copies = copiesOf(src, off, area, src) as unknown as { x: number; y: number; width: number; height: number; stroke: string }[];
        const s = src as unknown as typeof copies;
        copies.forEach((c, i) => {
          expect(c.width).toBe(s[i].width);
          expect(c.height).toBe(s[i].height);
          expect(c.stroke).toBe(s[i].stroke);
          expect(c.x - copies[0].x).toBeCloseTo(s[i].x - s[0].x, 9);
          expect(c.y - copies[0].y).toBeCloseTo(s[i].y - s[0].y, 9);
        });
      }),
    );
  });

  it("AC-2 and AC-5: a group still partly inside the area is moved by exactly the offset", () => {
    fc.assert(
      fc.property(boxes, offset, (src, off) => {
        const b = bounds(src);
        const inside =
          b.left + off < area.x + area.width - 1 &&
          b.right + off > area.x + 1 &&
          b.top + off < area.y + area.height - 1 &&
          b.bottom + off > area.y + 1;
        fc.pre(inside);
        const copies = copiesOf(src, off, area, src) as unknown as { x: number; y: number }[];
        const s = src as unknown as typeof copies;
        copies.forEach((c, i) => {
          expect(c.x).toBeCloseTo(s[i].x + off, 9);
          expect(c.y).toBeCloseTo(s[i].y + off, 9);
        });
      }),
    );
  });

  it("AC-4: a group entirely outside that fits the area is centred in it", () => {
    fc.assert(
      fc.property(boxes, offset, (src, off) => {
        const b = bounds(src);
        const outside =
          b.left + off > area.x + area.width + 1 ||
          b.right + off < area.x - 1 ||
          b.top + off > area.y + area.height + 1 ||
          b.bottom + off < area.y - 1;
        fc.pre(outside && b.right - b.left <= area.width && b.bottom - b.top <= area.height);
        const after = bounds(copiesOf(src, off, area, src));
        expect((after.left + after.right) / 2).toBeCloseTo(area.x + area.width / 2, 0);
        expect((after.top + after.bottom) / 2).toBeCloseTo(area.y + area.height / 2, 0);
      }),
    );
  });
});
