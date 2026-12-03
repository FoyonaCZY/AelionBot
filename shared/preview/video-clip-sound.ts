import type { VideoClipSummary, VideoTrackSummary } from '../types/video-studio-types';

/**
 * Whether two clips look like one video's picture and sound: the same asset at the same place and pace on two
 * tracks. Projects link such a pair (linkedClipIds); this recognizes the pairs of projects from before links.
 */
export function sameFootage(a: VideoClipSummary, b: VideoClipSummary): boolean {
  return (
    a.id !== b.id &&
    a.trackId !== b.trackId &&
    Boolean(a.assetId) &&
    a.assetId === b.assetId &&
    a.startUs === b.startUs &&
    a.durationUs === b.durationUs &&
    (a.sourceStartUs ?? 0) === (b.sourceStartUs ?? 0) &&
    (a.rate ?? 1) === (b.rate ?? 1)
  );
}

/** The clips linked with this one (a video's picture and its sound); edits to one apply to all of them. */
export function linkedClips(tracks: readonly VideoTrackSummary[], clip: VideoClipSummary): VideoClipSummary[] {
  if (!clip.linkedClipIds?.length) return [];
  const ids = new Set(clip.linkedClipIds);
  return tracks.flatMap((track) => track.clips.filter((other) => ids.has(other.id)));
}

/**
 * The clip that plays a video clip's sound: the sound clip linked with it, or one that looks like its sound in an
 * unlinked project. Undefined for anything but a video's picture, or when it has no sound.
 */
export function soundOfPicture(
  tracks: readonly VideoTrackSummary[],
  picture: VideoClipSummary,
): VideoClipSummary | undefined {
  if (picture.kind !== 'video') return undefined;
  const linked = linkedClips(tracks, picture).find((clip) => clip.kind === 'audio');
  if (linked || picture.linkedClipIds?.length) return linked;
  for (const track of tracks) {
    if (track.kind !== 'audio') continue;
    const sound = track.clips.find((clip) => !clip.linkedClipIds?.length && sameFootage(clip, picture));
    if (sound) return sound;
  }
  return undefined;
}
