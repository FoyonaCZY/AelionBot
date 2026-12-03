// Keyframes and animation presets. Keyframes live in item time (0 is the clip's first frame), so whatever moves a
// clip's first frame (a head trim, a split, a freeze, a speed change) shifts them here to stay on the same picture.
// Entrance, exit and loop presets are stored in extensions['aelion.animation'] and written out as keyframes on
// opacity, position, scale and rotation over the clip's own values (`base`), and written again when its length changes.
import type { JsonObject, JsonValue } from '@aelionsdk/core';
import type { ItemEntity } from '@aelionsdk/project-schema';
import { evaluateAnimatedValue } from '@aelionsdk/render-ir';
import { AppError } from '../../../shared/errors';
import type {
  VideoAnimationPreset,
  VideoClipAnimation,
  VideoKeyframe,
  VideoKeyframeEasing,
  VideoLoopAnimationPreset,
} from '../../../shared/types/video-studio-types';
import { VIDEO_ANIMATIONS, VIDEO_LOOP_ANIMATIONS } from '../../../shared/video/video-effects-catalog';
import { asNum, asObj, clamp, type EditDraft } from './video-edit-draft';

export const ANIMATION_EXTENSION = 'aelion.animation';

interface SdkKeyframe extends JsonObject {
  timeUs: number;
  value: JsonValue;
  interpolation: 'hold' | 'linear' | 'cubic-bezier';
}

interface AnimationValue extends JsonObject {
  animation: {
    timeSpace: 'item' | 'sequence';
    preInfinity: string;
    postInfinity: string;
    keyframes: SdkKeyframe[];
  } & JsonObject;
}

export function isAnimationValue(value: unknown): value is AnimationValue {
  const animation = asObj(asObj(value)?.animation);
  return Boolean(animation && Array.isArray(animation.keyframes));
}

// Easing --------------------------------------------------------------------------------------------------------

const BEZIER: Record<'ease-in' | 'ease-out' | 'ease-in-out', [number, number, number, number]> = {
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

export function sdkKeyframe(timeUs: number, value: JsonValue, easing: VideoKeyframeEasing = 'linear'): SdkKeyframe {
  if (easing === 'hold' || easing === 'linear') return { timeUs, value, interpolation: easing };
  const [x1, y1, x2, y2] = BEZIER[easing === 'cubic' ? 'ease-in-out' : easing];
  return { timeUs, value, interpolation: 'cubic-bezier', easing: { type: 'cubic-bezier', x1, y1, x2, y2 } };
}

function easingOf(keyframe: JsonObject): VideoKeyframeEasing {
  if (keyframe.interpolation === 'hold') return 'hold';
  if (keyframe.interpolation !== 'cubic-bezier') return 'linear';
  const easing = asObj(keyframe.easing);
  if (!easing) return 'linear';
  const values = [easing.x1, easing.y1, easing.x2, easing.y2].map((v) => asNum(v, 0)!);
  for (const [name, curve] of Object.entries(BEZIER)) {
    if (curve.every((v, index) => Math.abs(v - values[index]!) < 0.01)) return name as VideoKeyframeEasing;
  }
  return 'ease-in-out';
}

export function itemAnimation(keyframes: SdkKeyframe[], infinity = 'hold'): AnimationValue {
  return {
    animation: { timeSpace: 'item', preInfinity: infinity, postInfinity: infinity, keyframes },
  };
}

/** The contract's keyframes of an animated value; undefined for a constant. */
export function contractKeyframes(value: unknown): VideoKeyframe[] | undefined {
  if (!isAnimationValue(value)) return undefined;
  return value.animation.keyframes.map((keyframe) => ({
    timeUs: keyframe.timeUs,
    value: keyframe.value as VideoKeyframe['value'],
    interpolation: easingOf(keyframe),
  }));
}

/** The value an animation has at item time t. */
function valueAt(value: AnimationValue, t: number): JsonValue {
  return evaluateAnimatedValue(value, t, 0) ?? value.animation.keyframes[0]!.value;
}

// Re-timing keyframes -------------------------------------------------------------------------------------------

function cycles(value: AnimationValue): boolean {
  const { preInfinity, postInfinity } = value.animation;
  return [preInfinity, postInfinity].some((mode) => mode === 'cycle' || mode === 'ping-pong');
}

function withKeyframes(value: AnimationValue, keyframes: SdkKeyframe[]): AnimationValue {
  const ordered: SdkKeyframe[] = [];
  for (const keyframe of keyframes.sort((a, b) => a.timeUs - b.timeUs)) {
    if (ordered.at(-1)?.timeUs === keyframe.timeUs) ordered[ordered.length - 1] = keyframe;
    else ordered.push(keyframe);
  }
  return { animation: { ...value.animation, keyframes: ordered.length ? ordered : keyframes.slice(0, 1) } };
}

/** The keyframe a boundary inserted at t continues with: the one in force at t. */
function boundaryKeyframe(value: AnimationValue, t: number, timeUs: number): SdkKeyframe {
  const keyframes = value.animation.keyframes;
  let current = keyframes[0]!;
  for (const keyframe of keyframes) if (keyframe.timeUs <= t) current = keyframe;
  const { timeUs: _t, value: _v, handleIn: _i, handleOut: _o, ...style } = current;
  return { ...style, timeUs, value: valueAt(value, t) } as SdkKeyframe;
}

/** Keeps the part of an animation between item times fromUs and toUs, re-timed so fromUs is 0. */
function sliceAnimation(value: AnimationValue, fromUs: number, toUs: number): AnimationValue {
  if (value.animation.timeSpace !== 'item') return value;
  const keyframes = value.animation.keyframes;
  if (cycles(value)) {
    // A repeating animation keeps its phase: it moves back by whole periods as far as times stay positive.
    const first = keyframes[0]!.timeUs;
    const period = Math.max(1, keyframes.at(-1)!.timeUs - first);
    let offset = -fromUs;
    if (first + offset < 0) offset += Math.ceil(-(first + offset) / period) * period;
    return withKeyframes(
      value,
      keyframes.map((keyframe) => ({ ...keyframe, timeUs: keyframe.timeUs + offset })),
    );
  }
  const out: SdkKeyframe[] = [];
  if (fromUs > keyframes[0]!.timeUs) out.push(boundaryKeyframe(value, fromUs, 0));
  for (const keyframe of keyframes) {
    if (keyframe.timeUs >= fromUs && keyframe.timeUs <= toUs)
      out.push({ ...keyframe, timeUs: keyframe.timeUs - fromUs });
  }
  if (toUs < keyframes.at(-1)!.timeUs) out.push(boundaryKeyframe(value, toUs, toUs - fromUs));
  return withKeyframes(value, out);
}

/** Holds an animation still for holdUs at item time atUs: what came after plays holdUs later. */
function holdAnimation(value: AnimationValue, atUs: number, holdUs: number): AnimationValue {
  if (value.animation.timeSpace !== 'item' || cycles(value)) return value;
  const keyframes = value.animation.keyframes;
  if (atUs >= keyframes.at(-1)!.timeUs) return value;
  if (atUs <= keyframes[0]!.timeUs) {
    return withKeyframes(
      value,
      keyframes.map((keyframe) => ({ ...keyframe, timeUs: keyframe.timeUs + holdUs })),
    );
  }
  const resume = boundaryKeyframe(value, atUs, atUs + holdUs);
  return withKeyframes(value, [
    ...keyframes.filter((keyframe) => keyframe.timeUs < atUs),
    { timeUs: atUs, value: resume.value, interpolation: 'hold' },
    resume,
    ...keyframes
      .filter((keyframe) => keyframe.timeUs > atUs)
      .map((keyframe) => ({ ...keyframe, timeUs: keyframe.timeUs + holdUs })),
  ]);
}

function scaleAnimation(value: AnimationValue, factor: number): AnimationValue {
  if (value.animation.timeSpace !== 'item') return value;
  return withKeyframes(
    value,
    value.animation.keyframes.map((keyframe) => ({ ...keyframe, timeUs: Math.round(keyframe.timeUs * factor) })),
  );
}

function mapAnimationsIn(container: JsonObject | undefined, map: (value: AnimationValue) => AnimationValue): void {
  if (!container) return;
  for (const [key, value] of Object.entries(container)) {
    if (isAnimationValue(value)) container[key] = map(value);
    else if (asObj(value)) mapAnimationsIn(value as JsonObject, map);
  }
}

/** Applies `map` to every item-time animation of a clip: its picture, sound, effects and preset base values. */
function mapItemAnimations(ctx: EditDraft, item: ItemEntity, map: (value: AnimationValue) => AnimationValue): void {
  mapAnimationsIn(asObj(item.visual), map);
  mapAnimationsIn(asObj(item.audio), map);
  mapAnimationsIn(asObj(asObj(asObj(item.extensions)?.[ANIMATION_EXTENSION])?.base), map);
  for (const id of item.materialInstanceIds) mapAnimationsIn(ctx.doc.materialInstances[id]?.parameters, map);
}

/** The clip now plays what was its item time fromUs..toUs: keyframes and markers follow, those cut off go. */
export function sliceItemTime(ctx: EditDraft, item: ItemEntity, fromUs: number, toUs: number): void {
  if (fromUs === 0 && toUs >= item.range.durationUs) return;
  mapItemAnimations(ctx, item, (value) => sliceAnimation(value, fromUs, toUs));
  for (const id of item.markerIds ?? []) {
    const marker = ctx.doc.markers[id];
    if (!marker) continue;
    if (marker.timeUs < fromUs || marker.timeUs > toUs) ctx.removeMarker(id);
    else marker.timeUs -= fromUs;
  }
}

/** The clip holds still for holdUs at item time atUs: later keyframes and markers move later. */
export function holdItemTime(ctx: EditDraft, item: ItemEntity, atUs: number, holdUs: number): void {
  mapItemAnimations(ctx, item, (value) => holdAnimation(value, atUs, holdUs));
  for (const id of item.markerIds ?? []) {
    const marker = ctx.doc.markers[id];
    if (marker && marker.timeUs > atUs) marker.timeUs += holdUs;
  }
}

/** The clip plays faster or slower: keyframes and markers stay on the same picture. */
export function scaleItemTime(ctx: EditDraft, item: ItemEntity, factor: number): void {
  if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return;
  mapItemAnimations(ctx, item, (value) => scaleAnimation(value, factor));
  for (const id of item.markerIds ?? []) {
    const marker = ctx.doc.markers[id];
    if (marker) marker.timeUs = Math.round(marker.timeUs * factor);
  }
}

// Animation presets ---------------------------------------------------------------------------------------------

type PresetProp = 'opacity' | 'positionPx' | 'scale' | 'rotationDeg';
const PRESET_PROPS: readonly PresetProp[] = ['opacity', 'positionPx', 'scale', 'rotationDeg'];

interface Modifier {
  opacity?: number;
  dx?: number;
  dy?: number;
  scale?: number;
  rotation?: number;
}

interface Motion {
  props: readonly PresetProp[];
  easing: VideoKeyframeEasing;
  /** [progress 0..1, change] pairs; values in between follow the keyframes' easing. */
  samples: ReadonlyArray<readonly [number, Modifier]>;
}

const TINY = 0.01;

function entrance(preset: VideoAnimationPreset, w: number, h: number): Motion {
  const motion = (props: PresetProp[], from: Modifier, mid?: readonly [number, Modifier]): Motion => ({
    props,
    easing: 'ease-out',
    samples: [[0, from], ...(mid ? [mid] : []), [1, {}]],
  });
  switch (preset) {
    case 'fade':
      return motion(['opacity'], { opacity: 0 });
    case 'slide-up':
      return motion(['positionPx'], { dy: h });
    case 'slide-down':
      return motion(['positionPx'], { dy: -h });
    case 'slide-left':
      return motion(['positionPx'], { dx: w });
    case 'slide-right':
      return motion(['positionPx'], { dx: -w });
    case 'zoom-in':
      return motion(['scale', 'opacity'], { scale: 0.6, opacity: 0 });
    case 'zoom-out':
      return motion(['scale', 'opacity'], { scale: 1.4, opacity: 0 });
    case 'pop':
      return motion(['scale'], { scale: TINY }, [0.7, { scale: 1.1 }]);
    case 'spin':
      return motion(['rotationDeg', 'opacity'], { rotation: -180, opacity: 0 });
    case 'drop':
      return motion(['positionPx', 'opacity'], { dy: -0.08 * h, opacity: 0 });
    case 'rise':
      return motion(['positionPx', 'opacity'], { dy: 0.08 * h, opacity: 0 });
  }
}

/** An exit moves on in the direction its name says: slide-up leaves upwards, zoom-in grows as it fades. */
function exit(preset: VideoAnimationPreset, w: number, h: number): Motion {
  const motion = (props: PresetProp[], to: Modifier, mid?: readonly [number, Modifier]): Motion => ({
    props,
    easing: 'ease-in',
    samples: [[0, {}], ...(mid ? [mid] : []), [1, to]],
  });
  switch (preset) {
    case 'fade':
      return motion(['opacity'], { opacity: 0 });
    case 'slide-up':
      return motion(['positionPx'], { dy: -h });
    case 'slide-down':
      return motion(['positionPx'], { dy: h });
    case 'slide-left':
      return motion(['positionPx'], { dx: -w });
    case 'slide-right':
      return motion(['positionPx'], { dx: w });
    case 'zoom-in':
      return motion(['scale', 'opacity'], { scale: 1.4, opacity: 0 });
    case 'zoom-out':
      return motion(['scale', 'opacity'], { scale: 0.6, opacity: 0 });
    case 'pop':
      return motion(['scale'], { scale: TINY }, [0.3, { scale: 1.1 }]);
    case 'spin':
      return motion(['rotationDeg', 'opacity'], { rotation: 180, opacity: 0 });
    case 'drop':
      return motion(['positionPx', 'opacity'], { dy: 0.08 * h, opacity: 0 });
    case 'rise':
      return motion(['positionPx', 'opacity'], { dy: -0.08 * h, opacity: 0 });
  }
}

function loopMotion(preset: VideoLoopAnimationPreset, amount: number, w: number, h: number): Motion {
  switch (preset) {
    case 'breathe':
      return {
        props: ['scale'],
        easing: 'ease-in-out',
        samples: [
          [0, {}],
          [0.5, { scale: 1 + 0.04 * amount }],
          [1, {}],
        ],
      };
    case 'pulse':
      return {
        props: ['scale'],
        easing: 'ease-out',
        samples: [
          [0, {}],
          [0.15, { scale: 1 + 0.1 * amount }],
          [0.3, {}],
          [1, {}],
        ],
      };
    case 'shake':
      return {
        props: ['positionPx'],
        easing: 'linear',
        samples: [
          [0, {}],
          [0.25, { dx: 0.01 * amount * w }],
          [0.75, { dx: -0.01 * amount * w }],
          [1, {}],
        ],
      };
    case 'float':
      return {
        props: ['positionPx'],
        easing: 'ease-in-out',
        samples: [
          [0, {}],
          [0.5, { dy: -0.015 * amount * h }],
          [1, {}],
        ],
      };
    case 'spin':
      return {
        props: ['rotationDeg'],
        easing: 'linear',
        samples: [
          [0, {}],
          [1, { rotation: 360 }],
        ],
      };
  }
}

/** The change a motion makes at progress p, between its samples in a straight line. */
function modifierAt(motion: Motion, p: number): Modifier {
  const samples = motion.samples;
  let index = 0;
  while (index < samples.length - 2 && samples[index + 1]![0] <= p) index += 1;
  const [p0, m0] = samples[index]!;
  const [p1, m1] = samples[index + 1] ?? samples[index]!;
  const k = p1 > p0 ? clamp((p - p0) / (p1 - p0), 0, 1) : 0;
  const mix = (key: keyof Modifier, identity: number) => {
    const a = m0[key] ?? identity;
    const b = m1[key] ?? identity;
    return a + (b - a) * k;
  };
  return {
    opacity: mix('opacity', 1),
    dx: mix('dx', 0),
    dy: mix('dy', 0),
    scale: mix('scale', 1),
    rotation: mix('rotation', 0),
  };
}

const DEFAULTS = (ctx: EditDraft): Record<PresetProp, JsonValue> => ({
  opacity: 1,
  positionPx: { x: ctx.width / 2, y: ctx.height / 2 },
  scale: { x: 1, y: 1 },
  rotationDeg: 0,
});

function readProp(visual: JsonObject, prop: PresetProp): JsonValue | undefined {
  return prop === 'opacity' ? visual.opacity : asObj(visual.transform)?.[prop];
}

function writeProp(visual: JsonObject, prop: PresetProp, value: JsonValue): void {
  if (prop === 'opacity') visual.opacity = value;
  else (asObj(visual.transform) ?? (visual.transform = {}))[prop] = value;
}

function apply(prop: PresetProp, base: JsonValue, mods: Modifier[]): JsonValue {
  const vec = asObj(base);
  switch (prop) {
    case 'opacity':
      return Number(
        clamp(
          mods.reduce((v, m) => v * (m.opacity ?? 1), asNum(base, 1)!),
          0,
          1,
        ).toFixed(4),
      );
    case 'rotationDeg':
      return Number(mods.reduce((v, m) => v + (m.rotation ?? 0), asNum(base, 0)!).toFixed(3));
    case 'scale': {
      const k = mods.reduce((v, m) => v * (m.scale ?? 1), 1);
      return { x: Number((asNum(vec?.x, 1)! * k).toFixed(4)), y: Number((asNum(vec?.y, 1)! * k).toFixed(4)) };
    }
    case 'positionPx':
      return {
        x: Number(mods.reduce((v, m) => v + (m.dx ?? 0), asNum(vec?.x, 0)!).toFixed(2)),
        y: Number(mods.reduce((v, m) => v + (m.dy ?? 0), asNum(vec?.y, 0)!).toFixed(2)),
      };
  }
}

const MAX_GENERATED_KEYFRAMES = 4000;

interface ResolvedAnimation {
  in?: { motion: Motion; durationUs: number };
  out?: { motion: Motion; durationUs: number };
  loop?: { motion: Motion; periodUs: number };
}

function generate(
  ctx: EditDraft,
  prop: PresetProp,
  base: JsonValue,
  spec: ResolvedAnimation,
  durationUs: number,
): JsonValue {
  const animatedBase = isAnimationValue(base) ? base : undefined;
  const entering = spec.in?.motion.props.includes(prop) ? spec.in : undefined;
  const leaving = spec.out?.motion.props.includes(prop) ? spec.out : undefined;
  const looping = spec.loop?.motion.props.includes(prop) ? spec.loop : undefined;
  const baseAt = (t: number) => (animatedBase ? valueAt(animatedBase, t) : base);
  const outStart = leaving ? durationUs - leaving.durationUs : Infinity;
  const at = (t: number) => {
    const mods: Modifier[] = [];
    if (entering && t <= entering.durationUs) mods.push(modifierAt(entering.motion, t / entering.durationUs));
    if (leaving && t >= outStart) mods.push(modifierAt(leaving.motion, (t - outStart) / leaving.durationUs));
    if (looping) mods.push(modifierAt(looping.motion, (t % looping.periodUs) / looping.periodUs));
    return apply(prop, baseAt(t), mods);
  };

  // A loop on its own repeats one period.
  if (looping && !entering && !leaving && !animatedBase) {
    const keyframes = looping.motion.samples.map(([p]) =>
      sdkKeyframe(Math.round(p * looping.periodUs), at(Math.round(p * looping.periodUs)), looping.motion.easing),
    );
    return itemAnimation(keyframes, 'cycle');
  }

  const times = new Set<number>();
  for (const keyframe of animatedBase?.animation.keyframes ?? []) {
    if (keyframe.timeUs <= durationUs) times.add(keyframe.timeUs);
  }
  for (const [p] of entering?.motion.samples ?? []) times.add(Math.round(p * entering!.durationUs));
  for (const [p] of leaving?.motion.samples ?? []) times.add(Math.round(outStart + p * leaving!.durationUs));
  if (looping) {
    let capped = false;
    for (let start = 0; start <= durationUs; start += looping.periodUs) {
      for (const [p] of looping.motion.samples) {
        const t = Math.round(start + p * looping.periodUs);
        if (t <= durationUs) times.add(t);
      }
      if (times.size > MAX_GENERATED_KEYFRAMES) {
        capped = true;
        break;
      }
    }
    times.add(durationUs);
    if (capped) ctx.warnings.push('The loop animation is too long to repeat to the end; it stops part way');
  }
  const ordered = [...times].filter((t) => t >= 0).sort((a, b) => a - b);
  const keyframes = ordered.map((t) => {
    let easing: VideoKeyframeEasing = 'linear';
    if (entering && t < entering.durationUs) easing = entering.motion.easing;
    else if (leaving && t >= outStart) easing = leaving.motion.easing;
    else if (looping) easing = looping.motion.easing;
    else if (animatedBase) {
      const current = [...animatedBase.animation.keyframes].reverse().find((keyframe) => keyframe.timeUs <= t);
      if (current) easing = easingOf(current);
    }
    return sdkKeyframe(t, at(t), easing);
  });
  return itemAnimation(keyframes);
}

interface StoredAnimation extends JsonObject {
  base: JsonObject;
}

function storedAnimation(item: ItemEntity): StoredAnimation | undefined {
  const stored = asObj(asObj(item.extensions)?.[ANIMATION_EXTENSION]);
  return stored ? ({ ...stored, base: asObj(stored.base) ?? {} } as StoredAnimation) : undefined;
}

/** The clip's presets as the contract describes them. */
export function clipAnimation(item: ItemEntity): VideoClipAnimation | undefined {
  const stored = storedAnimation(item);
  if (!stored) return undefined;
  const out: VideoClipAnimation = {};
  const entry = asObj(stored.in);
  const leave = asObj(stored.out);
  const loop = asObj(stored.loop);
  if (entry) out.in = { preset: entry.preset as VideoAnimationPreset, durationUs: asNum(entry.durationUs, 0)! };
  if (leave) out.out = { preset: leave.preset as VideoAnimationPreset, durationUs: asNum(leave.durationUs, 0)! };
  if (loop) {
    out.loop = {
      preset: loop.preset as VideoLoopAnimationPreset,
      periodUs: asNum(loop.periodUs, 0)!,
      ...(asNum(loop.amount) !== undefined ? { amount: asNum(loop.amount) } : {}),
    };
  }
  return out.in || out.out || out.loop ? out : undefined;
}

function setExtension(item: ItemEntity, value: JsonObject | undefined): void {
  const extensions = asObj(item.extensions) ?? {};
  if (value) extensions[ANIMATION_EXTENSION] = value;
  else delete extensions[ANIMATION_EXTENSION];
  if (Object.keys(extensions).length) item.extensions = extensions;
  else delete item.extensions;
}

/**
 * Writes the clip's animated properties from its presets and base values, for its current length. Properties no
 * preset moves any more get their base value back; without presets the extension goes.
 */
export function regenerateAnimation(ctx: EditDraft, item: ItemEntity): void {
  const stored = storedAnimation(item);
  const visual = asObj(item.visual);
  if (!stored) return;
  if (!visual) {
    setExtension(item, undefined);
    return;
  }
  const durationUs = item.range.durationUs;
  const anim = clipAnimation(item) ?? {};
  let inUs = Math.min(anim.in?.durationUs ?? 0, durationUs);
  let outUs = Math.min(anim.out?.durationUs ?? 0, durationUs);
  if (inUs + outUs > durationUs) {
    const k = durationUs / (inUs + outUs);
    inUs = Math.floor(inUs * k);
    outUs = Math.floor(outUs * k);
  }
  const resolved: ResolvedAnimation = {
    ...(anim.in && inUs > 0
      ? { in: { motion: entrance(anim.in.preset, ctx.width, ctx.height), durationUs: inUs } }
      : {}),
    ...(anim.out && outUs > 0
      ? { out: { motion: exit(anim.out.preset, ctx.width, ctx.height), durationUs: outUs } }
      : {}),
    ...(anim.loop && anim.loop.periodUs > 0
      ? {
          loop: {
            motion: loopMotion(anim.loop.preset, anim.loop.amount ?? 1, ctx.width, ctx.height),
            periodUs: anim.loop.periodUs,
          },
        }
      : {}),
  };
  const touched = new Set([resolved.in, resolved.out, resolved.loop].flatMap((part) => part?.motion.props ?? []));
  const base = stored.base;
  const defaults = DEFAULTS(ctx);
  for (const prop of PRESET_PROPS) {
    if (touched.has(prop)) {
      if (!(prop in base)) base[prop] = structuredClone(readProp(visual, prop) ?? defaults[prop]);
      writeProp(visual, prop, generate(ctx, prop, base[prop]!, resolved, durationUs));
    } else if (prop in base) {
      writeProp(visual, prop, base[prop]!);
      delete base[prop];
    }
  }
  if (!anim.in && !anim.out && !anim.loop) {
    setExtension(item, undefined);
    return;
  }
  const { base: _b, durationUs: _d, ...presets } = stored;
  setExtension(item, { ...presets, base, durationUs });
}

/** Whether the clip's presets were written for another length (after a trim, split or speed change). */
export function animationOutOfDate(item: ItemEntity): boolean {
  const stored = storedAnimation(item);
  return Boolean(stored && asNum(stored.durationUs) !== item.range.durationUs);
}

/** Sets, changes or removes (null) the clip's entrance, exit and loop presets. */
export function setAnimationPresets(
  ctx: EditDraft,
  item: ItemEntity,
  change: {
    in?: { preset: VideoAnimationPreset; durationUs?: number } | null;
    out?: { preset: VideoAnimationPreset; durationUs?: number } | null;
    loop?: { preset: VideoLoopAnimationPreset; periodUs?: number; amount?: number } | null;
  },
): void {
  if (!asObj(item.visual)) {
    throw new AppError('video.not_visual', `片段 ${item.id} 没有画面，不能加动画`);
  }
  const stored = storedAnimation(item) ?? ({ base: {} } as StoredAnimation);
  const next: JsonObject = { ...stored };
  for (const edge of ['in', 'out'] as const) {
    const value = change[edge];
    if (value === undefined) continue;
    if (value === null) {
      delete next[edge];
      continue;
    }
    const spec = VIDEO_ANIMATIONS.find((entry) => entry.id === value.preset);
    if (!spec) throw new AppError('video.invalid_operation', `不支持的动画：${String(value.preset)}`);
    const durationUs = Math.max(1, Math.round(value.durationUs ?? spec.defaultDurationUs));
    next[edge] = { preset: spec.id, durationUs };
  }
  if (change.loop !== undefined) {
    if (change.loop === null) delete next.loop;
    else {
      const spec = VIDEO_LOOP_ANIMATIONS.find((entry) => entry.id === change.loop!.preset);
      if (!spec) throw new AppError('video.invalid_operation', `不支持的循环动画：${String(change.loop.preset)}`);
      const periodUs = Math.max(50_000, Math.round(change.loop.periodUs ?? spec.defaultPeriodUs));
      const amount = change.loop.amount;
      next.loop = {
        preset: spec.id,
        periodUs,
        ...(typeof amount === 'number' && Number.isFinite(amount) ? { amount: clamp(amount, 0, 10) } : {}),
      };
    }
  }
  setExtension(item, next);
  regenerateAnimation(ctx, item);
}

/**
 * Sets one of opacity, position, scale and rotation. When a preset animates it, the value becomes the base the
 * preset moves from; otherwise it is written as it is.
 */
export function writeAnimatable(ctx: EditDraft, item: ItemEntity, prop: PresetProp, value: JsonValue): void {
  const visual = asObj(item.visual);
  if (!visual) return;
  const stored = storedAnimation(item);
  if (stored && prop in stored.base) {
    stored.base[prop] = value;
    const { base, ...rest } = stored;
    setExtension(item, { ...rest, base });
    regenerateAnimation(ctx, item);
    return;
  }
  writeProp(visual, prop, value);
}

/** The clip's picture properties as set by hand: base values in place of what presets generate. */
export function userVisual(item: ItemEntity): JsonObject | undefined {
  const visual = asObj(item.visual);
  const stored = storedAnimation(item);
  if (!visual || !stored || !Object.keys(stored.base).length) return visual;
  const copy = structuredClone(visual);
  for (const [prop, value] of Object.entries(stored.base)) writeProp(copy, prop as PresetProp, value!);
  return copy;
}

/**
 * Drops a clip's entrance or exit preset, for pieces of a cut clip: the first piece keeps the entrance, the last the
 * exit, and every piece the loop. Regenerate afterwards.
 */
export function dropAnimationEdge(item: ItemEntity, edge: 'in' | 'out'): void {
  const stored = asObj(asObj(item.extensions)?.[ANIMATION_EXTENSION]);
  if (stored) delete stored[edge];
}
