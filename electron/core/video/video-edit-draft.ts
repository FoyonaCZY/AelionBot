// The draft a Video Studio edit request works on: a mutable copy of the project that every operation changes
// directly. Once a request's operations are done, emitDraftChanges turns the difference into one transaction, so an
// operation never has to describe its changes twice.
import { randomUUID } from 'node:crypto';
import type { JsonObject, JsonValue } from '@aelionsdk/core';
import type {
  AelionProject,
  CollectionName,
  ItemEntity,
  LinkGroupEntity,
  SequenceEntity,
  TrackEntity,
} from '@aelionsdk/project-schema';
import type { TransactionBuilder } from '@aelionsdk/transaction';
import { AppError } from '../../../shared/errors';
import type { VideoAssetInfo, VideoMediaProbe, VideoTrackKind } from '../../../shared/types/video-studio-types';

const COLLECTIONS: readonly CollectionName[] = [
  'assets',
  'sequences',
  'tracks',
  'items',
  'materialInstances',
  'transitions',
  'markers',
  'linkGroups',
];

export const STANDARD_TRACK_IDS = {
  videoMain: 'video-main',
  videoOverlay: 'video-overlay',
  captions: 'captions',
  audioVoice: 'audio-voice',
  audioBgm: 'audio-bgm',
} as const;

/** Set on a clip that was unlinked on purpose, so it is not linked again for looking like its picture's sound. */
export const UNLINKED_EXTENSION = 'aelion.unlinked';

/** What the project's repository knows about an asset beyond the document. */
export interface EditAssetMeta {
  kind: VideoAssetInfo['kind'];
  probe?: VideoMediaProbe;
}

export function asObj(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

export function asNum(value: unknown, fallback?: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function safeIntUs(value: number, label: string, min = 0): number {
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded < min) {
    throw new AppError('video.invalid_operation', `${label} 必须是 >= ${min} 的有效微秒数`);
  }
  return rounded;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Deep equality of JSON values; key order and keys holding undefined do not matter. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((value, index) => sameJson(value, other[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (!sameJson(left[key], right[key])) return false;
  return true;
}

/** A JSON copy without keys holding undefined, as the transaction admits. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The operations that turn `before` into `after`, field by field. */
export function emitDraftChanges(before: Readonly<AelionProject>, after: AelionProject, tx: TransactionBuilder): void {
  for (const collection of COLLECTIONS) {
    const prev = before[collection] as Record<string, JsonObject>;
    const next = after[collection] as Record<string, JsonObject>;
    for (const [id, entity] of Object.entries(next)) {
      const old = prev[id];
      if (!old) {
        tx.createEntity(collection, id, plain(entity));
        continue;
      }
      if (sameJson(old, entity)) continue;
      for (const [key, value] of Object.entries(entity)) {
        if (value === undefined) continue;
        if (!sameJson(old[key], value)) tx.setField(collection, id, [key], plain(value) as JsonValue);
      }
      for (const key of Object.keys(old)) {
        if (entity[key] === undefined) tx.removeField(collection, id, [key]);
      }
    }
    for (const id of Object.keys(prev)) if (!next[id]) tx.deleteEntity(collection, id);
  }
}

export function makeEntityId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function sanitizeEntityId(raw: string | undefined, prefix: string): string {
  if (!raw) return makeEntityId(prefix);
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._:-]/g, '_');
  if (!cleaned || !/^[A-Za-z]/.test(cleaned)) return `${prefix}_${cleaned || randomUUID().slice(0, 8)}`.slice(0, 120);
  return cleaned.slice(0, 120);
}

function entityIdTaken(project: Readonly<AelionProject>, id: string): boolean {
  return COLLECTIONS.some((collection) => Boolean((project[collection] as Record<string, unknown>)[id]));
}

export function findUnusedEntityId(project: Readonly<AelionProject>, prefix: string): string {
  for (;;) {
    const id = makeEntityId(prefix.slice(0, 100));
    if (!entityIdTaken(project, id)) return id;
  }
}

export function assertUnusedEntityId(project: Readonly<AelionProject>, id: string): void {
  if (entityIdTaken(project, id)) throw new AppError('video.invalid_operation', `实体 ID 已被占用：${id}`);
}

export const endOf = (item: { range: { startUs: number; durationUs: number } }): number =>
  item.range.startUs + item.range.durationUs;

export function setRange(item: ItemEntity, startUs: number, durationUs: number): void {
  item.range = { startUs, durationUs };
}

/** The kind of track a clip of this type goes on. */
export function trackKindFor(item: ItemEntity): VideoTrackKind {
  return item.type === 'audio' ? 'audio' : item.type === 'caption' ? 'caption' : 'visual';
}

export function isExclusiveTrack(track: TrackEntity | undefined): boolean {
  return track?.occupancy === 'exclusive' || (track?.occupancy === undefined && track?.role === 'storyline');
}

/**
 * The project being edited by one request, with the lookups and bookkeeping every operation shares. Operations
 * change `doc` in place; nothing reaches the project until the request's transaction is emitted.
 */
export class EditDraft {
  readonly seqId: string;
  readonly seq: SequenceEntity;
  /** `${op}:${clipId}` of edits a linked clip already received in this request, so naming it too is not a repeat. */
  readonly applied = new Set<string>();

  constructor(
    readonly doc: AelionProject,
    readonly assets: Readonly<Record<string, EditAssetMeta>>,
    readonly warnings: string[],
  ) {
    this.seqId = doc.settings.defaultSequenceId;
    const seq = doc.sequences[this.seqId];
    if (!seq) throw new AppError('video.invalid_operation', '项目缺少主序列');
    this.seq = seq;
  }

  get width(): number {
    return this.seq.format.width;
  }

  get height(): number {
    return this.seq.format.height;
  }

  item(id: string): ItemEntity {
    const item = this.doc.items[id];
    if (!item) throw new AppError('video.invalid_operation', `片段不存在：${id}`);
    return item;
  }

  track(id: string): TrackEntity {
    const track = this.doc.tracks[id];
    if (!track) throw new AppError('video.invalid_operation', `轨道不存在：${id}`);
    return track;
  }

  /** The clip's track, which has to be unlocked to edit it. */
  editableTrackOf(item: ItemEntity): TrackEntity {
    const track = this.track(item.trackId);
    if (track.locked) throw new AppError('video.invalid_operation', `轨道已锁定：${track.id}`);
    return track;
  }

  editableItem(id: string): ItemEntity {
    const item = this.item(id);
    this.editableTrackOf(item);
    return item;
  }

  isLocked(item: ItemEntity): boolean {
    return Boolean(this.doc.tracks[item.trackId]?.locked);
  }

  newId(prefix: string): string {
    return findUnusedEntityId(this.doc, prefix);
  }

  /** A caller-chosen ID, cleaned up and checked free; a fresh one when none is given. */
  claimId(raw: string | undefined, prefix: string): string {
    const id = raw ? sanitizeEntityId(raw, prefix) : this.newId(prefix);
    assertUnusedEntityId(this.doc, id);
    return id;
  }

  /**
   * The track a new clip of this kind goes on: the one asked for (which has to be of that kind and unlocked), or the
   * standard track for the kind, or any unlocked track of it, or a new one.
   */
  trackFor(requestedId: string | undefined, kind: VideoTrackKind, preferredId: string): TrackEntity {
    if (requestedId) {
      const found = this.track(requestedId);
      if (found.kind !== kind) {
        throw new AppError('video.invalid_operation', `轨道 ${requestedId} 类型不匹配，期望 ${kind}`);
      }
      if (found.locked) throw new AppError('video.invalid_operation', `轨道已锁定：${requestedId}`);
      return found;
    }
    const preferred = this.doc.tracks[preferredId];
    if (preferred && preferred.kind === kind && !preferred.locked) return preferred;
    const any = this.seq.trackIds.map((id) => this.doc.tracks[id]).find((t) => t?.kind === kind && !t.locked);
    if (any) return any;
    return this.addTrack(kind, kind === 'visual' ? 'Video' : kind === 'caption' ? 'Captions' : 'Audio');
  }

  /**
   * Where a title or layer goes when no track is named: the preferred overlay track if nothing on it overlaps
   * [startUs, endUs), else the lowest free overlay track of the kind above it, else a new one on top. Clips on one
   * track never cover each other, as in other editors.
   */
  freeTrackFor(
    requestedId: string | undefined,
    kind: VideoTrackKind,
    preferredId: string,
    startUs: number,
    endUs: number,
  ): TrackEntity {
    if (requestedId) return this.trackFor(requestedId, kind, preferredId);
    const free = (track: TrackEntity | undefined): boolean =>
      track !== undefined &&
      track.kind === kind &&
      !track.locked &&
      track.role !== 'storyline' &&
      this.itemsOn(track).every((item) => endOf(item) <= startUs || item.range.startUs >= endUs);
    const preferred = this.doc.tracks[preferredId];
    if (preferred && free(preferred)) return preferred;
    const order = this.seq.trackIds;
    const from = preferred ? order.indexOf(preferred.id) + 1 : 0;
    for (const id of [...order.slice(from), ...order.slice(0, from)]) {
      const track = this.doc.tracks[id];
      if (track && free(track)) return track;
    }
    return this.addTrack(kind, kind === 'visual' ? 'Overlay' : kind === 'caption' ? 'Captions' : 'Audio');
  }

  /** A new empty track, placed above the others of its kind unless an index (0 = bottom) is given. */
  addTrack(kind: VideoTrackKind, name: string, id?: string, index?: number): TrackEntity {
    const trackId = this.claimId(id, `track_${kind}`);
    const track: TrackEntity = {
      id: trackId,
      sequenceId: this.seqId,
      kind,
      name: name.slice(0, 256),
      role: 'overlay',
      occupancy: 'free',
      enabled: true,
      locked: false,
      itemIds: [],
      materialInstanceIds: [],
      ...(kind === 'audio' ? { audio: { gainDb: 0, pan: 0, muted: false, solo: false } } : {}),
    };
    this.doc.tracks[trackId] = track;
    const ids = this.seq.trackIds;
    let at = ids.length;
    if (index !== undefined) at = clamp(Math.round(index), 0, ids.length);
    else {
      const lastOfKind = ids.map((other) => this.doc.tracks[other]?.kind).lastIndexOf(kind);
      if (lastOfKind >= 0) at = lastOfKind + 1;
    }
    ids.splice(at, 0, trackId);
    return track;
  }

  itemsOn(track: TrackEntity): ItemEntity[] {
    return track.itemIds
      .map((id) => this.doc.items[id])
      .filter((item): item is ItemEntity => Boolean(item))
      .sort((a, b) => a.range.startUs - b.range.startUs);
  }

  mediaDurationUs(assetId: string | undefined): number | undefined {
    if (!assetId) return undefined;
    const meta = this.assets[assetId];
    const asset = this.doc.assets[assetId];
    const kind = meta?.kind ?? (typeof asset?.kind === 'string' ? asset.kind : undefined);
    if (kind !== 'video' && kind !== 'audio') return undefined;
    const fromProbe = meta?.probe?.durationUs;
    const fromHint = asNum(asObj(asset?.probeHint)?.durationUs);
    const duration = fromProbe && fromProbe > 1 ? fromProbe : fromHint;
    return duration && duration > 1 ? duration : undefined;
  }

  /** Puts a new clip on its track, right after `afterId` when given. */
  insertItem(item: ItemEntity, afterId?: string): void {
    const track = this.track(item.trackId);
    this.doc.items[item.id] = item;
    const index = afterId ? track.itemIds.indexOf(afterId) : -1;
    if (index >= 0) track.itemIds.splice(index + 1, 0, item.id);
    else track.itemIds.push(item.id);
  }

  moveToTrack(item: ItemEntity, track: TrackEntity): void {
    if (item.trackId === track.id) return;
    const from = this.doc.tracks[item.trackId];
    if (from) from.itemIds = from.itemIds.filter((id) => id !== item.id);
    track.itemIds.push(item.id);
    item.trackId = track.id;
  }

  removeTransition(id: string): void {
    const transition = this.doc.transitions[id];
    if (!transition) return;
    const seq = this.doc.sequences[transition.sequenceId];
    if (seq) seq.transitionIds = seq.transitionIds.filter((other) => other !== id);
    delete this.doc.transitions[id];
    delete this.doc.materialInstances[transition.materialInstanceId];
  }

  /** Copies of the given material instances with fresh IDs, for a copy of the clip that owns them. */
  cloneMaterials(ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      const original = this.doc.materialInstances[id];
      if (!original) continue;
      const copy = structuredClone(original);
      copy.id = this.newId('mat');
      this.doc.materialInstances[copy.id] = copy;
      out.push(copy.id);
    }
    return out;
  }

  removeMarker(id: string): void {
    const marker = this.doc.markers[id];
    if (!marker) return;
    this.seq.markerIds = this.seq.markerIds.filter((other) => other !== id);
    if (marker.owner.type === 'item') {
      const owner = this.doc.items[marker.owner.id];
      if (owner?.markerIds) {
        owner.markerIds = owner.markerIds.filter((other) => other !== id);
        if (!owner.markerIds.length) delete owner.markerIds;
      }
    }
    delete this.doc.markers[id];
  }

  /** Deletes a clip with what belongs to it: its transitions, markers, effects, link and the masks it provides. */
  deleteItem(id: string): void {
    const item = this.doc.items[id];
    if (!item) return;
    for (const transition of Object.values(this.doc.transitions)) {
      if (transition.fromItemId === id || transition.toItemId === id) this.removeTransition(transition.id);
    }
    for (const marker of Object.values(this.doc.markers)) {
      if (marker.owner.type === 'item' && marker.owner.id === id) this.removeMarker(marker.id);
    }
    this.leaveGroup(item);
    for (const other of Object.values(this.doc.items)) {
      const mask = asObj(asObj(other.visual)?.mask);
      if (mask?.sourceItemId === id) delete (other.visual as JsonObject).mask;
    }
    const track = this.doc.tracks[item.trackId];
    if (track) track.itemIds = track.itemIds.filter((other) => other !== id);
    for (const matId of item.materialInstanceIds) delete this.doc.materialInstances[matId];
    delete this.doc.items[id];
  }

  // Link groups -----------------------------------------------------------------------------------------------------

  group(item: ItemEntity): LinkGroupEntity | undefined {
    return item.linkGroupId ? this.doc.linkGroups[item.linkGroupId] : undefined;
  }

  /** The clip and the clips linked with it. */
  members(item: ItemEntity): ItemEntity[] {
    const group = this.group(item);
    if (!group) return [item];
    const members = group.itemIds.map((id) => this.doc.items[id]).filter((m): m is ItemEntity => Boolean(m));
    return members.includes(item) ? members : [item, ...members];
  }

  /** The linked clips an edit can reach; one on a locked track stays as it is, with a warning. */
  editableMembers(item: ItemEntity): ItemEntity[] {
    this.editableTrackOf(item);
    return this.members(item).filter((member) => {
      if (member === item || !this.isLocked(member)) return true;
      this.warnings.push(`Linked clip ${member.id} is on a locked track and was left as it is`);
      return false;
    });
  }

  /** Takes a clip out of its link group; a group left with one clip goes away. */
  leaveGroup(item: ItemEntity): void {
    const group = this.group(item);
    delete item.linkGroupId;
    if (!group) return;
    group.itemIds = group.itemIds.filter((id) => id !== item.id);
    if (group.syncOffsetsUs) delete group.syncOffsetsUs[item.id];
    if (group.itemIds.length < 2) {
      for (const id of group.itemIds) {
        const other = this.doc.items[id];
        if (other?.linkGroupId === group.id) delete other.linkGroupId;
      }
      delete this.doc.linkGroups[group.id];
    }
  }

  /** Links the clips into one new group (leaving the groups they were in). */
  link(items: readonly ItemEntity[], kind?: LinkGroupEntity['kind']): LinkGroupEntity | undefined {
    const unique = [...new Set(items)];
    for (const item of unique) this.leaveGroup(item);
    if (unique.length < 2) return undefined;
    const hasSound = unique.some((item) => item.type === 'audio');
    const hasPicture = unique.some((item) => item.type !== 'audio');
    const group: LinkGroupEntity = {
      id: this.newId('link'),
      kind: kind ?? (hasSound && hasPicture ? 'av-sync' : 'edit-group'),
      itemIds: unique.map((item) => item.id),
    };
    this.doc.linkGroups[group.id] = group;
    for (const item of unique) {
      item.linkGroupId = group.id;
      const extensions = asObj(item.extensions);
      if (extensions && UNLINKED_EXTENSION in extensions) {
        delete extensions[UNLINKED_EXTENSION];
        if (!Object.keys(extensions).length) delete item.extensions;
      }
    }
    return group;
  }

  /** Links each video picture with its sound when they sit unlinked as one footage (see footageKey). */
  linkFootagePairs(): void {
    const pictures = new Map<string, ItemEntity>();
    const free = (item: ItemEntity) => !item.linkGroupId && !asObj(item.extensions)?.[UNLINKED_EXTENSION];
    for (const item of Object.values(this.doc.items)) {
      const key = item.type === 'video' && free(item) ? footageKey(item) : undefined;
      if (key && !pictures.has(key)) pictures.set(key, item);
    }
    if (!pictures.size) return;
    for (const item of Object.values(this.doc.items)) {
      if (item.type !== 'audio' || !free(item)) continue;
      const key = footageKey(item);
      const picture = key ? pictures.get(key) : undefined;
      if (!picture || picture.trackId === item.trackId || picture.linkGroupId) continue;
      this.link([picture, item], 'av-sync');
      pictures.delete(key!);
    }
  }

  // Moving clips in time ------------------------------------------------------------------------------------------

  /** The clips plus every clip linked to one of them, transitively. */
  withPartners(items: Iterable<ItemEntity>, exclude: ReadonlySet<string> = new Set()): Set<ItemEntity> {
    const out = new Set<ItemEntity>();
    const queue = [...items];
    while (queue.length) {
      const item = queue.pop()!;
      if (out.has(item) || exclude.has(item.id)) continue;
      out.add(item);
      for (const member of this.members(item)) if (!out.has(member)) queue.push(member);
    }
    return out;
  }

  /** Moves clips by deltaUs, never before 0. */
  shift(items: Iterable<ItemEntity>, deltaUs: number): void {
    if (!deltaUs) return;
    for (const item of items) setRange(item, Math.max(0, item.range.startUs + deltaUs), item.range.durationUs);
  }

  /**
   * Ripple: the clips starting at or after pivotUs on these tracks move by deltaUs, with the clips linked to them so
   * their sound stays in step; with moveMarkers, so do the sequence's markers after the pivot.
   */
  ripple(
    trackIds: Iterable<string>,
    pivotUs: number,
    deltaUs: number,
    exclude: ReadonlySet<string> = new Set(),
    moveMarkers = false,
  ): void {
    if (!deltaUs) return;
    const moving: ItemEntity[] = [];
    for (const trackId of new Set(trackIds)) {
      const track = this.doc.tracks[trackId];
      if (!track || track.locked) continue;
      for (const item of this.itemsOn(track)) {
        if (item.range.startUs >= pivotUs && !exclude.has(item.id)) moving.push(item);
      }
    }
    this.shift(
      [...this.withPartners(moving, exclude)].filter((item) => !this.isLocked(item)),
      deltaUs,
    );
    if (!moveMarkers) return;
    for (const markerId of this.seq.markerIds) {
      const marker = this.doc.markers[markerId];
      if (marker?.owner.type === 'sequence' && marker.timeUs >= pivotUs) {
        marker.timeUs = Math.max(0, marker.timeUs + deltaUs);
      }
    }
  }

  /**
   * On a track whose clips may not overlap, makes room for a clip that grew from oldEndUs: the clips after it move
   * later by as much as it now covers them, with their linked clips.
   */
  makeRoomAfter(item: ItemEntity, oldEndUs: number): void {
    const track = this.doc.tracks[item.trackId];
    if (!track || !isExclusiveTrack(track)) return;
    const own = new Set(this.members(item).map((member) => member.id));
    const later = this.itemsOn(track).filter((other) => !own.has(other.id) && other.range.startUs >= oldEndUs);
    if (!later.length) return;
    const deltaUs = endOf(item) - later[0]!.range.startUs;
    if (deltaUs > 0) this.shift(this.withPartners(later, own), deltaUs);
  }
}

/**
 * Fits a transition to its two clips after either changed: it sits on their cut (the middle of an overlap, or the
 * end of the earlier clip) and is no longer than the shorter clip. A transition between clips on two tracks goes.
 */
export function fitTransition(ctx: EditDraft, transitionId: string): void {
  const tr = ctx.doc.transitions[transitionId];
  if (!tr) return;
  const from = ctx.doc.items[tr.fromItemId];
  const to = ctx.doc.items[tr.toItemId];
  if (!from || !to || from.trackId !== to.trackId) {
    ctx.removeTransition(tr.id);
    return;
  }
  const earlier = from.range.startUs <= to.range.startUs ? from : to;
  const later = earlier === from ? to : from;
  const overlapStart = Math.max(earlier.range.startUs, later.range.startUs);
  const overlapEnd = Math.min(endOf(earlier), endOf(later));
  const cutUs = overlapEnd > overlapStart ? Math.round((overlapStart + overlapEnd) / 2) : endOf(earlier);
  const durationUs = Math.min(
    tr.range.durationUs,
    Math.max(1, Math.min(earlier.range.durationUs, later.range.durationUs)),
  );
  tr.fromItemId = earlier.id;
  tr.toItemId = later.id;
  tr.trackId = earlier.trackId;
  tr.range = { startUs: Math.max(0, cutUs - Math.floor(durationUs / 2)), durationUs };
}

/**
 * A transition blends two clips at the cut between them. One left between clips that no longer meet, after a reorder
 * or a change of speed, would blend across whatever now sits there, so it goes. A gap it can still span is kept.
 */
export function dropSeparatedTransitions(ctx: EditDraft): void {
  for (const tr of Object.values(ctx.doc.transitions)) {
    const from = ctx.doc.items[tr.fromItemId];
    const to = ctx.doc.items[tr.toItemId];
    const fromEndUs = from ? endOf(from) : 0;
    const between = (id: string) => {
      const other = id === from?.id || id === to?.id ? undefined : ctx.doc.items[id];
      return Boolean(other && to && other.range.startUs < to.range.startUs && other.range.startUs >= fromEndUs);
    };
    if (
      from &&
      to &&
      from.trackId === to.trackId &&
      from.range.startUs <= to.range.startUs &&
      to.range.startUs - fromEndUs <= tr.range.durationUs &&
      !ctx.doc.tracks[from.trackId]?.itemIds.some(between)
    )
      continue;
    ctx.removeTransition(tr.id);
  }
}

/** What makes a video's picture and its sound one footage: the same asset at the same place and pace. */
function footageKey(item: ItemEntity): string | undefined {
  const source = asObj(item.source);
  if (typeof source?.assetId !== 'string') return undefined;
  const sourceStartUs = asNum(asObj(source.sourceRange)?.startUs, 0);
  const mapping = asObj(source.timeMapping);
  const rate = asObj(mapping?.rate);
  const pace =
    mapping?.type === 'linear' && rate
      ? `${String(rate.numerator)}/${String(rate.denominator)}${mapping.reverse ? 'r' : ''}`
      : JSON.stringify(mapping?.points ?? null);
  return [source.assetId, item.range.startUs, item.range.durationUs, sourceStartUs, pace].join(':');
}

// Colours ---------------------------------------------------------------------------------------------------------

const HEX_COLOR = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

export function assertHexColor(value: string, label = 'color'): string {
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) {
    throw new AppError('video.invalid_operation', `${label} 必须是 #RRGGBB 或 #RRGGBBAA 颜色`);
  }
  return value.toUpperCase();
}

/** A CSS hex colour as the document's linear-light sRGB colour. */
export function colorValue(hex: string, label?: string): JsonObject {
  const value = assertHexColor(hex, label);
  const channel = (offset: number) => Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
  const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const round = (n: number) => Number(n.toFixed(6));
  return {
    space: 'srgb-linear',
    rgba: [
      round(linear(channel(1))),
      round(linear(channel(3))),
      round(linear(channel(5))),
      value.length === 9 ? round(channel(7)) : 1,
    ],
  };
}

/** The document's colour as CSS hex; #RRGGBBAA when it is not opaque. */
export function colorHex(value: unknown): string | undefined {
  const rgba = asObj(value)?.rgba;
  if (!Array.isArray(rgba) || rgba.length !== 4 || rgba.some((c) => typeof c !== 'number')) return undefined;
  const [r, g, b, a] = rgba as number[];
  const encode = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
  const byte = (c: number) =>
    Math.round(clamp(c, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  const hex = `#${byte(encode(r!))}${byte(encode(g!))}${byte(encode(b!))}`;
  return a! < 1 ? `${hex}${byte(a!)}` : hex;
}
