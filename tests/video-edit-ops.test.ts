import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../shared/errors';
import { linkedClips, soundOfPicture } from '../shared/preview/video-clip-sound';
import type {
  VideoClipSummary,
  VideoEditOperation,
  VideoMediaProbe,
  VideoProjectDetail,
} from '../shared/types/video-studio-types';
import { STANDARD_TRACK_IDS, VideoProjects } from '../electron/core/video/video-projects';
import { tempDir } from './helpers';

const MAIN = STANDARD_TRACK_IDS.videoMain;
const VOICE = STANDARD_TRACK_IDS.audioVoice;
const MUSIC = STANDARD_TRACK_IDS.audioBgm;

async function setup(t: import('node:test').TestContext, probes: Record<string, Partial<VideoMediaProbe>> = {}) {
  const root = tempDir(t, 'aelion-vid-edit-');
  const projects = new VideoProjects({ workspaceRoot: () => root });
  const project = projects.create({ botId: 'bot-1', title: 'Edit Ops', aspect: '16:9', fps: 30 });
  const assets: Record<string, string> = {};
  for (const [name, probe] of Object.entries({
    a: { durationUs: 10_000_000, width: 1920, height: 1080, hasAudio: true },
    b: { durationUs: 8_000_000, width: 1920, height: 1080, hasAudio: true },
    silent: { durationUs: 6_000_000, width: 1920, height: 1080, hasAudio: false },
    music: { durationUs: 30_000_000, hasAudio: true },
    ...probes,
  })) {
    const ext = name === 'music' ? 'mp3' : 'mp4';
    const file = join(root, `${name}.${ext}`);
    writeFileSync(file, Buffer.from(`${name}-bytes`));
    const { asset } = await projects.importAsset(
      { projectId: project.id, source: { kind: 'host', path: file }, assetId: `asset_${name}` },
      probe as VideoMediaProbe,
    );
    assets[name] = asset.id;
  }
  let detail = projects.get(project.id);
  const edit = (operations: VideoEditOperation[]) => {
    const result = projects.edit({ projectId: project.id, expectedRevision: detail.revision, operations });
    detail = result.project;
    return result;
  };
  const clip = (id: string) => detail.tracks.flatMap((track) => track.clips).find((c) => c.id === id);
  const on = (trackId: string) =>
    [...(detail.tracks.find((track) => track.id === trackId)?.clips ?? [])].sort((x, y) => x.startUs - y.startUs);
  const sound = (pictureId: string) => soundOfPicture(detail.tracks, clip(pictureId)!);
  return { root, projects, project, assets, edit, clip, on, sound, detail: () => detail };
}

const span = (c: VideoClipSummary | undefined) => (c ? [c.startUs, c.durationUs] : undefined);
const code = (expected: string) => (error: unknown) => error instanceof AppError && error.code === expected;

test('a video with sound is linked to it, and moves, trims, splits and deletes reach both', async (t) => {
  const s = await setup(t);
  s.edit([{ op: 'add_clip', clipId: 'v1', assetId: s.assets.a!, startUs: 0, durationUs: 4_000_000 }]);
  const sound = s.sound('v1')!;
  assert.deepEqual(s.clip('v1')!.linkedClipIds, [sound.id]);
  assert.deepEqual(sound.linkedClipIds, ['v1']);
  assert.deepEqual(
    linkedClips(s.detail().tracks, s.clip('v1')!).map((c) => c.id),
    [sound.id],
  );

  s.edit([{ op: 'move_clip', clipId: 'v1', startUs: 1_000_000 }]);
  assert.deepEqual(span(s.clip(sound.id)), [1_000_000, 4_000_000], 'the sound moves with its picture');

  s.edit([{ op: 'trim_clip', clipId: sound.id, startUs: 1_500_000 }]);
  assert.deepEqual(span(s.clip('v1')), [1_500_000, 3_500_000], 'trimming the sound trims the picture');
  assert.equal(s.clip('v1')!.sourceStartUs, 500_000);

  s.edit([{ op: 'split_clip', clipId: 'v1', atUs: 3_000_000, rightClipId: 'v1r' }]);
  const rightSound = s.on(VOICE).find((c) => c.startUs === 3_000_000)!;
  assert.deepEqual(s.clip('v1r')!.linkedClipIds, [rightSound.id], 'the right halves are linked together');
  assert.equal(rightSound.sourceStartUs, 2_000_000);
  assert.deepEqual(s.clip('v1')!.linkedClipIds, [sound.id], 'the left halves stay linked');

  // Naming the partner in the same request does not cut it twice.
  s.edit([
    { op: 'split_clip', clipId: 'v1r', atUs: 4_000_000 },
    { op: 'split_clip', clipId: rightSound.id, atUs: 4_000_000 },
  ]);
  assert.equal(s.on(MAIN).length, 3);
  assert.equal(s.on(VOICE).length, 3);

  s.edit([{ op: 'delete_clip', clipId: 'v1r', ripple: true }]);
  assert.equal(s.on(MAIN).length, 2);
  assert.equal(s.on(VOICE).length, 2, 'deleting the picture deletes its sound');
  assert.equal(s.on(MAIN)[1]!.startUs, 3_000_000, 'ripple closes the gap on both tracks');
  assert.equal(s.on(VOICE)[1]!.startUs, 3_000_000);

  // Unlinked, the sound moves on its own (a J-cut) and is not linked again for looking like the picture's sound.
  s.edit([
    { op: 'unlink_clip', clipId: sound.id },
    { op: 'move_clip', clipId: sound.id, startUs: 1_000_000 },
    { op: 'move_clip', clipId: sound.id, startUs: 1_500_000 },
  ]);
  assert.equal(s.clip('v1')!.linkedClipIds, undefined);
  assert.equal(s.clip(sound.id)!.startUs, 1_500_000);
  s.edit([{ op: 'link_clips', clipIds: ['v1', sound.id] }]);
  assert.deepEqual(s.clip('v1')!.linkedClipIds, [sound.id]);
});

test('an older project links each picture with its sound on its first edit', async (t) => {
  const s = await setup(t);
  s.edit([{ op: 'add_clip', clipId: 'v1', assetId: s.assets.a!, startUs: 0, durationUs: 3_000_000 }]);
  // As saved before links existed.
  const dir = s.projects.projectDir(s.project.id);
  const doc = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  for (const item of Object.values(doc.items) as Array<{ linkGroupId?: string }>) delete item.linkGroupId;
  doc.linkGroups = {};
  writeFileSync(join(dir, 'project.json'), JSON.stringify(doc));
  const reopened = new VideoProjects({ workspaceRoot: () => s.root });
  const before = reopened.get(s.project.id);
  assert.equal(
    before.tracks.flatMap((t2) => t2.clips).some((c) => c.linkedClipIds),
    false,
  );
  const moved = reopened.edit({
    projectId: s.project.id,
    operations: [{ op: 'move_clip', clipId: 'v1', startUs: 2_000_000 }],
  });
  const sound = soundOfPicture(moved.project.tracks, moved.project.tracks[0]!.clips[0]!)!;
  assert.equal(sound.startUs, 2_000_000, 'the sound follows from the first edit on');
  assert.deepEqual(sound.linkedClipIds, ['v1']);
});

test('keyframes stay on the same picture through head trims, splits, speed changes and freezes', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.silent!, startUs: 0, durationUs: 4_000_000 },
    {
      op: 'set_keyframes',
      clipId: 'v',
      property: 'opacity',
      keyframes: [
        { timeUs: 0, value: 0 },
        { timeUs: 2_000_000, value: 1, interpolation: 'ease-out' },
        { timeUs: 4_000_000, value: 0 },
      ],
    },
    { op: 'add_marker', markerId: 'm1', clipId: 'v', timeUs: 3_000_000, label: 'beat' },
  ]);
  s.edit([{ op: 'trim_clip', clipId: 'v', startUs: 1_000_000 }]);
  let keyframes = s.clip('v')!.keyframes!.opacity!;
  assert.deepEqual(
    keyframes.map((k) => [k.timeUs, k.value]),
    [
      [0, 0.5],
      [1_000_000, 1],
      [3_000_000, 0],
    ],
    'a head trim moves the keyframes back and keeps the value at the new start',
  );
  assert.equal(keyframes[1]!.interpolation, 'ease-out');
  assert.equal(s.detail().markers[0]!.timeUs, 3_000_000, 'a clip marker keeps its place in the picture');

  s.edit([{ op: 'split_clip', clipId: 'v', atUs: 2_000_000, rightClipId: 'vr' }]);
  assert.deepEqual(
    s.clip('vr')!.keyframes!.opacity!.map((k) => [k.timeUs, k.value]),
    [
      [0, 1],
      [2_000_000, 0],
    ],
  );
  assert.deepEqual(
    s.detail().markers.map((m) => [m.clipId, m.timeUs]),
    [['vr', 3_000_000]],
  );

  s.edit([{ op: 'set_speed', clipId: 'vr', rate: 2 }]);
  assert.equal(s.clip('vr')!.durationUs, 1_000_000);
  assert.deepEqual(
    s.clip('vr')!.keyframes!.opacity!.map((k) => k.timeUs),
    [0, 1_000_000],
    'faster, the keyframes come sooner',
  );

  s.edit([{ op: 'freeze_frame', clipId: 'v', atUs: 1_500_000, durationUs: 1_000_000 }]);
  const frozen = s.clip('v')!;
  assert.equal(frozen.durationUs, 2_000_000);
  assert.deepEqual(
    frozen.speedRamp?.map((p) => p.rate),
    [1, 0, 1],
  );
  assert.deepEqual(
    frozen.keyframes!.opacity!.map((k) => [k.timeUs, Number((k.value as number).toFixed(2))]),
    [
      [0, 0.5],
      [500_000, 0.75],
      [1_500_000, 0.75],
      [2_000_000, 1],
    ],
  );
  assert.equal(s.clip('vr')!.startUs, 3_000_000, 'the next clip on the main track makes room');

  // An empty list removes the animation and keeps the first keyframe's value.
  s.edit([{ op: 'set_keyframes', clipId: 'vr', property: 'opacity', keyframes: [] }]);
  assert.equal(s.clip('vr')!.keyframes, undefined);
  assert.equal(s.clip('vr')!.style?.opacity, 1);
});

test('removing silence cuts the keyframes with the clip and keeps each piece linked to its sound', async (t) => {
  const s = await setup(t, {
    a: {
      durationUs: 10_000_000,
      hasAudio: true,
      silences: [{ startUs: 2_000_000, endUs: 4_000_000, durationUs: 2_000_000 }],
    },
  });
  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.a!, startUs: 0, durationUs: 6_000_000 },
    {
      op: 'set_keyframes',
      clipId: 'v',
      property: 'rotation',
      keyframes: [
        { timeUs: 0, value: 0 },
        { timeUs: 6_000_000, value: 60 },
      ],
    },
  ]);
  s.edit([{ op: 'remove_silence', clipId: 'v', paddingUs: 0, minimumSilenceUs: 100_000 }]);
  const pictures = s.on(MAIN);
  assert.deepEqual(pictures.map(span), [
    [0, 2_000_000],
    [2_000_000, 2_000_000],
  ]);
  assert.deepEqual(s.on(VOICE).map(span), pictures.map(span));
  assert.deepEqual(
    pictures[1]!.keyframes!.rotation!.map((k) => [k.timeUs, k.value]),
    [
      [0, 40],
      [2_000_000, 60],
    ],
  );
  for (const picture of pictures) assert.equal(s.sound(picture.id)?.startUs, picture.startUs);
});

test('animation presets become keyframes over the clip and follow its length', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_text', clipId: 'title', text: 'Hello', startUs: 0, durationUs: 4_000_000 },
    {
      op: 'set_animation',
      clipId: 'title',
      in: { preset: 'fade', durationUs: 500_000 },
      out: { preset: 'zoom-out' },
    },
  ]);
  let title = s.clip('title')!;
  assert.deepEqual(title.animation, {
    in: { preset: 'fade', durationUs: 500_000 },
    out: { preset: 'zoom-out', durationUs: 500_000 },
  });
  assert.equal(title.keyframes, undefined, 'generated keyframes are not shown as the clip’s own');
  assert.equal(title.style?.opacity, 1);
  const opacity = () => {
    const doc = s.detail().projectJson as { items: Record<string, { visual: { opacity: unknown } }> };
    return (
      doc.items.title!.visual.opacity as { animation: { keyframes: Array<{ timeUs: number; value: number }> } }
    ).animation.keyframes.map((k) => [k.timeUs, k.value]);
  };
  assert.deepEqual(opacity(), [
    [0, 0],
    [500_000, 1],
    [3_500_000, 1],
    [4_000_000, 0],
  ]);

  s.edit([{ op: 'trim_clip', clipId: 'title', durationUs: 2_000_000 }]);
  assert.deepEqual(opacity().at(-1), [2_000_000, 0], 'the exit is written again at the new end');

  // Setting the opacity by hand sets what the presets fade from.
  s.edit([{ op: 'set_clip_style', clipId: 'title', style: { opacity: 0.5 } }]);
  assert.equal(s.clip('title')!.style?.opacity, 0.5);
  assert.deepEqual(opacity()[1], [500_000, 0.5]);

  s.edit([{ op: 'split_clip', clipId: 'title', atUs: 1_000_000, rightClipId: 'title2' }]);
  assert.deepEqual(Object.keys(s.clip('title')!.animation!), ['in']);
  assert.deepEqual(Object.keys(s.clip('title2')!.animation!), ['out']);

  s.edit([{ op: 'set_animation', clipId: 'title', in: null, loop: { preset: 'breathe', periodUs: 1_000_000 } }]);
  title = s.clip('title')!;
  assert.deepEqual(title.animation, { loop: { preset: 'breathe', periodUs: 1_000_000 } });
  const doc = s.detail().projectJson as {
    items: Record<string, { visual: { opacity: unknown; transform: { scale: unknown } } }>;
  };
  assert.equal(doc.items.title!.visual.opacity, 0.5, 'opacity no preset moves is the hand-set value again');
  assert.equal(
    (doc.items.title!.visual.transform.scale as { animation: { postInfinity: string } }).animation.postInfinity,
    'cycle',
  );

  s.edit([{ op: 'set_animation', clipId: 'title', loop: null }]);
  assert.equal(s.clip('title')!.animation, undefined);
  assert.throws(() => s.edit([{ op: 'set_animation', clipId: s.on(MAIN)[0]?.id ?? 'nope', in: { preset: 'fade' } }]));
});

test('speed: constant, reversed, ramped and with pitch kept; the slowest allowed speed works', async (t) => {
  const s = await setup(t);
  s.edit([{ op: 'add_clip', clipId: 'v', assetId: s.assets.a!, startUs: 0, durationUs: 4_000_000 }]);
  const soundId = s.sound('v')!.id;
  s.edit([{ op: 'set_speed', clipId: 'v', rate: 0.5, preservePitch: true }]);
  assert.equal(s.clip('v')!.durationUs, 8_000_000);
  assert.deepEqual([s.clip(soundId)!.durationUs, s.clip(soundId)!.preservePitch], [8_000_000, true]);

  s.edit([{ op: 'set_speed', clipId: 'v', reverse: true }]);
  assert.deepEqual([s.clip('v')!.reverse, s.clip('v')!.durationUs], [true, 8_000_000]);

  s.edit([
    {
      op: 'set_speed',
      clipId: 'v',
      ramp: [
        { atUs: 0, rate: 1 },
        { atUs: 1_000_000, rate: 2 },
      ],
    },
  ]);
  const ramped = s.clip('v')!;
  assert.deepEqual(ramped.speedRamp, [
    { atUs: 0, rate: 1 },
    { atUs: 1_000_000, rate: 2 },
  ]);
  assert.equal(ramped.durationUs, 2_500_000, '1 s at normal speed, then the other 3 s twice as fast');
  assert.equal(ramped.rate, undefined);
  assert.equal(s.clip(soundId)!.preservePitch, undefined, 'a ramp cannot keep the pitch');

  s.edit([{ op: 'set_speed', clipId: 'v', ramp: null, rate: 0.05 }]);
  assert.deepEqual([s.clip('v')!.rate, s.clip('v')!.durationUs, s.clip('v')!.speedRamp], [0.05, 80_000_000, undefined]);
  assert.throws(() => s.edit([{ op: 'set_speed', clipId: 'v', rate: 0.01 }]), code('video.invalid_operation'));

  s.edit([{ op: 'set_speed', clipId: 'v', rate: 1 }]);
  assert.equal(s.clip('v')!.durationUs, 4_000_000);
  s.edit([{ op: 'set_speed', clipId: 'v', rate: 2, keepDuration: true }]);
  assert.deepEqual([s.clip('v')!.durationUs, s.clip('v')!.sourceDurationUs], [4_000_000, 8_000_000]);
  assert.throws(
    () => s.edit([{ op: 'set_speed', clipId: 'v', rate: 16, keepDuration: true }]),
    code('video.out_of_source'),
    'a clip cannot play past the end of its media',
  );
});

test('freeze frame holds the picture and leaves its sound silent for as long', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.a!, startUs: 0, durationUs: 4_000_000 },
    { op: 'add_clip', clipId: 'next', assetId: s.assets.silent!, startUs: 4_000_000, durationUs: 1_000_000 },
  ]);
  s.edit([{ op: 'freeze_frame', clipId: 'v', atUs: 1_000_000, durationUs: 2_000_000 }]);
  assert.deepEqual(span(s.clip('v')), [0, 6_000_000]);
  assert.deepEqual(s.on(VOICE).map(span), [
    [0, 1_000_000],
    [3_000_000, 3_000_000],
  ]);
  assert.equal(s.clip('v')!.linkedClipIds?.length, 2, 'both pieces of sound stay linked to the picture');
  assert.equal(s.clip('next')!.startUs, 6_000_000);
  assert.throws(
    () => s.edit([{ op: 'freeze_frame', clipId: s.on(VOICE)[0]!.id, atUs: 500_000 }]),
    code('video.not_visual'),
  );
});

test('slip, roll and slide move media and cuts, and say when a clip has no neighbour or no media left', async (t) => {
  const s = await setup(t, { silent: { durationUs: 6_000_000, hasAudio: false } });
  s.edit([
    {
      op: 'add_clip',
      clipId: 'a',
      assetId: s.assets.silent!,
      startUs: 0,
      durationUs: 2_000_000,
      sourceStartUs: 1_000_000,
    },
    {
      op: 'add_clip',
      clipId: 'b',
      assetId: s.assets.silent!,
      startUs: 2_000_000,
      durationUs: 2_000_000,
      sourceStartUs: 1_000_000,
    },
    {
      op: 'add_clip',
      clipId: 'c',
      assetId: s.assets.silent!,
      startUs: 4_000_000,
      durationUs: 2_000_000,
      sourceStartUs: 1_000_000,
    },
  ]);
  s.edit([{ op: 'slip_clip', clipId: 'b', deltaUs: 500_000 }]);
  assert.deepEqual([s.clip('b')!.startUs, s.clip('b')!.sourceStartUs], [2_000_000, 1_500_000]);
  assert.throws(() => s.edit([{ op: 'slip_clip', clipId: 'b', deltaUs: -2_000_000 }]), code('video.out_of_source'));

  s.edit([{ op: 'roll_edit', clipId: 'a', edge: 'end', deltaUs: 500_000 }]);
  assert.deepEqual(
    [span(s.clip('a')), span(s.clip('b')), s.clip('b')!.sourceStartUs],
    [[0, 2_500_000], [2_500_000, 1_500_000], 2_000_000],
  );

  s.edit([{ op: 'slide_clip', clipId: 'b', deltaUs: -1_000_000 }]);
  assert.deepEqual(
    [span(s.clip('a')), span(s.clip('b')), span(s.clip('c'))],
    [
      [0, 1_500_000],
      [1_500_000, 1_500_000],
      [3_000_000, 3_000_000],
    ],
  );
  assert.equal(s.clip('c')!.sourceStartUs, 0, 'the right neighbour shows earlier media to fill the time');
  assert.throws(() => s.edit([{ op: 'slide_clip', clipId: 'c', deltaUs: 100_000 }]), code('video.no_neighbor'));
  assert.throws(
    () => s.edit([{ op: 'roll_edit', clipId: 'c', edge: 'end', deltaUs: 100_000 }]),
    code('video.no_neighbor'),
  );
});

test('range delete, gaps, insert and overwrite edits work across linked tracks', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'v1', assetId: s.assets.a!, startUs: 0, durationUs: 4_000_000 },
    { op: 'add_clip', clipId: 'v2', assetId: s.assets.b!, startUs: 4_000_000, durationUs: 4_000_000 },
    { op: 'add_marker', markerId: 'end', timeUs: 7_000_000 },
  ]);
  // Lift: the gap stays.
  s.edit([{ op: 'delete_range', startUs: 3_000_000, endUs: 5_000_000, trackIds: [MAIN] }]);
  assert.deepEqual(s.on(MAIN).map(span), [
    [0, 3_000_000],
    [5_000_000, 3_000_000],
  ]);
  assert.deepEqual(s.on(VOICE).map(span), s.on(MAIN).map(span), 'linked sound is cut with its picture');
  // Extract: the gap closes and markers after it move up.
  s.edit([{ op: 'delete_range', startUs: 1_000_000, endUs: 2_000_000, ripple: true }]);
  assert.deepEqual(s.on(MAIN).map(span), [
    [0, 1_000_000],
    [1_000_000, 1_000_000],
    [4_000_000, 3_000_000],
  ]);
  assert.equal(s.on(MAIN)[1]!.linkedClipIds?.length, 1, 'the piece after the cut is linked to its sound');
  assert.equal(s.detail().markers[0]!.timeUs, 6_000_000);

  s.edit([{ op: 'insert_gap', atUs: 500_000, durationUs: 1_000_000 }]);
  assert.deepEqual(s.on(MAIN).map(span), [
    [0, 500_000],
    [1_500_000, 500_000],
    [2_000_000, 1_000_000],
    [5_000_000, 3_000_000],
  ]);
  assert.deepEqual(s.on(VOICE).map(span), s.on(MAIN).map(span));
  assert.equal(s.detail().markers[0]!.timeUs, 7_000_000, 'a gap on every track moves the markers after it');
  // A gap or extract on some tracks only leaves the timeline's markers where they are.
  s.edit([{ op: 'insert_gap', atUs: 0, durationUs: 500_000, trackIds: [MUSIC] }]);
  s.edit([{ op: 'delete_range', startUs: 0, endUs: 250_000, trackIds: [MUSIC], ripple: true }]);
  assert.equal(s.detail().markers[0]!.timeUs, 7_000_000);

  s.edit([
    { op: 'add_clip', clipId: 'ins', assetId: s.assets.silent!, startUs: 0, durationUs: 1_000_000, mode: 'insert' },
  ]);
  assert.deepEqual(span(s.on(MAIN)[1]), [1_000_000, 500_000], 'insert pushes everything later');
  assert.equal(s.on(VOICE)[0]!.startUs, 1_000_000);
  s.edit([
    {
      op: 'add_clip',
      clipId: 'over',
      assetId: s.assets.silent!,
      startUs: 2_000_000,
      durationUs: 2_000_000,
      mode: 'overwrite',
    },
  ]);
  assert.deepEqual(
    s
      .on(MAIN)
      .filter((c) => c.startUs < 4_000_000 && c.startUs + c.durationUs > 2_000_000)
      .map((c) => c.id),
    ['over'],
  );
});

test('duplicate copies a clip with its effects, keyframes, animation and linked sound', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.a!, startUs: 0, durationUs: 2_000_000 },
    { op: 'add_clip', clipId: 'after', assetId: s.assets.silent!, startUs: 2_000_000, durationUs: 1_000_000 },
    { op: 'set_effect', clipId: 'v', preset: 'vignette', params: { amount: 70 } },
    {
      op: 'set_keyframes',
      clipId: 'v',
      property: 'scale',
      keyframes: [
        { timeUs: 0, value: { x: 1, y: 1 } },
        { timeUs: 1_000_000, value: { x: 2, y: 2 } },
      ],
    },
    { op: 'set_animation', clipId: 'v', in: { preset: 'fade' } },
  ]);
  s.edit([{ op: 'duplicate_clip', clipId: 'v', newClipId: 'copy' }]);
  const copy = s.clip('copy')!;
  const original = s.clip('v')!;
  assert.equal(copy.startUs, 2_000_000);
  assert.equal(s.clip('after')!.startUs, 4_000_000, 'on the main track the copy is inserted');
  assert.equal(copy.effects?.[0]?.params?.amount, 70);
  assert.notEqual(copy.effects?.[0]?.id, original.effects?.[0]?.id);
  assert.deepEqual(copy.keyframes, original.keyframes);
  assert.deepEqual(copy.animation, original.animation);
  const copySound = s.sound('copy')!;
  assert.deepEqual([copySound.startUs, copy.linkedClipIds], [2_000_000, [copySound.id]]);
  assert.notEqual(copySound.id, s.sound('v')!.id);
});

test('layers, masks and effects: built-in layers read back their colours, a matte goes with its source', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.silent!, startUs: 0, durationUs: 3_000_000 },
    { op: 'add_layer', clipId: 'bg', layer: 'solid', color: '#336699', startUs: 0, durationUs: 3_000_000 },
    {
      op: 'add_layer',
      clipId: 'grad',
      layer: 'gradient',
      colors: ['#000000', '#FF8800'],
      angleDeg: 45,
      startUs: 0,
      durationUs: 1_000_000,
    },
    {
      op: 'add_layer',
      clipId: 'box',
      layer: 'rectangle',
      color: '#FFFFFF80',
      box: { x: 100, y: 100, width: 400, height: 200 },
      cornerRadiusPx: 24,
      startUs: 0,
      durationUs: 3_000_000,
    },
    { op: 'add_layer', clipId: 'grade', layer: 'adjustment', startUs: 0, durationUs: 3_000_000 },
    { op: 'set_mask', clipId: 'v', sourceClipId: 'box', channel: 'alpha', featherPx: 8 },
  ]);
  assert.deepEqual(s.clip('bg')!.layer, { layer: 'solid', color: '#336699' });
  assert.deepEqual(s.clip('grad')!.layer, { layer: 'gradient', colors: ['#000000', '#FF8800'], angleDeg: 45 });
  assert.equal(s.clip('box')!.layer?.color, '#FFFFFF80');
  assert.equal(s.clip('box')!.kind, 'shape');
  assert.deepEqual(s.clip('v')!.mask, { sourceClipId: 'box', channel: 'alpha', invert: false, featherPx: 8 });

  s.edit([{ op: 'update_layer', clipId: 'box', layer: 'ellipse', color: '#00FF00' }]);
  assert.deepEqual(
    [s.clip('box')!.layer?.layer, s.clip('box')!.layer?.color, s.clip('box')!.layer?.box?.width],
    ['ellipse', '#00FF00', 400],
  );
  s.edit([{ op: 'delete_clip', clipId: 'box' }]);
  assert.equal(s.clip('v')!.mask, undefined, 'a mask goes with the clip it took its shape from');

  s.edit([
    { op: 'set_effect', clipId: 'grade', preset: 'vignette', params: { amount: 40, size: 30 } },
    { op: 'set_effect', clipId: 'grade', preset: 'grain', intensity: 0.5 },
  ]);
  const [vignette, grain] = s.clip('grade')!.effects!;
  s.edit([
    { op: 'set_effect', clipId: 'grade', preset: 'vignette', effectId: vignette!.id, params: { softness: 90 } },
    { op: 'reorder_effect', clipId: 'grade', effectId: grain!.id, index: 0 },
  ]);
  const effects = s.clip('grade')!.effects!;
  assert.deepEqual(
    effects.map((e) => e.preset),
    ['grain', 'vignette'],
  );
  assert.deepEqual([effects[1]!.params!.amount, effects[1]!.params!.size, effects[1]!.params!.softness], [40, 30, 90]);
  s.edit([
    {
      op: 'set_keyframes',
      clipId: 'grade',
      property: 'effect',
      effectId: vignette!.id,
      param: 'amount',
      keyframes: [
        { timeUs: 0, value: 0 },
        { timeUs: 1_000_000, value: 500 },
      ],
    },
  ]);
  assert.deepEqual(
    s.clip('grade')!.effects![1]!.keyframes?.amount?.map((k) => k.value),
    [0, 100],
    'effect keyframes are kept within the parameter’s range',
  );
  assert.throws(
    () => s.edit([{ op: 'set_effect', clipId: 'grade', preset: 'blur', effectId: 'missing' }]),
    code('video.effect_not_found'),
  );
  s.edit([{ op: 'set_effect', clipId: 'grade', preset: 'vignette', effectId: vignette!.id, params: { size: 10 } }]);
  const kept = s.clip('grade')!.effects![1]!;
  assert.deepEqual([kept.params!.size, kept.keyframes?.amount?.length], [10, 2], 'keyframed parameters stay keyframed');

  // A negative scale mirrors a clip in place.
  s.edit([{ op: 'set_clip_style', clipId: 'v', style: { scale: { x: -1, y: 1 } } }]);
  assert.deepEqual(s.clip('v')!.style?.scale, { x: -1, y: 1 });
});

test('tracks, markers, project settings and assets are edited and undone like clips', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_track', trackId: 'broll', kind: 'visual', name: 'B-roll' },
    { op: 'add_track', trackId: 'sfx', kind: 'audio', name: 'SFX', index: 0 },
    { op: 'auto_duck', programTrackIds: ['sfx'], sidechainTrackIds: [VOICE] },
  ]);
  const ids = () => s.detail().tracks.map((track) => track.id);
  assert.equal(ids()[0], 'sfx');
  assert.equal(
    ids().indexOf('broll'),
    ids().indexOf(STANDARD_TRACK_IDS.videoOverlay) + 1,
    'above the other video tracks',
  );
  s.edit([{ op: 'update_track', trackId: 'sfx', name: 'Effects', pan: -0.5, muted: true, index: 3 }]);
  const sfx = s.detail().tracks.find((track) => track.id === 'sfx')!;
  assert.deepEqual([sfx.name, sfx.pan, sfx.muted, ids().indexOf('sfx')], ['Effects', -0.5, true, 3]);
  assert.deepEqual(s.detail().mastering?.ducking?.programTrackIds, ['sfx']);
  s.edit([{ op: 'remove_track', trackId: 'sfx' }]);
  assert.equal(s.detail().mastering, undefined, 'its ducking goes with it');
  assert.throws(() => s.edit([{ op: 'remove_track', trackId: MAIN }]), code('video.storyline_track'));

  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.silent!, startUs: 1_000_000, durationUs: 2_000_000 },
    { op: 'add_marker', markerId: 'm', timeUs: 2_000_000, label: 'cut here', color: '#ff0000', note: 'tighten' },
    { op: 'add_marker', markerId: 'cm', clipId: 'v', timeUs: 1_500_000, durationUs: 500_000 },
  ]);
  assert.deepEqual(s.detail().markers, [
    { id: 'cm', timeUs: 1_500_000, durationUs: 500_000, clipId: 'v' },
    { id: 'm', timeUs: 2_000_000, durationUs: 0, label: 'cut here', color: '#FF0000', note: 'tighten' },
  ]);
  s.edit([
    { op: 'move_clip', clipId: 'v', startUs: 3_000_000 },
    { op: 'update_marker', markerId: 'm', label: 'done' },
  ]);
  assert.deepEqual(
    s.detail().markers.map((m) => [m.id, m.timeUs, m.label]),
    [
      ['m', 2_000_000, 'done'],
      ['cm', 3_500_000, undefined],
    ],
  );
  assert.throws(() => s.edit([{ op: 'add_marker', clipId: 'v', timeUs: 0 }]), code('video.invalid_operation'));
  s.edit([{ op: 'remove_marker', markerId: 'm' }]);
  assert.throws(() => s.edit([{ op: 'remove_marker', markerId: 'm' }]), code('video.marker_not_found'));

  s.edit([
    { op: 'add_text', clipId: 't', text: 'Hi', startUs: 0, durationUs: 1_000_000, style: { fontSizePx: 60 } },
    { op: 'set_clip_style', clipId: 't', style: { positionPx: { x: 480, y: 270 } } },
  ]);
  s.edit([{ op: 'set_project', title: 'Vertical', aspect: '9:16', backgroundColor: '#112233', fps: 25 }]);
  const project = s.detail();
  assert.deepEqual(
    [project.title, project.aspect, project.width, project.height, project.fps, project.backgroundColor],
    ['Vertical', '9:16', 1080, 1920, 25, '#112233'],
  );
  const text = s.clip('t')!;
  assert.deepEqual(text.style?.positionPx, { x: 270, y: 480 }, 'positions keep their place on the new canvas');
  assert.equal(text.textBox?.width, Math.round(1920 * 0.8 * 0.5625 * 100) / 100);
  assert.equal(text.textStyle?.fontSizePx, 33.75, 'text scales with the narrower side');
  s.projects.edit({ projectId: s.project.id, operations: [{ op: 'undo' }] });
  assert.deepEqual([s.projects.get(s.project.id).title, s.projects.get(s.project.id).width], ['Edit Ops', 1920]);
  assert.equal(s.projects.list({ botId: 'bot-1' })[0]!.title, 'Edit Ops');

  const refreshed = s.projects.get(s.project.id);
  assert.equal(s.projects.revision(s.project.id), refreshed.revision);
  const result = s.projects.edit({
    projectId: s.project.id,
    operations: [{ op: 'rename_asset', assetId: s.assets.music!, name: 'Theme' }],
  });
  assert.equal(result.project.assets.find((a) => a.id === s.assets.music)!.name, 'Theme');
  assert.throws(
    () => s.projects.edit({ projectId: s.project.id, operations: [{ op: 'remove_asset', assetId: s.assets.silent! }] }),
    code('video.asset_in_use'),
  );
  const removed = s.projects.edit({
    projectId: s.project.id,
    operations: [{ op: 'remove_asset', assetId: s.assets.music! }],
  });
  assert.equal(
    removed.project.assets.some((a) => a.id === s.assets.music),
    false,
  );
  const back = s.projects.edit({ projectId: s.project.id, operations: [{ op: 'undo' }] });
  assert.equal(back.project.assets.find((a) => a.id === s.assets.music)?.name, 'Theme');
});

test('clip settings: enable and name, sound settings go to the linked sound, rich text keeps its runs', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'v', assetId: s.assets.a!, startUs: 0, durationUs: 2_000_000 },
    { op: 'add_clip', clipId: 'w', assetId: s.assets.b!, startUs: 2_000_000, durationUs: 2_000_000 },
  ]);
  s.edit([
    { op: 'set_clip_style', clipId: 'v', enabled: false, name: 'Intro', gainDb: -6, pan: 0.25 },
    {
      op: 'set_keyframes',
      clipId: 'v',
      property: 'gain',
      keyframes: [
        { timeUs: 0, value: -60 },
        { timeUs: 500_000, value: 0 },
      ],
    },
  ]);
  const sound = s.sound('v')!;
  assert.deepEqual([s.clip('v')!.enabled, sound.enabled, s.clip('v')!.name], [false, false, 'Intro']);
  assert.equal(sound.pan, 0.25);
  assert.deepEqual(
    sound.keyframes?.gain?.map((k) => k.value),
    [-60, 0],
  );

  // Sound clips cross-fade with fades: the mixer has no sound transitions.
  const result = s.edit([
    {
      op: 'set_transition',
      fromClipId: sound.id,
      toClipId: s.sound('w')!.id,
      preset: 'cross-dissolve',
      durationUs: 400_000,
    },
  ]);
  assert.deepEqual([s.clip(sound.id)!.fadeOutUs, s.sound('w')!.fadeInUs], [400_000, 400_000]);
  assert.equal(Object.keys((s.detail().projectJson as { transitions: object }).transitions).length, 0);
  assert.ok(result.warnings?.length);

  s.edit([{ op: 'add_text', clipId: 'rich', text: 'Hello world', startUs: 0, durationUs: 1_000_000 }]);
  // A second run, as a richer editor would write it.
  const dir = s.projects.projectDir(s.project.id);
  const doc = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  doc.items.rich.paragraphs = [
    {
      style: {},
      runs: [
        { text: 'Hello ', style: { fill: '#ffffff', fontSizePx: 40 } },
        { text: 'world', style: { fill: '#ff0000', fontSizePx: 40 } },
      ],
    },
  ];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(doc));
  const reopened = new VideoProjects({ workspaceRoot: () => s.root });
  const edited = reopened.edit({
    projectId: s.project.id,
    operations: [{ op: 'update_text', clipId: 'rich', text: 'Hello big world', style: { fontSizePx: 50 } }],
  });
  const runs = (
    edited.project.projectJson as {
      items: Record<
        string,
        { paragraphs: Array<{ runs: Array<{ text: string; style: { fill: string; fontSizePx: number } }> }> }
      >;
    }
  ).items.rich!.paragraphs[0]!.runs;
  assert.deepEqual(
    runs.map((run) => [run.text, run.style.fill, run.style.fontSizePx]),
    [
      ['Hello big ', '#ffffff', 50],
      ['world', '#ff0000', 50],
    ],
  );
});

test('titles and layers without a track go where nothing covers them, adding a track when needed', async (t) => {
  const s = await setup(t);
  const OVERLAY = STANDARD_TRACK_IDS.videoOverlay;
  s.edit([
    { op: 'add_text', clipId: 'title', text: '标题', startUs: 0, durationUs: 3_000_000 },
    { op: 'add_text', clipId: 'later', text: '之后', startUs: 3_000_000, durationUs: 1_000_000 },
    { op: 'add_layer', clipId: 'box', layer: 'rectangle', startUs: 1_000_000, durationUs: 2_000_000 },
    { op: 'add_text', clipId: 'third', text: '第三层', startUs: 2_000_000, durationUs: 500_000 },
  ]);
  const trackOf = (id: string) => s.clip(id)!.trackId;
  assert.equal(trackOf('title'), OVERLAY);
  assert.equal(trackOf('later'), OVERLAY, 'touching end to end is not overlapping');
  assert.notEqual(trackOf('box'), OVERLAY);
  assert.ok(![OVERLAY, trackOf('box')].includes(trackOf('third')));
  for (const track of s.detail().tracks) {
    const clips = [...track.clips].sort((x, y) => x.startUs - y.startUs);
    for (let i = 1; i < clips.length; i++)
      if (track.kind === 'visual') assert.ok(clips[i]!.startUs >= clips[i - 1]!.startUs + clips[i - 1]!.durationUs);
  }
  // A named track is used as asked.
  s.edit([{ op: 'add_text', clipId: 'named', text: '指定', startUs: 0, durationUs: 1_000_000, trackId: OVERLAY }]);
  assert.equal(trackOf('named'), OVERLAY);
});

test('an edit that would overlap clips on the main track fails whole and changes nothing', async (t) => {
  const s = await setup(t);
  s.edit([
    { op: 'add_clip', clipId: 'a', assetId: s.assets.silent!, startUs: 0, durationUs: 2_000_000 },
    { op: 'add_clip', clipId: 'b', assetId: s.assets.silent!, startUs: 2_000_000, durationUs: 2_000_000 },
  ]);
  const before: VideoProjectDetail = s.detail();
  assert.throws(
    () =>
      s.edit([
        { op: 'add_track', trackId: 'x', kind: 'visual' },
        { op: 'move_clip', clipId: 'b', startUs: 1_000_000 },
      ]),
    code('video.clip_overlap'),
  );
  const after = s.projects.get(s.project.id);
  assert.deepEqual([after.revision, after.tracks.length], [before.revision, before.tracks.length]);
});
