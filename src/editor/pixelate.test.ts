// Flow: docs/flows/pixelate.md
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RedactShape } from "../types";
import { pixelateRegion } from "./pixelate";

type Op =
  | { kind: "draw"; canvas: number; source: unknown; smoothing: boolean; w?: number; h?: number }
  | { kind: "fill"; canvas: number; style: string };

let ops: Op[];
let canvases: FakeCanvas[];

class FakeCanvas {
  width = 0;
  height = 0;
  readonly id: number;
  private readonly ctx: Record<string, unknown>;
  constructor() {
    this.id = canvases.length;
    canvases.push(this);
    const id = this.id;
    const ctx: Record<string, unknown> = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "low",
      fillStyle: "",
      drawImage: (source: unknown, ...args: number[]) => {
        const [w, h] = args.length === 8 ? args.slice(6) : args.slice(2);
        ops.push({ kind: "draw", canvas: id, source, smoothing: ctx.imageSmoothingEnabled as boolean, w, h });
      },
      fillRect: () => ops.push({ kind: "fill", canvas: id, style: ctx.fillStyle as string }),
    };
    this.ctx = ctx;
  }
  getContext() {
    return this.ctx;
  }
}

const img = {} as HTMLImageElement;
const region = { x: 0, y: 0, width: 64, height: 48 };

beforeEach(() => {
  ops = [];
  canvases = [];
  vi.stubGlobal("document", { createElement: () => new FakeCanvas() });
});
afterEach(() => vi.unstubAllGlobals());

/** The draws onto the canvas that is returned. */
function drawsOnResult(out: HTMLCanvasElement) {
  const id = (out as unknown as FakeCanvas).id;
  return ops.filter((o): o is Extract<Op, { kind: "draw" }> => o.kind === "draw" && o.canvas === id);
}

describe("pixelateRegion looks", () => {
  it("PX-1: Blocks draws the region once, as hard-edged blocks over the whole region", () => {
    const out = pixelateRegion(img, region, 8);
    const draws = drawsOnResult(out);
    expect(draws).toHaveLength(1);
    expect(draws[0].smoothing).toBe(false);
    expect([draws[0].w, draws[0].h]).toEqual([64, 48]);
  });

  it("PX-2: Smooth blends over the blocks: hard blocks first, then a smoothed pass, both covering the region", () => {
    const out = pixelateRegion(img, region, 8, [], true);
    const draws = drawsOnResult(out);
    expect(draws.map((d) => d.smoothing)).toEqual([false, true]);
    for (const d of draws) expect([d.w, d.h]).toEqual([64, 48]);
    // Both passes come from the same averaged blocks, so the blend shows nothing the blocks would not.
    expect(draws[1].source).toBe(draws[0].source);
  });
});

describe("pixelateRegion redactions", () => {
  const cover = (fill: string) => ({ x: 8, y: 8, width: 16, height: 16, fill }) as RedactShape;

  it("PX-3: a see-through redaction is painted in a solid colour", () => {
    pixelateRegion(img, region, 8, [cover("rgba(255, 0, 0, 0.3)")]);
    const fills = ops.filter((o) => o.kind === "fill");
    expect(fills).toHaveLength(1);
    expect((fills[0] as { style: string }).style).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("PX-3: a solid redaction keeps its own colour", () => {
    pixelateRegion(img, region, 8, [cover("#12ab34")]);
    expect(ops.find((o) => o.kind === "fill")).toMatchObject({ style: "#12ab34" });
  });

  it("PX-3: redactions are painted before the region is blurred", () => {
    pixelateRegion(img, region, 8, [cover("#12ab34")]);
    const fillAt = ops.findIndex((o) => o.kind === "fill");
    const painted = (ops[fillAt] as { canvas: number }).canvas;
    // The first draw that reads the painted canvas is the first step of the blur.
    const firstRead = ops.findIndex((o) => o.kind === "draw" && o.source === canvases[painted]);
    expect(fillAt).toBeGreaterThanOrEqual(0);
    expect(firstRead).toBeGreaterThan(fillAt);
  });
});
