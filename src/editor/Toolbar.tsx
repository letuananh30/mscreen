import {
  Check,
  Circle,
  Copy,
  Crop,
  EyeOff,
  FolderOpen,
  Grid3x3,
  Highlighter,
  Images,
  Maximize,
  Minus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Redo2,
  Square,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from "lucide-react";
import type { ToolId } from "../types";
import { COLORS, FONT_SIZES, HIGHLIGHTS, WIDTHS, type StyleState } from "./style";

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

export type ToolStyleKind = "stroke" | "text" | "step" | "highlight" | "none";

interface Props {
  tool: ToolId;
  styleKind: ToolStyleKind;
  style: StyleState;
  canUndo: boolean;
  canRedo: boolean;
  onTool(t: ToolId): void;
  onStyle(changed: Partial<StyleState>): void;
  onUndo(): void;
  onRedo(): void;
  onCopy(): void;
  onReveal(): void;
  onLibrary(): void;
  onZoom(kind: "in" | "out" | "fit"): void;
  onCropApply(): void;
  onCropCancel(): void;
  onCropReset(): void;
}

export function Toolbar(p: Props) {
  const colors = p.styleKind === "highlight" ? HIGHLIGHTS : COLORS;
  const current = p.styleKind === "highlight" ? p.style.highlight : p.style.color;
  const setColor = (c: string) => p.onStyle(p.styleKind === "highlight" ? { highlight: c } : { color: c });

  return (
    <div className="toolbar">
      <button className="btn" onClick={p.onLibrary} title="Save and go back to the library">
        <Images size={16} />
        <span className="label">Library</span>
      </button>

      <div className="sep" />

      <div className="tool-group" role="toolbar" aria-label="Tools">
        {TOOLS.map(({ id, label, key, icon: Icon }) => (
          <button
            key={id}
            className="icon-btn"
            aria-pressed={p.tool === id}
            title={`${label} (${key})`}
            onClick={() => p.onTool(id)}
          >
            {Icon ? <Icon size={18} /> : <span className="step-icon">1</span>}
          </button>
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
      ) : (
        p.styleKind !== "none" && (
          <div className="tool-group">
            {colors.map((c) => (
              <button
                key={c}
                className="swatch"
                style={{ background: c }}
                aria-pressed={current.toLowerCase() === c}
                title={c}
                onClick={() => setColor(c)}
              />
            ))}
            <label className="swatch custom" title="Custom color">
              <input type="color" value={current} onChange={(e) => setColor(e.target.value)} />
            </label>
            {p.styleKind === "stroke" && (
              <select
                value={p.style.strokeWidth}
                onChange={(e) => p.onStyle({ strokeWidth: Number(e.target.value) })}
                title="Line width"
              >
                {WIDTHS.map((w) => (
                  <option key={w} value={w}>
                    {w}px
                  </option>
                ))}
              </select>
            )}
            {(p.styleKind === "text" || p.styleKind === "step") && (
              <select
                value={p.style.fontSize}
                onChange={(e) => p.onStyle({ fontSize: Number(e.target.value) })}
                title="Size"
              >
                {FONT_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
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

      <div className="spacer" />

      <div className="tool-group">
        <button className="icon-btn" disabled={!p.canUndo} onClick={p.onUndo} title="Undo (Ctrl+Z)">
          <Undo2 size={18} />
        </button>
        <button className="icon-btn" disabled={!p.canRedo} onClick={p.onRedo} title="Redo (Ctrl+Y)">
          <Redo2 size={18} />
        </button>
        <button className="icon-btn wide-only" onClick={() => p.onZoom("out")} title="Zoom out (Ctrl+-)">
          <ZoomOut size={18} />
        </button>
        <button className="icon-btn wide-only" onClick={() => p.onZoom("in")} title="Zoom in (Ctrl+=)">
          <ZoomIn size={18} />
        </button>
        <button className="icon-btn" onClick={() => p.onZoom("fit")} title="Fit to window (Ctrl+0)">
          <Maximize size={18} />
        </button>
        <button className="icon-btn wide-only" onClick={p.onReveal} title="Show in folder">
          <FolderOpen size={18} />
        </button>
        <button className="btn primary" onClick={p.onCopy} title="Copy screenshot (Ctrl+C)">
          <Copy size={16} />
          <span className="label">Copy</span>
        </button>
      </div>
    </div>
  );
}
