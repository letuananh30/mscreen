import { describe, expect, it } from "vitest";
import { type Box, type Guide, type LineGuide, type SizeGuide, snapMove, snapPoint, snapResize } from "./snap";

const box = (x: number, y: number, width: number, height: number): Box => ({ x, y, width, height });
const lines = (g: Guide[]) => g.filter((x): x is LineGuide => x.kind === "line");
const sizes = (g: Guide[]) => g.filter((x): x is SizeGuide => x.kind === "size");
const none = { left: false, right: false, top: false, bottom: false };

describe("snapPoint", () => {
  const ref = box(100, 100, 50, 40);

  it("SN-1: the point moves onto a nearby edge line of a reference", () => {
    expect(snapPoint({ x: 103, y: 300 }, [ref], 5)).toEqual({ x: 100, y: 300 });
    expect(snapPoint({ x: 300, y: 142 }, [ref], 5)).toEqual({ x: 300, y: 140 });
  });

  it("SN-1: the point moves onto a nearby centre line of a reference", () => {
    expect(snapPoint({ x: 127, y: 118 }, [ref], 5)).toEqual({ x: 125, y: 120 });
  });

  it("SN-1: each axis snaps independently", () => {
    expect(snapPoint({ x: 102, y: 400 }, [ref], 5)).toEqual({ x: 100, y: 400 });
    expect(snapPoint({ x: 400, y: 98 }, [ref], 5)).toEqual({ x: 400, y: 100 });
  });

  it("SN-1: a point with nothing in range is unchanged", () => {
    expect(snapPoint({ x: 50, y: 50 }, [ref], 5)).toEqual({ x: 50, y: 50 });
  });

  it("SN-2: a reference exactly at the tolerance still snaps", () => {
    expect(snapPoint({ x: 105, y: 400 }, [ref], 5)).toEqual({ x: 100, y: 400 });
  });

  it("SN-2: a reference farther than the tolerance does not snap", () => {
    expect(snapPoint({ x: 106, y: 400 }, [ref], 5)).toEqual({ x: 106, y: 400 });
  });

  it("SN-3: with several candidates in range the nearest wins", () => {
    const refs = [box(100, 0, 10, 10), box(104, 0, 10, 10)];
    expect(snapPoint({ x: 103, y: 500 }, refs, 5)).toEqual({ x: 104, y: 500 });
  });

  it("SN-11: with no references the point is unchanged", () => {
    expect(snapPoint({ x: 7, y: 9 }, [], 5)).toEqual({ x: 7, y: 9 });
  });

  it("SN-11: the input point and references are not mutated", () => {
    const p = Object.freeze({ x: 103, y: 300 });
    const refs = Object.freeze([Object.freeze(box(100, 100, 50, 40))]);
    expect(snapPoint(p, refs as Box[], 5)).toEqual({ x: 100, y: 300 });
    expect(p).toEqual({ x: 103, y: 300 });
  });
});

describe("snapMove", () => {
  const ref = box(100, 0, 100, 50);

  it("SN-4: the left edge lines up with a reference's left edge, keeping the size", () => {
    const r = snapMove(box(98, 200, 40, 30), [ref], 5);
    expect(r.box).toEqual(box(100, 200, 40, 30));
  });

  it("SN-4: the centre lines up with a reference's centre", () => {
    // box centre 127+20=147, reference centre 100+50=150, shift +3
    const r = snapMove(box(127, 500, 40, 30), [ref], 5);
    expect(r.box).toEqual(box(130, 500, 40, 30));
  });

  it("SN-4: the right edge lines up with a reference's left edge", () => {
    // box right 55+40=95, reference left 100, shift +5
    const r = snapMove(box(55, 500, 40, 30), [ref], 6);
    expect(r.box).toEqual(box(60, 500, 40, 30));
  });

  it("SN-4: the bottom lines up with a reference's bottom", () => {
    // box bottom 22+30=52, reference bottom 50, shift -2; top 22 is 3 from the reference middle 25
    const r = snapMove(box(1000, 22, 40, 30), [ref], 5);
    expect(r.box).toEqual(box(1000, 20, 40, 30));
  });

  it("SN-5: a guide spans the box and the aligned reference", () => {
    const r = snapMove(box(98, 200, 40, 30), [ref], 5);
    expect(r.guides).toEqual([{ kind: "line", vertical: true, pos: 100, from: 0, to: 230 }]);
  });

  it("SN-5: two references lined up at once both show a guide", () => {
    const a = box(100, 0, 30, 30);
    const b = box(110, 300, 30, 30);
    // box left 101 and right 141 each need a shift of -1 to meet a at 100 and b's right edge at 140
    const r = snapMove(box(101, 150, 40, 30), [a, b], 5);
    expect(r.box).toEqual(box(100, 150, 40, 30));
    const vertical = lines(r.guides).filter((g) => g.vertical);
    expect(vertical).toContainEqual({ kind: "line", vertical: true, pos: 100, from: 0, to: 180 });
    expect(vertical).toContainEqual({ kind: "line", vertical: true, pos: 140, from: 150, to: 330 });
  });

  it("SN-5: no alignment means no guides and no movement", () => {
    const r = snapMove(box(300, 300, 40, 30), [ref], 5);
    expect(r.box).toEqual(box(300, 300, 40, 30));
    expect(r.guides).toEqual([]);
  });

  it("SN-11: with no references nothing changes and no guides appear", () => {
    const r = snapMove(box(10, 20, 30, 40), [], 5);
    expect(r).toEqual({ box: box(10, 20, 30, 40), guides: [] });
  });

  it("SN-11: the input box and references are not mutated", () => {
    const b = Object.freeze(box(98, 200, 40, 30));
    const refs = Object.freeze([Object.freeze(ref)]);
    snapMove(b, refs as Box[], 5);
    expect(b).toEqual(box(98, 200, 40, 30));
  });
});

describe("snapResize", () => {
  it("SN-6: only the following edges move; the opposite edges stay exactly", () => {
    const r = snapResize(box(100, 100, 50, 50), { ...none, right: true, bottom: true }, [box(153, 500, 20, 20)], 5);
    expect(r.box).toEqual(box(100, 100, 53, 50));
  });

  it("SN-6: moving only the left edge leaves the right edge where it was", () => {
    // right edge 98+52=150, left edge snaps from 98 to the reference line 100
    const r = snapResize(box(98, 100, 52, 50), { ...none, left: true }, [box(100, 500, 30, 30)], 5);
    expect(r.box.x).toBe(100);
    expect(r.box.x + r.box.width).toBe(150);
    expect(r.box.y).toBe(100);
    expect(r.box.height).toBe(50);
  });

  it("SN-7: an edge snaps to the position that makes the box as wide as a reference", () => {
    // width 58, reference width 60: the right edge moves from 158 to 160
    const r = snapResize(box(100, 100, 58, 50), { ...none, right: true }, [box(500, 500, 60, 20)], 5);
    expect(r.box).toEqual(box(100, 100, 60, 50));
  });

  it("SN-7: an edge snaps to a reference line when that is nearer than the matching size", () => {
    // right edge 158: reference left edge 159 is 1 away, matching width 62 would be 4 away
    const r = snapResize(box(100, 100, 58, 50), { ...none, right: true }, [box(159, 500, 62, 20)], 5);
    expect(r.box).toEqual(box(100, 100, 59, 50));
  });

  it("SN-7: a size is matched on the height too", () => {
    // height 48, reference height 50: the bottom edge moves from 148 to 150
    const r = snapResize(box(100, 100, 50, 48), { ...none, bottom: true }, [box(500, 500, 20, 50)], 5);
    expect(r.box).toEqual(box(100, 100, 50, 50));
  });

  it("SN-8: an axis with neither edge following is left alone", () => {
    // the y lines of the reference (101, 116, 131) are near the box but y does not follow the pointer
    const r = snapResize(box(98, 100, 52, 50), { ...none, left: true }, [box(100, 101, 30, 30)], 5);
    expect(r.box.y).toBe(100);
    expect(r.box.height).toBe(50);
  });

  it("SN-8: when the whole box moves both edges of an axis are left alone", () => {
    const r = snapResize(box(98, 100, 50, 50), { left: true, right: true, top: true, bottom: true }, [box(100, 100, 30, 30)], 5);
    expect(r.box).toEqual(box(98, 100, 50, 50));
  });

  it("SN-8: the other axis still snaps when only one axis has the whole box", () => {
    // x is whole-box (untouched); y: top 98 snaps to 100 with the bottom at 148 fixed
    const r = snapResize(box(98, 98, 50, 50), { left: true, right: true, top: true, bottom: false }, [box(100, 100, 30, 30)], 5);
    expect(r.box).toEqual(box(98, 100, 50, 48));
  });

  it("SN-9: a size guide lists the box and all references of the common width", () => {
    const eq1 = box(300, 500, 60, 20);
    const eq2 = box(400, 600, 60, 70);
    const other = box(500, 700, 45, 20);
    const r = snapResize(box(100, 100, 58, 50), { ...none, right: true }, [eq1, eq2, other], 5);
    expect(r.box).toEqual(box(100, 100, 60, 50));
    const widthGuides = sizes(r.guides).filter((g) => g.axis === "width");
    expect(widthGuides).toHaveLength(1);
    expect(widthGuides[0].value).toBe(60);
    expect(widthGuides[0].boxes).toHaveLength(3);
    expect(widthGuides[0].boxes).toContainEqual(r.box);
    expect(widthGuides[0].boxes).toContainEqual(eq1);
    expect(widthGuides[0].boxes).toContainEqual(eq2);
    expect(sizes(r.guides).filter((g) => g.axis === "height")).toEqual([]);
  });

  it("SN-9: a box already the same size as a reference still shows the size guide", () => {
    const ref = box(300, 500, 60, 20);
    const r = snapResize(box(100, 100, 60, 50), { ...none, right: true }, [ref], 5);
    expect(r.box).toEqual(box(100, 100, 60, 50));
    const g = sizes(r.guides).find((x) => x.axis === "width");
    expect(g?.value).toBe(60);
    expect(g?.boxes).toContainEqual(ref);
  });

  it("SN-9: a box already on a reference line still shows the line guide", () => {
    const r = snapResize(box(100, 100, 60, 50), { ...none, right: true }, [box(100, 500, 30, 30)], 5);
    expect(r.box).toEqual(box(100, 100, 60, 50));
    expect(lines(r.guides)).toContainEqual({ kind: "line", vertical: true, pos: 100, from: 100, to: 530 });
  });

  it("SN-9: the size guide shows the rounded common width", () => {
    const ref = box(300, 500, 60, 20);
    const r = snapResize(box(100, 100, 60.4, 50), { ...none, right: true }, [ref], 0.1);
    expect(sizes(r.guides).find((x) => x.axis === "width")?.value).toBe(60);
  });

  it("SN-10: widths within half a pixel count as the same", () => {
    const ref = box(300, 500, 60, 20);
    const r = snapResize(box(100, 100, 60.4, 50), { ...none, right: true }, [ref], 0.1);
    const g = sizes(r.guides).find((x) => x.axis === "width");
    expect(g?.boxes).toContainEqual(ref);
    expect(g?.boxes).toHaveLength(2);
  });

  it("SN-10: widths a full pixel apart do not count as the same", () => {
    const ref = box(300, 500, 61.2, 20);
    const r = snapResize(box(100, 100, 60, 50), { ...none, right: true }, [ref], 0.1);
    expect(sizes(r.guides).filter((g) => g.boxes.some((b) => b === ref || b.width === 61.2))).toEqual([]);
  });

  it("SN-10: edges within half a pixel count as aligned", () => {
    const r = snapResize(box(100.4, 100, 60, 50), { ...none, right: true }, [box(100, 500, 30, 30)], 0.1);
    const vertical = lines(r.guides).filter((g) => g.vertical);
    expect(vertical.some((g) => Math.abs(g.pos - 100) < 0.5)).toBe(true);
  });

  it("SN-10: edges a full pixel apart do not count as aligned", () => {
    const r = snapResize(box(101.2, 100, 60, 50), { ...none, right: true }, [box(100, 500, 30, 30)], 0.1);
    const vertical = lines(r.guides).filter((g) => g.vertical);
    expect(vertical.some((g) => Math.abs(g.pos - 100) < 0.5)).toBe(false);
  });

  it("SN-11: with no references nothing changes and no guides appear", () => {
    const r = snapResize(box(10, 20, 30, 40), { ...none, right: true, bottom: true }, [], 5);
    expect(r).toEqual({ box: box(10, 20, 30, 40), guides: [] });
  });

  it("SN-11: the input box and references are not mutated", () => {
    const b = Object.freeze(box(100, 100, 58, 50));
    const refs = Object.freeze([Object.freeze(box(500, 500, 60, 20))]);
    snapResize(b, { ...none, right: true }, refs as Box[], 5);
    expect(b).toEqual(box(100, 100, 58, 50));
  });
});
