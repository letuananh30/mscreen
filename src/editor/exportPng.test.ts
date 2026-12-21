import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { captionLayout } from "./exportPng";

const width = fc.integer({ min: 1, max: 20_000 });

describe("captionLayout", () => {
  it("CA-1: a wider image never gets a smaller caption", () => {
    let prev = captionLayout(1).fontSize;
    for (let w = 2; w <= 6000; w++) {
      const f = captionLayout(w).fontSize;
      expect(f).toBeGreaterThanOrEqual(prev);
      prev = f;
    }
  });

  it("CA-1: a wide enough image gets a bigger caption than a tiny one", () => {
    expect(captionLayout(20_000).fontSize).toBeGreaterThan(captionLayout(1).fontSize);
  });

  it("CA-2: very small widths all give the same size", () => {
    expect(captionLayout(1).fontSize).toBe(captionLayout(10).fontSize);
    expect(captionLayout(10).fontSize).toBe(captionLayout(50).fontSize);
  });

  it("CA-2: very large widths all give the same size", () => {
    expect(captionLayout(100_000).fontSize).toBe(captionLayout(1_000_000).fontSize);
    expect(captionLayout(1_000_000).fontSize).toBe(captionLayout(10_000_000).fontSize);
  });

  it("CA-3: the font size is a whole number of pixels", () => {
    fc.assert(
      fc.property(width, (w) => {
        expect(Number.isInteger(captionLayout(w).fontSize)).toBe(true);
      }),
    );
  });

  it("CA-4: padding and line height are whole pixels", () => {
    fc.assert(
      fc.property(width, (w) => {
        const l = captionLayout(w);
        expect(Number.isInteger(l.pad)).toBe(true);
        expect(Number.isInteger(l.lineHeight)).toBe(true);
      }),
    );
  });

  it("CA-4: padding and line height grow or stay as the font grows", () => {
    fc.assert(
      fc.property(width, width, (a, b) => {
        const [lo, hi] = a <= b ? [captionLayout(a), captionLayout(b)] : [captionLayout(b), captionLayout(a)];
        expect(hi.fontSize).toBeGreaterThanOrEqual(lo.fontSize);
        expect(hi.pad).toBeGreaterThanOrEqual(lo.pad);
        expect(hi.lineHeight).toBeGreaterThanOrEqual(lo.lineHeight);
      }),
    );
  });

  it("CA-5: line height is larger than the font size and padding is non-zero", () => {
    fc.assert(
      fc.property(width, (w) => {
        const l = captionLayout(w);
        expect(l.lineHeight).toBeGreaterThan(l.fontSize);
        expect(l.pad).toBeGreaterThan(0);
      }),
    );
  });

  it("CA-6: the same width always gives the same layout", () => {
    fc.assert(
      fc.property(width, width, (w, other) => {
        const first = captionLayout(w);
        captionLayout(other);
        expect(captionLayout(w)).toEqual(first);
      }),
    );
  });
});
