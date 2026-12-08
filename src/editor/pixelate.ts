import type { Rect } from "../types";

/**
 * Renders `r` of `img` as coarse blocks. Downscaling happens in halving steps so each block is
 * a real average of its pixels: bilinear sampling in a single big step can leave text readable.
 */
export function pixelateRegion(img: HTMLImageElement, r: Rect, blockSize: number): HTMLCanvasElement {
  const w = Math.max(1, Math.round(r.width));
  const h = Math.max(1, Math.round(r.height));
  const targetW = Math.max(1, Math.ceil(w / blockSize));
  const targetH = Math.max(1, Math.ceil(h / blockSize));

  let src: HTMLCanvasElement = document.createElement("canvas");
  src.width = w;
  src.height = h;
  src.getContext("2d")!.drawImage(img, r.x, r.y, r.width, r.height, 0, 0, w, h);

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
  return out;
}
