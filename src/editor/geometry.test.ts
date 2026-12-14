import { describe, expect, it } from "vitest";
import type { Shape } from "../types";
import {
  contrastText,
  intersect,
  isTooSmall,
  luminance,
  normRect,
  roundRect,
  snapAngle,
  squareCorner,
  translateShape,
  uid,
} from "./geometry";

describe("rectangles", () => {
  it("normalises a rectangle dragged in any direction", () => {
    expect(normRect(10, 20, 4, 5)).toEqual({ x: 4, y: 5, width: 6, height: 15 });
  });

  it("grows a square toward the pointer", () => {
    expect(squareCorner(0, 0, 3, -8)).toEqual([8, -8]);
    expect(squareCorner(5, 5, 5, 5)).toEqual([5, 5]);
  });

  it("clips to the image", () => {
    expect(intersect({ x: -5, y: 2, width: 20, height: 100 }, 10, 50)).toEqual({ x: 0, y: 2, width: 10, height: 48 });
    expect(intersect({ x: 20, y: 20, width: 5, height: 5 }, 10, 10)).toEqual({ x: 20, y: 20, width: 0, height: 0 });
  });

  it("rounds the edges, not the size", () => {
    expect(roundRect({ x: 0.4, y: 0.6, width: 1.2, height: 1.2 })).toEqual({ x: 0, y: 1, width: 2, height: 1 });
  });
});

describe("snapAngle", () => {
  it("snaps to the nearest 45 degrees and keeps the length", () => {
    const [x, y] = snapAngle(0, 0, 10, 1);
    expect(x).toBeCloseTo(Math.hypot(10, 1));
    expect(y).toBeCloseTo(0);
    const [dx, dy] = snapAngle(0, 0, 5, 6);
    expect(dx).toBeCloseTo(dy);
  });
});

describe("shapes", () => {
  const arrow: Shape = { id: "a", type: "arrow", points: [0, 0, 10, 0], stroke: "#000000", strokeWidth: 2 };
  const pen: Shape = { id: "p", type: "pen", points: [0, 0, 1, 1], stroke: "#000000", strokeWidth: 2 };
  const box: Shape = { id: "b", type: "rect", x: 1, y: 2, width: 10, height: 10, stroke: "#000000", strokeWidth: 2 };
  const step: Shape = { id: "s", type: "step", x: 0, y: 0, n: 1, fill: "#e53935", radius: 10 };

  it("moves every kind of shape", () => {
    expect(translateShape(arrow, 2, 3)).toMatchObject({ points: [2, 3, 12, 3] });
    expect(translateShape(pen, 2, 3)).toMatchObject({ points: [2, 3, 3, 4] });
    expect(translateShape(box, 2, 3)).toMatchObject({ x: 3, y: 5 });
  });

  it("treats tiny shapes as accidental clicks", () => {
    expect(isTooSmall(arrow)).toBe(false);
    expect(isTooSmall({ ...arrow, points: [0, 0, 1, 1] })).toBe(true);
    expect(isTooSmall(pen)).toBe(false);
    expect(isTooSmall({ ...pen, points: [0, 0] })).toBe(true);
    expect(isTooSmall(box)).toBe(false);
    expect(isTooSmall({ ...box, width: 2 })).toBe(true);
    expect(isTooSmall(step)).toBe(false);
  });
});

describe("colours", () => {
  it("measures luminance from a hex colour, with or without #", () => {
    expect(luminance("#000000")).toBe(0);
    expect(luminance("ffffff")).toBeCloseTo(1);
    expect(luminance("#e53935")).toBeCloseTo(0.2, 1);
    expect(luminance("not a colour")).toBe(0);
  });

  it("picks readable text on a background", () => {
    expect(contrastText("#fdd835")).toBe("#111111");
    expect(contrastText("#1e88e5")).toBe("#ffffff");
  });
});

it("makes distinct ids", () => {
  expect(uid()).not.toBe(uid());
});
