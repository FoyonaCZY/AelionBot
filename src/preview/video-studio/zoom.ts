// Timeline zoom: pixels per second, from an hour on one screen down to single frames, and the ruler that goes with it.
import { frameRate, frameUs, US_PER_SEC } from './timecode';

/** Low enough for an hour-long timeline to fit a narrow panel. */
export const ZOOM_MIN_PPS = 0.1;
/** One frame is at least this wide at the closest zoom. */
const FRAME_PX_AT_MAX = 16;

export function zoomMaxPps(fps: number): number {
  return Math.max(480, frameRate(fps) * FRAME_PX_AT_MAX);
}

export function clampZoom(pps: number, fps: number): number {
  if (!Number.isFinite(pps)) return ZOOM_MIN_PPS;
  return Math.min(zoomMaxPps(fps), Math.max(ZOOM_MIN_PPS, pps));
}

/** One step of ⌘+ / ⌘−: a quarter closer or further, so each press feels the same at every zoom. */
export function zoomStep(pps: number, direction: 1 | -1, fps: number): number {
  return clampZoom(direction > 0 ? pps * 1.25 : pps / 1.25, fps);
}

/** A pinch or ⌘-wheel delta (pixels, positive away from the person) as a zoom factor. */
export function wheelZoom(pps: number, deltaY: number, fps: number): number {
  return clampZoom(pps * Math.exp(-deltaY * 0.01), fps);
}

/** The zoom that shows the whole timeline in `viewportPx`, with a little room after the end. */
export function fitZoom(totalUs: number, viewportPx: number, fps: number): number {
  const seconds = Math.max(1, totalUs / US_PER_SEC) * 1.04;
  return clampZoom(Math.max(1, viewportPx) / seconds, fps);
}

/** A slider position (0..1) for a zoom, on a log scale so the near end gets as much travel as the far one. */
export function zoomToSlider(pps: number, fps: number): number {
  const min = Math.log(ZOOM_MIN_PPS),
    max = Math.log(zoomMaxPps(fps));
  return (Math.log(clampZoom(pps, fps)) - min) / (max - min);
}

export function sliderToZoom(position: number, fps: number): number {
  const min = Math.log(ZOOM_MIN_PPS),
    max = Math.log(zoomMaxPps(fps));
  return clampZoom(Math.exp(min + Math.min(1, Math.max(0, position)) * (max - min)), fps);
}

/** Where to scroll so `anchorUs` stays `offsetPx` from the lane's left edge at a new zoom. */
export function anchoredScroll(anchorUs: number, offsetPx: number, pps: number): number {
  return Math.max(0, (anchorUs / US_PER_SEC) * pps - offsetPx);
}

const SECOND_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const FRAME_STEPS = [1, 2, 5, 10];

/**
 * The ruler's spacing at a zoom: labelled ticks at least ~90 px apart and unlabelled ones between them. Below a
 * second apart the steps are whole frames, so a label never falls between two frames.
 */
export function rulerSteps(pps: number, fps: number): { majorUs: number; minorUs: number } {
  const minMajorPx = 90;
  const frame = frameUs(fps);
  for (const frames of FRAME_STEPS) {
    const majorUs = frame * frames;
    if ((majorUs / US_PER_SEC) * pps >= minMajorPx) return { majorUs, minorUs: frames >= 10 ? frame * 2 : frame };
  }
  for (const seconds of SECOND_STEPS) {
    if (seconds * pps >= minMajorPx) {
      const minor = seconds >= 60 ? seconds / 6 : seconds >= 10 ? seconds / 5 : seconds === 1 ? 0.25 : seconds / 5;
      return { majorUs: seconds * US_PER_SEC, minorUs: minor * US_PER_SEC };
    }
  }
  return { majorUs: 7200 * US_PER_SEC, minorUs: 1200 * US_PER_SEC };
}

/** The tick times from `fromUs` to `toUs`, aligned to the step. */
export function ticksBetween(fromUs: number, toUs: number, stepUs: number): number[] {
  if (stepUs <= 0) return [];
  const out: number[] = [];
  const first = Math.max(0, Math.floor(fromUs / stepUs));
  for (let index = first; index * stepUs <= toUs && out.length < 2000; index++) out.push(Math.round(index * stepUs));
  return out;
}
