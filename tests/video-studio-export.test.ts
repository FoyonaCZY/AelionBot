import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VideoExportJob, VideoMediaProbe } from '../shared/types/video-studio-types';
import { Store } from '../electron/core/storage/store';
import { ArtifactService } from '../electron/core/attachments/artifacts';
import { Attachments } from '../electron/core/attachments/attachments';
import { commandResultFailed } from '../electron/core/agent/execution-ledger';
import { VIDEO_STUDIO_HANDLERS } from '../electron/core/agent/tools/handlers/video-studio';
import type { ToolContext } from '../electron/core/agent/tools/context';
import { VideoProjects } from '../electron/core/video/video-projects';
import { VideoMediaTokenRegistry } from '../electron/core/video/video-engine-protocol';
import { VideoStudioService } from '../electron/core/video/video-studio-service';
import type { VmController } from '../electron/core/vm/vm';
import type { VideoEngineBackend } from '../electron/windows/video-engine-window';
import { videoTrackFrameRate } from '../electron/windows/video-engine-entry';
import { tempDir, until } from './helpers';

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e0000001449444154789c6360c00f000000ffff030000050001a5c1d7e40000000049454e44ae426082',
  'hex',
);

/** An engine whose exports finish when the test says so, or fail with `exportError`. */
function makeEngine(options: { exportError?: string } = {}) {
  const gates: Array<() => void> = [];
  const engine: VideoEngineBackend = {
    isReady: () => true,
    capabilities: async () => ({
      supportedExportFormats: ['mp4', 'webm', 'wav', 'gif', 'png'],
      codecs: { h264: true, vp9: true, av1: false, hevc: false, aac: true, opus: true },
    }),
    analyzeMedia: async (payload): Promise<VideoMediaProbe> => ({
      mimeType: payload.mimeType ?? 'image/png',
      byteLength: payload.byteLength ?? SAMPLE_PNG.length,
      durationUs: 0,
      width: 4,
      height: 4,
      hasVideo: true,
      hasAudio: false,
    }),
    renderFrames: async () => ({ frames: [] }),
    exportProjectToFile: async (req) => {
      await new Promise<void>((resolve) => gates.push(resolve));
      if (options.exportError) throw new Error(options.exportError);
      mkdirSync(join(req.outputPath, '..'), { recursive: true });
      writeFileSync(req.outputPath, Buffer.from(`fake-${req.format}-output`));
      return {
        negotiatedFormat: req.format,
        negotiatedCodec: 'h264/aac',
        bytesWritten: 16,
        outputPath: req.outputPath,
      };
    },
    cancelExport: () => {},
    dispose: () => {},
  };
  /** Lets every export started so far finish. */
  const release = () => gates.splice(0).forEach((open) => open());
  return { engine, release, started: () => gates.length };
}

function setup(t: test.TestContext, engineOptions: { exportError?: string } = {}) {
  const dir = tempDir(t, 'video-export-');
  const store = new Store(join(dir, 'store'));
  t.after(() => store.close());
  const bot = store.createBot('Editor', 'owner');
  const vm = { state: { status: 'stopped', detail: '', imageVersion: '1' } } as unknown as VmController;
  const attachments = new Attachments(store, vm, new ArtifactService(store, vm));
  const { engine, release, started } = makeEngine(engineOptions);
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => join(dir, 'workspace') }),
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'images'),
  });
  const runId = 'run-export';
  store.data.runs.push({
    id: runId,
    botId: bot.id,
    status: 'running',
    startedAt: new Date().toISOString(),
    modelCalls: 0,
    toolCalls: 0,
  });
  const ctx = (args: Record<string, unknown>) =>
    ({
      bot,
      args,
      runId,
      workspace: dir,
      signal: new AbortController().signal,
      deps: { store, vm, attachments, videoStudio: studio, changed: () => {} },
    }) as unknown as ToolContext;
  const project = studio.createProject({ botId: bot.id, title: 'Cut' });
  const run = () => store.data.runs.find((item) => item.id === runId)!;
  return { dir, store, bot, studio, ctx, project, run, release, started };
}

type ExportResult = {
  job: VideoExportJob;
  attachmentId?: string;
  attachedToReply?: boolean;
  isError?: boolean;
  message?: string;
};

test('an export asked for the chat that outlasts the wait is attached once video_export_status sees it completed', async (t) => {
  const { studio, ctx, project, run, release, started, store } = setup(t);

  const exported = (await VIDEO_STUDIO_HANDLERS.video_export!(
    ctx({ projectId: project.id, attachToChat: true, wait: false }),
  )) as ExportResult;
  assert.ok(exported.job.status === 'queued' || exported.job.status === 'running');
  assert.equal(exported.attachmentId, undefined);
  assert.equal(commandResultFailed(exported), false);

  await until(() => started() > 0);
  const running = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: exported.job.id }))) as ExportResult;
  assert.equal(running.job.status, 'running');
  assert.equal(running.attachmentId, undefined, 'nothing to attach before the file exists');

  release();
  await until(() => studio.exportStatus(exported.job.id)?.status === 'completed');
  const done = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: exported.job.id }))) as ExportResult;
  assert.equal(done.job.status, 'completed');
  assert.ok(done.attachmentId);
  assert.equal(done.attachedToReply, true);
  assert.deepEqual(
    run().attachments?.map((file) => file.id),
    [done.attachmentId],
  );

  const again = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: exported.job.id }))) as ExportResult;
  assert.equal(again.attachmentId, undefined, 'delivered only once');
  assert.equal(run().attachments?.length, 1);
  assert.equal(store.data.attachments.filter((file) => file.id === done.attachmentId).length, 1);
});

test('an export that finishes within the wait is attached right away and not again by video_export_status', async (t) => {
  const { ctx, project, run, release, started } = setup(t);

  const pending = Promise.resolve(
    VIDEO_STUDIO_HANDLERS.video_export!(ctx({ projectId: project.id, attachToChat: true })),
  );
  await until(() => started() > 0);
  release();
  const exported = (await pending) as ExportResult;
  assert.equal(exported.job.status, 'completed');
  assert.ok(exported.attachmentId);
  assert.equal(exported.attachedToReply, true);

  const status = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: exported.job.id }))) as ExportResult;
  assert.equal(status.attachmentId, undefined);
  assert.equal(run().attachments?.length, 1);
});

test('an export without attachToChat is never attached', async (t) => {
  const { studio, ctx, project, run, release, started } = setup(t);

  const exported = (await VIDEO_STUDIO_HANDLERS.video_export!(
    ctx({ projectId: project.id, wait: false }),
  )) as ExportResult;
  await until(() => started() > 0);
  release();
  await until(() => studio.exportStatus(exported.job.id)?.status === 'completed');
  const status = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: exported.job.id }))) as ExportResult;
  assert.equal(status.attachmentId, undefined);
  assert.equal(run().attachments?.length ?? 0, 0);
});

test('a failed export is a failed tool result in video_export and video_export_status', async (t) => {
  const { studio, ctx, project, release, started } = setup(t, {
    exportError: 'Export preflight failed: No supported video encoder',
  });

  const pending = Promise.resolve(
    VIDEO_STUDIO_HANDLERS.video_export!(ctx({ projectId: project.id, attachToChat: true })),
  );
  await until(() => started() > 0);
  release();
  const exported = (await pending) as ExportResult;
  assert.equal(exported.job.status, 'failed');
  assert.equal(exported.isError, true);
  assert.equal(commandResultFailed(exported), true);
  assert.equal(exported.attachmentId, undefined);

  const status = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: exported.job.id }))) as ExportResult;
  assert.equal(status.job.status, 'failed');
  assert.equal(commandResultFailed(status), true);

  // A late failure seen through video_export_status is failed too.
  const late = (await VIDEO_STUDIO_HANDLERS.video_export!(
    ctx({ projectId: project.id, attachToChat: true, wait: false }),
  )) as ExportResult;
  assert.equal(commandResultFailed(late), false);
  await until(() => started() > 0);
  release();
  await until(() => studio.exportStatus(late.job.id)?.status === 'failed');
  const lateStatus = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: late.job.id }))) as ExportResult;
  assert.equal(commandResultFailed(lateStatus), true);
  assert.equal(lateStatus.attachmentId, undefined);
});

test('video_asset_import returns the asset ID at the top level too', async (t) => {
  const { dir, ctx, project } = setup(t);
  const image = join(dir, 'frame 一.png');
  writeFileSync(image, SAMPLE_PNG);

  const result = (await VIDEO_STUDIO_HANDLERS.video_asset_import!(
    ctx({ projectId: project.id, path: image, name: 'mwe-001' }),
  )) as { assetId: string; asset: { id: string; kind: string } };
  assert.ok(result.assetId);
  assert.equal(result.assetId, result.asset.id);
  assert.equal(result.asset.kind, 'image');
});

/** Presentation times of `count` frames at `fps`, rounded to whole microseconds like a demuxer reports them. */
function frames(count: number, fps: number, order: 'decode' | 'presentation' = 'presentation') {
  const samples = Array.from({ length: count }, (_, index) => ({
    presentationTimestampUs: Math.round((index * 1_000_000) / fps),
    durationUs: Math.round(1_000_000 / fps),
  }));
  if (order === 'decode') {
    // B-frames: each pair after the first frame arrives out of presentation order.
    for (let index = 1; index + 1 < samples.length; index += 2) {
      [samples[index], samples[index + 1]] = [samples[index + 1]!, samples[index]!];
    }
  }
  return samples;
}

test('the probed frame rate comes from the video frames themselves and snaps to standard rates', () => {
  // 10 s of 30 fps picture; a longer audio track in the same file used to pull this down to 27.257.
  assert.equal(videoTrackFrameRate(frames(300, 30)), 30);
  assert.equal(videoTrackFrameRate(frames(300, 30, 'decode')), 30);
  assert.equal(videoTrackFrameRate(frames(240, 24_000 / 1_001)), 23.976);
  assert.equal(videoTrackFrameRate(frames(240, 24)), 24);
  assert.equal(videoTrackFrameRate(frames(250, 25)), 25);
  assert.equal(videoTrackFrameRate(frames(300, 30_000 / 1_001)), 29.97);
  assert.equal(videoTrackFrameRate(frames(500, 50)), 50);
  assert.equal(videoTrackFrameRate(frames(600, 60_000 / 1_001)), 59.94);
  assert.equal(videoTrackFrameRate(frames(600, 60)), 60);
  // Within 0.1% of 30 is 30; further off stays as measured.
  assert.equal(videoTrackFrameRate(frames(300, 30.02)), 30);
  assert.equal(videoTrackFrameRate(frames(300, 27.5)), 27.5);
  assert.equal(videoTrackFrameRate([{ presentationTimestampUs: 0, durationUs: 500_000 }]), 2);
  assert.equal(videoTrackFrameRate([{ presentationTimestampUs: 0, durationUs: 0 }]), undefined);
  assert.equal(videoTrackFrameRate([]), undefined);
  assert.equal(videoTrackFrameRate(undefined), undefined);
});
