import { getCurrentWindow } from "@tauri-apps/api/window";
import { FolderOpen, Images, Pause, Play, RotateCcw, Save, Scissors, TriangleAlert, Undo2, Volume2, VolumeX, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, isTauri, type Renamed } from "../lib/api";
import { useDialogFocus } from "../lib/dialog";
import { isOnButton, isTextEntry } from "../lib/dom";
import { useNotices } from "../lib/notices";
import { ProblemNotice, reasonOf, useProblem } from "../lib/Problem";
import { useRevealWhen } from "../lib/reveal";
import "./video.css";

const STEP = 1 / 30;
/** Pointer travel that turns a click on the track into a selection drag. */
const DRAG_PX = 4;

type Range = [number, number];

function fileName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

/** m:ss.t */
function stamp(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
}

/** Sorted, with touching or overlapping ranges merged. */
export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = ranges.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** "32 s", "4 min 5 s": how long a pause lasted. */
export function pauseLength(seconds: number): string {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** The parts of [0, duration] that are not cut. */
export function keptRanges(removed: Range[], duration: number): Range[] {
  const kept: Range[] = [];
  let at = 0;
  for (const [a, b] of removed) {
    if (a > at) kept.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < duration) kept.push([at, duration]);
  return kept.filter(([a, b]) => b - a > 0.001);
}

/** How far the timeline zooms in: at most this many times, and never to less than `MIN_VIEW` seconds across. */
const MAX_ZOOM = 64;
const MIN_VIEW = 0.5;
/** One step of the zoom buttons and keys; a wheel notch is a smaller one. */
const ZOOM_STEP = 1.5;
const WHEEL_STEP = 1.2;

/** The part of the recording the timeline shows: `zoom` times closer, from `start` seconds. */
export interface TimelineView {
  zoom: number;
  start: number;
}

/** The deepest zoom a recording of `duration` seconds allows. */
export function maxZoom(duration: number): number {
  return duration > 0 ? Math.max(1, Math.min(MAX_ZOOM, duration / MIN_VIEW)) : 1;
}

/**
 * The view at zoom `zoom`, with the time `anchor` staying where it is on screen (under the pointer, or the
 * playhead), and kept inside the recording.
 */
export function zoomView(duration: number, view: TimelineView, zoom: number, anchor: number): TimelineView {
  const next = Math.min(Math.max(zoom, 1), maxZoom(duration));
  const before = duration / view.zoom;
  const after = duration / next;
  const share = before > 0 ? (anchor - view.start) / before : 0;
  return { zoom: next, start: Math.min(Math.max(anchor - share * after, 0), duration - after) };
}

/** Frames a filmstrip holds at most: the backend's limit too. */
const STRIP_MAX = 200;

/**
 * Frames in the timeline's filmstrip: one for each cell across the track, times the zoom rounded up to a
 * power of two, so zooming in brings new frames rather than the same one repeated, and only every doubling
 * asks for a new strip. Never more than the recording has at 30 frames a second.
 */
export function stripFrames(duration: number, across: number, zoom: number): number {
  if (duration <= 0 || across <= 0) return 0;
  const bucket = 2 ** Math.ceil(Math.log2(Math.max(zoom, 1)));
  // In steps of 8 cells, so resizing the window does not ask for a new strip at every pixel.
  const cells = Math.ceil(across / 8) * 8;
  return Math.max(2, Math.min(STRIP_MAX, cells * bucket, Math.ceil(duration * 30)));
}

/** Seconds played before a join, so the user hears and sees what leads into it. */
const JOIN_LEAD = 2;

/**
 * Where Play starts after a cut: a little before the join, so it plays across it. `cut` is the cut part as
 * merged into `removed`. A cut at the start has no part before it: Play starts where the rest begins.
 */
export function joinStart(removed: Range[], cut: Range, duration: number): number {
  const kept = keptRanges(removed, duration);
  const before = kept.find(([, b]) => Math.abs(b - cut[0]) < 1e-6);
  if (before) return Math.max(before[0], cut[0] - JOIN_LEAD);
  return kept.find(([a]) => a >= cut[1] - 1e-6)?.[0] ?? 0;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

type Drag =
  | { kind: "scrub" }
  | { kind: "pending"; anchor: number; x: number }
  | { kind: "select"; anchor: number }
  | { kind: "edge"; edge: 0 | 1 };

/** Where the window goes when the user leaves the open video. */
type Leave = { kind: "library" } | { kind: "open"; path: string } | { kind: "close" };

/** The edited copy just saved, and what it was made from, so the cut can still be adjusted. */
interface Saved {
  original: string;
  cuts: Range[];
  /** The copy was saved without sound. */
  noSound: boolean;
  copy: string;
  size: number | null;
  limitMb: number;
}

/** Plays a screen recording and saves a copy with any parts cut out. */
export function VideoEditor({ initialPath }: { initialPath: string | null }) {
  const [path, setPath] = useState(initialPath);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [removed, setRemoved] = useState<Range[]>([]);
  const [history, setHistory] = useState<Range[][]>([]);
  const [sel, setSel] = useState<Range | null>(null);
  /** The saved copy leaves the sound out; the preview is muted to match. */
  const [noSound, setNoSound] = useState(false);
  /** Whether the open recording has sound to leave out; null until known. */
  const [hasSound, setHasSound] = useState<boolean | null>(null);
  const drag = useRef<Drag | null>(null);
  /** The part of the recording the track shows; the ruler above always shows all of it. */
  const [view, setView] = useState<TimelineView>({ zoom: 1, start: 0 });
  const rulerRef = useRef<HTMLDivElement>(null);
  /** The track's size in CSS pixels: how many filmstrip frames fit across it. */
  const [trackSize, setTrackSize] = useState<[number, number]>([0, 0]);
  const [saving, setSaving] = useState(false);
  /** One video pixel per screen pixel instead of fitting the window, so small text stays sharp. */
  const [actualSize, setActualSize] = useState(false);
  const [videoSize, setVideoSize] = useState<[number, number]>([0, 0]);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { problem, setProblem, fail } = useProblem();
  /** Percent of the edited copy written, while saving. */
  const [progress, setProgress] = useState<number | null>(null);
  /** Leaving was asked for while cuts are unsaved: the question is on screen. */
  const [asking, setAsking] = useState<Leave | null>(null);
  const askRef = useRef<HTMLDivElement>(null);
  useDialogFocus(askRef, !!asking);
  /** Where to go once the save underway has finished. */
  const afterSave = useRef<Leave | null>(null);
  /** The user has answered: the window may close without asking again. */
  const leaveAnswered = useRef(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  /** Cuts to put back on the next video opened: the original's, when going back to it. */
  const restoreCuts = useRef<Range[] | null>(null);
  const restoreNoSound = useRef(false);
  /** The first frame is decoded: the window can be shown without a blank flash. */
  const [frameReady, setFrameReady] = useState(false);
  useRevealWhen(frameReady || !!error || !path);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), msg.length > 60 ? 6000 : 3000);
  };
  useNotices(showToast);

  // The backend asks an open player to switch videos instead of opening a second window.
  const leaveRef = useRef<(to: Leave) => boolean>(() => false);
  const pathRef = useRef(path);
  pathRef.current = path;
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    const onOpen = (p: string) => p !== pathRef.current && leaveRef.current({ kind: "open", path: p });
    void api.on<string>("video-open", onOpen).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    void api
      .on<number>("cut-progress", (p) => setProgress((prev) => (prev === null ? null : Math.max(prev, p))))
      .then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | undefined;
    let gone = false;
    void getCurrentWindow()
      .onCloseRequested((e) => {
        if (!leaveAnswered.current && leaveRef.current({ kind: "close" })) e.preventDefault();
      })
      .then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  // The library renamed the open video: follow it. Same recording, so the cuts marked so far stay.
  const renamed = useRef(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    const onRenamed = ({ from, to }: Renamed) => {
      setSaved((s) => s && { ...s, copy: s.copy === from ? to : s.copy, original: s.original === from ? to : s.original });
      setPath((p) => {
        if (p !== from) return p;
        renamed.current = true;
        return to;
      });
    };
    void api.on<Renamed>("capture-renamed", onRenamed).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const title = path ? `${fileName(path)} - mscreen` : "mscreen";
    document.title = title;
    if (isTauri) void getCurrentWindow().setTitle(title);
    if (renamed.current) {
      renamed.current = false;
      return;
    }
    setDuration(0);
    setTime(0);
    setPlaying(false);
    setRemoved(restoreCuts.current ?? []);
    restoreCuts.current = null;
    setNoSound(restoreNoSound.current);
    restoreNoSound.current = false;
    setHistory([]);
    setSel(null);
    setView({ zoom: 1, start: 0 });
    setError(null);
  }, [path]);

  /** Where the recording was paused: [seconds into the video, seconds paused], from the file's own tag. */
  const [pauses, setPauses] = useState<[number, number][]>([]);
  useEffect(() => {
    setPauses([]);
    if (!path) return;
    let gone = false;
    api.videoPauses(path).then(
      (p) => gone || setPauses(p.map(([at, paused]) => [at / 1000, paused / 1000])),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [path]);

  useEffect(() => {
    setHasSound(null);
    if (!path) return;
    let gone = false;
    api.videoHasSound(path).then(
      (has) => gone || setHasSound(has),
      () => gone || setHasSound(false),
    );
    return () => {
      gone = true;
    };
  }, [path]);

  const kept = keptRanges(removed, duration);
  /** Something to save: parts cut, or the sound left out. */
  const edited = removed.length > 0 || noSound;
  /** Seconds across the track at the current zoom. */
  const viewLen = duration / view.zoom;
  // The filmstrip: one frame per cell, each cell as wide as the recording's shape at the track's height.
  const [trackW, trackH] = trackSize;
  const cellW = videoSize[0] > 0 && videoSize[1] > 0 ? (trackH * videoSize[0]) / videoSize[1] : 0;
  const across = cellW >= 4 && trackW > 0 ? Math.ceil(trackW / cellW) : 0;
  const wantFrames = stripFrames(duration, across, view.zoom);
  const wantUrl = useMemo(() => (path && wantFrames > 0 ? api.filmstripUrl(path, wantFrames) : null), [path, wantFrames]);
  /** The strip on screen: a new one replaces it only once loaded, so the track never goes bare. */
  const [strip, setStrip] = useState<{ url: string; frames: number } | null>(null);
  useEffect(() => setStrip(null), [path]);
  useEffect(() => {
    if (!wantUrl) return;
    let gone = false;
    const img = new Image();
    img.onload = () => gone || setStrip({ url: wantUrl, frames: wantFrames });
    img.src = wantUrl;
    return () => {
      gone = true;
    };
  }, [wantUrl, wantFrames]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => setTrackSize([el.clientWidth, el.clientHeight]);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [path]);

  // The playhead stays in view: playing past the edge turns the page; a seek elsewhere centres it.
  // Not while a selection is dragged, which would move the track under the pointer.
  useEffect(() => {
    if (view.zoom <= 1 || duration === 0) return;
    const dragging = drag.current?.kind;
    if (dragging === "select" || dragging === "edge") return;
    if (time >= view.start && time <= view.start + viewLen) return;
    const start = playing ? time - viewLen * 0.05 : time - viewLen / 2;
    setView((v) => ({ ...v, start: Math.min(Math.max(start, 0), duration - duration / v.zoom) }));
  }, [time, playing, view, viewLen, duration]);

  // Ctrl+wheel zooms around the pointer; the wheel alone moves along a zoomed track. Not passive, so the
  // page itself does not zoom or scroll.
  const durationNow = useRef(duration);
  durationNow.current = duration;
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const d = durationNow.current;
      if (d === 0) return;
      const r = el.getBoundingClientRect();
      const share = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1);
      if (e.ctrlKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP;
        setView((v) => zoomView(d, v, v.zoom * factor, v.start + share * (d / v.zoom)));
      } else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        setView((v) => {
          if (v.zoom <= 1) return v;
          const len = d / v.zoom;
          return { ...v, start: Math.min(Math.max(v.start + (delta / r.width) * len, 0), d - len) };
        });
        e.preventDefault();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [path]);

  /** Zooms the track around the playhead, which keeps its place on screen. */
  const zoomBy = (factor: number) => setView((v) => zoomView(duration, v, v.zoom * factor, time));
  const keptLength = kept.reduce((sum, [a, b]) => sum + b - a, 0);
  const removedAt = (t: number) => removed.find(([a, b]) => t >= a && t < b);
  const selIsCut = !!sel && removed.some(([a, b]) => sel[0] >= a - 1e-3 && sel[1] <= b + 1e-3);

  const onMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    setVideoSize([v.videoWidth, v.videoHeight]);
    if (Number.isFinite(v.duration)) setDuration(v.duration);
    // Some WebM files only learn their length after a seek to the end.
    else v.currentTime = 1e9;
  };

  const onTime = () => {
    const v = videoRef.current;
    if (!v) return;
    if (duration === 0 && Number.isFinite(v.duration) && v.duration > 0) {
      setDuration(v.duration);
      v.currentTime = 0;
      return;
    }
    setTime(v.currentTime);
  };

  // While playing, jump over the parts that are cut, checked every frame rather than every timeupdate.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && !v.paused) {
        const cut = removed.find(([a, b]) => v.currentTime >= a && v.currentTime < b);
        if (cut) {
          if (cut[1] >= duration - 0.01) {
            v.pause();
            v.currentTime = cut[0];
          } else {
            v.currentTime = cut[1];
          }
        }
        setTime(v.currentTime);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, removed, duration]);

  const seek = (t: number) => {
    const v = videoRef.current;
    if (!v || duration === 0) return;
    v.currentTime = Math.min(duration, Math.max(0, t));
    setTime(v.currentTime);
  };

  const toggle = () => {
    const v = videoRef.current;
    if (!v || duration === 0) return;
    if (v.paused) {
      if (v.currentTime >= duration - 0.05) v.currentTime = kept[0]?.[0] ?? 0;
      const cut = removedAt(v.currentTime);
      if (cut) v.currentTime = cut[1] >= duration - 0.01 ? (kept[0]?.[0] ?? 0) : cut[1];
      void v.play();
    } else {
      v.pause();
    }
  };

  const commit = (next: Range[]) => {
    setHistory((h) => [...h, removed]);
    setRemoved(mergeRanges(next));
  };

  const cutSelection = () => {
    if (!sel || selIsCut || sel[1] - sel[0] < STEP) return;
    const next = mergeRanges([...removed, sel]);
    if (keptRanges(next, duration).length === 0) return showToast("At least part of the recording has to stay");
    commit(next);
    setSel(null);
    // The cut as merged with any it touches: Play then starts just before its join, to check how it sounds.
    const cut = next.find(([a, b]) => sel[0] >= a - 1e-6 && sel[0] <= b);
    if (cut) seek(joinStart(next, cut, duration));
  };

  /** Puts a cut part back: the selection is taken out of every cut range it overlaps. */
  const restoreSelection = () => {
    if (!sel) return;
    const [s, e] = sel;
    const next: Range[] = [];
    for (const [a, b] of removed) {
      if (b <= s || a >= e) next.push([a, b]);
      else {
        if (a < s) next.push([a, s]);
        if (b > e) next.push([e, b]);
      }
    }
    commit(next);
    setSel(null);
  };

  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    setRemoved(prev);
    setSel(null);
  };

  const go = async (to: Leave) => {
    if (to.kind === "open") return setPath(to.path);
    videoRef.current?.pause();
    if (to.kind === "library") await api.showLibrary();
    leaveAnswered.current = true;
    if (isTauri) await getCurrentWindow().close();
  };

  const save = async () => {
    if (!path || !edited || saving || duration === 0) return;
    const source = path;
    const cuts = removed;
    const silent = noSound;
    setSaving(true);
    setProgress(0);
    setProblem(null);
    videoRef.current?.pause();
    try {
      const keep = kept.map(([a, b]) => [Math.round(a * 1000), Math.round(b * 1000)] as [number, number]);
      const next = await api.cutVideo(source, keep, !silent);
      showToast(`Saved ${fileName(next)}; the original is kept`);
      const then = afterSave.current;
      afterSave.current = null;
      if (then) return void go(then);
      setSaved({ original: source, cuts, noSound: silent, copy: next, size: null, limitMb: 0 });
      setPath(next);
      void Promise.all([api.listLibrary(), api.getSettings()])
        .then(([listing, settings]) => {
          const size = listing.items.find((i) => i.path === next)?.size ?? null;
          setSaved((s) => (s?.copy === next ? { ...s, size, limitMb: settings.attachmentLimitMb } : s));
        })
        .catch(() => {});
    } catch (e) {
      // Leaving waited for the save; with the cuts still unsaved, the next attempt asks again.
      afterSave.current = null;
      if (reasonOf(e).includes("Cancelled")) showToast("Save stopped; the original is untouched");
      else fail("Saving the edited copy", () => void saveRef.current())(e);
    } finally {
      setSaving(false);
      setProgress(null);
    }
  };

  const saveRef = useRef(save);
  saveRef.current = save;

  /** Asks first when cuts are unsaved; returns whether leaving is held back for now. */
  const leave = (to: Leave): boolean => {
    if (saving) {
      afterSave.current = to;
      if (to.kind === "close") showToast("The window closes once the edited copy is saved");
      return true;
    }
    if (!edited) {
      if (to.kind !== "close") void go(to);
      return false;
    }
    videoRef.current?.pause();
    setAsking(to);
    return true;
  };
  leaveRef.current = leave;

  const answer = (choice: "save" | "discard" | "stay") => {
    const to = asking;
    setAsking(null);
    if (!to || choice === "stay") return;
    if (choice === "discard") return void go(to);
    afterSave.current = to;
    void save();
  };

  const backToOriginal = () => {
    if (!saved) return;
    restoreCuts.current = saved.cuts;
    restoreNoSound.current = saved.noSound;
    setSaved(null);
    setPath(saved.original);
  };

  // Space play/pause · ←/→ one frame (Shift: one second) · Delete cut the selection · Ctrl+Z undo ·
  // I/O start or end the selection at the playhead · Esc clear the selection · Ctrl+S save.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (asking) {
        if (e.key === "Escape") setAsking(null);
        return;
      }
      if (isTextEntry(e.target)) return;
      if ((e.key === " " || e.key === "Enter") && isOnButton(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const big = e.shiftKey ? 1 : STEP;
      if (e.key === " ") {
        e.preventDefault();
        toggle();
      } else if (e.key === "ArrowLeft") seek(time - big);
      else if (e.key === "ArrowRight") seek(time + big);
      else if (e.key === "Delete" || e.key === "Backspace") cutSelection();
      else if (e.key === "Escape") {
        if (problem) setProblem(null);
        else setSel(null);
      }
      else if (!mod && e.key === "0") setActualSize((a) => !a);
      else if (!mod && (e.key === "+" || e.key === "=")) zoomBy(ZOOM_STEP);
      else if (!mod && (e.key === "-" || e.key === "_")) zoomBy(1 / ZOOM_STEP);
      else if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      } else if (!mod && e.key.toLowerCase() === "i") setSel((s) => [time, Math.max(s ? s[1] : duration, time + STEP)]);
      else if (!mod && e.key.toLowerCase() === "o") setSel((s) => [Math.max(0, Math.min(s ? s[0] : 0, time - STEP)), time]);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Pointer handling: the ruler scrubs over the whole recording; the track, at its zoom, selects a part
  // (a plain click seeks, or picks a cut part).
  const shareOf = (el: HTMLElement | null, clientX: number) => {
    const r = el?.getBoundingClientRect();
    return r && r.width > 0 ? Math.min(Math.max(clientX - r.left, 0), r.width) / r.width : 0;
  };
  const timeAt = (clientX: number) => (duration === 0 ? 0 : view.start + shareOf(trackRef.current, clientX) * viewLen);
  const rulerTimeAt = (clientX: number) => shareOf(rulerRef.current, clientX) * duration;
  const capture = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // The pointer is already gone (e.g. a pen lifted); the drag just ends early.
    }
    videoRef.current?.pause();
  };
  const onRulerDown = (e: React.PointerEvent) => {
    capture(e);
    drag.current = { kind: "scrub" };
    seek(rulerTimeAt(e.clientX));
  };
  const onTrackDown = (e: React.PointerEvent) => {
    capture(e);
    drag.current = { kind: "pending", anchor: timeAt(e.clientX), x: e.clientX };
  };
  const onEdgeDown = (edge: 0 | 1) => (e: React.PointerEvent) => {
    capture(e);
    drag.current = { kind: "edge", edge };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const t = timeAt(e.clientX);
    if (d.kind === "scrub") seek(rulerTimeAt(e.clientX));
    else if (d.kind === "pending" && Math.abs(e.clientX - d.x) >= DRAG_PX) {
      drag.current = { kind: "select", anchor: d.anchor };
      setSel([Math.min(d.anchor, t), Math.max(d.anchor, t)]);
    } else if (d.kind === "select") {
      setSel([Math.min(d.anchor, t), Math.max(d.anchor, t)]);
      seek(t);
    } else if (d.kind === "edge" && sel) {
      setSel(d.edge === 0 ? [Math.min(t, sel[1] - STEP), sel[1]] : [sel[0], Math.max(t, sel[0] + STEP)]);
      seek(t);
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind !== "pending") return;
    const t = timeAt(e.clientX);
    const cut = removedAt(t);
    if (cut) {
      setSel([cut[0], cut[1]]);
    } else {
      setSel(null);
      seek(t);
    }
  };

  /** On the ruler: the whole recording. */
  const pct = (t: number) => `${duration ? (t / duration) * 100 : 0}%`;
  /** On the track: the part in view. */
  const pctV = (t: number) => `${viewLen ? ((t - view.start) / viewLen) * 100 : 0}%`;
  /** A length of time as a width on the track. */
  const widthV = (seconds: number) => `${viewLen ? (seconds / viewLen) * 100 : 0}%`;
  // Each cell shows the strip's frame nearest the time at its middle.
  const cells =
    strip && across > 0 && duration > 0
      ? Array.from({ length: across }, (_, i) => {
          const t = view.start + (((i + 0.5) * cellW) / trackW) * viewLen;
          return { i, k: Math.min(strip.frames - 1, Math.max(0, Math.round((t / duration) * strip.frames))) };
        })
      : [];
  const zoomLabel = view.zoom < 10 ? String(Math.round(view.zoom * 10) / 10) : String(Math.round(view.zoom));

  if (!path) return <div className="video-editor empty">No video selected</div>;

  return (
    <div className="video-editor">
      <div className="video-toolbar">
        <button
          className="btn"
          onClick={() => leave({ kind: "library" })}
          disabled={saving}
          title="Go back to the library"
        >
          <Images size={16} />
          <span className="label">Library</span>
        </button>
        <div className="sep" />
        <span className="video-name" title={path}>
          {fileName(path)}
        </span>
        <div className="spacer" />
        <button
          className="btn"
          aria-pressed={actualSize}
          onClick={() => setActualSize((a) => !a)}
          title={actualSize ? "Fit the recording to the window (0)" : "Show at 100%: one recorded pixel per screen pixel (0)"}
        >
          {actualSize ? "100%" : "Fit"}
        </button>
        <button className="icon-btn" onClick={() => void api.reveal(path)} title="Show in folder">
          <FolderOpen size={18} />
        </button>
        <button
          className="btn primary"
          disabled={!edited || saving || duration === 0}
          onClick={() => void save()}
          title="Save the recording without the cut parts or the sound you left out, as a new file (Ctrl+S)"
        >
          <Save size={16} />
          <span className="label">{saving ? "Saving" : "Save edited copy"}</span>
        </button>
      </div>

      <div className={`video-stage${actualSize ? " actual" : ""}`}>
        <video
          style={
            actualSize && videoSize[0]
              ? { width: videoSize[0] / window.devicePixelRatio, height: videoSize[1] / window.devicePixelRatio }
              : undefined
          }
          ref={videoRef}
          key={path}
          src={api.mediaUrl(path)}
          onLoadedMetadata={onMetadata}
          onLoadedData={() => setFrameReady(true)}
          onTimeUpdate={onTime}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onError={() => setError("This recording cannot be played here. Use Show in folder to open it.")}
          onClick={toggle}
          muted={noSound}
          preload="auto"
        />
        {error && <div className="video-error">{error}</div>}
      </div>

      <div className="video-controls">
        <div className="video-row">
          <button className="icon-btn" onClick={toggle} title={playing ? "Pause (Space)" : "Play (Space)"} disabled={!duration}>
            {playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <span className="video-time">
            {stamp(time)} / {stamp(duration)}
          </span>
          <span className="video-zoom">
            <button
              className="icon-btn"
              onClick={() => zoomBy(1 / ZOOM_STEP)}
              disabled={!duration || view.zoom <= 1}
              aria-label="Zoom the timeline out"
              title="Zoom the timeline out (−)"
            >
              <ZoomOut size={16} />
            </button>
            <button
              className="icon-btn"
              onClick={() => zoomBy(ZOOM_STEP)}
              disabled={!duration || view.zoom >= maxZoom(duration)}
              aria-label="Zoom the timeline in"
              title="Zoom the timeline in, to cut on the exact frame (+, or Ctrl+wheel on the timeline)"
            >
              <ZoomIn size={16} />
            </button>
            {view.zoom > 1 && (
              <span className="video-zoom-level muted" title="The timeline is zoomed in: the wheel moves along it">
                {zoomLabel}×
              </span>
            )}
          </span>
          <div className="spacer" />
          {sel && (
            <span className="video-sel muted">
              {stamp(sel[0])} to {stamp(sel[1])}
            </span>
          )}
          {selIsCut ? (
            <button className="btn" onClick={restoreSelection} title="Put this part back">
              <RotateCcw size={14} /> Restore
            </button>
          ) : (
            <button
              className="btn"
              onClick={cutSelection}
              disabled={!sel}
              title="Cut the selected part (Delete). Drag on the timeline to select."
            >
              <Scissors size={14} /> Cut
            </button>
          )}
          <button className="icon-btn" onClick={undo} disabled={history.length === 0} title="Undo (Ctrl+Z)">
            <Undo2 size={16} />
          </button>
          {hasSound && (
            <button
              className="btn"
              aria-pressed={noSound}
              onClick={() => setNoSound((n) => !n)}
              title={noSound ? "The saved copy will have no sound: click to keep it" : "Leave the sound out of the saved copy"}
            >
              {noSound ? <VolumeX size={14} /> : <Volume2 size={14} />} Remove sound
            </button>
          )}
          {edited ? (
            <span className="video-keep muted">
              {removed.length > 0
                ? `Keeping ${stamp(keptLength)} of ${stamp(duration)} · ${removed.length} ${removed.length === 1 ? "cut" : "cuts"}`
                : `Keeping all ${stamp(duration)}`}
              {noSound && " · no sound"}
            </span>
          ) : saved?.copy === path ? (
            <>
              <span className="video-keep muted">Edited copy{saved.size !== null && ` · ${megabytes(saved.size)}`}</span>
              {saved.size !== null && saved.limitMb > 0 && saved.size > saved.limitMb * 1024 * 1024 && (
                <span className="video-over" title={`The tracker takes files up to ${saved.limitMb} MB`}>
                  <TriangleAlert size={14} /> Over {saved.limitMb} MB
                </span>
              )}
              <button className="btn" onClick={backToOriginal} title="Open the original again, with the same cuts marked">
                Back to the original
              </button>
            </>
          ) : (
            <span className="video-keep video-hint muted">
              Drag on the timeline to select a part to cut · ←/→ steps a frame · I and O set the edges
            </span>
          )}
        </div>

        <div className="timeline-wrap" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => (drag.current = null)}>
          <div className="ruler" ref={rulerRef} onPointerDown={onRulerDown} title="Click or drag to move the playhead">
            <div className="ruler-fill" style={{ width: pct(time) }} />
            {view.zoom > 1 && <div className="ruler-view" style={{ left: pct(view.start), width: pct(viewLen) }} />}
          </div>
          <div className="timeline" ref={trackRef} onPointerDown={onTrackDown}>
            {cells.length > 0 && (
              <div className="timeline-frames" aria-hidden>
                {cells.map(({ i, k }) => (
                  <div
                    key={i}
                    className="timeline-frame"
                    style={{
                      left: i * cellW,
                      width: cellW,
                      backgroundImage: `url("${strip?.url}")`,
                      backgroundSize: `${(strip?.frames ?? 0) * cellW}px 100%`,
                      backgroundPosition: `${-k * cellW}px 0`,
                    }}
                  />
                ))}
              </div>
            )}
            {kept.map(([a, b]) => (
              <div key={`k${a}`} className="timeline-keep" style={{ left: pctV(a), width: widthV(b - a) }} />
            ))}
            {removed.map(([a, b]) => (
              <div key={`c${a}`} className="timeline-cut" style={{ left: pctV(a), width: widthV(b - a) }} title="Cut: click to select, then Restore" />
            ))}
            {sel && (
              <div className={`timeline-sel${selIsCut ? " on-cut" : ""}`} style={{ left: pctV(sel[0]), width: widthV(sel[1] - sel[0]) }}>
                <div className="sel-edge start" onPointerDown={onEdgeDown(0)} />
                <div className="sel-edge end" onPointerDown={onEdgeDown(1)} />
              </div>
            )}
            {/* Not before the length is known: every mark would sit at the start. */}
            {pauses.filter(([at]) => at > 0 && at < duration).map(([at, paused]) => (
              <div key={`p${at}`} className="timeline-pause" style={{ left: pctV(at) }}>
                <span
                  className="timeline-pause-flag"
                  onPointerDown={(e) => e.stopPropagation()}
                  title={`Paused here for ${pauseLength(paused)}: the video skips that time`}
                />
              </div>
            ))}
            <div className="playhead" style={{ left: pctV(time) }} />
          </div>
        </div>
      </div>

      {asking && (
        <div className="video-dialog-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && setAsking(null)}>
          <div className="video-dialog" role="alertdialog" aria-labelledby="leave-title" aria-describedby="leave-text" ref={askRef}>
            <h2 id="leave-title">Save the changes as an edited copy?</h2>
            <p id="leave-text">
              {[
                removed.length > 0 && `${removed.length} ${removed.length === 1 ? "cut is" : "cuts are"} marked`,
                noSound && `${removed.length > 0 ? "the" : "The"} sound is set to be removed`,
              ]
                .filter(Boolean)
                .join(" and ")}
              , not saved yet. The original recording stays as it is either way.
            </p>
            <div className="video-dialog-foot">
              <button className="btn" onClick={() => answer("stay")} title="Esc">
                Keep editing
              </button>
              <button className="btn danger" onClick={() => answer("discard")}>
                Discard changes
              </button>
              <button className="btn primary" onClick={() => answer("save")}>
                <Save size={14} /> Save edited copy
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="notices">
        {problem && <ProblemNotice problem={problem} onClose={() => setProblem(null)} />}
        {saving && (
          <div className="toast" role="status">
            Saving the edited copy
            <button className="btn toast-cancel" onClick={() => void api.cancelJob("cut")} title="Stop saving; the original is untouched">
              Cancel
            </button>
            {progress !== null && (
              <>
                <span className="toast-pct">{progress}%</span>
                <div className="toast-bar" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                  <div style={{ width: `${progress}%` }} />
                </div>
              </>
            )}
          </div>
        )}
        {toast && <div className="toast">{toast}</div>}
      </div>
    </div>
  );
}
