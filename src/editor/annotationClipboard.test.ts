import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Shape } from "../types";
import { PASTE_STEP, copiesOf, storeAnnotations, storedAnnotations } from "./annotationClipboard";

const KEY = "mscreen.copiedAnnotations";
const area = { x: 0, y: 0, width: 100, height: 100 };

const rect = (id: string, x: number, y: number, width: number, height: number): Shape => ({
  id,
  type: "rect",
  x,
  y,
  width,
  height,
  stroke: "#ff0000",
  strokeWidth: 4,
});
const text = (id: string, x: number, y: number): Shape => ({
  id,
  type: "text",
  x,
  y,
  text: "hello",
  fontSize: 20,
  fill: "#111111",
  background: null,
});
const step = (id: string, n: number, x = 10, y = 10): Shape => ({ id, type: "step", x, y, n, fill: "#00aa00", radius: 12 });

describe("copiesOf", () => {
  it("AC-1: every copy gets a fresh id, different from the source and from each other", () => {
    const src = [rect("a", 10, 10, 20, 20), rect("b", 40, 10, 20, 20), text("c", 10, 50)];
    const copies = copiesOf(src, 16, area, src);
    expect(copies).toHaveLength(3);
    const ids = copies.map((c) => c.id);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(["a", "b", "c"]).not.toContain(id);
  });

  it("AC-1: the originals are untouched", () => {
    const src = [rect("a", 10, 10, 20, 20), step("s", 1)];
    const before = JSON.parse(JSON.stringify(src));
    copiesOf(src, 16, area, src);
    expect(src).toEqual(before);
  });

  it("AC-2: copies are moved by the offset in both directions", () => {
    const [c] = copiesOf([rect("a", 10, 20, 30, 40)], 16, area, []);
    expect(c).toMatchObject({ x: 26, y: 36 });
  });

  it("AC-2: a second paste with a bigger offset lands one step further", () => {
    const src = [rect("a", 10, 20, 30, 40)];
    const [first] = copiesOf(src, PASTE_STEP, area, []);
    const [second] = copiesOf(src, PASTE_STEP * 2, area, []);
    expect(first).toMatchObject({ x: 10 + PASTE_STEP, y: 20 + PASTE_STEP });
    expect(second).toMatchObject({ x: 10 + 2 * PASTE_STEP, y: 20 + 2 * PASTE_STEP });
  });

  it("AC-2: the paste step is a real move, so a copy never lands on its source", () => {
    expect(PASTE_STEP).toBeGreaterThan(0);
    const [c] = copiesOf([rect("a", 10, 20, 30, 40)], PASTE_STEP, area, []);
    expect(c).not.toMatchObject({ x: 10, y: 20 });
  });

  it("AC-3: a box keeps its size and look, only the position changes", () => {
    const [c] = copiesOf([rect("a", 10, 20, 30, 40)], 16, area, []);
    expect(c).toEqual({ ...rect(c.id, 26, 36, 30, 40) });
  });

  it("AC-3: a line moves both ends and keeps its look", () => {
    const line: Shape = { id: "l", type: "arrow", points: [10, 10, 50, 40], stroke: "#0000ff", strokeWidth: 3 };
    const [c] = copiesOf([line], 16, area, []);
    expect(c).toEqual({ ...line, id: c.id, points: [26, 26, 66, 56] });
  });

  it("AC-3: a pen stroke moves every point and keeps its look", () => {
    const pen: Shape = { id: "p", type: "pen", points: [5, 5, 10, 8, 20, 30], stroke: "#0000ff", strokeWidth: 2 };
    const [c] = copiesOf([pen], 16, area, []);
    expect(c).toEqual({ ...pen, id: c.id, points: [21, 21, 26, 24, 36, 46] });
  });

  it("AC-3: text keeps its words and style", () => {
    const [c] = copiesOf([text("t", 10, 20)], 16, area, []);
    expect(c).toEqual({ ...text(c.id, 26, 36) });
  });

  it("AC-3: relative arrangement of several shapes is kept", () => {
    const [a, b] = copiesOf([rect("a", 10, 10, 20, 20), rect("b", 40, 30, 20, 20)], 16, area, []);
    expect(a).toMatchObject({ x: 26, y: 26 });
    expect(b).toMatchObject({ x: 56, y: 46 });
  });

  it("AC-4: a group entirely outside the area is placed in its middle", () => {
    // area centre (50,50); a 40x20 box centred has x = 50-20 = 30, y = 50-10 = 40
    const [c] = copiesOf([rect("a", 500, 500, 40, 20)], 16, area, []);
    expect(c).toMatchObject({ x: 30, y: 40 });
  });

  it("AC-4: the middle of an area with an origin is the middle of that area", () => {
    // area centre (10+50, 20+50); x = 60-20 = 40, y = 70-10 = 60
    const [c] = copiesOf([rect("a", 500, 500, 40, 20)], 16, { x: 10, y: 20, width: 100, height: 100 }, []);
    expect(c).toMatchObject({ x: 40, y: 60 });
  });

  it("AC-4: a group outside on the negative side is placed in the middle too", () => {
    const [c] = copiesOf([rect("a", -500, -500, 40, 20)], 16, area, []);
    expect(c).toMatchObject({ x: 30, y: 40 });
  });

  it("AC-4: a group keeps its relative arrangement when placed in the middle", () => {
    // group box x 500..560, y 500..550 (60x50) centred in 100x100: origin (20,25)
    const [a, b] = copiesOf([rect("a", 500, 500, 40, 20), rect("b", 520, 530, 40, 20)], 16, area, []);
    expect(a).toMatchObject({ x: 20, y: 25 });
    expect(b).toMatchObject({ x: 40, y: 55 });
  });

  it("AC-4: a group larger than the area is aligned to the area's top-left", () => {
    const [c] = copiesOf([rect("a", 500, 500, 200, 200)], 16, { x: 10, y: 20, width: 100, height: 100 }, []);
    expect(c).toMatchObject({ x: 10, y: 20 });
  });

  it("AC-5: a group still partly inside is just moved by the offset", () => {
    // 70+16 = 86 starts inside the 100 wide area although it ends outside
    const [c] = copiesOf([rect("a", 70, 10, 40, 20)], 16, area, []);
    expect(c).toMatchObject({ x: 86, y: 26 });
  });

  it("AC-6: text counts as a point for placement", () => {
    // a point outside lands exactly on the area centre
    const [c] = copiesOf([text("t", 500, 500)], 16, area, []);
    expect(c).toMatchObject({ x: 50, y: 50 });
  });

  it("AC-6: text inside the area is just moved by the offset", () => {
    const [c] = copiesOf([text("t", 20, 20)], 16, area, []);
    expect(c).toMatchObject({ x: 36, y: 36 });
  });

  it("AC-7: step numbers carry on after the highest on the image", () => {
    const existing = [step("e1", 3), step("e2", 5), rect("r", 0, 0, 5, 5)];
    const copies = copiesOf([step("s1", 1), step("s2", 2)], 16, area, existing);
    expect(copies.map((c) => (c.type === "step" ? c.n : null))).toEqual([6, 7]);
  });

  it("AC-7: with no steps on the image numbering starts at 1", () => {
    const copies = copiesOf([step("s1", 7), step("s2", 8)], 16, area, []);
    expect(copies.map((c) => (c.type === "step" ? c.n : null))).toEqual([1, 2]);
  });

  it("AC-7: only the step number changes on a step copy", () => {
    const [c] = copiesOf([step("s1", 1, 10, 10)], 16, area, [step("e", 4)]);
    expect(c).toEqual({ id: c.id, type: "step", x: 26, y: 26, n: 5, fill: "#00aa00", radius: 12 });
  });

  it("AC-8: copying nothing pastes nothing", () => {
    expect(copiesOf([], 16, area, [rect("a", 0, 0, 5, 5)])).toEqual([]);
  });
});

describe("storeAnnotations and storedAnnotations", () => {
  let store: Map<string, string>;
  const clipboard = {
    writeText: vi.fn(),
    readText: vi.fn(),
    write: vi.fn(),
    read: vi.fn(),
  };

  beforeEach(() => {
    store = new Map();
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    } as Storage;
    for (const f of Object.values(clipboard)) f.mockReset();
    vi.stubGlobal("navigator", { clipboard });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("AC-9: what was stored loads back in the same order", () => {
    const shapes = [rect("a", 1, 2, 3, 4), text("b", 5, 6), step("c", 2)];
    storeAnnotations(shapes);
    expect(storedAnnotations()).toEqual(shapes);
  });

  it("AC-9: it survives a restart, when only the stored text remains", () => {
    const shapes = [rect("a", 1, 2, 3, 4), text("b", 5, 6)];
    storeAnnotations(shapes);
    const kept = new Map(store);
    store = kept;
    expect(storedAnnotations()).toEqual(shapes);
    expect(kept.has(KEY)).toBe(true);
  });

  it("AC-9: storing again replaces what was stored", () => {
    storeAnnotations([rect("a", 1, 2, 3, 4)]);
    storeAnnotations([text("b", 5, 6)]);
    expect(storedAnnotations()).toEqual([text("b", 5, 6)]);
  });

  it("AC-10: nothing stored loads as an empty list", () => {
    expect(storedAnnotations()).toEqual([]);
  });

  it.each(["not json {", '{"a":1}', "42", '"text"', "null"])("AC-10: stored %s loads as an empty list", (raw) => {
    store.set(KEY, raw);
    expect(storedAnnotations()).toEqual([]);
  });

  it("AC-10: unavailable storage loads as an empty list and storing fails silently", () => {
    globalThis.localStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(storedAnnotations()).toEqual([]);
    expect(() => storeAnnotations([rect("a", 1, 2, 3, 4)])).not.toThrow();
  });

  it("AC-10: a missing storage loads as an empty list and storing fails silently", () => {
    globalThis.localStorage = undefined as unknown as Storage;
    expect(storedAnnotations()).toEqual([]);
    expect(() => storeAnnotations([rect("a", 1, 2, 3, 4)])).not.toThrow();
  });

  it("AC-11: entries that are not annotation objects are ignored, the valid ones kept", () => {
    const good1 = rect("a", 1, 2, 3, 4);
    const good2 = text("b", 5, 6);
    store.set(KEY, JSON.stringify([good1, 5, null, "x", { id: "no-type" }, good2]));
    expect(storedAnnotations()).toEqual([good1, good2]);
  });

  it("AC-12: copying does not touch the system clipboard", () => {
    const shapes = [rect("a", 1, 2, 3, 4)];
    storeAnnotations(shapes);
    storedAnnotations();
    copiesOf(shapes, 16, area, shapes);
    for (const f of Object.values(clipboard)) expect(f).not.toHaveBeenCalled();
  });
});
