import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { normRect } from "../editor/geometry";
import { api, isTauri } from "../lib/api";
import type { OverlayInfo, OverlayResult, OverlayWindow, Rect } from "../types";
import "./overlay.css";

interface Pt {
  x: number;
  y: number;
}

const DRAG_THRESHOLD = 4;

/** Converts a CSS-pixel rectangle to physical pixels, clamped to the monitor. */
export function toPhysical(r: Rect, kx: number, ky: number, maxW: number, maxH: number): Rect {
  const x = Math.max(0, Math.round(r.x * kx));
  const y = Math.max(0, Math.round(r.y * ky));
  const right = Math.min(maxW, Math.round((r.x + r.width) * kx));
  const bottom = Math.min(maxH, Math.round((r.y + r.height) * ky));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

function clampWindow(w: OverlayWindow, maxW: number, maxH: number): Rect {
  const x = Math.max(0, w.x);
  const y = Math.max(0, w.y);
  return { x, y, width: Math.min(maxW, w.x + w.width) - x, height: Math.min(maxH, w.y + w.height) - y };
}

export function Overlay({ monitor }: { monitor: number }) {
  const [info, setInfo] = useState<OverlayInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [dragStart, setDragStart] = useState<Pt | null>(null);
  const finished = useRef(false);

  useEffect(() => {
    api.overlayInfo(monitor).then(setInfo, (e) => setError(String(e)));
  }, [monitor]);

  const finish = (result: OverlayResult | null) => {
    if (finished.current) return;
    finished.current = true;
    void api.overlayFinish(result);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const kx = info ? info.width / window.innerWidth : 1;
  const ky = info ? info.height / window.innerHeight : 1;

  /** Topmost window under a CSS-pixel point; the backend lists windows front to back. */
  const windowAt = (p: Pt): OverlayWindow | undefined => {
    if (!info) return undefined;
    const x = p.x * kx;
    const y = p.y * ky;
    return info.windows.find((w) => x >= w.x && x < w.x + w.width && y >= w.y && y < w.y + w.height);
  };

  const moved = (a: Pt, b: Pt) => Math.abs(a.x - b.x) >= DRAG_THRESHOLD || Math.abs(a.y - b.y) >= DRAG_THRESHOLD;
  const dragging = !!(dragStart && cursor && moved(dragStart, cursor));
  const hovered = !dragStart && cursor ? windowAt(cursor) : undefined;

  let sel: Rect | null = null;
  if (dragging && dragStart && cursor) {
    sel = normRect(dragStart.x, dragStart.y, cursor.x, cursor.y);
  } else if (hovered && info) {
    const r = clampWindow(hovered, info.width, info.height);
    sel = { x: r.x / kx, y: r.y / ky, width: r.width / kx, height: r.height / ky };
  }

  const onMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0 || !dragStart || !info) return;
    const end = { x: e.clientX, y: e.clientY };
    let result: OverlayResult;
    if (moved(dragStart, end)) {
      const css = normRect(dragStart.x, dragStart.y, end.x, end.y);
      const under = windowAt({ x: css.x + css.width / 2, y: css.y + css.height / 2 });
      result = {
        monitor,
        rect: toPhysical(css, kx, ky, info.width, info.height),
        kind: "region",
        windowTitle: under?.title ?? null,
        appName: under?.app || null,
      };
    } else {
      const w = windowAt(dragStart);
      result = w
        ? { monitor, rect: clampWindow(w, info.width, info.height), kind: "window", windowTitle: w.title, appName: w.app || null }
        : {
            monitor,
            rect: { x: 0, y: 0, width: info.width, height: info.height },
            kind: "fullscreen",
            windowTitle: null,
            appName: null,
          };
    }
    setDragStart(null);
    if (result.rect.width < 2 || result.rect.height < 2) return;
    finish(result);
  };

  // Windows may refuse the initial focus; without it Esc goes to another app. Take focus on mouse movement.
  const focusing = useRef(false);
  const claimFocus = () => {
    if (!isTauri || focusing.current || document.hasFocus()) return;
    focusing.current = true;
    void getCurrentWindow()
      .setFocus()
      .finally(() => {
        focusing.current = false;
      });
  };

  const reveal = async () => {
    if (!isTauri || !info) return;
    const w = getCurrentWindow();
    await w.show();
    if (info.focused) await w.setFocus();
  };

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
      onMouseMove={(e) => {
        setCursor({ x: e.clientX, y: e.clientY });
        claimFocus();
      }}
      onMouseUp={onMouseUp}
      onContextMenu={(e) => e.preventDefault()}
    >
      {info && <img className="overlay-frame" src={info.frameUrl} alt="" draggable={false} onLoad={() => void reveal()} />}
      {sel ? (
        <div className="overlay-sel" style={{ left: sel.x, top: sel.y, width: sel.width, height: sel.height }}>
          <span className="overlay-size" style={{ top: sel.y > 28 ? -26 : 4 }}>
            {Math.round(sel.width * kx)} × {Math.round(sel.height * ky)}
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
      {info?.focused && !dragging && (
        <div className="overlay-hint">
          {info.record
            ? "Drag the area to record · Click a window · Esc to cancel"
            : "Drag to capture an area · Click a window · Esc to cancel"}
          <span className="overlay-target">
            {info.copyOnly ? "Copies to the clipboard, saves to " : "Saves to "}
            <b>{info.ticket ?? "Inbox"}</b>
          </span>
        </div>
      )}
      {error && <div className="overlay-hint error">{error}</div>}
    </div>
  );
}
