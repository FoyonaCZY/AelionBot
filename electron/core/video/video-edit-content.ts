// What a clip shows and how: text and captions, transitions, effects, keyframes, animation presets, picture and sound
// settings, built-in layers (solid, gradient, shapes, adjustment) and masks.
import type { JsonObject, JsonValue } from '@aelionsdk/core';
import type { ItemEntity, MaterialInstanceEntity, TransitionEntity } from '@aelionsdk/project-schema';
import { parseSrt, parseWebVtt } from '@aelionsdk/render-ir';
import { AppError } from '../../../shared/errors';
import type {
  VideoClipStyle,
  VideoEditOperation,
  VideoKeyframe,
  VideoLayerProperties,
  VideoSubtitleCue,
  VideoTextBox,
  VideoTextStyle,
} from '../../../shared/types/video-studio-types';
import { videoEffectSpec } from '../../../shared/video/video-effects-catalog';
import { isAnimationValue, itemAnimation, sdkKeyframe, setAnimationPresets, writeAnimatable } from './video-animation';
import {
  asNum,
  asObj,
  assertHexColor,
  clamp,
  colorHex,
  colorValue,
  endOf,
  safeIntUs,
  STANDARD_TRACK_IDS,
  type EditDraft,
} from './video-edit-draft';
import {
  effectMaterialSpec,
  presetForEffectDefinition,
  transitionDefinitionForPreset,
  VIDEO_TRANSITION_PRESETS,
} from './video-presets';

type Op<K extends VideoEditOperation['op']> = Extract<VideoEditOperation, { op: K }>;

const VALID_BLEND_MODES = new Set([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
]);

const clampCrop = (value: number | undefined) => clamp(value ?? 0, 0, 1);

export function makeDefaultVisual(
  width: number,
  height: number,
  style?: Partial<VideoClipStyle>,
  defaultFit = 'contain',
): JsonObject {
  return {
    fit: style?.fit ?? defaultFit,
    transform: {
      positionPx: style?.positionPx
        ? { x: style.positionPx.x, y: style.positionPx.y }
        : { x: width / 2, y: height / 2 },
      anchor: style?.anchor ? { x: style.anchor.x, y: style.anchor.y } : { x: 0.5, y: 0.5 },
      scale: style?.scale ? { x: style.scale.x, y: style.scale.y } : { x: 1, y: 1 },
      rotationDeg: style?.rotationDeg ?? 0,
      skewDeg: { x: 0, y: 0 },
    },
    crop: {
      left: clampCrop(style?.crop?.left),
      top: clampCrop(style?.crop?.top),
      right: clampCrop(style?.crop?.right),
      bottom: clampCrop(style?.crop?.bottom),
    },
    opacity: style?.opacity !== undefined ? clamp(style.opacity, 0, 1) : 1,
    blendMode: style?.blendMode && VALID_BLEND_MODES.has(style.blendMode) ? style.blendMode : 'normal',
  };
}

function partialSdkTextStyle(style: Partial<VideoTextStyle>): JsonObject {
  const out: JsonObject = {};
  if (style.fontFamily !== undefined) out.fontFamilies = [style.fontFamily];
  for (const key of [
    'fontSizePx',
    'fontWeight',
    'fontStyle',
    'fill',
    'stroke',
    'strokeWidthPx',
    'align',
    'backgroundFill',
    'backgroundOpacity',
    'backgroundPaddingPx',
    'backgroundRadiusPx',
    'lineHeightPx',
    'letterSpacingPx',
  ] as const) {
    if (style[key] !== undefined) out[key] = style[key];
  }
  return out;
}

function toSdkTextStyle(style?: Partial<VideoTextStyle>, isCaption = false): JsonObject {
  const base: JsonObject = isCaption
    ? {
        fontFamilies: ['sans-serif'],
        fontSizePx: 42,
        fontWeight: 600,
        fill: '#ffffff',
        stroke: '#000000',
        strokeWidthPx: 2,
        align: 'center',
      }
    : { fontFamilies: ['sans-serif'], fontSizePx: 56, fontWeight: 700, fill: '#ffffff', align: 'center' };
  return style ? { ...base, ...partialSdkTextStyle(style) } : base;
}

function defaultBox(width: number, height: number, role: 'text' | 'caption'): VideoTextBox {
  return role === 'caption'
    ? {
        x: Math.round(width * 0.08),
        y: Math.round(height * 0.76),
        width: Math.round(width * 0.84),
        height: Math.round(height * 0.18),
      }
    : {
        x: Math.round(width * 0.1),
        y: Math.round(height * 0.12),
        width: Math.round(width * 0.8),
        height: Math.round(height * 0.24),
      };
}

function checkedBox(box: VideoTextBox): JsonObject {
  return { x: box.x, y: box.y, width: Math.max(1, box.width), height: Math.max(1, box.height) };
}

// Text and captions ---------------------------------------------------------------------------------------------

export function addText(ctx: EditDraft, op: Op<'add_text'>): void {
  const role = op.role ?? 'text';
  const range = { startUs: safeIntUs(op.startUs, 'startUs', 0), durationUs: safeIntUs(op.durationUs, 'durationUs', 1) };
  const track =
    role === 'caption'
      ? ctx.trackFor(op.trackId, 'caption', STANDARD_TRACK_IDS.captions)
      : ctx.freeTrackFor(
          op.trackId,
          'visual',
          STANDARD_TRACK_IDS.videoOverlay,
          range.startUs,
          range.startUs + range.durationUs,
        );
  const id = ctx.claimId(op.clipId, `clip_${role}`);
  const box = checkedBox(op.box ?? defaultBox(ctx.width, ctx.height, role));
  const style = toSdkTextStyle(op.style, role === 'caption');
  const visual = makeDefaultVisual(ctx.width, ctx.height, op.clipStyle, 'none');
  ctx.insertItem(
    role === 'caption'
      ? {
          id,
          trackId: track.id,
          type: 'caption',
          enabled: true,
          range,
          text: op.text,
          box,
          style,
          overflow: 'auto-fit',
          visual,
          materialInstanceIds: [],
        }
      : {
          id,
          trackId: track.id,
          type: 'text',
          enabled: true,
          range,
          box,
          overflow: 'auto-fit',
          writingMode: 'horizontal-tb',
          paragraphs: [{ style: {}, runs: [{ text: op.text, style }] }],
          visual,
          materialInstanceIds: [],
        },
  );
}

/**
 * Replaces a text's words while keeping its runs' styles: the unchanged beginning and end keep their runs, and the
 * new words go into the run where the change starts. Paragraphs become lines of one paragraph.
 */
function replaceRunText(paragraphs: JsonObject[], text: string): JsonObject[] {
  const runs: JsonObject[] = [];
  paragraphs.forEach((paragraph, index) => {
    const own = (Array.isArray(paragraph.runs) ? (paragraph.runs as JsonObject[]) : []).map((run) => ({ ...run }));
    if (index < paragraphs.length - 1) {
      if (own.length) own[own.length - 1]!.text = `${String(own.at(-1)!.text ?? '')}\n`;
      else own.push({ text: '\n', style: {} });
    }
    runs.push(...own);
  });
  if (!runs.length) runs.push({ text: '', style: toSdkTextStyle(undefined, false) });
  const old = runs.map((run) => String(run.text ?? '')).join('');
  if (old === text) return paragraphs;
  let prefix = 0;
  while (prefix < old.length && prefix < text.length && old[prefix] === text[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < old.length - prefix &&
    suffix < text.length - prefix &&
    old[old.length - 1 - suffix] === text[text.length - 1 - suffix]
  )
    suffix += 1;
  const removeEnd = old.length - suffix;
  const insert = text.slice(prefix, text.length - suffix);
  // New words continue the run of the character before them, as typing does.
  let target = 0;
  for (let index = 0, at = 0; index < runs.length; index += 1) {
    const length = String(runs[index]!.text ?? '').length;
    if (prefix > at && prefix <= at + length) {
      target = index;
      break;
    }
    at += length;
  }
  let at = 0;
  runs.forEach((run, index) => {
    const value = String(run.text ?? '');
    const start = at;
    at += value.length;
    const head = value.slice(0, clamp(prefix - start, 0, value.length));
    const tail = value.slice(clamp(removeEnd - start, 0, value.length));
    run.text = `${head}${index === target ? insert : ''}${tail}`;
  });
  const kept = runs.filter((run, index) => String(run.text).length > 0 || index === 0);
  return [{ style: asObj(paragraphs[0]?.style) ?? {}, runs: kept }];
}

export function updateText(ctx: EditDraft, op: Op<'update_text'>): void {
  const item = ctx.editableItem(op.clipId);
  if (item.type !== 'text' && item.type !== 'caption') {
    throw new AppError('video.invalid_operation', `片段 ${op.clipId} 不是文本或字幕`);
  }
  if (op.box) {
    const prev = (asObj(item.box) ?? defaultBox(ctx.width, ctx.height, item.type)) as unknown as VideoTextBox;
    item.box = checkedBox({
      x: op.box.x ?? prev.x,
      y: op.box.y ?? prev.y,
      width: op.box.width ?? prev.width,
      height: op.box.height ?? prev.height,
    });
  }
  const patch = op.style ? partialSdkTextStyle(op.style) : undefined;
  if (item.type === 'caption') {
    if (op.text !== undefined) item.text = op.text;
    if (patch) item.style = { ...asObj(item.style), ...patch };
    return;
  }
  let paragraphs = Array.isArray(item.paragraphs) ? (item.paragraphs as JsonObject[]) : [];
  if (op.text !== undefined) paragraphs = replaceRunText(paragraphs, op.text);
  if (patch) {
    paragraphs = paragraphs.map((paragraph) => ({
      ...paragraph,
      runs: (Array.isArray(paragraph.runs) ? (paragraph.runs as JsonObject[]) : []).map((run) => ({
        ...run,
        style: { ...asObj(run.style), ...patch },
      })),
    }));
  }
  item.paragraphs = paragraphs;
}

export function importSubtitles(ctx: EditDraft, op: Op<'import_subtitles'>): void {
  const track = ctx.trackFor(op.trackId, 'caption', STANDARD_TRACK_IDS.captions);
  let cues: VideoSubtitleCue[];
  if (op.cues && op.cues.length > 0) {
    cues = op.cues.map((cue) => ({
      startUs: safeIntUs(cue.startUs, 'cue.startUs', 0),
      endUs: safeIntUs(cue.endUs, 'cue.endUs', 1),
      text: String(cue.text ?? ''),
    }));
  } else if (typeof op.content === 'string' && op.content.trim()) {
    const vtt = op.format === 'vtt' || op.content.trimStart().startsWith('WEBVTT');
    cues = (vtt ? parseWebVtt(op.content) : parseSrt(op.content)).map((c) => ({
      startUs: c.startUs,
      endUs: c.endUs,
      text: c.text,
    }));
  } else {
    throw new AppError('video.invalid_operation', 'import_subtitles 需要提供 content 或 cues');
  }
  if (op.replaceExisting) for (const id of track.itemIds) ctx.deleteItem(id);

  // A caption that starts in a pause of the voiceover starts when the voice does.
  const silences = trackSilences(ctx, STANDARD_TRACK_IDS.audioVoice);
  const box = checkedBox(op.box ?? defaultBox(ctx.width, ctx.height, 'caption'));
  const style = toSdkTextStyle(op.style, true);
  let prevEndUs = 0;
  for (const cue of cues.filter((c) => c.endUs > c.startUs && c.text.trim()).sort((a, b) => a.startUs - b.startUs)) {
    let startUs = cue.startUs;
    for (const silence of silences) {
      if (silence.startUs <= startUs && startUs < silence.endUs && silence.endUs < cue.endUs) {
        startUs = silence.endUs;
        ctx.warnings.push(`Aligned caption start from ${cue.startUs}us to ${startUs}us past silence`);
      }
    }
    if (startUs < prevEndUs) {
      startUs = prevEndUs;
      if (cue.endUs <= startUs) continue;
      ctx.warnings.push(`Adjusted overlapping caption cue to start at ${startUs}us`);
    }
    const durationUs = Math.max(1, cue.endUs - startUs);
    prevEndUs = startUs + durationUs;
    ctx.insertItem({
      id: ctx.newId('cap'),
      trackId: track.id,
      type: 'caption',
      enabled: true,
      range: { startUs, durationUs },
      text: cue.text.trim(),
      box: { ...box },
      style: { ...style },
      overflow: 'auto-fit',
      visual: makeDefaultVisual(ctx.width, ctx.height, undefined, 'none'),
      materialInstanceIds: [],
    });
  }
}

/** The silences of a track's clips in sequence time, at each clip's speed. */
function trackSilences(ctx: EditDraft, trackId: string): Array<{ startUs: number; endUs: number }> {
  const track = ctx.doc.tracks[trackId];
  if (!track) return [];
  const ranges: Array<{ startUs: number; endUs: number }> = [];
  for (const item of ctx.itemsOn(track)) {
    const source = asObj(item.source);
    const assetId = typeof source?.assetId === 'string' ? source.assetId : undefined;
    const silences = assetId ? ctx.assets[assetId]?.probe?.silences : undefined;
    const mapping = asObj(source?.timeMapping);
    if (!silences?.length || mapping?.type !== 'linear' || mapping.reverse) continue;
    const rate = asObj(mapping.rate);
    const speed = asNum(rate?.numerator, 1)! / (asNum(rate?.denominator, 1)! || 1);
    const srcStart = asNum(asObj(source?.sourceRange)?.startUs, 0)!;
    const srcEnd = srcStart + asNum(asObj(source?.sourceRange)?.durationUs, item.range.durationUs * speed)!;
    for (const seg of silences) {
      const start = Math.max(srcStart, seg.startUs);
      const end = Math.min(srcEnd, seg.endUs);
      if (end > start) {
        ranges.push({
          startUs: item.range.startUs + Math.round((start - srcStart) / speed),
          endUs: item.range.startUs + Math.round((end - srcStart) / speed),
        });
      }
    }
  }
  return ranges;
}

// Transitions ---------------------------------------------------------------------------------------------------

export function setTransition(ctx: EditDraft, op: Op<'set_transition'>): void {
  const from = ctx.item(op.fromClipId);
  const to = ctx.item(op.toClipId);
  if (from.trackId !== to.trackId) throw new AppError('video.invalid_operation', '转场两端片段必须位于同一轨道');
  const track = ctx.editableTrackOf(from);
  for (const existing of Object.values(ctx.doc.transitions)) {
    const pair = [existing.fromItemId, existing.toItemId];
    if (pair.includes(from.id) && pair.includes(to.id)) ctx.removeTransition(existing.id);
  }
  const earlier = from.range.startUs <= to.range.startUs ? from : to;
  const later = earlier === from ? to : from;

  // The mixer has no sound transitions: two sounds cross-fade by fading out and in.
  if (track.kind === 'audio') {
    const out = asObj(earlier.audio);
    const into = asObj(later.audio);
    if (!out || !into) throw new AppError('video.no_sound', '转场两端都必须是声音片段');
    if (op.preset === null) {
      delete out.fadeOutUs;
      delete into.fadeInUs;
      return;
    }
    const requested = op.durationUs ?? VIDEO_TRANSITION_PRESETS[op.preset]?.defaultDurationUs ?? 500_000;
    const durationUs = Math.min(
      safeIntUs(requested, 'durationUs', 1),
      earlier.range.durationUs,
      later.range.durationUs,
    );
    out.fadeOutUs = durationUs;
    into.fadeInUs = durationUs;
    ctx.warnings.push('Sound clips cross-fade with a fade-out and a fade-in rather than a transition');
    return;
  }
  if (op.preset === null) return;
  const presetMeta = VIDEO_TRANSITION_PRESETS[op.preset];
  if (!presetMeta) throw new AppError('video.invalid_operation', `不支持的转场预设：${String(op.preset)}`);
  const maxUs = Math.max(1, Math.min(earlier.range.durationUs, later.range.durationUs));
  const durationUs = Math.min(safeIntUs(op.durationUs ?? presetMeta.defaultDurationUs, 'durationUs', 1), maxUs);
  const earlierEnd = endOf(earlier);
  const overlapStart = Math.max(earlier.range.startUs, later.range.startUs);
  const overlapEnd = Math.min(earlierEnd, endOf(later));
  const cutUs = overlapEnd > overlapStart ? Math.round((overlapStart + overlapEnd) / 2) : earlierEnd;
  const startUs = Math.max(0, cutUs - Math.floor(durationUs / 2));
  // A transition blends two clips at their cut: they have to meet, or come close enough for it to span the gap.
  const crowded = track.itemIds.some((id) => {
    const other = id === from.id || id === to.id ? undefined : ctx.doc.items[id];
    return Boolean(other && other.range.startUs >= earlierEnd && other.range.startUs < later.range.startUs);
  });
  if (later.range.startUs - earlierEnd > durationUs || crowded) {
    throw new AppError('video.clips_not_adjacent', '转场只能加在相邻的两个片段之间：这两个片段中间隔着空白或别的片段');
  }
  for (const other of Object.values(ctx.doc.transitions)) {
    if (other.sequenceId !== ctx.seqId || ctx.doc.tracks[other.trackId]?.kind === 'audio') continue;
    if (startUs < other.range.startUs + other.range.durationUs && startUs + durationUs > other.range.startUs) {
      throw new AppError('video.invalid_operation', '同一序列中两个视觉转场的时间范围不能重叠');
    }
  }
  const material: MaterialInstanceEntity = {
    id: ctx.newId('mat_tr'),
    definition: transitionDefinitionForPreset(op.preset) as unknown as JsonObject,
    enabled: true,
    previewPolicy: 'required',
    parameters: {},
  };
  const transition: TransitionEntity = {
    id: ctx.newId('tr'),
    sequenceId: ctx.seqId,
    trackId: track.id,
    kind: 'visual',
    fromItemId: earlier.id,
    toItemId: later.id,
    range: { startUs, durationUs },
    materialInstanceId: material.id,
  };
  ctx.doc.materialInstances[material.id] = material;
  ctx.doc.transitions[transition.id] = transition;
  ctx.seq.transitionIds.push(transition.id);
}

// Effects -------------------------------------------------------------------------------------------------------

function requirePicture(item: ItemEntity, what: string): JsonObject {
  const visual = asObj(item.visual);
  if (!visual || item.type === 'audio' || item.type === 'gap') {
    throw new AppError('video.not_visual', `片段 ${item.id} 没有画面，不能${what}`);
  }
  return visual;
}

function effectOf(ctx: EditDraft, item: ItemEntity, effectId: string): MaterialInstanceEntity {
  const material = item.materialInstanceIds.includes(effectId) ? ctx.doc.materialInstances[effectId] : undefined;
  if (!material) throw new AppError('video.effect_not_found', `片段 ${item.id} 上没有效果 ${effectId}`);
  return material;
}

export function setEffect(ctx: EditDraft, op: Op<'set_effect'>): void {
  const item = ctx.editableItem(op.clipId);
  requirePicture(item, '加效果');
  const spec = videoEffectSpec(op.preset);
  if (!spec) throw new AppError('video.invalid_operation', `不支持的效果：${String(op.preset)}`);
  let material: MaterialInstanceEntity | undefined;
  if (op.effectId) {
    material = effectOf(ctx, item, op.effectId);
    const preset = presetForEffectDefinition(asObj(material.definition));
    if (preset !== op.preset && !op.remove) {
      throw new AppError('video.invalid_operation', `效果 ${op.effectId} 是 ${String(preset)}，不是 ${op.preset}`);
    }
  } else {
    material = item.materialInstanceIds
      .map((id) => ctx.doc.materialInstances[id])
      .find((mat) => mat && presetForEffectDefinition(asObj(mat.definition)) === op.preset);
  }
  if (op.remove) {
    if (material) {
      item.materialInstanceIds = item.materialInstanceIds.filter((id) => id !== material!.id);
      delete ctx.doc.materialInstances[material.id];
    }
    return;
  }
  if (!material) {
    const full = effectMaterialSpec(op.preset, {
      ...(op.intensity !== undefined ? { intensity: op.intensity } : {}),
      ...(op.params ? { params: op.params } : {}),
      width: ctx.width,
      height: ctx.height,
    });
    const id = ctx.newId('mat_fx');
    ctx.doc.materialInstances[id] = {
      id,
      definition: full.definition as unknown as JsonObject,
      enabled: op.enabled ?? true,
      previewPolicy: 'required',
      parameters: full.parameters,
    };
    item.materialInstanceIds.push(id);
    return;
  }
  if (op.enabled !== undefined) material.enabled = op.enabled;
  if (op.intensity === undefined && !op.params) return;
  // Only what the request names changes: a strength sets the parameters it drives, named parameters set theirs,
  // and the rest (keyframed ones included) stay. The canvas-size parameters always follow the canvas.
  const canvas = { width: ctx.width, height: ctx.height };
  const driven = new Set<string>();
  if (op.intensity !== undefined) {
    const low = effectMaterialSpec(op.preset, { ...canvas, intensity: 0 }).parameters;
    const high = effectMaterialSpec(op.preset, { ...canvas, intensity: 1 }).parameters;
    for (const key of Object.keys(high)) if (low[key] !== high[key]) driven.add(key);
  }
  const hidden = new Set(spec.params.filter((param) => param.hidden).map((param) => param.id));
  const kept: Record<string, number> = {};
  for (const [key, value] of Object.entries(material.parameters)) {
    if (typeof value === 'number' && !driven.has(key) && !hidden.has(key)) kept[key] = value;
  }
  const next = effectMaterialSpec(op.preset, {
    ...canvas,
    ...(op.intensity !== undefined ? { intensity: op.intensity } : {}),
    params: { ...kept, ...op.params },
  }).parameters;
  for (const [key, value] of Object.entries(material.parameters)) {
    if (isAnimationValue(value) && !driven.has(key) && !(op.params && key in op.params)) next[key] = value;
  }
  material.parameters = next;
}

export function reorderEffect(ctx: EditDraft, op: Op<'reorder_effect'>): void {
  const item = ctx.editableItem(op.clipId);
  effectOf(ctx, item, op.effectId);
  const rest = item.materialInstanceIds.filter((id) => id !== op.effectId);
  rest.splice(clamp(Math.round(op.index), 0, rest.length), 0, op.effectId);
  item.materialInstanceIds = rest;
}

// Keyframes -----------------------------------------------------------------------------------------------------

const VISUAL_PATHS = {
  opacity: ['opacity'],
  position: ['transform', 'positionPx'],
  scale: ['transform', 'scale'],
  rotation: ['transform', 'rotationDeg'],
  anchor: ['transform', 'anchor'],
  crop: ['crop'],
} as const;

const PRESET_PROP = { opacity: 'opacity', position: 'positionPx', scale: 'scale', rotation: 'rotationDeg' } as const;

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError('video.invalid_operation', `${label} 必须是数字`);
  }
  return value;
}

/** A keyframe value checked against what the property holds. */
function keyframeValue(
  property: VideoKeyframe['value'] | undefined,
  kind: 'number' | 'vec' | 'crop',
  range: [number, number] | undefined,
  fallbackCrop: JsonObject,
): JsonValue {
  if (kind === 'number') {
    const n = finite(property, 'value');
    return range ? clamp(n, range[0], range[1]) : n;
  }
  const obj = asObj(property);
  if (!obj) throw new AppError('video.invalid_operation', 'value 必须是对象');
  if (kind === 'vec') return { x: finite(obj.x, 'value.x'), y: finite(obj.y, 'value.y') };
  const side = (key: string) => clamp(asNum(obj[key], asNum(fallbackCrop[key], 0))!, 0, 1);
  return { left: side('left'), top: side('top'), right: side('right'), bottom: side('bottom') };
}

/** The animation from the request's keyframes, or (for an empty list) the value it holds still at. */
function keyframesToValue(
  keyframes: readonly VideoKeyframe[],
  current: JsonValue | undefined,
  convert: (value: VideoKeyframe['value']) => JsonValue,
): JsonValue | undefined {
  if (!keyframes.length) {
    return isAnimationValue(current) ? current.animation.keyframes[0]!.value : current;
  }
  const sorted = [...keyframes].sort((a, b) => a.timeUs - b.timeUs);
  return itemAnimation(
    sorted.map((keyframe, index) => {
      const timeUs = safeIntUs(keyframe.timeUs, `keyframes[${index}].timeUs`, 0);
      if (index > 0 && Math.round(sorted[index - 1]!.timeUs) === timeUs) {
        throw new AppError('video.invalid_operation', '关键帧时间戳不能重复');
      }
      return sdkKeyframe(timeUs, convert(keyframe.value), keyframe.interpolation ?? 'linear');
    }),
  );
}

export function setKeyframes(ctx: EditDraft, op: Op<'set_keyframes'>): void {
  const item = ctx.editableItem(op.clipId);
  const property = op.property;
  if (!Array.isArray(op.keyframes)) throw new AppError('video.invalid_operation', 'keyframes 必须是数组');

  if (property === 'gain' || property === 'pan') {
    // A video's picture has no sound of its own: its sound's volume and pan are set.
    const targets = asObj(item.audio) ? [item] : ctx.editableMembers(item).filter((member) => asObj(member.audio));
    if (!targets.length)
      throw new AppError(
        'video.no_sound',
        `片段没有声音，不能调整${property === 'gain' ? '音量' : '声像'}：${item.id}`,
      );
    for (const target of targets) {
      const audio = asObj(target.audio)!;
      const field = property === 'gain' ? 'gainDb' : 'pan';
      const range: [number, number] = property === 'gain' ? [-96, 36] : [-1, 1];
      const next = keyframesToValue(op.keyframes, audio[field], (v) => keyframeValue(v, 'number', range, {}));
      if (next !== undefined) audio[field] = next;
    }
    return;
  }

  if (property === 'effect') {
    if (!op.effectId || !op.param) throw new AppError('video.invalid_operation', '效果关键帧需要 effectId 和 param');
    const material = effectOf(ctx, item, op.effectId);
    const preset = presetForEffectDefinition(asObj(material.definition));
    const spec = preset ? videoEffectSpec(preset)?.params.find((param) => param.id === op.param) : undefined;
    if (preset && videoEffectSpec(preset) && !spec) {
      throw new AppError('video.invalid_operation', `效果 ${preset} 没有参数 ${op.param}`);
    }
    const next = keyframesToValue(op.keyframes, material.parameters[op.param], (v) =>
      keyframeValue(v, 'number', spec ? [spec.min, spec.max] : undefined, {}),
    );
    material.parameters = { ...material.parameters, ...(next !== undefined ? { [op.param]: next } : {}) };
    return;
  }

  const visual = requirePicture(item, '加关键帧');
  const path = VISUAL_PATHS[property];
  if (!path) throw new AppError('video.invalid_operation', `不支持的关键帧属性：${String(property)}`);
  const kind = property === 'opacity' || property === 'rotation' ? 'number' : property === 'crop' ? 'crop' : 'vec';
  const holder = path.length === 2 ? (asObj(visual.transform) ?? (visual.transform = {})) : visual;
  const key = path.at(-1)!;
  const current = holder[key];
  const staticCrop = asObj(visual.crop) && !isAnimationValue(visual.crop) ? asObj(visual.crop)! : {};
  const next = keyframesToValue(op.keyframes, current, (v) =>
    keyframeValue(v, kind, property === 'opacity' ? [0, 1] : undefined, staticCrop),
  );
  if (next === undefined) return;
  if (property in PRESET_PROP) writeAnimatable(ctx, item, PRESET_PROP[property as keyof typeof PRESET_PROP], next);
  else holder[key] = next;
}

export function setAnimation(ctx: EditDraft, op: Op<'set_animation'>): void {
  const item = ctx.editableItem(op.clipId);
  setAnimationPresets(ctx, item, {
    ...(op.in !== undefined ? { in: op.in } : {}),
    ...(op.out !== undefined ? { out: op.out } : {}),
    ...(op.loop !== undefined ? { loop: op.loop } : {}),
  });
}

// Clip settings -------------------------------------------------------------------------------------------------

export function setClipStyle(ctx: EditDraft, op: Op<'set_clip_style'>): void {
  const item = ctx.editableItem(op.clipId);
  if (op.name !== undefined) {
    const name = op.name.trim().slice(0, 256);
    if (name) item.name = name;
    else delete item.name;
  }
  if (op.enabled !== undefined) for (const member of ctx.editableMembers(item)) member.enabled = op.enabled;
  const visual = asObj(item.visual);
  const style = op.style;
  if (visual && style) {
    if (style.fit !== undefined) visual.fit = style.fit;
    if (style.opacity !== undefined) writeAnimatable(ctx, item, 'opacity', clamp(style.opacity, 0, 1));
    if (style.blendMode !== undefined && VALID_BLEND_MODES.has(style.blendMode)) visual.blendMode = style.blendMode;
    if (style.crop !== undefined) {
      const prev = asObj(visual.crop) && !isAnimationValue(visual.crop) ? asObj(visual.crop)! : {};
      visual.crop = {
        left: clamp(style.crop.left ?? asNum(prev.left, 0)!, 0, 1),
        top: clamp(style.crop.top ?? asNum(prev.top, 0)!, 0, 1),
        right: clamp(style.crop.right ?? asNum(prev.right, 0)!, 0, 1),
        bottom: clamp(style.crop.bottom ?? asNum(prev.bottom, 0)!, 0, 1),
      };
    }
    const transform = asObj(visual.transform) ?? (visual.transform = {});
    if (style.positionPx) writeAnimatable(ctx, item, 'positionPx', { x: style.positionPx.x, y: style.positionPx.y });
    if (style.anchor) transform.anchor = { x: style.anchor.x, y: style.anchor.y };
    if (style.scale) writeAnimatable(ctx, item, 'scale', { x: style.scale.x, y: style.scale.y });
    if (style.rotationDeg !== undefined) writeAnimatable(ctx, item, 'rotationDeg', style.rotationDeg);
  }

  // A video's picture has no sound of its own: its volume, pan and fades are its sound's.
  const sounds = asObj(item.audio) ? [item] : ctx.editableMembers(item).filter((member) => asObj(member.audio));
  const soundOnly =
    op.rate === undefined && !Object.keys(op.style ?? {}).length && op.enabled === undefined && op.name === undefined;
  const wantsSound = [op.gainDb, op.pan, op.fadeInUs, op.fadeOutUs].some((value) => value !== undefined);
  if (!sounds.length && soundOnly && wantsSound) {
    throw new AppError('video.no_sound', `片段没有声音，不能调整音量或淡入淡出：${op.clipId}`);
  }
  for (const sound of sounds) {
    const audio = asObj(sound.audio)!;
    if (op.gainDb !== undefined) audio.gainDb = clamp(finite(op.gainDb, 'gainDb'), -96, 36);
    if (op.pan !== undefined) audio.pan = clamp(finite(op.pan, 'pan'), -1, 1);
    if (op.fadeInUs !== undefined)
      audio.fadeInUs = Math.min(sound.range.durationUs, safeIntUs(op.fadeInUs, 'fadeInUs', 0));
    if (op.fadeOutUs !== undefined)
      audio.fadeOutUs = Math.min(sound.range.durationUs, safeIntUs(op.fadeOutUs, 'fadeOutUs', 0));
  }
}

// Layers and masks ----------------------------------------------------------------------------------------------

const LAYER_TYPES: Record<VideoLayerProperties['layer'], ItemEntity['type']> = {
  solid: 'generator',
  gradient: 'generator',
  rectangle: 'shape',
  ellipse: 'shape',
  adjustment: 'adjustment',
};

/** The layer-specific fields of a solid, gradient, shape or adjustment clip. */
function layerFields(ctx: EditDraft, props: VideoLayerProperties, previous?: VideoLayerProperties): JsonObject {
  const merged = { ...previous, ...props };
  switch (props.layer) {
    case 'solid':
      return { generator: { kind: 'solid', colors: [colorValue(merged.color ?? '#000000')] } };
    case 'gradient': {
      const colors = merged.colors ?? ['#000000', '#FFFFFF'];
      if (!Array.isArray(colors) || colors.length < 2 || colors.length > 16) {
        throw new AppError('video.invalid_operation', '渐变需要 2–16 个颜色');
      }
      return {
        generator: {
          kind: 'linear-gradient',
          colors: colors.map((color) => colorValue(color, 'colors')),
          angleDeg: finite(merged.angleDeg ?? 0, 'angleDeg'),
        },
      };
    }
    case 'rectangle':
    case 'ellipse': {
      const box = merged.box ?? {
        x: Math.round(ctx.width * 0.25),
        y: Math.round(ctx.height * 0.25),
        width: Math.round(ctx.width * 0.5),
        height: Math.round(ctx.height * 0.5),
      };
      if (!(box.width > 0) || !(box.height > 0)) throw new AppError('video.invalid_operation', 'box 的宽高必须大于 0');
      return {
        shape: {
          kind: props.layer,
          box: { x: finite(box.x, 'box.x'), y: finite(box.y, 'box.y'), width: box.width, height: box.height },
          fill: colorValue(merged.color ?? '#FFFFFF'),
          ...(merged.strokeColor ? { stroke: colorValue(merged.strokeColor, 'strokeColor') } : {}),
          ...(merged.strokeWidthPx !== undefined ? { strokeWidthPx: clamp(merged.strokeWidthPx, 0, 4096) } : {}),
          ...(merged.cornerRadiusPx !== undefined && props.layer === 'rectangle'
            ? { cornerRadiusPx: clamp(merged.cornerRadiusPx, 0, 32768) }
            : {}),
        },
      };
    }
    case 'adjustment':
      return {};
  }
}

export function addLayer(ctx: EditDraft, op: Op<'add_layer'>): void {
  const type = LAYER_TYPES[op.layer];
  if (!type) throw new AppError('video.invalid_operation', `不支持的图层：${String(op.layer)}`);
  const layerStartUs = safeIntUs(op.startUs, 'startUs', 0);
  const track = ctx.freeTrackFor(
    op.trackId,
    'visual',
    STANDARD_TRACK_IDS.videoOverlay,
    layerStartUs,
    layerStartUs + safeIntUs(op.durationUs, 'durationUs', 1),
  );
  const { op: _op, clipId, trackId: _t, startUs, durationUs, name, ...props } = op;
  ctx.insertItem({
    id: ctx.claimId(clipId, `clip_${op.layer}`),
    trackId: track.id,
    type,
    ...(name?.trim() ? { name: name.trim().slice(0, 256) } : {}),
    enabled: true,
    range: { startUs: safeIntUs(startUs, 'startUs', 0), durationUs: safeIntUs(durationUs, 'durationUs', 1) },
    ...layerFields(ctx, props),
    // Shapes and generators are drawn on a frame the size of the output, so they fill it whatever the preview size.
    visual: makeDefaultVisual(ctx.width, ctx.height, undefined, 'fill'),
    materialInstanceIds: [],
  });
}

/** The layer properties of a solid, gradient, shape or adjustment clip; undefined for other clips. */
export function layerOf(item: ItemEntity): VideoLayerProperties | undefined {
  if (item.type === 'adjustment') return { layer: 'adjustment' };
  const hex = (value: unknown) => colorHex(value);
  if (item.type === 'generator') {
    const generator = asObj(item.generator);
    const colors = Array.isArray(generator?.colors) ? generator.colors.map(hex).filter((c): c is string => !!c) : [];
    return generator?.kind === 'linear-gradient'
      ? { layer: 'gradient', colors, angleDeg: asNum(generator.angleDeg, 0)! }
      : { layer: 'solid', ...(colors[0] ? { color: colors[0] } : {}) };
  }
  if (item.type === 'shape') {
    const shape = asObj(item.shape);
    const box = asObj(shape?.box);
    if (shape?.kind !== 'rectangle' && shape?.kind !== 'ellipse') return undefined;
    const fill = hex(shape.fill);
    const stroke = hex(shape.stroke);
    return {
      layer: shape.kind,
      ...(fill ? { color: fill } : {}),
      ...(box
        ? {
            box: {
              x: asNum(box.x, 0)!,
              y: asNum(box.y, 0)!,
              width: asNum(box.width, 1)!,
              height: asNum(box.height, 1)!,
            },
          }
        : {}),
      ...(asNum(shape.cornerRadiusPx) !== undefined ? { cornerRadiusPx: asNum(shape.cornerRadiusPx) } : {}),
      ...(stroke ? { strokeColor: stroke } : {}),
      ...(asNum(shape.strokeWidthPx) !== undefined ? { strokeWidthPx: asNum(shape.strokeWidthPx) } : {}),
    };
  }
  return undefined;
}

export function updateLayer(ctx: EditDraft, op: Op<'update_layer'>): void {
  const item = ctx.editableItem(op.clipId);
  const previous = layerOf(item);
  if (!previous) throw new AppError('video.invalid_operation', `片段 ${op.clipId} 不是图层`);
  const { op: _op, clipId: _c, ...change } = op;
  const layer = change.layer ?? previous.layer;
  for (const value of [change.color, change.strokeColor, ...(change.colors ?? [])]) {
    if (value !== undefined) assertHexColor(value);
  }
  const fields = layerFields(ctx, { ...previous, ...change, layer } as VideoLayerProperties, undefined);
  delete item.generator;
  delete item.shape;
  item.type = LAYER_TYPES[layer];
  Object.assign(item, fields);
}

export function setMask(ctx: EditDraft, op: Op<'set_mask'>): void {
  const item = ctx.editableItem(op.clipId);
  const visual = requirePicture(item, '加遮罩');
  if (op.sourceClipId === null) {
    delete visual.mask;
    return;
  }
  const source = ctx.item(op.sourceClipId);
  if (source.id === item.id || !asObj(source.visual)) {
    throw new AppError('video.invalid_operation', '遮罩来源必须是另一个有画面的片段');
  }
  const previous = asObj(visual.mask);
  visual.mask = {
    sourceItemId: source.id,
    channel: op.channel ?? (previous?.channel === 'luma' ? 'luma' : 'alpha'),
    invert: op.invert ?? previous?.invert === true,
    featherPx: clamp(op.featherPx ?? asNum(previous?.featherPx, 0)!, 0, 4096),
    space: 'canvas',
    consumeSource: true,
  };
}
