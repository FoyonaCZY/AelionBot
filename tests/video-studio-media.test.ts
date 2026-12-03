import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@aelionsdk/core';
import type { AelionProject } from '@aelionsdk/project-schema';
import { AelionSession, createMasteredAudioRenderer, createProject, seconds } from '@aelionsdk/sdk';
import { AppError } from '../shared/errors';
import type { VideoExportRequest, VideoMediaProbe } from '../shared/types/video-studio-types';
import type { EngineAssetFilmstripPayload, EngineAssetWaveformPayload } from '../electron/windows/video-engine-entry';
import type { VideoEngineBackend, VideoEngineExportToFileRequest } from '../electron/windows/video-engine-window';
import { VideoMediaTokenRegistry } from '../electron/core/video/video-engine-protocol';
import { effectMaterialSpec } from '../electron/core/video/video-presets';
import { VideoProjects } from '../electron/core/video/video-projects';
import {
  assetCacheStamp,
  captionCues,
  downsamplePeaks,
  exportFileStem,
  exportFrameRate,
  exportVideoBitrate,
  filmstripFrameIndexes,
  filmstripFrameKey,
  jpegSize,
  planVideoExport,
  scaleProjectForExport,
  serializeCaptions,
  validateExportRequest,
  VideoStudioMedia,
  waveformPointCount,
  waveformPointsPerSecond,
  type VideoStudioDialogs,
} from '../electron/core/video/video-studio-media';
import { VideoStudioService } from '../electron/core/video/video-studio-service';
import { tempDir, until } from './helpers';

const FHD = { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, durationUs: 10_000_000 };

function request(overrides: Partial<VideoExportRequest>): VideoExportRequest {
  return { projectId: 'p', format: 'mp4', ...overrides };
}

function invalid(run: () => unknown) {
  assert.throws(run, (error: unknown) => error instanceof AppError && error.code === 'video.invalid_operation');
}

test('export frame rates stay exact: NTSC rates are rationals over 1001, whole rates over 1', () => {
  assert.deepEqual(exportFrameRate(23.976), { numerator: 24_000, denominator: 1_001 });
  assert.deepEqual(exportFrameRate(29.97), { numerator: 30_000, denominator: 1_001 });
  assert.deepEqual(exportFrameRate(59.94), { numerator: 60_000, denominator: 1_001 });
  assert.deepEqual(exportFrameRate(24_000 / 1_001), { numerator: 24_000, denominator: 1_001 });
  assert.deepEqual(exportFrameRate(30), { numerator: 30, denominator: 1 });
  assert.deepEqual(exportFrameRate(25.0004), { numerator: 25, denominator: 1 });
  assert.deepEqual(exportFrameRate(12.5), { numerator: 25, denominator: 2 });
  invalid(() => exportFrameRate(0));
  invalid(() => exportFrameRate(300));
  // A 29.97 request keeps its rate all the way into the plan.
  assert.deepEqual(planVideoExport(request({ fps: 29.97 }), FHD).frameRate, { numerator: 30_000, denominator: 1_001 });
});

test('video bitrates scale with pixels per second, quality and codec efficiency', () => {
  const at = (
    codec: 'h264' | 'hevc' | 'av1' | 'vp9',
    quality: 'draft' | 'standard' | 'high',
    w = 1920,
    h = 1080,
    fps = 30,
  ) => exportVideoBitrate({ codec, quality, width: w, height: h, fps });
  // About 0.1 bit per pixel per frame for H.264: 1080p30 ≈ 6.2 Mbps.
  assert.equal(at('h264', 'standard'), 6_200_000);
  assert.equal(at('h264', 'high'), 12_450_000);
  assert.ok(at('h264', 'draft') < at('h264', 'standard'));
  assert.ok(at('hevc', 'standard') < at('vp9', 'standard') && at('vp9', 'standard') < at('h264', 'standard'));
  assert.ok(at('av1', 'standard') < at('hevc', 'standard'));
  assert.equal(at('h264', 'standard', 3840, 2160), 24_900_000, '4K has four times the pixels');
  assert.equal(at('h264', 'standard', 1920, 1080, 60), 12_450_000, 'twice the frames, twice the bits');
  assert.equal(at('h264', 'draft', 64, 64, 1), 250_000, 'never below a floor');
});

test('the export plan orders codecs with fallbacks and applies bitrate overrides to all of them', () => {
  const h264 = planVideoExport(request({}), FHD);
  assert.deepEqual(
    h264.candidates.map((c) => [c.profile, c.format]),
    [
      ['mp4-h264-aac', 'mp4'],
      ['webm-vp9-opus', 'webm'],
    ],
  );
  assert.equal(h264.candidates[0]!.videoBitrate, 6_200_000);
  assert.equal(h264.candidates[0]!.audioBitrate, 192_000);
  assert.equal(h264.candidates[1]!.audioBitrate, 128_000, 'Opus needs less than AAC');

  const hevc = planVideoExport(request({ codec: 'hevc', quality: 'high' }), FHD);
  assert.deepEqual(
    hevc.candidates.map((c) => c.codec),
    ['hevc', 'h264', 'vp9'],
  );
  assert.ok(hevc.candidates[0]!.videoBitrate < hevc.candidates[1]!.videoBitrate);

  const webm = planVideoExport(request({ format: 'webm' }), FHD);
  assert.deepEqual(
    webm.candidates.map((c) => c.codec),
    ['vp9', 'h264'],
  );

  const fixed = planVideoExport(request({ codec: 'av1', videoBitrateKbps: 3_500, audioBitrateKbps: 96 }), FHD);
  assert.ok(fixed.candidates.every((c) => c.videoBitrate === 3_500_000 && c.audioBitrate === 96_000));

  for (const format of ['wav', 'gif', 'png', 'srt'] as const) {
    assert.deepEqual(planVideoExport(request({ format }), FHD).candidates, []);
  }
});

test('export sizes: draft keeps the short side at 720, GIF at 480 wide and 12 fps, explicit sizes keep the shape', () => {
  const size = (r: Partial<VideoExportRequest>, format = FHD) => {
    const plan = planVideoExport(request(r), format);
    return [plan.width, plan.height];
  };
  assert.deepEqual(size({ quality: 'draft' }), [1280, 720]);
  assert.deepEqual(size({ quality: 'draft' }, { ...FHD, width: 1080, height: 1920 }), [720, 1280]);
  assert.deepEqual(size({ quality: 'draft' }, { ...FHD, width: 640, height: 360 }), [640, 360]);
  assert.deepEqual(size({}), [1920, 1080]);
  assert.deepEqual(size({ width: 1280 }), [1280, 720]);
  assert.deepEqual(size({ height: 721 }), [1282, 722], 'encoders need even sizes');
  const gif = planVideoExport(request({ format: 'gif' }), FHD);
  assert.deepEqual([gif.width, gif.height], [480, 270]);
  assert.deepEqual(gif.frameRate, { numerator: 12, denominator: 1 });
  const slowGif = planVideoExport(request({ format: 'gif', fps: 8 }), FHD);
  assert.deepEqual(slowGif.frameRate, { numerator: 8, denominator: 1 });
});

test('export ranges snap to frames, cover the frame the end falls in, and the whole timeline is no range', () => {
  const plan = (r: Partial<VideoExportRequest>) => planVideoExport(request(r), FHD).range;
  assert.deepEqual(plan({ rangeStartUs: 1_000_000, rangeEndUs: 3_000_000 }), { startUs: 1_000_000, endUs: 3_000_000 });
  // 1.01 s is inside frame 30 (1.0–1.0333 s); 2.99 s is inside frame 89, which is kept whole.
  assert.deepEqual(plan({ rangeStartUs: 1_010_000, rangeEndUs: 2_990_000 }), { startUs: 1_000_000, endUs: 3_000_000 });
  assert.deepEqual(plan({ rangeStartUs: 4_000_000 }), { startUs: 4_000_000, endUs: 10_000_000 });
  assert.deepEqual(plan({ rangeEndUs: 2_000_000 }), { startUs: 0, endUs: 2_000_000 });
  assert.equal(plan({ rangeStartUs: 0, rangeEndUs: 99_000_000 }), undefined);
  assert.equal(plan({}), undefined);
  invalid(() => plan({ rangeStartUs: 10_000_000 }));
  // NTSC: frame 30 starts at 1.001 s.
  const ntsc = planVideoExport(request({ rangeStartUs: 1_000_500, rangeEndUs: 2_000_000 }), {
    ...FHD,
    frameRate: { numerator: 30_000, denominator: 1_001 },
  });
  assert.deepEqual(ntsc.range, { startUs: 967_634, endUs: 2_002_000 });
  // Stills take their time from the request, else the range start, and JPEG/WebP get an encoder quality.
  const still = planVideoExport(request({ format: 'jpeg', rangeStartUs: 2_500_000, quality: 'high' }), FHD);
  assert.equal(still.timeUs, 2_500_000);
  assert.equal(still.stillQuality, 0.97);
  assert.equal(planVideoExport(request({ format: 'png', timeUs: 99_000_000 }), FHD).timeUs, 9_999_999);
});

test('export requests that cannot work are refused before they are queued', () => {
  invalid(() => validateExportRequest(request({ codec: 'vp9' })));
  invalid(() => validateExportRequest(request({ format: 'webm', codec: 'hevc' })));
  invalid(() => validateExportRequest(request({ format: 'mov' as never })));
  invalid(() => validateExportRequest(request({ videoBitrateKbps: 10 })));
  invalid(() => validateExportRequest(request({ audioBitrateKbps: 4_000 })));
  invalid(() => validateExportRequest(request({ rangeStartUs: 3_000_000, rangeEndUs: 1_000_000 })));
  invalid(() => validateExportRequest(request({ fps: -1 })));
  validateExportRequest(request({ codec: 'hevc', videoBitrateKbps: 8_000, rangeStartUs: 0, rangeEndUs: 1 }));
  validateExportRequest(request({ format: 'vtt' }));
});

function scalableProject(): AelionProject {
  const builder = createProject({
    projectId: 'proj_scale',
    width: 1920,
    height: 1080,
    frameRate: { numerator: 30, denominator: 1 },
    skipAjvCompile: true,
  });
  const visual = builder.addTrack({ id: 'track_v', kind: 'visual', role: 'storyline' });
  builder.addAsset({ id: 'asset_logo', kind: 'image', mimeType: 'image/png' });
  builder.addImageClip({
    id: 'clip_logo',
    trackId: visual,
    assetId: 'asset_logo',
    durationUs: seconds(2),
    fit: 'none',
  });
  builder.addShapeClip({
    id: 'clip_box',
    trackId: visual,
    atUs: seconds(2),
    durationUs: seconds(2),
    kind: 'rectangle',
    box: { x: 100, y: 100, width: 400, height: 200 },
    fill: '#ffffff',
    strokeWidthPx: 4,
    cornerRadiusPx: 20,
  });
  builder.addTextClip({
    id: 'clip_title',
    trackId: visual,
    atUs: seconds(4),
    durationUs: seconds(2),
    text: 'Title',
    box: { x: 200, y: 800, width: 1520, height: 160 },
    style: { fontSizePx: 64, strokeWidthPx: 2, backgroundPaddingPx: 12 },
  });
  const project = structuredClone(builder.build());
  const blur = effectMaterialSpec('blur', { params: { value: 8 }, width: 1920, height: 1080 });
  const glow = effectMaterialSpec('soft-glow', { params: { radiusPx: 14 } });
  project.materialInstances.mat_blur = {
    id: 'mat_blur',
    definition: blur.definition as unknown as JsonObject,
    enabled: true,
    previewPolicy: 'required',
    parameters: blur.parameters,
  } as never;
  project.materialInstances.mat_glow = {
    id: 'mat_glow',
    definition: glow.definition as unknown as JsonObject,
    enabled: true,
    previewPolicy: 'required',
    parameters: {
      ...glow.parameters,
      radiusPx: {
        animation: {
          keyframes: [
            { timeUs: 0, value: 10 },
            { timeUs: 1_000_000, value: 20 },
          ],
        },
      },
    },
  } as never;
  const logo = project.items.clip_logo as unknown as { visual: JsonObject };
  (logo.visual.transform as JsonObject).positionPx = {
    animation: {
      keyframes: [
        { timeUs: 0, value: { x: 960, y: 540 } },
        { timeUs: 1_000_000, value: { x: 0, y: 0 } },
      ],
    },
  };
  return project;
}

test('a project drawn at another size scales everything measured in canvas pixels', () => {
  const original = scalableProject();
  const scaled = scaleProjectForExport(original, 1280, 720, { numerator: 30_000, denominator: 1_001 });
  const seq = scaled.sequences[scaled.settings.defaultSequenceId]!;
  assert.deepEqual([seq.format.width, seq.format.height], [1280, 720]);
  assert.deepEqual(seq.format.frameRate, { numerator: 30_000, denominator: 1_001 });
  assert.equal(
    original.sequences[original.settings.defaultSequenceId]!.format.width,
    1920,
    'the original is untouched',
  );

  const item = (id: string) => scaled.items[id] as unknown as JsonObject;
  const k = 2 / 3;
  // Media shown at its own pixel size shrinks with the canvas, and its animated position follows.
  const logoTransform = (item('clip_logo').visual as JsonObject).transform as JsonObject;
  assert.deepEqual(logoTransform.scale, { x: k, y: k });
  const positions = ((logoTransform.positionPx as JsonObject).animation as JsonObject).keyframes as JsonObject[];
  assert.deepEqual(positions[0]!.value, { x: 640, y: 360 });
  // Shapes and text.
  const shape = item('clip_box').shape as JsonObject;
  assert.deepEqual(shape.box, { x: 100 * k, y: 100 * k, width: 400 * k, height: 200 * k });
  assert.equal(shape.strokeWidthPx, 4 * k);
  assert.equal(shape.cornerRadiusPx, 20 * k);
  const runStyle = ((item('clip_title').paragraphs as JsonObject[])[0]!.runs as JsonObject[])[0]!.style as JsonObject;
  assert.ok(Math.abs((runStyle.fontSizePx as number) - 64 * k) < 1e-9);
  assert.ok(Math.abs((runStyle.backgroundPaddingPx as number) - 12 * k) < 1e-9);
  // The glow works in render pixels, static or animated; the blur is resolution-independent through its hidden
  // canvas size, so its radius and that size stay as they are.
  const blur = scaled.materialInstances.mat_blur!.parameters as JsonObject;
  assert.deepEqual([blur.value, blur.width, blur.height], [8, 1920, 1080]);
  const glow = (scaled.materialInstances.mat_glow!.parameters as JsonObject).radiusPx as JsonObject;
  assert.deepEqual(
    ((glow.animation as JsonObject).keyframes as JsonObject[]).map((keyframe) => keyframe.value),
    [10 * k, 20 * k],
  );
  // Same size: only the frame rate changes.
  const same = scaleProjectForExport(original, 1920, 1080);
  assert.deepEqual(same.items, original.items);
});

function captionProject(): AelionProject {
  const builder = createProject({ projectId: 'proj_caps', width: 1280, height: 720, skipAjvCompile: true });
  const captions = builder.addTrack({ id: 'track_c', kind: 'caption' });
  const more = builder.addTrack({ id: 'track_c2', kind: 'caption' });
  builder.addCaptionClip({ id: 'cap_1', trackId: captions, atUs: 0, durationUs: 1_500_000, text: '你好' });
  builder.addCaptionClip({ id: 'cap_2', trackId: captions, atUs: 2_000_000, durationUs: 2_000_000, text: 'a\n\n-->b' });
  builder.addCaptionClip({ id: 'cap_3', trackId: more, atUs: 1_000_000, durationUs: 500_000, text: 'Second track' });
  builder.addCaptionClip({ id: 'cap_off', trackId: captions, atUs: 5_000_000, durationUs: 500_000, text: 'Off' });
  const project = structuredClone(builder.build());
  (project.items.cap_off as unknown as JsonObject).enabled = false;
  return project;
}

test('SRT and WebVTT come from the enabled caption clips, merged in time order and cut to the range', () => {
  const project = captionProject();
  assert.deepEqual(
    captionCues(project).map((cue) => [cue.startUs, cue.endUs, cue.text]),
    [
      [0, 1_500_000, '你好'],
      [1_000_000, 1_500_000, 'Second track'],
      [2_000_000, 4_000_000, 'a\n->b'],
    ],
  );
  const srt = serializeCaptions(project, 'srt');
  assert.equal(srt.cueCount, 3);
  assert.equal(
    srt.text,
    '1\n00:00:00,000 --> 00:00:01,500\n你好\n\n2\n00:00:01,000 --> 00:00:01,500\nSecond track\n\n3\n00:00:02,000 --> 00:00:04,000\na\n->b\n',
  );
  const vtt = serializeCaptions(project, 'vtt', { startUs: 1_200_000, endUs: 3_000_000 });
  assert.equal(vtt.cueCount, 3);
  assert.equal(
    vtt.text,
    'WEBVTT\n\n00:00:00.000 --> 00:00:00.300\n你好\n\n00:00:00.000 --> 00:00:00.300\nSecond track\n\n00:00:00.800 --> 00:00:01.800\na\n->b\n',
  );
});

test('waveform rates: 50 points a second by default, never more than 20,000 points, derived by keeping peaks', () => {
  assert.equal(waveformPointsPerSecond(10_000_000), 50);
  assert.equal(waveformPointsPerSecond(10_000_000, 400), 400);
  assert.equal(waveformPointsPerSecond(3_600_000_000), 20_000 / 3_600);
  assert.equal(waveformPointsPerSecond(1_000_000, 50_000), 1_000);
  assert.equal(waveformPointCount(3_600_000_000, waveformPointsPerSecond(3_600_000_000)), 20_000);
  assert.equal(waveformPointCount(1_010_000, 50), 51);
  // 1 s at 10 points per second down to 4 per second: each output point is the loudest base point it covers.
  const base = [0.1, 0.9, 0.2, 0.3, 0.4, 0.5, 0.05, 0.6, 0.2, 0.1];
  assert.deepEqual(downsamplePeaks(base, 10, 4, 1_000_000), [0.9, 0.4, 0.6, 0.6]);
  assert.deepEqual(downsamplePeaks(base, 10, 10, 1_000_000), base);
  assert.deepEqual(downsamplePeaks(base, 10, 1, 1_000_000), [0.9]);
});

test('filmstrip cells show the frame at their left edge, on the source frame grid, and are cached per frame', () => {
  assert.deepEqual(
    filmstripFrameIndexes({ startUs: 0, endUs: 2_000_000, count: 4, durationUs: 2_000_000, fps: 25 }),
    [0, 12, 25, 37],
  );
  // More cells than frames repeat frames; times past the end show the last frame.
  assert.deepEqual(
    filmstripFrameIndexes({ startUs: 0, endUs: 100_000, count: 4, durationUs: 100_000, fps: 30 }),
    [0, 0, 1, 2],
  );
  assert.deepEqual(
    filmstripFrameIndexes({ startUs: 1_900_000, endUs: 5_000_000, count: 2, durationUs: 2_000_000, fps: 30 }),
    [57, 59],
  );
  const stamp = assetCacheStamp('asset_a', 1_000, 1_700_000_000_000);
  assert.match(stamp, /^asset_a-[0-9a-f]{12}$/);
  assert.notEqual(assetCacheStamp('asset_a', 1_000, 1_700_000_001_000), stamp, 'a changed file is a new cache');
  assert.notEqual(assetCacheStamp('asset_a', 1_001, 1_700_000_000_000), stamp);
  assert.equal(assetCacheStamp('../x', 1, 1).startsWith('___x-'), true, 'no path tricks in the key');
  assert.equal(filmstripFrameKey(stamp, 48, 12), `${stamp}/h48/12`);
  assert.deepEqual(jpegSize(fakeJpeg(85, 48)), { width: 85, height: 48 });
  assert.equal(jpegSize(Buffer.from('not a jpeg')), undefined);
  assert.equal(exportFileStem('My: "Cut"/v2'), 'My Cut v2');
  assert.equal(exportFileStem('...'), 'video');
});

function fakeJpeg(width: number, height: number): Buffer {
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    3,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0xff,
    0xd9,
  ]);
}

function mediaFixture(t: test.TestContext) {
  const dir = tempDir(t, 'video-media-');
  const projects = new VideoProjects({ workspaceRoot: () => join(dir, 'workspace') });
  const project = projects.create({ title: 'Trip: day/1' });
  const filmstripCalls: EngineAssetFilmstripPayload[] = [];
  const waveformCalls: EngineAssetWaveformPayload[] = [];
  const engine: VideoEngineBackend = {
    isReady: () => true,
    capabilities: async () => ({
      supportedExportFormats: ['mp4'],
      codecs: { h264: true, vp9: true, av1: false, hevc: true, aac: true, opus: true },
    }),
    analyzeMedia: async () => ({ durationUs: 0, hasVideo: false, hasAudio: false }),
    renderFrames: async () => ({ frames: [] }),
    exportProjectToFile: async () => {
      throw new Error('not used');
    },
    assetFilmstrip: async (payload) => {
      filmstripCalls.push(payload);
      return {
        frames: payload.timesUs.map((timeUs) => ({
          timeUs,
          dataUrl: `data:image/jpeg;base64,${fakeJpeg(85, payload.height).toString('base64')}`,
          width: 85,
          height: payload.height,
        })),
      };
    },
    assetWaveform: async (payload) => {
      waveformCalls.push(payload);
      const count = Math.ceil(2 * payload.pointsPerSecond);
      return {
        durationUs: 2_000_000,
        pointsPerSecond: payload.pointsPerSecond,
        peaks: Array.from({ length: count }, (_, index) => (index % 10) / 10),
      };
    },
    cancelExport: () => {},
    dispose: () => {},
  };
  const dialogCalls: Array<{ kind: string; options: Record<string, unknown> }> = [];
  const dialogs: VideoStudioDialogs = {
    openMedia: async (options) => {
      dialogCalls.push({ kind: 'open', options: options as Record<string, unknown> });
      return ['/tmp/a.mp4', '/tmp/b.wav'];
    },
    saveFile: async (options) => {
      dialogCalls.push({ kind: 'save', options: options as Record<string, unknown> });
      return join(dir, 'chosen', 'final.mp4');
    },
    defaultExportDir: async () => join(dir, 'Movies'),
  };
  return { dir, projects, project, engine, dialogs, filmstripCalls, waveformCalls, dialogCalls };
}

async function importClip(fixture: ReturnType<typeof mediaFixture>, probe: Partial<VideoMediaProbe>) {
  const file = join(fixture.dir, 'clip.mp4');
  writeFileSync(file, Buffer.from('not really a video'));
  const { asset } = await fixture.projects.importAsset({
    projectId: fixture.project.id,
    source: { kind: 'host', path: file },
    analyze: false,
  });
  fixture.projects.updateAssetProbe(fixture.project.id, asset.id, {
    durationUs: 2_000_000,
    fps: 25,
    hasVideo: true,
    hasAudio: true,
    ...probe,
  });
  return asset.id;
}

test('asset filmstrips decode only frames not seen before, from memory and then from the project cache', async (t) => {
  const fixture = mediaFixture(t);
  const assetId = await importClip(fixture, {});
  const media = new VideoStudioMedia(fixture);
  const input = { projectId: fixture.project.id, assetId, count: 4, height: 40 };

  const first = await media.assetFilmstrip(input);
  assert.deepEqual(
    first.map((frame) => frame.timeUs),
    [0, 480_000, 1_000_000, 1_480_000],
  );
  assert.ok(first.every((frame) => frame.dataUrl.startsWith('data:image/jpeg;base64,') && frame.height === 40));
  assert.equal(fixture.filmstripCalls.length, 1);
  // Mid-frame times, in order, so the decoder runs forward.
  assert.deepEqual(fixture.filmstripCalls[0]!.timesUs, [20_000, 500_000, 1_020_000, 1_500_000]);

  assert.deepEqual(await media.assetFilmstrip(input), first);
  assert.equal(fixture.filmstripCalls.length, 1, 'the same strip again decodes nothing');

  // Zooming in: twice the cells over the same range share every other frame.
  await media.assetFilmstrip({ ...input, count: 8 });
  assert.equal(fixture.filmstripCalls.length, 2);
  assert.equal(fixture.filmstripCalls[1]!.timesUs.length, 4);

  // A fresh service (an app restart) reads the frames back from disk.
  const restarted = new VideoStudioMedia(fixture);
  assert.deepEqual(await restarted.assetFilmstrip(input), first);
  assert.equal(fixture.filmstripCalls.length, 2);

  // Requests at the same time for the same asset decode each frame once.
  const parallel = new VideoStudioMedia(fixture);
  await Promise.all([
    parallel.assetFilmstrip({ ...input, height: 60 }),
    parallel.assetFilmstrip({ ...input, height: 60 }),
  ]);
  assert.equal(fixture.filmstripCalls.length, 3);

  // A replaced file is a different cache.
  const file = fixture.projects.resolveAssetPath(fixture.project.id, assetId).path;
  utimesSync(file, new Date(), new Date(Date.now() + 5_000));
  await media.assetFilmstrip(input);
  assert.equal(fixture.filmstripCalls.length, 4);

  await assert.rejects(
    media.assetFilmstrip({ ...input, count: 0 }),
    (error: unknown) => error instanceof AppError && error.code === 'video.invalid_operation',
  );
});

test('asset waveforms decode once at the finest rate and derive every other rate from the cache', async (t) => {
  const fixture = mediaFixture(t);
  const assetId = await importClip(fixture, {});
  const media = new VideoStudioMedia(fixture);
  const fifty = await media.assetWaveform({ projectId: fixture.project.id, assetId });
  assert.equal(fifty.pointsPerSecond, 50);
  assert.equal(fifty.durationUs, 2_000_000);
  assert.equal(fifty.peaks.length, 100);
  assert.ok(
    fifty.peaks.every((peak) => peak === 0.9),
    'each point keeps the loudest of the 20 base points it covers',
  );
  assert.equal(fixture.waveformCalls.length, 1);
  assert.equal(fixture.waveformCalls[0]!.pointsPerSecond, 1_000);
  assert.equal(fixture.waveformCalls[0]!.maxPoints, 20_000);

  const fine = await media.assetWaveform({ projectId: fixture.project.id, assetId, pointsPerSecond: 5_000 });
  assert.equal(fine.pointsPerSecond, 1_000);
  assert.equal(fine.peaks.length, 2_000);
  await new VideoStudioMedia(fixture).assetWaveform({ projectId: fixture.project.id, assetId, pointsPerSecond: 10 });
  assert.equal(fixture.waveformCalls.length, 1, 'later calls and a restarted service use the cached decode');

  fixture.projects.updateAssetProbe(fixture.project.id, assetId, {
    durationUs: 2_000_000,
    hasVideo: true,
    hasAudio: false,
  });
  const silent = await new VideoStudioMedia(fixture).assetWaveform({ projectId: fixture.project.id, assetId });
  assert.deepEqual(silent.peaks, [], 'a video without sound has no peaks');
  assert.equal(fixture.waveformCalls.length, 1);
});

test('file dialogs: media of every kind, several at once; exports named after the project in the last folder used', async (t) => {
  const fixture = mediaFixture(t);
  const media = new VideoStudioMedia(fixture);
  assert.deepEqual(await media.pickMedia(), ['/tmp/a.mp4', '/tmp/b.wav']);
  const open = fixture.dialogCalls[0]!.options as { properties: string[]; filters: Array<{ extensions: string[] }> };
  assert.ok(open.properties.includes('multiSelections'));
  for (const extension of ['mp4', 'mov', 'wav', 'mp3', 'png', 'jpg']) {
    assert.ok(open.filters[0]!.extensions.includes(extension), extension);
  }

  const chosen = await media.chooseExportPath({ projectId: fixture.project.id, format: 'jpeg' });
  assert.equal(chosen, join(fixture.dir, 'chosen', 'final.mp4'));
  const save = fixture.dialogCalls[1]!.options as { defaultPath: string; filters: Array<{ extensions: string[] }> };
  assert.equal(save.defaultPath, join(fixture.dir, 'Movies', 'Trip day 1.jpg'));
  assert.deepEqual(save.filters[0]!.extensions, ['jpg']);
  await media.chooseExportPath({ projectId: fixture.project.id, format: 'srt' });
  const again = fixture.dialogCalls[2]!.options as { defaultPath: string };
  assert.equal(again.defaultPath, join(fixture.dir, 'chosen', 'Trip day 1.srt'));
});

test('the studio writes subtitles itself and hands the engine a sized plan with codec order and range', async (t) => {
  const fixture = mediaFixture(t);
  const exports: VideoEngineExportToFileRequest[] = [];
  const studio = new VideoStudioService({
    dataDir: fixture.dir,
    projects: fixture.projects,
    engine: {
      ...fixture.engine,
      exportProjectToFile: async (req) => {
        exports.push(req);
        writeFileSync(req.outputPath, 'x');
        return {
          negotiatedFormat: req.format,
          negotiatedCodec: 'hevc/aac',
          bytesWritten: 1,
          outputPath: req.outputPath,
        };
      },
    },
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(fixture.dir, 'images'),
  });
  const projectId = fixture.project.id;
  await studio.editProject({
    projectId,
    operations: [
      { op: 'add_text', role: 'caption', text: 'First line', startUs: 0, durationUs: 1_000_000 },
      { op: 'add_text', role: 'caption', text: 'Second line', startUs: 3_000_000, durationUs: 2_000_000 },
    ],
  });

  const srt = studio.startExport({ projectId, format: 'srt', outputPath: join(fixture.dir, 'out', 'cut.srt') });
  const srtDone = (await studio.waitForExport(srt.id))!;
  assert.equal(srtDone.status, 'completed', srtDone.error ?? 'export failed');
  assert.equal(
    readFileSync(join(fixture.dir, 'out', 'cut.srt'), 'utf8'),
    '1\n00:00:00,000 --> 00:00:01,000\nFirst line\n\n2\n00:00:03,000 --> 00:00:05,000\nSecond line\n',
  );
  assert.equal(exports.length, 0, 'no engine needed');

  const mp4 = studio.startExport({
    projectId,
    format: 'mp4',
    codec: 'hevc',
    quality: 'draft',
    fps: 29.97,
    rangeStartUs: 1_000_000,
    rangeEndUs: 4_000_000,
    outputPath: join(fixture.dir, 'out', 'cut.mp4'),
  });
  await until(() => studio.exportStatus(mp4.id)?.status === 'completed');
  const sent = exports[0]!;
  assert.deepEqual(
    sent.candidates?.map((c) => c.codec),
    ['hevc', 'h264', 'vp9'],
  );
  assert.deepEqual(sent.range, { startUs: 967_634, endUs: 4_004_000 });
  const seq = sent.projectJson.sequences[sent.projectJson.settings.defaultSequenceId]!;
  assert.deepEqual([seq.format.width, seq.format.height], [1280, 720]);
  assert.deepEqual(seq.format.frameRate, { numerator: 30_000, denominator: 1_001 });
  assert.equal(studio.exportStatus(mp4.id)?.negotiatedCodec, 'hevc/aac');

  assert.throws(
    () => studio.startExport({ projectId, format: 'webm', codec: 'h264' }),
    (error: unknown) => error instanceof AppError && error.code === 'video.invalid_operation',
  );
  const state = await studio.engineState();
  assert.ok(state.supportedExportFormats.includes('srt') && state.supportedExportFormats.includes('vtt'));
});

test('a ranged export masters only its part of the timeline, starting from the range', async () => {
  const builder = createProject({ projectId: 'proj_range', sampleRate: 48_000, skipAjvCompile: true });
  const audio = builder.addTrack({ id: 'track_a', kind: 'audio' });
  builder.addAsset({ id: 'asset_tone', kind: 'audio', mimeType: 'audio/wav' });
  builder.addMediaClip({ kind: 'audio', trackId: audio, assetId: 'asset_tone', durationUs: seconds(4) });
  const session = new AelionSession({ skipAjvCompile: true });
  await session.loadProject(builder.build());
  const ir = session.requireIr();
  // A source whose every sample is its own time in seconds / 10, so the output shows where it was read from.
  const source = {
    async frameAt(): Promise<VideoFrame> {
      throw new Error('no video');
    },
    async pcmRange(_assetId: string, _stream: number, startUs: number, durationUs: number) {
      const sampleRate = 48_000;
      const frameCount = Math.round((durationUs * sampleRate) / 1_000_000);
      const first = Math.round((startUs * sampleRate) / 1_000_000);
      const interleaved = new Float32Array(frameCount);
      for (let frame = 0; frame < frameCount; frame += 1) interleaved[frame] = (first + frame) / sampleRate / 10;
      return { sampleRate, channelCount: 1, frameCount, interleaved };
    },
  };
  const renderer = await createMasteredAudioRenderer({ ir, source, startFrame: 96_000, frameCount: 48_000 });
  const pcm = await renderer.render({ startFrame: 0, frameCount: 4, channelCount: 2 });
  const level = (pcm[0]! + pcm[1]!) / 2;
  const whole = await createMasteredAudioRenderer({ ir, source });
  const fromZero = await whole.render({ startFrame: 0, frameCount: 4, channelCount: 2 });
  assert.ok(Math.abs((fromZero[0]! + fromZero[1]!) / 2) < 1e-6, 'the whole timeline starts at 0 s');
  assert.ok(level > 0.1, `the range starts 2 s in (got ${level})`);
  await assert.rejects(renderer.render({ startFrame: 100, frameCount: 4, channelCount: 2 }), RangeError);
  await session.dispose();
});
