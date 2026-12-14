import Konva from "konva";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Circle, Group, Image as KImage, Layer, Line, Rect as KRect, Shape as KShape, Stage, Text, Transformer } from "react-konva";
import type { LineShape, Rect, RedactShape, Shape, StepShape, TextShape, ToolId } from "../types";
import { intersect, isTooSmall, normRect, snapAngle, squareCorner, uid } from "./geometry";
import { finishStroke, stabilize, type Pt } from "./smooth";
import { ShapeNode, TEXT_FONT, TEXT_LINE_HEIGHT, TEXT_WEIGHT, textPadding } from "./ShapeNode";
import { snapMove, snapPoint, snapResize, type Box, type Guide } from "./snap";
import { stepRadius, textColors, type StyleState } from "./style";

export interface DocState {
  shapes: Shape[];
  crop: Rect | null;
  caption: string;
  captionOnImage: boolean;
}

export interface View {
  zoom: number;
  x: number;
  y: number;
}

interface EditingText {
  shape: TextShape;
  isNew: boolean;
}

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 8;

export function zoomAround(v: View, px: number, py: number, factor: number): View {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.zoom * factor));
  const k = zoom / v.zoom;
  return { zoom, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}

const ALL_ANCHORS = [
  "top-left",
  "top-center",
  "top-right",
  "middle-right",
  "middle-left",
  "bottom-left",
  "bottom-center",
  "bottom-right",
];
const CORNER_ANCHORS = ["top-left", "top-right", "bottom-left", "bottom-right"];
const ACCENT = "#4f8cff";
/** Snap guides: a colour no annotation uses by default, so they never read as part of the image. */
const GUIDE = "#ff2d87";
/** How close, in screen pixels, an edge has to come before it snaps. */
const SNAP_PX = 6;

/** The box of a shape that snaps: rectangles, ellipses, highlights, pixelate and redact. */
export function boxOf(s: Shape): Box | null {
  switch (s.type) {
    case "rect":
    case "ellipse":
    case "highlight":
    case "pixelate":
    case "redact":
      return { x: s.x, y: s.y, width: s.width, height: s.height };
    default:
      return null;
  }
}

interface Props {
  image: HTMLImageElement;
  doc: DocState;
  tool: ToolId;
  style: StyleState;
  view: View;
  size: { width: number; height: number };
  spaceDown: boolean;
  selectedIds: string[];
  cropDraft: Rect | null;
  stageRef: RefObject<Konva.Stage | null>;
  contentRef: RefObject<Konva.Layer | null>;
  onSelect(ids: string[]): void;
  onCommit(next: (prev: DocState) => DocState): void;
  /** A right-click at (`x`, `y`) in the window, on the annotation `hitId` if there is one under it. */
  onMenu(x: number, y: number, hitId: string | null): void;
  onView(next: (prev: View) => View): void;
  onCropDraft(r: Rect): void;
}

type MouseEvt = Konva.KonvaEventObject<MouseEvent>;
type PointerEvt = Konva.KonvaEventObject<PointerEvent>;

export function EditorStage(props: Props) {
  const { image, doc, tool, style, view, size, spaceDown, selectedIds, cropDraft, stageRef, contentRef } = props;
  const { onSelect, onCommit, onView, onCropDraft, onMenu } = props;
  const imgW = image.naturalWidth;
  const imgH = image.naturalHeight;

  const [draft, setDraftState] = useState<Shape | null>(null);
  const draftRef = useRef<Shape | null>(null);
  const setDraft = (d: Shape | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const drawStart = useRef<{ x: number; y: number } | null>(null);
  const cropStart = useRef<{ x: number; y: number } | null>(null);
  /** A selection box being dragged over empty space with the Select tool; Shift or Ctrl adds to the selection. */
  const marqueeStart = useRef<{ x: number; y: number; keep: string[] } | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const pan = useRef<{ cx: number; cy: number; vx: number; vy: number } | null>(null);
  // Where the cursor really is during a pen stroke; the drawn line lags slightly behind it.
  const penCursor = useRef<Pt | null>(null);
  const [editing, setEditing] = useState<EditingText | null>(null);
  const [liveLine, setLiveLineState] = useState<LineShape | null>(null);
  const liveLineRef = useRef<LineShape | null>(null);
  const setLiveLine = (l: LineShape | null) => {
    liveLineRef.current = l;
    setLiveLineState(l);
  };

  const [guides, setGuides] = useState<Guide[]>([]);
  // Alt held: no snapping, for placing a box freely.
  const altDown = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      altDown.current = e.altKey;
    };
    const onBlur = () => {
      altDown.current = false;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
  /** What a box snaps to: the other boxes and the visible image. */
  const snapRefs = (exceptId: string | null): Box[] => [
    doc.crop ?? { x: 0, y: 0, width: imgW, height: imgH },
    ...doc.shapes.filter((s) => s.id !== exceptId).flatMap((s) => boxOf(s) ?? []),
  ];
  const snapTolerance = SNAP_PX / view.zoom;
  /** Moves a dragged box onto nearby edges and centres; returns where it should be. */
  const snapDrag = (id: string, box: Box): Box => {
    // Several annotations move as one; snapping only the one under the pointer would pull it away from the rest.
    if (altDown.current || picked.length > 1) {
      setGuides([]);
      return box;
    }
    const r = snapMove(box, snapRefs(id), snapTolerance);
    setGuides(r.guides);
    return r.box;
  };

  const trRef = useRef<Konva.Transformer>(null);
  const cropRectRef = useRef<Konva.Rect>(null);
  const cropTrRef = useRef<Konva.Transformer>(null);

  // While the crop box still covers the whole image, a drag draws a new box instead of moving it.
  const cropIsFull =
    !!cropDraft && cropDraft.x <= 0.5 && cropDraft.y <= 0.5 && cropDraft.width >= imgW - 1 && cropDraft.height >= imgH - 1;
  const shapes = doc.shapes.map((s) => (liveLine && s.id === liveLine.id ? liveLine : s));
  // Redactions draw above every other mark, so nothing drawn later (a pixelate box) can show what they hide.
  const drawn = draft ? [...shapes, draft] : shapes;
  const redacts = drawn.filter((s): s is RedactShape => s.type === "redact");
  const ordered = [...drawn.filter((s) => s.type !== "redact"), ...redacts];
  const selectedSet = new Set(selectedIds);
  const picked = tool === "select" && !editing ? shapes.filter((s) => selectedSet.has(s.id)) : [];
  const selected = picked.length === 1 ? picked[0] : undefined;
  const lineSel = selected && (selected.type === "arrow" || selected.type === "line") ? selected : undefined;
  const pickedKey = picked.map((s) => s.id).join(",");

  // One annotation gets its own handles; several get one frame around them all and move together.
  useEffect(() => {
    const tr = trRef.current;
    const stage = stageRef.current;
    if (!tr || !stage) return;
    const ids = lineSel ? [] : pickedKey ? pickedKey.split(",") : [];
    tr.nodes(ids.flatMap((id) => stage.findOne(`#${id}`) ?? []));
    tr.getLayer()?.batchDraw();
  }, [pickedKey, lineSel, doc.shapes, stageRef]);

  /** Click picks one annotation; Shift or Ctrl+click adds or removes it; pressing on a picked one keeps the group. */
  const pick = (id: string, additive: boolean) => {
    if (additive) onSelect(selectedSet.has(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
    else if (!selectedSet.has(id)) onSelect([id]);
  };

  /** Where each annotation is drawn, in image pixels, as Konva measures it. */
  const drawnBox = (id: string): Rect | null => {
    const layer = contentRef.current;
    const node = layer?.findOne(`#${id}`);
    return layer && node ? node.getClientRect({ relativeTo: layer }) : null;
  };

  useEffect(() => {
    const tr = cropTrRef.current;
    const rect = cropRectRef.current;
    if (!tr) return;
    tr.nodes(tool === "crop" && rect ? [rect] : []);
    tr.getLayer()?.batchDraw();
  }, [tool, cropDraft]);

  // A drag that ends outside the canvas still has to finish the shape.
  const upRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onUp = () => upRef.current();
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, []);

  const finishPointer = () => {
    // Guides only live while a box is drawn, moved or resized; any release of the button ends that.
    setGuides([]);
    if (marqueeStart.current) {
      const keep = marqueeStart.current.keep;
      marqueeStart.current = null;
      const m = marquee;
      setMarquee(null);
      if (!m || m.width < 3 / view.zoom || m.height < 3 / view.zoom) return;
      // Only what lies wholly inside the box: dragging across a large highlight does not grab it.
      const inside = doc.shapes
        .filter((s) => {
          const b = drawnBox(s.id);
          return b && b.x >= m.x && b.y >= m.y && b.x + b.width <= m.x + m.width && b.y + b.height <= m.y + m.height;
        })
        .map((s) => s.id);
      onSelect([...new Set([...keep, ...inside])]);
      return;
    }
    if (pan.current) {
      pan.current = null;
      return;
    }
    if (cropStart.current) {
      cropStart.current = null;
      if (cropDraft && (cropDraft.width < 4 || cropDraft.height < 4)) {
        onCropDraft({ x: 0, y: 0, width: imgW, height: imgH });
      }
      return;
    }
    if (!drawStart.current) return;
    drawStart.current = null;
    setGuides([]);
    let d = draftRef.current;
    if (d?.type === "pen") {
      // Finish at the cursor rather than at the lagging point, then smooth the whole stroke.
      const c = penCursor.current;
      const n = d.points.length;
      const raw = c && (c.x !== d.points[n - 2] || c.y !== d.points[n - 1]) ? [...d.points, c.x, c.y] : d.points;
      d = { ...d, points: finishStroke(raw, view.zoom) };
    }
    penCursor.current = null;
    setDraft(null);
    if (!d || isTooSmall(d)) return;
    onCommit((prev) => ({ ...prev, shapes: [...prev.shapes, d] }));
    onSelect([d.id]);
  };
  upRef.current = finishPointer;

  const handleDown = (e: MouseEvt) => {
    const evt = e.evt;
    const stage = stageRef.current;
    if (!stage) return;
    if (evt.button === 1 || (evt.button === 0 && spaceDown)) {
      evt.preventDefault();
      pan.current = { cx: evt.clientX, cy: evt.clientY, vx: view.x, vy: view.y };
      return;
    }
    if (evt.button !== 0) return;
    const pointer = stage.getRelativePointerPosition();
    if (!pointer) return;
    // A box starts on a nearby edge or centre line, so it can line up from its first corner.
    const boxTool = tool === "rect" || tool === "ellipse" || tool === "highlight" || tool === "pixelate" || tool === "redact";
    const p = boxTool && !evt.altKey ? snapPoint(pointer, snapRefs(null), snapTolerance) : pointer;
    const onEmpty = e.target === stage || e.target.name() === "base";

    if (tool === "select") {
      if (!onEmpty) return;
      const additive = evt.shiftKey || evt.ctrlKey || evt.metaKey;
      marqueeStart.current = { x: pointer.x, y: pointer.y, keep: additive ? selectedIds : [] };
      setMarquee({ x: pointer.x, y: pointer.y, width: 0, height: 0 });
      if (!additive) onSelect([]);
      return;
    }
    if (tool === "crop") {
      if (e.target.getParent()?.getClassName() === "Transformer") return;
      if (e.target.name() === "crop-rect" && !cropIsFull) return;
      cropStart.current = p;
      onCropDraft({ x: p.x, y: p.y, width: 0, height: 0 });
      return;
    }
    if (editing) return;

    const id = uid();
    switch (tool) {
      case "text": {
        // Otherwise the browser moves focus back to the canvas right after the textarea opens.
        evt.preventDefault();
        const colors = textColors(style.color, style.textBg);
        setEditing({
          isNew: true,
          shape: { id, type: "text", x: p.x, y: p.y - style.fontSize * 0.7, text: "", fontSize: style.fontSize, ...colors },
        });
        return;
      }
      case "step": {
        const used = doc.shapes.filter((s): s is StepShape => s.type === "step").map((s) => s.n);
        const shape: StepShape = {
          id,
          type: "step",
          x: p.x,
          y: p.y,
          n: Math.max(0, ...used) + 1,
          fill: style.color,
          radius: stepRadius(style.fontSize),
        };
        onCommit((prev) => ({ ...prev, shapes: [...prev.shapes, shape] }));
        onSelect([id]);
        return;
      }
      case "arrow":
      case "line":
        setDraft({ id, type: tool, points: [p.x, p.y, p.x, p.y], stroke: style.color, strokeWidth: style.strokeWidth });
        break;
      case "pen":
        penCursor.current = { x: p.x, y: p.y };
        setDraft({ id, type: "pen", points: [p.x, p.y], stroke: style.color, strokeWidth: style.strokeWidth });
        break;
      case "rect":
      case "ellipse":
        setDraft({ id, type: tool, x: p.x, y: p.y, width: 0, height: 0, stroke: style.color, strokeWidth: style.strokeWidth });
        break;
      case "highlight":
        setDraft({ id, type: "highlight", x: p.x, y: p.y, width: 0, height: 0, fill: style.highlight });
        break;
      case "pixelate":
        setDraft({ id, type: "pixelate", x: p.x, y: p.y, width: 0, height: 0, pixelSize: style.pixelSize, blur: style.blur });
        break;
      case "redact":
        setDraft({ id, type: "redact", x: p.x, y: p.y, width: 0, height: 0, fill: style.redact });
        break;
    }
    drawStart.current = p;
  };

  const handleMove = (e: MouseEvt) => {
    const evt = e.evt;
    if (pan.current) {
      const { cx, cy, vx, vy } = pan.current;
      onView((v) => ({ ...v, x: vx + evt.clientX - cx, y: vy + evt.clientY - cy }));
      return;
    }
    const p = stageRef.current?.getRelativePointerPosition();
    if (!p) return;
    if (marqueeStart.current) {
      const m = marqueeStart.current;
      setMarquee(normRect(m.x, m.y, p.x, p.y));
      return;
    }
    if (cropStart.current) {
      const s = cropStart.current;
      onCropDraft(intersect(normRect(s.x, s.y, p.x, p.y), imgW, imgH));
      return;
    }
    const start = drawStart.current;
    const d = draftRef.current;
    if (!start || !d) return;
    switch (d.type) {
      case "arrow":
      case "line": {
        const [x2, y2] = evt.shiftKey ? snapAngle(start.x, start.y, p.x, p.y) : [p.x, p.y];
        setDraft({ ...d, points: [start.x, start.y, x2, y2] });
        break;
      }
      case "pen":
        // Sampled in handlePointerMove, which also sees the moves coalesced between two frames.
        break;
      case "rect":
      case "ellipse":
      case "highlight":
      case "pixelate":
      case "redact": {
        const [x2, y2] = evt.shiftKey ? squareCorner(start.x, start.y, p.x, p.y) : [p.x, p.y];
        const box = normRect(start.x, start.y, x2, y2);
        // Shift keeps the box square and Alt places it freely; otherwise the edges under the pointer snap.
        if (evt.shiftKey || evt.altKey) {
          setGuides([]);
          setDraft({ ...d, ...box });
          break;
        }
        const edges = { left: x2 < start.x, right: x2 >= start.x, top: y2 < start.y, bottom: y2 >= start.y };
        const snapped = snapResize(box, edges, snapRefs(d.id), snapTolerance);
        setGuides(snapped.guides);
        setDraft({ ...d, ...snapped.box });
        break;
      }
    }
  };

  const handlePointerMove = (e: PointerEvt) => {
    const stage = stageRef.current;
    const d = draftRef.current;
    if (!stage || !drawStart.current || pan.current || d?.type !== "pen") return;
    const evt = e.evt;
    const coalesced = typeof evt.getCoalescedEvents === "function" ? evt.getCoalescedEvents() : [];
    const box = stage.container().getBoundingClientRect();
    const toImage = stage.getAbsoluteTransform().copy().invert();
    const points = [...d.points];
    let last = { x: points[points.length - 2], y: points[points.length - 1] };
    for (const ev of coalesced.length ? coalesced : [evt]) {
      const raw = toImage.point({ x: ev.clientX - box.left, y: ev.clientY - box.top });
      penCursor.current = raw;
      const next = stabilize(last, raw);
      if (Math.hypot(next.x - last.x, next.y - last.y) * view.zoom < 1) continue;
      points.push(next.x, next.y);
      last = next;
    }
    if (points.length !== d.points.length) setDraft({ ...d, points });
  };

  const handleWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    const evt = e.evt;
    evt.preventDefault();
    if (evt.ctrlKey) {
      const pointer = stageRef.current?.getPointerPosition();
      if (pointer) onView((v) => zoomAround(v, pointer.x, pointer.y, evt.deltaY < 0 ? 1.15 : 1 / 1.15));
      return;
    }
    const dx = evt.shiftKey ? evt.deltaY : evt.deltaX;
    const dy = evt.shiftKey ? 0 : evt.deltaY;
    onView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
  };

  // Moving several annotations ends one drag per annotation, all in the same event: they become one undo step.
  const pendingChanges = useRef(new Map<string, Shape>());
  const changeShape = (next: Shape) => {
    const pending = pendingChanges.current;
    const first = pending.size === 0;
    pending.set(next.id, next);
    if (!first) return;
    queueMicrotask(() => {
      const batch = new Map(pending);
      pending.clear();
      onCommit((prev) => ({ ...prev, shapes: prev.shapes.map((s) => batch.get(s.id) ?? s) }));
    });
  };

  /** The topmost annotation under the pointer, whatever tool is active, for the right-click menu. */
  const hitAt = (p: { x: number; y: number }): string | null => {
    for (let i = ordered.length - 1; i >= 0; i--) {
      const s = ordered[i];
      if (s === draft) continue;
      const b = drawnBox(s.id);
      if (b && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height) return s.id;
    }
    return null;
  };

  const startEditText = (id: string) => {
    const s = doc.shapes.find((x) => x.id === id);
    if (s?.type !== "text") return;
    onSelect([id]);
    setEditing({ shape: s, isNew: false });
  };

  /** Esc: the text box goes back to how it was, and a new one that was never committed is dropped. */
  const cancelText = () => setEditing(null);

  const finishText = (raw: string) => {
    const e = editing;
    setEditing(null);
    if (!e) return;
    const text = raw.trimEnd();
    if (e.isNew) {
      if (!text) return;
      const shape = { ...e.shape, text };
      onCommit((prev) => ({ ...prev, shapes: [...prev.shapes, shape] }));
      onSelect([shape.id]);
      return;
    }
    if (!text) {
      onCommit((prev) => ({ ...prev, shapes: prev.shapes.filter((s) => s.id !== e.shape.id) }));
      onSelect([]);
    } else if (text !== e.shape.text) {
      changeShape({ ...e.shape, text });
    }
  };

  const clip = doc.crop && tool !== "crop" ? doc.crop : { x: 0, y: 0, width: imgW, height: imgH };
  const trAnchors =
    selected?.type === "text" || selected?.type === "step" ? CORNER_ANCHORS : selected?.type === "pen" ? [] : ALL_ANCHORS;
  const cursor = spaceDown ? "grab" : tool === "select" ? "default" : tool === "text" ? "text" : "crosshair";

  return (
    <div className="stage-wrap" style={{ cursor }}>
      <Stage
        ref={stageRef}
        width={size.width}
        height={size.height}
        scaleX={view.zoom}
        scaleY={view.zoom}
        x={view.x}
        y={view.y}
        onMouseDown={handleDown}
        onMouseMove={handleMove}
        onPointerMove={handlePointerMove}
        onMouseUp={finishPointer}
        onDragEnd={() => setGuides([])}
        onWheel={handleWheel}
        onContextMenu={(e) => {
          e.evt.preventDefault();
          const p = stageRef.current?.getRelativePointerPosition();
          if (tool === "crop" || editing || !p) return;
          onMenu(e.evt.clientX, e.evt.clientY, hitAt(p));
        }}
      >
        <Layer ref={contentRef}>
          <Group clipFunc={(ctx) => ctx.rect(clip.x, clip.y, clip.width, clip.height)}>
            <KImage name="base" image={image} x={0} y={0} width={imgW} height={imgH} />
            {ordered.map((s) => (
              <ShapeNode
                key={s.id}
                shape={s}
                image={image}
                redacts={redacts}
                interactive={tool === "select" && s !== draft}
                hidden={editing?.shape.id === s.id}
                zoom={view.zoom}
                onSelect={pick}
                onChange={changeShape}
                onEditText={startEditText}
                onSnapDrag={snapDrag}
              />
            ))}
          </Group>
        </Layer>
        <Layer>
          <Transformer
            ref={trRef}
            rotateEnabled={false}
            flipEnabled={false}
            ignoreStroke
            keepRatio={selected?.type === "text" || selected?.type === "step"}
            enabledAnchors={picked.length > 1 ? [] : trAnchors}
            anchorSize={9}
            anchorCornerRadius={2}
            anchorStroke={ACCENT}
            borderStroke={ACCENT}
            boundBoxFunc={(oldBox, newBox) => {
              if (newBox.width < 6 || newBox.height < 6) return oldBox;
              if (!selected || !boxOf(selected) || altDown.current) {
                setGuides([]);
                return newBox;
              }
              // The transformer works in screen pixels; snapping works in image pixels.
              const z = view.zoom;
              const toImage = (b: Box): Box => ({ x: (b.x - view.x) / z, y: (b.y - view.y) / z, width: b.width / z, height: b.height / z });
              const moved = (a: number, b: number) => Math.abs(a - b) > 0.01;
              const edges = {
                left: moved(newBox.x, oldBox.x),
                right: moved(newBox.x + newBox.width, oldBox.x + oldBox.width),
                top: moved(newBox.y, oldBox.y),
                bottom: moved(newBox.y + newBox.height, oldBox.y + oldBox.height),
              };
              const r = snapResize(toImage(newBox), edges, snapRefs(selected.id), snapTolerance);
              setGuides(r.guides);
              return { ...newBox, x: r.box.x * z + view.x, y: r.box.y * z + view.y, width: r.box.width * z, height: r.box.height * z };
            }}
          />
          <SnapGuides guides={guides} zoom={view.zoom} />
          {marquee && (
            <KRect
              listening={false}
              x={marquee.x}
              y={marquee.y}
              width={marquee.width}
              height={marquee.height}
              fill="rgba(79, 140, 255, 0.08)"
              stroke={ACCENT}
              strokeWidth={1 / view.zoom}
              dash={[4 / view.zoom, 3 / view.zoom]}
            />
          )}
          {lineSel &&
            [0, 1].map((i) => (
              <Circle
                key={`${lineSel.id}-${i}`}
                x={lineSel.points[i * 2]}
                y={lineSel.points[i * 2 + 1]}
                radius={7 / view.zoom}
                fill="#ffffff"
                stroke={ACCENT}
                strokeWidth={2 / view.zoom}
                draggable
                onDragMove={(e) => {
                  const pts = [...lineSel.points] as LineShape["points"];
                  pts[i * 2] = e.target.x();
                  pts[i * 2 + 1] = e.target.y();
                  setLiveLine({ ...lineSel, points: pts });
                }}
                onDragEnd={() => {
                  const live = liveLineRef.current;
                  setLiveLine(null);
                  if (live) changeShape(live);
                }}
              />
            ))}
          {tool === "crop" && cropDraft && (
            <>
              <KShape
                listening={false}
                fill="rgba(0,0,0,0.55)"
                sceneFunc={(ctx, shape) => {
                  const c = cropDraft;
                  ctx.beginPath();
                  ctx.rect(0, 0, imgW, imgH);
                  ctx.moveTo(c.x, c.y);
                  ctx.lineTo(c.x, c.y + c.height);
                  ctx.lineTo(c.x + c.width, c.y + c.height);
                  ctx.lineTo(c.x + c.width, c.y);
                  ctx.closePath();
                  ctx.fillStrokeShape(shape);
                }}
              />
              <KRect
                ref={cropRectRef}
                name="crop-rect"
                x={cropDraft.x}
                y={cropDraft.y}
                width={cropDraft.width}
                height={cropDraft.height}
                fill="rgba(0,0,0,0)"
                stroke="#ffffff"
                strokeWidth={1 / view.zoom}
                dash={[6 / view.zoom, 4 / view.zoom]}
                draggable={!cropIsFull}
                onDragEnd={(e) =>
                  onCropDraft(intersect({ ...cropDraft, x: e.target.x(), y: e.target.y() }, imgW, imgH))
                }
                onTransformEnd={(e) => {
                  const n = e.target;
                  const next = { x: n.x(), y: n.y(), width: n.width() * n.scaleX(), height: n.height() * n.scaleY() };
                  n.scale({ x: 1, y: 1 });
                  onCropDraft(intersect(next, imgW, imgH));
                }}
              />
              <Text
                listening={false}
                x={cropDraft.x}
                y={cropDraft.y - 20 / view.zoom}
                text={`${Math.round(cropDraft.width)} × ${Math.round(cropDraft.height)}`}
                fontSize={12 / view.zoom}
                fontFamily={TEXT_FONT}
                fill="#ffffff"
                shadowColor="black"
                shadowBlur={3}
              />
              <Transformer
                ref={cropTrRef}
                rotateEnabled={false}
                flipEnabled={false}
                ignoreStroke
                keepRatio={false}
                enabledAnchors={ALL_ANCHORS}
                anchorSize={9}
                anchorStroke={ACCENT}
                borderEnabled={false}
              />
            </>
          )}
        </Layer>
      </Stage>
      {editing && (
        <TextEditor key={editing.shape.id} editing={editing} view={view} onDone={finishText} onCancel={cancelText} />
      )}
    </div>
  );
}

interface TextEditorProps {
  editing: EditingText;
  view: View;
  onDone(text: string): void;
  onCancel(): void;
}

/** Ctrl+Enter or a click elsewhere keeps the text; Esc cancels the edit. */
function TextEditor({ editing, view, onDone, onCancel }: TextEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const s = editing.shape;
  const pad = textPadding(s.fontSize, s.background !== null) * view.zoom;

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const t = ref.current;
      if (!t) return;
      t.focus();
      t.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const finish = () => {
    if (done.current) return;
    done.current = true;
    onDone(ref.current?.value ?? "");
  };

  return (
    <textarea
      ref={ref}
      className="text-editor"
      defaultValue={s.text}
      spellCheck={false}
      style={{
        left: view.x + s.x * view.zoom,
        top: view.y + s.y * view.zoom,
        fontSize: s.fontSize * view.zoom,
        lineHeight: TEXT_LINE_HEIGHT,
        fontFamily: TEXT_FONT,
        fontWeight: Number(TEXT_WEIGHT),
        color: s.fill,
        background: s.background ?? "transparent",
        padding: pad,
        borderRadius: 4 * view.zoom,
      }}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        // An IME (Vietnamese Telex, for one) takes Enter and Esc to finish a word; they are not ours then.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        const mod = e.ctrlKey || e.metaKey;
        if (e.key === "Escape") {
          e.preventDefault();
          done.current = true;
          onCancel();
        } else if ((e.key === "Enter" && mod) || (e.key.toLowerCase() === "s" && mod)) {
          e.preventDefault();
          finish();
        }
      }}
    />
  );
}

/** Pink lines where boxes line up, and the shared width or height on every box that has it. */
function SnapGuides({ guides, zoom }: { guides: Guide[]; zoom: number }) {
  const px = 1 / zoom;
  return (
    <>
      {guides.map((g, i) => {
        if (g.kind === "line") {
          const points = g.vertical ? [g.pos, g.from, g.pos, g.to] : [g.from, g.pos, g.to, g.pos];
          return <Line key={i} points={points} stroke={GUIDE} strokeWidth={px} listening={false} />;
        }
        return g.boxes.map((b, j) => {
          const gap = 8 * px;
          const tick = 4 * px;
          const label = String(g.value);
          if (g.axis === "width") {
            const y = b.y - gap;
            return (
              <Group key={`${i}-${j}`} listening={false}>
                <Line points={[b.x, y, b.x + b.width, y]} stroke={GUIDE} strokeWidth={px} />
                <Line points={[b.x, y - tick, b.x, y + tick]} stroke={GUIDE} strokeWidth={px} />
                <Line points={[b.x + b.width, y - tick, b.x + b.width, y + tick]} stroke={GUIDE} strokeWidth={px} />
                <Text text={label} x={b.x} y={y - 16 * px} width={b.width} align="center" fontSize={11 * px} fill={GUIDE} fontStyle="bold" />
              </Group>
            );
          }
          const x = b.x - gap;
          return (
            <Group key={`${i}-${j}`} listening={false}>
              <Line points={[x, b.y, x, b.y + b.height]} stroke={GUIDE} strokeWidth={px} />
              <Line points={[x - tick, b.y, x + tick, b.y]} stroke={GUIDE} strokeWidth={px} />
              <Line points={[x - tick, b.y + b.height, x + tick, b.y + b.height]} stroke={GUIDE} strokeWidth={px} />
              <Text text={label} x={x - 40 * px} y={b.y + b.height / 2 - 6 * px} width={36 * px} align="right" fontSize={11 * px} fill={GUIDE} fontStyle="bold" />
            </Group>
          );
        });
      })}
    </>
  );
}
