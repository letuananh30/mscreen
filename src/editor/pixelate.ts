import type { Rect, RedactShape } from "../types";
import { opaqueFill } from "./style";

/**
 * Renders `r` of `img` as coarse blocks. Downscaling happens in halving steps so each block is
 * a real average of its pixels: bilinear sampling in a single big step can leave text readable.
 * `smooth` blends the blocks into each other instead of showing their edges: it is drawn from the
 * same averages, so it gives away nothing the blocks would not.
 */
export function pixelateRegion(
  img: HTMLImageElement,
  r: Rect,
  blockSize: number,
  covers: RedactShape[] = [],
  smooth = false,
): HTMLCanvasElement {
  const w = Math.max(1, Math.round(r.width));
  const h = Math.max(1, Math.round(r.height));
  const targetW = Math.max(1, Math.ceil(w / blockSize));
  const targetH = Math.max(1, Math.ceil(h / blockSize));

  let src: HTMLCanvasElement = document.createElement("canvas");
  src.width = w;
  src.height = h;
  const sg = src.getContext("2d")!;
  sg.drawImage(img, r.x, r.y, r.width, r.height, 0, 0, w, h);
  for (const c of covers) {
    sg.fillStyle = opaqueFill(c.fill);
    sg.fillRect((c.x - r.x) * (w / r.width), (c.y - r.y) * (h / r.height), c.width * (w / r.width), c.height * (h / r.height));
  }

  while (src.width / 2 >= targetW && src.height / 2 >= targetH) {
    const next = document.createElement("canvas");
    next.width = Math.max(targetW, Math.floor(src.width / 2));
    next.height = Math.max(targetH, Math.floor(src.height / 2));
    next.getContext("2d")!.drawImage(src, 0, 0, next.width, next.height);
    src = next;
  }

  const small = document.createElement("canvas");
  small.width = targetW;
  small.height = targetH;
  small.getContext("2d")!.drawImage(src, 0, 0, targetW, targetH);

  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const g = out.getContext("2d")!;
  g.imageSmoothingEnabled = false;
  g.drawImage(small, 0, 0, w, h);
  if (smooth) {
    // Over the blocks, not instead of them: where smoothing fades at the edges, the blocks keep the box opaque.
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(small, 0, 0, w, h);
  }
  return out;
}

/** The average brightness of `r` in `img`, 0 (black) to 1 (white); 1 when the pixels cannot be read. */
export function averageLuma(img: HTMLImageElement, r: Rect): number {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  const w = Math.min(img.naturalWidth, r.x + r.width) - x;
  const h = Math.min(img.naturalHeight, r.y + r.height) - y;
  if (w < 1 || h < 1) return 1;
  const n = 16;
  const c = document.createElement("canvas");
  c.width = n;
  c.height = n;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, x, y, w, h, 0, 0, n, n);
  try {
    const d = g.getImageData(0, 0, n, n).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return sum / (n * n * 255);
  } catch {
    return 1;
  }
}
