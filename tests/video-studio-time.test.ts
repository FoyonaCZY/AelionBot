import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRulerLabel,
  formatTimecode,
  frameToUs,
  parseTimecode,
  snapToFrame,
  usToFrame,
} from '../src/preview/video-studio/timecode';
import {
  anchoredScroll,
  clampZoom,
  fitZoom,
  rulerSteps,
  sliderToZoom,
  ticksBetween,
  wheelZoom,
  zoomMaxPps,
  zoomStep,
  zoomToSlider,
  ZOOM_MIN_PPS,
} from '../src/preview/video-studio/zoom';
import { studioCommand, SHORTCUT_GROUPS } from '../src/preview/video-studio/keyboard';
import { isNewerRevision } from '../src/preview/video-studio/use-studio-project';

test('timecode reads HH:MM:SS:FF at the project frame rate', () => {
  assert.equal(formatTimecode(0, 30), '00:00:00:00');
  assert.equal(formatTimecode(1_500_000, 30), '00:00:01:15');
  assert.equal(formatTimecode(3_723_000_000 + 400_000, 25), '01:02:03:10');
  // NTSC rates count frames at the real rate and label them at the nominal one.
  assert.equal(formatTimecode(frameToUs(30, 29.97), 29.97), '00:00:01:00');
  assert.equal(formatTimecode(-5, 30), '00:00:00:00');
});

test('frames and microseconds convert both ways and snap to frame starts', () => {
  assert.equal(usToFrame(1_000_000, 24), 24);
  assert.equal(frameToUs(24, 24), 1_000_000);
  assert.equal(snapToFrame(1_010_000, 30), 1_000_000);
  assert.equal(snapToFrame(1_020_000, 30), 1_033_333);
  // A missing or broken rate is 30.
  assert.equal(usToFrame(1_000_000, 0), 30);
});

test('typed timecodes are understood in their usual forms', () => {
  assert.equal(parseTimecode('00:00:01:15', 30), 1_500_000);
  assert.equal(parseTimecode('1:15', 30), 1_500_000);
  assert.equal(parseTimecode('01:02:03:00', 30), 3_723_000_000);
  // Digits fill from the right, as in an editor's timecode field.
  assert.equal(parseTimecode('115', 30), 1_500_000);
  assert.equal(parseTimecode('12.5', 30), 12_500_000);
  assert.equal(parseTimecode('', 30), undefined);
  assert.equal(parseTimecode('soon', 30), undefined);
});

test('ruler labels drop frames once the ticks are seconds apart', () => {
  assert.equal(formatRulerLabel(65_000_000, 5_000_000, 30), '1:05');
  assert.equal(formatRulerLabel(3_725_000_000, 60_000_000, 30), '1:02:05');
  assert.equal(formatRulerLabel(1_500_000, 166_667, 30), '0:01:15');
});

test('zoom reaches single frames at its closest and an hour on one screen at its widest', () => {
  for (const fps of [24, 30, 60]) assert.ok(zoomMaxPps(fps) / fps >= 12, `a frame at ${fps} fps is at least 12 px`);
  assert.equal(clampZoom(1e9, 30), zoomMaxPps(30));
  assert.equal(clampZoom(0, 30), ZOOM_MIN_PPS);
  assert.ok(fitZoom(3_600_000_000, 900, 30) * 3600 <= 900);
  assert.ok(zoomStep(100, 1, 30) > 100 && zoomStep(100, -1, 30) < 100);
  assert.ok(wheelZoom(100, -50, 30) > 100, 'a pinch outwards zooms in');
  for (const pps of [1, 10, 100, 400]) assert.ok(Math.abs(sliderToZoom(zoomToSlider(pps, 30), 30) - pps) < 1e-6);
});

test('a zoom keeps the anchored time under the same pixel', () => {
  // 10 s sat 300 px into the view at 50 px/s; at 100 px/s it still does.
  const scroll = anchoredScroll(10_000_000, 300, 100);
  assert.equal(10 * 100 - scroll, 300);
  assert.equal(anchoredScroll(1_000_000, 300, 100), 0);
});

test('ruler ticks are whole frames when zoomed in and round seconds when zoomed out', () => {
  const close = rulerSteps(zoomMaxPps(30), 30);
  assert.ok(close.majorUs < 1_000_000);
  assert.equal(Math.round(close.majorUs % (1_000_000 / 30)), 0);
  const far = rulerSteps(2, 30);
  assert.equal(far.majorUs % 1_000_000, 0);
  assert.ok((far.majorUs / 1_000_000) * 2 >= 90, 'labels stay at least 90 px apart');
  assert.deepEqual(ticksBetween(0, 3_000_000, 1_000_000), [0, 1_000_000, 2_000_000, 3_000_000]);
  assert.deepEqual(ticksBetween(2_500_000, 4_000_000, 1_000_000), [2_000_000, 3_000_000, 4_000_000]);
});

test('the keyboard map follows the platform modifier', () => {
  const mac = (press: Parameters<typeof studioCommand>[0]) => studioCommand(press, true);
  assert.equal(mac({ key: ' ', code: 'Space' }), 'play-toggle');
  assert.equal(mac({ key: 'j', code: 'KeyJ' }), 'shuttle-back');
  assert.equal(mac({ key: 'k', code: 'KeyK' }), 'shuttle-stop');
  assert.equal(mac({ key: 'l', code: 'KeyL' }), 'shuttle-forward');
  assert.equal(mac({ key: 'l', code: 'KeyL', metaKey: true }), 'loop-toggle');
  assert.equal(mac({ key: 'b', code: 'KeyB' }), 'tool-blade');
  assert.equal(mac({ key: 'b', code: 'KeyB', metaKey: true }), 'split');
  assert.equal(mac({ key: 'B', code: 'KeyB', metaKey: true, shiftKey: true }), 'split-all');
  assert.equal(mac({ key: 'Backspace', code: 'Backspace' }), 'delete');
  assert.equal(mac({ key: 'Backspace', code: 'Backspace', shiftKey: true }), 'ripple-delete');
  assert.equal(mac({ key: 'z', code: 'KeyZ', metaKey: true }), 'undo');
  assert.equal(mac({ key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true }), 'redo');
  assert.equal(mac({ key: 'Z', code: 'KeyZ', shiftKey: true }), 'zoom-fit');
  assert.equal(mac({ key: '≈', code: 'KeyX', altKey: true }), 'clear-in-out');
  assert.equal(mac({ key: '<', code: 'Comma', shiftKey: true }), 'nudge-back-10');
  assert.equal(mac({ key: 'ArrowUp', code: 'ArrowUp' }), 'prev-edit');
  assert.equal(mac({ key: '?', code: 'Slash', shiftKey: true }), 'help');
  assert.equal(mac({ key: '/', code: 'Slash' }), 'play-range');
  // Ctrl belongs to the system on a Mac; on Windows it is the modifier and ⌘ (the Windows key) is not.
  assert.equal(mac({ key: 'z', code: 'KeyZ', ctrlKey: true }), undefined);
  assert.equal(studioCommand({ key: 'z', code: 'KeyZ', ctrlKey: true }, false), 'undo');
  assert.equal(studioCommand({ key: 'z', code: 'KeyZ', metaKey: true }, false), undefined);
  // A letter typed under a Chinese input method still has its physical key.
  assert.equal(mac({ key: 'Process', code: 'KeyM' }), 'marker-add');
});

test('the shortcuts help lists every group with keys', () => {
  assert.ok(SHORTCUT_GROUPS.length >= 3);
  for (const group of SHORTCUT_GROUPS) for (const item of group.items) assert.ok(item.keys.length > 0 && item.label);
});

test('a polled revision counts as news only when it moved on', () => {
  assert.equal(isNewerRevision('12', '11'), true);
  assert.equal(isNewerRevision('11', '11'), false);
  assert.equal(isNewerRevision('9', '11'), false, 'an older answer that arrives late is not news');
  assert.equal(isNewerRevision('123456789012345678901', '123456789012345678900'), true);
  assert.equal(isNewerRevision('b', 'a'), true);
});
