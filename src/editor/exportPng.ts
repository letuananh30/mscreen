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
