// How a clip's time maps to its media's time: cutting a clip, changing its speed, ramping it, holding a frame and
// slipping it all rewrite the clip's source window and time mapping here. Linear mappings stay exact; ramps and
// freeze frames are curve mappings (render-ir time-map.ts evaluates both).
import { normalizeRational, type JsonObject, type Rational } from '@aelionsdk/core';
import type { ItemEntity } from '@aelionsdk/project-schema';
import { buildRateEnvelope } from '@aelionsdk/sdk';
import { AppError } from '../../../shared/errors';
import type { VideoSpeedRampPoint } from '../../../shared/types/video-studio-types';
import { asNum, asObj, type EditDraft } from './video-edit-draft';

const MIN_RATE = 0.05;
const MAX_RATE = 16;

export function rateToRational(rate: number): Rational {
  if (!Number.isFinite(rate) || rate < MIN_RATE || rate > MAX_RATE) {
    throw new AppError('video.invalid_operation', `播放倍率必须在 ${MIN_RATE}–${MAX_RATE} 之间`);
  }
  return normalizeRational({ numerator: Math.max(1, Math.round(rate * 10_000)), denominator: 10_000 });
}

interface CurvePoint {
  itemTimeUs: number;
  sourceTimeUs: number;
  interpolation: 'linear' | 'hold' | 'cubic';
}

/** Clips whose picture or sound runs through media time: video and audio, not stills. */
export function isTimedMedia(item: ItemEntity): boolean {
  return (item.type === 'video' || item.type === 'audio') && Boolean(mediaSource(item));
}

function mediaSource(item: ItemEntity): JsonObject | undefined {
  const source = asObj(item.source);
  return typeof source?.assetId === 'string' && asObj(source.sourceRange) && asObj(source.timeMapping)
    ? source
    : undefined;
}

function sourceRangeOf(source: JsonObject): { startUs: number; durationUs: number } {
  const range = asObj(source.sourceRange)!;
  return { startUs: asNum(range.startUs, 0)!, durationUs: asNum(range.durationUs, 1)! };
}

function linearMapping(source: JsonObject): { num: number; den: number; reverse: boolean } | undefined {
  const mapping = asObj(source.timeMapping);
  if (mapping?.type !== 'linear') return undefined;
  const rate = asObj(mapping.rate);
  const num = asNum(rate?.numerator, 1)!;
  const den = asNum(rate?.denominator, 1)! || 1;
  return { num, den, reverse: mapping.reverse === true };
}

function pointsOf(source: JsonObject): CurvePoint[] | undefined {
  const mapping = asObj(source.timeMapping);
  if (mapping?.type !== 'curve' || !Array.isArray(mapping.points)) return undefined;
  return mapping.points.map((raw) => {
    const point = asObj(raw) ?? {};
    const interpolation =
      point.interpolation === 'hold' || point.interpolation === 'cubic' ? point.interpolation : 'linear';
    return { itemTimeUs: asNum(point.itemTimeUs, 0)!, sourceTimeUs: asNum(point.sourceTimeUs, 0)!, interpolation };
  });
}

/** The constant speed of a clip; undefined for a ramp or a clip without media time. */
export function linearRate(item: ItemEntity): number | undefined {
  const source = mediaSource(item);
  const linear = source && linearMapping(source);
  return linear ? linear.num / linear.den : undefined;
}

/** A clip's speed, its average over a ramp; 1 for anything without media time. */
export function itemRate(item: ItemEntity): number {
  const source = mediaSource(item);
  if (!source) return 1;
  const linear = linearMapping(source);
  if (linear) return linear.num / linear.den;
  const points = pointsOf(source) ?? [];
  const first = points[0];
  const last = points.at(-1);
  return first && last && last.itemTimeUs > first.itemTimeUs
    ? Math.abs(last.sourceTimeUs - first.sourceTimeUs) / (last.itemTimeUs - first.itemTimeUs)
    : 1;
}

export function isReversed(item: ItemEntity): boolean {
  const source = mediaSource(item);
  if (!source) return false;
  const linear = linearMapping(source);
  if (linear) return linear.reverse;
  const points = pointsOf(source) ?? [];
  return (points.at(-1)?.sourceTimeUs ?? 0) < (points[0]?.sourceTimeUs ?? 0);
}

/** The clip's mapping as absolute points; a constant speed is two. */
function curvePoints(item: ItemEntity, source: JsonObject): CurvePoint[] {
  const points = pointsOf(source);
  if (points) return points;
  const { num, den, reverse } = linearMapping(source)!;
  const { startUs, durationUs } = sourceRangeOf(source);
  const span = Math.floor((item.range.durationUs * num) / den);
  const first = reverse ? startUs + durationUs - 1 : startUs;
  return [
    { itemTimeUs: 0, sourceTimeUs: first, interpolation: 'linear' },
    { itemTimeUs: item.range.durationUs, sourceTimeUs: reverse ? first - span : first + span, interpolation: 'linear' },
  ];
}

/** Source time at item time t, extending the first and last segments beyond the clip. */
function curveSourceAt(points: readonly CurvePoint[], t: number): number {
  let low = 0;
  for (let index = 0; index < points.length - 1; index += 1) if (points[index]!.itemTimeUs <= t) low = index;
  const from = points[low]!;
  const to = points[Math.min(low + 1, points.length - 1)]!;
  if (from.interpolation === 'hold' || to.itemTimeUs === from.itemTimeUs) return from.sourceTimeUs;
  let progress = (t - from.itemTimeUs) / (to.itemTimeUs - from.itemTimeUs);
  if (from.interpolation === 'cubic' && progress >= 0 && progress <= 1)
    progress = progress * progress * (3 - 2 * progress);
  return Math.floor(from.sourceTimeUs + (to.sourceTimeUs - from.sourceTimeUs) * progress);
}

function interpolationAt(points: readonly CurvePoint[], t: number): CurvePoint['interpolation'] {
  let found = points[0]!.interpolation;
  for (const point of points) if (point.itemTimeUs <= t) found = point.interpolation;
  return found;
}

/** A media window has to lie within the media: it cannot start before 0 or, for known media, run past its end. */
function checkSource(ctx: EditDraft, item: ItemEntity, startUs: number, endUs: number, checkEnd: boolean): void {
  if (startUs < 0) {
    throw new AppError('video.out_of_source', `片段 ${item.id} 已经到了素材的开头，不能再往前`);
  }
  if (!checkEnd) return;
  const mediaUs = ctx.mediaDurationUs(asObj(item.source)?.assetId as string | undefined);
  const toleranceUs = Math.ceil(
    1_000_000 / Math.max(1, ctx.seq.format.frameRate.numerator / ctx.seq.format.frameRate.denominator),
  );
  if (mediaUs !== undefined && endUs > mediaUs + toleranceUs) {
    throw new AppError('video.out_of_source', `片段 ${item.id} 已经到了素材的结尾，不能再往后`);
  }
}

function writeCurve(ctx: EditDraft, item: ItemEntity, source: JsonObject, points: CurvePoint[]): void {
  const simplified = simplify(points);
  if (simplified) {
    source.timeMapping = simplified.mapping;
    source.sourceRange = simplified.range;
    return;
  }
  const times = points.map((point) => point.sourceTimeUs);
  const min = Math.min(...times);
  const max = Math.max(...times);
  source.sourceRange = { startUs: min, durationUs: Math.max(1, max - min + 1) };
  source.timeMapping = {
    type: 'curve',
    points: points.map((point) => ({ ...point })),
    boundary: 'hold',
  };
  const audio = asObj(item.audio);
  if (audio?.pitchPolicy === 'preserve') {
    delete audio.pitchPolicy;
    ctx.warnings.push(`Clip ${item.id}: keeping the pitch needs a constant speed, so it now changes with the speed`);
  }
}

/** Two points at one speed are a constant speed again. */
function simplify(points: readonly CurvePoint[]): { mapping: JsonObject; range: JsonObject } | undefined {
  if (points.length !== 2 || points[0]!.interpolation !== 'linear') return undefined;
  const [from, to] = points as [CurvePoint, CurvePoint];
  const span = to.sourceTimeUs - from.sourceTimeUs;
  const durationUs = to.itemTimeUs - from.itemTimeUs;
  const rate = Math.abs(span) / durationUs;
  if (!span || rate < MIN_RATE || rate > MAX_RATE) return undefined;
  const rational = rateToRational(Number(rate.toFixed(4)));
  const reverse = span < 0;
  return {
    mapping: { type: 'linear', rate: { ...rational }, reverse, boundary: 'hold' },
    range: reverse
      ? { startUs: to.sourceTimeUs + 1, durationUs: Math.abs(span) }
      : { startUs: from.sourceTimeUs, durationUs: span },
  };
}

/**
 * Keeps the part of the clip between item times fromUs and toUs (either may lie outside the clip, to extend it):
 * its media window and mapping are rewritten, the clip's range is not. Edges that move outward are checked against
 * the media.
 */
export function sliceTiming(ctx: EditDraft, item: ItemEntity, fromUs: number, toUs: number): void {
  const source = asObj(item.source);
  if (!source || !asObj(source.sourceRange)) return;
  const lengthUs = toUs - fromUs;
  if (item.type === 'image' || !asObj(source.timeMapping)) {
    source.sourceRange = { startUs: 0, durationUs: Math.max(1, lengthUs) };
    return;
  }
  const durationUs = item.range.durationUs;
  const linear = linearMapping(source);
  if (linear) {
    const { startUs, durationUs: srcDur } = sourceRangeOf(source);
    const offset = (t: number) => Math.round((t * linear.num) / linear.den);
    const endUs = startUs + srcDur;
    let nextStart: number;
    let nextEnd: number;
    if (linear.reverse) {
      nextEnd = fromUs === 0 ? endUs : endUs - offset(fromUs);
      nextStart = toUs === durationUs ? startUs : endUs - offset(toUs);
      checkSource(ctx, item, nextStart, nextEnd, fromUs < 0);
      if (toUs > durationUs && nextStart < 0) checkSource(ctx, item, nextStart, nextEnd, false);
    } else {
      nextStart = fromUs === 0 ? startUs : startUs + offset(fromUs);
      nextEnd = toUs === durationUs ? endUs : startUs + offset(toUs);
      checkSource(ctx, item, nextStart, nextEnd, toUs > durationUs);
    }
    source.sourceRange = { startUs: nextStart, durationUs: Math.max(1, nextEnd - nextStart) };
    return;
  }
  const points = curvePoints(item, source);
  const sliced: CurvePoint[] = [
    { itemTimeUs: 0, sourceTimeUs: curveSourceAt(points, fromUs), interpolation: interpolationAt(points, fromUs) },
    ...points
      .filter((point) => point.itemTimeUs > fromUs && point.itemTimeUs < toUs)
      .map((point) => ({ ...point, itemTimeUs: point.itemTimeUs - fromUs })),
    { itemTimeUs: lengthUs, sourceTimeUs: curveSourceAt(points, toUs), interpolation: 'linear' },
  ];
  const times = sliced.map((point) => point.sourceTimeUs);
  checkSource(ctx, item, Math.min(...times), Math.max(...times), fromUs < 0 || toUs > durationUs);
  writeCurve(ctx, item, source, sliced);
}

/** The media window a speed change keeps: where it starts and how much of it plays. */
function sourceSpan(item: ItemEntity, source: JsonObject): { startUs: number; durationUs: number } {
  if (linearMapping(source)) return sourceRangeOf(source);
  const times = curvePoints(item, source).map((point) => point.sourceTimeUs);
  const min = Math.min(...times);
  return { startUs: min, durationUs: Math.max(1, Math.max(...times) - min) };
}

function requireTimed(item: ItemEntity): JsonObject {
  const source = mediaSource(item);
  if (!source || !isTimedMedia(item)) {
    throw new AppError('video.invalid_operation', `只有视频和音频片段可以变速：${item.id}`);
  }
  return source;
}

/**
 * A constant speed. Without keepDuration the clip plays the same media and its length follows the speed; with it,
 * the clip keeps its length and plays more or less of the media. Returns the clip's new length.
 */
export function setConstantSpeed(
  ctx: EditDraft,
  item: ItemEntity,
  rate: number,
  options: { reverse?: boolean; keepDuration?: boolean } = {},
): number {
  const source = requireTimed(item);
  const rational = rateToRational(rate);
  const exact = rational.numerator / rational.denominator;
  const span = sourceSpan(item, source);
  const reverse = options.reverse ?? isReversed(item);
  let durationUs = Math.max(1, Math.round(span.durationUs / exact));
  let sourceDurationUs = span.durationUs;
  if (options.keepDuration) {
    durationUs = item.range.durationUs;
    sourceDurationUs = Math.max(1, Math.round(durationUs * exact));
    checkSource(ctx, item, span.startUs, span.startUs + sourceDurationUs, sourceDurationUs > span.durationUs);
  }
  source.sourceRange = { startUs: span.startUs, durationUs: sourceDurationUs };
  source.timeMapping = { type: 'linear', rate: { ...rational }, reverse, boundary: 'hold' };
  return durationUs;
}

/** Checks and orders a speed ramp; the first point applies from the clip's start. */
function normalizeRamp(ramp: readonly VideoSpeedRampPoint[]): VideoSpeedRampPoint[] {
  if (!Array.isArray(ramp) || ramp.length === 0) {
    throw new AppError('video.invalid_operation', 'ramp 至少需要一个点');
  }
  const sorted = [...ramp]
    .map((point) => {
      const rate = Number(point.rate);
      if (!Number.isFinite(rate) || (rate !== 0 && (rate < MIN_RATE || rate > MAX_RATE))) {
        throw new AppError('video.invalid_operation', `变速曲线的速度必须是 0（定格）或 ${MIN_RATE}–${MAX_RATE}`);
      }
      return { atUs: Math.max(0, Math.round(Number(point.atUs) || 0)), rate };
    })
    .sort((a, b) => a.atUs - b.atUs);
  sorted[0] = { ...sorted[0]!, atUs: 0 };
  return sorted.filter((point, index) => index === 0 || point.atUs > sorted[index - 1]!.atUs);
}

/**
 * A speed that changes over the clip: each point's speed runs from its item time to the next point's. Without
 * keepDuration the clip plays the media it has and its length follows; with it, the length stays. Returns the new
 * length.
 */
export function setRampSpeed(
  ctx: EditDraft,
  item: ItemEntity,
  rampInput: readonly VideoSpeedRampPoint[],
  options: { reverse?: boolean; keepDuration?: boolean } = {},
): number {
  const source = requireTimed(item);
  const ramp = normalizeRamp(rampInput);
  const span = sourceSpan(item, source);
  const reverse = options.reverse ?? isReversed(item);
  const segments: Array<{ rate: number; durationUs: number }> = [];
  let consumed = 0;
  let durationUs = 0;
  if (options.keepDuration) {
    durationUs = item.range.durationUs;
    for (const [index, point] of ramp.entries()) {
      if (point.atUs >= durationUs) break;
      const end = Math.min(durationUs, ramp[index + 1]?.atUs ?? durationUs);
      segments.push({ rate: point.rate, durationUs: end - point.atUs });
      consumed += point.rate * (end - point.atUs);
    }
    checkSource(ctx, item, span.startUs, span.startUs + Math.ceil(consumed), consumed > span.durationUs);
  } else {
    for (const [index, point] of ramp.entries()) {
      const next = ramp[index + 1]?.atUs;
      const remaining = span.durationUs - consumed;
      const needed = point.rate > 0 ? Math.ceil(remaining / point.rate) : Infinity;
      const length = next === undefined ? needed : Math.min(next - point.atUs, needed);
      if (!Number.isFinite(length)) {
        throw new AppError(
          'video.invalid_operation',
          '变速曲线最后一段不能是定格：请用 keepDuration 或在之后加一个速度',
        );
      }
      segments.push({ rate: point.rate, durationUs: length });
      consumed += point.rate * length;
      durationUs = point.atUs + length;
      if (consumed >= span.durationUs) break;
    }
  }
  const forward = buildRateEnvelope({ segments, sourceStartUs: span.startUs }).map((point) => ({ ...point }));
  const last = forward.at(-1)!.sourceTimeUs;
  const points = reverse
    ? forward.map((point) => ({ ...point, sourceTimeUs: span.startUs + last - point.sourceTimeUs }))
    : forward;
  writeCurve(ctx, item, source, points);
  return durationUs;
}

/** Holds the frame at item time atUs for holdUs, then plays on; the clip grows by holdUs. */
export function insertHold(ctx: EditDraft, item: ItemEntity, atUs: number, holdUs: number): void {
  const source = requireTimed(item);
  const points = curvePoints(item, source);
  const held = curveSourceAt(points, atUs);
  const resume = interpolationAt(points, atUs);
  writeCurve(ctx, item, source, [
    ...points.filter((point) => point.itemTimeUs < atUs),
    { itemTimeUs: atUs, sourceTimeUs: held, interpolation: 'hold' },
    { itemTimeUs: atUs + holdUs, sourceTimeUs: held, interpolation: resume },
    ...points
      .filter((point) => point.itemTimeUs > atUs)
      .map((point) => ({ ...point, itemTimeUs: point.itemTimeUs + holdUs })),
  ]);
}

/** Shows media deltaUs later (earlier when negative) without moving or resizing the clip. */
export function slipSource(ctx: EditDraft, item: ItemEntity, deltaUs: number): void {
  const source = mediaSource(item);
  if (!source || !isTimedMedia(item)) return;
  const range = sourceRangeOf(source);
  const points = pointsOf(source);
  if (points) {
    const times = points.map((point) => point.sourceTimeUs + deltaUs);
    checkSource(ctx, item, Math.min(...times), Math.max(...times), deltaUs > 0);
    const mapping = asObj(source.timeMapping)!;
    mapping.points = points.map((point) => ({ ...point, sourceTimeUs: point.sourceTimeUs + deltaUs }));
  } else {
    checkSource(ctx, item, range.startUs + deltaUs, range.startUs + range.durationUs + deltaUs, deltaUs > 0);
  }
  source.sourceRange = { startUs: range.startUs + deltaUs, durationUs: range.durationUs };
}

/** The clip's speed ramp for the summary; undefined at a constant speed. */
export function speedRampOf(item: ItemEntity): VideoSpeedRampPoint[] | undefined {
  const source = mediaSource(item);
  const points = source ? pointsOf(source) : undefined;
  if (!points || points.length < 2) return undefined;
  const ramp: VideoSpeedRampPoint[] = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index]!;
    const to = points[index + 1]!;
    const rate =
      from.interpolation === 'hold'
        ? 0
        : Number(
            (Math.abs(to.sourceTimeUs - from.sourceTimeUs) / Math.max(1, to.itemTimeUs - from.itemTimeUs)).toFixed(3),
          );
    if (ramp.at(-1)?.rate !== rate) ramp.push({ atUs: from.itemTimeUs, rate });
  }
  return ramp;
}

/**
 * The item-time ranges of a constant-speed clip that play the given media ranges, in clip order. Undefined for a
 * ramped clip, whose media time is not a straight line.
 */
export function itemRangesForSource(
  item: ItemEntity,
  sourceRanges: ReadonlyArray<{ startUs: number; endUs: number }>,
): Array<{ startUs: number; endUs: number }> | undefined {
  const source = mediaSource(item);
  const linear = source && linearMapping(source);
  if (!source || !linear) return undefined;
  const { startUs, durationUs } = sourceRangeOf(source);
  const rate = linear.num / linear.den;
  const toItem = (src: number) => Math.round((linear.reverse ? startUs + durationUs - src : src - startUs) / rate);
  return sourceRanges
    .map((range) => {
      const a = toItem(range.startUs);
      const b = toItem(range.endUs);
      return { startUs: Math.max(0, Math.min(a, b)), endUs: Math.min(item.range.durationUs, Math.max(a, b)) };
    })
    .filter((range) => range.endUs > range.startUs)
    .sort((a, b) => a.startUs - b.startUs);
}

/** The media window [start, end) of a constant-speed clip. */
export function sourceWindow(item: ItemEntity): { startUs: number; endUs: number } | undefined {
  const source = mediaSource(item);
  if (!source) return undefined;
  const { startUs, durationUs } = sourceSpan(item, source);
  return { startUs, endUs: startUs + durationUs };
}
