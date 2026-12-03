import test from 'node:test';
import assert from 'node:assert/strict';
import type { VideoClipSummary } from '../shared/types/video-studio-types';
import { filmstripCount, frameNear, wavePeaks } from '../src/preview/video-studio/media-cache';
import {
  centredAnchor,
  clipTransform,
  fitScale,
  frameContains,
  frameOf,
  framesInViewer,
  rotate,
  rotationFromDrag,
  scaleFromHandle,
  snapToCanvas,
  storedCropSide,
  toStoredAnchor,
  toStoredPosition,
} from '../src/preview/video-studio/viewer-geometry';

const canvas = { width: 1920, height: 1080 };
const near = (actual: number, expected: number, message?: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, message ?? `${actual} ≈ ${expected}`);

function videoClip(extra: Partial<VideoClipSummary> = {}): VideoClipSummary {
  return { id: 'c', trackId: 't', kind: 'video', startUs: 0, durationUs: 5_000_000, enabled: true, ...extra };
}

test('fit follows the renderer: contain letterboxes, cover fills, none keeps pixels', () => {
  assert.deepEqual(fitScale({ x: 1080, y: 1920 }, canvas, 'contain'), { x: 1080 / 1920 / (1920 / 1080), y: 1 });
  assert.deepEqual(fitScale({ x: 1920, y: 1080 }, canvas, 'contain'), { x: 1, y: 1 });
  const cover = fitScale({ x: 1000, y: 1000 }, canvas, 'cover');
  near(cover.x, 1);
  near(cover.y, 1920 / 1080);
  assert.deepEqual(fitScale({ x: 960, y: 540 }, canvas, 'none'), { x: 0.5, y: 0.5 });
});

test('a portrait video on a landscape canvas sits centred at its fitted size', () => {
  const frame = frameOf(clipTransform(videoClip(), { width: 1080, height: 1920 }, canvas, 0));
  near(frame.cx, 960);
  near(frame.cy, 540);
  near(frame.height, 1080);
  near(frame.width, 1080 * (1080 / 1920));
});

test('a moved, scaled and cropped picture frames what is visible', () => {
  const clip = videoClip({
    style: {
      positionPx: { x: 400, y: 300 },
      scale: { x: 0.5, y: 0.5 },
      crop: { left: 0.5, top: 0, right: 0, bottom: 0 },
    },
  });
  const frame = frameOf(clipTransform(clip, { width: 1920, height: 1080 }, canvas, 0));
  // Half the width remains: the right half, centred a quarter of the scaled width right of the anchor.
  near(frame.width, 480);
  near(frame.height, 540);
  near(frame.cx, 400 + 240);
  near(frame.cy, 300);
});

test('text is framed by its box, and the anchor moves to its middle without moving it', () => {
  const clip: VideoClipSummary = {
    id: 'x',
    trackId: 't',
    kind: 'text',
    startUs: 0,
    durationUs: 1_000_000,
    enabled: true,
    textBox: { x: 100, y: 100, width: 400, height: 100 },
  };
  const transform = clipTransform(clip, undefined, canvas, 0);
  const frame = frameOf(transform);
  near(frame.cx, 300);
  near(frame.cy, 150);
  near(frame.width, 400);
  const centred = centredAnchor({ ...transform, scale: { x: 2, y: 2 }, rotationDeg: 30 });
  const before = frameOf({ ...transform, scale: { x: 2, y: 2 }, rotationDeg: 30 });
  const after = frameOf({ ...transform, scale: { x: 2, y: 2 }, rotationDeg: 30, ...centred });
  near(after.cx, before.cx);
  near(after.cy, before.cy);
  near(after.pivot.x, after.cx, 'the pivot is now the middle');
});

test('positions, anchors and crops run downwards from the top-left, like text boxes', () => {
  const clip = videoClip({ style: { positionPx: { x: 960, y: 300 }, scale: { x: 0.5, y: 0.5 }, crop: { top: 0.5 } } });
  const frame = frameOf(clipTransform(clip, { width: 1920, height: 1080 }, canvas, 0));
  // Centred 300 px from the top; crop.top trims the top edge, so the lower half is kept.
  near(frame.height, 270);
  near(frame.cy, 300 + 135);
  assert.equal(storedCropSide('top'), 'top');
  assert.deepEqual(toStoredPosition({ x: 10, y: 100 }, canvas), { x: 10, y: 100 });
  assert.deepEqual(toStoredAnchor({ x: 0.25, y: 0.25 }), { x: 0.25, y: 0.25 });
});

test('keyframed position is read at the playhead', () => {
  const clip = videoClip({
    keyframes: {
      position: [
        { timeUs: 0, value: { x: 0, y: 540 } },
        { timeUs: 1_000_000, value: { x: 1920, y: 540 } },
      ],
    },
  });
  near(clipTransform(clip, { width: 1920, height: 1080 }, canvas, 500_000).position.x, 960);
});

test('hit testing follows the rotation', () => {
  const frame = frameOf({
    ...clipTransform(videoClip({ style: { scale: { x: 0.2, y: 0.2 } } }), { width: 1920, height: 1080 }, canvas, 0),
    rotationDeg: 45,
  });
  assert.ok(frameContains(frame, { x: 960, y: 540 }));
  // The box's own corner is outside a box turned 45°.
  assert.ok(!frameContains(frame, { x: 960 + 190, y: 540 + 106 }));
  const turned = rotate({ x: 1, y: 0 }, 90);
  near(turned.x, 0);
  near(turned.y, 1);
});

test('corner handles scale freely or keep proportions; side handles scale one way', () => {
  const frame = frameOf(clipTransform(videoClip(), { width: 1920, height: 1080 }, canvas, 0));
  const corner = { x: 1920, y: 1080 };
  const free = scaleFromHandle(frame, 'se', corner, { x: 960 + 480, y: 540 + 540 }, false);
  near(free.x, 0.5);
  near(free.y, 1);
  const locked = scaleFromHandle(frame, 'se', corner, { x: 960 + 480, y: 540 + 540 }, true);
  near(locked.x, locked.y);
  const side = scaleFromHandle(frame, 'e', { x: 1920, y: 540 }, { x: 960 + 1920, y: 540 }, false);
  near(side.x, 2);
  near(side.y, 1);
  const flipped = scaleFromHandle(
    { ...frame, transform: { ...frame.transform, scale: { x: -1, y: 1 } } },
    'e',
    { x: 1920, y: 540 },
    { x: 1440, y: 540 },
    false,
  );
  near(flipped.x, -0.5, 'a mirrored picture stays mirrored');
});

test('the rotate handle turns about the pivot and snaps to 15° with Shift', () => {
  const frame = frameOf(clipTransform(videoClip(), { width: 1920, height: 1080 }, canvas, 0));
  near(rotationFromDrag(frame, { x: 960, y: 0 }, { x: 1920, y: 540 }, false), 90);
  near(rotationFromDrag(frame, { x: 960, y: 0 }, { x: 1500, y: 100 }, true) % 15, 0);
});

test('a moved picture is held at the canvas centre and edges', () => {
  const frame = frameOf(
    clipTransform(videoClip({ style: { scale: { x: 0.5, y: 0.5 } } }), { width: 1920, height: 1080 }, canvas, 0),
  );
  const held = snapToCanvas(frame, { x: 5, y: 300 }, canvas, 8);
  assert.equal(held.delta.x, 0);
  assert.equal(held.guides.x, 960);
  const edge = snapToCanvas(frame, { x: -476, y: 0 }, canvas, 8);
  assert.equal(edge.delta.x, -480, 'the left edge meets the canvas edge');
});

test('only clips with a picture of their own are framed', () => {
  assert.ok(framesInViewer({ kind: 'video' }));
  assert.ok(framesInViewer({ kind: 'text' }));
  assert.ok(!framesInViewer({ kind: 'audio' }));
  assert.ok(!framesInViewer({ kind: 'adjustment', layer: { layer: 'adjustment' } }));
});

test('thumbnails come in power-of-two strips per zoom, and the nearest frame is picked', () => {
  assert.equal(filmstripCount(10_000_000, 100, 80), 16);
  assert.equal(filmstripCount(10_000_000, 110, 80), 16, 'a nearby zoom shares the strip');
  assert.equal(filmstripCount(1_000_000, 1, 80), 4);
  assert.equal(filmstripCount(3_600_000_000, 2000, 80), 128);
  const frames = [0, 1, 2, 3].map((index) => ({
    timeUs: index * 1_000_000,
    dataUrl: `f${index}`,
    width: 1,
    height: 1,
  }));
  assert.equal(frameNear(frames, 1_400_000)?.dataUrl, 'f1');
  assert.equal(frameNear(frames, 1_600_000)?.dataUrl, 'f2');
  assert.equal(frameNear(frames, 9_000_000)?.dataUrl, 'f3');
  assert.equal(frameNear([], 0), undefined);
});

test('a clip draws the loudest peak each bar covers of its part of the waveform', () => {
  const peaks = [0.1, 0.9, 0.2, 0.4, 0.3, 0.5, 0, 0.7];
  // Two points a second; the clip plays seconds 1 to 3 (points 2..5) as two bars.
  assert.deepEqual(wavePeaks(peaks, 2, 1_000_000, 3_000_000, 2), [0.4, 0.5]);
  assert.deepEqual(wavePeaks(peaks, 2, 0, 4_000_000, 1), [0.9]);
  assert.deepEqual(wavePeaks([], 2, 0, 1, 3), []);
});
