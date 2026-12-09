import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type {
  BoardItem,
  CaptureDoc,
  CompressReport,
  ExportFormat,
  ExportItem,
  ExportReport,
  HotkeyStatus,
  LibraryItem,
  LoadedCapture,
  OverlayInfo,
  OverlayResult,
  RecordingStatus,
  Settings,
  TicketInfo,
} from "../types";
import { createMockApi } from "./mock";

export type AppEvent =
  | "library-changed"
  | "capture-saved"
  | "editor-open"
  | "video-open"
  | "open-settings"
  | "settings-changed"
  | "recording-changed"
  | "export-progress"
  | "capture-renamed"
  | "board-open"
  | "board-saved"
  | "notice";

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
  listBoards(): Promise<BoardItem[]>;
  /** Creates an empty board; a blank name gives "Untitled board". Resolves to its path. */
  createBoard(name: string): Promise<string>;
  /** The board's Excalidraw scene, as the JSON text on disk. */
  loadBoard(path: string): Promise<string>;
  /** Saves the scene and the picture of it; `preview` is null when nothing is drawn. */
  saveBoard(path: string, json: string, preview: Uint8Array<ArrayBuffer> | null): Promise<void>;
  getSettings(): Promise<Settings>;
  saveSettings(settings: Settings, moveExisting?: boolean): Promise<Settings>;
  setHotkeysPaused(paused: boolean): Promise<void>;
  hotkeyStatus(): Promise<HotkeyStatus>;
  setActiveTicket(ticket: string | null): Promise<void>;
  /** Whether deleting captures or exported files asks first. */
  setConfirmDelete(on: boolean): Promise<void>;
  startCapture(kind: CaptureKind): Promise<void>;
  /** Screenshots open in the editor, recordings in the video window, boards in the board window. */
  openEditor(path: string): Promise<void>;
  stopRecording(): Promise<void>;
  cancelRecording(): Promise<void>;
  /** Esc on the countdown: the recording does not start. */
  cancelCountdown(): Promise<void>;
  recordingStatus(): Promise<RecordingStatus>;
  listMicrophones(): Promise<string[]>;
  /** Saves the kept [startMs, endMs) parts, joined, as a new recording next to the original; returns its path. */
  cutVideo(path: string, keep: [number, number][]): Promise<string>;
  /** A URL the <video> element can seek in. */
  mediaUrl(path: string): string;
  showLibrary(): Promise<void>;
  /** Shows the calling editor or player window, which opens hidden until its page has drawn. */
  windowReady(): Promise<void>;
  overlayInfo(monitor: number): Promise<OverlayInfo>;
  overlayFinish(result: OverlayResult | null): Promise<void>;
  pickFolder(current: string): Promise<string | null>;
  /** Messages that need no answer (a recording saved without sound…), handed out once. */
  takeNotices(): Promise<string[]>;
  /** Drags files out of the app like Explorer does; call it from dragstart, while the button is down. */
  startDrag(paths: string[]): Promise<void>;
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

interface RawOverlayInfo extends Omit<OverlayInfo, "frameUrl"> {
  captureId: number;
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
    listBoards: () => invoke<BoardItem[]>("list_boards"),
    createBoard: (name) => invoke<string>("create_board", { name }),
    loadBoard: (path) => invoke<string>("load_board", { path }),
    async saveBoard(path, json, preview) {
      const headers = { "x-path": encodeURIComponent(path) };
      await invoke("save_board", new TextEncoder().encode(json), { headers });
      await invoke("save_board_preview", preview ?? new Uint8Array(0), { headers });
    },
    getSettings: () => invoke<Settings>("get_settings"),
    saveSettings: (settings, moveExisting = false) => invoke<Settings>("save_settings", { settings, moveExisting }),
    setHotkeysPaused: (paused) => invoke("set_hotkeys_paused", { paused }),
    hotkeyStatus: () => invoke<HotkeyStatus>("hotkey_status"),
    setActiveTicket: (ticket) => invoke("set_active_ticket", { ticket }),
    setConfirmDelete: (on) => invoke("set_confirm_delete", { on }),
    startCapture: (kind) => invoke("start_capture", { kind }),
    openEditor: (path) => invoke("open_editor", { path }),
    stopRecording: () => invoke("stop_recording"),
    cancelRecording: () => invoke("cancel_recording"),
    cancelCountdown: () => invoke("cancel_countdown"),
    recordingStatus: () => invoke<RecordingStatus>("recording_status"),
    listMicrophones: () => invoke<string[]>("list_microphones"),
    cutVideo: (path, keep) => invoke<string>("cut_video", { path, keep }),
    mediaUrl: (path) => protoUrl("media", { path }),
    showLibrary: () => invoke("show_library"),
    windowReady: () => invoke("window_ready"),
    async overlayInfo(monitor) {
      const raw = await invoke<RawOverlayInfo>("overlay_info", { monitor });
      return { ...raw, frameUrl: protoUrl("frame", { m: monitor, id: raw.captureId }) };
    },
    overlayFinish: (result) => invoke("overlay_finish", { result }),
    async pickFolder(current) {
      const picked = await openDialog({ directory: true, defaultPath: current });
      return typeof picked === "string" ? picked : null;
    },
    takeNotices: () => invoke<string[]>("take_notices"),
    startDrag: (paths) => invoke("start_drag", { paths }),
    on: (event, cb) => listen(event, (e) => cb(e.payload as never)),
  };
}

export const api: Api = isTauri ? createTauriApi() : createMockApi();
