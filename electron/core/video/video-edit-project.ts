// Edits to the project around the clips: tracks, markers, links between clips, the canvas and title, assets, and
// the export-time sound processing (ducking and loudness).
import { normalizeRational, type JsonObject, type JsonValue, type Rational } from '@aelionsdk/core';
import type { ItemEntity, MarkerEntity, TrackEntity } from '@aelionsdk/project-schema';
import { AppError } from '../../../shared/errors';
import {
  VIDEO_ASPECT_DIMENSIONS,
  type VideoAspectPreset,
  type VideoEditOperation,
  type VideoTrackKind,
} from '../../../shared/types/video-studio-types';
import { videoEffectSpec } from '../../../shared/video/video-effects-catalog';
import { ANIMATION_EXTENSION, isAnimationValue, regenerateAnimation } from './video-animation';
import {
  asNum,
  asObj,
  assertHexColor,
  clamp,
  colorValue,
  endOf,
  safeIntUs,
  UNLINKED_EXTENSION,
  type EditDraft,
} from './video-edit-draft';
import { presetForEffectDefinition } from './video-presets';

type Op<K extends VideoEditOperation['op']> = Extract<VideoEditOperation, { op: K }>;

export const MASTERING_EXTENSION = 'aelion.audio.mastering';
/** Sequence extension holding the project's title and aspect, so changing them is an edit that can be undone. */
export const STUDIO_EXTENSION = 'aelion.studio';

export function fpsToRational(fps: number): Rational {
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) {
    throw new AppError('video.invalid_operation', '帧率必须在 (0, 240] 之间');
  }
  if (Math.abs(fps - 23.976) < 0.01) return { numerator: 24_000, denominator: 1_001 };
  if (Math.abs(fps - 29.97) < 0.01) return { numerator: 30_000, denominator: 1_001 };
  if (Math.abs(fps - 59.94) < 0.01) return { numerator: 60_000, denominator: 1_001 };
  return normalizeRational({ numerator: Math.round(fps * 1000), denominator: 1000 });
}

/** A sequence's extensions with these mastering settings; the entry goes away once nothing is left in it. */
function withMastering(extensions: JsonObject, mastering: JsonObject): JsonObject {
  const { [MASTERING_EXTENSION]: _, ...rest } = extensions;
  return Object.keys(mastering).length ? { ...rest, [MASTERING_EXTENSION]: mastering } : rest;
}

function setSequenceExtensions(ctx: EditDraft, extensions: JsonObject): void {
  if (Object.keys(extensions).length) ctx.seq.extensions = extensions;
  else delete ctx.seq.extensions;
}

// Tracks --------------------------------------------------------------------------------------------------------

const TRACK_NAMES: Record<VideoTrackKind, string> = { visual: 'Video', audio: 'Audio', caption: 'Captions' };

export function addTrack(ctx: EditDraft, op: Op<'add_track'>): void {
  if (!TRACK_NAMES[op.kind]) throw new AppError('video.invalid_operation', `不支持的轨道类型：${String(op.kind)}`);
  ctx.addTrack(op.kind, op.name?.trim() || TRACK_NAMES[op.kind], op.trackId, op.index);
}

export function removeTrack(ctx: EditDraft, op: Op<'remove_track'>): void {
  const track = ctx.track(op.trackId);
  if (track.role === 'storyline') {
    throw new AppError('video.storyline_track', '主视频轨道不能删除');
  }
  if (track.locked) throw new AppError('video.invalid_operation', `轨道已锁定：${track.id}`);
  for (const id of track.itemIds) ctx.deleteItem(id);
  for (const id of track.materialInstanceIds) delete ctx.doc.materialInstances[id];
  ctx.seq.trackIds = ctx.seq.trackIds.filter((id) => id !== track.id);
  delete ctx.doc.tracks[track.id];
  // Ducking rules name tracks: the removed one leaves them, and a rule left without either side goes.
  const extensions = asObj(ctx.seq.extensions) ?? {};
  const mastering = asObj(extensions[MASTERING_EXTENSION]);
  if (Array.isArray(mastering?.ducking)) {
    const ducking = (mastering.ducking as JsonObject[])
      .map((rule) => ({
        ...rule,
        programTrackIds: (rule.programTrackIds as string[]).filter((id) => id !== track.id),
        sidechainTrackIds: (rule.sidechainTrackIds as string[]).filter((id) => id !== track.id),
      }))
      .filter((rule) => rule.programTrackIds.length && rule.sidechainTrackIds.length);
    const { ducking: _, ...rest } = mastering;
    setSequenceExtensions(ctx, withMastering(extensions, ducking.length ? { ...rest, ducking } : rest));
  }
}

export function updateTrack(ctx: EditDraft, op: Op<'update_track'> | Op<'set_track_audio'>): void {
  const track = ctx.track(op.trackId);
  if ('name' in op && op.name !== undefined) {
    const name = op.name.trim();
    if (name) track.name = name.slice(0, 256);
  }
  if ('index' in op && op.index !== undefined) {
    const rest = ctx.seq.trackIds.filter((id) => id !== track.id);
    rest.splice(clamp(Math.round(op.index), 0, rest.length), 0, track.id);
    ctx.seq.trackIds = rest;
  }
  if (op.enabled !== undefined) track.enabled = op.enabled;
  if (op.locked !== undefined) track.locked = op.locked;
  const pan = 'pan' in op ? op.pan : undefined;
  const mixing = op.muted !== undefined || op.solo !== undefined || op.gainDb !== undefined || pan !== undefined;
  if (!mixing) return;
  if (track.kind !== 'audio') {
    ctx.warnings.push(`Track ${track.id} has no sound of its own; mute, solo, volume and pan apply to sound tracks`);
    return;
  }
  const audio = track.audio ?? { gainDb: 0, pan: 0, muted: false, solo: false };
  track.audio = {
    ...audio,
    ...(op.muted !== undefined ? { muted: op.muted } : {}),
    ...(op.solo !== undefined ? { solo: op.solo } : {}),
    ...(op.gainDb !== undefined ? { gainDb: clamp(op.gainDb, -96, 36) } : {}),
    ...(pan !== undefined ? { pan: clamp(pan, -1, 1) } : {}),
  };
}

// Markers -------------------------------------------------------------------------------------------------------

function markerOwnerTime(ctx: EditDraft, clipId: string, timeUs: number, durationUs: number): ItemEntity {
  const item = ctx.item(clipId);
  if (timeUs < item.range.startUs || timeUs + durationUs > endOf(item)) {
    throw new AppError('video.invalid_operation', `标记必须落在片段 ${clipId} 的时间范围内`);
  }
  return item;
}

function markerExtras(op: { label?: string; color?: string; note?: string }, marker?: MarkerEntity): JsonObject {
  const out: JsonObject = {};
  if (op.label !== undefined) out.label = op.label.slice(0, 1024);
  if (op.color !== undefined) out.color = assertHexColor(op.color);
  if (op.note !== undefined) out.payload = { ...asObj(marker?.payload), note: op.note.slice(0, 4096) };
  return out;
}

export function addMarker(ctx: EditDraft, op: Op<'add_marker'>): void {
  const id = ctx.claimId(op.markerId, 'marker');
  const timeUs = safeIntUs(op.timeUs, 'timeUs', 0);
  const durationUs = safeIntUs(op.durationUs ?? 0, 'durationUs', 0);
  const owner = op.clipId ? markerOwnerTime(ctx, op.clipId, timeUs, durationUs) : undefined;
  const marker: MarkerEntity = {
    id,
    owner: owner ? { type: 'item', id: owner.id } : { type: 'sequence', id: ctx.seqId },
    timeUs: owner ? timeUs - owner.range.startUs : timeUs,
    durationUs,
    ...markerExtras(op),
  };
  ctx.doc.markers[id] = marker;
  ctx.seq.markerIds.push(id);
  if (owner) (owner.markerIds ??= []).push(id);
}

function markerOf(ctx: EditDraft, id: string): MarkerEntity {
  const marker = ctx.doc.markers[id];
  if (!marker) throw new AppError('video.marker_not_found', `未找到标记：${id}`);
  return marker;
}

export function updateMarker(ctx: EditDraft, op: Op<'update_marker'>): void {
  const marker = markerOf(ctx, op.markerId);
  const owner = marker.owner.type === 'item' ? ctx.doc.items[marker.owner.id] : undefined;
  const offset = owner?.range.startUs ?? 0;
  const timeUs = op.timeUs !== undefined ? safeIntUs(op.timeUs, 'timeUs', 0) : marker.timeUs + offset;
  const durationUs = op.durationUs !== undefined ? safeIntUs(op.durationUs, 'durationUs', 0) : marker.durationUs;
  if (owner) markerOwnerTime(ctx, owner.id, timeUs, durationUs);
  marker.timeUs = timeUs - offset;
  marker.durationUs = durationUs;
  Object.assign(marker, markerExtras(op, marker));
}

export function removeMarker(ctx: EditDraft, op: Op<'remove_marker'>): void {
  markerOf(ctx, op.markerId);
  ctx.removeMarker(op.markerId);
}

// Links ---------------------------------------------------------------------------------------------------------

export function linkClips(ctx: EditDraft, op: Op<'link_clips'>): void {
  const ids = [...new Set(op.clipIds ?? [])];
  if (ids.length < 2) throw new AppError('video.invalid_operation', 'link_clips 至少需要两个片段');
  ctx.link(ids.map((id) => ctx.editableItem(id)));
}

export function unlinkClip(ctx: EditDraft, op: Op<'unlink_clip'>): void {
  const item = ctx.editableItem(op.clipId);
  const group = ctx.group(item);
  if (!group) return;
  const others = group.itemIds.filter((id) => id !== item.id);
  ctx.leaveGroup(item);
  // Clips unlinked on purpose are not linked again for still looking like one footage.
  const flag = (target: ItemEntity) => {
    target.extensions = { ...asObj(target.extensions), [UNLINKED_EXTENSION]: true };
  };
  flag(item);
  if (others.length === 1) {
    const other = ctx.doc.items[others[0]!];
    if (other) flag(other);
  }
}

// Project -------------------------------------------------------------------------------------------------------

/** A value, or every keyframe value of an animation, passed through fn. */
function mapValue(value: JsonValue | undefined, fn: (value: JsonValue) => JsonValue): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (!isAnimationValue(value)) return fn(value);
  return {
    animation: {
      ...value.animation,
      keyframes: value.animation.keyframes.map((keyframe) => ({ ...keyframe, value: fn(keyframe.value) })),
    },
  };
}

const TEXT_PX = [
  'fontSizePx',
  'strokeWidthPx',
  'backgroundPaddingPx',
  'backgroundRadiusPx',
  'lineHeightPx',
  'letterSpacingPx',
];

function scaleTextStyle(style: unknown, k: number): void {
  const obj = asObj(style);
  if (!obj) return;
  for (const key of TEXT_PX) {
    const value = asNum(obj[key]);
    if (value !== undefined) obj[key] = Number((value * k).toFixed(2));
  }
}

function scaleBox(box: unknown, sx: number, sy: number): JsonObject | undefined {
  const obj = asObj(box);
  if (!obj) return undefined;
  return {
    x: Number((asNum(obj.x, 0)! * sx).toFixed(2)),
    y: Number((asNum(obj.y, 0)! * sy).toFixed(2)),
    width: Math.max(1, Number((asNum(obj.width, 1)! * sx).toFixed(2))),
    height: Math.max(1, Number((asNum(obj.height, 1)! * sy).toFixed(2))),
  };
}

/**
 * A new canvas size keeps every layout in proportion: positions, text and shape boxes scale with each side; font
 * sizes, strokes, corner radii, mask feathers and the scale of pictures shown at their own size (fit none) scale with
 * the smaller side's factor. Pictures that fit the canvas need nothing.
 */
function scaleLayout(ctx: EditDraft, sx: number, sy: number): void {
  const k = Math.min(sx, sy);
  const position = (value: JsonValue) => {
    const vec = asObj(value);
    return vec
      ? { x: Number((asNum(vec.x, 0)! * sx).toFixed(2)), y: Number((asNum(vec.y, 0)! * sy).toFixed(2)) }
      : value;
  };
  const scale = (value: JsonValue) => {
    const vec = asObj(value);
    return vec ? { x: Number((asNum(vec.x, 1)! * k).toFixed(4)), y: Number((asNum(vec.y, 1)! * k).toFixed(4)) } : value;
  };
  for (const item of Object.values(ctx.doc.items)) {
    const visual = asObj(item.visual);
    const transform = asObj(visual?.transform);
    const base = asObj(asObj(asObj(item.extensions)?.[ANIMATION_EXTENSION])?.base);
    for (const holder of [transform, base]) {
      if (holder?.positionPx !== undefined) holder.positionPx = mapValue(holder.positionPx, position)!;
      if (visual?.fit === 'none' && (item.type === 'video' || item.type === 'image') && holder?.scale !== undefined) {
        holder.scale = mapValue(holder.scale, scale)!;
      }
    }
    const mask = asObj(visual?.mask);
    if (mask) mask.featherPx = clamp(asNum(mask.featherPx, 0)! * k, 0, 4096);
    if (item.type === 'text' || item.type === 'caption') {
      const box = scaleBox(item.box, sx, sy);
      if (box) item.box = box;
      scaleTextStyle(item.style, k);
      for (const paragraph of Array.isArray(item.paragraphs) ? (item.paragraphs as JsonObject[]) : []) {
        scaleTextStyle(paragraph.style, k);
        for (const run of Array.isArray(paragraph.runs) ? (paragraph.runs as JsonObject[]) : [])
          scaleTextStyle(run.style, k);
      }
    }
    const shape = asObj(item.shape);
    if (shape) {
      const box = scaleBox(shape.box, sx, sy);
      if (box) shape.box = box;
      for (const key of ['cornerRadiusPx', 'strokeWidthPx']) {
        const value = asNum(shape[key]);
        if (value !== undefined) shape[key] = Number((value * k).toFixed(2));
      }
    }
  }
  // Effects that need the canvas size are told the new one.
  for (const material of Object.values(ctx.doc.materialInstances)) {
    const preset = presetForEffectDefinition(asObj(material.definition));
    const hidden = preset ? (videoEffectSpec(preset)?.params.filter((param) => param.hidden) ?? []) : [];
    for (const param of hidden) {
      if (param.id === 'width') material.parameters = { ...material.parameters, width: ctx.width };
      if (param.id === 'height') material.parameters = { ...material.parameters, height: ctx.height };
    }
  }
}

const ASPECTS = Object.keys(VIDEO_ASPECT_DIMENSIONS) as Exclude<VideoAspectPreset, 'custom'>[];

function evenSize(value: number, label: string): number {
  if (!Number.isFinite(value)) throw new AppError('video.invalid_operation', `${label} 必须是数字`);
  return clamp(Math.round(value / 2) * 2, 16, 8192);
}

export function setProject(ctx: EditDraft, op: Op<'set_project'>): void {
  const extensions = asObj(ctx.seq.extensions) ?? {};
  const studio: JsonObject = { ...asObj(extensions[STUDIO_EXTENSION]) };
  if (op.title !== undefined) {
    const title = op.title.trim().slice(0, 200);
    if (!title) throw new AppError('video.invalid_operation', '标题不能为空');
    studio.title = title;
  }
  if (op.aspect !== undefined && !VIDEO_ASPECT_DIMENSIONS[op.aspect]) {
    throw new AppError('video.invalid_operation', `不支持的画幅：${String(op.aspect)}`);
  }
  const preset = op.aspect ? VIDEO_ASPECT_DIMENSIONS[op.aspect] : undefined;
  const width = evenSize(op.width ?? preset?.width ?? ctx.width, 'width');
  const height = evenSize(op.height ?? preset?.height ?? ctx.height, 'height');
  if (width !== ctx.width || height !== ctx.height) {
    const sx = width / ctx.width;
    const sy = height / ctx.height;
    ctx.seq.format.width = width;
    ctx.seq.format.height = height;
    scaleLayout(ctx, sx, sy);
    for (const item of Object.values(ctx.doc.items)) regenerateAnimation(ctx, item);
  }
  if (op.aspect || op.width !== undefined || op.height !== undefined) {
    studio.aspect =
      op.aspect ??
      ASPECTS.find((key) => {
        const dims = VIDEO_ASPECT_DIMENSIONS[key];
        return Math.abs(width / height - dims.width / dims.height) < 0.01;
      }) ??
      'custom';
  }
  if (op.fps !== undefined) ctx.seq.format.frameRate = { ...fpsToRational(op.fps) };
  if (op.backgroundColor !== undefined)
    ctx.seq.format.backgroundColor = colorValue(op.backgroundColor, 'backgroundColor');
  if (Object.keys(studio).length) setSequenceExtensions(ctx, { ...extensions, [STUDIO_EXTENSION]: studio });
}

// Assets --------------------------------------------------------------------------------------------------------

export function removeAsset(ctx: EditDraft, op: Op<'remove_asset'>): void {
  if (!ctx.doc.assets[op.assetId]) throw new AppError('video.asset_not_found', `未找到素材：${op.assetId}`);
  const users = Object.values(ctx.doc.items).filter((item) => asObj(item.source)?.assetId === op.assetId);
  if (users.length) {
    throw new AppError(
      'video.asset_in_use',
      `素材 ${op.assetId} 仍被片段使用：${users
        .slice(0, 5)
        .map((item) => item.id)
        .join(', ')}`,
    );
  }
  delete ctx.doc.assets[op.assetId];
}

export function renameAsset(ctx: EditDraft, op: Op<'rename_asset'>): void {
  const asset = ctx.doc.assets[op.assetId];
  if (!asset) throw new AppError('video.asset_not_found', `未找到素材：${op.assetId}`);
  const name = String(op.name ?? '').trim();
  if (!name) throw new AppError('video.invalid_operation', '素材名称不能为空');
  asset.name = name.slice(0, 256);
}

// Mastering -----------------------------------------------------------------------------------------------------

export function autoDuck(ctx: EditDraft, op: Op<'auto_duck'>): void {
  const extensions = asObj(ctx.seq.extensions) ?? {};
  const mastering = asObj(extensions[MASTERING_EXTENSION]) ?? {};
  const existing = Array.isArray(mastering.ducking) ? (mastering.ducking as JsonObject[]) : [];
  const targets = new Set(op.programTrackIds ?? []);
  // Rules for the same programTrackIds are replaced (the SDK forbids a programTrackId in two rules).
  const others = existing.filter((rule) => {
    const ids = Array.isArray(rule.programTrackIds) ? rule.programTrackIds : [];
    return !ids.some((id) => typeof id === 'string' && targets.has(id));
  });
  if (op.remove) {
    const { ducking: _, ...rest } = mastering;
    const ducking = targets.size ? others : [];
    setSequenceExtensions(ctx, withMastering(extensions, ducking.length ? { ...rest, ducking } : rest));
    return;
  }
  if (!op.programTrackIds?.length || !op.sidechainTrackIds?.length) {
    throw new AppError('video.invalid_operation', 'auto_duck 需要指定 programTrackIds 和 sidechainTrackIds');
  }
  for (const trackId of [...op.programTrackIds, ...op.sidechainTrackIds]) {
    const track: TrackEntity | undefined = ctx.doc.tracks[trackId];
    if (!track || track.kind !== 'audio') {
      throw new AppError('video.invalid_operation', `auto_duck 仅支持音频轨道：${trackId}`);
    }
  }
  const rule: JsonObject = {
    programTrackIds: [...targets],
    sidechainTrackIds: [...new Set(op.sidechainTrackIds)],
    thresholdDb: op.thresholdDb ?? -30,
    reductionDb: op.reductionDb !== undefined ? -Math.abs(op.reductionDb) : -12,
    attackUs: safeIntUs(op.attackUs ?? 10_000, 'attackUs', 0),
    releaseUs: safeIntUs(op.releaseUs ?? 250_000, 'releaseUs', 0),
    lookaheadUs: 0,
  };
  setSequenceExtensions(ctx, withMastering(extensions, { ...mastering, ducking: [...others, rule] }));
}

export function normalizeLoudness(ctx: EditDraft, op: Op<'normalize_loudness'>): void {
  const extensions = asObj(ctx.seq.extensions) ?? {};
  const mastering = asObj(extensions[MASTERING_EXTENSION]) ?? {};
  if (op.remove) {
    const { targetLufs: _t, maximumGainDb: _m, limiter: _l, ...rest } = mastering;
    setSequenceExtensions(ctx, withMastering(extensions, rest));
    return;
  }
  const targetLufs = op.targetLufs ?? -14;
  const maximumGainDb = Math.max(0, op.maximumGainDb ?? 24);
  const ceilingDbtp = op.ceilingDbtp ?? -1;
  if (![targetLufs, maximumGainDb, ceilingDbtp].every(Number.isFinite)) {
    throw new AppError('video.invalid_operation', '响度参数必须是有效数值');
  }
  setSequenceExtensions(
    ctx,
    withMastering(extensions, {
      ...mastering,
      targetLufs,
      maximumGainDb,
      limiter: { ceilingDbtp, releaseUs: 100_000, lookaheadUs: 0 },
    }),
  );
}
