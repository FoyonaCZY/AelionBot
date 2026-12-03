// Snapping: a dragged edge or a dragged clip is held at the nearest place worth landing on — the playhead, another
// clip's edge, a marker, the in and out points — when it comes within a few pixels of one.
import type { VideoMarker, VideoTrackSummary } from '../../../shared/types/video-studio-types';

export interface SnapSources {
  readonly tracks: readonly VideoTrackSummary[];
  readonly playheadUs?: number;
  readonly markers?: readonly VideoMarker[];
  readonly inUs?: number;
  readonly outUs?: number;
  /** Clips being dragged: their own edges are not targets. */
  readonly excludeClipIds?: ReadonlySet<string>;
}

/** Every time worth snapping to, sorted and without repeats. */
export function snapPoints(sources: SnapSources): number[] {
  const points = new Set<number>([0]);
  if (sources.playheadUs !== undefined) points.add(Math.round(sources.playheadUs));
  if (sources.inUs !== undefined) points.add(sources.inUs);
  if (sources.outUs !== undefined) points.add(sources.outUs);
  for (const marker of sources.markers ?? []) {
    points.add(marker.timeUs);
    if (marker.durationUs > 0) points.add(marker.timeUs + marker.durationUs);
  }
  for (const track of sources.tracks)
    for (const clip of track.clips) {
      if (sources.excludeClipIds?.has(clip.id)) continue;
      points.add(clip.startUs);
      points.add(clip.startUs + clip.durationUs);
    }
  return [...points].sort((a, b) => a - b);
}

/** The point nearest `timeUs` within `reachUs`, or undefined. `points` must be sorted. */
export function nearestSnap(points: readonly number[], timeUs: number, reachUs: number): number | undefined {
  if (!points.length) return undefined;
  let low = 0,
    high = points.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (points[mid]! < timeUs) low = mid + 1;
    else high = mid;
  }
  let best: number | undefined;
  for (const index of [low - 1, low]) {
    const point = points[index];
    if (point === undefined || Math.abs(point - timeUs) > reachUs) continue;
    if (best === undefined || Math.abs(point - timeUs) < Math.abs(best - timeUs)) best = point;
  }
  return best;
}

/**
 * A span (a clip being moved) held by whichever of its two edges is nearer a point. Returns where it starts and
 * the point it is held at, if any.
 */
export function snapSpan(
  points: readonly number[],
  startUs: number,
  durationUs: number,
  reachUs: number,
): { startUs: number; snappedUs?: number } {
  const head = nearestSnap(points, startUs, reachUs),
    tail = nearestSnap(points, startUs + durationUs, reachUs);
  const headGap = head === undefined ? Infinity : Math.abs(head - startUs),
    tailGap = tail === undefined ? Infinity : Math.abs(tail - startUs - durationUs);
  if (head !== undefined && headGap <= tailGap) return { startUs: head, snappedUs: head };
  if (tail !== undefined && tail - durationUs >= 0) return { startUs: tail - durationUs, snappedUs: tail };
  return { startUs };
}
