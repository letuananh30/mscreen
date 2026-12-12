import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Columns2, Grid2x2, LayoutPanelLeft, Rows2, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import type { LibraryItem } from "../types";
import { compose, layoutsFor, type CombineLayout, type Size } from "./combineLayout";
import { DialogBackdrop } from "./DialogBackdrop";

const LAYOUTS: Record<CombineLayout, { label: string; icon: LucideIcon; hint: string }> = {
  row: { label: "Side by side", icon: Columns2, hint: "In one row, left to right" },
  column: { label: "Top to bottom", icon: Rows2, hint: "In one column, top to bottom" },
  grid: { label: "Grid", icon: Grid2x2, hint: "In rows, as square as the count allows" },
  feature: { label: "First large", icon: LayoutPanelLeft, hint: "The first on the left, the others stacked beside it" },
};

const SPACINGS = [
  { label: "None", px: 0 },
  { label: "Small", px: 8 },
  { label: "Medium", px: 16 },
  { label: "Large", px: 32 },
];

const SIZINGS = [
  { label: "Original", fit: false, hint: "Each screenshot keeps its own size; the background fills around the smaller ones" },
  { label: "Fit", fit: true, hint: "The smaller screenshots are enlarged to line up with the largest, so no background is left over" },
];

const BACKGROUNDS: { label: string; rgba: [number, number, number, number] }[] = [
  { label: "White", rgba: [255, 255, 255, 255] },
  { label: "Gray", rgba: [229, 231, 235, 255] },
  { label: "Dark", rgba: [31, 35, 41, 255] },
];

/** Must match MAX_PIXELS in combine.rs. */
const MAX_PIXELS = 120_000_000;
/** Past this on a side, trackers and chat apps tend to shrink the picture until its text is unreadable. */
const LARGE_SIDE = 8000;

const STORE_KEY = "mscreen.combine";
interface Choices {
  layout: CombineLayout;
  spacing: number;
  background: number;
  /** Enlarge the smaller screenshots to line up with the largest. */
  fit: boolean;
}

function storedChoices(): Choices {
  const fallback: Choices = { layout: "row", spacing: 8, background: 0, fit: false };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Partial<Choices>;
    return {
      layout: saved.layout && saved.layout in LAYOUTS ? saved.layout : fallback.layout,
      spacing: SPACINGS.some((s) => s.px === saved.spacing) ? saved.spacing! : fallback.spacing,
      background: BACKGROUNDS[saved.background ?? -1] ? saved.background! : fallback.background,
      fit: saved.fit === true,
    };
  } catch {
    return fallback;
  }
}

/** A combination goes where its screenshots are when they share a ticket, else where new captures go. */
export function combineTicketFor(shots: LibraryItem[], activeTicket: string | null): string | null {
  const tickets = new Set(shots.map((i) => i.ticket));
  return tickets.size === 1 ? [...tickets][0] : activeTicket;
}

interface Props {
  /** The screenshots to combine, two or more, in the order they were picked. */
  items: LibraryItem[];
  /** What each one's card is called, for its tooltip in the preview and the new screenshot's title. */
  titleOf(item: LibraryItem): string;
  /** The ticket the new screenshot goes into; null for the Inbox. */
  ticket: string | null;
  onClose(): void;
  /** The new screenshot was saved at `path`. */
  onCombined(path: string, count: number): void;
  onError(what: string, e: unknown): void;
  /** Size of the preview box, or "fill": the dialog takes the whole window and the preview all the room left in it. */
  preview?: { width: number; height: number } | "fill";
}

/** Space kept around the picture inside the preview box, in px. */
const PREVIEW_INSET = 16;

/** Puts two or more screenshots together into a new one, with a preview of exactly what will be saved. */
export function CombineDialog({ items, titleOf, ticket, onClose, onCombined, onError, preview = { width: 516, height: 260 } }: Props) {
  // Oldest first: before and after read left to right, and top to bottom.
  const [order, setOrder] = useState(() =>
    [...items].sort((a, b) => (a.capturedAt ?? "").localeCompare(b.capturedAt ?? "") || a.modifiedMs - b.modifiedMs),
  );
  const [choices, setChoices] = useState<Choices>(storedChoices);
  const [sizes, setSizes] = useState<Map<string, Size> | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const fill = preview === "fill";
  const previewBox = useRef<HTMLDivElement>(null);
  /** The preview box as laid out, when it fills the dialog. */
  const [filled, setFilled] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const box = previewBox.current;
    if (!fill || !box) return;
    const observer = new ResizeObserver(([entry]) =>
      setFilled({ width: entry.contentRect.width - PREVIEW_INSET, height: entry.contentRect.height - PREVIEW_INSET }),
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, [fill]);
  const room = fill ? filled : preview;

  useEffect(() => {
    let gone = false;
    api.imageSizes(items.map((i) => i.path)).then(
      (list) => !gone && setSizes(new Map(items.map((it, i) => [it.path, list[i]]))),
      (e) => !gone && setReadError(String(e)),
    );
    return () => {
      gone = true;
    };
  }, [items]);

  const choose = (next: Partial<Choices>) => {
    setChoices((c) => {
      const merged = { ...c, ...next };
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(merged));
      } catch {
        // Not remembered for next time; the choice still applies now.
      }
      return merged;
    });
  };

  const layouts = layoutsFor(order.length);
  const layout = layouts.includes(choices.layout) ? choices.layout : "row";
  // Only once every screenshot in the order has its size read; until then the preview says it is reading.
  const comp = useMemo(
    () =>
      sizes && order.every((it) => sizes.has(it.path))
        ? compose(order.map((it) => sizes.get(it.path)!), layout, choices.spacing, choices.fit)
        : null,
    [sizes, order, layout, choices.spacing, choices.fit],
  );
  const background = BACKGROUNDS[choices.background].rgba;
  /** How many screenshots the fit makes bigger than they were captured. */
  const enlarged =
    comp && sizes ? comp.placed.filter((p, i) => p.width !== sizes.get(order[i].path)?.width).length : 0;
  const tooBig = !!comp && comp.width * comp.height > MAX_PIXELS;
  const large = !!comp && Math.max(comp.width, comp.height) > LARGE_SIDE;
  const scale = comp && room ? Math.max(Math.min(room.width / comp.width, room.height / comp.height, 1), 0) : 0;
  // Earlier and later read left to right, except in a column, where they read top to bottom.
  const [Earlier, Later] = layout === "column" ? [ChevronUp, ChevronDown] : [ChevronLeft, ChevronRight];

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length) return;
    setOrder((o) => {
      const next = [...o];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  };

  // While the picture is being made it will land in the library anyway: the dialog stays until it has.
  const close = () => {
    if (!working) onClose();
  };

  const combine = async () => {
    if (!comp || tooBig || working) return;
    setWorking(true);
    const first = titleOf(order[0]);
    try {
      const path = await api.combineImages({
        paths: order.map((it) => it.path),
        positions: comp.placed.map((p) => [p.x, p.y]),
        sizes: comp.placed.map((p) => [p.width, p.height]),
        width: comp.width,
        height: comp.height,
        background,
        ticket,
        title: `${first} + ${order.length - 1} more`,
      });
      onCombined(path, order.length);
    } catch (e) {
      setWorking(false);
      onError("Combine", e);
    }
  };

  return (
    <DialogBackdrop onClose={close}>
      <form
        className={fill ? "modal combine fill" : "modal combine"}
        role="dialog"
        aria-label={`Combine ${order.length} screenshots`}
        onSubmit={(e) => {
          e.preventDefault();
          void combine();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Esc ends here: the library and the quick panel use it to clear their own selection or close.
          e.preventDefault();
          e.stopPropagation();
          close();
        }}
      >
        <div className="modal-head">
          <h2>Combine {order.length} screenshots</h2>
        </div>

        <div className="combine-group" role="radiogroup" aria-label="Layout">
          {layouts.map((id) => {
            const L = LAYOUTS[id];
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={layout === id}
                className="combine-layout"
                title={L.hint}
                onClick={() => choose({ layout: id })}
              >
                <L.icon size={20} strokeWidth={1.5} />
                <span>{L.label}</span>
              </button>
            );
          })}
        </div>

        <div className="combine-options">
          <div className="combine-option">
            <span className="combine-label">Size</span>
            <div className="combine-seg" role="radiogroup" aria-label="Size">
              {SIZINGS.map((z) => (
                <button
                  key={z.label}
                  type="button"
                  role="radio"
                  aria-checked={choices.fit === z.fit}
                  title={z.hint}
                  onClick={() => choose({ fit: z.fit })}
                >
                  {z.label}
                </button>
              ))}
            </div>
          </div>
          <div className="combine-option">
            <span className="combine-label">Spacing</span>
            <div className="combine-seg" role="radiogroup" aria-label="Spacing">
              {SPACINGS.map((s) => (
                <button
                  key={s.px}
                  type="button"
                  role="radio"
                  aria-checked={choices.spacing === s.px}
                  title={s.px ? `${s.px} px between the screenshots and around them` : "Screenshots touch, no border"}
                  onClick={() => choose({ spacing: s.px })}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="combine-option">
            <span className="combine-label">Background</span>
            <div className="combine-seg" role="radiogroup" aria-label="Background">
              {BACKGROUNDS.map((b, i) => (
                <button
                  key={b.label}
                  type="button"
                  role="radio"
                  aria-checked={choices.background === i}
                  onClick={() => choose({ background: i })}
                >
                  <span className="combine-swatch" style={{ background: `rgb(${b.rgba.slice(0, 3).join(",")})` }} />
                  {b.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="combine-preview" ref={previewBox} style={fill ? undefined : { height: preview.height }}>
          {readError ? (
            <span className="hint error">Could not read the screenshots: {readError}</span>
          ) : !comp ? (
            <span className="hint">Reading sizes</span>
          ) : (
            <div
              className="combine-canvas"
              style={{ width: comp.width * scale, height: comp.height * scale, background: `rgb(${background.slice(0, 3).join(",")})` }}
            >
              {comp.placed.map((p, i) => (
                <div
                  key={order[i].path}
                  className="combine-piece"
                  title={titleOf(order[i])}
                  style={{ left: p.x * scale, top: p.y * scale, width: p.width * scale, height: p.height * scale }}
                >
                  <img src={api.thumbUrl(order[i])} alt="" draggable={false} />
                  <span className="combine-num">{i + 1}</span>
                  <span className="combine-moves">
                    <button type="button" className="icon-btn small" aria-label={`Move ${i + 1} earlier`} title="Move earlier" disabled={i === 0} onClick={() => move(i, i - 1)}>
                      <Earlier size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn small"
                      aria-label={`Move ${i + 1} later`}
                      title="Move later"
                      disabled={i === order.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      <Later size={14} />
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-foot">
          {/* Beside the buttons, so the size and the destination stay in view wherever the dialog scrolls. */}
          <span className={tooBig ? "combine-summary error" : "combine-summary"}>
            {comp &&
              `${comp.width} × ${comp.height} px · ${
                enlarged ? `${enlarged} enlarged to fit` : "nothing is resized"
              } · saved to ${ticket ?? "Inbox"}`}
            {tooBig && ". Too big to make: pick fewer screenshots or another layout."}
            {!tooBig && large && ". Very large: trackers may shrink it until small text is hard to read."}
          </span>
          <button type="button" className="btn" onClick={close} disabled={working}>
            Cancel
          </button>
          <button type="submit" className="btn primary" autoFocus disabled={!comp || tooBig || working}>
            {working ? "Combining" : "Combine"}
          </button>
        </div>
      </form>
    </DialogBackdrop>
  );
}
