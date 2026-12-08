export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ToolId =
  | "select"
  | "arrow"
  | "line"
  | "rect"
  | "ellipse"
  | "pen"
  | "text"
  | "step"
  | "highlight"
  | "pixelate"
  | "crop";

interface ShapeBase {
  id: string;
}

export interface LineShape extends ShapeBase {
  type: "arrow" | "line";
  points: [number, number, number, number];
  stroke: string;
  strokeWidth: number;
}

export interface BoxShape extends ShapeBase, Rect {
  type: "rect" | "ellipse";
  stroke: string;
  strokeWidth: number;
}

export interface PenShape extends ShapeBase {
  type: "pen";
  points: number[];
  stroke: string;
  strokeWidth: number;
}

export interface TextShape extends ShapeBase {
  type: "text";
  x: number;
  y: number;
  text: string;
  fontSize: number;
  fill: string;
  background: string | null;
}

export interface StepShape extends ShapeBase {
  type: "step";
  x: number;
  y: number;
  n: number;
  fill: string;
  radius: number;
}

export interface HighlightShape extends ShapeBase, Rect {
  type: "highlight";
  fill: string;
}

export interface PixelateShape extends ShapeBase, Rect {
  type: "pixelate";
  pixelSize: number;
}

export type Shape =
  | LineShape
  | BoxShape
  | PenShape
  | TextShape
  | StepShape
  | HighlightShape
  | PixelateShape;

export type CaptureKind = "region" | "window" | "fullscreen" | "import";

export interface CaptureSource {
  kind: CaptureKind;
  windowTitle: string | null;
}

export interface CaptureDoc {
  version: 1;
  capturedAt: string;
  source: CaptureSource;
  crop: Rect | null;
  shapes: Shape[];
}

export interface LoadedCapture {
  path: string;
  originalUrl: string;
  width: number;
  height: number;
  ticket: string | null;
  doc: CaptureDoc;
}

export interface LibraryItem {
  path: string;
  name: string;
  ticket: string | null;
  modifiedMs: number;
  capturedAt: string | null;
  windowTitle: string | null;
}

export interface TicketInfo {
  name: string;
  count: number;
  modifiedMs: number;
}

export interface Settings {
  libraryRoot: string;
  activeTicket: string | null;
  hotkeyRegion: string;
  hotkeyFullscreen: string;
  openEditorAfterCapture: boolean;
  copyAfterCapture: boolean;
  launchAtStartup: boolean;
}

export interface HotkeyStatus {
  region: string | null;
  fullscreen: string | null;
}

/** Window bounds relative to the monitor's top-left corner, in physical pixels. */
export interface OverlayWindow extends Rect {
  title: string;
}

export interface OverlayInfo {
  monitor: number;
  frameUrl: string;
  width: number;
  height: number;
  scaleFactor: number;
  /** True for the monitor under the mouse; only that overlay takes keyboard focus. */
  focused: boolean;
  windows: OverlayWindow[];
}

export interface OverlayResult {
  monitor: number;
  rect: Rect;
  kind: CaptureKind;
  windowTitle: string | null;
}
