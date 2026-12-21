import { describe, expect, it } from "vitest";
import { chaikin, finishStroke, movingAverage, simplify, splineResample, stabilize } from "./smooth";

const pairs = (pts: number[]) => {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length; i += 2) out.push([pts[i], pts[i + 1]]);
  return out;
};

const longWalk = (n: number, step: number) => {
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pts: number[] = [];
  let y = 0;
  for (let i = 0; i < n; i++) {
    y += (rnd() - 0.5) * 6;
    pts.push(i * step, y);
  }
  return pts;
};

const jitter = (n: number, amp: number) => {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) pts.push(i, i === 0 || i === n ? 0 : i % 2 ? amp : -amp);
  return pts;
};

describe("stabilize", () => {
  it("SM-1: the new point lies between the previous point and the cursor", () => {
    const p = stabilize({ x: 0, y: 0 }, { x: 10, y: 20 });
    expect(p.x).toBeGreaterThan(0);
    expect(p.x).toBeLessThanOrEqual(10);
    expect(p.y).toBeGreaterThan(0);
    expect(p.y).toBeLessThanOrEqual(20);
  });

  it("SM-1: it never goes beyond the cursor when moving left and up", () => {
    const p = stabilize({ x: 100, y: 100 }, { x: 40, y: 70 });
    expect(p.x).toBeGreaterThanOrEqual(40);
    expect(p.x).toBeLessThan(100);
    expect(p.y).toBeGreaterThanOrEqual(70);
    expect(p.y).toBeLessThan(100);
  });

  it("SM-2: amount 0 gives the cursor itself", () => {
    expect(stabilize({ x: 3, y: 4 }, { x: 50, y: -8 }, 0)).toEqual({ x: 50, y: -8 });
  });

  it("SM-2: amount 1 never moves from the previous point", () => {
    expect(stabilize({ x: 3, y: 4 }, { x: 50, y: -8 }, 1)).toEqual({ x: 3, y: 4 });
  });
});

describe("simplify", () => {
  it("SM-6: a straight run of collinear points collapses to its two ends", () => {
    expect(simplify([0, 0, 1, 0, 2, 0, 3, 0, 4, 0], 0.5)).toEqual([0, 0, 4, 0]);
  });

  it("SM-6: a point within the tolerance of the line is dropped", () => {
    expect(simplify([0, 0, 5, 0.4, 10, 0], 0.5)).toEqual([0, 0, 10, 0]);
  });

  it("SM-6: a point farther than the tolerance is kept", () => {
    expect(simplify([0, 0, 5, 3, 10, 0], 1)).toEqual([0, 0, 5, 3, 10, 0]);
  });

  it("SM-6: both ends are always kept", () => {
    const out = simplify([2, 3, 4, 3.1, 6, 2.9, 8, 3, 9, 7], 100);
    expect(out.slice(0, 2)).toEqual([2, 3]);
    expect(out.slice(-2)).toEqual([9, 7]);
  });

  it("SM-7: the input is not altered", () => {
    const input = [0, 0, 1, 0.1, 2, 0, 3, 5, 4, 0];
    const copy = [...input];
    simplify(input, 0.5);
    expect(input).toEqual(copy);
  });

  it.each([[[]], [[7, 8]], [[1, 2, 3, 4]]])("SM-7: %j with at most two points comes back the same", (input) => {
    expect(simplify(input, 0.5)).toEqual(input);
  });

  it("SM-5: a very long stroke is simplified without failing", () => {
    const pts = longWalk(100_000, 1);
    const out = simplify(pts, 0.5);
    expect(out.slice(0, 2)).toEqual(pts.slice(0, 2));
    expect(out.slice(-2)).toEqual(pts.slice(-2));
  });
});

describe("chaikin", () => {
  it("SM-8: corner cutting adds points", () => {
    const input = [0, 0, 10, 0, 10, 10];
    expect(chaikin(input).length).toBeGreaterThan(input.length);
  });

  it("SM-8: the result has no corner as sharp as the original right angle", () => {
    const out = pairs(chaikin([0, 0, 10, 0, 10, 10]));
    const turns: number[] = [];
    for (let i = 1; i < out.length - 1; i++) {
      const a = Math.atan2(out[i][1] - out[i - 1][1], out[i][0] - out[i - 1][0]);
      const b = Math.atan2(out[i + 1][1] - out[i][1], out[i + 1][0] - out[i][0]);
      turns.push(Math.abs(b - a));
    }
    expect(Math.max(...turns)).toBeLessThan(Math.PI / 2 - 1e-6);
  });

  it("SM-8: the result never leaves the bounding box of the input", () => {
    const out = pairs(chaikin([0, 0, 10, 0, 10, 10, 0, 10, 5, 5]));
    for (const [x, y] of out) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(10);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(10);
    }
  });

  it.each([[[]], [[1, 2]], [[1, 2, 3, 4]]])("SM-8: %j with fewer than 3 points is returned unchanged", (input) => {
    expect(chaikin(input)).toEqual(input);
  });

  it("SM-3: both ends stay where they were", () => {
    const out = chaikin([1, 2, 10, 0, 10, 10, 20, 30]);
    expect(out.slice(0, 2)).toEqual([1, 2]);
    expect(out.slice(-2)).toEqual([20, 30]);
  });
});

describe("splineResample", () => {
  const sparse = [0, 0, 100, 0, 200, 100, 300, 100];

  it("SM-9: a fast stroke of few samples gets more points", () => {
    expect(splineResample(sparse, 10).length).toBeGreaterThan(sparse.length);
  });

  it("SM-9: points are about the requested spacing apart", () => {
    const out = pairs(splineResample(sparse, 10));
    for (let i = 1; i < out.length - 1; i++) {
      const d = Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]);
      expect(d).toBeGreaterThan(5);
      expect(d).toBeLessThan(15);
    }
  });

  it("SM-9: the curve passes through every original sample", () => {
    const out = pairs(splineResample(sparse, 10));
    for (const [sx, sy] of pairs(sparse)) {
      const nearest = Math.min(...out.map(([x, y]) => Math.hypot(x - sx, y - sy)));
      expect(nearest).toBeLessThanOrEqual(5 + 1e-6);
    }
  });

  it("SM-9: between samples that rise then level off it does not overshoot", () => {
    const out = pairs(splineResample(sparse, 10));
    for (const [, y] of out) {
      expect(y).toBeGreaterThanOrEqual(-1e-6);
      expect(y).toBeLessThanOrEqual(100 + 1e-6);
    }
  });

  it("SM-9: between samples that move steadily forward it does not loop back", () => {
    const out = pairs(splineResample(sparse, 10));
    for (let i = 1; i < out.length; i++) expect(out[i][0]).toBeGreaterThanOrEqual(out[i - 1][0] - 1e-6);
  });

  it("SM-10: first and last points are kept", () => {
    const out = splineResample(sparse, 10);
    expect(out.slice(0, 2)).toEqual([0, 0]);
    expect(out.slice(-2)).toEqual([300, 100]);
  });

  it("SM-10: repeated identical points are ignored", () => {
    const out = pairs(splineResample([0, 0, 0, 0, 50, 0, 50, 0, 100, 0], 10));
    for (let i = 1; i < out.length; i++) expect(out[i]).not.toEqual(out[i - 1]);
    expect(out[0]).toEqual([0, 0]);
    expect(out[out.length - 1]).toEqual([100, 0]);
  });

  it("SM-10: fewer than 3 points are returned as they are", () => {
    expect(splineResample([0, 0, 5, 5], 1)).toEqual([0, 0, 5, 5]);
  });

  it.each([0, -3])("SM-10: spacing %d returns the points as they are, without repeats", (spacing) => {
    expect(splineResample([0, 0, 0, 0, 10, 0, 20, 5], spacing)).toEqual([0, 0, 10, 0, 20, 5]);
  });
});

describe("movingAverage", () => {
  it("SM-13: a constant input is unchanged", () => {
    const input = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5];
    const out = movingAverage(input, 2);
    expect(out).toHaveLength(input.length);
    out.forEach((v, i) => expect(v).toBeCloseTo(input[i], 9));
  });

  it("SM-13: a straight, evenly spaced input is unchanged", () => {
    const input: number[] = [];
    for (let i = 0; i < 12; i++) input.push(i * 3, i * 2);
    const out = movingAverage(input, 3);
    out.forEach((v, i) => expect(v).toBeCloseTo(input[i], 9));
  });

  it("SM-13: radius 0 returns the input", () => {
    const input = [0, 0, 3, 9, 4, -2, 10, 10];
    expect(movingAverage(input, 0)).toEqual(input);
  });

  it("SM-3: first and last points stay put", () => {
    const input = [1, 1, 5, 9, 6, -4, 10, 8, 12, 12];
    const out = movingAverage(input, 2);
    expect(out.slice(0, 2)).toEqual([1, 1]);
    expect(out.slice(-2)).toEqual([12, 12]);
  });
});

describe("finishStroke", () => {
  it("SM-3: the start and end stay where the user began and ended", () => {
    const input = [10, 20, 30, 28, 50, 15, 70, 32, 90, 25, 120, 60];
    const out = finishStroke(input, 1);
    expect(Math.abs(out[0] - 10)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(out[1] - 20)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(out[out.length - 2] - 120)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(out[out.length - 1] - 60)).toBeLessThanOrEqual(0.01);
  });

  it("SM-4: a noisy line becomes less wobbly while staying where it was drawn", () => {
    const input = jitter(100, 3);
    const out = pairs(finishStroke(input, 1));
    const meanInput = pairs(input).reduce((s, [, y]) => s + Math.abs(y), 0) / (input.length / 2);
    const meanOut = out.reduce((s, [, y]) => s + Math.abs(y), 0) / out.length;
    expect(meanOut).toBeLessThan(meanInput / 2);
    for (const [x, y] of out) {
      expect(Math.abs(y)).toBeLessThanOrEqual(3 + 0.01);
      expect(x).toBeGreaterThanOrEqual(-0.01);
      expect(x).toBeLessThanOrEqual(100.01);
    }
  });

  it("SM-5: a very long stroke is finished without failing", () => {
    const pts = longWalk(100_000, 0.5);
    const out = finishStroke(pts, 1);
    expect(out.length).toBeGreaterThanOrEqual(4);
    expect(out.length % 2).toBe(0);
  });

  it("SM-11: a higher zoom keeps finer detail than a lower one", () => {
    const sparse = [0, 0, 100, 0, 200, 50];
    expect(finishStroke(sparse, 4).length).toBeGreaterThan(finishStroke(sparse, 1).length);
  });

  it("SM-12: coordinates are trimmed to two decimals", () => {
    const out = finishStroke([0.123456, 0.987654, 33.3333333, 17.7777777, 80.5555555, 40.4444444], 1);
    for (const v of out) expect(Math.abs(v * 100 - Math.round(v * 100))).toBeLessThan(1e-6);
  });
});
