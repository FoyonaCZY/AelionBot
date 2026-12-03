// The project as the studio UI and the Bot see it: tracks of clip summaries, markers, the canvas colour and the
// export-time sound processing, read from the AelionSDK document.
import type { JsonObject } from '@aelionsdk/core';
import type { AelionProject, ItemEntity, SequenceEntity, TrackEntity } from '@aelionsdk/project-schema';
import type {
  VideoClipEffect,
  VideoClipKind,
  VideoClipMask,
  VideoClipStyle,
  VideoClipSummary,
  VideoClipTransitionRef,
  VideoKeyframe,
  VideoKeyframeProperty,
  VideoMarker,
  VideoProjectDetail,
  VideoTextBox,
  VideoTextStyle,
  VideoTrackSummary,
} from '../../../shared/types/video-studio-types';
import { clipAnimation, contractKeyframes, isAnimationValue, userVisual } from './video-animation';
import { layerOf } from './video-edit-content';
import { asNum, asObj, colorHex } from './video-edit-draft';
import { MASTERING_EXTENSION } from './video-edit-project';
import {
  effectIntensityFromParameters,
  presetForEffectDefinition,
  presetForTransitionDefinition,
} from './video-presets';
import { isReversed, linearRate, speedRampOf } from './video-timing';

function fromSdkTextStyle(raw: JsonObject | undefined): VideoTextStyle | undefined {
  if (!raw) return undefined;
  const families = Array.isArray(raw.fontFamilies) ? raw.fontFamilies : undefined;
  const style: VideoTextStyle = {};
  if (typeof families?.[0] === 'string') style.fontFamily = families[0];
  for (const key of [
    'fontSizePx',
    'fontWeight',
    'strokeWidthPx',
    'backgroundOpacity',
    'backgroundPaddingPx',
    'backgroundRadiusPx',
    'lineHeightPx',
    'letterSpacingPx',
  ] as const) {
    if (typeof raw[key] === 'number') style[key] = raw[key];
  }
  for (const key of ['fill', 'stroke', 'backgroundFill'] as const)
    if (typeof raw[key] === 'string') style[key] = raw[key];
  if (raw.fontStyle === 'normal' || raw.fontStyle === 'italic') style.fontStyle = raw.fontStyle;
  if (raw.align === 'start' || raw.align === 'center' || raw.align === 'end') style.align = raw.align;
  return style;
}

function vec(value: unknown): { x: number; y: number } | undefined {
  const obj = asObj(value);
  return obj && typeof obj.x === 'number' && typeof obj.y === 'number' ? { x: obj.x, y: obj.y } : undefined;
}

/** The picture settings that hold one value; animated ones are in the clip's keyframes instead. */
function clipStyle(visual: JsonObject | undefined): VideoClipStyle | undefined {
  if (!visual) return undefined;
  const transform = asObj(visual.transform);
  const style: VideoClipStyle = {};
  if (visual.fit === 'contain' || visual.fit === 'cover' || visual.fit === 'fill' || visual.fit === 'none') {
    style.fit = visual.fit;
  }
  const opacity = asNum(visual.opacity);
  if (opacity !== undefined) style.opacity = opacity;
  const position = vec(transform?.positionPx);
  if (position) style.positionPx = position;
  const anchor = vec(transform?.anchor);
  if (anchor) style.anchor = anchor;
  const scale = vec(transform?.scale);
  if (scale) style.scale = scale;
  const rotationDeg = asNum(transform?.rotationDeg);
  if (rotationDeg !== undefined) style.rotationDeg = rotationDeg;
  const crop = asObj(visual.crop);
  if (crop && !isAnimationValue(crop)) {
    style.crop = {
      left: asNum(crop.left, 0),
      top: asNum(crop.top, 0),
      right: asNum(crop.right, 0),
      bottom: asNum(crop.bottom, 0),
    };
  }
  if (typeof visual.blendMode === 'string') style.blendMode = visual.blendMode;
  return style;
}

function keyframesOf(visual: JsonObject | undefined, audio: JsonObject | undefined): VideoClipSummary['keyframes'] {
  const transform = asObj(visual?.transform);
  const sources: Array<[Exclude<VideoKeyframeProperty, 'effect'>, unknown]> = [
    ['opacity', visual?.opacity],
    ['position', transform?.positionPx],
    ['scale', transform?.scale],
    ['rotation', transform?.rotationDeg],
    ['anchor', transform?.anchor],
    ['crop', visual?.crop],
    ['gain', audio?.gainDb],
    ['pan', audio?.pan],
  ];
  const out: NonNullable<VideoClipSummary['keyframes']> = {};
  for (const [property, value] of sources) {
    const keyframes = contractKeyframes(value);
    if (keyframes) out[property] = keyframes;
  }
  return Object.keys(out).length ? out : undefined;
}

function effectsOf(project: Readonly<AelionProject>, item: ItemEntity): VideoClipEffect[] {
  const effects: VideoClipEffect[] = [];
  for (const id of item.materialInstanceIds) {
    const material = project.materialInstances[id];
    const preset = material && presetForEffectDefinition(asObj(material.definition));
    if (!material || !preset) continue;
    const params: Record<string, number> = {};
    const keyframes: Record<string, VideoKeyframe[]> = {};
    for (const [key, value] of Object.entries(material.parameters)) {
      if (typeof value === 'number' && Number.isFinite(value)) params[key] = value;
      const animated = contractKeyframes(value);
      if (animated) keyframes[key] = animated;
    }
    effects.push({
      id: material.id,
      preset,
      enabled: material.enabled,
      intensity: effectIntensityFromParameters(preset, material.parameters),
      params,
      ...(Object.keys(keyframes).length ? { keyframes } : {}),
    });
  }
  return effects;
}

function maskOf(visual: JsonObject | undefined): VideoClipMask | undefined {
  const mask = asObj(visual?.mask);
  if (typeof mask?.sourceItemId !== 'string') return undefined;
  return {
    sourceClipId: mask.sourceItemId,
    channel: mask.channel === 'luma' ? 'luma' : 'alpha',
    invert: mask.invert === true,
    featherPx: asNum(mask.featherPx, 0)!,
  };
}

function textOf(item: ItemEntity): { text?: string; textBox?: VideoTextBox; textStyle?: VideoTextStyle } {
  if (item.type !== 'caption' && item.type !== 'text') return {};
  const box = asObj(item.box);
  const textBox = box
    ? { x: asNum(box.x, 0)!, y: asNum(box.y, 0)!, width: asNum(box.width, 100)!, height: asNum(box.height, 40)! }
    : undefined;
  if (item.type === 'caption') {
    return {
      text: typeof item.text === 'string' ? item.text : '',
      ...(textBox ? { textBox } : {}),
      ...(asObj(item.style) ? { textStyle: fromSdkTextStyle(asObj(item.style)) } : {}),
    };
  }
  const paragraphs = Array.isArray(item.paragraphs) ? (item.paragraphs as JsonObject[]) : [];
  const runsOf = (paragraph: JsonObject) => (Array.isArray(paragraph.runs) ? (paragraph.runs as JsonObject[]) : []);
  const firstRun = paragraphs.flatMap(runsOf)[0];
  return {
    text: paragraphs
      .map((paragraph) =>
        runsOf(paragraph)
          .map((run) => String(run.text ?? ''))
          .join(''),
      )
      .join('\n'),
    ...(textBox ? { textBox } : {}),
    ...(firstRun ? { textStyle: fromSdkTextStyle(asObj(firstRun.style)) } : {}),
  };
}

function clipSummary(
  project: Readonly<AelionProject>,
  item: ItemEntity,
  transitionIn?: VideoClipTransitionRef,
  transitionOut?: VideoClipTransitionRef,
): VideoClipSummary {
  const source = asObj(item.source);
  const assetId = typeof source?.assetId === 'string' ? source.assetId : undefined;
  const sourceRange = asObj(source?.sourceRange);
  const audio = asObj(item.audio);
  const visual = userVisual(item);
  const rate = linearRate(item);
  const ramp = speedRampOf(item);
  const effects = effectsOf(project, item);
  const keyframes = keyframesOf(visual, audio);
  const animation = clipAnimation(item);
  const layer = layerOf(item);
  const mask = maskOf(visual);
  const linked = item.linkGroupId
    ? project.linkGroups[item.linkGroupId]?.itemIds.filter((id) => id !== item.id)
    : undefined;
  return {
    id: item.id,
    trackId: item.trackId,
    kind: item.type as VideoClipKind,
    ...(typeof item.name === 'string' ? { name: item.name } : {}),
    ...(assetId ? { assetId } : {}),
    startUs: item.range.startUs,
    durationUs: item.range.durationUs,
    ...(sourceRange ? { sourceStartUs: asNum(sourceRange.startUs, 0) } : {}),
    ...(sourceRange ? { sourceDurationUs: asNum(sourceRange.durationUs, item.range.durationUs) } : {}),
    ...(rate !== undefined ? { rate: Number(rate.toFixed(4)) } : {}),
    enabled: item.enabled,
    ...(visual ? { style: clipStyle(visual) } : {}),
    ...(asNum(audio?.gainDb) !== undefined ? { gainDb: asNum(audio?.gainDb) } : {}),
    ...(asNum(audio?.pan) !== undefined ? { pan: asNum(audio?.pan) } : {}),
    ...(asNum(audio?.fadeInUs) !== undefined ? { fadeInUs: asNum(audio?.fadeInUs) } : {}),
    ...(asNum(audio?.fadeOutUs) !== undefined ? { fadeOutUs: asNum(audio?.fadeOutUs) } : {}),
    ...textOf(item),
    ...(effects.length ? { effects } : {}),
    ...(transitionIn ? { transitionIn } : {}),
    ...(transitionOut ? { transitionOut } : {}),
    ...(isReversed(item) ? { reverse: true } : {}),
    ...(ramp ? { speedRamp: ramp } : {}),
    ...(audio?.pitchPolicy === 'preserve' ? { preservePitch: true } : {}),
    ...(keyframes ? { keyframes } : {}),
    ...(animation ? { animation } : {}),
    ...(layer ? { layer } : {}),
    ...(mask ? { mask } : {}),
    ...(linked?.length ? { linkedClipIds: linked } : {}),
  };
}

export function trackSummaries(project: Readonly<AelionProject>, seq: Readonly<SequenceEntity>): VideoTrackSummary[] {
  const transitionIn = new Map<string, VideoClipTransitionRef>();
  const transitionOut = new Map<string, VideoClipTransitionRef>();
  for (const tr of Object.values(project.transitions)) {
    const material = project.materialInstances[tr.materialInstanceId];
    const preset = presetForTransitionDefinition(asObj(material?.definition)) ?? 'cross-dissolve';
    const ref: VideoClipTransitionRef = { id: tr.id, preset, durationUs: tr.range.durationUs };
    transitionOut.set(tr.fromItemId, ref);
    transitionIn.set(tr.toItemId, ref);
  }
  return seq.trackIds
    .map((id) => project.tracks[id])
    .filter((track): track is TrackEntity => Boolean(track))
    .map((track) => ({
      id: track.id,
      kind: track.kind,
      name: typeof track.name === 'string' ? track.name : track.id,
      ...(track.role ? { role: track.role } : {}),
      enabled: track.enabled,
      locked: track.locked,
      ...(track.audio ? { muted: track.audio.muted } : {}),
      ...(track.audio?.solo !== undefined ? { solo: track.audio.solo } : {}),
      ...(asNum(track.audio?.gainDb) !== undefined ? { gainDb: asNum(track.audio?.gainDb) } : {}),
      ...(asNum(track.audio?.pan) !== undefined ? { pan: asNum(track.audio?.pan) } : {}),
      clips: track.itemIds
        .map((id) => project.items[id])
        .filter((item): item is ItemEntity => Boolean(item))
        .map((item) => clipSummary(project, item, transitionIn.get(item.id), transitionOut.get(item.id))),
    }));
}

/** Sequence markers and clip markers, in sequence time and time order. */
export function markersOf(project: Readonly<AelionProject>, seq: Readonly<SequenceEntity>): VideoMarker[] {
  const out: VideoMarker[] = [];
  for (const id of seq.markerIds) {
    const marker = project.markers[id];
    if (!marker) continue;
    const owner = marker.owner.type === 'item' ? project.items[marker.owner.id] : undefined;
    if (marker.owner.type === 'item' && !owner) continue;
    const note = asObj(marker.payload)?.note;
    out.push({
      id: marker.id,
      timeUs: marker.timeUs + (owner?.range.startUs ?? 0),
      durationUs: marker.durationUs,
      ...(marker.label !== undefined ? { label: marker.label } : {}),
      ...(marker.color !== undefined ? { color: marker.color } : {}),
      ...(typeof note === 'string' ? { note } : {}),
      ...(owner ? { clipId: owner.id } : {}),
    });
  }
  return out.sort((a, b) => a.timeUs - b.timeUs || a.id.localeCompare(b.id));
}

export function backgroundColorOf(seq: Readonly<SequenceEntity>): string | undefined {
  return colorHex(seq.format.backgroundColor);
}

/** Ducking (its rules merged into one) and loudness normalization set for export. */
export function masteringOf(seq: Readonly<SequenceEntity>): VideoProjectDetail['mastering'] {
  const mastering = asObj(asObj(seq.extensions)?.[MASTERING_EXTENSION]);
  if (!mastering) return undefined;
  const rules = Array.isArray(mastering.ducking) ? (mastering.ducking as JsonObject[]) : [];
  const ids = (rule: JsonObject, key: string) =>
    Array.isArray(rule[key]) ? (rule[key] as unknown[]).filter((id): id is string => typeof id === 'string') : [];
  const out: NonNullable<VideoProjectDetail['mastering']> = {};
  if (rules.length) {
    out.ducking = {
      programTrackIds: [...new Set(rules.flatMap((rule) => ids(rule, 'programTrackIds')))],
      sidechainTrackIds: [...new Set(rules.flatMap((rule) => ids(rule, 'sidechainTrackIds')))],
      reductionDb: asNum(rules[0]!.reductionDb, -12)!,
    };
  }
  const targetLufs = asNum(mastering.targetLufs);
  if (targetLufs !== undefined) out.loudness = { targetLufs };
  return out.ducking || out.loudness ? out : undefined;
}
