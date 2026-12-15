import { describe, expect, it } from "vitest";
import { compose, gridColumns, layoutsFor } from "./combineLayout";

const s = (width: number, height: number) => ({ width, height });
const all = ["row", "column", "grid", "feature"] as const;

describe("layoutsFor", () => {
  it.each([1, 2])("CL-1: with %d screenshot(s) only row and column are offered", (n) => {
    expect([...layoutsFor(n)].sort()).toEqual(["column", "row"]);
  });

  it.each([3, 4, 5, 9])("CL-1: with %d screenshots row, column, grid and feature are offered", (n) => {
    expect([...layoutsFor(n)].sort()).toEqual(["column", "feature", "grid", "row"]);
  });
});

describe("gridColumns", () => {
  it.each([
    [4, 2],
    [5, 3],
    [6, 3],
    [7, 3],
    [8, 3],
    [9, 3],
  ])("CL-2: %d screenshots use %d columns", (n, cols) => {
    expect(gridColumns(n)).toBe(cols);
  });
});

describe("compose, order", () => {
  it("CL-3: a row runs left to right in the given order", () => {
    // gap 10: x = 10, 10+100+10 = 120, 120+80+10 = 210; width 10+100+10+80+10+60+10 = 280; height 50+20 = 70
    const c = compose([s(100, 50), s(80, 50), s(60, 50)], "row", 10);
    expect(c.placed.map((p) => p.x)).toEqual([10, 120, 210]);
    expect(c.placed.map((p) => p.y)).toEqual([10, 10, 10]);
    expect(c).toMatchObject({ width: 280, height: 70 });
  });

  it("CL-3: a column runs top to bottom in the given order", () => {
    // gap 4: y = 4, 4+50+4 = 58, 58+30+4 = 92; height 4+50+4+30+4+20+4 = 116; width 100+8 = 108
    const c = compose([s(100, 50), s(100, 30), s(100, 20)], "column", 4);
    expect(c.placed.map((p) => p.y)).toEqual([4, 58, 92]);
    expect(c.placed.map((p) => p.x)).toEqual([4, 4, 4]);
    expect(c).toMatchObject({ width: 108, height: 116 });
  });

  it("CL-3: four screenshots in a grid fill two rows of two, row by row", () => {
    const c = compose([s(40, 30), s(40, 30), s(40, 30), s(40, 30)], "grid", 0);
    expect(c.placed.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [40, 0],
      [0, 30],
      [40, 30],
    ]);
    expect(c).toMatchObject({ width: 80, height: 60 });
  });

  it("CL-3: six screenshots in a grid fill two rows of three, row by row", () => {
    const c = compose(Array.from({ length: 6 }, () => s(10, 10)), "grid", 0);
    expect(c.placed.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [10, 0],
      [20, 0],
      [0, 10],
      [10, 10],
      [20, 10],
    ]);
    expect(c).toMatchObject({ width: 30, height: 20 });
  });

  it("CL-3: in feature the first is the big one and the rest follow in order top to bottom", () => {
    const c = compose([s(200, 100), s(50, 20), s(50, 20), s(50, 20)], "feature", 5);
    const [, a, b, d] = c.placed;
    expect(a.y).toBeLessThan(b.y);
    expect(b.y).toBeLessThan(d.y);
    expect(c.placed[0].x).not.toBe(a.x);
    expect(c.placed[0]).toMatchObject({ width: 200, height: 100 });
  });
});

describe("compose, gap", () => {
  it("CL-4: the gap surrounds the picture and separates the screenshots in a row", () => {
    // width 8+100+8+100+8 = 224, height 50+16 = 66
    const c = compose([s(100, 50), s(100, 50)], "row", 8);
    expect(c.placed[0]).toMatchObject({ x: 8, y: 8 });
    expect(c.placed[1].x).toBe(8 + 100 + 8);
    expect(c).toMatchObject({ width: 224, height: 66 });
  });

  it("CL-4: the gap surrounds the picture and separates the screenshots in a column", () => {
    const c = compose([s(100, 50), s(100, 50)], "column", 8);
    expect(c.placed[0]).toMatchObject({ x: 8, y: 8 });
    expect(c.placed[1].y).toBe(8 + 50 + 8);
    expect(c).toMatchObject({ width: 116, height: 124 });
  });

  it("CL-4: in a grid the gap separates both columns and rows and surrounds the picture", () => {
    // 2x2 of 40x30 with gap 6: width 6+40+6+40+6 = 98, height 6+30+6+30+6 = 78
    const c = compose([s(40, 30), s(40, 30), s(40, 30), s(40, 30)], "grid", 6);
    expect(c.placed.map((p) => [p.x, p.y])).toEqual([
      [6, 6],
      [52, 6],
      [6, 42],
      [52, 42],
    ]);
    expect(c).toMatchObject({ width: 98, height: 78 });
  });

  it("CL-4: with a zero gap the screenshots touch", () => {
    const c = compose([s(30, 30), s(30, 30)], "row", 0);
    expect(c.placed.map((p) => p.x)).toEqual([0, 30]);
    expect(c).toMatchObject({ width: 60, height: 30 });
  });
});

describe("compose, without fit", () => {
  it.each(all)("CL-5: %s keeps every screenshot at exactly its own size", (layout) => {
    const sizes = [s(120, 80), s(60, 90), s(200, 40), s(30, 30), s(75, 66)];
    const c = compose(sizes, layout, 7);
    c.placed.forEach((p, i) => {
      expect(p.width).toBe(sizes[i].width);
      expect(p.height).toBe(sizes[i].height);
    });
  });

  it("CL-6: in a row a smaller screenshot is centred vertically", () => {
    // height 50+20 = 70; second y = 10 + (50-30)/2 = 20
    const c = compose([s(100, 50), s(100, 30)], "row", 10);
    expect(c.placed[0].y).toBe(10);
    expect(c.placed[1].y).toBe(20);
  });

  it("CL-6: in a column a smaller screenshot is centred horizontally", () => {
    // second x = 10 + (100-60)/2 = 30
    const c = compose([s(100, 50), s(60, 50)], "column", 10);
    expect(c.placed[0].x).toBe(10);
    expect(c.placed[1].x).toBe(30);
  });

  it("CL-6: an odd leftover lands on whole pixels", () => {
    // difference 19 is 9.5 either side
    const c = compose([s(100, 50), s(100, 31)], "row", 10);
    expect(Number.isInteger(c.placed[1].y)).toBe(true);
    expect([19, 20]).toContain(c.placed[1].y);
  });

  it("CL-6: in a grid a smaller screenshot is centred in its cell both ways", () => {
    // cells are 100x100: 60x40 in column 1 row 0 sits at x = 100+(100-60)/2 = 120, y = (100-40)/2 = 30;
    // 40x60 in column 0 row 1 sits at x = (100-40)/2 = 30, y = 100+(100-60)/2 = 120
    const c = compose([s(100, 100), s(60, 40), s(40, 60), s(100, 100)], "grid", 0);
    expect([c.placed[1].x, c.placed[1].y]).toEqual([120, 30]);
    expect([c.placed[2].x, c.placed[2].y]).toEqual([30, 120]);
    expect(c).toMatchObject({ width: 200, height: 200 });
  });

  it("CL-6: in feature the stack is centred against a taller big screenshot", () => {
    // stack height 40+10+40 = 90 against 100: offset 5; stack tops 10+5 = 15 and 15+40+10 = 65; height 100+20
    const c = compose([s(200, 100), s(50, 40), s(50, 40)], "feature", 10);
    expect(c.placed[0].y).toBe(10);
    expect(c.placed[1].y).toBe(15);
    expect(c.placed[2].y).toBe(65);
    expect(c.height).toBe(120);
    expect(c.width).toBe(10 + 200 + 10 + 50 + 10);
  });

  it("CL-6: in feature the big screenshot is centred against a taller stack", () => {
    // big 50 against stack 90: top 10 + (90-50)/2 = 30; stack tops 10 and 60; height 90+20
    const c = compose([s(100, 50), s(50, 40), s(50, 40)], "feature", 10);
    expect(c.placed[0].y).toBe(30);
    expect(c.placed[1].y).toBe(10);
    expect(c.placed[2].y).toBe(60);
    expect(c.height).toBe(110);
  });
});

describe("compose, size", () => {
  it("CL-7: a row's canvas is its items plus the gap margin and nothing overlaps", () => {
    const c = compose([s(100, 50), s(40, 90), s(70, 20)], "row", 12);
    expect(c.width).toBe(12 + 100 + 12 + 40 + 12 + 70 + 12);
    expect(c.height).toBe(12 + 90 + 12);
  });

  it("CL-7: a column's canvas is its items plus the gap margin", () => {
    const c = compose([s(100, 50), s(40, 90), s(70, 20)], "column", 12);
    expect(c.width).toBe(12 + 100 + 12);
    expect(c.height).toBe(12 + 50 + 12 + 90 + 12 + 20 + 12);
  });

  it("CL-7: equal screenshots in a grid exactly fill the canvas minus the margin", () => {
    const c = compose(Array.from({ length: 6 }, () => s(30, 20)), "grid", 5);
    expect(Math.min(...c.placed.map((p) => p.x))).toBe(5);
    expect(Math.max(...c.placed.map((p) => p.x + p.width))).toBe(c.width - 5);
    expect(Math.min(...c.placed.map((p) => p.y))).toBe(5);
    expect(Math.max(...c.placed.map((p) => p.y + p.height))).toBe(c.height - 5);
  });
});

describe("compose, empty and single", () => {
  it.each(all)("CL-8: %s of nothing is empty", (layout) => {
    expect(compose([], layout, 8)).toEqual({ width: 0, height: 0, placed: [] });
    expect(compose([], layout, 8, true)).toEqual({ width: 0, height: 0, placed: [] });
  });

  it.each(["row", "column", "grid"] as const)("CL-12: a single screenshot in %s is itself plus the margin", (layout) => {
    expect(compose([s(120, 80)], layout, 9)).toEqual({
      width: 138,
      height: 98,
      placed: [{ x: 9, y: 9, width: 120, height: 80 }],
    });
  });

  it.each(["row", "column", "grid"] as const)("CL-12: a single screenshot in %s with fit is not distorted", (layout) => {
    expect(compose([s(120, 80)], layout, 9, true)).toEqual({
      width: 138,
      height: 98,
      placed: [{ x: 9, y: 9, width: 120, height: 80 }],
    });
  });
});

describe("compose, with fit", () => {
  it("CL-9: a row grows every screenshot to the tallest height", () => {
    // tallest 100: 100x50 scales by 2 to 200x100, 40x25 by 4 to 160x100, 80x100 stays;
    // width 4+200+4+160+4+80+4 = 456, height 100+8 = 108
    const c = compose([s(100, 50), s(40, 25), s(80, 100)], "row", 4, true);
    expect(c.placed.map((p) => p.height)).toEqual([100, 100, 100]);
    expect(c.placed.map((p) => p.width)).toEqual([200, 160, 80]);
    expect(c.placed.map((p) => p.y)).toEqual([4, 4, 4]);
    expect(c).toMatchObject({ width: 456, height: 108 });
  });

  it("CL-9: a column grows every screenshot to the widest width", () => {
    // widest 100: 50x40 scales by 2 to 100x80, 25x10 by 4 to 100x40, 100x30 stays;
    // height 4+80+4+40+4+30+4 = 166, width 100+8 = 108
    const c = compose([s(50, 40), s(25, 10), s(100, 30)], "column", 4, true);
    expect(c.placed.map((p) => p.width)).toEqual([100, 100, 100]);
    expect(c.placed.map((p) => p.height)).toEqual([80, 40, 30]);
    expect(c.placed.map((p) => p.x)).toEqual([4, 4, 4]);
    expect(c).toMatchObject({ width: 108, height: 166 });
  });

  it.each(all)("CL-9: %s never makes a screenshot smaller", (layout) => {
    const sizes = [s(300, 200), s(100, 80), s(150, 60), s(90, 90), s(40, 120)];
    const c = compose(sizes, layout, 6, true);
    c.placed.forEach((p, i) => {
      expect(p.width).toBeGreaterThanOrEqual(sizes[i].width);
      expect(p.height).toBeGreaterThanOrEqual(sizes[i].height);
    });
  });

  it("CL-10: a row keeps each screenshot's aspect ratio", () => {
    // 100x50 and 40x25 at integer scales 2 and 4 keep 2:1 and 8:5
    const c = compose([s(100, 50), s(40, 25), s(80, 100)], "row", 4, true);
    expect(c.placed[0].width * 50).toBe(c.placed[0].height * 100);
    expect(c.placed[1].width * 25).toBe(c.placed[1].height * 40);
  });

  it("CL-10: a grid with exact integer scales keeps each aspect ratio", () => {
    // every cell is a 2:1 shot scaled by 2 in a 2x2 grid
    const sizes = [s(50, 25), s(50, 25), s(50, 25), s(50, 25)];
    const c = compose(sizes, "grid", 0, true);
    c.placed.forEach((p, i) => expect(p.width * sizes[i].height).toBe(p.height * sizes[i].width));
  });

  it.each([
    [4, [s(100, 60), s(80, 50), s(120, 90), s(60, 40)]],
    [5, [s(100, 60), s(80, 50), s(120, 90), s(60, 40), s(70, 70)]],
    [6, [s(101, 61), s(83, 52), s(125, 93), s(67, 44), s(70, 71), s(33, 29)]],
    [7, [s(100, 60), s(80, 50), s(120, 90), s(60, 40), s(70, 70), s(55, 35), s(90, 90)]],
  ])("CL-11: with %d screenshots in a grid every row ends flush on whole pixels", (n, sizes) => {
    const gap = 5;
    const c = compose(sizes, "grid", gap, true);
    const cols = gridColumns(n);
    for (const p of c.placed) {
      for (const v of [p.x, p.y, p.width, p.height]) expect(Number.isInteger(v)).toBe(true);
    }
    for (let start = 0; start < n; start += cols) {
      const row = c.placed.slice(start, start + cols);
      expect(row[0].x).toBe(gap);
      const last = row[row.length - 1];
      expect(last.x + last.width).toBe(c.width - gap);
      const total = row.reduce((sum, p) => sum + p.width, 0) + gap * (row.length - 1);
      expect(total).toBe(c.width - 2 * gap);
    }
  });

  it.each([3, 4, 5])("CL-11: with %d screenshots in feature both sides end at the same height", (n) => {
    const sizes = [s(200, 120), s(60, 40), s(70, 30), s(45, 55), s(33, 22)].slice(0, n);
    const gap = 6;
    const c = compose(sizes, "feature", gap, true);
    const big = c.placed[0];
    const stack = c.placed.slice(1);
    const top = Math.min(...stack.map((p) => p.y));
    const bottom = Math.max(...stack.map((p) => p.y + p.height));
    expect(big.height).toBe(c.height - 2 * gap);
    expect(top).toBe(gap);
    expect(bottom).toBe(c.height - gap);
    const stacked = stack.reduce((sum, p) => sum + p.height, 0) + gap * (stack.length - 1);
    expect(stacked).toBe(c.height - 2 * gap);
    for (const p of c.placed) for (const v of [p.x, p.y, p.width, p.height]) expect(Number.isInteger(v)).toBe(true);
  });
});

describe("compose with fit, regressions", () => {
  // Found by the CL-9 property test (seed 1699212228): rounding made the last screenshot 182x58.
  it("CL-9: feature keeps a short last screenshot at full size when the column height is fractional", () => {
    const shots = [s(20, 20), s(20, 216), s(155, 112), s(182, 59)];
    const c = compose(shots, "feature", 0, true);
    c.placed.forEach((p, i) => {
      expect(p.width).toBeGreaterThanOrEqual(shots[i].width);
      expect(p.height).toBeGreaterThanOrEqual(shots[i].height);
    });
  });
});
