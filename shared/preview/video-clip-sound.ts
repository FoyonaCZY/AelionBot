import type { VideoClipSummary, VideoTrackSummary } from '../types/video-studio-types';

/**
 * Whether two clips are one video's picture and sound. The document does not link them: they are the same asset at
 * the same place and pace on two tracks.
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

/** The clip that plays a video clip's sound. Undefined for anything but a video's picture, or when it has no sound. */
export function soundOfPicture(
  tracks: readonly VideoTrackSummary[],
  picture: VideoClipSummary,
): VideoClipSummary | undefined {
  if (picture.kind !== 'video') return undefined;
  for (const track of tracks) {
    if (track.kind !== 'audio') continue;
    const sound = track.clips.find((clip) => sameFootage(clip, picture));
    if (sound) return sound;
  }
  return undefined;
}
