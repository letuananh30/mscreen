import type Konva from "konva";
import type { Rect } from "../types";

/**
 * Renders the content layer at the image's native resolution, independent of the current zoom.
 * The stage transform is reset only for the duration of this synchronous call, so nothing flickers.
 */
export function renderLayer(stage: Konva.Stage, layer: Konva.Layer, r: Rect): HTMLCanvasElement {
  const scale = stage.scale();
  const pos = stage.position();
  // A text node is hidden while its textarea is open; the saved image must still contain it.
  const hidden = layer.find(".shape").filter((n) => !n.visible());
  hidden.forEach((n) => n.visible(true));
  stage.scale({ x: 1, y: 1 });
  stage.position({ x: 0, y: 0 });
  try {
    return layer.toCanvas({ x: r.x, y: r.y, width: r.width, height: r.height, pixelRatio: 1 });
  } finally {
    stage.scale(scale);
    stage.position(pos);
    hidden.forEach((n) => n.visible(false));
  }
}

export async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array<ArrayBuffer>> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("PNG encoding failed");
  return new Uint8Array(await blob.arrayBuffer());
}

export const CAPTION_FONT = '"Segoe UI", system-ui, sans-serif';

/** Caption text size and spacing for an image `width` pixels wide, in image pixels. */
export function captionLayout(width: number) {
  const fontSize = Math.max(14, Math.min(32, Math.round(width / 45)));
  return { fontSize, pad: Math.round(fontSize * 0.7), lineHeight: Math.round(fontSize * 1.35) };
}

/** Greedy word wrap; a word longer than the line is broken between characters. */
function wrapText(g: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (g.measureText(next).width <= maxWidth) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const ch of word) {
        if (g.measureText(line + ch).width > maxWidth && line) {
          lines.push(line);
          line = "";
        }
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** The image with the caption in a white strip under it, so the words go wherever the picture is pasted. */
export function withCaption(src: HTMLCanvasElement, caption: string): HTMLCanvasElement {
  const text = caption.trim();
  if (!text) return src;
  const { fontSize, pad, lineHeight } = captionLayout(src.width);
  const font = `${fontSize}px ${CAPTION_FONT}`;
  const measure = document.createElement("canvas").getContext("2d")!;
  measure.font = font;
  const lines = wrapText(measure, text, Math.max(1, src.width - pad * 2));
  const strip = lines.length * lineHeight + pad * 2;
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height + strip;
  const g = out.getContext("2d")!;
  g.drawImage(src, 0, 0);
  g.fillStyle = "#ffffff";
  g.fillRect(0, src.height, out.width, strip);
  g.fillStyle = "#d0d0d0";
  g.fillRect(0, src.height, out.width, 1);
  g.fillStyle = "#111111";
  g.font = font;
  g.textBaseline = "top";
  lines.forEach((line, i) => g.fillText(line, pad, src.height + pad + i * lineHeight + (lineHeight - fontSize) / 2));
  return out;
}
