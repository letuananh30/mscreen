import type { Shape } from "../types";
import { contrastText } from "./geometry";

export interface StyleState {
  color: string;
  highlight: string;
  strokeWidth: number;
  fontSize: number;
  textBg: boolean;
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
export const WIDTHS = [2, 4, 6, 10];
export const FONT_SIZES = [14, 18, 24, 32, 48];
export const PIXEL_BLOCK = 12;
/** Redaction is solid black: no colour choice, so it never reads as an ordinary box. */
export const REDACT_FILL = "#000000";

const DEFAULT_STYLE: StyleState = {
  color: COLORS[0],
  highlight: HIGHLIGHTS[0],
  strokeWidth: 4,
  fontSize: 24,
  textBg: false,
};

const KEY = "mscreen.editor.style";

export function loadStyle(): StyleState {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_STYLE, ...JSON.parse(raw) } : DEFAULT_STYLE;
  } catch {
    return DEFAULT_STYLE;
  }
}

export function saveStyle(s: StyleState): void {
  localStorage.setItem(KEY, JSON.stringify(s));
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
    case "pixelate":
    case "redact":
      return s;
  }
}
