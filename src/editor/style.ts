import type { BlurStyle, Shape } from "../types";
import { contrastText } from "./geometry";

export interface StyleState {
  color: string;
  highlight: string;
  strokeWidth: number;
  fontSize: number;
  textBg: boolean;
  /** Block size of a pixelate box, in image pixels. */
  pixelSize: number;
  blur: BlurStyle;
  /** Colour of a redaction: any, but always fully opaque. */
  redact: string;
}

export const COLORS = ["#e53935", "#fb8c00", "#fdd835", "#43a047", "#1e88e5", "#8e24aa", "#111111", "#ffffff"];
export const HIGHLIGHTS = ["#ffeb3b", "#69f0ae", "#40c4ff", "#ff80ab"];
/** Swatches are named in words; a hex code means nothing to most readers or to a screen reader. */
export const COLOR_NAMES: Record<string, string> = {
  "#e53935": "Red",
  "#fb8c00": "Orange",
  "#fdd835": "Yellow",
  "#43a047": "Green",
  "#1e88e5": "Blue",
  "#8e24aa": "Purple",
  "#111111": "Black",
  "#ffffff": "White",
  "#ffeb3b": "Yellow",
  "#69f0ae": "Green",
  "#40c4ff": "Blue",
  "#ff80ab": "Pink",
};
export const STROKE_MIN = 1;
export const STROKE_MAX = 50;
export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 200;
export const PIXEL_BLOCK = 12;
export const PIXEL_SIZE_MIN = 4;
export const PIXEL_SIZE_MAX = 64;
/** Redaction is solid black unless the user picks another colour; never see-through. */
export const REDACT_FILL = "#000000";

const DEFAULT_STYLE: StyleState = {
  color: COLORS[0],
  highlight: HIGHLIGHTS[0],
  strokeWidth: 4,
  fontSize: 24,
  textBg: false,
  pixelSize: PIXEL_BLOCK,
  blur: "smooth",
  redact: REDACT_FILL,
};

/** A whole block size in range; anything else is not one. */
export function isPixelSize(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= PIXEL_SIZE_MIN && v <= PIXEL_SIZE_MAX;
}

const KEY = "mscreen.editor.style";

const HEX = /^#[0-9a-f]{6}$/i;

function hexOr(v: unknown, fallback: string): string {
  return typeof v === "string" && HEX.test(v) ? v : fallback;
}

/** One of the blur looks, given as its own constant so nothing else from `v` is kept. */
export function blurOr(v: unknown, fallback: BlurStyle): BlurStyle {
  if (v === "smooth") return "smooth";
  if (v === "blocks") return "blocks";
  return fallback;
}

function numberOr(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

/** Keeps only fields of the right shape, so an edited or stale stored value cannot reach the canvas. */
export function sanitizeStyle(v: unknown): StyleState {
  const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  return {
    color: hexOr(o.color, DEFAULT_STYLE.color),
    highlight: hexOr(o.highlight, DEFAULT_STYLE.highlight),
    strokeWidth: numberOr(o.strokeWidth, STROKE_MIN, STROKE_MAX, DEFAULT_STYLE.strokeWidth),
    fontSize: numberOr(o.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX, DEFAULT_STYLE.fontSize),
    textBg: typeof o.textBg === "boolean" ? o.textBg : DEFAULT_STYLE.textBg,
    pixelSize: isPixelSize(o.pixelSize) ? o.pixelSize : DEFAULT_STYLE.pixelSize,
    blur: blurOr(o.blur, DEFAULT_STYLE.blur),
    redact: hexOr(o.redact, DEFAULT_STYLE.redact),
  };
}

/**
 * The colour a redaction is drawn in: its own when that is a plain #rrggbb, which has no transparency,
 * else black. A hand-edited file with a see-through fill must not let what is under it show.
 */
export function opaqueFill(fill: string): string {
  return HEX.test(fill) ? fill : REDACT_FILL;
}

export function loadStyle(): StyleState {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? sanitizeStyle(JSON.parse(raw)) : DEFAULT_STYLE;
  } catch {
    return DEFAULT_STYLE;
  }
}

export function saveStyle(s: StyleState): void {
  localStorage.setItem(KEY, JSON.stringify(sanitizeStyle(s)));
}

export function textColors(color: string, textBg: boolean): { fill: string; background: string | null } {
  return textBg ? { fill: contrastText(color), background: color } : { fill: color, background: null };
}

export function stepRadius(fontSize: number): number {
  return Math.round(fontSize * 0.8);
}

/** Applies only the style keys present in `changed` to a shape; returns the same object when nothing applies. */
export function restyle(s: Shape, changed: Partial<StyleState>): Shape {
  const color = changed.color;
  switch (s.type) {
    case "arrow":
    case "line":
    case "rect":
    case "ellipse":
    case "pen": {
      if (color === undefined && changed.strokeWidth === undefined) return s;
      return { ...s, stroke: color ?? s.stroke, strokeWidth: changed.strokeWidth ?? s.strokeWidth };
    }
    case "text": {
      if (color === undefined && changed.textBg === undefined && changed.fontSize === undefined) return s;
      const base = color ?? (s.background ?? s.fill);
      const bg = changed.textBg ?? s.background !== null;
      return { ...s, ...textColors(base, bg), fontSize: changed.fontSize ?? s.fontSize };
    }
    case "step": {
      if (color === undefined && changed.fontSize === undefined) return s;
      return {
        ...s,
        fill: color ?? s.fill,
        radius: changed.fontSize !== undefined ? stepRadius(changed.fontSize) : s.radius,
      };
    }
    case "highlight":
      return changed.highlight !== undefined ? { ...s, fill: changed.highlight } : s;
    case "pixelate": {
      if (changed.pixelSize === undefined && changed.blur === undefined) return s;
      return { ...s, pixelSize: changed.pixelSize ?? s.pixelSize, blur: changed.blur ?? s.blur ?? "blocks" };
    }
    case "redact":
      return changed.redact !== undefined ? { ...s, fill: changed.redact } : s;
  }
}
