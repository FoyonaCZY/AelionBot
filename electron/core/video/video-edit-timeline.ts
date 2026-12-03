// Timeline edits: placing, moving, cutting and re-timing clips. A clip's linked clips (a video's picture and its
// sound) are edited with it: moves move them all, trims move the edges they share, cuts cut each one that spans the
// cut, and the pieces stay linked piece by piece.
import type { JsonObject } from '@aelionsdk/core';
import type { ItemEntity, LinkGroupEntity, TrackEntity } from '@aelionsdk/project-schema';
import { AppError } from '../../../shared/errors';
import type { VideoEditOperation, VideoTrackKind } from '../../../shared/types/video-studio-types';
import { dropAnimationEdge, holdItemTime, regenerateAnimation, scaleItemTime, sliceItemTime } from './video-animation';
import {
  asNum,
  asObj,
  endOf,
  isExclusiveTrack,
  safeIntUs,
  setRange,
  STANDARD_TRACK_IDS,
  trackKindFor,
  type EditDraft,
} from './video-edit-draft';
import { makeDefaultVisual } from './video-edit-content';
import {
  insertHold,
  isTimedMedia,
  itemRangesForSource,
  itemRate,
  linearRate,
  rateToRational,
  setConstantSpeed,
  setRampSpeed,
  sliceTiming,
  slipSource,
  sourceWindow,
  speedRampOf,
} from './video-timing';

type Op<K extends VideoEditOperation['op']> = Extract<VideoEditOperation, { op: K }>;

const DEFAULT_STILL_DURATION_US = 3_000_000;
const DEFAULT_FREEZE_US = 2_000_000;

/** Whether an edit already reached this clip through a linked clip earlier in the request; marks it if not. */
function alreadyApplied(ctx: EditDraft, op: string, clipId: string): boolean {
  return ctx.applied.has(`${op}:${clipId}`);
}

function markApplied(ctx: EditDraft, op: string, items: readonly ItemEntity[], primary: ItemEntity): void {
  for (const item of items) if (item !== primary) ctx.applied.add(`${op}:${item.id}`);
}

/** Moves a clip's edges to startUs and endUs, re-timing its media, keyframes and markers to keep them in place. */
function retrim(ctx: EditDraft, item: ItemEntity, startUs: number, endUs: number): void {
  if (endUs - startUs < 1) throw new AppError('video.invalid_operation', `片段 ${item.id} 的长度必须大于 0`);
  if (startUs < 0) throw new AppError('video.invalid_operation', `片段 ${item.id} 不能从 0 之前开始`);
  const fromUs = startUs - item.range.startUs;
  const toUs = endUs - item.range.startUs;
  if (fromUs === 0 && toUs === item.range.durationUs) return;
  sliceTiming(ctx, item, fromUs, toUs);
  sliceItemTime(ctx, item, fromUs, toUs);
  setRange(item, startUs, endUs - startUs);
}

/** Cuts a clip at sequence time atUs; returns the new right half, which is not linked to anything yet. */
function splitItem(ctx: EditDraft, item: ItemEntity, atUs: number, rightId?: string): ItemEntity {
  const offset = atUs - item.range.startUs;
  const fullUs = item.range.durationUs;
  if (offset <= 0 || offset >= fullUs) {
    throw new AppError('video.invalid_operation', '分割时间点必须严格位于片段起止范围内部');
  }
  const right = structuredClone(item);
  right.id = ctx.claimId(rightId, `clip_${item.type}`);
  delete right.linkGroupId;
  delete right.markerIds;
  right.materialInstanceIds = ctx.cloneMaterials(item.materialInstanceIds);
  // Markers past the cut belong to the right half.
  for (const id of item.markerIds ?? []) {
    const marker = ctx.doc.markers[id];
    if (!marker || marker.timeUs < offset) continue;
    marker.owner = { type: 'item', id: right.id };
    (right.markerIds ??= []).push(id);
    item.markerIds = item.markerIds!.filter((other) => other !== id);
  }
  if (item.markerIds && !item.markerIds.length) delete item.markerIds;
  sliceTiming(ctx, right, offset, fullUs);
  sliceItemTime(ctx, right, offset, fullUs);
  setRange(right, atUs, fullUs - offset);
  sliceTiming(ctx, item, 0, offset);
  sliceItemTime(ctx, item, 0, offset);
  setRange(item, item.range.startUs, offset);
  const leftAudio = asObj(item.audio);
  if (leftAudio) delete leftAudio.fadeOutUs;
  const rightAudio = asObj(right.audio);
  if (rightAudio) delete rightAudio.fadeInUs;
  dropAnimationEdge(item, 'out');
  dropAnimationEdge(right, 'in');
  ctx.insertItem(right, item.id);
  for (const tr of Object.values(ctx.doc.transitions)) if (tr.fromItemId === item.id) tr.fromItemId = right.id;
  regenerateAnimation(ctx, item);
  regenerateAnimation(ctx, right);
  return right;
}

/** Links the pieces cut off on the right of clips that were linked, piece by piece (one group per old group). */
function relinkPieces(ctx: EditDraft, pieces: Map<string, { kind: LinkGroupEntity['kind']; items: ItemEntity[] }>) {
  for (const { kind, items } of pieces.values()) if (items.length >= 2) ctx.link(items, kind);
}

function collectPiece(
  ctx: EditDraft,
  pieces: Map<string, { kind: LinkGroupEntity['kind']; items: ItemEntity[] }>,
  original: ItemEntity,
  piece: ItemEntity,
) {
  const group = ctx.group(original);
  if (!group) return;
  const entry = pieces.get(group.id) ?? { kind: group.kind, items: [] };
  entry.items.push(piece);
  pieces.set(group.id, entry);
}

function overlaps(item: ItemEntity, startUs: number, endUs: number): boolean {
  return item.range.startUs < endUs && endOf(item) > startUs;
}

/** The given tracks, or every unlocked track of the sequence. */
function targetTracks(ctx: EditDraft, trackIds: readonly string[] | undefined): TrackEntity[] {
  if (trackIds?.length) {
    return trackIds.map((id) => {
      const track = ctx.track(id);
      if (track.locked) throw new AppError('video.invalid_operation', `轨道已锁定：${id}`);
      return track;
    });
  }
  return ctx.seq.trackIds.map((id) => ctx.doc.tracks[id]).filter((t): t is TrackEntity => Boolean(t && !t.locked));
}

/** The clips on these tracks touching [startUs, endUs) or spanning `spanning`, with their linked clips that do too. */
function clipsIn(ctx: EditDraft, tracks: readonly TrackEntity[], test: (item: ItemEntity) => boolean): ItemEntity[] {
  const found = new Set<ItemEntity>();
  for (const track of tracks) for (const item of ctx.itemsOn(track)) if (test(item)) found.add(item);
  for (const item of found) {
    for (const member of ctx.members(item)) if (!ctx.isLocked(member) && test(member)) found.add(member);
  }
  return [...found];
}

/** Takes [startUs, endUs) out of the given tracks (and the linked clips of what is there), leaving a gap. */
function clearRange(ctx: EditDraft, startUs: number, endUs: number, tracks: readonly TrackEntity[]): Set<string> {
  const touched = clipsIn(ctx, tracks, (item) => overlaps(item, startUs, endUs));
  const pieces = new Map<string, { kind: LinkGroupEntity['kind']; items: ItemEntity[] }>();
  const trackIds = new Set([...tracks.map((track) => track.id), ...touched.map((item) => item.trackId)]);
  for (const item of touched) {
    const itemStart = item.range.startUs;
    const itemEnd = endOf(item);
    if (itemStart >= startUs && itemEnd <= endUs) ctx.deleteItem(item.id);
    else if (itemStart < startUs && itemEnd > endUs) {
      collectPiece(ctx, pieces, item, splitItem(ctx, item, endUs));
      retrim(ctx, item, itemStart, startUs);
    } else if (itemStart < startUs) retrim(ctx, item, itemStart, startUs);
    else retrim(ctx, item, endUs, itemEnd);
  }
  relinkPieces(ctx, pieces);
  return trackIds;
}

/** Cuts the clips spanning atUs on these tracks (and their linked clips), so later material can move on. */
function cutAt(ctx: EditDraft, atUs: number, tracks: readonly TrackEntity[]): Set<string> {
  const spanning = clipsIn(ctx, tracks, (item) => item.range.startUs < atUs && endOf(item) > atUs);
  const pieces = new Map<string, { kind: LinkGroupEntity['kind']; items: ItemEntity[] }>();
  for (const item of spanning) collectPiece(ctx, pieces, item, splitItem(ctx, item, atUs));
  relinkPieces(ctx, pieces);
  return new Set([...tracks.map((track) => track.id), ...spanning.map((item) => item.trackId)]);
}

// Operations ----------------------------------------------------------------------------------------------------

export function addClip(ctx: EditDraft, op: Op<'add_clip'>, soundPlaced: ReadonlySet<string>): void {
  const asset = ctx.doc.assets[op.assetId];
  if (!asset) throw new AppError('video.asset_not_found', `未找到素材：${op.assetId}`);
  const assetKind = String(asset.kind);
  const kind: 'video' | 'audio' | 'image' =
    op.kind ?? (assetKind === 'audio' ? 'audio' : assetKind === 'image' ? 'image' : 'video');
  const trackKind: VideoTrackKind = op.trackKind ?? (kind === 'audio' ? 'audio' : 'visual');
  if (kind === 'audio' && trackKind !== 'audio') {
    throw new AppError('video.invalid_operation', '音频片段必须放在音频轨道上');
  }
  if (kind !== 'audio' && trackKind !== 'visual') {
    throw new AppError('video.invalid_operation', '视频/图片片段必须放在视觉轨道上');
  }
  const track = ctx.trackFor(
    op.trackId,
    trackKind,
    trackKind === 'visual' ? STANDARD_TRACK_IDS.videoMain : STANDARD_TRACK_IDS.audioVoice,
  );
  const clipId = ctx.claimId(op.clipId, `clip_${kind}`);
  const probe = ctx.assets[op.assetId]?.probe;
  const probeDurationUs = probe?.durationUs ?? asNum(asObj(asset.probeHint)?.durationUs);
  const rateValue = op.rate ?? 1;
  const rate = rateToRational(rateValue);
  const sourceStartUs = safeIntUs(op.sourceStartUs ?? 0, 'sourceStartUs', 0);
  const defaultDurationUs =
    kind === 'image'
      ? ctx.doc.settings.defaultStillDurationUs || DEFAULT_STILL_DURATION_US
      : probeDurationUs
        ? Math.max(1, Math.round((probeDurationUs - sourceStartUs) / rateValue))
        : DEFAULT_STILL_DURATION_US;
  const durationUs = safeIntUs(op.durationUs ?? defaultDurationUs, 'durationUs', 1);
  const sourceDurationUs = Math.max(1, Math.round(durationUs * rateValue));
  const lastEnd = Math.max(0, ...ctx.itemsOn(track).map(endOf));
  const startUs = safeIntUs(op.startUs ?? lastEnd, 'startUs', 0);
  const source: JsonObject = {
    assetId: op.assetId,
    stream: { type: kind === 'audio' ? 'audio' : 'video', index: 0 },
    sourceRange: { startUs: sourceStartUs, durationUs: kind === 'image' ? durationUs : sourceDurationUs },
    timeMapping: { type: 'linear', rate: { ...rate }, reverse: false, boundary: 'hold' },
  };
  const name = (op.name ?? (typeof asset.name === 'string' ? asset.name : undefined))?.slice(0, 256);

  // A video's sound is a clip of its own on the voice track, as when a project starts from a video; without it the
  // video would play silent.
  const soundTrack = ctx.doc.tracks[STANDARD_TRACK_IDS.audioVoice];
  const withSound =
    kind === 'video' &&
    op.sound !== false &&
    Boolean(probe?.hasAudio) &&
    !soundPlaced.has(op.assetId) &&
    soundTrack?.kind === 'audio' &&
    !soundTrack.locked;
  const tracks = withSound ? [track, soundTrack!] : [track];
  if (op.mode === 'insert') ctx.ripple(cutAt(ctx, startUs, tracks), startUs, durationUs);
  else if (op.mode === 'overwrite') clearRange(ctx, startUs, startUs + durationUs, tracks);

  const fade = (value: number | undefined, label: string) =>
    value === undefined ? {} : { [label]: Math.min(durationUs, safeIntUs(value, label, 0)) };
  const item: ItemEntity =
    kind === 'audio'
      ? {
          id: clipId,
          trackId: track.id,
          type: 'audio',
          ...(name ? { name } : {}),
          enabled: true,
          range: { startUs, durationUs },
          source,
          audio: {
            gainDb: op.gainDb ?? 0,
            pan: 0,
            ...fade(op.fadeInUs, 'fadeInUs'),
            ...fade(op.fadeOutUs, 'fadeOutUs'),
          },
          materialInstanceIds: [],
        }
      : {
          id: clipId,
          trackId: track.id,
          type: kind,
          ...(name ? { name } : {}),
          enabled: true,
          range: { startUs, durationUs },
          source,
          visual: makeDefaultVisual(ctx.width, ctx.height, op.style, 'contain'),
          materialInstanceIds: [],
        };
  ctx.insertItem(item);
  if (!withSound) return;
  const sound: ItemEntity = {
    id: ctx.newId('clip_audio'),
    trackId: soundTrack!.id,
    type: 'audio',
    ...(name ? { name } : {}),
    enabled: true,
    range: { startUs, durationUs },
    source: { ...structuredClone(source), stream: { type: 'audio', index: 0 } },
    audio: { gainDb: 0, pan: 0 },
    materialInstanceIds: [],
  };
  ctx.insertItem(sound);
  ctx.link([item, sound], 'av-sync');
}

export function moveClip(ctx: EditDraft, op: Op<'move_clip'>): void {
  const item = ctx.editableItem(op.clipId);
  const startUs = safeIntUs(op.startUs, 'startUs', 0);
  if (alreadyApplied(ctx, 'move_clip', item.id)) {
    if (startUs !== item.range.startUs && !op.trackId) {
      ctx.warnings.push(`${item.id} already moved with the clip it is linked to; unlink_clip first to move it alone`);
    }
    return;
  }
  const members = ctx.editableMembers(item);
  const deltaUs = startUs - item.range.startUs;
  let target = ctx.track(item.trackId);
  if (op.trackId && op.trackId !== item.trackId) {
    target = ctx.track(op.trackId);
    if (target.locked) throw new AppError('video.invalid_operation', `目标轨道已锁定：${target.id}`);
    if (item.type !== 'gap' && target.kind !== trackKindFor(item)) {
      throw new AppError('video.invalid_operation', `片段类型 ${item.type} 不能移动到 ${target.kind} 轨道`);
    }
  }
  for (const member of members) {
    if (member.range.startUs + deltaUs < 0) {
      throw new AppError('video.invalid_operation', `与 ${item.id} 链接的片段 ${member.id} 会被移到 0 之前`);
    }
  }
  if (op.ripple && deltaUs !== 0 && target.id === item.trackId) {
    const own = new Set(members.map((member) => member.id));
    ctx.ripple(
      members.map((member) => member.trackId),
      endOf(item),
      deltaUs,
      own,
    );
  }
  ctx.moveToTrack(item, target);
  for (const member of members) setRange(member, member.range.startUs + deltaUs, member.range.durationUs);
  markApplied(ctx, 'move_clip', members, item);
}

export function trimClip(ctx: EditDraft, op: Op<'trim_clip'>): void {
  if (alreadyApplied(ctx, 'trim_clip', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  const oldStart = item.range.startUs;
  const oldEnd = endOf(item);
  const newStart = op.startUs !== undefined ? safeIntUs(op.startUs, 'startUs', 0) : oldStart;
  const newDuration =
    op.durationUs !== undefined ? safeIntUs(op.durationUs, 'durationUs', 1) : Math.max(1, oldEnd - newStart);
  const newEnd = newStart + newDuration;
  const members = ctx.editableMembers(item);
  for (const member of members) {
    const start = member.range.startUs === oldStart ? newStart : member.range.startUs;
    const end = endOf(member) === oldEnd ? newEnd : endOf(member);
    if (member !== item && end - start < 1) ctx.deleteItem(member.id);
    else retrim(ctx, member, start, end);
  }
  if (op.sourceStartUs !== undefined && isTimedMedia(item)) {
    const deltaUs = safeIntUs(op.sourceStartUs, 'sourceStartUs', 0) - (sourceWindow(item)?.startUs ?? 0);
    for (const member of members) if (ctx.doc.items[member.id]) slipSource(ctx, member, deltaUs);
  }
  if (op.ripple && newEnd !== oldEnd) {
    ctx.ripple(
      members.map((member) => member.trackId),
      oldEnd,
      newEnd - oldEnd,
      new Set(members.map((member) => member.id)),
    );
  }
  markApplied(ctx, 'trim_clip', members, item);
}

export function splitClip(ctx: EditDraft, op: Op<'split_clip'>): void {
  if (alreadyApplied(ctx, 'split_clip', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  const atUs = safeIntUs(op.atUs, 'atUs', 0);
  if (atUs <= item.range.startUs || atUs >= endOf(item)) {
    throw new AppError('video.invalid_operation', '分割时间点必须严格位于片段起止范围内部');
  }
  const members = ctx.editableMembers(item);
  const group = ctx.group(item);
  const rights: ItemEntity[] = [];
  for (const member of members) {
    if (member.range.startUs < atUs && endOf(member) > atUs) {
      rights.push(splitItem(ctx, member, atUs, member === item ? op.rightClipId : undefined));
    } else if (member.range.startUs >= atUs) rights.push(member);
  }
  if (rights.length >= 2) ctx.link(rights, group?.kind);
  markApplied(ctx, 'split_clip', members, item);
}

export function deleteClip(ctx: EditDraft, op: Op<'delete_clip'>): void {
  if (alreadyApplied(ctx, 'delete_clip', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  const members = ctx.editableMembers(item);
  const own = new Set(members.map((member) => member.id));
  const removedEnd = endOf(item);
  const removedUs = item.range.durationUs;
  for (const member of members) ctx.deleteItem(member.id);
  if (op.ripple)
    ctx.ripple(
      members.map((member) => member.trackId),
      removedEnd,
      -removedUs,
      own,
    );
  markApplied(ctx, 'delete_clip', members, item);
}

function replaceOne(
  ctx: EditDraft,
  item: ItemEntity,
  assetId: string,
  sourceStartUs: number | undefined,
  keepDuration: boolean | undefined,
): void {
  const source = asObj(item.source);
  if (!source) throw new AppError('video.invalid_operation', `片段 ${item.id} 不是媒体素材片段`);
  const asset = ctx.doc.assets[assetId]!;
  source.assetId = assetId;
  const nextStart = sourceStartUs !== undefined ? safeIntUs(sourceStartUs, 'sourceStartUs', 0) : 0;
  const mediaUs = ctx.assets[assetId]?.probe?.durationUs ?? asNum(asObj(asset.probeHint)?.durationUs);
  // A still has no length of its own (its probe says 1µs): the clip keeps its length.
  if (!keepDuration && String(asset.kind) !== 'image' && mediaUs && mediaUs > nextStart) {
    // The clip keeps its speed: the new media's length on the timeline is its own length over that speed.
    const sourceUs = mediaUs - nextStart;
    const oldEndUs = endOf(item);
    const durationUs = Math.max(1, Math.round(sourceUs / (linearRate(item) ?? 1)));
    source.sourceRange = { startUs: nextStart, durationUs: sourceUs };
    if (asObj(source.timeMapping)?.type !== 'linear') {
      source.timeMapping = { type: 'linear', rate: { numerator: 1, denominator: 1 }, reverse: false, boundary: 'hold' };
    }
    setRange(item, item.range.startUs, durationUs);
    ctx.makeRoomAfter(item, oldEndUs);
  } else if (sourceStartUs !== undefined) {
    const range = asObj(source.sourceRange);
    source.sourceRange = { startUs: nextStart, durationUs: asNum(range?.durationUs, item.range.durationUs)! };
  }
}

export function replaceAsset(ctx: EditDraft, op: Op<'replace_asset'>): void {
  if (alreadyApplied(ctx, 'replace_asset', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  const asset = ctx.doc.assets[op.assetId];
  if (!asset) throw new AppError('video.asset_not_found', `未找到素材：${op.assetId}`);
  const members = ctx.editableMembers(item);
  replaceOne(ctx, item, op.assetId, op.sourceStartUs, op.keepDuration);
  // New footage brings its own sound; a still or a silent video leaves none to play. A picture linked to a sound
  // replaced with music keeps its own footage, unlinked.
  const kind = String(asset.kind);
  const hasSound = kind === 'audio' || (kind === 'video' && ctx.assets[op.assetId]?.probe?.hasAudio !== false);
  for (const member of members) {
    if (member === item) continue;
    if (member.type === 'audio') {
      if (hasSound) replaceOne(ctx, member, op.assetId, op.sourceStartUs, op.keepDuration);
      else ctx.deleteItem(member.id);
    } else if (member.type === 'video' && kind === 'video') {
      replaceOne(ctx, member, op.assetId, op.sourceStartUs, op.keepDuration);
    } else ctx.leaveGroup(member);
  }
  markApplied(ctx, 'replace_asset', members, item);
}

/**
 * Keeps only the given item-time ranges of a clip, packed one after another from its start. Returns the pieces in
 * order; the first is the clip itself.
 */
function keepRanges(ctx: EditDraft, item: ItemEntity, ranges: ReadonlyArray<{ startUs: number; endUs: number }>) {
  const original = structuredClone(item);
  const pieces = ranges.map((_, index) => {
    if (index === 0) return item;
    const piece = structuredClone(original);
    piece.id = ctx.newId(`clip_${item.type}`);
    delete piece.linkGroupId;
    delete piece.markerIds;
    piece.materialInstanceIds = ctx.cloneMaterials(original.materialInstanceIds);
    return piece;
  });
  for (const id of item.markerIds ?? []) {
    const marker = ctx.doc.markers[id];
    const index = marker ? ranges.findIndex((r) => marker.timeUs >= r.startUs && marker.timeUs <= r.endUs) : -1;
    if (index <= 0) continue;
    marker!.owner = { type: 'item', id: pieces[index]!.id };
    (pieces[index]!.markerIds ??= []).push(id);
    item.markerIds = item.markerIds!.filter((other) => other !== id);
  }
  let cursor = item.range.startUs;
  let previous = item.id;
  for (const [index, piece] of pieces.entries()) {
    const range = ranges[index]!;
    sliceTiming(ctx, piece, range.startUs, range.endUs);
    sliceItemTime(ctx, piece, range.startUs, range.endUs);
    setRange(piece, cursor, range.endUs - range.startUs);
    cursor += range.endUs - range.startUs;
    const audio = asObj(piece.audio);
    if (audio && index > 0) delete audio.fadeInUs;
    if (audio && index < pieces.length - 1) delete audio.fadeOutUs;
    if (index > 0) dropAnimationEdge(piece, 'in');
    if (index < pieces.length - 1) dropAnimationEdge(piece, 'out');
    if (index > 0) {
      ctx.insertItem(piece, previous);
      previous = piece.id;
    }
  }
  const last = pieces.at(-1)!;
  if (last !== item)
    for (const tr of Object.values(ctx.doc.transitions)) if (tr.fromItemId === item.id) tr.fromItemId = last.id;
  for (const piece of pieces) regenerateAnimation(ctx, piece);
  return pieces;
}

export function removeSilence(ctx: EditDraft, op: Op<'remove_silence'>): void {
  if (alreadyApplied(ctx, 'remove_silence', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  const assetId = asObj(item.source)?.assetId;
  if (typeof assetId !== 'string') throw new AppError('video.invalid_operation', `片段 ${op.clipId} 缺少媒体素材`);
  const window = sourceWindow(item)!;
  const minimumUs = op.minimumSilenceUs ?? 300_000;
  const paddingUs = op.paddingUs ?? 40_000;
  const silences: Array<{ startUs: number; endUs: number }> = [];
  for (const seg of ctx.assets[assetId]?.probe?.silences ?? []) {
    if (op.thresholdDb !== undefined && seg.peakDb !== undefined && seg.peakDb > op.thresholdDb) continue;
    const startUs = Math.max(window.startUs, seg.startUs + paddingUs);
    const endUs = Math.min(window.endUs, seg.endUs - paddingUs);
    if (endUs - startUs >= minimumUs) silences.push({ startUs, endUs });
  }
  const removed = itemRangesForSource(item, silences);
  if (!removed) throw new AppError('video.invalid_operation', `片段 ${op.clipId} 有变速曲线，不能去除静音`);
  if (!removed.length) {
    ctx.warnings.push(`No removable silence found in clip ${op.clipId}`);
    return;
  }
  const kept: Array<{ startUs: number; endUs: number }> = [];
  let cursor = 0;
  for (const range of removed) {
    if (range.startUs > cursor) kept.push({ startUs: cursor, endUs: range.startUs });
    cursor = Math.max(cursor, range.endUs);
  }
  if (cursor < item.range.durationUs) kept.push({ startUs: cursor, endUs: item.range.durationUs });

  // Its linked clips of the same footage lose the same stretches.
  const members = ctx.editableMembers(item).filter((member) => {
    const same =
      member === item ||
      (asObj(member.source)?.assetId === assetId &&
        member.range.startUs === item.range.startUs &&
        member.range.durationUs === item.range.durationUs);
    if (!same) ctx.warnings.push(`Linked clip ${member.id} is not the same footage and keeps its silence`);
    return same;
  });
  const own = new Set(ctx.members(item).map((member) => member.id));
  const oldEnd = endOf(item);
  const trackIds = members.map((member) => member.trackId);
  markApplied(ctx, 'remove_silence', members, item);
  if (!kept.length) {
    for (const member of members) ctx.deleteItem(member.id);
    ctx.ripple(trackIds, oldEnd, -(oldEnd - item.range.startUs), own);
    return;
  }
  const keptUs = kept.reduce((sum, range) => sum + range.endUs - range.startUs, 0);
  const removedUs = item.range.durationUs - keptUs;
  const group = ctx.group(item);
  const piecesByMember = members.map((member) => keepRanges(ctx, member, kept));
  for (let index = 1; index < kept.length; index += 1) {
    const linked = piecesByMember.map((pieces) => pieces[index]!);
    for (const piece of linked) own.add(piece.id);
    if (linked.length >= 2) ctx.link(linked, group?.kind);
  }
  ctx.ripple(trackIds, oldEnd, -removedUs, own);
}

export function setSpeed(ctx: EditDraft, op: Op<'set_speed'>): void {
  if (alreadyApplied(ctx, 'set_speed', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  if (!isTimedMedia(item)) throw new AppError('video.invalid_operation', `只有视频和音频片段可以变速：${item.id}`);
  const members = ctx.editableMembers(item).filter(isTimedMedia);
  for (const member of members) {
    const oldEnd = endOf(member);
    const oldDuration = member.range.durationUs;
    const options = { ...(op.reverse !== undefined ? { reverse: op.reverse } : {}), keepDuration: op.keepDuration };
    let durationUs = oldDuration;
    if (op.ramp) durationUs = setRampSpeed(ctx, member, op.ramp, options);
    else if (op.rate !== undefined || op.ramp === null) {
      const rate = op.rate ?? Number(itemRate(member).toFixed(4));
      durationUs = setConstantSpeed(ctx, member, rate, options);
    } else if (op.reverse !== undefined) {
      const ramp = speedRampOf(member);
      durationUs = ramp
        ? setRampSpeed(ctx, member, ramp, { reverse: op.reverse, keepDuration: true })
        : setConstantSpeed(ctx, member, linearRate(member) ?? 1, { reverse: op.reverse });
    }
    const audio = asObj(member.audio);
    if (audio && op.preservePitch !== undefined) {
      if (!op.preservePitch) delete audio.pitchPolicy;
      else if (linearRate(member) !== undefined) audio.pitchPolicy = 'preserve';
      else ctx.warnings.push(`Clip ${member.id}: keeping the pitch needs a constant speed`);
    }
    if (durationUs !== oldDuration) {
      scaleItemTime(ctx, member, durationUs / oldDuration);
      setRange(member, member.range.startUs, durationUs);
      ctx.makeRoomAfter(member, oldEnd);
    }
  }
  markApplied(ctx, 'set_speed', members, item);
}

export function freezeFrame(ctx: EditDraft, op: Op<'freeze_frame'>): void {
  const item = ctx.editableItem(op.clipId);
  if (item.type === 'audio' || !asObj(item.visual)) {
    throw new AppError('video.not_visual', `片段 ${item.id} 没有画面，不能定格`);
  }
  const atUs = safeIntUs(op.atUs, 'atUs', 0);
  if (atUs < item.range.startUs || atUs >= endOf(item)) {
    throw new AppError('video.invalid_operation', '定格时间点必须位于片段内');
  }
  const holdUs = safeIntUs(op.durationUs ?? DEFAULT_FREEZE_US, 'durationUs', 1);
  const members = ctx.editableMembers(item);
  const group = ctx.group(item);
  const oldEnd = endOf(item);
  const linked: ItemEntity[] = [];
  for (const member of members) {
    const localUs = atUs - member.range.startUs;
    const inside = localUs >= 0 && localUs < member.range.durationUs;
    if (member.type === 'audio') {
      // The sound pauses: what plays after the frozen moment comes later, leaving silence.
      if (localUs > 0 && inside) {
        const right = splitItem(ctx, member, atUs);
        ctx.shift([right], holdUs);
        linked.push(member, right);
        continue;
      }
      if (member.range.startUs >= atUs) ctx.shift([member], holdUs);
    } else if (inside) {
      if (isTimedMedia(member)) insertHold(ctx, member, localUs, holdUs);
      else if (member.type === 'image') sliceTiming(ctx, member, 0, member.range.durationUs + holdUs);
      holdItemTime(ctx, member, localUs, holdUs);
      setRange(member, member.range.startUs, member.range.durationUs + holdUs);
    } else if (member.range.startUs >= atUs) ctx.shift([member], holdUs);
    linked.push(member);
  }
  if (linked.length >= 2 && linked.length !== members.length) ctx.link(linked, group?.kind);
  ctx.makeRoomAfter(item, oldEnd);
}

export function slipClip(ctx: EditDraft, op: Op<'slip_clip'>): void {
  if (alreadyApplied(ctx, 'slip_clip', op.clipId)) return;
  const item = ctx.editableItem(op.clipId);
  if (!isTimedMedia(item)) throw new AppError('video.invalid_operation', `只有视频和音频片段可以滑移素材：${item.id}`);
  const deltaUs = Math.round(op.deltaUs);
  if (!Number.isSafeInteger(deltaUs)) throw new AppError('video.invalid_operation', 'deltaUs 必须是整数微秒');
  const members = ctx.editableMembers(item).filter(isTimedMedia);
  for (const member of members) slipSource(ctx, member, deltaUs);
  markApplied(ctx, 'slip_clip', members, item);
}

function neighbour(ctx: EditDraft, item: ItemEntity, edge: 'start' | 'end'): ItemEntity | undefined {
  const track = ctx.track(item.trackId);
  return ctx
    .itemsOn(track)
    .find(
      (other) =>
        other !== item && (edge === 'end' ? other.range.startUs === endOf(item) : endOf(other) === item.range.startUs),
    );
}

/** Moves the edge the clip (and its linked clips) share at edgeUs to edgeUs + deltaUs. */
function moveEdge(ctx: EditDraft, item: ItemEntity, side: 'start' | 'end', edgeUs: number, deltaUs: number): void {
  for (const member of ctx.editableMembers(item)) {
    if (side === 'end' && endOf(member) === edgeUs) retrim(ctx, member, member.range.startUs, edgeUs + deltaUs);
    if (side === 'start' && member.range.startUs === edgeUs) retrim(ctx, member, edgeUs + deltaUs, endOf(member));
  }
}

export function rollEdit(ctx: EditDraft, op: Op<'roll_edit'>): void {
  const item = ctx.editableItem(op.clipId);
  const deltaUs = Math.round(op.deltaUs);
  if (!deltaUs) return;
  const other = neighbour(ctx, item, op.edge);
  if (!other) {
    throw new AppError('video.no_neighbor', `片段 ${item.id} 的${op.edge === 'end' ? '结尾' : '开头'}没有紧挨着的片段`);
  }
  const [left, right] = op.edge === 'end' ? [item, other] : [other, item];
  const cutUs = endOf(left);
  if (cutUs + deltaUs <= left.range.startUs || cutUs + deltaUs >= endOf(right)) {
    throw new AppError('video.invalid_operation', '剪辑点移动后会让其中一个片段长度为 0');
  }
  moveEdge(ctx, left, 'end', cutUs, deltaUs);
  moveEdge(ctx, right, 'start', cutUs, deltaUs);
}

export function slideClip(ctx: EditDraft, op: Op<'slide_clip'>): void {
  const item = ctx.editableItem(op.clipId);
  const deltaUs = Math.round(op.deltaUs);
  if (!deltaUs) return;
  const left = neighbour(ctx, item, 'start');
  const right = neighbour(ctx, item, 'end');
  if (!left || !right) {
    throw new AppError('video.no_neighbor', `片段 ${item.id} 两边都要有紧挨着的片段才能滑动；否则用 move_clip`);
  }
  if (left.range.durationUs + deltaUs < 1 || right.range.durationUs - deltaUs < 1) {
    throw new AppError('video.invalid_operation', '滑动后会让相邻片段长度为 0');
  }
  const startUs = item.range.startUs;
  const endUs = endOf(item);
  moveEdge(ctx, left, 'end', startUs, deltaUs);
  moveEdge(ctx, right, 'start', endUs, deltaUs);
  ctx.shift(ctx.editableMembers(item), deltaUs);
}

export function deleteRange(ctx: EditDraft, op: Op<'delete_range'>): void {
  const startUs = safeIntUs(op.startUs, 'startUs', 0);
  const endUs = safeIntUs(op.endUs, 'endUs', 0);
  if (endUs <= startUs) throw new AppError('video.invalid_operation', 'endUs 必须大于 startUs');
  const trackIds = clearRange(ctx, startUs, endUs, targetTracks(ctx, op.trackIds));
  if (!op.ripple) return;
  // Sequence markers belong to the whole timeline: they follow only an edit made on every track.
  const wholeTimeline = !op.trackIds?.length;
  if (wholeTimeline)
    for (const markerId of ctx.seq.markerIds) {
      const marker = ctx.doc.markers[markerId];
      if (marker?.owner.type === 'sequence' && marker.timeUs >= startUs && marker.timeUs < endUs)
        ctx.removeMarker(markerId);
    }
  ctx.ripple(trackIds, endUs, startUs - endUs, new Set(), wholeTimeline);
}

export function insertGap(ctx: EditDraft, op: Op<'insert_gap'>): void {
  const atUs = safeIntUs(op.atUs, 'atUs', 0);
  const durationUs = safeIntUs(op.durationUs, 'durationUs', 1);
  const trackIds = cutAt(ctx, atUs, targetTracks(ctx, op.trackIds));
  ctx.ripple(trackIds, atUs, durationUs, new Set(), !op.trackIds?.length);
}

/** A copy of a clip with its effects, keyframes, animation and markers, moved by deltaUs onto `track`. */
function copyItem(ctx: EditDraft, item: ItemEntity, id: string | undefined, deltaUs: number, track: TrackEntity) {
  const copy = structuredClone(item);
  copy.id = ctx.claimId(id, `clip_${item.type}`);
  copy.trackId = track.id;
  delete copy.linkGroupId;
  delete copy.markerIds;
  copy.materialInstanceIds = ctx.cloneMaterials(item.materialInstanceIds);
  setRange(copy, item.range.startUs + deltaUs, item.range.durationUs);
  if (copy.range.startUs < 0) throw new AppError('video.invalid_operation', '复制的片段不能从 0 之前开始');
  ctx.insertItem(copy);
  for (const markerId of item.markerIds ?? []) {
    const marker = ctx.doc.markers[markerId];
    if (!marker) continue;
    const markerCopy = {
      ...structuredClone(marker),
      id: ctx.newId('marker'),
      owner: { type: 'item' as const, id: copy.id },
    };
    ctx.doc.markers[markerCopy.id] = markerCopy;
    ctx.seq.markerIds.push(markerCopy.id);
    (copy.markerIds ??= []).push(markerCopy.id);
  }
  return copy;
}

export function duplicateClip(ctx: EditDraft, op: Op<'duplicate_clip'>): void {
  const item = ctx.item(op.clipId);
  const target = op.trackId ? ctx.track(op.trackId) : ctx.track(item.trackId);
  if (target.locked) throw new AppError('video.invalid_operation', `轨道已锁定：${target.id}`);
  if (target.kind !== trackKindFor(item)) {
    throw new AppError('video.invalid_operation', `片段类型 ${item.type} 不能放到 ${target.kind} 轨道`);
  }
  const members = ctx.members(item).filter((member) => {
    if (member === item || !ctx.isLocked(member)) return true;
    ctx.warnings.push(`Linked clip ${member.id} is on a locked track and was not copied`);
    return false;
  });
  const startUs = op.startUs !== undefined ? safeIntUs(op.startUs, 'startUs', 0) : endOf(item);
  const deltaUs = startUs - item.range.startUs;
  const memberTracks = members.map((member) => (member === item ? target : ctx.track(member.trackId)));
  // On a track whose clips may not overlap, the copy is inserted: what is in its way moves on.
  const endUs = startUs + item.range.durationUs;
  if (isExclusiveTrack(target) && ctx.itemsOn(target).some((other) => overlaps(other, startUs, endUs))) {
    ctx.ripple(cutAt(ctx, startUs, memberTracks), startUs, item.range.durationUs);
  }
  const group = ctx.group(item);
  const copies = members.map((member, index) =>
    copyItem(ctx, member, member === item ? op.newClipId : undefined, deltaUs, memberTracks[index]!),
  );
  if (copies.length >= 2) ctx.link(copies, group?.kind);
}

/** Moves clips to the nearest beat within maxOffsetUs; their linked clips move with them. */
export function snapToBeats(ctx: EditDraft, op: Op<'snap_to_beats'>, beatTimesUs: readonly number[]): void {
  const maxOffsetUs = safeIntUs(op.maxOffsetUs ?? 250_000, 'maxOffsetUs', 1);
  if (!beatTimesUs.length) {
    ctx.warnings.push('No beat markers available on audio tracks; analyze audio beats first');
    return;
  }
  const targetIds = op.clipIds?.length ? op.clipIds : (ctx.doc.tracks[STANDARD_TRACK_IDS.videoMain]?.itemIds ?? []);
  const targets = targetIds
    .map((id) => ctx.doc.items[id])
    .filter((item): item is ItemEntity => Boolean(item) && !ctx.isLocked(item!))
    .sort((a, b) => a.range.startUs - b.range.startUs);
  const targetSet = new Set(targets.map((item) => item.id));
  const prevEndByTrack = new Map<string, number>();
  for (const clip of targets) {
    let nearest = clip.range.startUs;
    let bestDist = maxOffsetUs + 1;
    for (const beat of beatTimesUs) {
      const dist = Math.abs(beat - clip.range.startUs);
      if (dist < bestDist) {
        bestDist = dist;
        nearest = beat;
      }
    }
    const track = ctx.doc.tracks[clip.trackId];
    const exclusive = isExclusiveTrack(track);
    const snapped = Math.max(exclusive ? (prevEndByTrack.get(clip.trackId) ?? 0) : 0, nearest);
    // On a track whose clips may not overlap, a snap that would run into the next clip is left out.
    const nextStartUs = exclusive
      ? Math.min(
          ...ctx
            .itemsOn(track!)
            .filter((other) => other !== clip && other.range.startUs >= clip.range.startUs)
            .map((other) => other.range.startUs),
        )
      : Infinity;
    if (bestDist <= maxOffsetUs && snapped !== clip.range.startUs && snapped + clip.range.durationUs <= nextStartUs) {
      const deltaUs = snapped - clip.range.startUs;
      const moving = ctx.members(clip).filter((member) => member === clip || !targetSet.has(member.id));
      ctx.shift(
        moving.filter((member) => !ctx.isLocked(member)),
        deltaUs,
      );
    }
    prevEndByTrack.set(clip.trackId, endOf(clip));
  }
}
