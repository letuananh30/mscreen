// Where each screenshot goes when several are combined into one picture. The same numbers draw the preview
// and are sent to Rust to make the picture, so what the dialog shows is what gets saved.
// Nothing is scaled: a smaller screenshot sits in the middle of its cell, with the background around it.

export type CombineLayout = "row" | "column" | "grid" | "feature";

export interface Size {
  width: number;
  height: number;
}

export interface Placed extends Size {
  x: number;
  y: number;
}

export interface Composition extends Size {
  placed: Placed[];
}

/** The layouts that make sense for `n` screenshots: with two, a grid is a row and "one big" is a row too. */
export function layoutsFor(n: number): CombineLayout[] {
  return n <= 2 ? ["row", "column"] : ["row", "column", "grid", "feature"];
}

/** Columns of the grid: as square as the count allows (4 → 2×2, 5 and 6 → 3×2, 7 to 9 → 3×3). */
export function gridColumns(n: number): number {
  return Math.ceil(Math.sqrt(n));
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const max = (xs: number[]) => Math.max(0, ...xs);
/** Offset that centres `inner` in `outer`, in whole pixels. */
const centre = (outer: number, inner: number) => Math.floor((outer - inner) / 2);

/** Lays out screenshots of `sizes`, in that order, with `gap` pixels between them and around the edge. */
export function compose(sizes: Size[], layout: CombineLayout, gap: number): Composition {
  const n = sizes.length;
  if (n === 0) return { width: 0, height: 0, placed: [] };
  switch (layout) {
    case "row": {
      const h = max(sizes.map((s) => s.height));
      let x = gap;
      const placed = sizes.map((s) => {
        const p = { x, y: gap + centre(h, s.height), ...s };
        x += s.width + gap;
        return p;
      });
      return { width: x, height: h + 2 * gap, placed };
    }
    case "column": {
      const w = max(sizes.map((s) => s.width));
      let y = gap;
      const placed = sizes.map((s) => {
        const p = { x: gap + centre(w, s.width), y, ...s };
        y += s.height + gap;
        return p;
      });
      return { width: w + 2 * gap, height: y, placed };
    }
    case "grid": {
      const cols = gridColumns(n);
      const rows = Math.ceil(n / cols);
      const colW = Array.from({ length: cols }, (_, c) => max(sizes.filter((_, i) => i % cols === c).map((s) => s.width)));
      const rowH = Array.from({ length: rows }, (_, r) => max(sizes.slice(r * cols, r * cols + cols).map((s) => s.height)));
      const colX = colW.map((_, c) => gap + sum(colW.slice(0, c)) + gap * c);
      const rowY = rowH.map((_, r) => gap + sum(rowH.slice(0, r)) + gap * r);
      const placed = sizes.map((s, i) => {
        const c = i % cols;
        const r = Math.floor(i / cols);
        return { x: colX[c] + centre(colW[c], s.width), y: rowY[r] + centre(rowH[r], s.height), ...s };
      });
      return { width: sum(colW) + gap * (cols + 1), height: sum(rowH) + gap * (rows + 1), placed };
    }
    case "feature": {
      // The first screenshot on the left at full size, the others stacked in a column on its right.
      const [first, ...rest] = sizes;
      const restW = max(rest.map((s) => s.width));
      const restH = sum(rest.map((s) => s.height)) + gap * Math.max(0, rest.length - 1);
      const h = Math.max(first.height, restH);
      const placed: Placed[] = [{ x: gap, y: gap + centre(h, first.height), ...first }];
      const left = gap + first.width + gap;
      let y = gap + centre(h, restH);
      for (const s of rest) {
        placed.push({ x: left + centre(restW, s.width), y, ...s });
        y += s.height + gap;
      }
      return { width: left + restW + gap, height: h + 2 * gap, placed };
    }
  }
}
