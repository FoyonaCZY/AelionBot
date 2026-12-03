// Thumbnails and waveforms for the timeline, fetched lazily for the clips in view and kept for the session. The
// main process caches them on disk too (videoAssetFilmstrip, videoAssetWaveform); here they are kept per asset and
// zoom bucket so scrolling back is instant. Failures are remembered so an engine without them is not asked again.
import { useEffect, useState } from 'react';
import type { VideoAssetWaveform, VideoFilmstripFrame } from '../../../shared/types/video-studio-types';

type Entry<T> = { value?: T; failed?: boolean; promise?: Promise<T | undefined>; listeners: Set<() => void> };

const filmstrips = new Map<string, Entry<VideoFilmstripFrame[]>>();
const waveforms = new Map<string, Entry<VideoAssetWaveform>>();
const MAX_ENTRIES = 400;

/** Two requests at a time, newest first: what was scrolled past is fetched last. */
const queue: Array<() => Promise<void>> = [];
let running = 0;
function schedule(task: () => Promise<void>) {
  queue.unshift(task);
  pump();
}
function pump() {
  while (running < 2 && queue.length) {
    const task = queue.shift()!;
    running += 1;
    void task().finally(() => {
      running -= 1;
      pump();
    });
  }
}

function load<T>(map: Map<string, Entry<T>>, key: string, fetcher: () => Promise<T>): Entry<T> {
  let entry = map.get(key);
  if (entry) return entry;
  if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value!);
  entry = { listeners: new Set() };
  map.set(key, entry);
  const current = entry;
  current.promise = new Promise<T | undefined>((resolve) =>
    schedule(async () => {
      try {
        current.value = await fetcher();
      } catch {
        current.failed = true;
      }
      for (const listener of current.listeners) listener();
      resolve(current.value);
    }),
  );
  return current;
}

function useEntry<T>(entry: Entry<T> | undefined): T | undefined {
  const [, refresh] = useState(0);
  const shown = entry?.value;
  useEffect(() => {
    if (!entry) return;
    const listener = () => refresh((count) => count + 1);
    // It may have arrived between the render and this effect.
    if (entry.value !== shown) return listener();
    if (entry.failed) return;
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }, [entry, shown]);
  return shown;
}

/** Frames per asset at a zoom: a power of two, so nearby zooms share one strip. */
export function filmstripCount(assetUs: number, pps: number, tileWidthPx: number): number {
  const needed = ((assetUs / 1_000_000) * pps) / Math.max(16, tileWidthPx);
  return Math.min(128, Math.max(4, 2 ** Math.ceil(Math.log2(Math.max(1, needed)))));
}

/** The asset's thumbnails at `count` frames over its length, once fetched. */
export function useFilmstrip(
  projectId: string,
  assetId: string | undefined,
  count: number,
  height: number,
  enabled: boolean,
): VideoFilmstripFrame[] | undefined {
  const key = `${projectId}|${assetId}|${count}|${height}`;
  const entry =
    enabled && assetId && window.aelion?.videoAssetFilmstrip
      ? load(filmstrips, key, () => window.aelion.videoAssetFilmstrip({ projectId, assetId, count, height }))
      : undefined;
  return useEntry(entry);
}

/** The asset's peaks at 50 a second, once fetched. */
export function useWaveform(
  projectId: string,
  assetId: string | undefined,
  enabled: boolean,
): VideoAssetWaveform | undefined {
  const key = `${projectId}|${assetId}`;
  const entry =
    enabled && assetId && window.aelion?.videoAssetWaveform
      ? load(waveforms, key, () => window.aelion.videoAssetWaveform({ projectId, assetId, pointsPerSecond: 50 }))
      : undefined;
  return useEntry(entry);
}

/** The frame of a strip nearest a source time. */
export function frameNear(frames: readonly VideoFilmstripFrame[], timeUs: number): VideoFilmstripFrame | undefined {
  if (!frames.length) return undefined;
  let low = 0,
    high = frames.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (frames[mid]!.timeUs < timeUs) low = mid + 1;
    else high = mid;
  }
  const after = frames[low]!,
    before = frames[Math.max(0, low - 1)]!;
  return Math.abs(before.timeUs - timeUs) <= Math.abs(after.timeUs - timeUs) ? before : after;
}

/**
 * A clip's part of a waveform, resampled to `columns` peaks (one per bar on screen), each the loudest it covers.
 */
export function wavePeaks(
  peaks: readonly number[],
  pointsPerSecond: number,
  sourceStartUs: number,
  sourceEndUs: number,
  columns: number,
): number[] {
  const out: number[] = [];
  if (!peaks.length || columns <= 0 || sourceEndUs <= sourceStartUs) return out;
  const first = (sourceStartUs / 1_000_000) * pointsPerSecond,
    last = (sourceEndUs / 1_000_000) * pointsPerSecond,
    span = (last - first) / columns;
  for (let column = 0; column < columns; column++) {
    const from = first + column * span,
      to = from + span;
    let peak = 0;
    const lo = Math.max(0, Math.floor(from)),
      hi = Math.min(peaks.length - 1, Math.max(lo, Math.ceil(to) - 1));
    for (let index = lo; index <= hi; index++) peak = Math.max(peak, Math.abs(peaks[index] ?? 0));
    out.push(Math.min(1, peak));
  }
  return out;
}
