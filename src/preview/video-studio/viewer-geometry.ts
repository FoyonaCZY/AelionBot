// Where a clip's picture sits on the canvas, and how a drag in the viewer changes its transform. Canvas pixels with
// y running down, as text boxes and the project's width and height are given. The transform follows the renderer
// (packages/aelion-sdk/renderer-worker/src/ir-renderer.ts): the anchor, a point of the clip's content in 0..1, is
// placed at positionPx; the content is scaled (times its fit) and turned clockwise by rotationDeg about it.
import type {
  VideoAssetInfo,
  VideoClipStyle,
  VideoClipSummary,
  VideoTextBox,
} from '../../../shared/types/video-studio-types';
import { valueAt } from './keyframes';

export interface Vec2 {
  x: number;
  y: number;
}

/** A clip's visible box on the canvas. */
export interface ClipFrame {
  /** Centre of the visible box. */
  readonly cx: number;
  readonly cy: number;
  /** Size of the visible box (always positive). */
  readonly width: number;
  readonly height: number;
  readonly rotationDeg: number;
  /** Where the anchor sits: the point scaling and turning keep still. */
  readonly pivot: Vec2;
  /** What the frame was computed from, for the gestures. */
  readonly transform: ClipTransform;
}

/** The transform as numbers, with keyframes evaluated at the time asked for. */
export interface ClipTransform {
  readonly position: Vec2;
  readonly anchor: Vec2;
  readonly scale: Vec2;
  readonly rotationDeg: number;
  /** The content's size at scale 1 (its fit on the canvas), in canvas pixels. */
  readonly contentSize: Vec2;
  /** The visible part of the content, in 0..1 of it: the crop of a picture, the box of a text or a shape. */
  readonly visible: { u0: number; v0: number; u1: number; v1: number };
}

export interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Stored positions, anchors and crops run downwards from the top-left like text and shape boxes (the renderer turns
 * them over for its shaders in ir-renderer.ts computeVisualParameters). The viewer works in y-down canvas pixels; were
 * the stored convention ever y-up, this is the one switch.
 */
const RENDERER_Y_UP = false;

/** A stored position as y-down canvas pixels. */
function fromStoredPosition(position: Vec2, canvas: CanvasSize): Vec2 {
  return RENDERER_Y_UP ? { x: position.x, y: canvas.height - position.y } : position;
}
/** A y-down canvas position as the project stores it. */
export function toStoredPosition(position: Vec2, canvas: CanvasSize): Vec2 {
  return fromStoredPosition(position, canvas);
}
function fromStoredAnchor(anchor: Vec2): Vec2 {
  return RENDERER_Y_UP ? { x: anchor.x, y: 1 - anchor.y } : anchor;
}
/** The stored crop field that trims the picture's top or bottom edge on screen. */
export function storedCropSide(side: 'top' | 'bottom'): 'top' | 'bottom' {
  return RENDERER_Y_UP ? (side === 'top' ? 'bottom' : 'top') : side;
}
/** A y-down anchor (0..1 of the content) as the project stores it. */
export function toStoredAnchor(anchor: Vec2): Vec2 {
  return fromStoredAnchor(anchor);
}

const VISUAL_KINDS = new Set<VideoClipSummary['kind']>(['video', 'image', 'text', 'caption', 'shape', 'generator']);

/** Whether a clip has a picture of its own that the viewer can frame. */
export function framesInViewer(clip: Pick<VideoClipSummary, 'kind' | 'layer'>): boolean {
  if (clip.layer) return clip.layer.layer !== 'adjustment';
  return VISUAL_KINDS.has(clip.kind);
}

/** How a source of `source` size fits the canvas: the renderer's computeFitScale. */
export function fitScale(source: Vec2, canvas: CanvasSize, fit: VideoClipStyle['fit']): Vec2 {
  const sw = Math.max(1, source.x),
    sh = Math.max(1, source.y),
    cw = Math.max(1, canvas.width),
    ch = Math.max(1, canvas.height);
  if (fit === 'none') return { x: sw / cw, y: sh / ch };
  if (fit === 'fill') return { x: 1, y: 1 };
  const sourceAspect = sw / sh,
    destAspect = cw / ch;
  if (fit === 'cover')
    return sourceAspect > destAspect ? { x: sourceAspect / destAspect, y: 1 } : { x: 1, y: destAspect / sourceAspect };
  return sourceAspect > destAspect ? { x: 1, y: destAspect / sourceAspect } : { x: sourceAspect / destAspect, y: 1 };
}

const asVec = (value: unknown, fallback: Vec2): Vec2 =>
  value && typeof value === 'object' && typeof (value as Vec2).x === 'number' && typeof (value as Vec2).y === 'number'
    ? { x: (value as Vec2).x, y: (value as Vec2).y }
    : fallback;

/** Text and shapes are drawn in a canvas-sized layer; this is the part of it they cover. */
function layerBox(clip: VideoClipSummary): VideoTextBox | undefined {
  if (clip.kind === 'text' || clip.kind === 'caption') return clip.textBox;
  if (clip.layer && (clip.layer.layer === 'rectangle' || clip.layer.layer === 'ellipse')) return clip.layer.box;
  return undefined;
}

/** The clip's transform at `itemUs` (time from the clip's start), keyframes included. */
export function clipTransform(
  clip: VideoClipSummary,
  asset: Pick<VideoAssetInfo, 'width' | 'height'> | undefined,
  canvas: CanvasSize,
  itemUs: number,
): ClipTransform {
  const style = clip.style ?? {};
  const keyframes = clip.keyframes ?? {};
  const center = { x: canvas.width / 2, y: canvas.height / 2 };
  const position = fromStoredPosition(
    asVec(valueAt(keyframes.position, itemUs, style.positionPx ?? center), center),
    canvas,
  );
  const anchor = fromStoredAnchor(
    asVec(valueAt(keyframes.anchor, itemUs, style.anchor ?? { x: 0.5, y: 0.5 }), { x: 0.5, y: 0.5 }),
  );
  const scale = asVec(valueAt(keyframes.scale, itemUs, style.scale ?? { x: 1, y: 1 }), { x: 1, y: 1 });
  const rotation = valueAt(keyframes.rotation, itemUs, style.rotationDeg ?? 0);
  const box = layerBox(clip);
  const media = clip.kind === 'video' || clip.kind === 'image';
  const fit = media
    ? fitScale(
        { x: asset?.width || canvas.width, y: asset?.height || canvas.height },
        canvas,
        style.fit ?? (clip.kind === 'text' || clip.kind === 'caption' ? 'none' : 'contain'),
      )
    : { x: 1, y: 1 };
  const crop = style.crop ?? {};
  const visible = box
    ? {
        u0: box.x / canvas.width,
        v0: box.y / canvas.height,
        u1: (box.x + box.width) / canvas.width,
        v1: (box.y + box.height) / canvas.height,
      }
    : media
      ? RENDERER_Y_UP
        ? { u0: crop.left ?? 0, v0: crop.bottom ?? 0, u1: 1 - (crop.right ?? 0), v1: 1 - (crop.top ?? 0) }
        : { u0: crop.left ?? 0, v0: crop.top ?? 0, u1: 1 - (crop.right ?? 0), v1: 1 - (crop.bottom ?? 0) }
      : { u0: 0, v0: 0, u1: 1, v1: 1 };
  return {
    position,
    anchor,
    scale,
    rotationDeg: typeof rotation === 'number' ? rotation : 0,
    contentSize: { x: fit.x * canvas.width, y: fit.y * canvas.height },
    visible,
  };
}

export function rotate(vector: Vec2, degrees: number): Vec2 {
  const rad = (degrees * Math.PI) / 180,
    c = Math.cos(rad),
    s = Math.sin(rad);
  return { x: vector.x * c - vector.y * s, y: vector.x * s + vector.y * c };
}

/** The visible box a transform gives. */
export function frameOf(transform: ClipTransform): ClipFrame {
  const { position, anchor, scale, rotationDeg, contentSize, visible } = transform;
  const sx = scale.x * contentSize.x,
    sy = scale.y * contentSize.y;
  const offset = {
    x: ((visible.u0 + visible.u1) / 2 - anchor.x) * sx,
    y: ((visible.v0 + visible.v1) / 2 - anchor.y) * sy,
  };
  const turned = rotate(offset, rotationDeg);
  return {
    cx: position.x + turned.x,
    cy: position.y + turned.y,
    width: Math.abs((visible.u1 - visible.u0) * sx),
    height: Math.abs((visible.v1 - visible.v0) * sy),
    rotationDeg,
    pivot: position,
    transform,
  };
}

/** Whether a canvas point falls inside a frame's (turned) box. */
export function frameContains(frame: ClipFrame, point: Vec2): boolean {
  const local = rotate({ x: point.x - frame.cx, y: point.y - frame.cy }, -frame.rotationDeg);
  return Math.abs(local.x) <= frame.width / 2 && Math.abs(local.y) <= frame.height / 2;
}

/**
 * The same picture with its anchor moved to the centre of what is visible, so scaling and turning happen about the
 * middle of the text or the cropped picture instead of somewhere off to the side. Nothing on screen moves.
 */
export function centredAnchor(transform: ClipTransform): { anchor: Vec2; position: Vec2 } {
  const { anchor, position, scale, contentSize, visible, rotationDeg } = transform;
  const next = { x: (visible.u0 + visible.u1) / 2, y: (visible.v0 + visible.v1) / 2 };
  const shift = rotate(
    { x: (next.x - anchor.x) * scale.x * contentSize.x, y: (next.y - anchor.y) * scale.y * contentSize.y },
    rotationDeg,
  );
  return { anchor: next, position: { x: position.x + shift.x, y: position.y + shift.y } };
}

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

const HANDLE_SIGNS: Record<Handle, Vec2> = {
  nw: { x: -1, y: -1 },
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
};

/**
 * The scale a handle dragged to `pointer` asks for, about the pivot. Corners scale both ways (`keepRatio` keeps the
 * proportions); the side handles scale one way only.
 */
export function scaleFromHandle(
  frame: ClipFrame,
  handle: Handle,
  start: Vec2,
  pointer: Vec2,
  keepRatio: boolean,
): Vec2 {
  const { scale } = frame.transform;
  const toLocal = (point: Vec2) =>
    rotate({ x: point.x - frame.pivot.x, y: point.y - frame.pivot.y }, -frame.rotationDeg);
  const from = toLocal(start),
    to = toLocal(pointer);
  const ratio = (a: number, b: number) => (Math.abs(a) < 1e-3 ? 1 : b / a);
  const sign = HANDLE_SIGNS[handle];
  const corner = sign.x !== 0 && sign.y !== 0;
  let kx = sign.x ? ratio(from.x, to.x) : 1,
    ky = sign.y ? ratio(from.y, to.y) : 1;
  if (corner && keepRatio) {
    const length = from.x * from.x + from.y * from.y;
    const k = length < 1e-3 ? 1 : (from.x * to.x + from.y * to.y) / length;
    kx = ky = k;
  } else if (!corner && keepRatio) {
    if (sign.x) ky = kx;
    else kx = ky;
  }
  // Never through zero: a picture dragged past its pivot stops small instead of flipping.
  const limit = (value: number) => Math.max(0.01, value);
  return {
    x: Math.sign(scale.x || 1) * limit(Math.abs(scale.x) * kx),
    y: Math.sign(scale.y || 1) * limit(Math.abs(scale.y) * ky),
  };
}

/** The rotation a turn of the handle from `start` to `pointer` about the pivot asks for; `snap` holds it to 15°. */
export function rotationFromDrag(frame: ClipFrame, start: Vec2, pointer: Vec2, snap: boolean): number {
  const angle = (point: Vec2) => (Math.atan2(point.y - frame.pivot.y, point.x - frame.pivot.x) * 180) / Math.PI;
  let next = frame.transform.rotationDeg + angle(pointer) - angle(start);
  next = ((((next + 180) % 360) + 360) % 360) - 180;
  if (snap) next = Math.round(next / 15) * 15;
  return Math.round(next * 10) / 10;
}

/** Holds a moved centre to the canvas's middle lines and edges when it comes within `reach` canvas pixels. */
export function snapToCanvas(
  frame: ClipFrame,
  delta: Vec2,
  canvas: CanvasSize,
  reach: number,
): { delta: Vec2; guides: { x?: number; y?: number } } {
  const cx = frame.cx + delta.x,
    cy = frame.cy + delta.y;
  const guides: { x?: number; y?: number } = {};
  const out = { ...delta };
  const xs: Array<[number, number]> = [
    [canvas.width / 2, cx],
    [0, cx - frame.width / 2],
    [canvas.width, cx + frame.width / 2],
  ];
  const ys: Array<[number, number]> = [
    [canvas.height / 2, cy],
    [0, cy - frame.height / 2],
    [canvas.height, cy + frame.height / 2],
  ];
  if (frame.rotationDeg % 180 === 0) {
    for (const [line, at] of xs)
      if (Math.abs(line - at) <= reach) {
        out.x += line - at;
        guides.x = line;
        break;
      }
    for (const [line, at] of ys)
      if (Math.abs(line - at) <= reach) {
        out.y += line - at;
        guides.y = line;
        break;
      }
  }
  return { delta: out, guides };
}
