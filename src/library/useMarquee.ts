import { useEffect, useRef, useState } from "react";

/** A rectangle in the scrolling content's own coordinates, so it stays put while the view scrolls. */
export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Movement before a press on the blank becomes a drag: a click there still clears the selection. */
const DRAG_PX = 4;
/** Within this distance of the top or bottom edge, the view scrolls on its own, faster nearer the edge. */
const EDGE_PX = 32;
const MAX_SCROLL_STEP = 18;

/** The items under `box`: each one marked with `data-path` inside `host`. */
export function pathsUnder(host: HTMLElement, box: MarqueeBox): string[] {
  const origin = host.getBoundingClientRect();
  const hit: string[] = [];
  for (const el of host.querySelectorAll<HTMLElement>("[data-path]")) {
    const r = el.getBoundingClientRect();
    const left = r.left - origin.left + host.scrollLeft;
    const top = r.top - origin.top + host.scrollTop;
    if (left < box.left + box.width && left + r.width > box.left && top < box.top + box.height && top + r.height > box.top) {
      hit.push(el.dataset.path!);
    }
  }
  return hit;
}

/**
 * Drag on the blank of a scrolling list to select what the box touches, as in Explorer. It starts only on
 * the blank itself: a drag that starts on a card is that card's own drag, out to a chat or a ticket.
 * Ctrl adds to the selection there was before the drag.
 */
export function useMarquee(selection: string[], onSelect: (paths: string[]) => void) {
  const [box, setBox] = useState<MarqueeBox | null>(null);
  const drag = useRef<{
    host: HTMLElement;
    x: number;
    y: number;
    clientY: number;
    base: string[];
    moved: boolean;
    raf: number;
    /** The selection last given, joined, to skip giving the same one again. */
    picked: string | null;
  } | null>(null);
  /** A drag just ended: the click the browser sends after it must not clear the selection. */
  const dragged = useRef(false);
  const latest = useRef({ selection, onSelect });
  latest.current = { selection, onSelect };
  const lastX = useRef(0);

  const update = (clientX: number, clientY: number) => {
    const d = drag.current;
    if (!d) return;
    const origin = d.host.getBoundingClientRect();
    const x = clientX - origin.left + d.host.scrollLeft;
    const y = clientY - origin.top + d.host.scrollTop;
    if (!d.moved && Math.hypot(x - d.x, y - d.y) < DRAG_PX) return;
    d.moved = true;
    d.clientY = clientY;
    const next = { left: Math.min(x, d.x), top: Math.min(y, d.y), width: Math.abs(x - d.x), height: Math.abs(y - d.y) };
    setBox(next);
    const hit = pathsUnder(d.host, next);
    const picked = d.base.length ? [...new Set([...d.base, ...hit])] : hit;
    // Every move would otherwise re-render the whole library with the same selection.
    const key = picked.join("\n");
    if (key === d.picked) return;
    d.picked = key;
    latest.current.onSelect(picked);
  };

  // Scrolls while the pointer rests near an edge, so a box can reach captures out of view.
  const autoScroll = () => {
    const d = drag.current;
    if (!d) return;
    if (d.moved) {
      const r = d.host.getBoundingClientRect();
      const above = r.top + EDGE_PX - d.clientY;
      const below = d.clientY - (r.bottom - EDGE_PX);
      const step = above > 0 ? -above : below > 0 ? below : 0;
      if (step !== 0) {
        d.host.scrollTop += Math.max(-MAX_SCROLL_STEP, Math.min(MAX_SCROLL_STEP, step / 2));
        update(lastX.current, d.clientY);
      }
    }
    d.raf = requestAnimationFrame(autoScroll);
  };

  const end = () => {
    const d = drag.current;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    dragged.current = d.moved;
    drag.current = null;
    setBox(null);
  };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      lastX.current = e.clientX;
      update(e.clientX, e.clientY);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
      if (drag.current) cancelAnimationFrame(drag.current.raf);
    };
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const host = e.currentTarget;
    const origin = host.getBoundingClientRect();
    // Not on the scrollbar: it sits inside the element, past its content width.
    if (e.clientX - origin.left >= host.clientLeft + host.clientWidth) return;
    e.preventDefault();
    lastX.current = e.clientX;
    dragged.current = false;
    drag.current = {
      host,
      x: e.clientX - origin.left + host.scrollLeft,
      y: e.clientY - origin.top + host.scrollTop,
      clientY: e.clientY,
      base: e.ctrlKey || e.metaKey ? latest.current.selection : [],
      moved: false,
      raf: 0,
      picked: null,
    };
    drag.current.raf = requestAnimationFrame(autoScroll);
  };

  /** True once for the click that ends a drag. */
  const consumeDrag = () => {
    const was = dragged.current;
    dragged.current = false;
    return was;
  };

  return { box, onPointerDown, consumeDrag };
}
