// Keyframes as the inspector and the viewer use them: read the value at the playhead, add or move one, and step
// between them. Times are item time (0 is the clip's first frame on the timeline).
import type { VideoKeyframe, VideoKeyframeEasing } from '../../../shared/types/video-studio-types';

export type KeyframeValue = VideoKeyframe['value'];

/** Two keyframes closer than this are the same one: half a frame at 60 fps. */
const KEYFRAME_TOLERANCE_US = 8_000;

export function sortedKeyframes(keyframes: readonly VideoKeyframe[] | undefined): VideoKeyframe[] {
  return [...(keyframes ?? [])].sort((a, b) => a.timeUs - b.timeUs);
}

/** The index of the keyframe at `timeUs`, or -1. */
export function keyframeIndexAt(
  keyframes: readonly VideoKeyframe[] | undefined,
  timeUs: number,
  toleranceUs = KEYFRAME_TOLERANCE_US,
): number {
  return (keyframes ?? []).findIndex((keyframe) => Math.abs(keyframe.timeUs - timeUs) <= toleranceUs);
}

/** Adds a keyframe at `timeUs`, or changes the value of the one already there. */
export function upsertKeyframe(
  keyframes: readonly VideoKeyframe[] | undefined,
  timeUs: number,
  value: KeyframeValue,
  interpolation?: VideoKeyframeEasing,
  toleranceUs = KEYFRAME_TOLERANCE_US,
): VideoKeyframe[] {
  const list = sortedKeyframes(keyframes);
  const index = keyframeIndexAt(list, timeUs, toleranceUs);
  if (index >= 0) {
    list[index] = { ...list[index]!, value, ...(interpolation ? { interpolation } : {}) };
    return list;
  }
  const keyframe: VideoKeyframe = {
    timeUs: Math.max(0, Math.round(timeUs)),
    value,
    interpolation: interpolation ?? 'linear',
  };
  return sortedKeyframes([...list, keyframe]);
}

export function removeKeyframeAt(
  keyframes: readonly VideoKeyframe[] | undefined,
  timeUs: number,
  toleranceUs = KEYFRAME_TOLERANCE_US,
): VideoKeyframe[] {
  return sortedKeyframes(keyframes).filter((keyframe) => Math.abs(keyframe.timeUs - timeUs) > toleranceUs);
}

/** The nearest keyframe time before (direction -1) or after (+1) `timeUs`. */
export function adjacentKeyframe(
  keyframes: readonly VideoKeyframe[] | undefined,
  timeUs: number,
  direction: 1 | -1,
  toleranceUs = KEYFRAME_TOLERANCE_US,
): number | undefined {
  const times = sortedKeyframes(keyframes).map((keyframe) => keyframe.timeUs);
  if (direction > 0) return times.find((time) => time > timeUs + toleranceUs);
  return times.reverse().find((time) => time < timeUs - toleranceUs);
}

function ease(progress: number, easing: VideoKeyframeEasing | undefined): number {
  const t = Math.min(1, Math.max(0, progress));
  switch (easing) {
    case 'hold':
      return 0;
    case 'ease-in':
      return t * t * t;
    case 'ease-out':
      return 1 - (1 - t) ** 3;
    case 'ease-in-out':
    case 'cubic':
      return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    default:
      return t;
  }
}

function mix(a: KeyframeValue, b: KeyframeValue, t: number): KeyframeValue {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (typeof a === 'object' && typeof b === 'object') {
    const out: Record<string, number> = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const from = (a as Record<string, number | undefined>)[key] ?? 0,
        to = (b as Record<string, number | undefined>)[key] ?? 0;
      out[key] = from + (to - from) * t;
    }
    return out as KeyframeValue;
  }
  return t < 1 ? a : b;
}

/** The animated value at `timeUs`; `fallback` when there are no keyframes. */
export function valueAt<T extends KeyframeValue>(
  keyframes: readonly VideoKeyframe[] | undefined,
  timeUs: number,
  fallback: T,
): T {
  const list = sortedKeyframes(keyframes);
  if (!list.length) return fallback;
  if (timeUs <= list[0]!.timeUs) return list[0]!.value as T;
  for (let index = 1; index < list.length; index++) {
    const next = list[index]!,
      previous = list[index - 1]!;
    if (timeUs > next.timeUs) continue;
    const span = Math.max(1, next.timeUs - previous.timeUs);
    return mix(previous.value, next.value, ease((timeUs - previous.timeUs) / span, previous.interpolation)) as T;
  }
  return list.at(-1)!.value as T;
}

/** Every keyframe time of a clip across its properties and effect parameters, for the marks on the timeline. */
export function keyframeTimes(clip: {
  keyframes?: Partial<Record<string, VideoKeyframe[]>>;
  effects?: ReadonlyArray<{ keyframes?: Record<string, VideoKeyframe[]> }>;
}): number[] {
  const times = new Set<number>();
  for (const list of Object.values(clip.keyframes ?? {})) for (const keyframe of list ?? []) times.add(keyframe.timeUs);
  for (const effect of clip.effects ?? [])
    for (const list of Object.values(effect.keyframes ?? {})) for (const keyframe of list) times.add(keyframe.timeUs);
  return [...times].sort((a, b) => a - b);
}
