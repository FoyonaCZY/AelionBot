import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createVideoEngineProtocolHandler,
  VIDEO_ENGINE_ORIGIN,
  VIDEO_PLAYER_ORIGIN,
  VideoMediaTokenRegistry,
} from '../electron/core/video/video-engine-protocol';
import { VideoProjects } from '../electron/core/video/video-projects';
import {
  clampPlayerRate,
  frameIndexAt,
  frameTimeUs,
  normalizeLoop,
  snapToFrameUs,
} from '../src/preview/video-player-frame';
import { tempDir } from './helpers';

const NTSC = { numerator: 30_000, denominator: 1_001 };
const FILM = { numerator: 24_000, denominator: 1_001 };
const PAL = { numerator: 25, denominator: 1 };
const THIRTY = { numerator: 30, denominator: 1 };

test('player seeks land on the first microsecond of a frame, also at NTSC rates', () => {
  for (const rate of [NTSC, FILM, PAL, THIRTY, { numerator: 60_000, denominator: 1_001 }]) {
    for (let index = 0; index < 20_000; index += 7) {
      const at = frameTimeUs(index, rate);
      assert.equal(frameIndexAt(at, rate), index, `${rate.numerator}/${rate.denominator} frame ${index}`);
      if (index > 0) assert.equal(frameIndexAt(at - 1, rate), index - 1, 'one microsecond earlier is the frame before');
    }
  }
  assert.equal(frameTimeUs(1, NTSC), 33_367);
  assert.equal(frameTimeUs(1, THIRTY), 33_334);
  assert.equal(frameTimeUs(1, PAL), 40_000);
  assert.equal(snapToFrameUs(50_000, THIRTY, 10_000_000), 33_334);
  assert.equal(snapToFrameUs(1_001_000, NTSC, 10_000_000), 1_001_000);
  assert.equal(snapToFrameUs(1_000_999, NTSC, 10_000_000), 967_634);
  // Never past the last frame, never before 0.
  assert.equal(snapToFrameUs(99_000_000, THIRTY, 1_000_000), 966_667);
  assert.equal(snapToFrameUs(-5, THIRTY, 1_000_000), 0);
  assert.equal(snapToFrameUs(500, THIRTY, 0), 0);
});

test('player speeds run from -8 to 8; zero stops, and tiny speeds are a tenth', () => {
  assert.equal(clampPlayerRate(2), 2);
  assert.equal(clampPlayerRate(-4), -4);
  assert.equal(clampPlayerRate(16), 8);
  assert.equal(clampPlayerRate(-16), -8);
  assert.equal(clampPlayerRate(0.25), 0.25);
  assert.equal(clampPlayerRate(-0.01), -0.1);
  assert.equal(clampPlayerRate(0), 0);
  assert.equal(clampPlayerRate(Number.NaN), 0);
});

test('player loops are snapped to frames, kept inside the timeline and at least a frame long', () => {
  assert.deepEqual(normalizeLoop({ startUs: 1_010_000, endUs: 2_000_000 }, 5_000_000, THIRTY), {
    startUs: 1_000_000,
    endUs: 2_000_000,
  });
  assert.deepEqual(normalizeLoop({ startUs: 4_000_000, endUs: 9_000_000 }, 5_000_000, THIRTY), {
    startUs: 4_000_000,
    endUs: 5_000_000,
  });
  assert.deepEqual(normalizeLoop({ startUs: 1_000_000, endUs: 1_000_000 }, 5_000_000, THIRTY), {
    startUs: 1_000_000,
    endUs: 1_033_334,
  });
  assert.equal(normalizeLoop(null, 5_000_000, THIRTY), null);
  assert.equal(normalizeLoop({ startUs: 'a', endUs: 2 }, 5_000_000, THIRTY), null);
});

async function protocolFixture(t: test.TestContext) {
  const dir = tempDir(t, 'video-protocol-');
  const runtimeDir = join(dir, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(join(runtimeDir, 'player-entry.js'), 'export {};');
  const projects = new VideoProjects({ workspaceRoot: () => join(dir, 'workspace') });
  const project = projects.create({ title: 'CORS' });
  const image = join(dir, 'still.png');
  writeFileSync(image, Buffer.from('89504e470d0a1a0a', 'hex'));
  const { asset } = await projects.importAsset({
    projectId: project.id,
    source: { kind: 'host', path: image },
    analyze: false,
  });
  const mediaTokens = new VideoMediaTokenRegistry();
  const token = mediaTokens.registerFile(image, 'image/png');
  return { deps: { runtimeDir, projects, mediaTokens }, project, asset, token };
}

test('aelion-video:// lets only its reader page read project files and media; pages and runtime get no CORS', async (t) => {
  const { deps, project, asset, token } = await protocolFixture(t);
  const player = createVideoEngineProtocolHandler(deps);
  const engine = createVideoEngineProtocolHandler(deps, { readerOrigin: VIDEO_ENGINE_ORIGIN });
  const get = (handler: typeof player, url: string, init?: RequestInit) => handler(new Request(url, init));
  const allowed = (response: Response) => response.headers.get('access-control-allow-origin');

  const projectUrl = `aelion-video://project/${project.id}/project.json`;
  const assetUrl = `aelion-video://asset/${project.id}/${asset.id}`;
  const projectJson = get(player, projectUrl);
  assert.equal(projectJson.status, 200);
  assert.equal(allowed(projectJson), VIDEO_PLAYER_ORIGIN);
  const ranged = get(player, assetUrl, { headers: { Range: 'bytes=0-3' } });
  assert.equal(ranged.status, 206);
  assert.equal(allowed(ranged), VIDEO_PLAYER_ORIGIN);
  assert.equal(ranged.headers.get('access-control-expose-headers')?.includes('Content-Range'), true);
  assert.equal(allowed(get(player, token.url)), VIDEO_PLAYER_ORIGIN);
  assert.equal(allowed(get(engine, assetUrl)), VIDEO_ENGINE_ORIGIN);
  assert.equal(allowed(get(engine, token.url)), VIDEO_ENGINE_ORIGIN);
  const preflight = get(player, projectUrl, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(allowed(preflight), VIDEO_PLAYER_ORIGIN);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Range');

  for (const url of [
    'aelion-video://player/index.html',
    'aelion-video://engine/index.html',
    'aelion-video://player/video-runtime/player-entry.js',
    'aelion-video://player/video-runtime/missing.js',
    'aelion-video://nowhere/x',
    `aelion-video://project/${project.id}/other.json`,
  ]) {
    const response = get(player, url);
    assert.notEqual(allowed(response), '*', url);
    if (!url.includes('project/')) assert.equal(allowed(response), null, url);
  }
  assert.equal(get(player, 'aelion-video://player/video-runtime/player-entry.js').status, 200);
});
