import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  CaptureDoc,
  CompressReport,
  ExportFormat,
  ExportItem,
  ExportReport,
  HotkeyStatus,
  LibraryItem,
  LoadedCapture,
  OverlayResult,
  OverlaySession,
  QuickState,
  ScrollRequest,
  ScrollTarget,
  RecordingStatus,
  Settings,
  TicketInfo,
  CombineRequest,
  Music,
  VoiceClip,
  VoicePiece,
} from "../types";
import { createMockApi } from "./mock";

export type AppEvent =
  | "library-changed"
  | "capture-saved"
  | "capture-created"
  | "editor-open"
  | "video-open"
  | "open-settings"
  | "settings-changed"
  | "recording-changed"
  | "recording-paused"
  | "rec-click"
  | "export-progress"
  | "cut-progress"
  | "capture-renamed"
  | "notice"
  | "quick-changed"
  | "quick-hidden"
  | "drag-ended"
  | "overlay-session"
  | "scroll-progress";

/** Payload of "scroll-progress": frames grabbed so far and the length joined, in pixels. */
export interface ScrollProgress {
  frames: number;
  length: number;
}

/** Payload of "capture-renamed": an open editor or player follows its file to the new name. */
export interface Renamed {
  from: string;
  to: string;
}

export type CaptureKind = "region" | "region-copy" | "fullscreen" | "record-region" | "record-fullscreen";

/** Payload of "capture-saved": the editor rewrote one image, so only that card needs refreshing. */
export interface CaptureSaved {
  path: string;
  modifiedMs: number;
}

export interface LibraryListing {
  tickets: TicketInfo[];
  items: LibraryItem[];
}

export interface Api {
  loadCapture(path: string): Promise<LoadedCapture>;
  saveCapture(path: string, doc: CaptureDoc, png: Uint8Array<ArrayBuffer>): Promise<void>;
  copyPng(png: Uint8Array<ArrayBuffer>): Promise<void>;
  copyFile(path: string): Promise<void>;
  /** Several captures go on the clipboard as files, like Ctrl+C in Explorer. */
  copyFiles(paths: string[]): Promise<void>;
  reveal(paths: string | string[]): Promise<void>;
  listLibrary(): Promise<LibraryListing>;
  thumbUrl(item: { path: string; modifiedMs: number }): string;
  createTicket(name: string): Promise<string>;
  moveItem(path: string, ticket: string | null): Promise<string>;
  deleteItem(path: string): Promise<void>;
  /** Renames a capture (with its sidecars) or an exported file, keeping the extension; resolves to the new path. */
  renameItem(path: string, name: string): Promise<string>;
  /** Sends a ticket folder and its captures to the Recycle Bin; the active ticket falls back to the Inbox. */
  deleteTicket(name: string): Promise<void>;
  /** Writes copies into the library's exports folder, in a sub-folder per ticket. */
  exportImages(paths: string[], format: ExportFormat): Promise<ExportReport>;
  listExports(): Promise<ExportItem[]>;
  compressImages(paths: string[]): Promise<CompressReport>;
  /** Width and height of each picture, read from its file. */
  imageSizes(paths: string[]): Promise<{ width: number; height: number }[]>;
  /** Puts screenshots together into a new screenshot; the ones used stay as they were. Resolves to its path. */
  combineImages(request: CombineRequest): Promise<string>;
  /** Stops the running job of this kind; what is already written stays. */
  cancelJob(kind: "export" | "compress" | "cut"): Promise<void>;
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings, moveExisting?: boolean): Promise<Settings>;
  setHotkeysPaused(paused: boolean): Promise<void>;
  hotkeyStatus(): Promise<HotkeyStatus>;
  setActiveTicket(ticket: string | null): Promise<void>;
  /** Whether deleting captures or exported files asks first. */
  setConfirmDelete(on: boolean): Promise<void>;
  /** `from: "quick"`: started on the quick panel, which stays put instead of hiding like the library. */
  startCapture(kind: CaptureKind, from?: "quick"): Promise<void>;
  /** Screenshots open in the editor, recordings in the video window. */
  openEditor(path: string): Promise<void>;
  stopRecording(): Promise<void>;
  /** Esc on the countdown: the recording does not start. */
  cancelCountdown(): Promise<void>;
  /** Start now on the countdown: the recording starts without waiting for the count. */
  skipCountdown(): Promise<void>;
  /** Stops grabbing until `resumeRecording`; the pause is marked in the saved video. */
  pauseRecording(): Promise<void>;
  resumeRecording(): Promise<void>;
  /** Turns the microphone or computer sound on or off during a recording; off is silence in the video. */
  setRecordingSource(source: "microphone" | "system", on: boolean): Promise<void>;
  /** Where a recording was paused: [where in the video, how long], in ms. */
  videoPauses(path: string): Promise<[number, number][]>;
  recordingStatus(): Promise<RecordingStatus>;
  listMicrophones(): Promise<string[]>;
  /** Saves the kept [startMs, endMs) parts, joined, as a new recording next to the original; returns its path. */
  /**
   * Saves the kept parts as an edited copy. `sound` false leaves the recording's own sound out; `voices`
   * and `music` (from `stopVoiceover` and `pickMusic`) are mixed in.
   */
  cutVideo(
    path: string,
    keep: [number, number][],
    sound?: boolean,
    voices?: VoicePiece[],
    music?: { id: number; volume: number } | null,
  ): Promise<string>;
  /** Starts recording a voice-over from the microphone chosen in Settings; resolves once it listens. */
  startVoiceover(): Promise<number>;
  stopVoiceover(id: number): Promise<VoiceClip>;
  /** Asks for a music file; null when the dialog was closed. */
  pickMusic(): Promise<Music | null>;
  voiceUrl(id: number): string;
  musicUrl(id: number): string;
  /** Whether a recording has sound to leave out. */
  videoHasSound(path: string): Promise<boolean>;
  /** A URL the <video> element can seek in. */
  mediaUrl(path: string): string;
  /** `count` frames of a recording side by side, evenly spaced over it, each 80 px high. */
  filmstripUrl(path: string, count: number): string;
  showLibrary(): Promise<void>;
  /** Shows the calling editor or player window, which opens hidden until its page has drawn. */
  windowReady(): Promise<void>;
  /** What the capture overlay draws; null when no capture is in progress. */
  overlaySession(): Promise<OverlaySession | null>;
  /** The frozen screen of one monitor of a capture, for the overlay. */
  frameUrl(monitor: number, captureId: number): string;
  /** The scrollable area of a window under a point, if any. */
  scrollTarget(window: number, x: number, y: number): Promise<ScrollTarget | null>;
  startScrollCapture(request: ScrollRequest): Promise<void>;
  overlayFinish(result: OverlayResult | null): Promise<void>;
  pickFolder(current: string): Promise<string | null>;
  /** Messages that need no answer (a recording saved without sound…), handed out once. */
  takeNotices(): Promise<string[]>;
  /** Drags files out of the app like Explorer does; call it from dragstart, while the button is down. */
  startDrag(paths: string[]): Promise<void>;
  quickState(): Promise<QuickState>;
  /** The quick panel has drawn showing `seq`: a hidden panel waits for this before it shows. */
  quickReady(seq: number): Promise<void>;
  hideQuick(): Promise<void>;
  /** Widens the quick panel for the Combine dialog (`true`), or brings it back to its usual size. */
  setQuickWide(wide: boolean): Promise<void>;
  on<T = unknown>(event: AppEvent, cb: (payload: T) => void): Promise<() => void>;
}

export const isTauri = "__TAURI_INTERNALS__" in window;

/** Tauri serves custom URI schemes at http://<scheme>.localhost/ on Windows. */
export function protoUrl(route: string, params: Record<string, string | number>): string {
  const query = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)]),
  );
  return `http://mscreen.localhost/${route}?${query}`;
}

interface RawLoadedCapture extends Omit<LoadedCapture, "originalUrl"> {
  originalPath: string;
  modifiedMs: number;
}

function createTauriApi(): Api {
  return {
    async loadCapture(path) {
      const raw = await invoke<RawLoadedCapture>("load_capture", { path });
      return {
        path: raw.path,
        width: raw.width,
        height: raw.height,
        ticket: raw.ticket,
        doc: raw.doc,
        originalUrl: protoUrl("file", { path: raw.originalPath, v: raw.modifiedMs }),
      };
    },
    async saveCapture(path, doc, png) {
      await invoke("save_doc", { path, doc });
      await invoke("save_png", png, { headers: { "x-path": encodeURIComponent(path) } });
    },
    copyPng: (png) => invoke("copy_png", png),
    copyFile: (path) => invoke("copy_file_image", { path }),
    copyFiles: (paths) => invoke("copy_files", { paths }),
    reveal: (paths) => revealItemInDir(paths),
    listLibrary: () => invoke<LibraryListing>("list_library"),
    thumbUrl: (item) => protoUrl("thumb", { path: item.path, v: item.modifiedMs }),
    createTicket: (name) => invoke<string>("create_ticket", { name }),
    moveItem: (path, ticket) => invoke<string>("move_item", { path, ticket }),
    deleteItem: (path) => invoke("delete_item", { path }),
    renameItem: (path, name) => invoke<string>("rename_item", { path, name }),
    deleteTicket: (name) => invoke("delete_ticket", { name }),
    exportImages: (paths, format) => invoke<ExportReport>("export_images", { paths, format }),
    listExports: () => invoke<ExportItem[]>("list_exports"),
    compressImages: (paths) => invoke<CompressReport>("compress_images", { paths }),
    async imageSizes(paths) {
      const sizes = await invoke<[number, number][]>("image_sizes", { paths });
      return sizes.map(([width, height]) => ({ width, height }));
    },
    combineImages: (request) => invoke<string>("combine_images", { request }),
    cancelJob: (kind) => invoke("cancel_job", { kind }),
    getSettings: () => invoke<Settings>("get_settings"),
    saveSettings: (settings, moveExisting = false) => invoke<Settings>("save_settings", { settings, moveExisting }),
    setHotkeysPaused: (paused) => invoke("set_hotkeys_paused", { paused }),
    hotkeyStatus: () => invoke<HotkeyStatus>("hotkey_status"),
    setActiveTicket: (ticket) => invoke("set_active_ticket", { ticket }),
    setConfirmDelete: (on) => invoke("set_confirm_delete", { on }),
    startCapture: (kind, from) => invoke("start_capture", { kind, from: from ?? null }),
    openEditor: (path) => invoke("open_editor", { path }),
    stopRecording: () => invoke("stop_recording"),
    cancelCountdown: () => invoke("cancel_countdown"),
    skipCountdown: () => invoke("skip_countdown"),
    pauseRecording: () => invoke("pause_recording"),
    resumeRecording: () => invoke("resume_recording"),
    setRecordingSource: (source, on) => invoke("set_recording_source", { source, on }),
    videoPauses: (path) => invoke<[number, number][]>("video_pauses", { path }),
    recordingStatus: () => invoke<RecordingStatus>("recording_status"),
    listMicrophones: () => invoke<string[]>("list_microphones"),
    cutVideo: (path, keep, sound = true, voices = [], music = null) =>
      invoke<string>("cut_video", { path, keep, sound, voices, music }),
    startVoiceover: () => invoke<number>("start_voiceover"),
    stopVoiceover: (id) => invoke<VoiceClip>("stop_voiceover", { id }),
    pickMusic: () => invoke<Music | null>("pick_music"),
    voiceUrl: (id) => protoUrl("voice", { id }),
    musicUrl: (id) => protoUrl("music", { id }),
    videoHasSound: (path) => invoke<boolean>("video_has_sound", { path }),
    mediaUrl: (path) => protoUrl("media", { path }),
    filmstripUrl: (path, count) => protoUrl("filmstrip", { path, n: count }),
    showLibrary: () => invoke("show_library"),
    windowReady: () => invoke("window_ready"),
    overlaySession: () => invoke<OverlaySession | null>("overlay_session"),
    frameUrl: (monitor, captureId) => protoUrl("frame", { m: monitor, id: captureId }),
    scrollTarget: (window, x, y) => invoke<ScrollTarget | null>("scroll_target", { window, x, y }),
    startScrollCapture: (request) => invoke("start_scroll_capture", { request }),
    overlayFinish: (result) => invoke("overlay_finish", { result }),
    async pickFolder(current) {
      const picked = await openDialog({ directory: true, defaultPath: current });
      return typeof picked === "string" ? picked : null;
    },
    takeNotices: () => invoke<string[]>("take_notices"),
    startDrag: (paths) => invoke("start_drag", { paths }),
    quickState: () => invoke<QuickState>("quick_state"),
    quickReady: (seq) => invoke("quick_ready", { seq }),
    hideQuick: () => invoke("hide_quick"),
    setQuickWide: (wide) => invoke("set_quick_wide", { wide }),
    on: (event, cb) => listen(event, (e) => cb(e.payload as never)),
  };
}

export const api: Api = isTauri ? createTauriApi() : createMockApi();
