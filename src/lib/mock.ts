// In-memory stand-in for the Rust backend, used when the UI runs outside Tauri (vite dev in a browser).
import type { Api, AppEvent, LibraryListing } from "./api";
import type { CaptureDoc, ExportItem, LibraryItem, OverlayResult, OverlaySession, Settings, TicketInfo } from "../types";
import { sanitizeTicket } from "./ticket";

interface MockEntry {
  item: LibraryItem;
  doc: CaptureDoc;
  originalUrl: string;
  flatUrl: string | null;
  width: number;
  height: number;
}

const ROOT = "C:\\Users\\me\\Pictures\\mscreen";
const PEOPLE = ["Olivia Bennett", "James Carter", "Sophia Turner", "Liam Foster", "Emma Hughes", "Noah Reed"];
// The pictures on the project page ask for a theme with ?theme=light; the real app keeps it in settings.
/** The pretend recording's pause: when it began, and the pauses that have ended. */
let mockPausedSince: number | null = null;
let mockPausedTotal = 0;
/** The sound sources of the mock recording, as turned on or off on its bar; null follows the settings. */
let mockSources: { microphone: boolean; systemAudio: boolean } | null = null;
/** Fixed once, as the backend's is: the timer is worked out from it. */
const mockStarted = Date.now() - 83_000;

const THEMES = ["system", "light", "dark", "twice", "pinkdark"] as const;
const urlTheme = new URLSearchParams(location.search).get("theme");
const startTheme: Settings["theme"] = (THEMES as readonly string[]).includes(urlTheme ?? "") ? (urlTheme as Settings["theme"]) : "light";

function drawSample(seed: number, w: number, h: number): string {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f3f4f6";
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#1f2937";
  g.fillRect(0, 0, w, 48);
  g.fillStyle = "#ffffff";
  g.font = "600 20px Segoe UI";
  g.fillText(`Customer Portal - Ticket AX-${1200 + seed}`, 20, 31);
  g.fillStyle = "#e5e7eb";
  g.fillRect(0, 48, 240, h - 48);
  g.font = "16px Segoe UI";
  ["Dashboard", "Users", "Spaces", "Settings", "Reports"].forEach((t, i) => {
    g.fillStyle = "#374151";
    g.fillText(t, 24, 96 + i * 40);
  });
  g.fillStyle = "#fee2e2";
  g.fillRect(270, 70, w - 300, 56);
  g.fillStyle = "#b91c1c";
  g.font = "600 17px Segoe UI";
  g.fillText("Error: Object reference not set to an instance of an object.", 290, 104);
  g.fillStyle = "#ffffff";
  g.fillRect(270, 150, w - 300, 60 + PEOPLE.length * 44);
  g.fillStyle = "#111827";
  g.font = "600 16px Segoe UI";
  ["Name", "Email", "Phone", "Status"].forEach((t, i) => g.fillText(t, 290 + i * 300, 186));
  g.font = "16px Segoe UI";
  PEOPLE.forEach((p, i) => {
    const y = 236 + i * 44;
    g.fillStyle = "#374151";
    g.fillText(p, 290, y);
    g.fillText(`user${i + seed}@example.com`, 590, y);
    g.fillText(`+1 555 0${(100 + i * 17 + seed).toString().padStart(3, "0")}`, 890, y);
    g.fillStyle = i % 3 === 1 ? "#dc2626" : "#16a34a";
    g.fillText(i % 3 === 1 ? "Error 500" : "Active", 1190, y);
  });
  return c.toDataURL("image/png");
}

function newDoc(kind: CaptureDoc["source"]["kind"], title: string | null): CaptureDoc {
  return {
    version: 1,
    capturedAt: new Date().toISOString(),
    source: { kind, windowTitle: title },
    crop: null,
    shapes: [],
  };
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** A few seconds of moving test picture, recorded in the browser, stand in for a screen recording. */
let mockVideoUrl = "";
function makeMockVideo() {
  if (mockVideoUrl || typeof MediaRecorder === "undefined") return;
  mockVideoUrl = "pending";
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 360;
  const g = c.getContext("2d")!;
  const chunks: Blob[] = [];
  const rec = new MediaRecorder(c.captureStream(30), { mimeType: "video/webm" });
  rec.ondataavailable = (e) => chunks.push(e.data);
  rec.onstop = () => (mockVideoUrl = URL.createObjectURL(new Blob(chunks, { type: "video/webm" })));
  const t0 = performance.now();
  const draw = () => {
    const t = (performance.now() - t0) / 1000;
    g.fillStyle = "#1d2027";
    g.fillRect(0, 0, 640, 360);
    g.fillStyle = "#4f8cff";
    g.fillRect(40 + ((t * 120) % 520), 140, 80, 80);
    g.fillStyle = "#fff";
    g.font = "28px Segoe UI";
    g.fillText(`${t.toFixed(1)} s`, 24, 48);
    if (t < 6) requestAnimationFrame(draw);
    else rec.stop();
  };
  rec.start();
  draw();
}
function mockVideo(): string {
  makeMockVideo();
  return mockVideoUrl === "pending" ? "" : mockVideoUrl;
}

/** The mock video's frames side by side, as the backend's filmstrip: 6 s of a square moving right. */
const mockStrips = new Map<number, string>();
function mockFilmstrip(count: number): string {
  const cached = mockStrips.get(count);
  if (cached) return cached;
  const w = 142;
  const c = document.createElement("canvas");
  c.width = count * w;
  c.height = 80;
  const g = c.getContext("2d")!;
  for (let k = 0; k < count; k++) {
    const t = ((k + 0.5) / count) * 6;
    g.fillStyle = "#1d2027";
    g.fillRect(k * w, 0, w, 80);
    g.fillStyle = "#4f8cff";
    g.fillRect(k * w + ((40 + ((t * 120) % 520)) / 640) * w, 31, 18, 18);
    g.fillStyle = "#fff";
    g.font = "12px Segoe UI";
    g.fillText(`${t.toFixed(1)} s`, k * w + 6, 16);
  }
  const url = c.toDataURL("image/jpeg", 0.8);
  mockStrips.set(count, url);
  return url;
}

function pathFor(ticket: string | null, name: string): string {
  return `${ROOT}\\${ticket ?? "_inbox"}\\${name}.png`;
}

function blobUrl(png: Uint8Array<ArrayBuffer>): string {
  return URL.createObjectURL(new Blob([png], { type: "image/png" }));
}

async function writeClipboard(blob: Blob): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

export function createMockApi(): Api {
  const bus = new EventTarget();
  const entries = new Map<string, MockEntry>();
  const emptyTickets = new Set<string>();
  let settings: Settings = {
    libraryRoot: ROOT,
    activeTicket: "AX-1234",
    hotkeyRegion: "PrintScreen",
    hotkeyFullscreen: "Ctrl+PrintScreen",
    openEditorAfterCapture: true,
    copyAfterCapture: false,
    copyRecordingAfterSave: false,
    launchAtStartup: false,
    theme: startTheme,
    hotkeyRecord: "Shift+PrintScreen",
    recordMicrophone: false,
    microphoneName: null,
    recordSystemAudio: true,
    recordFps: 30,
    recordCountdown: 3,
    recordShowClicks: true,
    exportQuality: 80,
    confirmDelete: true,
    hotkeyRegionCopy: "Ctrl+Shift+PrintScreen",
    hotkeyRecordFullscreen: "Ctrl+Alt+PrintScreen",
    hotkeyPause: "Ctrl+Alt+KeyP",
    attachmentLimitMb: 10,
    takeOverWinShiftS: false,
    quickPanel: false,
    quickPanelSeconds: 5,
    seenCaptureHint: true,
    windowTagsStripped: true,
  };
  let lastFrame: { url: string; width: number; height: number } | null = null;
  let cutCancelled = false;
  /** Edited copies saved without sound. */
  const silentVideos = new Set<string>();
  let mockVoiceId = 0;
  let mockQuickSeq = 1;
  const mockVoiceStarts = new Map<number, number>();

  const emit = (event: AppEvent, payload?: unknown) =>
    bus.dispatchEvent(new CustomEvent(event, { detail: payload }));

  const add = (ticket: string | null, originalUrl: string, width: number, height: number, doc: CaptureDoc, when: Date) => {
    let name = ticket ? `${ticket}_${stamp(when)}` : stamp(when);
    while (entries.has(pathFor(ticket, name))) name += "-1";
    const path = pathFor(ticket, name);
    entries.set(path, {
      item: {
        path,
        name,
        kind: "image",
        durationMs: null,
        ticket,
        modifiedMs: when.getTime(),
        size: 180_000 + Math.round(Math.random() * 400_000),
        capturedAt: doc.capturedAt,
        windowTitle: doc.source.windowTitle,
        caption: doc.caption?.trim() || null,
      },
      doc,
      originalUrl,
      flatUrl: null,
      width,
      height,
    });
    return path;
  };

  const seed: Array<[string | null, string]> = [
    ["AX-1234", "Customer Portal - Google Chrome"],
    ["AX-1234", "Customer Portal - Google Chrome"],
    ["AX-1250", "Visual Studio Code"],
    ["AX-1301", "Customer Portal - Microsoft Edge"],
    [null, "Slack"],
  ];
  seed.forEach(([ticket, title], i) => {
    const when = new Date(Date.now() - (i + 1) * 3_600_000);
    add(ticket, drawSample(i, 1600, 1000), 1600, 1000, newDoc("region", title), when);
    if (i === 1) {
      // A screen recording beside the screenshots; its video is made below with MediaRecorder.
      const video = `${ROOT}\\AX-1234\\${stamp(when)}-rec.mp4`;
      entries.set(video, {
        item: {
          path: video,
          name: `${stamp(when)}-rec`,
          kind: "video",
          durationMs: 6000,
          ticket,
          modifiedMs: when.getTime() + 1000,
          size: 2_400_000,
          capturedAt: null,
          windowTitle: "Screen recording",
          caption: null,
        },
        doc: newDoc("video", "Screen recording"),
        originalUrl: drawSample(7, 1280, 720),
        flatUrl: null,
        width: 1280,
        height: 720,
      });
    }
  });

  const exports = new Map<string, { item: ExportItem; url: string }>();
  const get = (path: string): MockEntry => {
    const e = entries.get(path);
    if (!e) throw new Error(`Not found: ${path}`);
    return e;
  };

  return {
    async loadCapture(path) {
      const e = get(path);
      return {
        path,
        originalUrl: e.originalUrl,
        width: e.width,
        height: e.height,
        ticket: e.item.ticket,
        doc: structuredClone(e.doc),
      };
    },
    async saveCapture(path, doc, png) {
      const e = get(path);
      e.doc = structuredClone(doc);
      if (e.flatUrl) URL.revokeObjectURL(e.flatUrl);
      e.flatUrl = blobUrl(png);
      e.item = { ...e.item, modifiedMs: Date.now(), size: png.byteLength };
      emit("capture-saved", { path, modifiedMs: e.item.modifiedMs });
    },
    copyPng: (png) => writeClipboard(new Blob([png], { type: "image/png" })),
    async copyFile(path) {
      const url = get(path).flatUrl || get(path).originalUrl;
      const blob = await (await fetch(url)).blob();
      await writeClipboard(blob);
    },
    async copyFiles(paths) {
      console.info("[mock] copy files", paths);
    },
    async reveal(path) {
      console.info("[mock] reveal", path);
    },
    async listLibrary(): Promise<LibraryListing> {
      const items = [...entries.values()].map((e) => e.item).sort((a, b) => b.modifiedMs - a.modifiedMs);
      const map = new Map<string, TicketInfo>();
      for (const name of emptyTickets) map.set(name, { name, count: 0, modifiedMs: 0 });
      for (const it of items) {
        if (!it.ticket) continue;
        const t = map.get(it.ticket) ?? { name: it.ticket, count: 0, modifiedMs: 0 };
        t.count += 1;
        t.modifiedMs = Math.max(t.modifiedMs, it.modifiedMs);
        map.set(it.ticket, t);
      }
      return { items, tickets: [...map.values()].sort((a, b) => b.modifiedMs - a.modifiedMs) };
    },
    thumbUrl(item) {
      const e = entries.get(item.path);
      return e ? e.flatUrl ?? e.originalUrl : exports.get(item.path)?.url ?? "";
    },
    async createTicket(name) {
      const clean = sanitizeTicket(name);
      if (!clean) throw new Error("Ticket name is empty");
      emptyTickets.add(clean);
      emit("library-changed");
      return clean;
    },
    async moveItem(path, ticket) {
      const e = get(path);
      entries.delete(path);
      const next = pathFor(ticket, e.item.name);
      e.item = { ...e.item, path: next, ticket };
      entries.set(next, e);
      emit("library-changed");
      return next;
    },
    async deleteItem(path) {
      entries.delete(path);
      exports.delete(path);
      emit("library-changed");
    },
    async renameItem(path, name) {
      const stem = sanitizeTicket(name);
      if (!stem) throw new Error("The name is empty");
      const dir = path.slice(0, path.lastIndexOf("\\"));
      const file = path.slice(dir.length + 1);
      const ext = file.includes(".") ? file.slice(file.lastIndexOf(".")) : "";
      const next = `${dir}\\${stem}${ext}`;
      if (next === path) return path;
      const sameName = next.toLowerCase() === path.toLowerCase();
      if (!sameName && (entries.has(next) || exports.has(next))) throw new Error(`“${stem}${ext}” is already used in this folder`);
      const exp = exports.get(path);
      if (exp) {
        exports.delete(path);
        exports.set(next, { ...exp, item: { ...exp.item, path: next, name: `${stem}${ext}` } });
      } else {
        const e = get(path);
        entries.delete(path);
        e.item = { ...e.item, path: next, name: stem };
        entries.set(next, e);
      }
      emit("capture-renamed", { from: path, to: next });
      emit("library-changed");
      return next;
    },
    async deleteTicket(name) {
      for (const [path, e] of entries) if (e.item.ticket === name) entries.delete(path);
      emptyTickets.delete(name);
      if (settings.activeTicket === name) {
        settings = { ...settings, activeTicket: null };
        emit("settings-changed", settings);
      }
      emit("library-changed");
    },
    async exportImages(paths, format) {
      for (let p = 10; p <= 100; p += 10) {
        await new Promise((r) => setTimeout(r, 120));
        emit("export-progress", p);
      }
      const ext = format === "jpeg" ? "jpg" : format === "webp-lossless" ? "webp" : format;
      const written = paths.map((p) => {
        const e = get(p);
        const folder = e.item.ticket ?? "_inbox";
        const dir = [ROOT, "_exports", folder].join("\\");
        let name = `${e.item.name}.${ext}`;
        for (let n = 2; exports.has([dir, name].join("\\")); n++) name = `${e.item.name}-${n}.${ext}`;
        const path = [dir, name].join("\\");
        const size = Math.round(e.width * e.height * (ext === "bmp" ? 4 : 0.12));
        const item = { path, name, ticket: e.item.ticket, folder, format: ext.toUpperCase(), size, modifiedMs: Date.now() };
        exports.set(path, { item, url: e.flatUrl ?? e.originalUrl });
        return path;
      });
      emit("library-changed");
      return { written, failed: [] };
    },
    listExports: async () => [...exports.values()].map((x) => x.item).sort((a, b) => b.modifiedMs - a.modifiedMs),
    async compressImages(paths) {
      await new Promise((r) => setTimeout(r, 400));
      const before = paths.length * 300_000;
      return { compressed: paths.length, unchanged: 0, bytesBefore: before, bytesAfter: Math.round(before * 0.68), failed: [] };
    },
    imageSizes: async (paths) => paths.map((p) => ({ width: get(p).width, height: get(p).height })),
    async combineImages(request) {
      const c = document.createElement("canvas");
      c.width = request.width;
      c.height = request.height;
      const g = c.getContext("2d")!;
      const [r, gr, b, a] = request.background;
      g.fillStyle = `rgba(${r}, ${gr}, ${b}, ${a / 255})`;
      g.fillRect(0, 0, c.width, c.height);
      for (const [i, p] of request.paths.entries()) {
        const e = get(p);
        const img = new Image();
        // onload, not decode(): a page in a hidden window can hold decode() back indefinitely.
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
          img.src = e.flatUrl ?? e.originalUrl;
        });
        const [x, y] = request.positions[i];
        const [w, h] = request.sizes[i];
        g.drawImage(img, x, y, w, h);
      }
      const path = add(request.ticket, c.toDataURL("image/png"), c.width, c.height, newDoc("combined", request.title), new Date());
      emit("library-changed");
      return path;
    },
    async cancelJob(kind) {
      if (kind === "cut") cutCancelled = true;
    },
    getSettings: async () => ({ ...settings }),
    async setHotkeysPaused(paused) {
      console.info("[mock] hotkeys paused:", paused);
    },
    async saveSettings(next) {
      settings = { ...next };
      emit("settings-changed", settings);
      return { ...settings };
    },
    hotkeyStatus: async () => ({ region: null, regionCopy: null, fullscreen: null, record: null, recordFullscreen: null, pause: null }),
    async setActiveTicket(ticket) {
      settings = { ...settings, activeTicket: ticket };
      emit("settings-changed", settings);
    },
    async setConfirmDelete(on) {
      settings = { ...settings, confirmDelete: on };
      emit("settings-changed", settings);
    },
    async startCapture() {
      const dpr = window.devicePixelRatio || 1;
      const width = Math.round(window.innerWidth * dpr);
      const height = Math.round(window.innerHeight * dpr);
      lastFrame = { url: drawSample(9, width, height), width, height };
      location.hash = "#/overlay";
    },
    async openEditor(path) {
      const route = entries.get(path)?.item.kind === "video" ? "video" : "editor";
      location.hash = `#/${route}?path=${encodeURIComponent(path)}`;
    },
    async stopRecording() {
      console.info("[mock] stop recording");
    },
    async cancelCountdown() {
      console.info("[mock] cancel countdown");
    },
    async skipCountdown() {
      console.info("[mock] skip countdown");
    },
    async pauseRecording() {
      mockPausedSince = Date.now();
    },
    async resumeRecording() {
      if (mockPausedSince !== null) mockPausedTotal += Date.now() - mockPausedSince;
      mockPausedSince = null;
    },
    async setRecordingSource(source, on) {
      await new Promise((r) => setTimeout(r, 250));
      const now = mockSources ?? { microphone: settings.recordMicrophone, systemAudio: settings.recordSystemAudio };
      mockSources = source === "microphone" ? { ...now, microphone: on } : { ...now, systemAudio: on };
    },
    // Every mock recording was paused once, 5 s in, for 32 s: the player shows where.
    videoPauses: async () => [[5_000, 32_000]],
    recordingStatus: async () => ({
      // Only the recording bar's own page pretends a recording is running.
      active: location.hash.startsWith("#/recorder"),
      startedMs: mockStarted,
      microphone: mockSources?.microphone ?? settings.recordMicrophone,
      systemAudio: mockSources?.systemAudio ?? settings.recordSystemAudio,
      warnings: [],
      ticket: settings.activeTicket,
      // #/recorder?mb=8 sets the video written so far, to see the bar near or over the limit.
      bytes: Number(/[?&]mb=([\d.]+)/.exec(location.hash)?.[1] ?? 12.8) * 1048576,
      limitMb: settings.attachmentLimitMb,
      paused: mockPausedSince !== null,
      pausedSinceMs: mockPausedSince,
      pausedTotalMs: mockPausedTotal,
      busy: false,
    }),
    listMicrophones: async () => ["Microphone Array (Realtek Audio)", "Headset Microphone (USB Audio)"],
    async cutVideo(path, keep, sound = true) {
      cutCancelled = false;
      for (let p = 10; p <= 100; p += 10) {
        await new Promise((r) => setTimeout(r, 200));
        if (cutCancelled) throw new Error("Cancelled");
        emit("cut-progress", p);
      }
      const e = get(path);
      const next = path.replace(/\.mp4$/, "-edit.mp4");
      const durationMs = keep.reduce((sum, [a, b]) => sum + b - a, 0);
      const size = Math.round((e.item.size * durationMs) / (e.item.durationMs || durationMs));
      entries.set(next, { ...e, item: { ...e.item, path: next, name: `${e.item.name}-edit`, durationMs, size, modifiedMs: Date.now() } });
      if (sound) silentVideos.delete(next);
      else silentVideos.add(next);
      emit("library-changed");
      return next;
    },
    videoHasSound: async (path) => !silentVideos.has(path),
    async startVoiceover() {
      await new Promise((r) => setTimeout(r, 150));
      const id = ++mockVoiceId;
      mockVoiceStarts.set(id, Date.now());
      return id;
    },
    async stopVoiceover(id) {
      const startedMs = mockVoiceStarts.get(id) ?? Date.now();
      return { id, startedMs, durationMs: Date.now() - startedMs };
    },
    pickMusic: async () => ({ id: ++mockVoiceId, name: "Calm piano loop.mp3", durationMs: 42_000 }),
    // No sound to play in the browser: the player still lines the pieces up.
    voiceUrl: () => "",
    musicUrl: () => "",
    // A path on the dev server (#/video?path=/clip.mp4) plays that file: real recordings to test the player with.
    mediaUrl: (path) => (path.startsWith("/") ? path : mockVideo()),
    filmstripUrl: (_path, count) => mockFilmstrip(count),
    async windowReady() {},
    async showLibrary() {
      location.hash = "#/library";
    },
    async overlaySession(): Promise<OverlaySession | null> {
      // #/overlay?record=1 picks an area to record; read before startCapture rewrites the hash.
      const record = /[?&]record=1\b/.test(location.hash);
      if (!lastFrame) await this.startCapture("region");
      const f = lastFrame!;
      const dpr = window.devicePixelRatio || 1;
      const screen = { x: 0, y: 0, width: f.width, height: f.height };
      return {
        id: 1,
        bounds: screen,
        monitors: [screen],
        focusMonitor: 0,
        ready: true,
        frozen: !record,
        record,
        copyOnly: false,
        ticket: settings.activeTicket,
        scrolling: null,
        windows: [
          { id: 2, x: Math.round(270 * dpr), y: Math.round(70 * dpr), width: f.width - Math.round(300 * dpr), height: Math.round(56 * dpr), title: "Error banner", app: "chrome.exe" },
          { id: 1, x: 0, y: 0, width: f.width, height: f.height, title: "Customer Portal - Google Chrome", app: "chrome.exe" },
        ],
      };
    },
    frameUrl: () => lastFrame?.url ?? "",
    // The sample page scrolls below its toolbar.
    async scrollTarget(_window, _x, y) {
      const f = lastFrame;
      const dpr = window.devicePixelRatio || 1;
      const top = Math.round(130 * dpr);
      if (!f || y < top) return null;
      return { x: 0, y: top, width: f.width, height: f.height - top, vertical: true, horizontal: false, wheel: false };
    },
    async startScrollCapture(request) {
      console.info("[mock] scrolling capture", request);
      location.hash = "#/library";
    },
    async overlayFinish(result: OverlayResult | null) {
      if (!result || !lastFrame) {
        location.hash = "#/library";
        return;
      }
      const img = new Image();
      img.src = lastFrame.url;
      await img.decode();
      const { x, y, width, height } = result.rect;
      const c = document.createElement("canvas");
      c.width = width;
      c.height = height;
      c.getContext("2d")!.drawImage(img, x, y, width, height, 0, 0, width, height);
      const path = add(settings.activeTicket, c.toDataURL("image/png"), width, height, newDoc(result.kind, result.windowTitle), new Date());
      emit("library-changed");
      emit("capture-created", path);
      location.hash = `#/editor?path=${encodeURIComponent(path)}`;
    },
    pickFolder: async (current) => window.prompt("Library folder", current),
    takeNotices: async () => [],
    async startDrag(paths) {
      console.info("[mock] drag out:", paths);
      setTimeout(() => emit("drag-ended"), 300);
    },
    quickState: async () => {
      // In the browser, `mockQuickCapture()` in the console makes a capture with the quick panel on screen.
      (window as unknown as { mockQuickCapture: () => void }).mockQuickCapture = () => {
        const path = add(settings.activeTicket, drawSample(entries.size + 3, 1280, 720), 1280, 720, newDoc("region", null), new Date());
        emit("library-changed");
        emit("quick-changed", { seq: ++mockQuickSeq, path, saving: false, copied: false, waiting: false, autoHide: false, shown: true });
      };
      return { seq: mockQuickSeq, path: null, saving: false, copied: false, waiting: false, autoHide: false, shown: true };
    },
    async quickReady() {},
    async hideQuick() {
      console.info("[mock] hide the quick panel");
    },
    async setQuickWide(wide) {
      console.info("[mock] quick panel wide:", wide);
    },
    async on(event, cb) {
      const handler = (e: Event) => cb((e as CustomEvent).detail);
      bus.addEventListener(event, handler);
      return () => bus.removeEventListener(event, handler);
    },
  };
}
