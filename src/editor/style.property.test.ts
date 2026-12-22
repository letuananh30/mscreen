import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sanitizeStyle } from "./style";

// Whatever localStorage may hold after an old version, a hand edit or another tab: any JSON at all.
const stored = fc.oneof(
  fc.jsonValue(),
  fc.record(
    {
      color: fc.oneof(fc.string(), fc.stringMatching(/^#[0-9a-fA-F]{6}$/), fc.integer()),
      highlight: fc.oneof(fc.string(), fc.stringMatching(/^#[0-9a-fA-F]{6}$/)),
      strokeWidth: fc.oneof(fc.double(), fc.integer({ min: -10, max: 100 }), fc.string()),
      fontSize: fc.oneof(fc.double(), fc.integer({ min: 0, max: 400 }), fc.constant(null)),
      textBg: fc.oneof(fc.boolean(), fc.string()),
      pixelSize: fc.oneof(fc.double(), fc.integer({ min: -10, max: 100 }), fc.string()),
      blur: fc.oneof(fc.constantFrom("smooth", "blocks"), fc.string()),
      redact: fc.oneof(fc.string(), fc.stringMatching(/^#[0-9a-fA-F]{6}$/)),
    },
    { requiredKeys: [] },
  ),
);

describe("sanitizeStyle, for any stored value", () => {
  it("gives a style the canvas can draw", () => {
    fc.assert(
      fc.property(stored, (v) => {
        const s = sanitizeStyle(v);
        expect(s.color).toMatch(/^#[0-9a-f]{6}$/i);
        expect(s.highlight).toMatch(/^#[0-9a-f]{6}$/i);
        expect(s.strokeWidth).toBeGreaterThanOrEqual(1);
        expect(s.strokeWidth).toBeLessThanOrEqual(50);
        expect(s.fontSize).toBeGreaterThanOrEqual(8);
        expect(s.fontSize).toBeLessThanOrEqual(200);
        expect(typeof s.textBg).toBe("boolean");
        expect(Number.isInteger(s.pixelSize)).toBe(true);
        expect(s.pixelSize).toBeGreaterThanOrEqual(4);
        expect(s.pixelSize).toBeLessThanOrEqual(64);
        expect(["smooth", "blocks"]).toContain(s.blur);
        expect(s.redact).toMatch(/^#[0-9a-f]{6}$/i);
      }),
    );
  });

  it("changes nothing more when a cleaned style is cleaned again", () => {
    fc.assert(
      fc.property(stored, (v) => {
        const s = sanitizeStyle(v);
        expect(sanitizeStyle(s)).toEqual(s);
      }),
    );
  });
});
