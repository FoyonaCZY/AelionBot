import test from 'node:test';
import assert from 'node:assert/strict';
import type { VideoClipSummary, VideoTrackSummary } from '../shared/types/video-studio-types';
import {
  adjacentEditPoint,
  copyEntries,
  deleteOperations,
  displayTracks,
  duplicateOperations,
  editPoints,
  matchSpeedRamp,
  pasteOperations,
  reorderIndex,
  shiftOperations,
  speedRampPoints,
  splitOperations,
  trackCuts,
} from '../src/preview/video-studio/edit-ops';
import {
  adjacentKeyframe,
  keyframeIndexAt,
  keyframeTimes,
  removeKeyframeAt,
  sortedKeyframes,
  upsertKeyframe,
  valueAt,
} from '../src/preview/video-studio/keyframes';
import {
  clickSelection,
  linkedClips,
  marqueeSelection,
  oneClipPerGroup,
  pruneSelection,
  withLinked,
} from '../src/preview/video-studio/selection';
import { nearestSnap, snapPoints, snapSpan } from '../src/preview/video-studio/snapping';

const S = 1_000_000;

function clip(
  id: string,
  trackId: string,
  kind: VideoClipSummary['kind'],
  start: number,
  length: number,
  extra: Partial<VideoClipSummary> = {},
): VideoClipSummary {
  return {
    id,
    trackId,
    kind,
    startUs: start * S,
    durationUs: length * S,
    enabled: true,
    assetId: extra.assetId,
    ...extra,
  };
}

function track(
  id: string,
  kind: VideoTrackSummary['kind'],
  clips: VideoClipSummary[],
  extra: Partial<VideoTrackSummary> = {},
): VideoTrackSummary {
  return { id, kind, name: id, enabled: true, locked: false, clips, ...extra };
}

/** Two shots with their sound linked on the voice track, a title on the overlay, music below. */
function project() {
  const tracks = [
    track(
      'video-main',
      'visual',
      [
        clip('v1', 'video-main', 'video', 0, 4, { assetId: 'a1', linkedClipIds: ['s1'] }),
        clip('v2', 'video-main', 'video', 4, 3, {
          assetId: 'a2',
          linkedClipIds: ['s2'],
          transitionIn: { id: 't', preset: 'cross-dissolve', durationUs: 500_000 },
        }),
      ],
      { role: 'storyline' },
    ),
    track('overlay', 'visual', [clip('title', 'overlay', 'text', 1, 2)]),
    track('audio-voice', 'audio', [
      clip('s1', 'audio-voice', 'audio', 0, 4, { assetId: 'a1', linkedClipIds: ['v1'] }),
      clip('s2', 'audio-voice', 'audio', 4, 3, { assetId: 'a2', linkedClipIds: ['v2'] }),
    ]),
    track('audio-bgm', 'audio', [clip('m', 'audio-bgm', 'audio', 0, 10, { assetId: 'a3' })], { locked: true }),
  ];
  return { tracks, fps: 30 };
}

test('a click selects a clip with its linked sound; Option picks one side, Shift adds and ⌘ toggles', () => {
  const p = project();
  assert.deepEqual([...clickSelection(p, new Set(), 'v1')].sort(), ['s1', 'v1']);
  assert.deepEqual([...clickSelection(p, new Set(), 'v1', { single: true })], ['v1']);
  assert.deepEqual([...clickSelection(p, new Set(['title']), 'v2', { extend: true })].sort(), ['s2', 'title', 'v2']);
  assert.deepEqual([...clickSelection(p, new Set(['v1', 's1', 'title']), 'v1', { toggle: true })], ['title']);
  assert.deepEqual([...withLinked(p, ['s2'])].sort(), ['s2', 'v2']);
});

test('an older project without links pairs a video with its sound by footage and place', () => {
  const tracks = [
    track('v', 'visual', [clip('p', 'v', 'video', 0, 2, { assetId: 'x' })]),
    track('a', 'audio', [
      clip('q', 'a', 'audio', 0, 2, { assetId: 'x' }),
      clip('r', 'a', 'audio', 2, 2, { assetId: 'x' }),
    ]),
  ];
  assert.deepEqual(linkedClips({ tracks }, 'p').sort(), ['p', 'q']);
});

test('a marquee selects what it touches on the tracks it covers', () => {
  const p = project();
  const picked = marqueeSelection(p, { startUs: 3.5 * S, endUs: 1.5 * S, trackIds: ['video-main', 'overlay'] });
  assert.deepEqual([...picked].sort(), ['title', 'v1']);
  assert.deepEqual(
    [...marqueeSelection(p, { startUs: 9 * S, endUs: 9.5 * S, trackIds: ['overlay'] }, new Set(['m']))],
    ['m'],
  );
});

test('a selection drops clips the project no longer has, and keeps its identity otherwise', () => {
  const p = project();
  const current = new Set(['v1', 'gone']);
  assert.deepEqual([...pruneSelection(p, current)], ['v1']);
  const kept = new Set(['v1']);
  assert.equal(pruneSelection(p, kept), kept);
});

test('group operations go to one clip per link group, the picture first', () => {
  const p = project();
  assert.deepEqual(oneClipPerGroup(p, ['s1', 'v1', 's2', 'title']), ['v1', 'title', 's2']);
});

test('split cuts the clips under the playhead once per group, never a frame from an edge or on a locked track', () => {
  const p = project();
  assert.deepEqual(splitOperations(p, 2 * S, 'all'), [
    { op: 'split_clip', clipId: 'v1', atUs: 2 * S },
    { op: 'split_clip', clipId: 'title', atUs: 2 * S },
  ]);
  assert.deepEqual(splitOperations(p, 2 * S, ['title']), [{ op: 'split_clip', clipId: 'title', atUs: 2 * S }]);
  assert.deepEqual(splitOperations(p, 4 * S + 10_000, 'all'), []);
});

test('delete goes from the end backwards so a ripple closes each gap in turn', () => {
  const p = project();
  assert.deepEqual(deleteOperations(p, ['v1', 's1', 'v2', 's2', 'm'], true), [
    { op: 'delete_clip', clipId: 'v2', ripple: true },
    { op: 'delete_clip', clipId: 'v1', ripple: true },
  ]);
  assert.deepEqual(deleteOperations(p, ['title'], false), [{ op: 'delete_clip', clipId: 'title' }]);
});

test('a nudge moves every clip by the same amount and stops at zero', () => {
  const p = project();
  const right = shiftOperations(p, ['v1', 's1'], S / 30);
  assert.equal(right.length, 2);
  for (const operation of right) assert.equal(operation.op === 'move_clip' && operation.startUs, S / 30);
  assert.deepEqual(shiftOperations(p, ['v1'], -S), []);
  const left = shiftOperations(p, ['v2', 'title'], -2 * S);
  // Left: the earliest goes first; the title reaches zero and holds the group there.
  assert.deepEqual(
    left.map((operation) => operation.op === 'move_clip' && [operation.clipId, operation.startUs / S]),
    [
      ['title', 0],
      ['v2', 3],
    ],
  );
});

test('copy keeps the spacing, paste puts it at the playhead on the same tracks, duplicate copies once per group', () => {
  const p = project();
  const entries = copyEntries(p, ['title', 'v2', 's2']);
  assert.deepEqual(entries, [
    { clipId: 'title', trackId: 'overlay', offsetUs: 0 },
    { clipId: 'v2', trackId: 'video-main', offsetUs: 3 * S },
  ]);
  assert.deepEqual(pasteOperations(p, entries, 10 * S), [
    { op: 'duplicate_clip', clipId: 'title', startUs: 10 * S, trackId: 'overlay' },
    { op: 'duplicate_clip', clipId: 'v2', startUs: 13 * S, trackId: 'video-main' },
  ]);
  assert.deepEqual(duplicateOperations(p, ['v1', 's1']), [{ op: 'duplicate_clip', clipId: 'v1' }]);
});

test('↑ and ↓ step between edit points', () => {
  const p = project();
  const points = editPoints(p);
  assert.deepEqual(
    points.map((point) => point / S),
    [0, 1, 3, 4, 7, 10],
  );
  assert.equal(adjacentEditPoint(points, 4 * S, 1, 30), 7 * S);
  assert.equal(adjacentEditPoint(points, 4 * S + 1000, -1, 30), 3 * S);
  assert.equal(adjacentEditPoint(points, 10 * S, 1, 30), undefined);
});

test('transitions go only on cuts between touching clips of a picture track', () => {
  const p = project();
  const cuts = trackCuts(p.tracks[0]!, 30);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0]!.from.id, 'v1');
  assert.equal(cuts[0]!.to.id, 'v2');
  assert.deepEqual(trackCuts(p.tracks[2]!, 30), []);
});

test('tracks show the top picture layer first and sound below, and reorder within their group', () => {
  const tracks = project().tracks;
  assert.deepEqual(
    displayTracks(tracks).map((item) => item.id),
    ['overlay', 'video-main', 'audio-voice', 'audio-bgm'],
  );
  // The main track dragged above the overlay takes the overlay's index.
  assert.equal(reorderIndex(tracks, 'video-main', 0), 1);
  assert.equal(reorderIndex(tracks, 'video-main', 2), undefined, 'not into the sound tracks');
  assert.equal(reorderIndex(tracks, 'audio-bgm', 2), 2);
});

test('snapping holds an edge at the nearest point within reach, ignoring the clips being dragged', () => {
  const p = project();
  const points = snapPoints({
    tracks: p.tracks,
    playheadUs: 5.5 * S,
    markers: [{ id: 'k', timeUs: 8 * S, durationUs: S }],
    excludeClipIds: new Set(['v2', 's2']),
  });
  assert.ok(points.includes(5.5 * S) && points.includes(9 * S));
  assert.ok(!points.includes(7 * S), 'the dragged clip has no edge to snap to');
  assert.equal(nearestSnap(points, 5.45 * S, 0.1 * S), 5.5 * S);
  assert.equal(nearestSnap(points, 5.2 * S, 0.1 * S), undefined);
  // A span snaps by whichever edge is nearer.
  assert.deepEqual(snapSpan(points, 1_060_000, 2_900_000, 0.1 * S), { startUs: 1_100_000, snappedUs: 4 * S });
  assert.deepEqual(snapSpan(points, 2_050_000, 2_300_000, 0.1 * S), { startUs: 2_050_000 });
  assert.deepEqual(snapSpan(points, 5.48 * S, 1 * S, 0.1 * S), { startUs: 5.5 * S, snappedUs: 5.5 * S });
});

test('keyframes are added, moved, removed and stepped through at the playhead', () => {
  let list = upsertKeyframe(undefined, 1 * S, 0.5);
  list = upsertKeyframe(list, 0, 0);
  list = upsertKeyframe(list, 2 * S, 1);
  assert.deepEqual(
    sortedKeyframes(list).map((item) => item.timeUs),
    [0, S, 2 * S],
  );
  list = upsertKeyframe(list, S + 2000, 0.8);
  assert.equal(list.length, 3, 'a keyframe within the tolerance is the same one');
  assert.equal(list[1]!.value, 0.8);
  assert.equal(keyframeIndexAt(list, 2 * S), 2);
  assert.equal(adjacentKeyframe(list, S, 1), 2 * S);
  assert.equal(adjacentKeyframe(list, S, -1), 0);
  assert.equal(adjacentKeyframe(list, 0, -1), undefined);
  assert.deepEqual(
    removeKeyframeAt(list, S).map((item) => item.timeUs),
    [0, 2 * S],
  );
});

test('animated values are read between keyframes with their easing', () => {
  const linear = [
    { timeUs: 0, value: 0 },
    { timeUs: 2 * S, value: 10 },
  ];
  assert.equal(valueAt(linear, S, 99), 5);
  assert.equal(valueAt(linear, -S, 99), 0);
  assert.equal(valueAt(linear, 5 * S, 99), 10);
  assert.equal(valueAt(undefined, S, 99), 99);
  assert.equal(
    valueAt(
      [
        { timeUs: 0, value: 0, interpolation: 'hold' as const },
        { timeUs: 2 * S, value: 10 },
      ],
      1.9 * S,
      0,
    ),
    0,
  );
  assert.ok(
    valueAt(
      [
        { timeUs: 0, value: 0, interpolation: 'ease-in' as const },
        { timeUs: 2 * S, value: 10 },
      ],
      S,
      0,
    ) < 5,
  );
  assert.deepEqual(
    valueAt(
      [
        { timeUs: 0, value: { x: 0, y: 100 } },
        { timeUs: S, value: { x: 100, y: 0 } },
      ],
      S / 2,
      { x: 0, y: 0 },
    ),
    { x: 50, y: 50 },
  );
  assert.deepEqual(
    keyframeTimes({
      keyframes: { opacity: [{ timeUs: S, value: 1 }], scale: [{ timeUs: 0, value: { x: 1, y: 1 } }] },
      effects: [
        {
          keyframes: {
            amount: [
              { timeUs: S, value: 1 },
              { timeUs: 3 * S, value: 0 },
            ],
          },
        },
      ],
    }),
    [0, S, 3 * S],
  );
});

test('speed ramp presets scale to the clip and are recognised again', () => {
  const ramp = speedRampPoints('hero', 10 * S)!;
  assert.deepEqual(ramp, [
    { atUs: 0, rate: 1 },
    { atUs: 3 * S, rate: 0.25 },
    { atUs: 7 * S, rate: 1 },
  ]);
  assert.equal(ramp[0]!.atUs, 0, 'a ramp starts at the clip start');
  assert.equal(matchSpeedRamp(ramp, 10 * S), 'hero');
  assert.equal(matchSpeedRamp([{ atUs: 0, rate: 3 }], 10 * S), undefined);
  assert.equal(speedRampPoints('nope', S), undefined);
});
