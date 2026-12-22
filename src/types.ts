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
  | "redact"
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

/** How a pixelate box looks: soft, or as square blocks. Both keep the same averages of what is under it. */
export type BlurStyle = "smooth" | "blocks";

export interface PixelateShape extends ShapeBase, Rect {
  type: "pixelate";
  pixelSize: number;
  /** Missing on boxes drawn before there was a choice: those stay "blocks". */
  blur?: BlurStyle;
}

/** An opaque box: what it covers is gone from the saved image for good. */
export interface RedactShape extends ShapeBase, Rect {
  type: "redact";
  fill: string;
}

export type Shape =
  | LineShape
  | BoxShape
  | PenShape
  | TextShape
  | StepShape
  | HighlightShape
  | PixelateShape
  | RedactShape;

export type CaptureKind = "region" | "window" | "fullscreen" | "import" | "video" | "combined";

/** Screenshots put together into a new one, each at the top-left corner and size given (same order as `paths`). */
export interface CombineRequest {
  paths: string[];
  positions: [number, number][];
  /** Width and height each is drawn at: its own, or larger when they are made to fit. */
  sizes: [number, number][];
  width: number;
  height: number;
  /** RGBA, 0 to 255 each. */
  background: [number, number, number, number];
  /** Ticket folder of the new screenshot; null for the Inbox. */
  ticket: string | null;
  /** What its card shows until it is renamed. */
  title: string | null;
}

export interface CaptureSource {
  kind: CaptureKind;
  windowTitle: string | null;
  /** The program that owned the window, e.g. "chrome.exe". */
  appName?: string | null;
}

export interface CaptureDoc {
  version: 1;
  capturedAt: string;
  source: CaptureSource;
  crop: Rect | null;
  shapes: Shape[];
  /** What the capture shows, in the user's words; saved into the PNG too. */
  caption?: string;
  /** Draw the caption in a strip under the image, so it shows wherever the image is pasted. */
  captionOnImage?: boolean;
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
  caption: string | null;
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
  /** Where the recording will be saved; null is the Inbox. */
  ticket: string | null;
  /** Video written so far, in bytes. */
  bytes: number;
  /** The tracker's attachment limit from settings; 0 is off. */
  limitMb: number;
  /** Paused: nothing is being grabbed until it resumes. */
  paused: boolean;
  /** When the current pause began, in ms since 1970; the timer stands still from there. */
  pausedSinceMs: number | null;
  /** The pauses that have ended, together, in ms: left out of the timer. */
  pausedTotalMs: number;
  /** A pause or resume is under way. */
  busy: boolean;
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
  /** A recording, once saved, goes on the clipboard as the file. */
  copyRecordingAfterSave: boolean;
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
  /** Rings where the mouse is pressed, recorded with the video. */
  recordShowClicks: boolean;
  /** Percent kept by lossy exports (JPEG, WebP, AVIF, WebM; MP4, MKV and MOV below 100). */
  exportQuality: number;
  /** Ask before sending captures or exported files to the Recycle Bin. */
  confirmDelete: boolean;
  /** Captures an area straight to the clipboard, without the editor. */
  hotkeyRegionCopy: string;
  /** Records the whole screen the mouse is on; pressed again, it stops. */
  hotkeyRecordFullscreen: string;
  /** Pauses or resumes the recording; held only while one is running. */
  hotkeyPause: string;
  /** Largest attachment the ticket tracker takes, in MB; 0 turns the warning off. */
  attachmentLimitMb: number;
  /** Win+Shift+S opens mscreen's area capture instead of Snipping Tool. */
  takeOverWinShiftS: boolean;
  /** After a capture, a small panel in the screen corner holds it for dragging; the tray icon opens it too. */
  quickPanel: boolean;
  /** Seconds the quick panel stays after a capture, counted once the editor closes; 0 keeps it open. */
  quickPanelSeconds: number;
  /** The first-run hint ("press X to capture") was shown; it never comes back. */
  seenCaptureHint: boolean;
  /** Older versions wrote the source window into every PNG; the one-time cleanup ran. */
  windowTagsStripped: boolean;
}

export type ThemePref = "system" | "light" | "dark" | "twice" | "pinkdark";

/** What the quick panel shows; it starts over each time `seq` changes. */
export interface QuickState {
  seq: number;
  /** The capture just saved, shown first; null shows the newest one. */
  path: string | null;
  /** A recording is being put together; its file is not there yet. */
  saving: boolean;
  /** The capture was put on the clipboard too. */
  copied: boolean;
  /** The editor or player is open: the timer waits until it closes. */
  waiting: boolean;
  /** Hides itself after the seconds in settings; false when opened from the tray. */
  autoHide: boolean;
  /** Already on screen: the change shows as it happens. Otherwise the page gets it drawn out of sight first. */
  shown: boolean;
}

export interface HotkeyStatus {
  region: string | null;
  regionCopy: string | null;
  fullscreen: string | null;
  record: string | null;
  recordFullscreen: string | null;
  pause: string | null;
}

/** Window bounds relative to the monitor's top-left corner, in physical pixels. */
/** A window that a click on the overlay captures; physical pixels on the virtual desktop. */
export interface OverlayWindow extends Rect {
  /** The window's handle, to look for a scrollable area in it. */
  id: number;
  title: string;
  app: string;
}

/** A scrollable area of a window, physical pixels on the virtual desktop, and the ways it scrolls. */
export interface ScrollTarget extends Rect {
  vertical: boolean;
  horizontal: boolean;
  /** Scrolled with the mouse wheel (a Chrome page): the mouse has to stay still meanwhile. */
  wheel: boolean;
}

export interface ScrollRequest {
  window: number;
  x: number;
  y: number;
  horizontal: boolean;
  windowTitle: string | null;
  appName: string | null;
}

/**
 * What the single capture overlay draws, in physical pixels on the virtual desktop. It comes first with
 * the monitors only, then again with `ready` once the frozen screens are grabbed.
 */
export interface OverlaySession {
  id: number;
  /** Where the overlay window is: around every monitor. */
  bounds: Rect;
  monitors: Rect[];
  /** The monitor under the mouse: the hint goes there. */
  focusMonitor: number;
  windows: OverlayWindow[];
  ready: boolean;
  /** The screens are frozen and drawn under the dim; false when picking an area to record, on the live screen,
   *  and while a scrolling capture runs. */
  frozen: boolean;
  /** The area a scrolling capture is scrolling, once found. */
  scrolling: Rect | null;
  /** Picking an area to record rather than to capture. */
  record: boolean;
  /** The area goes straight to the clipboard. */
  copyOnly: boolean;
  /** Where the capture will be saved; null is the Inbox. */
  ticket: string | null;
}

export interface OverlayResult {
  monitor: number;
  /** Physical pixels on the virtual desktop, inside `monitor`. */
  rect: Rect;
  kind: CaptureKind;
  windowTitle: string | null;
  appName: string | null;
}

/** A voice-over just recorded in the player: when its first sample was heard, and how long it is. */
export interface VoiceClip {
  id: number;
  /** Milliseconds since 1970. */
  startedMs: number;
  durationMs: number;
}

/** A piece of a voice-over on the recording's own timeline: `lenMs` of voice `id` from `fromMs`, heard at `atMs`. */
export interface VoicePiece {
  id: number;
  atMs: number;
  fromMs: number;
  lenMs: number;
}

/** A music file picked for the edited copy. */
export interface Music {
  id: number;
  name: string;
  durationMs: number;
}
