import { useEffect, useRef, useState } from "react";
import { normRect } from "../editor/geometry";
import { api } from "../lib/api";
import type { OverlayResult, OverlaySession, OverlayWindow, Rect } from "../types";
import "./overlay.css";

interface Pt {
  x: number;
  y: number;
}

const DRAG_THRESHOLD = 4;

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
 * screens at all. A selection stays on the monitor it started on. The window never
 * takes the keyboard: Esc comes from a hotkey the backend holds while the overlay is up.
 */
export function Overlay() {
  const [session, setSession] = useState<OverlaySession | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [dragStart, setDragStart] = useState<Pt | null>(null);
  /** Set when the capture ends: the page draws nothing, so the next one does not flash this one's screens. */
  const [cleared, setCleared] = useState(false);
  const [, setViewport] = useState(0);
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
      }
      sessionRef.current = next;
      setSession(next);
    };
    let unlisten: (() => void) | undefined;
    let gone = false;
    api.overlaySession().then(take, () => undefined);
    void api.on<OverlaySession | null>("overlay-session", take).then((u) => (gone ? u() : (unlisten = u)));
    const onResize = () => setViewport((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => {
      gone = true;
      unlisten?.();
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


  if (!session || cleared) return <div className="overlay idle" />;

  const b = session.bounds;
  const kx = b.width / window.innerWidth;
  const ky = b.height / window.innerHeight;
  const toDesk = (p: Pt): Pt => ({ x: b.x + p.x * kx, y: b.y + p.y * ky });
  const toCss = (r: Rect): Rect => ({ x: (r.x - b.x) / kx, y: (r.y - b.y) / ky, width: r.width / kx, height: r.height / ky });
  const monitorAt = (p: Pt) => session.monitors.findIndex((m) => inside(m, p));
  const windowAt = (p: Pt): OverlayWindow | undefined => session.windows.find((w) => inside(w, p));

  const moved = (a: Pt, c: Pt) => Math.abs(a.x - c.x) >= DRAG_THRESHOLD || Math.abs(a.y - c.y) >= DRAG_THRESHOLD;
  const dragging = !!(dragStart && cursor && moved(dragStart, cursor));
  const hovered = !dragStart && cursor ? windowAt(toDesk(cursor)) : undefined;

  /** A drag, or the window under the mouse, cut to the monitor it is on: what the capture will hold. */
  let sel: Rect | null = null;
  if (dragging && dragStart && cursor) {
    const a = toDesk(dragStart);
    const c = toDesk(cursor);
    const m = session.monitors[monitorAt(a)];
    sel = m ? intersect(normRect(a.x, a.y, c.x, c.y), m) : null;
  } else if (hovered && cursor) {
    const m = session.monitors[monitorAt(toDesk(cursor))];
    sel = m ? intersect(hovered, m) : null;
  }
  const selCss = sel && toCss(sel);

  const onMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0 || !dragStart) return;
    const start = toDesk(dragStart);
    const end = toDesk({ x: e.clientX, y: e.clientY });
    setDragStart(null);
    const monitor = monitorAt(start);
    const m = session.monitors[monitor];
    if (!m) return;
    let result: OverlayResult | null = null;
    if (moved(dragStart, { x: e.clientX, y: e.clientY })) {
      const rect = intersect(normRect(start.x, start.y, end.x, end.y), m);
      const under = rect && windowAt({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      if (rect) result = { monitor, rect, kind: "region", windowTitle: under?.title ?? null, appName: under?.app || null };
    } else if (session.ready) {
      // A click picks the window under it, or the whole monitor; the window list comes with the screens.
      const w = windowAt(start);
      const rect = w ? intersect(w, m) : m;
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

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.button === 2) return finish(null);
        if (e.button !== 0) return;
        const p = { x: e.clientX, y: e.clientY };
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
            {Math.round(sel!.width)} × {Math.round(sel!.height)}
            {hovered && !dragging ? ` · ${hovered.title}` : ""}
          </span>
        </div>
      ) : (
        <div className="overlay-dim" />
      )}
      {cursor && !dragging && (
        <>
          <div className="cross-h" style={{ top: cursor.y }} />
          <div className="cross-v" style={{ left: cursor.x }} />
        </>
      )}
      {hint && !dragging && (
        <div className="overlay-hint" style={{ left: hint.x + hint.width / 2, top: hint.y + 16 }}>
          {session.record
            ? "Drag the area to record · Click a window · Esc to cancel"
            : "Drag to capture an area · Click a window · Esc to cancel"}
          <span className="overlay-target">
            {session.copyOnly ? "Copies to the clipboard, saves to " : "Saves to "}
            <b>{session.ticket ?? "Inbox"}</b>
          </span>
        </div>
      )}
    </div>
  );
}
