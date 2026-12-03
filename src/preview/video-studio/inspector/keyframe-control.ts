// One animatable property in the inspector: its value at the playhead, whether it has a keyframe there, and the
// edits that set it, add or drop a keyframe, or step to the next one.
import type {
  VideoClipSummary,
  VideoEditOperation,
  VideoKeyframe,
  VideoKeyframeProperty,
} from '../../../../shared/types/video-studio-types';
import {
  adjacentKeyframe,
  keyframeIndexAt,
  removeKeyframeAt,
  upsertKeyframe,
  valueAt,
  type KeyframeValue,
} from '../keyframes';
import type { KeyframeState } from '../fields';
import type { ApplyEdit } from '../use-studio-project';

export interface ClipTabProps {
  readonly clip: VideoClipSummary;
  /** Playhead time inside the clip (clamped to it). */
  readonly itemUs: number;
  /** Whether the playhead is over the clip: keyframes can only be set there. */
  readonly inside: boolean;
  readonly applyEdit: ApplyEdit;
  readonly seek: (timeUs: number) => void;
  readonly busy: boolean;
}

export interface KeyframeControl<T extends KeyframeValue> {
  readonly value: T;
  readonly state: KeyframeState;
  /** Sends a new value: a keyframe at the playhead when animated, the plain value otherwise. */
  readonly commit: (value: T) => void;
  readonly toggle: () => void;
  readonly prev?: () => void;
  readonly next?: () => void;
}

/**
 * `target` is the clip whose keyframes these are (a video's sound clip for gain and pan). `staticOps` builds the
 * edit that sets the value when the property is not animated.
 */
export function keyframeControl<T extends KeyframeValue>({
  target,
  property,
  keyframes,
  staticValue,
  staticOps,
  props,
  label,
  effect,
}: {
  target: VideoClipSummary;
  property: VideoKeyframeProperty;
  keyframes: readonly VideoKeyframe[] | undefined;
  staticValue: T;
  staticOps: (value: T) => VideoEditOperation[];
  props: ClipTabProps;
  label: string;
  effect?: { effectId: string; param: string };
}): KeyframeControl<T> {
  const { itemUs, inside, applyEdit, seek } = props;
  const animated = Boolean(keyframes?.length);
  const value = animated ? valueAt(keyframes, itemUs, staticValue) : staticValue;
  const here = animated ? keyframeIndexAt(keyframes, itemUs) >= 0 : false;
  const set = (list: VideoKeyframe[]): VideoEditOperation => ({
    op: 'set_keyframes',
    clipId: target.id,
    property,
    ...(effect ? { effectId: effect.effectId, param: effect.param } : {}),
    keyframes: list,
  });
  const before = animated ? adjacentKeyframe(keyframes, itemUs, -1) : undefined,
    after = animated ? adjacentKeyframe(keyframes, itemUs, 1) : undefined;
  return {
    value,
    state: !animated ? 'off' : here ? 'on' : 'animated',
    commit: (next) => {
      if (animated && inside) void applyEdit([set(upsertKeyframe(keyframes, itemUs, next))], label);
      else if (animated) {
        // Outside the clip there is no playhead time to key; the nearest end's keyframe takes the value.
        void applyEdit([set(upsertKeyframe(keyframes, Math.max(0, itemUs), next))], label);
      } else void applyEdit(staticOps(next), label);
    },
    toggle: () => {
      if (!animated) {
        void applyEdit([set([{ timeUs: itemUs, value, interpolation: 'linear' }])], label);
        return;
      }
      if (here) {
        const remaining = removeKeyframeAt(keyframes, itemUs);
        // The last keyframe gone, the property keeps the value it had here instead of jumping to its default.
        void applyEdit(remaining.length ? [set(remaining)] : [set([]), ...staticOps(value)], label);
        return;
      }
      void applyEdit([set(upsertKeyframe(keyframes, itemUs, value))], label);
    },
    ...(before !== undefined ? { prev: () => seek(target.startUs + before) } : {}),
    ...(after !== undefined ? { next: () => seek(target.startUs + after) } : {}),
  };
}
