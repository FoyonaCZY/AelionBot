// One Video Studio edit request's operations, applied to the draft in order, and the upkeep after them: pictures
// and sounds of one footage linked, animation presets fitted to new lengths, sound fades kept within their clips,
// and transitions moved with their clips (or dropped once those no longer meet).
import type { AelionProject, ItemEntity } from '@aelionsdk/project-schema';
import { AppError } from '../../../shared/errors';
import type { VideoEditOperation } from '../../../shared/types/video-studio-types';
import { animationOutOfDate, regenerateAnimation } from './video-animation';
import {
  addLayer,
  addText,
  importSubtitles,
  reorderEffect,
  setAnimation,
  setClipStyle,
  setEffect,
  setKeyframes,
  setMask,
  setTransition,
  updateLayer,
  updateText,
} from './video-edit-content';
import {
  asNum,
  asObj,
  dropSeparatedTransitions,
  fitTransition,
  sameJson,
  STANDARD_TRACK_IDS,
  type EditDraft,
} from './video-edit-draft';
import {
  addMarker,
  addTrack,
  autoDuck,
  linkClips,
  normalizeLoudness,
  removeAsset,
  removeMarker,
  removeTrack,
  renameAsset,
  setProject,
  unlinkClip,
  updateMarker,
  updateTrack,
} from './video-edit-project';
import {
  addClip,
  deleteClip,
  deleteRange,
  duplicateClip,
  freezeFrame,
  insertGap,
  moveClip,
  removeSilence,
  replaceAsset,
  rollEdit,
  setSpeed,
  slideClip,
  slipClip,
  snapToBeats,
  splitClip,
  trimClip,
} from './video-edit-timeline';
import { isTimedMedia } from './video-timing';

/** Applies one operation to the draft. `soundPlaced` names assets whose sound the request places itself. */
export function applyEditOperation(ctx: EditDraft, op: VideoEditOperation, soundPlaced: ReadonlySet<string>): void {
  switch (op.op) {
    case 'add_clip':
      return addClip(ctx, op, soundPlaced);
    case 'move_clip':
      return moveClip(ctx, op);
    case 'trim_clip':
      return trimClip(ctx, op);
    case 'split_clip':
      return splitClip(ctx, op);
    case 'delete_clip':
      return deleteClip(ctx, op);
    case 'replace_asset':
      return replaceAsset(ctx, op);
    case 'add_text':
      return addText(ctx, op);
    case 'update_text':
      return updateText(ctx, op);
    case 'import_subtitles':
      return importSubtitles(ctx, op);
    case 'set_transition':
      return setTransition(ctx, op);
    case 'set_effect':
      return setEffect(ctx, op);
    case 'reorder_effect':
      return reorderEffect(ctx, op);
    case 'set_keyframes':
      return setKeyframes(ctx, op);
    case 'set_animation':
      return setAnimation(ctx, op);
    case 'remove_silence':
      return removeSilence(ctx, op);
    case 'auto_duck':
      return autoDuck(ctx, op);
    case 'normalize_loudness':
      return normalizeLoudness(ctx, op);
    case 'snap_to_beats':
      return snapToBeats(ctx, op, beatTimes(ctx, op.audioClipId, op.audioTrackId));
    case 'set_track_audio':
    case 'update_track':
      return updateTrack(ctx, op);
    case 'add_track':
      return addTrack(ctx, op);
    case 'remove_track':
      return removeTrack(ctx, op);
    case 'set_clip_style': {
      setClipStyle(ctx, op);
      if (op.rate === undefined) return;
      if (isTimedMedia(ctx.item(op.clipId)))
        return setSpeed(ctx, { op: 'set_speed', clipId: op.clipId, rate: op.rate });
      ctx.warnings.push(`Clip ${op.clipId} has no media time, so its speed was left as it is`);
      return;
    }
    case 'set_speed':
      return setSpeed(ctx, op);
    case 'freeze_frame':
      return freezeFrame(ctx, op);
    case 'slip_clip':
      return slipClip(ctx, op);
    case 'roll_edit':
      return rollEdit(ctx, op);
    case 'slide_clip':
      return slideClip(ctx, op);
    case 'delete_range':
      return deleteRange(ctx, op);
    case 'insert_gap':
      return insertGap(ctx, op);
    case 'duplicate_clip':
      return duplicateClip(ctx, op);
    case 'add_layer':
      return addLayer(ctx, op);
    case 'update_layer':
      return updateLayer(ctx, op);
    case 'set_mask':
      return setMask(ctx, op);
    case 'link_clips':
      return linkClips(ctx, op);
    case 'unlink_clip':
      return unlinkClip(ctx, op);
    case 'add_marker':
      return addMarker(ctx, op);
    case 'update_marker':
      return updateMarker(ctx, op);
    case 'remove_marker':
      return removeMarker(ctx, op);
    case 'set_project':
      return setProject(ctx, op);
    case 'remove_asset':
      return removeAsset(ctx, op);
    case 'rename_asset':
      return renameAsset(ctx, op);
    case 'auto_captions':
      throw new AppError('video.speech_unavailable', '自动字幕需要通过视频工作室服务运行（需要语音识别）');
    case 'undo':
    case 'redo':
      return;
    default:
      throw new AppError('video.invalid_operation', `不支持的操作：${String((op as { op?: unknown }).op)}`);
  }
}

/** Before a request: a picture and sound of one footage from an older project are linked on its first edit. */
export function beginEditBatch(ctx: EditDraft): void {
  ctx.linkFootagePairs();
}

/** After a request's operations, against the project as it was before them. */
export function finishEditBatch(ctx: EditDraft, before: Readonly<AelionProject>): void {
  ctx.linkFootagePairs();
  for (const item of Object.values(ctx.doc.items)) {
    if (animationOutOfDate(item)) regenerateAnimation(ctx, item);
    const audio = asObj(item.audio);
    for (const fade of ['fadeInUs', 'fadeOutUs'] as const) {
      const value = asNum(audio?.[fade]);
      if (audio && value !== undefined && value > item.range.durationUs) audio[fade] = item.range.durationUs;
    }
  }
  const moved = (id: string) => {
    const now = ctx.doc.items[id];
    const was = before.items[id];
    return !was || !now || now.trackId !== was.trackId || !sameJson(now.range, was.range);
  };
  for (const tr of Object.values(ctx.doc.transitions)) {
    if (moved(tr.fromItemId) || moved(tr.toItemId)) fitTransition(ctx, tr.id);
  }
  dropSeparatedTransitions(ctx);
}

/** Beat times in sequence time from the chosen sound clip or track, or the music and voice tracks. */
function beatTimes(ctx: EditDraft, audioClipId?: string, audioTrackId?: string): number[] {
  const clips: ItemEntity[] = [];
  if (audioClipId) {
    const clip = ctx.doc.items[audioClipId];
    if (clip) clips.push(clip);
  } else {
    const trackIds = audioTrackId ? [audioTrackId] : [STANDARD_TRACK_IDS.audioBgm, STANDARD_TRACK_IDS.audioVoice];
    for (const id of trackIds) {
      const track = ctx.doc.tracks[id];
      if (track) clips.push(...ctx.itemsOn(track));
    }
    if (!clips.length && !audioTrackId)
      clips.push(...Object.values(ctx.doc.items).filter((item) => item.type === 'audio'));
  }
  const beats: number[] = [];
  for (const clip of clips) {
    const source = asObj(clip.source);
    const assetId = typeof source?.assetId === 'string' ? source.assetId : undefined;
    const probeBeats = assetId ? ctx.assets[assetId]?.probe?.beats : undefined;
    const mapping = asObj(source?.timeMapping);
    if (!probeBeats?.length || mapping?.type !== 'linear' || mapping.reverse) continue;
    const rate = asObj(mapping.rate);
    const speed = asNum(rate?.numerator, 1)! / (asNum(rate?.denominator, 1)! || 1);
    const srcStart = asNum(asObj(source?.sourceRange)?.startUs, 0)!;
    const srcEnd = srcStart + asNum(asObj(source?.sourceRange)?.durationUs, clip.range.durationUs)!;
    for (const beat of probeBeats) {
      if (beat.timeUs >= srcStart && beat.timeUs <= srcEnd) {
        beats.push(clip.range.startUs + Math.round((beat.timeUs - srcStart) / speed));
      }
    }
  }
  return beats.sort((a, b) => a - b);
}
