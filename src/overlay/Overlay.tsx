import { ArrowDown, ArrowRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { normRect } from "../editor/geometry";
import { api, type ScrollProgress } from "../lib/api";
import type { OverlayResult, OverlaySession, OverlayWindow, Rect, ScrollTarget } from "../types";
import "./overlay.css";

interface Pt {
  x: number;
  y: number;
}

const DRAG_THRESHOLD = 4;
/** A press that moves more than this is not a click; one that also ends under MIN_AREA is a slip, ignored. */
const CLICK_SLOP = 1;
const MIN_AREA = 8;
/** The backend refuses a smaller recording; the overlay says so first and stays up. */
const MIN_RECORD = 16;
/** The mouse rests this long on a window before the overlay looks for a scrollable area under it. */
const SCROLL_LOOKUP_MS = 150;

const inside = (r: Rect, p: Pt) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/**
 * The capture overlay: one transparent window over every monitor, built once and reused. It shows the
 * moment a capture starts, dimming the live screen; the frozen screens fill in under the dim once grabbed,
 * and look the same, so nothing flashes. An area to record is picked on the live screen, with no frozen
 * screens at all. A selection stays on the monitor it started on. Over a window that scrolls, it offers to
 * capture the whole scrolling area, down or sideways; the page then scrolls under the overlay, on the
 * live screen. The window never
 * takes the keyboard: Esc comes from a hotkey the backend holds while the overlay is up.
 */
export function Overlay() {
  const [session, setSession] = useState<OverlaySession | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [dragStart, setDragStart] = useState<Pt | null>(null);
  /** Set when the capture ends: the page draws nothing, so the next one does not flash this one's screens. */
  const [cleared, setCleared] = useState(false);
  const [, setViewport] = useState(0);
  /** The scrollable area under the mouse, in the window it was found in. */
  const [scrollable, setScrollable] = useState<(ScrollTarget & { window: number }) | null>(null);
  const [progress, setProgress] = useState<ScrollProgress | null>(null);
  /** The running scrolling capture turns the wheel under the mouse: the mouse has to stay still. */
  const [byWheel, setByWheel] = useState(false);
  /** An area released too small to record: it stays outlined, with the reason, until the next press. */
  const [refused, setRefused] = useState<Rect | null>(null);
  /** The sound a recording will take, from the settings; null when none. */
  const [sound, setSound] = useState<string | null>(null);
  const lookup = useRef(0);
  const finished = useRef(false);
  /** A selection made before the screens were grabbed; it is sent once they are. */
  const pending = useRef<OverlayResult | null>(null);
  const sessionRef = useRef<OverlaySession | null>(null);

  useEffect(() => {
    const take = (next: OverlaySession | null) => {
      if (next?.id !== sessionRef.current?.id) {
        finished.current = false;
        pending.current = null;
        setCleared(false);
        setDragStart(null);
        setScrollable(null);
        setProgress(null);
        setByWheel(false);
        setRefused(null);
      }
      sessionRef.current = next;
      setSession(next);
    };
    let unlisten: (() => void) | undefined;
    let gone = false;
    api.overlaySession().then(take, () => undefined);
    void api.on<OverlaySession | null>("overlay-session", take).then((u) => (gone ? u() : (unlisten = u)));
    let unlistenProgress: (() => void) | undefined;
    void api.on<ScrollProgress>("scroll-progress", setProgress).then((u) => (gone ? u() : (unlistenProgress = u)));
    const onResize = () => setViewport((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => {
      gone = true;
      unlisten?.();
      unlistenProgress?.();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const send = (result: OverlayResult | null) => {
    if (finished.current) return;
    finished.current = true;
    setCleared(true);
    // Two frames: the empty page is on screen before the window hides.
    requestAnimationFrame(() => requestAnimationFrame(() => void api.overlayFinish(result)));
  };
  const finish = (result: OverlayResult | null) => {
    if (result && !sessionRef.current?.ready) {
      pending.current = result;
      return;
    }
    send(result);
  };

  useEffect(() => {
    if (session?.ready && pending.current) send(pending.current);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Fetched after the first paint, so the overlay shows as fast as before; the hint gains the line when it comes.
  const record = !!session?.record;
  const sessionId = session?.id;
  useEffect(() => {
    if (!record) return setSound(null);
    let live = true;
    api.getSettings().then((s) => {
      const on = [s.recordMicrophone && "Microphone on", s.recordSystemAudio && "Computer sound on"].filter(Boolean);
      if (live) setSound(on.length ? on.join(" · ") : null);
    }, () => undefined);
    return () => {
      live = false;
    };
  }, [record, sessionId]);

  // Over a window, look for a scrollable area under the mouse once it rests; screenshots only.
  const offerScroll = !!session?.ready && !!session.frozen && !session.record && !session.scrolling && !cleared;
  useEffect(() => {
    if (!offerScroll || !session || !cursor || dragStart) return;
    const b = session.bounds;
    const gx = Math.round(b.x + (cursor.x * b.width) / window.innerWidth);
    const gy = Math.round(b.y + (cursor.y * b.height) / window.innerHeight);
    const w = session.windows.find((x) => inside(x, { x: gx, y: gy }));
    if (!w) return setScrollable(null);
    if (scrollable && scrollable.window === w.id && inside(scrollable, { x: gx, y: gy })) return;
    const ask = ++lookup.current;
    const t = window.setTimeout(() => {
      api.scrollTarget(w.id, gx, gy).then(
        (found) => ask === lookup.current && setScrollable(found ? { ...found, window: w.id } : null),
        () => undefined,
      );
    }, SCROLL_LOOKUP_MS);
    return () => window.clearTimeout(t);
  }, [offerScroll, session, cursor, dragStart, scrollable]);

  if (!session || cleared) return <div className="overlay idle" />;

  const b = session.bounds;
  const kx = b.width / window.innerWidth;
  const ky = b.height / window.innerHeight;
  const toDesk = (p: Pt): Pt => ({ x: b.x + p.x * kx, y: b.y + p.y * ky });
  const toCss = (r: Rect): Rect => ({ x: (r.x - b.x) / kx, y: (r.y - b.y) / ky, width: r.width / kx, height: r.height / ky });
  const monitorAt = (p: Pt) => session.monitors.findIndex((m) => inside(m, p));
  const windowAt = (p: Pt): OverlayWindow | undefined => session.windows.find((w) => inside(w, p));

  const moved = (a: Pt, c: Pt) => Math.abs(a.x - c.x) >= DRAG_THRESHOLD || Math.abs(a.y - c.y) >= DRAG_THRESHOLD;
  const slipped = (a: Pt, c: Pt) => Math.abs(a.x - c.x) > CLICK_SLOP || Math.abs(a.y - c.y) > CLICK_SLOP;
  const dragging = !!(dragStart && cursor && moved(dragStart, cursor));
  const hovered = !dragStart && !refused && cursor ? windowAt(toDesk(cursor)) : undefined;
  const tooSmall = (r: Rect) => session.record && (Math.round(r.width) < MIN_RECORD || Math.round(r.height) < MIN_RECORD);

  /** A drag, or the window under the mouse, cut to the monitor it is on: what the capture will hold. */
  let sel: Rect | null = null;
  if (dragging && dragStart && cursor) {
    const a = toDesk(dragStart);
    const c = toDesk(cursor);
    const m = session.monitors[monitorAt(a)];
    sel = m ? intersect(normRect(a.x, a.y, c.x, c.y), m) : null;
  } else if (refused && !dragStart) {
    sel = refused;
  } else if (hovered && cursor) {
    const m = session.monitors[monitorAt(toDesk(cursor))];
    sel = m ? intersect(hovered, m) : null;
  }
  const selCss = sel && toCss(sel);

  const onMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0 || !dragStart) return;
    const up = { x: e.clientX, y: e.clientY };
    const start = toDesk(dragStart);
    const end = toDesk(up);
    setDragStart(null);
    const monitor = monitorAt(start);
    const m = session.monitors[monitor];
    if (!m) return;
    let result: OverlayResult | null = null;
    if (moved(dragStart, up)) {
      const rect = intersect(normRect(start.x, start.y, end.x, end.y), m);
      if (!rect) return;
      if (tooSmall(rect)) return setRefused(rect);
      if (rect.width < MIN_AREA || rect.height < MIN_AREA) return;
      const under = windowAt({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      result = { monitor, rect, kind: "region", windowTitle: under?.title ?? null, appName: under?.app || null };
    } else if (slipped(dragStart, up)) {
      // A hand that slipped while pressing: neither an area nor a click on the window under it.
      return;
    } else if (session.ready) {
      // A click picks the window under it, or the whole monitor; the window list comes with the screens.
      const w = windowAt(start);
      const rect = w ? intersect(w, m) : m;
      if (rect && tooSmall(rect)) return setRefused(rect);
      if (rect) {
        result = w
          ? { monitor, rect, kind: "window", windowTitle: w.title, appName: w.app || null }
          : { monitor, rect, kind: "fullscreen", windowTitle: null, appName: null };
      }
    }
    if (!result || result.rect.width < 2 || result.rect.height < 2) return;
    finish(result);
  };

  const focus = session.monitors[session.focusMonitor] ?? session.monitors[0];
  const hint = focus && toCss(focus);

  // A scrolling capture is running: the live screen, the area outlined, and how far it has got.
  const scrolling = !session.frozen && !session.record;
  if (scrolling) {
    const area = session.scrolling && toCss(session.scrolling);
    return (
      <div className="overlay busy">
        {area ? (
          <div className="overlay-sel scrolling" style={{ left: area.x, top: area.y, width: area.width, height: area.height }} />
        ) : (
          <div className="overlay-dim" />
        )}
        {hint && (
          <div className="overlay-hint" style={{ left: hint.x + hint.width / 2, top: hint.y + 16 }}>
            {progress
              ? `Capturing as it scrolls · ${progress.frames} ${progress.frames === 1 ? "frame" : "frames"} · ${progress.length} px · ${byWheel ? "Keep the mouse still · " : ""}Esc to stop here and keep it`
              : "Finding the scrolling area…"}
          </div>
        )}
      </div>
    );
  }

  /** The scrollable area under the mouse, while the mouse is still in the window it belongs to. */
  const scrollArea = scrollable && hovered?.id === scrollable.window && !dragging ? scrollable : null;
  const scrollCss = scrollArea && toCss(scrollArea);
  const startScroll = (horizontal: boolean) => {
    if (!scrollArea || !hovered) return;
    setByWheel(scrollArea.wheel);
    void api.startScrollCapture({
      window: scrollArea.window,
      x: Math.round(scrollArea.x + scrollArea.width / 2),
      y: Math.round(scrollArea.y + scrollArea.height / 2),
      horizontal,
      windowTitle: hovered.title,
      appName: hovered.app || null,
    });
  };

  return (
    <div
      className={session.record ? "overlay record" : "overlay"}
      // A pointer surface: the drag picks the area; Escape cancels from the keyboard.
      role="presentation"
      onMouseDown={(e) => {
        if (e.button === 2) return finish(null);
        if (e.button !== 0) return;
        const p = { x: e.clientX, y: e.clientY };
        setRefused(null);
        setDragStart(p);
        setCursor(p);
      }}
      onMouseMove={(e) => setCursor({ x: e.clientX, y: e.clientY })}
      onMouseUp={onMouseUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      {session.ready &&
        session.frozen &&
        session.monitors.map((m, i) => {
          const r = toCss(m);
          return (
            <img
              key={`${session.id}-${i}`}
              className="overlay-frame"
              src={api.frameUrl(i, session.id)}
              alt=""
              draggable={false}
              style={{ left: r.x, top: r.y, width: r.width, height: r.height }}
            />
          );
        })}
      {selCss ? (
        <div className="overlay-sel" style={{ left: selCss.x, top: selCss.y, width: selCss.width, height: selCss.height }}>
          <span className="overlay-size" style={{ top: selCss.y > 28 ? -26 : 4 }}>
            {session.record && <b className="overlay-rec">REC</b>}
            {Math.round(sel!.width)} × {Math.round(sel!.height)}
            {tooSmall(sel!)
              ? ` · Too small to record (min ${MIN_RECORD} px)`
              : hovered && !dragging
                ? ` · Click: this window · ${hovered.title}`
                : ""}
          </span>
        </div>
      ) : (
        <div className="overlay-dim" />
      )}
      {scrollCss && (
        <div className="overlay-scroll" style={{ left: scrollCss.x, top: scrollCss.y, width: scrollCss.width, height: scrollCss.height }}>
          <div className="overlay-scroll-actions" role="toolbar" aria-label="Scroll capture" onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()}>
            {scrollArea.vertical && (
              <button onClick={() => startScroll(false)} title="Capture the whole area, scrolling it from top to bottom">
                <ArrowDown size={14} /> Scroll capture down
              </button>
            )}
            {scrollArea.horizontal && (
              <button onClick={() => startScroll(true)} title="Capture the whole area, scrolling it from left to right">
                <ArrowRight size={14} /> Scroll capture across
              </button>
            )}
          </div>
        </div>
      )}
      {cursor && !dragging && (
        <>
          <div className="cross-h" style={{ top: cursor.y }} />
          <div className="cross-v" style={{ left: cursor.x }} />
        </>
      )}
      {/* While dragging, only a recording keeps its hint: what is about to be recorded, sound included. */}
      {hint && (!dragging || session.record) && (
        <div className="overlay-hint" style={{ left: hint.x + hint.width / 2, top: hint.y + 16 }}>
          {dragging
            ? "Record area"
            : session.record
              ? "Drag the area to record · Click a window · Esc to cancel"
              : "Drag to capture an area · Click a window · Esc to cancel"}
          {session.record && sound && <span className="overlay-target">{sound}</span>}
          {!dragging && (
            <span className="overlay-target">
              {session.copyOnly ? "Copies to the clipboard, saves to " : "Saves to "}
              <b>{session.ticket ?? "Inbox"}</b>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
