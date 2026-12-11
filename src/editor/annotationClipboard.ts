import type { Rect, Shape, StepShape } from "../types";
import { translateShape, uid } from "./geometry";

// Annotations copied with Ctrl+C. They stay inside mscreen: the system clipboard keeps holding whatever image
// or text it had, and localStorage lets them be pasted into another screenshot, even after a restart.
const KEY = "mscreen.copiedAnnotations";
/** How far each paste lands from the one before, so pasted copies never hide each other. */
export const PASTE_STEP = 16;

export function storeAnnotations(shapes: Shape[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(shapes));
  } catch {
    // Storage can be unavailable; then there is simply nothing to paste.
  }
}

export function storedAnnotations(): Shape[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Shape[]).filter((s) => s && typeof s === "object" && "type" in s) : [];
  } catch {
    return [];
  }
}

/** A rough box around a shape, for placing pasted copies; text has no size until drawn, so it counts as a point. */
function roughBox(s: Shape): Rect {
  switch (s.type) {
    case "arrow":
    case "line":
    case "pen": {
      const xs = s.points.filter((_, i) => i % 2 === 0);
      const ys = s.points.filter((_, i) => i % 2 === 1);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
    }
    case "step":
      return { x: s.x - s.radius, y: s.y - s.radius, width: s.radius * 2, height: s.radius * 2 };
    case "text":
      return { x: s.x, y: s.y, width: 0, height: 0 };
    default:
      return { x: s.x, y: s.y, width: s.width, height: s.height };
  }
}

function union(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Copies of `shapes` with new ids, moved by `offset` in both directions, for a paste or a duplicate. Copies that
 * would land outside `area` (they came from a bigger screenshot) are moved into its middle instead. Step numbers
 * carry on after the highest one already on the image, so the order they show stays readable.
 */
export function copiesOf(shapes: Shape[], offset: number, area: Rect, existing: Shape[]): Shape[] {
  if (shapes.length === 0) return [];
  const box = union(shapes.map(roughBox));
  let dx = offset;
  let dy = offset;
  const placed = { x: box.x + dx, y: box.y + dy, width: box.width, height: box.height };
  const inside =
    placed.x < area.x + area.width && placed.y < area.y + area.height && placed.x + placed.width > area.x && placed.y + placed.height > area.y;
  if (!inside) {
    dx = area.x + Math.max(0, (area.width - box.width) / 2) - box.x;
    dy = area.y + Math.max(0, (area.height - box.height) / 2) - box.y;
  }
  let step = Math.max(0, ...existing.filter((s): s is StepShape => s.type === "step").map((s) => s.n));
  return shapes.map((s) => {
    const moved = { ...translateShape(s, dx, dy), id: uid() };
    return moved.type === "step" ? { ...moved, n: ++step } : moved;
  });
}
