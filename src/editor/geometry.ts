import type { Rect, Shape } from "../types";

export function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function normRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/** Second corner of a square that grows from (x1, y1) toward (x2, y2). */
export function squareCorner(x1: number, y1: number, x2: number, y2: number): [number, number] {
  const side = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
  return [x1 + Math.sign(x2 - x1 || 1) * side, y1 + Math.sign(y2 - y1 || 1) * side];
}

/** End point snapped to the nearest 45° direction from (x1, y1). */
export function snapAngle(x1: number, y1: number, x2: number, y2: number): [number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  return [x1 + Math.cos(angle) * len, y1 + Math.sin(angle) * len];
}

export function intersect(r: Rect, width: number, height: number): Rect {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  const right = Math.min(width, r.x + r.width);
  const bottom = Math.min(height, r.y + r.height);
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

export function roundRect(r: Rect): Rect {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return { x, y, width: Math.round(r.x + r.width) - x, height: Math.round(r.y + r.height) - y };
}

export function translateShape(s: Shape, dx: number, dy: number): Shape {
  switch (s.type) {
    case "arrow":
    case "line":
      return { ...s, points: [s.points[0] + dx, s.points[1] + dy, s.points[2] + dx, s.points[3] + dy] };
    case "pen":
      return { ...s, points: s.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
    default:
      return { ...s, x: s.x + dx, y: s.y + dy };
  }
}

/** Shapes smaller than this (in image pixels) are treated as accidental clicks. */
export function isTooSmall(s: Shape): boolean {
  switch (s.type) {
    case "arrow":
    case "line":
      return Math.hypot(s.points[2] - s.points[0], s.points[3] - s.points[1]) < 4;
    case "pen":
      return s.points.length < 4;
    case "rect":
    case "ellipse":
    case "highlight":
    case "pixelate":
    case "redact":
      return s.width < 3 || s.height < 3;
    default:
      return false;
  }
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const n = Number.parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastText(bg: string): string {
  return luminance(bg) > 0.4 ? "#111111" : "#ffffff";
}
