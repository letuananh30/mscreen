import {
  Check,
  Circle,
  Copy,
  Crop,
  EyeOff,
  Grid3x3,
  Highlighter,
  Images,
  Minus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Redo2,
  Square,
  TriangleAlert,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ToolId } from "../types";
import { ZOOM_MAX, ZOOM_MIN } from "./EditorStage";
import {
  blurOr,
  COLOR_NAMES,
  COLORS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  HIGHLIGHTS,
  isPixelSize,
  PIXEL_SIZE_MAX,
  PIXEL_SIZE_MIN,
  STROKE_MAX,
  STROKE_MIN,
  type StyleState,
} from "./style";

interface ToolDef {
  id: ToolId;
  label: string;
  key: string;
  icon: LucideIcon | null;
}

export const TOOLS: ToolDef[] = [
  { id: "select", label: "Select", key: "V", icon: MousePointer2 },
  { id: "arrow", label: "Arrow", key: "A", icon: MoveUpRight },
  { id: "line", label: "Line", key: "L", icon: Minus },
  { id: "rect", label: "Rectangle", key: "R", icon: Square },
  { id: "ellipse", label: "Ellipse", key: "E", icon: Circle },
  { id: "pen", label: "Pen", key: "P", icon: Pencil },
  { id: "text", label: "Text", key: "T", icon: Type },
  { id: "step", label: "Step number", key: "S", icon: null },
  { id: "highlight", label: "Highlight", key: "H", icon: Highlighter },
  { id: "redact", label: "Redact: hide for good", key: "X", icon: EyeOff },
  { id: "pixelate", label: "Pixelate: blurs, not safe for secrets", key: "B", icon: Grid3x3 },
  { id: "crop", label: "Crop", key: "C", icon: Crop },
];

/** The five families the eye should see: select · marks · words · privacy · crop. */
const TOOL_GROUPS: ToolId[][] = [
  ["select"],
  ["arrow", "line", "rect", "ellipse", "pen"],
  ["text", "step", "highlight"],
  ["redact", "pixelate"],
  ["crop"],
];

const PIXELATE_HINT = "Pixelate blurs, and blur can be undone: for secrets use Redact";
const REDACT_HINT = "Redact covers for good: solid colour in every saved copy";

export type ToolStyleKind = "stroke" | "text" | "step" | "highlight" | "pixelate" | "redact" | "none";

/**
 * A number typed or stepped. It is taken only when whole and in range: `live` takes it at once, so the
 * arrows show their effect, else on Enter or on leaving the field. Esc leaves without taking it.
 */
function NumberField({
  value,
  min,
  max,
  label,
  title,
  suffix,
  live,
  autoFocus,
  onChange,
  onDone,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  title: string;
  suffix: string;
  live?: boolean;
  autoFocus?: boolean;
  onChange(v: number): void;
  onDone?(): void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  // A ref, not state: Esc sets it and blurs in the same handler, before a re-render.
  const cancelled = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  const valid = (text: string) => {
    const n = Number(text);
    return text !== "" && Number.isInteger(n) && n >= min && n <= max ? n : null;
  };
  return (
    <label className="num-field" title={title}>
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        aria-label={label}
        ref={input}
        value={draft ?? String(value)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = valid(e.target.value);
          if (live && n !== null) onChange(n);
        }}
        onBlur={() => {
          const n = draft === null ? null : valid(draft);
          if (!live && !cancelled.current && n !== null && n !== value) onChange(n);
          setDraft(null);
          cancelled.current = false;
          onDone?.();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancelled.current = true;
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
      />
      <span>{suffix}</span>
    </label>
  );
}

const ZOOM_PCT_MIN = Math.round(ZOOM_MIN * 100);
const ZOOM_PCT_MAX = Math.round(ZOOM_MAX * 100);

/** The live zoom; a click turns it into a field to type a percent, with Fit beside it. */
function ZoomField({ pct, onZoomTo, onFit }: { pct: number; onZoomTo(pct: number): void; onFit(): void }) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <button className="zoom-pct" onClick={() => setEditing(true)} title="Zoom: click to type a percent">
        {pct}%
      </button>
    );
  }
  return (
    <span className="zoom-edit">
      <NumberField
        value={pct}
        min={ZOOM_PCT_MIN}
        max={ZOOM_PCT_MAX}
        label="Zoom percent"
        title={`Zoom, ${ZOOM_PCT_MIN}–${ZOOM_PCT_MAX}%`}
        suffix="%"
        autoFocus
        onChange={onZoomTo}
        onDone={() => setEditing(false)}
      />
      <button
        className="btn"
        // Before the field's blur closes the editing, so the click still lands.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          onFit();
          setEditing(false);
        }}
        title="Fit to window (Ctrl+0)"
      >
        Fit
      </button>
    </span>
  );
}

interface Props {
  tool: ToolId;
  styleKind: ToolStyleKind;
  style: StyleState;
  canUndo: boolean;
  canRedo: boolean;
  onTool(t: ToolId): void;
  onStyle(changed: Partial<StyleState>): void;
  /** The current zoom, rounded percent, shown on the fit button. */
  zoomPct: number;
  onUndo(): void;
  onRedo(): void;
  onCopy(): void;
  onLibrary(): void;
  onZoom(kind: "in" | "out" | "fit"): void;
  onZoomTo(pct: number): void;
  onCropApply(): void;
  onCropCancel(): void;
  onCropReset(): void;
}

export function Toolbar(p: Props) {
  const colors = p.styleKind === "highlight" ? HIGHLIGHTS : COLORS;
  const current = p.styleKind === "highlight" ? p.style.highlight : p.styleKind === "redact" ? p.style.redact : p.style.color;
  const setColor = (c: string) =>
    p.onStyle(p.styleKind === "highlight" ? { highlight: c } : p.styleKind === "redact" ? { redact: c } : { color: c });
  // The empty style area teaches the privacy tools at the moment they are picked up. It takes the
  // spacer's room and cuts the words short, so the toolbar never grows a second row and moves the image.
  const hint =
    p.tool === "pixelate" || p.styleKind === "pixelate" ? (
      <div className="tool-hint warn" title={PIXELATE_HINT}>
        <TriangleAlert size={14} />
        <span>{PIXELATE_HINT}</span>
      </div>
    ) : p.tool === "redact" || p.styleKind === "redact" ? (
      <div className="tool-hint" title={REDACT_HINT}>
        <span>{REDACT_HINT}</span>
      </div>
    ) : null;

  return (
    <div className="toolbar">
      <button className="btn" onClick={p.onLibrary} title="Save and go back to the library">
        <Images size={16} />
        <span className="label">Library</span>
      </button>

      <div className="sep" />

      <div className="tool-group" role="toolbar" aria-label="Tools">
        {TOOL_GROUPS.map((group, i) => (
          <div className="tool-family" key={group[0]}>
            {i > 0 && <div className="sep soft" />}
            {group.map((toolId) => {
              const { id, label, key, icon: Icon } = TOOLS.find((t) => t.id === toolId)!;
              return (
                <button
                  key={id}
                  className="icon-btn"
                  aria-pressed={p.tool === id}
                  title={`${label} (${key})`}
                  onClick={() => p.onTool(id)}
                >
                  {Icon ? <Icon size={18} /> : <span className="step-icon">1</span>}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="sep" />

      {p.tool === "crop" ? (
        <div className="tool-group">
          <button className="btn primary" onClick={p.onCropApply} title="Apply crop (Enter)">
            <Check size={16} /> Apply
          </button>
          <button className="btn" onClick={p.onCropCancel} title="Cancel (Esc)">
            <X size={16} /> Cancel
          </button>
          <button className="btn" onClick={p.onCropReset} title="Use the whole image">
            Reset
          </button>
        </div>
      ) : p.styleKind === "none" ? (
        hint
      ) : p.styleKind === "pixelate" ? (
        <>
          <div className="tool-group">
            <select
              value={p.style.blur}
              onChange={(e) => p.onStyle({ blur: blurOr(e.target.value, p.style.blur) })}
              title="Look of the blur"
              aria-label="Look of the blur"
            >
              <option value="smooth">Smooth</option>
              <option value="blocks">Blocks</option>
            </select>
            <NumberField
              value={p.style.pixelSize}
              min={PIXEL_SIZE_MIN}
              max={PIXEL_SIZE_MAX}
              label="Blur size in pixels"
              title={`Blur size, ${PIXEL_SIZE_MIN}–${PIXEL_SIZE_MAX} px: bigger hides more`}
              suffix="px"
              live
              onChange={(v) => isPixelSize(v) && p.onStyle({ pixelSize: v })}
            />
          </div>
          {hint}
        </>
      ) : (
        (
          <div className="tool-group">
            {colors.map((c) => (
              <button
                key={c}
                className="swatch"
                style={{ background: c }}
                aria-pressed={current.toLowerCase() === c}
                aria-label={COLOR_NAMES[c] ?? c}
                title={COLOR_NAMES[c] ?? c}
                onClick={() => setColor(c)}
              />
            ))}
            <label className="swatch custom" title="Custom color">
              <input type="color" aria-label="Custom color" value={current} onChange={(e) => setColor(e.target.value)} />
            </label>
            {p.styleKind === "stroke" && (
              <NumberField
                value={p.style.strokeWidth}
                min={STROKE_MIN}
                max={STROKE_MAX}
                label="Line width in pixels"
                title={`Line width, ${STROKE_MIN}–${STROKE_MAX} px`}
                suffix="px"
                live
                onChange={(v) => p.onStyle({ strokeWidth: v })}
              />
            )}
            {(p.styleKind === "text" || p.styleKind === "step") && (
              <NumberField
                value={p.style.fontSize}
                min={FONT_SIZE_MIN}
                max={FONT_SIZE_MAX}
                label="Size in pixels"
                title={`Size, ${FONT_SIZE_MIN}–${FONT_SIZE_MAX} px`}
                suffix="px"
                live
                onChange={(v) => p.onStyle({ fontSize: v })}
              />
            )}
            {p.styleKind === "text" && (
              <label className="check" title="Put the text on a filled box">
                <input type="checkbox" checked={p.style.textBg} onChange={(e) => p.onStyle({ textBg: e.target.checked })} />
                <span className="label">Box</span>
              </label>
            )}
          </div>
        )
      )}
      {p.styleKind === "redact" && hint}

      {!hint && <div className="spacer" />}

      <div className="tool-group">
        <button className="icon-btn" disabled={!p.canUndo} onClick={p.onUndo} title="Undo (Ctrl+Z)">
          <Undo2 size={18} />
        </button>
        <button className="icon-btn" disabled={!p.canRedo} onClick={p.onRedo} title="Redo (Ctrl+Y)">
          <Redo2 size={18} />
        </button>
        <div className="sep soft" />
        <button className="icon-btn wide-only" onClick={() => p.onZoom("out")} title="Zoom out (Ctrl+-)">
          <ZoomOut size={18} />
        </button>
        <ZoomField pct={p.zoomPct} onZoomTo={p.onZoomTo} onFit={() => p.onZoom("fit")} />
        <button className="icon-btn wide-only" onClick={() => p.onZoom("in")} title="Zoom in (Ctrl+=)">
          <ZoomIn size={18} />
        </button>
        <div className="sep soft" />
        <button className="btn primary" onClick={p.onCopy} title="Copy screenshot (Ctrl+C when no annotation is selected)">
          <Copy size={16} />
          {/* No "label" class: Copy is the core path's last step and keeps its word at every width. */}
          <span>Copy</span>
        </button>
      </div>
    </div>
  );
}
