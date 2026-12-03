// End-to-end check of Video Studio export, media and the live player in a real Electron, with its own data folder
// (a running AelionBot is left alone):
//   node --import tsx scripts/verify-video-export.ts
// It bundles itself, the engine preload and the video runtime into .local/video-export-check, then starts Electron on
// the bundle. There it renders a test clip with the engine (moving picture, title, stereo tone), builds a project from
// it with captions, exports MP4 (H.264, HEVC and AV1 where this machine encodes them), WebM, a 2-second range, NTSC
// 29.97, draft, JPEG/WebP/PNG stills, GIF, WAV, SRT and WebVTT, re-probes every file, checks filmstrips and
// waveforms, and drives the player iframe (frame-accurate seek and step, J/K/L speeds, reverse, loop).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import type { VideoExportJob, VideoExportRequest, VideoMediaProbe } from '../shared/types/video-studio-types';

// ---------------------------------------------------------------------------------------------------------------
// Builder: runs under Node, bundles and launches Electron.

async function buildAndLaunch(): Promise<void> {
  const root = process.cwd();
  const out = resolve(root, '.local/video-export-check');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const { build } = await import('esbuild');
  const { buildVideoRuntime } = (await import(resolve(root, 'scripts/build-video-runtime.mjs'))) as {
    buildVideoRuntime: (options: { outDir: string; minify: boolean }) => Promise<string[]>;
  };
  await build({
    entryPoints: [resolve(root, 'scripts/verify-video-export.ts')],
    outfile: join(out, 'check.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron', 'esbuild'],
    logLevel: 'error',
  });
  await build({
    entryPoints: [resolve(root, 'electron/windows/video-engine-preload.ts')],
    outfile: join(out, 'video-engine-preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'error',
  });
  await buildVideoRuntime({ outDir: join(out, 'video-runtime'), minify: false });
  const electron = (await import('electron')).default as unknown as string;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, [join(out, 'check.cjs'), out], {
    env,
    stdio: 'inherit',
    timeout: 15 * 60_000,
  });
  process.exit(result.status ?? 1);
}

// ---------------------------------------------------------------------------------------------------------------
// Test media made here.

function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) raw.set(pixel(x, y), row + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Stereo 16-bit WAV: 440 Hz left, 660 Hz right, a beep per second. */
function wav(seconds: number, sampleRate = 48_000): Buffer {
  const frames = Math.round(seconds * sampleRate);
  const data = Buffer.alloc(frames * 4);
  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame / sampleRate;
    const envelope = t % 1 < 0.5 ? 0.6 : 0.08;
    data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * t) * envelope * 32_767), frame * 4);
    data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 660 * t) * envelope * 32_767), frame * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

// ---------------------------------------------------------------------------------------------------------------
// Checks: run inside Electron.

interface Row {
  name: string;
  ok: boolean;
  detail: string;
}

async function runChecks(out: string): Promise<void> {
  const { app, BrowserWindow, nativeImage, protocol, session } = await import('electron');
  // As in electron/main.ts; before the app is ready.
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'aelion-video',
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
  app.setPath('userData', join(out, 'user-data'));
  const { VideoProjects, STANDARD_TRACK_IDS } = await import('../electron/core/video/video-projects');
  const { registerVideoEngineProtocol, VideoMediaTokenRegistry, VIDEO_ENGINE_ORIGIN } =
    await import('../electron/core/video/video-engine-protocol');
  const { VideoStudioService } = await import('../electron/core/video/video-studio-service');
  const { VideoEngineWindow, VIDEO_ENGINE_PARTITION } = await import('../electron/windows/video-engine-window');
  const deadline = setTimeout(() => {
    console.error('Video export check timed out');
    app.exit(1);
  }, 14 * 60_000);
  await app.whenReady();

  const rows: Row[] = [];
  const record = (name: string, ok: boolean, detail: string) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(34)} ${detail}`);
  };
  const near = (value: number | undefined, expected: number, tolerance: number) =>
    value !== undefined && Math.abs(value - expected) <= tolerance;

  const projects = new VideoProjects({ workspaceRoot: () => join(out, 'workspace') });
  const mediaTokens = new VideoMediaTokenRegistry();
  const protocolDeps = { runtimeDir: join(out, 'video-runtime'), projects, mediaTokens };
  registerVideoEngineProtocol(protocol, protocolDeps);
  registerVideoEngineProtocol(session.fromPartition(VIDEO_ENGINE_PARTITION).protocol, protocolDeps, {
    readerOrigin: VIDEO_ENGINE_ORIGIN,
  });
  const engine = new VideoEngineWindow(join(out, 'video-engine-preload.cjs'));
  const studio = new VideoStudioService({
    dataDir: join(out, 'data'),
    projects,
    engine,
    mediaTokens,
    imageDir: join(out, 'images'),
  });
  const files = join(out, 'files');
  mkdirSync(files, { recursive: true });

  const probe = async (path: string, mimeType: string): Promise<VideoMediaProbe> => {
    const token = mediaTokens.registerFile(path, mimeType);
    try {
      return await engine.analyzeMedia({ url: token.url, mimeType, byteLength: statSync(path).size });
    } finally {
      token.release();
    }
  };
  const runExport = async (request: VideoExportRequest): Promise<{ job: VideoExportJob; ms: number }> => {
    const started = Date.now();
    const job = studio.startExport(request);
    const done = (await studio.waitForExport(job.id)) ?? job;
    return { job: done, ms: Date.now() - started };
  };

  try {
    const state = await studio.engineState();
    record(
      'engine capabilities',
      state.supportedExportFormats.includes('mp4'),
      `formats=${state.supportedExportFormats.join(',')} codecs=${Object.entries(state.codecs)
        .filter(([, on]) => on)
        .map(([codec]) => codec)
        .join(',')}`,
    );

    // 0. Geometry: positions, anchors and crops run downwards from the top-left, like text boxes.
    {
      const white = join(files, 'white.png');
      writeFileSync(
        white,
        png(64, 64, () => [255, 255, 255]),
      );
      const geo = studio.createProject({ title: 'Geometry', aspect: '16:9', width: 1280, height: 720, fps: 30 });
      const still = (await studio.importAsset({ projectId: geo.id, source: { kind: 'host', path: white } })).asset;
      await studio.editProject({
        projectId: geo.id,
        operations: [
          {
            op: 'add_clip',
            clipId: 'corner',
            trackId: STANDARD_TRACK_IDS.videoMain,
            assetId: still.id,
            startUs: 0,
            durationUs: 1_000_000,
          },
          {
            op: 'set_clip_style',
            clipId: 'corner',
            style: { fit: 'fill', scale: { x: 0.25, y: 0.25 }, positionPx: { x: 0, y: 0 }, anchor: { x: 0, y: 0 } },
          },
          {
            op: 'add_clip',
            clipId: 'half',
            trackId: STANDARD_TRACK_IDS.videoMain,
            assetId: still.id,
            startUs: 1_000_000,
            durationUs: 1_000_000,
          },
          { op: 'set_clip_style', clipId: 'half', style: { fit: 'fill', crop: { top: 0.5 } } },
        ],
      });
      const frames = await studio.renderFrames({
        projectId: geo.id,
        timestampsUs: [500_000, 1_500_000],
        maxWidth: 320,
      });
      const brightness = (dataUrl: string, fx: number, fy: number) => {
        const image = nativeImage.createFromDataURL(dataUrl);
        const { width, height } = image.getSize();
        const bitmap = image.toBitmap();
        const offset = (Math.floor(fy * height) * width + Math.floor(fx * width)) * 4;
        return (bitmap[offset]! + bitmap[offset + 1]! + bitmap[offset + 2]!) / 3;
      };
      const [corner, half] = frames.frames.map((frame) => frame.dataUrl);
      const topLeft = brightness(corner!, 0.1, 0.1);
      const bottomLeft = brightness(corner!, 0.1, 0.9);
      record(
        'position and anchor run downwards',
        topLeft > 200 && bottomLeft < 60,
        `top-left ${topLeft}, bottom-left ${bottomLeft}`,
      );
      const top = brightness(half!, 0.5, 0.2);
      const bottom = brightness(half!, 0.5, 0.8);
      record('crop.top trims the top', top < 60 && bottom > 200, `top ${top}, bottom ${bottom}`);
    }

    // 1. A source clip rendered by the engine itself: a moving picture, a title and a stereo tone.
    const picture = join(files, 'picture.png');
    writeFileSync(
      picture,
      png(1280, 720, (x, y) => [Math.round((x / 1280) * 255), Math.round((y / 720) * 255), (x ^ y) & 0x80 ? 220 : 40]),
    );
    const tone = join(files, 'tone.wav');
    writeFileSync(tone, wav(6));
    const source = studio.createProject({ title: 'Source', aspect: '16:9', width: 1280, height: 720, fps: 30 });
    const image = (await studio.importAsset({ projectId: source.id, source: { kind: 'host', path: picture } })).asset;
    const sound = (await studio.importAsset({ projectId: source.id, source: { kind: 'host', path: tone } })).asset;
    await studio.editProject({
      projectId: source.id,
      operations: [
        {
          op: 'add_clip',
          clipId: 'pic',
          trackId: STANDARD_TRACK_IDS.videoMain,
          assetId: image.id,
          startUs: 0,
          durationUs: 6_000_000,
        },
        {
          op: 'set_keyframes',
          clipId: 'pic',
          property: 'position',
          keyframes: [
            { timeUs: 0, value: { x: 400, y: 360 } },
            { timeUs: 6_000_000, value: { x: 880, y: 360 } },
          ],
        },
        { op: 'add_text', text: 'AelionBot export check', startUs: 0, durationUs: 6_000_000 },
        { op: 'add_clip', trackId: STANDARD_TRACK_IDS.audioVoice, assetId: sound.id, kind: 'audio', startUs: 0 },
      ],
    });
    const sourceClip = join(files, 'source.mp4');
    const rendered = await runExport({ projectId: source.id, format: 'mp4', outputPath: sourceClip });
    record(
      'render source clip',
      rendered.job.status === 'completed',
      `${rendered.job.status} ${rendered.ms} ms ${rendered.job.error ?? ''}`,
    );
    if (rendered.job.status !== 'completed') throw new Error('No source clip');

    // 2. A project made from that clip, with captions.
    const project = await studio.createProjectFromMedia({
      source: { kind: 'host', path: sourceClip },
      title: 'Export check',
    });
    await studio.editProject({
      projectId: project.id,
      operations: [
        { op: 'add_text', role: 'caption', text: 'First caption', startUs: 200_000, durationUs: 1_300_000 },
        { op: 'add_text', role: 'caption', text: 'Second caption', startUs: 2_000_000, durationUs: 1_500_000 },
        { op: 'add_text', role: 'caption', text: 'Third caption', startUs: 4_000_000, durationUs: 1_500_000 },
      ],
    });
    const detail = studio.getProject(project.id);
    record(
      'project from clip',
      detail.durationUs >= 5_900_000,
      `duration=${detail.durationUs} tracks=${detail.tracks.map((t) => t.clips.length).join('/')}`,
    );

    // 3. Exports, each re-probed.
    const video = async (
      name: string,
      request: Omit<VideoExportRequest, 'projectId' | 'outputPath'>,
      expect: { durationUs: number; width: number; height: number; codec: RegExp; fps?: number; audio?: RegExp },
    ) => {
      const outputPath = join(files, `${name}.${request.format}`);
      const { job, ms } = await runExport({ projectId: project.id, outputPath, ...request });
      if (job.status !== 'completed' || !job.outputPath) {
        record(name, false, `${job.status} ${job.error ?? ''}`);
        return;
      }
      const mime = job.outputPath.endsWith('.webm') ? 'video/webm' : 'video/mp4';
      const info = await probe(job.outputPath, mime);
      const checks = [
        near(info.durationUs, expect.durationUs, 120_000),
        info.width === expect.width && info.height === expect.height,
        expect.codec.test(info.codecs?.video ?? ''),
        info.hasAudio && (!expect.audio || expect.audio.test(info.codecs?.audio ?? '')),
        expect.fps === undefined || info.fps === expect.fps,
      ];
      record(
        name,
        checks.every(Boolean),
        `${ms} ms ${job.negotiatedCodec} ${(statSync(job.outputPath).size / 1024).toFixed(0)} KB ` +
          `dur=${info.durationUs} ${info.width}x${info.height} fps=${info.fps} v=${info.codecs?.video} a=${info.codecs?.audio}`,
      );
    };
    const full = { durationUs: detail.durationUs, width: 1280, height: 720 };
    await video('mp4-h264', { format: 'mp4', codec: 'h264' }, { ...full, codec: /^avc1/, fps: 30, audio: /^mp4a/ });
    if (state.codecs.hevc) {
      await video(
        'mp4-hevc',
        { format: 'mp4', codec: 'hevc', quality: 'high' },
        { ...full, codec: /^(hvc1|hev1)/, audio: /^mp4a/ },
      );
    } else record('mp4-hevc', true, 'skipped: no HEVC encoder on this machine');
    if (state.codecs.av1) {
      await video(
        'mp4-av1',
        { format: 'mp4', codec: 'av1', quality: 'draft', rangeStartUs: 0, rangeEndUs: 1_000_000 },
        {
          durationUs: 1_000_000,
          width: 1280,
          height: 720,
          codec: /^av01/,
        },
      );
    } else record('mp4-av1', true, 'skipped: no AV1 encoder on this machine');
    await video('webm-vp9', { format: 'webm' }, { ...full, codec: /^vp0?9/, audio: /^opus/ });
    await video(
      'mp4-range-2s',
      { format: 'mp4', rangeStartUs: 1_500_000, rangeEndUs: 3_500_000 },
      { durationUs: 2_000_000, width: 1280, height: 720, codec: /^avc1/ },
    );
    // The range's first frame is the timeline at 1.5 s, not at 0.
    const frameAt = async (path: string, seconds: number) => {
      const token = mediaTokens.registerFile(path, 'video/mp4');
      try {
        const info = await engine.analyzeMedia({
          url: token.url,
          mimeType: 'video/mp4',
          posterTimeSec: seconds,
          maxPosterWidth: 320,
        });
        return nativeImage.createFromDataURL(info.posterDataUrl ?? '').toBitmap();
      } finally {
        token.release();
      }
    };
    const difference = (a: Buffer, b: Buffer) => {
      let sum = 0;
      for (let i = 0; i < Math.min(a.length, b.length); i += 1) sum += Math.abs(a[i]! - b[i]!);
      return sum / Math.max(1, Math.min(a.length, b.length));
    };
    const rangeStart = await frameAt(join(files, 'mp4-range-2s.mp4'), 0.02);
    const toMatch = difference(rangeStart, await frameAt(join(files, 'mp4-h264.mp4'), 1.52));
    const toStart = difference(rangeStart, await frameAt(join(files, 'mp4-h264.mp4'), 0.02));
    record(
      'range starts at 1.5 s',
      toMatch < toStart / 3,
      `difference to 1.5 s ${toMatch.toFixed(2)}, to 0 s ${toStart.toFixed(2)}`,
    );
    await video('mp4-ntsc-29.97', { format: 'mp4', fps: 29.97 }, { ...full, codec: /^avc1/, fps: 29.97 });
    await video(
      'mp4-640w-bitrate',
      { format: 'mp4', width: 640, videoBitrateKbps: 800 },
      { ...full, width: 640, height: 360, codec: /^avc1/ },
    );

    // Stills, GIF, sound, subtitles.
    const magic = async (
      name: string,
      request: Omit<VideoExportRequest, 'projectId' | 'outputPath'>,
      test: (bytes: Buffer) => string | undefined,
    ) => {
      const { job, ms } = await runExport({
        projectId: project.id,
        outputPath: join(files, `${name}.${request.format === 'jpeg' ? 'jpg' : request.format}`),
        ...request,
      });
      if (job.status !== 'completed' || !job.outputPath) return record(name, false, `${job.status} ${job.error ?? ''}`);
      const problem = test(readFileSync(job.outputPath));
      record(name, !problem, `${ms} ms ${job.negotiatedCodec} ${statSync(job.outputPath).size} B ${problem ?? ''}`);
    };
    const imageSize = async (path: string, mime: string) => {
      const info = await probe(path, mime);
      return `${info.width}x${info.height}`;
    };
    let size = '';
    await magic('jpeg-still', { format: 'jpeg', timeUs: 1_000_000 }, (b) =>
      b[0] === 0xff && b[1] === 0xd8 ? undefined : 'not a JPEG',
    );
    size = await imageSize(join(files, 'jpeg-still.jpg'), 'image/jpeg');
    record('jpeg-still size', size === '1280x720', size);
    await magic('webp-still', { format: 'webp', timeUs: 2_000_000 }, (b) =>
      b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' ? undefined : 'not a WebP',
    );
    await magic('png-still', { format: 'png', timeUs: 3_000_000 }, (b) =>
      b.subarray(1, 4).toString() === 'PNG' ? undefined : 'not a PNG',
    );
    await magic('gif-range', { format: 'gif', rangeStartUs: 0, rangeEndUs: 1_000_000 }, (b) => {
      if (b.subarray(0, 6).toString() !== 'GIF89a') return 'not a GIF';
      const width = b.readUInt16LE(6);
      return width === 480 ? undefined : `width ${width}`;
    });
    const wavOut = await runExport({
      projectId: project.id,
      format: 'wav',
      rangeStartUs: 1_000_000,
      rangeEndUs: 2_500_000,
      outputPath: join(files, 'range.wav'),
    });
    if (wavOut.job.outputPath) {
      const bytes = readFileSync(wavOut.job.outputPath);
      const seconds = (bytes.length - 44) / (bytes.readUInt32LE(28) || 1);
      record('wav-range-1.5s', near(seconds, 1.5, 0.02), `${seconds.toFixed(3)} s`);
    } else record('wav-range-1.5s', false, `${wavOut.job.status} ${wavOut.job.error ?? ''}`);
    for (const format of ['srt', 'vtt'] as const) {
      const done = await runExport({
        projectId: project.id,
        format,
        outputPath: join(files, `captions.${format}`),
        rangeStartUs: 1_000_000,
      });
      const text =
        done.job.outputPath && existsSync(done.job.outputPath) ? readFileSync(done.job.outputPath, 'utf8') : '';
      const expected =
        format === 'srt'
          ? '00:00:00,000 --> 00:00:00,500\nFirst caption'
          : 'WEBVTT\n\n00:00:00.000 --> 00:00:00.500\nFirst caption';
      record(
        `${format} (range from 1 s)`,
        text.includes(expected) && text.includes('Third caption'),
        JSON.stringify(text.slice(0, 70)),
      );
    }

    // 4. Filmstrip and waveform of the clip.
    const clipAsset = detail.assets.find((asset) => asset.kind === 'video')!;
    let at = Date.now();
    const strip = await studio.assetFilmstrip({ projectId: project.id, assetId: clipAsset.id, count: 12, height: 48 });
    const firstMs = Date.now() - at;
    at = Date.now();
    await studio.assetFilmstrip({ projectId: project.id, assetId: clipAsset.id, count: 12, height: 48 });
    const cachedMs = Date.now() - at;
    at = Date.now();
    await studio.assetFilmstrip({ projectId: project.id, assetId: clipAsset.id, count: 24, height: 48 });
    const zoomMs = Date.now() - at;
    const distinct = new Set(strip.map((frame) => frame.dataUrl)).size;
    record(
      'filmstrip',
      strip.length === 12 && strip[0]!.height === 48 && strip[0]!.width === 85 && distinct > 6,
      `12 frames ${strip[0]?.width}x${strip[0]?.height}, ${distinct} distinct; first ${firstMs} ms, cached ${cachedMs} ms, 24 cells ${zoomMs} ms`,
    );
    at = Date.now();
    const wave = await studio.assetWaveform({ projectId: project.id, assetId: clipAsset.id });
    const waveMs = Date.now() - at;
    at = Date.now();
    const fine = await studio.assetWaveform({ projectId: project.id, assetId: clipAsset.id, pointsPerSecond: 400 });
    const fineMs = Date.now() - at;
    const loud = Math.max(...wave.peaks);
    const quietShare = wave.peaks.filter((peak) => peak < 0.2).length / wave.peaks.length;
    record(
      'waveform',
      wave.pointsPerSecond === 50 &&
        wave.peaks.length === Math.ceil((wave.durationUs / 1_000_000) * 50) &&
        loud > 0.4 &&
        quietShare > 0.3 &&
        fine.peaks.length === Math.ceil((wave.durationUs / 1_000_000) * 400),
      `${wave.peaks.length} pts @50/s max=${loud.toFixed(2)} quiet=${(quietShare * 100).toFixed(0)}% (${waveMs} ms); ${fine.peaks.length} pts @400/s (${fineMs} ms, cached)`,
    );

    // 5. The player iframe in a file:// page, like the built app.
    const host = join(out, 'player-host.html');
    writeFileSync(
      host,
      `<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe id="p" style="width:640px;height:360px;border:0" src="aelion-video://player/index.html?projectId=${encodeURIComponent(project.id)}"></iframe><script>window.got=[];addEventListener('message',e=>{if(e.origin==='aelion-video://player')window.got.push({at:performance.now(),...e.data})});window.send=c=>document.getElementById('p').contentWindow.postMessage({source:'aelion-video-host',...c},'aelion-video://player');</script>`,
    );
    const win = new BrowserWindow({
      show: false,
      width: 700,
      height: 420,
      paintWhenInitiallyHidden: true,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    await win.loadFile(host);
    type Message = {
      at: number;
      type: string;
      timeUs?: number;
      playing?: boolean;
      rate?: number;
      sound?: boolean;
      protocol?: number;
      frameRate?: { numerator: number };
    };
    const messages = async (): Promise<Message[]> =>
      (await win.webContents.executeJavaScript('window.got')) as Message[];
    const send = (command: Record<string, unknown>) =>
      win.webContents.executeJavaScript(`window.send(${JSON.stringify(command)})`);
    const wait = (ms: number) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
    const since = async (count: number) => (await messages()).slice(count);
    for (let tries = 0; tries < 100 && !(await messages()).some((m) => m.type === 'ready'); tries += 1) await wait(100);
    const ready = (await messages()).find((m) => m.type === 'ready');
    record(
      'player ready without hello',
      Boolean(ready && ready.protocol === 2 && ready.frameRate?.numerator === 30),
      JSON.stringify(ready ?? null).slice(0, 120),
    );

    let mark = (await messages()).length;
    await send({ type: 'seek', timeUs: 1_005_000 });
    await wait(400);
    const sought = (await since(mark)).filter((m) => m.type === 'timeupdate').at(-1);
    record('player seek snaps to frame', sought?.timeUs === 1_000_000, `timeUs=${sought?.timeUs}`);
    mark = (await messages()).length;
    await send({ type: 'step', frames: 3 });
    await wait(400);
    const stepped = (await since(mark)).filter((m) => m.type === 'timeupdate').at(-1);
    record('player step 3 frames', stepped?.timeUs === 1_100_000, `timeUs=${stepped?.timeUs}`);

    const speed = async (rate: number, from: number) => {
      await send({ type: 'pause' });
      await send({ type: 'seek', timeUs: from });
      await wait(300);
      const start = (await messages()).length;
      await send({ type: 'setRate', rate, play: true });
      await wait(1_200);
      const seen = await since(start);
      const updates = seen.filter((m) => m.type === 'timeupdate' && m.playing);
      const sound = seen.filter((m) => m.type === 'statechange' && m.playing).at(-1)?.sound;
      await send({ type: 'pause' });
      if (updates.length < 3) return { ok: false, detail: `${updates.length} updates` };
      const a = updates[1]!;
      const b = updates.at(-1)!;
      const measured = (b.timeUs! - a.timeUs!) / 1_000 / (b.at - a.at);
      const monotonic = updates
        .slice(1)
        .every((m, i) => Math.sign(m.timeUs! - updates[i]!.timeUs!) !== -Math.sign(rate));
      return {
        ok:
          monotonic &&
          Math.abs(measured - rate) <= Math.max(0.35 * Math.abs(rate), 0.3) &&
          sound === Math.abs(rate) <= 4,
        detail: `${updates.length} updates, measured ${measured.toFixed(2)}x, sound ${sound ? 'on' : 'off'}`,
      };
    };
    for (const [rate, from] of [
      [2, 500_000],
      [-1, 4_000_000],
      [-2, 4_500_000],
      [4, 0],
      [8, 0],
      [0.5, 1_000_000],
    ] as const) {
      const result = await speed(rate, from);
      record(`player ${rate}x`, result.ok, result.detail);
    }

    await send({ type: 'pause' });
    await send({ type: 'setLoop', loop: { startUs: 1_000_000, endUs: 1_600_000 } });
    for (const rate of [1, -1]) {
      await send({ type: 'seek', timeUs: 1_200_000 });
      await wait(300);
      mark = (await messages()).length;
      await send({ type: 'setRate', rate, play: true });
      await wait(2_000);
      const looped = (await since(mark)).filter((m) => m.type === 'timeupdate' && m.playing);
      await send({ type: 'pause' });
      const inside = looped.every((m) => m.timeUs! >= 1_000_000 - 1 && m.timeUs! <= 1_650_000);
      const wraps = looped
        .slice(1)
        .filter((m, i) => Math.sign(m.timeUs! - looped[i]!.timeUs!) === -Math.sign(rate)).length;
      record(
        `player loop at ${rate}x`,
        inside && wraps >= 2,
        `${looped.length} updates, ${wraps} wraps, range ${Math.min(...looped.map((m) => m.timeUs!))}–${Math.max(...looped.map((m) => m.timeUs!))}`,
      );
    }
    await send({ type: 'setLoop', loop: null });
    const errors = (await messages()).filter((m) => m.type === 'error');
    record('player reported no errors', errors.length === 0, JSON.stringify(errors).slice(0, 200));
    win.destroy();
  } catch (error) {
    record('run', false, error instanceof Error ? (error.stack ?? error.message) : String(error));
  } finally {
    clearTimeout(deadline);
    studio.dispose();
  }
  const failed = rows.filter((row) => !row.ok);
  console.log(`\n${rows.length - failed.length}/${rows.length} checks passed. Files in ${files}`);
  app.exit(failed.length ? 1 : 0);
}

if (process.versions.electron) {
  void runChecks(process.argv[2] ?? resolve('.local/video-export-check'));
} else {
  void buildAndLaunch();
}
