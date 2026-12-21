import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CombineLayout, compose, gridColumns } from "./combineLayout";

const layout = fc.constantFrom<CombineLayout>("row", "column", "grid", "feature");
const size = fc.record({ width: fc.integer({ min: 20, max: 600 }), height: fc.integer({ min: 20, max: 600 }) });
const sizes = fc.array(size, { minLength: 1, maxLength: 9 });
const gap = fc.integer({ min: 0, max: 40 });

const layoutFor = (l: CombineLayout, n: number): CombineLayout => {
  if (n < 3 && (l === "grid" || l === "feature")) return "row";
  return l;
};

describe("compose, for any screenshots and layout", () => {
  it("CL-5: without fit every placed rectangle has its screenshot's size, in the given order", () => {
    fc.assert(
      fc.property(sizes, layout, gap, (ss, l, g) => {
        const c = compose(ss, layoutFor(l, ss.length), g);
        expect(c.placed).toHaveLength(ss.length);
        c.placed.forEach((p, i) => {
          expect(p.width).toBe(ss[i].width);
          expect(p.height).toBe(ss[i].height);
        });
      }),
    );
  });

  it("CL-7: nothing overlaps and nothing leaves the canvas, whole pixels throughout", () => {
    fc.assert(
      fc.property(sizes, layout, gap, fc.boolean(), (ss, l, g, fit) => {
        const c = compose(ss, layoutFor(l, ss.length), g, fit);
        for (const p of c.placed) {
          expect(p.x).toBeGreaterThanOrEqual(g);
          expect(p.y).toBeGreaterThanOrEqual(g);
          expect(p.x + p.width).toBeLessThanOrEqual(c.width - g);
          expect(p.y + p.height).toBeLessThanOrEqual(c.height - g);
          for (const v of [p.x, p.y, p.width, p.height]) expect(Number.isInteger(v)).toBe(true);
        }
        for (let i = 0; i < c.placed.length; i++) {
          for (let j = i + 1; j < c.placed.length; j++) {
            const a = c.placed[i];
            const b = c.placed[j];
            const apart =
              a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
            expect(apart).toBe(true);
          }
        }
      }),
    );
  });

  it("CL-4 and CL-7: in a row or column the canvas is exactly the items plus the gap margin", () => {
    fc.assert(
      fc.property(sizes, fc.constantFrom<CombineLayout>("row", "column"), gap, (ss, l, g) => {
        const c = compose(ss, l, g);
        const minX = Math.min(...c.placed.map((p) => p.x));
        const minY = Math.min(...c.placed.map((p) => p.y));
        const maxX = Math.max(...c.placed.map((p) => p.x + p.width));
        const maxY = Math.max(...c.placed.map((p) => p.y + p.height));
        expect([minX, minY]).toEqual([g, g]);
        expect([c.width - maxX, c.height - maxY]).toEqual([g, g]);
      }),
    );
  });

  it("CL-4: neighbours in a row or column are exactly one gap apart", () => {
    fc.assert(
      fc.property(sizes, fc.constantFrom<CombineLayout>("row", "column"), gap, (ss, l, g) => {
        const c = compose(ss, l, g);
        for (let i = 1; i < c.placed.length; i++) {
          const a = c.placed[i - 1];
          const b = c.placed[i];
          if (l === "row") expect(b.x - (a.x + a.width)).toBe(g);
          else expect(b.y - (a.y + a.height)).toBe(g);
        }
      }),
    );
  });

  it("CL-8: nothing in gives an empty composition", () => {
    fc.assert(
      fc.property(layout, gap, fc.boolean(), (l, g, fit) => {
        expect(compose([], l, g, fit)).toEqual({ width: 0, height: 0, placed: [] });
      }),
    );
  });

  it("CL-12: one screenshot composes to itself plus the margin", () => {
    fc.assert(
      fc.property(size, fc.constantFrom<CombineLayout>("row", "column", "grid"), gap, fc.boolean(), (sz, l, g, fit) => {
        expect(compose([sz], l, g, fit)).toEqual({
          width: sz.width + 2 * g,
          height: sz.height + 2 * g,
          placed: [{ x: g, y: g, ...sz }],
        });
      }),
    );
  });
});

describe("compose with fit, for any screenshots and layout", () => {
  it("CL-9: a row ends up all as tall as the tallest and a column all as wide as the widest", () => {
    fc.assert(
      fc.property(sizes, gap, (ss, g) => {
        const row = compose(ss, "row", g, true);
        const tallest = Math.max(...ss.map((x) => x.height));
        for (const p of row.placed) expect(p.height).toBe(tallest);
        expect(row.height).toBe(tallest + 2 * g);
        const col = compose(ss, "column", g, true);
        const widest = Math.max(...ss.map((x) => x.width));
        for (const p of col.placed) expect(p.width).toBe(widest);
        expect(col.width).toBe(widest + 2 * g);
      }),
    );
  });

  it("CL-9: no screenshot is ever made smaller", () => {
    fc.assert(
      fc.property(sizes, layout, gap, (ss, l, g) => {
        const c = compose(ss, layoutFor(l, ss.length), g, true);
        c.placed.forEach((p, i) => {
          expect(p.width).toBeGreaterThanOrEqual(ss[i].width);
          expect(p.height).toBeGreaterThanOrEqual(ss[i].height);
        });
      }),
    );
  });

  it("CL-10: in a row or column each screenshot keeps its aspect ratio to within one pixel of rounding", () => {
    fc.assert(
      fc.property(sizes, fc.constantFrom<CombineLayout>("row", "column"), gap, (ss, l, g) => {
        const c = compose(ss, l, g, true);
        c.placed.forEach((p, i) => {
          const { width: w, height: h } = ss[i];
          expect(Math.abs(p.width * h - p.height * w)).toBeLessThanOrEqual(w + h);
        });
      }),
    );
  });

  it("CL-11: in a grid every row ends flush on whole pixels", () => {
    fc.assert(
      fc.property(fc.array(size, { minLength: 4, maxLength: 9 }), gap, (ss, g) => {
        const c = compose(ss, "grid", g, true);
        const cols = gridColumns(ss.length);
        for (let start = 0; start < ss.length; start += cols) {
          const row = c.placed.slice(start, start + cols);
          const last = row[row.length - 1];
          expect(row[0].x).toBe(g);
          expect(last.x + last.width).toBe(c.width - g);
        }
      }),
    );
  });

  it("CL-11: in feature the big one and the stack are the same height", () => {
    fc.assert(
      fc.property(fc.array(size, { minLength: 3, maxLength: 6 }), gap, (ss, g) => {
        const c = compose(ss, "feature", g, true);
        const stack = c.placed.slice(1);
        expect(c.placed[0].height).toBe(c.height - 2 * g);
        expect(Math.min(...stack.map((p) => p.y))).toBe(g);
        expect(Math.max(...stack.map((p) => p.y + p.height))).toBe(c.height - g);
      }),
    );
  });
});
