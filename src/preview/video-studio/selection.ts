// Which clips are selected, and how a click, a modifier or a marquee changes that. A video's picture and its sound
// are linked: choosing one chooses both unless Option picks a single side.
import { sameFootage } from '../../../shared/preview/video-clip-sound';
import type { VideoClipSummary, VideoProjectDetail, VideoTrackSummary } from '../../../shared/types/video-studio-types';

export type ClipSelection = ReadonlySet<string>;

export const EMPTY_SELECTION: ClipSelection = new Set();

/** Every clip in the project by id, with its track. */
export function clipIndex(project: Pick<VideoProjectDetail, 'tracks'>) {
  const index = new Map<string, { clip: VideoClipSummary; track: VideoTrackSummary }>();
  for (const track of project.tracks) for (const clip of track.clips) index.set(clip.id, { clip, track });
  return index;
}

/**
 * The clips linked with `clipId`, itself included. Linked groups come from the project; an older project whose
 * picture and sound were never linked falls back to finding the same footage at the same place on another track.
 */
export function linkedClips(project: Pick<VideoProjectDetail, 'tracks'>, clipId: string): string[] {
  const index = clipIndex(project);
  const clip = index.get(clipId)?.clip;
  if (!clip) return [];
  if (clip.linkedClipIds?.length) return [clipId, ...clip.linkedClipIds.filter((id) => id !== clipId && index.has(id))];
  const out = [clipId];
  for (const { clip: other } of index.values())
    if (
      !other.linkedClipIds?.length &&
      sameFootage(clip, other) &&
      (clip.kind === 'video') !== (other.kind === 'video')
    )
      out.push(other.id);
  return out;
}

export interface ClickModifiers {
  /** Shift: add to the selection. */
  readonly extend?: boolean;
  /** ⌘ / Ctrl: add or take away. */
  readonly toggle?: boolean;
  /** Option / Alt: this clip alone, without the clips linked to it. */
  readonly single?: boolean;
}

/** The selection after a click on a clip. */
export function clickSelection(
  project: Pick<VideoProjectDetail, 'tracks'>,
  current: ClipSelection,
  clipId: string,
  modifiers: ClickModifiers = {},
): ClipSelection {
  const group = modifiers.single ? [clipId] : linkedClips(project, clipId);
  if (modifiers.toggle) {
    const next = new Set(current);
    if (current.has(clipId)) for (const id of group) next.delete(id);
    else for (const id of group) next.add(id);
    return next;
  }
  if (modifiers.extend) return new Set([...current, ...group]);
  return new Set(group);
}

/** The ids with every clip linked to them added. */
export function withLinked(project: Pick<VideoProjectDetail, 'tracks'>, ids: Iterable<string>): ClipSelection {
  const out = new Set<string>();
  for (const id of ids) for (const linked of linkedClips(project, id)) out.add(linked);
  return out;
}

/** The clips a marquee from `startUs` to `endUs` across `trackIds` touches. */
export function marqueeSelection(
  project: Pick<VideoProjectDetail, 'tracks'>,
  area: { startUs: number; endUs: number; trackIds: readonly string[] },
  base: ClipSelection = EMPTY_SELECTION,
): ClipSelection {
  const from = Math.min(area.startUs, area.endUs),
    to = Math.max(area.startUs, area.endUs);
  const out = new Set(base);
  for (const track of project.tracks) {
    if (!area.trackIds.includes(track.id)) continue;
    for (const clip of track.clips) if (clip.startUs < to && clip.startUs + clip.durationUs > from) out.add(clip.id);
  }
  return out;
}

/** Drops ids that are no longer in the project (after an undo or a Bot's edit). */
export function pruneSelection(project: Pick<VideoProjectDetail, 'tracks'>, current: ClipSelection): ClipSelection {
  if (!current.size) return current;
  const index = clipIndex(project);
  let changed = false;
  const next = new Set<string>();
  for (const id of current) {
    if (index.has(id)) next.add(id);
    else changed = true;
  }
  return changed ? next : current;
}

/**
 * One clip per linked group, the picture where there is one, for operations the project carries over to the rest of
 * the group itself (split, trim, delete): sent for both sides they would act twice.
 */
export function oneClipPerGroup(project: Pick<VideoProjectDetail, 'tracks'>, ids: Iterable<string>): string[] {
  const index = clipIndex(project);
  const pictureFirst = [...new Set(ids)]
    .filter((id) => index.has(id))
    .sort((a, b) => Number(index.get(a)!.track.kind === 'audio') - Number(index.get(b)!.track.kind === 'audio'));
  const seen = new Set<string>(),
    out: string[] = [];
  for (const id of pictureFirst) {
    if (seen.has(id)) continue;
    for (const linked of linkedClips(project, id)) seen.add(linked);
    out.push(id);
  }
  return out;
}
