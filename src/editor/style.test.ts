import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Shape } from "../types";
import { COLORS, HIGHLIGHTS, loadStyle, opaqueFill, restyle, sanitizeStyle, saveStyle, stepRadius, textColors } from "./style";

const KEY = "mscreen.editor.style";
const DEFAULT = {
  color: COLORS[0],
  highlight: HIGHLIGHTS[0],
  strokeWidth: 4,
  fontSize: 24,
  textBg: false,
  pixelSize: 12,
  blur: "smooth",
  redact: "#000000",
};

describe("sanitizeStyle", () => {
  it("keeps valid values", () => {
    const s = {
      color: "#ABCDEF",
      highlight: "#40c4ff",
      strokeWidth: 6,
      fontSize: 18,
      textBg: true,
      pixelSize: 20,
      blur: "blocks",
      redact: "#ffffff",
    };
    expect(sanitizeStyle(s)).toEqual(s);
  });

  it("replaces each malformed field with its default and drops unknown fields", () => {
    expect(
      sanitizeStyle({
        color: "red",
        highlight: "#12345",
        strokeWidth: 1e9,
        fontSize: Number.NaN,
        textBg: "yes",
        pixelSize: 12.5,
        blur: "soft",
        redact: "rgba(0,0,0,0.2)",
        extra: 1,
      }),
    ).toEqual(DEFAULT);
  });

  it("checks number ranges at both ends", () => {
    expect(sanitizeStyle({ strokeWidth: 0, fontSize: 7 })).toMatchObject({ strokeWidth: 4, fontSize: 24 });
    expect(sanitizeStyle({ strokeWidth: 50, fontSize: 200 })).toMatchObject({ strokeWidth: 50, fontSize: 200 });
    expect(sanitizeStyle({ strokeWidth: "6" })).toMatchObject({ strokeWidth: 4 });
    expect(sanitizeStyle({ pixelSize: 3 })).toMatchObject({ pixelSize: 12 });
    expect(sanitizeStyle({ pixelSize: 65 })).toMatchObject({ pixelSize: 12 });
    expect(sanitizeStyle({ pixelSize: 4 })).toMatchObject({ pixelSize: 4 });
    expect(sanitizeStyle({ pixelSize: 64 })).toMatchObject({ pixelSize: 64 });
  });

  it.each([null, undefined, 42, "text", []])("falls back to the defaults for %j", (v) => {
    expect(sanitizeStyle(v)).toEqual(DEFAULT);
  });
});

describe("loadStyle and saveStyle", () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("gives the defaults when nothing is stored", () => {
    expect(loadStyle()).toEqual(DEFAULT);
  });

  it("gives the defaults when the stored text is not JSON", () => {
    store.set(KEY, "not json");
    expect(loadStyle()).toEqual(DEFAULT);
  });

  it("cleans a tampered stored value on load", () => {
    store.set(KEY, JSON.stringify({ color: "#00ff00", highlight: "javascript:x", strokeWidth: -1 }));
    expect(loadStyle()).toEqual({ ...DEFAULT, color: "#00ff00" });
  });

  it("round-trips what it saves, and saves only clean values", () => {
    const s = {
      color: "#111111",
      highlight: "#ff80ab",
      strokeWidth: 10,
      fontSize: 48,
      textBg: true,
      pixelSize: 8,
      blur: "blocks" as const,
      redact: "#e53935",
    };
    saveStyle(s);
    expect(loadStyle()).toEqual(s);
    saveStyle({ ...s, color: "<script>" } as typeof s);
    expect(JSON.parse(store.get(KEY) ?? "{}").color).toBe(DEFAULT.color);
  });
});

describe("textColors and stepRadius", () => {
  it("puts contrasting text on a coloured background", () => {
    expect(textColors("#ffffff", true)).toEqual({ fill: "#111111", background: "#ffffff" });
    expect(textColors("#111111", true)).toEqual({ fill: "#ffffff", background: "#111111" });
    expect(textColors("#e53935", false)).toEqual({ fill: "#e53935", background: null });
  });

  it("scales the step badge with the font size", () => {
    expect(stepRadius(48)).toBeGreaterThan(stepRadius(24));
    expect(stepRadius(24)).toBeGreaterThan(stepRadius(14));
    expect(Number.isInteger(stepRadius(18))).toBe(true);
  });
});

describe("restyle", () => {
  const line: Shape = { id: "l", type: "arrow", points: [0, 0, 10, 10], stroke: "#000000", strokeWidth: 2 };
  const text: Shape = { id: "t", type: "text", x: 0, y: 0, text: "hi", fontSize: 18, fill: "#e53935", background: null };
  const step: Shape = { id: "s", type: "step", x: 0, y: 0, n: 1, fill: "#e53935", radius: 10 };
  const mark: Shape = { id: "h", type: "highlight", x: 0, y: 0, width: 5, height: 5, fill: "#ffeb3b" };
  const redact: Shape = { id: "r", type: "redact", x: 0, y: 0, width: 5, height: 5, fill: "#000000" };
  // Drawn before the blur had a look to choose: no `blur` field.
  const blur: Shape = { id: "p", type: "pixelate", x: 0, y: 0, width: 5, height: 5, pixelSize: 12 };

  it("returns the same shape when nothing applies", () => {
    expect(restyle(line, { fontSize: 32 })).toBe(line);
    expect(restyle(text, { strokeWidth: 6 })).toBe(text);
    expect(restyle(step, { textBg: true })).toBe(step);
    expect(restyle(mark, { color: "#ffffff" })).toBe(mark);
    expect(restyle(redact, { color: "#ffffff" })).toBe(redact);
    expect(restyle(mark, { redact: "#ffffff" })).toBe(mark);
    expect(restyle(blur, { color: "#ffffff", strokeWidth: 6 })).toBe(blur);
  });

  it("restyles strokes", () => {
    expect(restyle(line, { color: "#ffffff", strokeWidth: 6 })).toMatchObject({ stroke: "#ffffff", strokeWidth: 6 });
    expect(restyle(line, { strokeWidth: 6 })).toMatchObject({ stroke: "#000000", strokeWidth: 6 });
  });

  it("restyles text, keeping its colour when the background is turned on", () => {
    expect(restyle(text, { textBg: true })).toMatchObject({ fill: "#ffffff", background: "#e53935", fontSize: 18 });
    expect(restyle(text, { fontSize: 32 })).toMatchObject({ fill: "#e53935", background: null, fontSize: 32 });
    const boxed = restyle(text, { textBg: true });
    expect(restyle(boxed, { color: "#ffffff" })).toMatchObject({ fill: "#111111", background: "#ffffff" });
  });

  it("restyles steps and highlights", () => {
    expect(restyle(step, { fontSize: 24 })).toMatchObject({ fill: "#e53935", radius: stepRadius(24) });
    expect(restyle(step, { color: "#1e88e5" })).toMatchObject({ fill: "#1e88e5", radius: 10 });
    expect(restyle(mark, { highlight: "#69f0ae" })).toMatchObject({ fill: "#69f0ae" });
  });

  it("recolours a redaction, which is always drawn opaque", () => {
    expect(restyle(redact, { redact: "#ffffff" })).toMatchObject({ fill: "#ffffff" });
    expect(opaqueFill("#1E88E5")).toBe("#1E88E5");
    expect(opaqueFill("rgba(0, 0, 0, 0.1)")).toBe("#000000");
    expect(opaqueFill("#00000080")).toBe("#000000");
    expect(opaqueFill("transparent")).toBe("#000000");
  });

  it("restyles a blur, and an old one keeps its blocks until its look is changed", () => {
    expect(restyle(blur, { pixelSize: 20 })).toMatchObject({ pixelSize: 20, blur: "blocks" });
    expect(restyle(blur, { blur: "smooth" })).toMatchObject({ pixelSize: 12, blur: "smooth" });
  });
});
