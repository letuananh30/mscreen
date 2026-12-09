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

export type CaptureKind = "region" | "window" | "fullscreen" | "import" | "video";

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
  /** Screenshots open in the editor; videos (screen recordings) in the player. */
  kind: "image" | "video";
  durationMs: number | null;
  ticket: string | null;
  modifiedMs: number;
  /** Bytes of the image or video. */
  size: number;
  capturedAt: string | null;
  windowTitle: string | null;
}

/** A whiteboard in the library's boards folder: an Excalidraw drawing, apart from captures and recordings. */
export interface BoardItem {
  path: string;
  name: string;
  /** The picture of the board, for its card and the clipboard; null until something is drawn. */
  preview: string | null;
  modifiedMs: number;
  /** Bytes of the drawing file. */
  size: number;
}

export type ImageExportFormat = "png" | "jpeg" | "webp" | "webp-lossless" | "avif" | "bmp" | "tiff";
export type VideoExportFormat = "mp4" | "webm" | "mkv" | "mov" | "gif";
export type ExportFormat = ImageExportFormat | VideoExportFormat;

export interface RecordingStatus {
  active: boolean;
  /** Start time in milliseconds since 1970, for the timer. */
  startedMs: number;
  microphone: boolean;
  systemAudio: boolean;
  /** Audio sources that could not be opened; the recording goes on without them. */
  warnings: string[];
}

export interface Failure {
  path: string;
  error: string;
}

/** A file in the library's exports folder: a copy in another format, not an editable capture. */
export interface ExportItem {
  path: string;
  name: string;
  ticket: string | null;
  /** Sub-folder of the exports folder as named on disk ("_inbox" or a ticket); null directly in it. */
  folder: string | null;
  /** Upper-case extension, e.g. "JPG". */
  format: string;
  size: number;
  modifiedMs: number;
}

export interface ExportReport {
  written: string[];
  failed: Failure[];
}

export interface CompressReport {
  compressed: number;
  unchanged: number;
  bytesBefore: number;
  bytesAfter: number;
  failed: Failure[];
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
  theme: ThemePref;
  hotkeyRecord: string;
  recordMicrophone: boolean;
  /** null: the Windows default microphone. */
  microphoneName: string | null;
  recordSystemAudio: boolean;
  recordFps: number;
  /** Seconds counted down before a recording starts; 0 starts at once. */
  recordCountdown: number;
  /** Percent kept by lossy exports (JPEG, WebP, AVIF, WebM; MP4, MKV and MOV below 100). */
  exportQuality: number;
  /** Ask before sending captures or exported files to the Recycle Bin. */
  confirmDelete: boolean;
}

export type ThemePref = "system" | "light" | "dark";

export interface HotkeyStatus {
  region: string | null;
  fullscreen: string | null;
  record: string | null;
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
  /** Picking an area to record rather than to capture. */
  record: boolean;
}

export interface OverlayResult {
  monitor: number;
  rect: Rect;
  kind: CaptureKind;
  windowTitle: string | null;
}
