// What Video Studio offers: every effect, transition, animation and layer with its label, category and parameters.
// The studio UI lists these, the Bot tool describes them, and electron/core/video/video-presets.ts implements them;
// parameter ids are the shader uniforms (u_parameter_<id>). Labels are zh-CN i18n keys (shared/i18n/locales).
// A `px` parameter of a newer effect means pixels of a frame whose short side is 1080; the shaders scale it to the
// render size, so it looks the same in preview and export.
import type {
  VideoAnimationPreset,
  VideoEffectPreset,
  VideoLayerKind,
  VideoLoopAnimationPreset,
  VideoTransitionPreset,
} from '../types/video-studio-types';

export interface VideoEffectParamSpec {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
  /** Set by the studio itself (e.g. the canvas size); not shown or chosen. */
  hidden?: boolean;
  /** 0/1 switch rather than a slider. */
  toggle?: boolean;
}

export type VideoEffectCategory = 'look' | 'color' | 'blur' | 'stylize' | 'key';

export interface VideoEffectSpec {
  id: VideoEffectPreset;
  label: string;
  category: VideoEffectCategory;
  params: readonly VideoEffectParamSpec[];
  /** Parameters shown together as one colour picker, as [r, g, b] (0..255). */
  colorParams?: readonly [string, string, string];
}

const p = (
  id: string,
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  extra: Partial<VideoEffectParamSpec> = {},
): VideoEffectParamSpec => ({ id, label, min, max, step, default: value, ...extra });

const strength = p('intensity', '强度', 0, 1, 0.01, 1);

export const VIDEO_EFFECT_CATEGORIES: ReadonlyArray<{ id: VideoEffectCategory; label: string }> = [
  { id: 'look', label: '滤镜' },
  { id: 'color', label: '调色' },
  { id: 'blur', label: '模糊与锐化' },
  { id: 'stylize', label: '风格化' },
  { id: 'key', label: '抠像' },
];

export const VIDEO_EFFECTS: readonly VideoEffectSpec[] = [
  {
    id: 'warm-film',
    label: '暖色胶片',
    category: 'look',
    params: [
      p('warmth', '暖度', -0.5, 0.5, 0.01, 0.16),
      p('lift', '提亮暗部', 0, 0.2, 0.005, 0.04),
      p('contrast', '对比度', 0.5, 1.5, 0.01, 1.08),
    ],
  },
  {
    id: 'cinematic',
    label: '电影感',
    category: 'look',
    params: [
      p('temperature', '色温', -0.5, 0.5, 0.01, -0.08),
      p('contrast', '对比度', 0.5, 2, 0.01, 1.18),
      p('saturation', '饱和度', 0, 2, 0.01, 0.88),
      p('lift', '提亮暗部', 0, 0.2, 0.005, 0.03),
    ],
  },
  { id: 'teal-orange', label: '青橙', category: 'look', params: [strength] },
  { id: 'bleach-bypass', label: '银残留', category: 'look', params: [strength] },
  { id: 'vintage', label: '复古', category: 'look', params: [strength] },
  { id: 'cool', label: '冷调', category: 'look', params: [strength] },
  { id: 'noir', label: '黑色电影', category: 'look', params: [strength] },
  { id: 'faded', label: '褪色', category: 'look', params: [strength] },
  {
    id: 'soft-glow',
    label: '柔光',
    category: 'look',
    params: [
      p('threshold', '高光阈值', 0, 1, 0.01, 0.65),
      p('radiusPx', '半径', 1, 64, 1, 14, { unit: 'px' }),
      p('intensity', '强度', 0, 2, 0.01, 0.45),
    ],
  },
  { id: 'grayscale', label: '黑白', category: 'look', params: [p('value', '强度', 0, 100, 1, 100, { unit: '%' })] },
  { id: 'sepia', label: '怀旧', category: 'look', params: [p('value', '强度', 0, 100, 1, 100, { unit: '%' })] },
  { id: 'invert', label: '反相', category: 'look', params: [p('value', '强度', 0, 100, 1, 100, { unit: '%' })] },
  {
    id: 'color-adjust',
    label: '基础调色',
    category: 'color',
    params: [
      p('exposure', '曝光', -3, 3, 0.05, 0, { unit: 'EV' }),
      p('contrast', '对比度', -100, 100, 1, 0),
      p('highlights', '高光', -100, 100, 1, 0),
      p('shadows', '阴影', -100, 100, 1, 0),
      p('temperature', '色温', -100, 100, 1, 0),
      p('tint', '色调', -100, 100, 1, 0),
      p('saturation', '饱和度', -100, 100, 1, 0),
      p('vibrance', '自然饱和度', -100, 100, 1, 0),
    ],
  },
  {
    id: 'color-balance',
    label: '色彩平衡',
    category: 'color',
    params: [
      p('shadowsHue', '阴影色相', 0, 360, 1, 210, { unit: '°' }),
      p('shadowsAmount', '阴影强度', 0, 100, 1, 0),
      p('midtonesHue', '中间调色相', 0, 360, 1, 30, { unit: '°' }),
      p('midtonesAmount', '中间调强度', 0, 100, 1, 0),
      p('highlightsHue', '高光色相', 0, 360, 1, 40, { unit: '°' }),
      p('highlightsAmount', '高光强度', 0, 100, 1, 0),
    ],
  },
  { id: 'brightness', label: '亮度', category: 'color', params: [p('value', '亮度', 0, 300, 1, 115, { unit: '%' })] },
  { id: 'contrast', label: '对比度', category: 'color', params: [p('value', '对比度', 0, 300, 1, 120, { unit: '%' })] },
  { id: 'saturate', label: '饱和度', category: 'color', params: [p('value', '饱和度', 0, 300, 1, 130, { unit: '%' })] },
  {
    id: 'hue-rotate',
    label: '色相旋转',
    category: 'color',
    params: [p('value', '角度', -180, 180, 1, 30, { unit: '°' })],
  },
  {
    id: 'blur',
    label: '高斯模糊',
    category: 'blur',
    params: [
      p('value', '半径', 0, 64, 0.5, 8, { unit: 'px' }),
      p('width', '宽', 1, 8192, 1, 1920, { hidden: true }),
      p('height', '高', 1, 8192, 1, 1080, { hidden: true }),
    ],
  },
  {
    id: 'directional-blur',
    label: '方向模糊',
    category: 'blur',
    params: [p('amount', '距离', 0, 100, 1, 20, { unit: 'px' }), p('angle', '角度', -180, 180, 1, 0, { unit: '°' })],
  },
  {
    id: 'zoom-blur',
    label: '径向模糊',
    category: 'blur',
    params: [
      p('amount', '强度', 0, 100, 1, 30),
      p('centerX', '中心 X', 0, 1, 0.01, 0.5),
      p('centerY', '中心 Y', 0, 1, 0.01, 0.5),
    ],
  },
  {
    id: 'sharpen',
    label: '锐化',
    category: 'blur',
    params: [p('amount', '强度', 0, 200, 1, 50), p('radius', '半径', 0.5, 5, 0.1, 1, { unit: 'px' })],
  },
  {
    id: 'vignette',
    label: '暗角',
    category: 'stylize',
    params: [
      p('amount', '强度', -100, 100, 1, 50),
      p('size', '大小', 0, 100, 1, 50),
      p('softness', '羽化', 0, 100, 1, 50),
    ],
  },
  {
    id: 'grain',
    label: '颗粒',
    category: 'stylize',
    params: [
      p('amount', '强度', 0, 100, 1, 25),
      p('size', '大小', 1, 8, 0.1, 1.5, { unit: 'px' }),
      p('seed', '随机种子', 0, 1000, 1, 0),
    ],
  },
  {
    id: 'pixelate',
    label: '马赛克',
    category: 'stylize',
    params: [p('size', '格子大小', 2, 200, 1, 16, { unit: 'px' })],
  },
  {
    id: 'rgb-split',
    label: '色差',
    category: 'stylize',
    params: [p('amount', '距离', 0, 50, 0.5, 6, { unit: 'px' }), p('angle', '角度', -180, 180, 1, 0, { unit: '°' })],
  },
  { id: 'posterize', label: '色调分离', category: 'stylize', params: [p('levels', '色阶', 2, 32, 1, 6)] },
  {
    id: 'flip',
    label: '翻转',
    category: 'stylize',
    params: [
      p('horizontal', '水平翻转', 0, 1, 1, 1, { toggle: true }),
      p('vertical', '垂直翻转', 0, 1, 1, 0, { toggle: true }),
    ],
  },
  {
    id: 'chroma-key',
    label: '色度抠像',
    category: 'key',
    colorParams: ['keyR', 'keyG', 'keyB'],
    params: [
      p('keyR', '红', 0, 255, 1, 0),
      p('keyG', '绿', 0, 255, 1, 255),
      p('keyB', '蓝', 0, 255, 1, 0),
      p('similarity', '相似度', 0, 100, 1, 40),
      p('smoothness', '边缘柔和', 0, 100, 1, 10),
      p('spill', '去溢色', 0, 100, 1, 30),
    ],
  },
  {
    id: 'luma-key',
    label: '亮度抠像',
    category: 'key',
    params: [
      p('threshold', '阈值', 0, 100, 1, 20),
      p('softness', '边缘柔和', 0, 100, 1, 10),
      p('invert', '抠掉亮部', 0, 1, 1, 0, { toggle: true }),
    ],
  },
];

export type VideoTransitionCategory = 'basic' | 'slide' | 'wipe' | 'motion' | 'stylized';

export interface VideoTransitionSpec {
  id: VideoTransitionPreset;
  label: string;
  category: VideoTransitionCategory;
  defaultDurationUs: number;
}

export const VIDEO_TRANSITION_CATEGORIES: ReadonlyArray<{ id: VideoTransitionCategory; label: string }> = [
  { id: 'basic', label: '基础' },
  { id: 'slide', label: '滑动' },
  { id: 'wipe', label: '擦除' },
  { id: 'motion', label: '运镜' },
  { id: 'stylized', label: '特效' },
];

export const VIDEO_TRANSITIONS: readonly VideoTransitionSpec[] = [
  { id: 'cross-dissolve', label: '叠化', category: 'basic', defaultDurationUs: 500_000 },
  { id: 'fade-black', label: '黑场过渡', category: 'basic', defaultDurationUs: 600_000 },
  { id: 'fade-white', label: '白场过渡', category: 'basic', defaultDurationUs: 600_000 },
  { id: 'blur-dissolve', label: '模糊叠化', category: 'basic', defaultDurationUs: 600_000 },
  { id: 'slide-left', label: '向左滑入', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'slide-right', label: '向右滑入', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'slide-up', label: '向上滑入', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'slide-down', label: '向下滑入', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'push-left', label: '向左推', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'push-right', label: '向右推', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'push-up', label: '向上推', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'push-down', label: '向下推', category: 'slide', defaultDurationUs: 500_000 },
  { id: 'wipe-left', label: '向左擦除', category: 'wipe', defaultDurationUs: 500_000 },
  { id: 'wipe-right', label: '向右擦除', category: 'wipe', defaultDurationUs: 500_000 },
  { id: 'wipe-up', label: '向上擦除', category: 'wipe', defaultDurationUs: 500_000 },
  { id: 'wipe-down', label: '向下擦除', category: 'wipe', defaultDurationUs: 500_000 },
  { id: 'iris', label: '圆形展开', category: 'wipe', defaultDurationUs: 600_000 },
  { id: 'clock-wipe', label: '时钟擦除', category: 'wipe', defaultDurationUs: 700_000 },
  { id: 'zoom-in', label: '放大', category: 'motion', defaultDurationUs: 500_000 },
  { id: 'zoom-out', label: '缩小', category: 'motion', defaultDurationUs: 500_000 },
  { id: 'spin', label: '旋转', category: 'motion', defaultDurationUs: 600_000 },
  { id: 'pixelate', label: '像素化', category: 'stylized', defaultDurationUs: 600_000 },
  { id: 'glitch', label: '故障', category: 'stylized', defaultDurationUs: 400_000 },
];

export const VIDEO_ANIMATIONS: ReadonlyArray<{ id: VideoAnimationPreset; label: string; defaultDurationUs: number }> = [
  { id: 'fade', label: '渐显', defaultDurationUs: 500_000 },
  { id: 'slide-up', label: '向上滑动', defaultDurationUs: 500_000 },
  { id: 'slide-down', label: '向下滑动', defaultDurationUs: 500_000 },
  { id: 'slide-left', label: '向左滑动', defaultDurationUs: 500_000 },
  { id: 'slide-right', label: '向右滑动', defaultDurationUs: 500_000 },
  { id: 'zoom-in', label: '放大', defaultDurationUs: 500_000 },
  { id: 'zoom-out', label: '缩小', defaultDurationUs: 500_000 },
  { id: 'pop', label: '弹出', defaultDurationUs: 400_000 },
  { id: 'spin', label: '旋转', defaultDurationUs: 600_000 },
  { id: 'drop', label: '下落', defaultDurationUs: 500_000 },
  { id: 'rise', label: '升起', defaultDurationUs: 500_000 },
];

export const VIDEO_LOOP_ANIMATIONS: ReadonlyArray<{
  id: VideoLoopAnimationPreset;
  label: string;
  defaultPeriodUs: number;
}> = [
  { id: 'breathe', label: '呼吸', defaultPeriodUs: 2_000_000 },
  { id: 'pulse', label: '脉冲', defaultPeriodUs: 800_000 },
  { id: 'shake', label: '抖动', defaultPeriodUs: 300_000 },
  { id: 'float', label: '漂浮', defaultPeriodUs: 3_000_000 },
  { id: 'spin', label: '旋转', defaultPeriodUs: 4_000_000 },
];

export const VIDEO_LAYERS: ReadonlyArray<{ id: VideoLayerKind; label: string }> = [
  { id: 'solid', label: '纯色' },
  { id: 'gradient', label: '渐变' },
  { id: 'rectangle', label: '矩形' },
  { id: 'ellipse', label: '椭圆' },
  { id: 'adjustment', label: '调整图层' },
];

export function videoEffectSpec(id: VideoEffectPreset): VideoEffectSpec | undefined {
  return VIDEO_EFFECTS.find((effect) => effect.id === id);
}

export function videoTransitionSpec(id: VideoTransitionPreset): VideoTransitionSpec | undefined {
  return VIDEO_TRANSITIONS.find((transition) => transition.id === id);
}

/** Every parameter of an effect at its default, merged with the given values (clamped to each range). */
export function videoEffectParams(id: VideoEffectPreset, values: Record<string, number> = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const param of videoEffectSpec(id)?.params ?? []) {
    const value = values[param.id];
    out[param.id] =
      typeof value === 'number' && Number.isFinite(value)
        ? Math.min(param.max, Math.max(param.min, value))
        : param.default;
  }
  return out;
}
