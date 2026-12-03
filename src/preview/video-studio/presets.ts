// Ready-made things to add from the resources panel: text styles, layers, and what dragging any of them carries.
import type {
  VideoAnimationPreset,
  VideoEditOperation,
  VideoEffectPreset,
  VideoLayerKind,
  VideoLoopAnimationPreset,
  VideoTextBox,
  VideoTextStyle,
  VideoTransitionPreset,
} from '../../../shared/types/video-studio-types';

export interface TextPreset {
  readonly id: string;
  readonly label: string;
  readonly role: 'text' | 'caption';
  /** Sample shown on the tile; zh-CN i18n key. */
  readonly sample: string;
  readonly box: (width: number, height: number) => VideoTextBox;
  readonly style: (width: number, height: number) => VideoTextStyle;
}

const box = (x: number, y: number, w: number, h: number) => (width: number, height: number) => ({
  x: Math.round(width * x),
  y: Math.round(height * y),
  width: Math.round(width * w),
  height: Math.round(height * h),
});

export const TEXT_PRESETS: readonly TextPreset[] = [
  {
    id: 'title',
    label: '标题',
    role: 'text',
    sample: '标题文字',
    box: box(0.1, 0.36, 0.8, 0.22),
    style: (_w, h) => ({ fontSizePx: Math.round(h * 0.085), fontWeight: 800, fill: '#ffffff', align: 'center' }),
  },
  {
    id: 'subtitle',
    label: '副标题',
    role: 'text',
    sample: '副标题文字',
    box: box(0.15, 0.56, 0.7, 0.12),
    style: (_w, h) => ({ fontSizePx: Math.round(h * 0.045), fontWeight: 500, fill: '#f2f2f2', align: 'center' }),
  },
  {
    id: 'outline',
    label: '描边大字',
    role: 'text',
    sample: '描边大字',
    box: box(0.08, 0.34, 0.84, 0.26),
    style: (_w, h) => ({
      fontSizePx: Math.round(h * 0.1),
      fontWeight: 900,
      fill: '#ffe14d',
      stroke: '#111111',
      strokeWidthPx: Math.max(4, Math.round(h * 0.008)),
      align: 'center',
    }),
  },
  {
    id: 'label',
    label: '标签',
    role: 'text',
    sample: '标签',
    box: box(0.06, 0.08, 0.4, 0.1),
    style: (_w, h) => ({
      fontSizePx: Math.round(h * 0.04),
      fontWeight: 700,
      fill: '#ffffff',
      align: 'start',
      backgroundFill: '#2f80ed',
      backgroundOpacity: 1,
      backgroundPaddingPx: Math.round(h * 0.014),
      backgroundRadiusPx: Math.round(h * 0.012),
    }),
  },
  {
    id: 'lower-third',
    label: '人名条',
    role: 'text',
    sample: '人名 · 职位',
    box: box(0.06, 0.72, 0.5, 0.1),
    style: (_w, h) => ({
      fontSizePx: Math.round(h * 0.042),
      fontWeight: 600,
      fill: '#ffffff',
      align: 'start',
      backgroundFill: '#000000',
      backgroundOpacity: 0.6,
      backgroundPaddingPx: Math.round(h * 0.016),
      backgroundRadiusPx: Math.round(h * 0.008),
    }),
  },
  {
    id: 'caption',
    label: '字幕',
    role: 'caption',
    sample: '在此输入字幕内容',
    box: box(0.08, 0.78, 0.84, 0.14),
    style: (_w, h) => ({
      fontSizePx: Math.round(h * 0.044),
      fontWeight: 600,
      fill: '#ffffff',
      align: 'center',
      backgroundFill: '#000000',
      backgroundOpacity: 0.55,
      backgroundPaddingPx: 12,
      backgroundRadiusPx: 8,
    }),
  },
];

/** The operation that adds a text preset at `startUs`. `text` is the already translated sample. */
export function addTextOperation(
  preset: TextPreset,
  text: string,
  canvas: { width: number; height: number },
  startUs: number,
  trackId?: string,
): VideoEditOperation {
  return {
    op: 'add_text',
    role: preset.role,
    text,
    startUs: Math.max(0, Math.round(startUs)),
    durationUs: 3_000_000,
    box: preset.box(canvas.width, canvas.height),
    style: preset.style(canvas.width, canvas.height),
    ...(trackId ? { trackId } : {}),
  };
}

/** The operation that adds a layer at `startUs`. */
export function addLayerOperation(
  layer: VideoLayerKind,
  canvas: { width: number; height: number },
  startUs: number,
  trackId?: string,
): VideoEditOperation {
  const { width, height } = canvas;
  const shape = layer === 'rectangle' || layer === 'ellipse';
  const side = Math.round(Math.min(width, height) * 0.4);
  return {
    op: 'add_layer',
    layer,
    startUs: Math.max(0, Math.round(startUs)),
    durationUs: 5_000_000,
    ...(trackId ? { trackId } : {}),
    ...(layer === 'solid' ? { color: '#1f2a44' } : {}),
    ...(layer === 'gradient' ? { colors: ['#4f6df5', '#c86dd7'], angleDeg: 135 } : {}),
    ...(shape
      ? {
          color: '#ffffff',
          box: { x: Math.round((width - side) / 2), y: Math.round((height - side) / 2), width: side, height: side },
          ...(layer === 'rectangle' ? { cornerRadiusPx: Math.round(side * 0.08) } : {}),
        }
      : {}),
  };
}

/** What a drag from the resources panel carries. */
export type StudioDragPayload =
  | { kind: 'asset'; assetId: string }
  | { kind: 'text'; presetId: string }
  | { kind: 'layer'; layer: VideoLayerKind }
  | { kind: 'effect'; preset: VideoEffectPreset }
  | { kind: 'transition'; preset: VideoTransitionPreset }
  | { kind: 'animation'; slot: 'in' | 'out'; preset: VideoAnimationPreset }
  | { kind: 'loop'; preset: VideoLoopAnimationPreset };

/** Placed on a lane (a new clip) or on a clip, or on a cut. */
export function dropTarget(payload: StudioDragPayload): 'lane' | 'clip' | 'cut' {
  if (payload.kind === 'effect' || payload.kind === 'animation' || payload.kind === 'loop') return 'clip';
  if (payload.kind === 'transition') return 'cut';
  return 'lane';
}

const DRAG_TYPE = 'application/x-aelion-video-studio';
let dragging: StudioDragPayload | null = null;

/** Starts a drag of a resource: the payload stays here, the data transfer only says it is ours. */
export function beginResourceDrag(event: React.DragEvent, payload: StudioDragPayload) {
  dragging = payload;
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData(DRAG_TYPE, payload.kind);
}

export function endResourceDrag() {
  dragging = null;
}

/** The resource being dragged over `event`, if the drag is one of ours. */
export function resourceDragOf(event: React.DragEvent): StudioDragPayload | null {
  return event.dataTransfer.types.includes(DRAG_TYPE) ? dragging : null;
}

/** Whether a drag carries files from the system. */
export const carriesFiles = (event: React.DragEvent) => event.dataTransfer.types.includes('Files');
