import type Konva from "konva";
import { useMemo, useState } from "react";
import { Arrow, Circle, Ellipse, Group, Image as KImage, Label, Line, Rect, Tag, Text } from "react-konva";
import type { PixelateShape, Shape } from "../types";
import { contrastText, translateShape } from "./geometry";
import { pixelateRegion } from "./pixelate";

export const TEXT_FONT = "Segoe UI";
export const TEXT_WEIGHT = "600";
export const TEXT_LINE_HEIGHT = 1.25;

export function textPadding(fontSize: number, hasBg: boolean): number {
  return Math.round(fontSize * (hasBg ? 0.3 : 0.15));
}

const SHADOW = { shadowColor: "black", shadowBlur: 4, shadowOpacity: 0.35, shadowOffsetX: 1, shadowOffsetY: 1 };

interface Props {
  shape: Shape;
  image: HTMLImageElement;
  interactive: boolean;
  hidden: boolean;
  zoom: number;
  onSelect(id: string): void;
  onChange(next: Shape): void;
  onEditText(id: string): void;
  /** Snaps a box being dragged to its neighbours; returns where it should be, in image pixels. */
  onSnapDrag?(id: string, box: { x: number; y: number; width: number; height: number }): { x: number; y: number };
}

type KEvent = Konva.KonvaEventObject<Event>;

export function ShapeNode({ shape: s, image, interactive, hidden, zoom, onSelect, onChange, onEditText, onSnapDrag }: Props) {
  /** Box shapes snap while dragged. Ellipses are positioned by their centre, the others by their corner. */
  const snapOnDrag = (e: KEvent, centred = false) => {
    if (!onSnapDrag || !("width" in s)) return;
    const node = e.target;
    const [ox, oy] = centred ? [s.width / 2, s.height / 2] : [0, 0];
    const to = onSnapDrag(s.id, { x: node.x() - ox, y: node.y() - oy, width: s.width, height: s.height });
    node.position({ x: to.x + ox, y: to.y + oy });
  };
  const common = {
    id: s.id,
    name: "shape",
    listening: interactive,
    draggable: interactive,
    visible: !hidden,
    onMouseDown: () => onSelect(s.id),
    onDragStart: () => onSelect(s.id),
  };

  const movedBy = (e: KEvent) => {
    const node = e.target;
    const dx = node.x();
    const dy = node.y();
    node.position({ x: 0, y: 0 });
    onChange(translateShape(s, dx, dy));
  };

  const boxTransformEnd = (e: KEvent) => {
    const node = e.target;
    const sx = node.scaleX();
    const sy = node.scaleY();
    node.scale({ x: 1, y: 1 });
    if (s.type === "rect" || s.type === "highlight" || s.type === "pixelate" || s.type === "redact") {
      onChange({
        ...s,
        x: node.x(),
        y: node.y(),
        width: Math.max(3, node.width() * sx),
        height: Math.max(3, node.height() * sy),
      });
    }
  };

  switch (s.type) {
    case "arrow": {
      const head = s.strokeWidth * 3 + 6;
      return (
        <Arrow
          {...common}
          {...SHADOW}
          points={s.points}
          stroke={s.stroke}
          fill={s.stroke}
          strokeWidth={s.strokeWidth}
          pointerLength={head}
          pointerWidth={head}
          lineCap="round"
          lineJoin="round"
          hitStrokeWidth={Math.max(s.strokeWidth, 14 / zoom)}
          onDragEnd={movedBy}
        />
      );
    }
    case "line":
    case "pen":
      return (
        <Line
          {...common}
          {...SHADOW}
          points={s.points}
          stroke={s.stroke}
          strokeWidth={s.strokeWidth}
          lineCap="round"
          lineJoin="round"
          tension={s.type === "pen" ? 0.3 : 0}
          hitStrokeWidth={Math.max(s.strokeWidth, 14 / zoom)}
          onDragEnd={movedBy}
        />
      );
    case "rect":
      return (
        <Rect
          {...common}
          {...SHADOW}
          x={s.x}
          y={s.y}
          width={s.width}
          height={s.height}
          stroke={s.stroke}
          strokeWidth={s.strokeWidth}
          cornerRadius={2}
          hitStrokeWidth={Math.max(s.strokeWidth, 14 / zoom)}
          fillEnabled={false}
          onDragMove={(e) => snapOnDrag(e)}
          onDragEnd={(e) => onChange({ ...s, x: e.target.x(), y: e.target.y() })}
          onTransformEnd={boxTransformEnd}
        />
      );
    case "ellipse":
      return (
        <Ellipse
          {...common}
          {...SHADOW}
          x={s.x + s.width / 2}
          y={s.y + s.height / 2}
          radiusX={s.width / 2}
          radiusY={s.height / 2}
          stroke={s.stroke}
          strokeWidth={s.strokeWidth}
          hitStrokeWidth={Math.max(s.strokeWidth, 14 / zoom)}
          fillEnabled={false}
          onDragMove={(e) => snapOnDrag(e, true)}
          onDragEnd={(e) => onChange({ ...s, x: e.target.x() - s.width / 2, y: e.target.y() - s.height / 2 })}
          onTransformEnd={(e) => {
            const node = e.target as Konva.Ellipse;
            const rx = Math.max(2, node.radiusX() * node.scaleX());
            const ry = Math.max(2, node.radiusY() * node.scaleY());
            node.scale({ x: 1, y: 1 });
            onChange({ ...s, x: node.x() - rx, y: node.y() - ry, width: rx * 2, height: ry * 2 });
          }}
        />
      );
    case "highlight":
      return (
        <Rect
          {...common}
          x={s.x}
          y={s.y}
          width={s.width}
          height={s.height}
          fill={s.fill}
          opacity={0.45}
          globalCompositeOperation="multiply"
          onDragMove={(e) => snapOnDrag(e)}
          onDragEnd={(e) => onChange({ ...s, x: e.target.x(), y: e.target.y() })}
          onTransformEnd={boxTransformEnd}
        />
      );
    case "redact":
      return (
        <Rect
          {...common}
          x={s.x}
          y={s.y}
          width={s.width}
          height={s.height}
          fill={s.fill}
          onDragMove={(e) => snapOnDrag(e)}
          onDragEnd={(e) => onChange({ ...s, x: e.target.x(), y: e.target.y() })}
          onTransformEnd={boxTransformEnd}
        />
      );
    case "pixelate":
      return (
        <PixelateNode
          shape={s}
          image={image}
          common={common}
          onSnap={(e) => snapOnDrag(e)}
          onChange={onChange}
          onTransformEnd={boxTransformEnd}
        />
      );
    case "text": {
      const hasBg = s.background !== null;
      return (
        <Label
          {...common}
          x={s.x}
          y={s.y}
          onDblClick={() => onEditText(s.id)}
          onDragEnd={(e) => onChange({ ...s, x: e.target.x(), y: e.target.y() })}
          onTransformEnd={(e) => {
            const node = e.target;
            const k = node.scaleY();
            node.scale({ x: 1, y: 1 });
            onChange({ ...s, x: node.x(), y: node.y(), fontSize: Math.max(8, Math.round(s.fontSize * k)) });
          }}
        >
          <Tag fill={s.background ?? undefined} cornerRadius={4} {...(hasBg ? SHADOW : {})} />
          <Text
            text={s.text || " "}
            fontSize={s.fontSize}
            fontFamily={TEXT_FONT}
            fontStyle={TEXT_WEIGHT}
            lineHeight={TEXT_LINE_HEIGHT}
            fill={s.fill}
            padding={textPadding(s.fontSize, hasBg)}
            {...(hasBg ? {} : SHADOW)}
          />
        </Label>
      );
    }
    case "step":
      return (
        <Group
          {...common}
          x={s.x}
          y={s.y}
          onDragEnd={(e) => onChange({ ...s, x: e.target.x(), y: e.target.y() })}
          onTransformEnd={(e) => {
            const node = e.target;
            const k = node.scaleX();
            node.scale({ x: 1, y: 1 });
            onChange({ ...s, x: node.x(), y: node.y(), radius: Math.max(6, Math.round(s.radius * k)) });
          }}
        >
          <Circle radius={s.radius} fill={s.fill} stroke="#ffffff" strokeWidth={Math.max(2, s.radius * 0.12)} {...SHADOW} />
          <Text
            text={String(s.n)}
            width={s.radius * 2}
            height={s.radius * 2}
            offsetX={s.radius}
            offsetY={s.radius}
            align="center"
            verticalAlign="middle"
            fontSize={s.radius * 1.05}
            fontFamily={TEXT_FONT}
            fontStyle="bold"
            fill={contrastText(s.fill)}
          />
        </Group>
      );
  }
}

interface PixelateProps {
  shape: PixelateShape;
  image: HTMLImageElement;
  common: Record<string, unknown>;
  onChange(next: Shape): void;
  onTransformEnd(e: KEvent): void;
  onSnap(e: KEvent): void;
}

/** Recomputes its blocks while dragging so the area under the box stays hidden. */
function PixelateNode({ shape: s, image, common, onChange, onTransformEnd, onSnap }: PixelateProps) {
  const [live, setLive] = useState<{ x: number; y: number } | null>(null);
  const x = live?.x ?? s.x;
  const y = live?.y ?? s.y;
  const canvas = useMemo(
    () => pixelateRegion(image, { x, y, width: s.width, height: s.height }, s.pixelSize),
    [image, x, y, s.width, s.height, s.pixelSize],
  );
  return (
    <KImage
      {...common}
      image={canvas}
      x={s.x}
      y={s.y}
      width={s.width}
      height={s.height}
      onDragMove={(e) => {
        onSnap(e);
        setLive({ x: e.target.x(), y: e.target.y() });
      }}
      onDragEnd={(e) => {
        setLive(null);
        onChange({ ...s, x: e.target.x(), y: e.target.y() });
      }}
      onTransformEnd={onTransformEnd}
    />
  );
}
