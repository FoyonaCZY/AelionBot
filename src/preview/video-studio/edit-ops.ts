// Turns what someone did in the studio into edit operations (shared/types/video-studio-types.ts). Pure: the timeline,
// the keyboard and the tests build the same lists.
import type {
  VideoClipSummary,
  VideoEditOperation,
  VideoProjectDetail,
  VideoSpeedRampPoint,
  VideoTrackKind,
  VideoTrackSummary,
} from '../../../shared/types/video-studio-types';
import { clipIndex, oneClipPerGroup } from './selection';
import { frameUs } from './timecode';

type Tracks = Pick<VideoProjectDetail, 'tracks'>;

/**
 * Splits at `atUs`: the given clips, or every clip under it on unlocked tracks when `clipIds` is 'all'. A clip is
 * only cut where both halves keep at least one frame; its linked sound is cut with it by the project.
 */
export function splitOperations(
  project: Tracks & { fps: number },
  atUs: number,
  clipIds: Iterable<string> | 'all',
): VideoEditOperation[] {
  const frame = frameUs(project.fps);
  const candidates: string[] = [];
  for (const track of project.tracks) {
    if (track.locked) continue;
    for (const clip of track.clips)
      if (atUs >= clip.startUs + frame && atUs <= clip.startUs + clip.durationUs - frame) candidates.push(clip.id);
  }
  const wanted = clipIds === 'all' ? candidates : candidates.filter((id) => new Set(clipIds).has(id));
  return oneClipPerGroup(project, wanted).map((clipId) => ({ op: 'split_clip', clipId, atUs: Math.round(atUs) }));
}

/** Deletes the clips; `ripple` closes the gaps they leave. Locked tracks are left alone. */
export function deleteOperations(project: Tracks, clipIds: Iterable<string>, ripple: boolean): VideoEditOperation[] {
  const index = clipIndex(project);
  const ids = [...clipIds].filter((id) => index.has(id) && !index.get(id)!.track.locked);
  // Ripple deletes from the end backwards, so each gap closes without moving a clip still to be deleted.
  return oneClipPerGroup(project, ids)
    .sort((a, b) => index.get(b)!.clip.startUs - index.get(a)!.clip.startUs)
    .map((clipId) => ({ op: 'delete_clip', clipId, ...(ripple ? { ripple: true } : {}) }));
}

/** Moves clips by `deltaUs` (a nudge). Every clip is sent with its absolute start, so linked clips stay together. */
export function shiftOperations(project: Tracks, clipIds: Iterable<string>, deltaUs: number): VideoEditOperation[] {
  const index = clipIndex(project);
  const clips = [...new Set(clipIds)]
    .map((id) => index.get(id))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry && !entry.track.locked));
  if (!clips.length || !deltaUs) return [];
  // Nothing may go before zero: the whole group stops where its earliest clip reaches it.
  const earliest = Math.min(...clips.map(({ clip }) => clip.startUs));
  const delta = Math.max(-earliest, deltaUs);
  if (!delta) return [];
  // Moving right, the last clip goes first, so none lands on one that has not moved yet; left, the first.
  return clips
    .sort((a, b) => (delta > 0 ? b.clip.startUs - a.clip.startUs : a.clip.startUs - b.clip.startUs))
    .map(({ clip, track }) => ({ op: 'move_clip', clipId: clip.id, trackId: track.id, startUs: clip.startUs + delta }));
}

/** What ⌘C keeps: each clip and where it sat relative to the first one. */
export interface ClipboardEntry {
  readonly clipId: string;
  readonly trackId: string;
  readonly offsetUs: number;
}

export function copyEntries(project: Tracks, clipIds: Iterable<string>): ClipboardEntry[] {
  const index = clipIndex(project);
  const ids = oneClipPerGroup(project, clipIds);
  if (!ids.length) return [];
  const first = Math.min(...ids.map((id) => index.get(id)!.clip.startUs));
  return ids.map((id) => {
    const { clip, track } = index.get(id)!;
    return { clipId: id, trackId: track.id, offsetUs: clip.startUs - first };
  });
}

/** ⌘V: copies of the clipboard's clips at the playhead, each on the track it came from, keeping their spacing. */
export function pasteOperations(
  project: Tracks,
  entries: readonly ClipboardEntry[],
  atUs: number,
): VideoEditOperation[] {
  const index = clipIndex(project);
  const tracks = new Set(project.tracks.map((track) => track.id));
  return entries
    .filter((entry) => index.has(entry.clipId))
    .map((entry) => ({
      op: 'duplicate_clip' as const,
      clipId: entry.clipId,
      startUs: Math.max(0, Math.round(atUs + entry.offsetUs)),
      ...(tracks.has(entry.trackId) ? { trackId: entry.trackId } : {}),
    }));
}

/** ⌘D: a copy of each clip right after it. */
export function duplicateOperations(project: Tracks, clipIds: Iterable<string>): VideoEditOperation[] {
  return oneClipPerGroup(project, clipIds).map((clipId) => ({ op: 'duplicate_clip', clipId }));
}

/** Every cut on the timeline: clip starts and ends, and the start, sorted. */
export function editPoints(project: Tracks): number[] {
  const points = new Set<number>([0]);
  for (const track of project.tracks) {
    if (!track.enabled) continue;
    for (const clip of track.clips) {
      if (!clip.enabled) continue;
      points.add(clip.startUs);
      points.add(clip.startUs + clip.durationUs);
    }
  }
  return [...points].sort((a, b) => a - b);
}

/** The edit point before or after `timeUs` (more than half a frame away), for ↑ and ↓. */
export function adjacentEditPoint(
  points: readonly number[],
  timeUs: number,
  direction: 1 | -1,
  fps: number,
): number | undefined {
  const slack = frameUs(fps) / 2;
  if (direction > 0) return points.find((point) => point > timeUs + slack);
  for (let index = points.length - 1; index >= 0; index--) if (points[index]! < timeUs - slack) return points[index];
  return undefined;
}

/** Two clips that meet on a track: where a transition can go. */
export interface TrackCut {
  readonly from: VideoClipSummary;
  readonly to: VideoClipSummary;
  readonly atUs: number;
}

/** The cuts on a picture track: neighbours that meet (within a frame). */
export function trackCuts(track: VideoTrackSummary, fps: number): TrackCut[] {
  if (track.kind !== 'visual') return [];
  const slack = frameUs(fps);
  const clips = [...track.clips].sort((a, b) => a.startUs - b.startUs);
  const cuts: TrackCut[] = [];
  for (let index = 1; index < clips.length; index++) {
    const from = clips[index - 1]!,
      to = clips[index]!;
    const end = from.startUs + from.durationUs;
    if (Math.abs(to.startUs - end) <= slack && from.kind !== 'audio' && to.kind !== 'audio')
      cuts.push({ from, to, atUs: to.startUs });
  }
  return cuts;
}

/** The track kinds a clip may move to. */
export function trackKindFor(clip: Pick<VideoClipSummary, 'kind'>): VideoTrackKind {
  if (clip.kind === 'audio') return 'audio';
  if (clip.kind === 'caption') return 'caption';
  return 'visual';
}

/**
 * The display order of tracks: the picture tracks from the top layer down (a higher index draws on top), captions
 * above them, then the sound tracks in order.
 */
export function displayTracks<T extends Pick<VideoTrackSummary, 'kind'>>(tracks: readonly T[]): T[] {
  const sound = tracks.filter((track) => track.kind === 'audio');
  const picture = tracks.filter((track) => track.kind !== 'audio').reverse();
  return [...picture, ...sound];
}

/**
 * The project index for a track dragged to `displayIndex` among the displayed tracks of its own kind group (picture
 * and captions, or sound). Undefined when the drop leaves it where it is or crosses into the other group.
 */
export function reorderIndex(
  tracks: readonly Pick<VideoTrackSummary, 'id' | 'kind'>[],
  trackId: string,
  displayIndex: number,
): number | undefined {
  const shown = displayTracks(tracks);
  const from = shown.findIndex((track) => track.id === trackId);
  if (from < 0) return undefined;
  const moving = shown[from]!;
  const target = shown[Math.max(0, Math.min(shown.length - 1, displayIndex))]!;
  if (target.id === moving.id || (target.kind === 'audio') !== (moving.kind === 'audio')) return undefined;
  return tracks.findIndex((track) => track.id === target.id);
}

/** Speed ramp presets: where the speed changes over the clip, as fractions of its length. */
export const SPEED_RAMPS: ReadonlyArray<{ id: string; label: string; points: ReadonlyArray<[number, number]> }> = [
  {
    id: 'montage',
    label: '蒙太奇',
    points: [
      [0, 2.5],
      [0.35, 0.6],
      [0.65, 2.5],
    ],
  },
  {
    id: 'hero',
    label: '英雄时刻',
    points: [
      [0, 1],
      [0.3, 0.25],
      [0.7, 1],
    ],
  },
  {
    id: 'bullet',
    label: '子弹时间',
    points: [
      [0, 1.5],
      [0.4, 0.15],
      [0.6, 1.5],
    ],
  },
  {
    id: 'jump',
    label: '跳接',
    points: [
      [0, 1],
      [0.3, 5],
      [0.45, 1],
      [0.7, 5],
      [0.85, 1],
    ],
  },
  {
    id: 'flash-in',
    label: '闪进',
    points: [
      [0, 5],
      [0.4, 1],
    ],
  },
  {
    id: 'flash-out',
    label: '闪出',
    points: [
      [0, 1],
      [0.6, 5],
    ],
  },
];

/** A preset's ramp for a clip of `durationUs`, in item time. */
export function speedRampPoints(presetId: string, durationUs: number): VideoSpeedRampPoint[] | undefined {
  const preset = SPEED_RAMPS.find((item) => item.id === presetId);
  if (!preset) return undefined;
  return preset.points.map(([at, rate]) => ({ atUs: Math.round(at * durationUs), rate }));
}

/** Which ramp preset a clip's ramp came from, if it is one of them unchanged. */
export function matchSpeedRamp(points: readonly VideoSpeedRampPoint[] | undefined, durationUs: number) {
  if (!points?.length) return undefined;
  return SPEED_RAMPS.find(
    (preset) =>
      preset.points.length === points.length &&
      preset.points.every(
        ([at, rate], index) =>
          Math.abs(points[index]!.rate - rate) < 0.01 &&
          Math.abs(points[index]!.atUs - at * durationUs) <= Math.max(50_000, durationUs * 0.05),
      ),
  )?.id;
}
