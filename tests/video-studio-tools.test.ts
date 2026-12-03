import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../shared/errors';
import { soundOfPicture } from '../shared/preview/video-clip-sound';
import type { VideoEditRequest, VideoMediaProbe, VideoProjectDetail } from '../shared/types/video-studio-types';
import type { WireMessage } from '../shared/types/core';
import type { Completion, ModelClient, ToolDefinition } from '../electron/core/model/model';
import { Store } from '../electron/core/storage/store';
import { Harness } from '../electron/core/agent/harness';
import { CORE_ACTIVE_TOOLS, selectModelTools, VIDEO_STUDIO_TOOLS } from '../electron/core/agent/tool-loading';
import { TOOLS } from '../electron/core/agent/tools';
import { VIDEO_STUDIO_TOOLS as VIDEO_STUDIO_DEFINITIONS } from '../electron/core/agent/tools/definitions/video-studio';
import { VIDEO_STUDIO_HANDLERS } from '../electron/core/agent/tools/handlers/video-studio';
import { wavFile } from '../electron/core/speech/speech-audio';
import { VIDEO_EFFECTS, VIDEO_TRANSITIONS } from '../shared/video/video-effects-catalog';
import type { ToolContext } from '../electron/core/agent/tools/context';
import type { Interactions } from '../electron/core/agent/interactions';
import { AgentPreviews } from '../electron/core/preview/agent-previews';
import { ArtifactService } from '../electron/core/attachments/artifacts';
import { Attachments } from '../electron/core/attachments/attachments';
import { VideoProjects } from '../electron/core/video/video-projects';
import { VideoMediaTokenRegistry } from '../electron/core/video/video-engine-protocol';
import { VideoStudioService } from '../electron/core/video/video-studio-service';
import type { VideoEngineBackend } from '../electron/windows/video-engine-window';
import type { VmController } from '../electron/core/vm/vm';
import { answer, tempDir, until } from './helpers';

const SAMPLE_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000004000000040806000000a9f19e7e0000001449444154789c6360c00f000000ffff030000050001a5c1d7e40000000049454e44ae426082',
  'hex',
);

function makeFakeVm(): VmController {
  return {
    state: { status: 'stopped', detail: '', imageVersion: '1' },
    execute: async () => ({ stdout: '', stderr: '', exitCode: 1, durationMs: 0 }),
  } as unknown as VmController;
}

function makeFakeEngine(
  opts: { analyzeDelayMs?: number; probe?: Partial<VideoMediaProbe> } = {},
): VideoEngineBackend & {
  analyzeCalls: number;
  renderCalls: number;
  exportCalls: number;
  cancelledJobs: string[];
  /** The poster format each analyzeMedia call asked for (undefined: the engine's WebP). */
  posterTypes: (string | undefined)[];
} {
  let analyzeCalls = 0;
  let renderCalls = 0;
  let exportCalls = 0;
  const cancelledJobs: string[] = [];
  const posterTypes: (string | undefined)[] = [];

  return {
    get analyzeCalls() {
      return analyzeCalls;
    },
    get renderCalls() {
      return renderCalls;
    },
    get exportCalls() {
      return exportCalls;
    },
    cancelledJobs,
    posterTypes,
    isReady: () => true,
    capabilities: async () => ({
      supportedExportFormats: ['mp4', 'webm', 'wav', 'gif', 'png'],
      codecs: { h264: true, vp9: true, av1: false, hevc: false, aac: true, opus: true },
    }),
    analyzeMedia: async (payload): Promise<VideoMediaProbe> => {
      analyzeCalls += 1;
      posterTypes.push(payload.posterType);
      if (opts.analyzeDelayMs) await new Promise((r) => setTimeout(r, opts.analyzeDelayMs));
      return {
        mimeType: payload.mimeType ?? 'video/mp4',
        byteLength: payload.byteLength ?? 1024,
        durationUs: 5_000_000,
        width: 1920,
        height: 1080,
        fps: 30,
        hasVideo: true,
        hasAudio: true,
        sampleRate: 48_000,
        channels: 2,
        posterDataUrl: `data:image/png;base64,${SAMPLE_PNG.toString('base64')}`,
        waveform: [0.2, 0.8, 0.5, 0.9],
        silences: [{ startUs: 1_500_000, endUs: 2_800_000, durationUs: 1_300_000, peakDb: -54 }],
        beats: [
          { timeUs: 0, strength: 0.9 },
          { timeUs: 2_000_000, strength: 0.95 },
        ],
        ...opts.probe,
      };
    },
    renderFrames: async (payload) => {
      renderCalls += 1;
      const frames = payload.timestampsUs.map((timeUs) => ({
        timeUs,
        dataUrl: `data:image/png;base64,${SAMPLE_PNG.toString('base64')}`,
        width: 320,
        height: 180,
      }));
      return payload.contactSheet
        ? { frames, contactSheetPng: new Uint8Array(SAMPLE_PNG), contactSheetWidth: 640, contactSheetHeight: 360 }
        : { frames };
    },
    exportProjectToFile: async (req) => {
      exportCalls += 1;
      req.onProgress?.({ jobId: req.jobId, progress: 0.5, stage: 'encoding' });
      mkdirSync(join(req.outputPath, '..'), { recursive: true });
      writeFileSync(req.outputPath, Buffer.from(`fake-${req.format}-output`));
      req.onProgress?.({ jobId: req.jobId, progress: 1, stage: 'completed' });
      return {
        negotiatedFormat: req.format,
        negotiatedCodec: req.format === 'mp4' ? 'h264/aac' : req.format,
        bytesWritten: 20,
        outputPath: req.outputPath,
      };
    },
    cancelExport: (jobId) => {
      cancelledJobs.push(jobId);
    },
    dispose: () => {},
  };
}

test('tool-loading keeps video_project_create core and defers the remaining 6 video_* tools until activated or project exists', () => {
  assert.ok(CORE_ACTIVE_TOOLS.has('video_project_create'));
  for (const deferred of VIDEO_STUDIO_TOOLS) {
    assert.ok(!CORE_ACTIVE_TOOLS.has(deferred), `${deferred} should be deferred initially`);
  }

  const baseOpts = {
    contextTokens: 64_000,
    privateSession: false,
    groupOrigin: false,
    planning: false,
    designBound: false,
    scheduledRun: false,
    hasInitialWork: false,
  };

  const turn1 = selectModelTools(TOOLS, { ...baseOpts, hasVideoProjects: false }).map((t) => t.function.name);
  assert.ok(turn1.includes('video_project_create'));
  assert.ok(!turn1.includes('video_edit'));

  const withProjects = selectModelTools(TOOLS, { ...baseOpts, hasVideoProjects: true }).map((t) => t.function.name);
  for (const name of VIDEO_STUDIO_TOOLS) {
    assert.ok(withProjects.includes(name), `${name} should auto-activate when bot has video projects`);
  }
});

test('Harness executes all 7 Video Studio tools, injects video_preview_frame visual observation, and gates headless mode', async (t) => {
  const dir = tempDir(t, 'aelion-vid-harness-');
  const workspace = join(dir, 'workspace');
  const imageDir = join(dir, 'screenshots');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(imageDir, { recursive: true });

  const clipPath = join(workspace, 'demo.mp4');
  writeFileSync(clipPath, Buffer.from('sample-mp4-data'));

  const store = new Store(dir);
  t.after(() => store.close());
  store.data.model.model = 'fixture';
  store.data.model.contextTokens = 64_000;
  const bot = store.createBot('VideoBot', 'video creator');
  const vm = makeFakeVm();
  const artifacts = new ArtifactService(store, vm);
  const attachments = new Attachments(store, vm, artifacts);
  const previews = new AgentPreviews(store, artifacts, attachments, () => {});
  const engine = makeFakeEngine();
  const mediaTokens = new VideoMediaTokenRegistry();
  const projects = new VideoProjects({ workspaceRoot: () => workspace });
  const studio = new VideoStudioService({
    dataDir: dir,
    projects,
    engine,
    mediaTokens,
    imageDir,
    importAttachmentForBot: (botId, name, bytes, src) => attachments.importForBot(botId, name, bytes, src),
  });
  previews.setVideoProjectResolver((id) => {
    try {
      const p = studio.getProject(id);
      return { id: p.id, title: p.title };
    } catch {
      return undefined;
    }
  });

  let turn = 0;
  let createdProjectId = '';
  let latestRevision = '';
  let importedAssetId = '';
  let exportJobId = '';
  const offeredByTurn: string[][] = [];
  let sawVisualObservation = false;
  let sawVideoStudioPrompt = false;

  const model = {
    complete: async (messages: WireMessage[], tools: ToolDefinition[]): Promise<Completion> => {
      turn += 1;
      offeredByTurn.push(tools.map((tool) => tool.function.name));
      if (turn === 1) {
        const sys = messages.find((m) => m.role === 'system')?.content || '';
        sawVideoStudioPrompt = sys.includes('Video Studio makes and edits videos');
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'video_project_create',
                arguments: JSON.stringify({ title: 'Demo Cut', aspect: '16:9' }),
              },
            },
          ],
        };
      }
      const lastToolMsg = [...messages].reverse().find((m) => m.role === 'tool');
      const rawEnvelope = lastToolMsg?.content ? JSON.parse(lastToolMsg.content) : {};
      const parsedTool = rawEnvelope?.result ?? rawEnvelope;

      if (turn === 2) {
        createdProjectId = parsedTool.projectId;
        latestRevision = parsedTool.revision;
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'video_asset_import',
                arguments: JSON.stringify({ projectId: createdProjectId, sourceKind: 'host', path: clipPath }),
              },
            },
          ],
        };
      }
      if (turn === 3) {
        importedAssetId = parsedTool.asset.id;
        latestRevision = parsedTool.revision;
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'video_edit',
                arguments: JSON.stringify({
                  projectId: createdProjectId,
                  expectedRevision: latestRevision,
                  operations: [
                    { op: 'add_clip', clipId: 'c1', assetId: importedAssetId, startUs: 0, durationUs: 3_000_000 },
                    { op: 'add_text', text: 'Hello Video Studio', startUs: 0, durationUs: 2_000_000 },
                  ],
                }),
              },
            },
          ],
        };
      }
      if (turn === 4) {
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'video_project_inspect',
                arguments: JSON.stringify({ projectId: createdProjectId }),
              },
            },
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'video_preview_frame',
                arguments: JSON.stringify({ projectId: createdProjectId, timestampsSec: [0.5, 1.5] }),
              },
            },
          ],
        };
      }
      if (turn === 5) {
        sawVisualObservation = messages.some(
          (m) => m.role === 'user' && Array.isArray(m.images) && m.images.length === 1 && m.images[0]!.width === 640,
        );
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'video_export',
                arguments: JSON.stringify({
                  projectId: createdProjectId,
                  format: 'mp4',
                  quality: 'standard',
                  attachToChat: true,
                }),
              },
            },
          ],
        };
      }
      if (turn === 6) {
        exportJobId = parsedTool.job.id;
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: { name: 'video_export_status', arguments: JSON.stringify({ jobId: exportJobId }) },
            },
            {
              id: randomUUID(),
              type: 'function',
              function: {
                name: 'preview_mark',
                arguments: JSON.stringify({
                  videoProjectId: createdProjectId,
                  marks: [{ note: 'Check title at 1.5s', box: [0.1, 0.1, 0.5, 0.2], timestampSec: 1.5 }],
                }),
              },
            },
          ],
        };
      }
      return answer('Video assembled, visually checked, exported, and opened for review.');
    },
  } as unknown as ModelClient;

  const harness = new Harness(
    store,
    vm,
    model,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    attachments,
  );
  harness.setVideoStudio(studio);
  harness.setPreviewGateway(previews);

  await harness.run(bot.id, 'Create and export a demo video');

  assert.equal(sawVideoStudioPrompt, true);
  assert.ok(offeredByTurn[0]!.includes('video_project_create'));
  assert.ok(!offeredByTurn[0]!.includes('video_edit'), 'deferred video_* tools start inactive before first project');
  assert.ok(
    offeredByTurn[1]!.includes('video_edit'),
    'video_project_create auto-activates all video_* tools for turn 2',
  );
  assert.equal(sawVisualObservation, true, 'video_preview_frame contact sheet is injected as visual observation');

  // Verify contact sheet PNG was persisted in screenshots/video-frames/
  const previewReq = previews.snapshot()[0];
  assert.ok(previewReq);
  assert.equal(previewReq.videoProjectId, createdProjectId);
  assert.equal(previewReq.marks?.[0]?.timestampSec, 1.5);

  previews.acknowledge(previewReq.id);
  const hist = previews.history();
  assert.equal(hist.at(-1)?.videoProjectId, createdProjectId);

  // Verify headless mode hides all 7 video_* tools and omits VIDEO_STUDIO prompt
  let headlessTools: string[] = [];
  let headlessSystem = '';
  const headlessModel = {
    complete: async (messages: WireMessage[], tools: ToolDefinition[]): Promise<Completion> => {
      headlessTools = tools.map((item) => item.function.name);
      headlessSystem = messages.find((m) => m.role === 'system')?.content || '';
      return answer('headless ok');
    },
  } as unknown as ModelClient;
  const headlessHarness = new Harness(store, vm, headlessModel, () => {});
  headlessHarness.setVideoStudio(studio);
  headlessHarness.setHeadless(true);
  await headlessHarness.run(bot.id, 'headless check');
  assert.ok(!headlessTools.includes('video_project_create'));
  assert.ok(!headlessTools.includes('video_edit'));
  assert.ok(!headlessSystem.includes('Video Studio is available'));
});

test('AgentPreviews supports video/audio file extensions and VideoStudioService handles poster LRU cache and quickEdit', async (t) => {
  const dir = tempDir(t, 'aelion-vid-svc-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const videoFile = join(workspace, 'clip.mp4');
  writeFileSync(videoFile, Buffer.from('mp4-video-content-bytes'));

  const store = new Store(dir);
  t.after(() => store.close());
  const bot = store.createBot('MediaBot', 'helper');
  const vm = makeFakeVm();
  const artifacts = new ArtifactService(store, vm);
  const attachments = new Attachments(store, vm, artifacts);
  const previews = new AgentPreviews(store, artifacts, attachments, () => {});

  const att = attachments.importForBot(bot.id, 'review.mp4', Buffer.from('fake-mp4'));
  const run = {
    id: randomUUID(),
    botId: bot.id,
    status: 'running' as const,
    startedAt: new Date().toISOString(),
    modelCalls: 0,
    toolCalls: 0,
  };
  store.data.runs.push(run);

  const queued = await previews.open(
    bot.id,
    run.id,
    {
      attachmentId: att.id,
      marks: [{ note: 'Trim pause here', box: [0.2, 0.2, 0.3, 0.3], timestampSec: 4.2 }],
    },
    new AbortController().signal,
  );
  assert.equal(queued.queued, true);
  assert.equal(queued.marks, 1);
  assert.equal(previews.snapshot()[0]?.marks?.[0]?.timestampSec, 4.2);

  // VideoStudioService poster LRU cache + quickEdit flows
  const engine = makeFakeEngine();
  const projects = new VideoProjects({ workspaceRoot: () => workspace });
  const studio = new VideoStudioService({
    dataDir: dir,
    projects,
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });

  // 1. mediaPoster hits engine once, then serves from disk/memory cache
  const poster1 = await studio.mediaPoster({ source: { kind: 'host', path: videoFile } });
  const poster2 = await studio.mediaPoster({ source: { kind: 'host', path: videoFile } });
  assert.ok(poster1?.posterDataUrl.startsWith('data:image/png;base64,'));
  assert.equal(poster2?.posterDataUrl, poster1?.posterDataUrl);
  assert.equal(engine.analyzeCalls, 1, 'second mediaPoster call hits cache');
  assert.deepEqual(
    engine.posterTypes,
    [undefined],
    'posters for showing are left to the engine, which makes small WebP',
  );
  assert.ok(studio.getCachedMediaMetaForFile(videoFile)?.durationSec === 5);

  // 2. quickEdit promote_to_project
  const promoted = await studio.quickEdit({
    source: { kind: 'host', path: videoFile },
    edit: { action: 'promote_to_project', title: 'Promoted Clip', botId: bot.id },
  });
  assert.equal(promoted.action, 'promote_to_project');
  assert.equal(promoted.project?.title, 'Promoted Clip');
  assert.ok((promoted.project?.clipCount ?? 0) >= 1);

  // 3. quickEdit capture_frame
  const frameOut = join(workspace, 'captured.png');
  const captured = await studio.quickEdit({
    source: { kind: 'host', path: videoFile },
    edit: { action: 'capture_frame', timeSec: 1.2, outputPath: frameOut },
  });
  assert.equal(captured.outputPath, frameOut);
  assert.ok(existsSync(frameOut));
  assert.equal(engine.posterTypes.at(-1), 'png', 'a frame saved as a file is a lossless PNG');

  // 4. quickEdit trim & remove_silence
  const trimOut = join(workspace, 'trimmed.mp4');
  const trimmed = await studio.quickEdit({
    source: { kind: 'host', path: videoFile },
    edit: { action: 'trim', startSec: 1, endSec: 3.5, outputPath: trimOut },
  });
  assert.equal(trimmed.outputPath, trimOut);
  assert.ok(existsSync(trimOut));

  const silOut = join(workspace, 'no-silence.mp4');
  const cleaned = await studio.quickEdit({
    source: { kind: 'host', path: videoFile },
    edit: { action: 'remove_silence', outputPath: silOut },
  });
  assert.equal(cleaned.outputPath, silOut);
  assert.ok(existsSync(silOut));
  assert.ok((cleaned.removedSec ?? 0) > 0);
});

test('Video Studio tools enforce cross-bot isolation, host permission checks, and Windows-safe poster cache filenames', async (t) => {
  const dir = tempDir(t, 'aelion-vid-sec-tools-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const hostVideo = join(workspace, 'host-clip.mp4');
  writeFileSync(hostVideo, Buffer.from('host-clip-bytes'));

  const store = new Store(dir);
  t.after(() => store.close());
  const botA = store.createBot('BotA', 'owner');
  const botB = store.createBot('BotB', 'other');
  const vm = makeFakeVm();
  const artifacts = new ArtifactService(store, vm);
  const attachments = new Attachments(store, vm, artifacts);
  const previews = new AgentPreviews(store, artifacts, attachments, () => {});
  const engine = makeFakeEngine();
  const projects = new VideoProjects({
    workspaceRoot: () => workspace,
    readAttachment: (id) => {
      const meta = store.data.attachments.find((item) => item.id === id);
      const bytes = attachments.bytes(id);
      return { bytes, name: meta?.name ?? 'clip.mp4', mime: meta?.mime ?? 'video/mp4' };
    },
  });
  const studio = new VideoStudioService({
    dataDir: dir,
    projects,
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
    readWorkspaceFile: async (_botId, relPath) => ({
      bytes: Buffer.from(`ws-bytes-${relPath}`),
      name: relPath.split('/').at(-1) || 'clip.mp4',
    }),
  });
  previews.setVideoProjectResolver((id) => {
    try {
      const p = studio.getProject(id);
      return { id: p.id, title: p.title, botId: p.botId };
    } catch {
      return undefined;
    }
  });

  const projA = studio.createProject({ botId: botA.id, title: 'Bot A Secret Cut' });
  const projB = studio.createProject({ botId: botB.id, title: 'Bot B Cut' });
  const attA = attachments.importForBot(botA.id, 'secret-a.mp4', Buffer.from('secret-a-bytes'));
  const exportJobA = studio.startExport({ projectId: projA.id, format: 'mp4', quality: 'standard' });
  await studio.waitForExport(exportJobA.id);
  store.data.runs.push({
    id: 'run-sec-b',
    botId: botB.id,
    status: 'running',
    startedAt: new Date().toISOString(),
    modelCalls: 0,
    toolCalls: 0,
  });

  const permissionCalls: Array<{ operation: string; path?: string; tool?: string }> = [];
  let allowPermission = true;
  const fakeInteractions = {
    permission: async (_botId: string, _runId: string, req: { operation: string; path?: string; tool?: string }) => {
      permissionCalls.push({ operation: req.operation, path: req.path, tool: req.tool });
      if (!allowPermission) {
        throw new AppError('permission.denied', '用户拒绝了文件访问权限');
      }
    },
  } as unknown as Interactions;

  const makeCtx = (bot: typeof botA, args: Record<string, unknown>): ToolContext =>
    ({
      bot,
      args,
      runId: 'run-sec',
      workspace,
      signal: new AbortController().signal,
      deps: {
        store,
        vm,
        attachments,
        videoStudio: studio,
        interactions: fakeInteractions,
        changed: () => {},
      },
    }) as unknown as ToolContext;

  // 1. Cross-bot isolation on project tools & attachment import & preview resolver
  assert.throws(
    () => VIDEO_STUDIO_HANDLERS.video_project_inspect!(makeCtx(botB, { projectId: projA.id })),
    (err: unknown) => err instanceof AppError && err.code === 'video.project_not_found',
  );
  await assert.rejects(
    () =>
      Promise.resolve(
        VIDEO_STUDIO_HANDLERS.video_edit!(
          makeCtx(botB, {
            projectId: projA.id,
            operations: [{ op: 'add_text', text: 'hijack', startUs: 0, durationUs: 1_000_000 }],
          }),
        ),
      ),
    (err: unknown) => err instanceof AppError && err.code === 'video.project_not_found',
  );
  await assert.rejects(
    () => Promise.resolve(VIDEO_STUDIO_HANDLERS.video_preview_frame!(makeCtx(botB, { projectId: projA.id }))),
    (err: unknown) => err instanceof AppError && err.code === 'video.project_not_found',
  );
  await assert.rejects(
    () => Promise.resolve(VIDEO_STUDIO_HANDLERS.video_export!(makeCtx(botB, { projectId: projA.id, format: 'mp4' }))),
    (err: unknown) => err instanceof AppError && err.code === 'video.project_not_found',
  );
  await assert.rejects(
    async () => VIDEO_STUDIO_HANDLERS.video_export_status!(makeCtx(botB, { jobId: exportJobA.id })),
    (err: unknown) => err instanceof AppError && err.code === 'video.project_not_found',
  );
  await assert.rejects(
    () =>
      Promise.resolve(
        VIDEO_STUDIO_HANDLERS.video_asset_import!(
          makeCtx(botB, { projectId: projB.id, sourceKind: 'attachment', attachmentId: attA.id }),
        ),
      ),
    (err: unknown) => err instanceof AppError && err.code === 'video.asset_not_found',
  );
  await assert.rejects(
    () => previews.open(botB.id, 'run-sec-b', { videoProjectId: projA.id }, new AbortController().signal),
    (err: unknown) => err instanceof AppError && err.code === 'video.project_not_found',
  );

  // 2. Host permission checks for video_asset_import (read_file) and video_export outputPath (write_file)
  const customOut = join(workspace, 'exported-perm.mp4');
  allowPermission = false;
  await assert.rejects(
    () =>
      Promise.resolve(
        VIDEO_STUDIO_HANDLERS.video_asset_import!(
          makeCtx(botA, { projectId: projA.id, sourceKind: 'host', path: hostVideo }),
        ),
      ),
    (err: unknown) => err instanceof AppError && err.code === 'permission.denied',
  );
  await assert.rejects(
    () =>
      Promise.resolve(
        VIDEO_STUDIO_HANDLERS.video_export!(
          makeCtx(botA, { projectId: projA.id, format: 'mp4', outputPath: customOut }),
        ),
      ),
    (err: unknown) => err instanceof AppError && err.code === 'permission.denied',
  );
  assert.equal(existsSync(customOut), false, 'denied video_export must not write output file');
  assert.deepEqual(
    permissionCalls.map((c) => c.operation),
    ['read_file', 'write_file'],
  );

  allowPermission = true;
  const imported = (await VIDEO_STUDIO_HANDLERS.video_asset_import!(
    makeCtx(botA, { projectId: projA.id, sourceKind: 'host', path: hostVideo }),
  )) as { asset: { id: string } };
  assert.ok(imported.asset.id);
  const exported = (await VIDEO_STUDIO_HANDLERS.video_export!(
    makeCtx(botA, { projectId: projA.id, format: 'mp4', outputPath: customOut }),
  )) as { job: { status: string; outputPath?: string } };
  assert.equal(exported.job.status, 'completed');
  assert.equal(existsSync(customOut), true);

  // 3. Windows-safe poster cache filenames for workspace media sources (no colon in filename)
  const wsPoster = await studio.mediaPoster({
    source: { kind: 'workspace', botId: botA.id, path: 'clips/sample.mp4' },
  });
  assert.ok(wsPoster?.posterDataUrl.startsWith('data:image/png;base64,'));
  const cacheFiles = readdirSync(join(dir, 'video-posters'));
  assert.ok(cacheFiles.length >= 1);
  for (const file of cacheFiles) {
    assert.ok(!file.includes(':'), `poster cache filename must not contain colon: ${file}`);
  }
});

test('video_project_create starts from an existing video with a canvas that keeps its size and frame rate', async (t) => {
  const dir = tempDir(t, 'aelion-vid-from-source-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const hostVideo = join(workspace, 'phone-clip.mp4');
  writeFileSync(hostVideo, Buffer.from('phone-clip-bytes'));

  const store = new Store(dir);
  t.after(() => store.close());
  const bot = store.createBot('Editor', 'owner');
  const vm = makeFakeVm();
  const attachments = new Attachments(store, vm, new ArtifactService(store, vm));
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine: makeFakeEngine({ probe: { width: 1080, height: 1920, fps: 29.97 } }),
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });
  const permissions: string[] = [];
  const activated: string[] = [];
  const ctx = (args: Record<string, unknown>) =>
    ({
      bot,
      args,
      runId: 'run-from-source',
      workspace,
      signal: new AbortController().signal,
      deps: {
        store,
        vm,
        attachments,
        videoStudio: studio,
        interactions: {
          permission: async (_botId: string, _runId: string, req: { tool?: string }) => {
            permissions.push(req.tool ?? '');
          },
        } as unknown as Interactions,
        activateTools: (_runId: string, names: ReadonlySet<string>) => {
          activated.push(...names);
          return [...names];
        },
        changed: () => {},
      },
    }) as unknown as ToolContext;

  const result = (await VIDEO_STUDIO_HANDLERS.video_project_create!(ctx({ path: hostVideo }))) as {
    projectId: string;
    aspect: string;
    width: number;
    height: number;
    fps: number;
    title: string;
    tracks: Array<{ id: string; clips: Array<{ kind: string; durationUs: number }> }>;
  };
  assert.deepEqual(permissions, ['video_project_create'], 'reading a host file asks first');
  assert.equal(result.title, 'phone-clip');
  assert.deepEqual([result.aspect, result.width, result.height], ['9:16', 1080, 1920]);
  assert.ok(Math.abs(result.fps - 29.97) < 0.01);
  const clipsOn = (id: string) => result.tracks.find((track) => track.id === id)?.clips ?? [];
  assert.equal(clipsOn('video-main').length, 1);
  assert.equal(clipsOn('audio-voice').length, 1);
  assert.equal(clipsOn('video-main')[0]!.durationUs, 5_000_000);
  assert.ok(activated.includes('video_edit'), 'the editing tools turn on');

  // Explicit canvas arguments win over the source.
  const square = (await VIDEO_STUDIO_HANDLERS.video_project_create!(ctx({ path: hostVideo, aspect: '1:1' }))) as {
    aspect: string;
    width: number;
    height: number;
  };
  assert.equal(square.aspect, '1:1');

  // A project that cannot import its source is not left behind.
  const before = studio.listProjects({ botId: bot.id }).length;
  await assert.rejects(() =>
    Promise.resolve(VIDEO_STUDIO_HANDLERS.video_project_create!(ctx({ path: join(workspace, 'missing.mp4') }))),
  );
  assert.equal(studio.listProjects({ botId: bot.id }).length, before);

  // Quick trims from the preview keep the portrait canvas too.
  const promoted = await studio.quickEdit({
    source: { kind: 'host', path: hostVideo },
    edit: { action: 'promote_to_project', botId: bot.id },
  });
  assert.deepEqual([promoted.project?.width, promoted.project?.height], [1080, 1920]);
});

test('silence removal cuts picture and sound together, and export mastering turns on and off', async (t) => {
  const dir = tempDir(t, 'aelion-vid-silence-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const video = join(workspace, 'talk.mp4');
  writeFileSync(video, Buffer.from('talk-bytes'));
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine: makeFakeEngine(),
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });
  const project = await studio.createProjectFromMedia({ source: { kind: 'host', path: video } });
  const clipsOn = (detail: typeof project, id: string) =>
    detail.tracks.find((track) => track.id === id)?.clips.map((clip) => [clip.startUs, clip.durationUs]) ?? [];
  const picture = project.tracks.find((track) => track.id === 'video-main')!.clips[0]!;

  const cut = await studio.editProject({
    projectId: project.id,
    operations: [{ op: 'remove_silence', clipId: picture.id }],
  });
  const pictureClips = clipsOn(cut.project, 'video-main');
  assert.equal(pictureClips.length, 2, 'the silent stretch is cut out of the picture');
  assert.deepEqual(clipsOn(cut.project, 'audio-voice'), pictureClips, 'and out of its sound, at the same places');

  const mastering = (detail: typeof project) =>
    (Object.values(
      (detail.projectJson as { sequences: Record<string, { extensions?: Record<string, unknown> }> }).sequences,
    )[0]!.extensions ?? {})['aelion.audio.mastering'] as Record<string, unknown> | undefined;
  const on = await studio.editProject({
    projectId: project.id,
    operations: [
      { op: 'auto_duck', programTrackIds: ['audio-bgm'], sidechainTrackIds: ['audio-voice'] },
      { op: 'normalize_loudness', targetLufs: -14 },
    ],
  });
  assert.equal((mastering(on.project)!.ducking as unknown[]).length, 1);
  assert.equal(mastering(on.project)?.targetLufs, -14);
  const duckingOff = await studio.editProject({
    projectId: project.id,
    operations: [{ op: 'auto_duck', remove: true }],
  });
  assert.equal(mastering(duckingOff.project)?.ducking, undefined);
  assert.equal(mastering(duckingOff.project)?.targetLufs, -14, 'loudness stays on');
  const off = await studio.editProject({
    projectId: project.id,
    operations: [{ op: 'normalize_loudness', remove: true }],
  });
  assert.equal(mastering(off.project), undefined, 'nothing left, so the setting is gone');
});

test('a video clip passes its volume, fades and speed to its sound, and one without sound says so', async (t) => {
  const dir = tempDir(t, 'aelion-vid-sound-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const video = join(workspace, 'stream.mp4');
  writeFileSync(video, Buffer.from('stream-bytes'));
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine: makeFakeEngine(),
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });
  const project = await studio.createProjectFromMedia({ source: { kind: 'host', path: video } });
  const clipOn = (detail: typeof project, id: string) => detail.tracks.find((track) => track.id === id)!.clips[0]!;
  const picture = clipOn(project, 'video-main');

  const faded = await studio.editProject({
    projectId: project.id,
    operations: [
      { op: 'set_clip_style', clipId: picture.id, style: {}, fadeInUs: 500_000, fadeOutUs: 1_000_000 },
      { op: 'set_clip_style', clipId: picture.id, style: {}, gainDb: -6 },
    ],
  });
  const sound = clipOn(faded.project, 'audio-voice');
  assert.deepEqual([sound.fadeInUs, sound.fadeOutUs, sound.gainDb], [500_000, 1_000_000, -6]);

  const slowed = await studio.editProject({
    projectId: project.id,
    operations: [{ op: 'set_clip_style', clipId: picture.id, style: {}, rate: 0.5 }],
  });
  const [slowPicture, slowSound] = [clipOn(slowed.project, 'video-main'), clipOn(slowed.project, 'audio-voice')];
  assert.equal(slowPicture.durationUs, picture.durationUs * 2);
  assert.deepEqual([slowSound.rate, slowSound.durationUs], [0.5, slowPicture.durationUs], 'the sound keeps pace');

  // The sound is linked to its picture: deleting it alone takes unlinking it first.
  await studio.editProject({
    projectId: project.id,
    operations: [
      { op: 'unlink_clip', clipId: sound.id },
      { op: 'delete_clip', clipId: sound.id },
    ],
  });
  await assert.rejects(
    studio.editProject({
      projectId: project.id,
      operations: [{ op: 'set_clip_style', clipId: picture.id, style: {}, fadeInUs: 500_000 }],
    }),
    (err: unknown) => err instanceof AppError && err.code === 'video.no_sound',
  );
});

function studioIn(dir: string, engine = makeFakeEngine()) {
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });
  const file = (name: string) => {
    const path = join(workspace, name);
    writeFileSync(path, Buffer.from(`${name}-bytes`));
    return path;
  };
  return { studio, file };
}

const onTrack = (detail: VideoProjectDetail, id: string) => detail.tracks.find((track) => track.id === id)?.clips ?? [];

/** Every shot on the main track has its sound beside it and no shot overlaps the next. */
function assertInSync(detail: VideoProjectDetail, label: string) {
  const pictures = [...onTrack(detail, 'video-main')].sort((a, b) => a.startUs - b.startUs);
  for (const [index, picture] of pictures.entries()) {
    assert.ok(soundOfPicture(detail.tracks, picture), `${label}: ${picture.id} keeps its sound`);
    const next = pictures[index + 1];
    if (next) assert.ok(picture.startUs + picture.durationUs <= next.startUs, `${label}: ${picture.id} overlaps`);
  }
  assert.equal(onTrack(detail, 'audio-voice').length, pictures.length, `${label}: no sound is left behind`);
}

test('a video keeps its sound in step through adding, splitting, speed, ripple delete, trim, replace and snapping', async (t) => {
  const { studio, file } = studioIn(tempDir(t, 'aelion-vid-sync-'));
  let project = await studio.createProjectFromMedia({ source: { kind: 'host', path: file('a.mp4') } });
  for (const [name, startUs] of [
    ['b.mp4', 5_000_000],
    ['c.mp4', 10_000_000],
  ] as const) {
    const { asset } = await studio.importAsset({ projectId: project.id, source: { kind: 'host', path: file(name) } });
    project = (
      await studio.editProject({
        projectId: project.id,
        operations: [{ op: 'add_clip', trackId: 'video-main', assetId: asset.id, startUs }],
      })
    ).project;
  }
  assertInSync(project, 'added videos bring their sound');
  const [a, b] = [...onTrack(project, 'video-main')].sort((x, y) => x.startUs - y.startUs);
  const edit = async (label: string, operations: VideoEditRequest['operations']) => {
    project = (await studio.editProject({ projectId: project.id, expectedRevision: project.revision, operations }))
      .project;
    assertInSync(project, label);
  };

  await edit('split', [{ op: 'split_clip', clipId: b!.id, atUs: 7_000_000 }]);
  assert.equal(onTrack(project, 'video-main').length, 4);
  await edit('slow down a shot with others after it', [{ op: 'set_clip_style', clipId: a!.id, style: {}, rate: 0.5 }]);
  assert.equal(onTrack(project, 'video-main').find((clip) => clip.id === b!.id)?.startUs, 10_000_000);
  await edit('ripple delete', [{ op: 'delete_clip', clipId: a!.id, ripple: true }]);
  assert.equal(Math.min(...onTrack(project, 'video-main').map((clip) => clip.startUs)), 0);
  await edit('trim', [{ op: 'trim_clip', clipId: b!.id, durationUs: 1_000_000 }]);
  const { asset: longer } = await studio.importAsset({
    projectId: project.id,
    source: { kind: 'host', path: file('d.mp4') },
  });
  project = studio.getProject(project.id);
  await edit('replace', [{ op: 'replace_asset', clipId: b!.id, assetId: longer.id }]);
  const replaced = onTrack(project, 'video-main').find((clip) => clip.id === b!.id)!;
  assert.equal(soundOfPicture(project.tracks, replaced)?.assetId, longer.id, 'the new footage brings its sound');
  await edit('snap to beats', [{ op: 'snap_to_beats', maxOffsetUs: 400_000 }]);

  // A request that cuts the sound itself as well is not cut twice.
  const shot = onTrack(project, 'video-main').find((clip) => clip.id === b!.id)!;
  const sound = soundOfPicture(project.tracks, shot)!;
  const at = shot.startUs + Math.round(shot.durationUs / 2);
  await edit('split both halves at once', [
    { op: 'split_clip', clipId: shot.id, atUs: at },
    { op: 'split_clip', clipId: sound.id, atUs: at },
  ]);
});

test('an edit with nothing to change, a transition across a gap, a reorder and a failed request', async (t) => {
  const engine = makeFakeEngine({ probe: { silences: [] } });
  const { studio, file } = studioIn(tempDir(t, 'aelion-vid-edges-'), engine);
  let project = await studio.createProjectFromMedia({ source: { kind: 'host', path: file('a.mp4') } });
  const a = onTrack(project, 'video-main')[0]!;

  const quiet = await studio.editProject({
    projectId: project.id,
    expectedRevision: project.revision,
    operations: [{ op: 'remove_silence', clipId: a.id }],
  });
  assert.equal(quiet.revision, project.revision, 'no silence: nothing changes');
  assert.ok(quiet.warnings?.length, 'and the warning says why');

  const { asset } = await studio.importAsset({ projectId: project.id, source: { kind: 'host', path: file('b.mp4') } });
  project = (
    await studio.editProject({
      projectId: project.id,
      operations: [{ op: 'add_clip', trackId: 'video-main', assetId: asset.id, startUs: 8_000_000 }],
    })
  ).project;
  const b = onTrack(project, 'video-main').find((clip) => clip.assetId === asset.id)!;
  await assert.rejects(
    studio.editProject({
      projectId: project.id,
      operations: [{ op: 'set_transition', fromClipId: a.id, toClipId: b.id, preset: 'cross-dissolve' }],
    }),
    (err: unknown) => err instanceof AppError && err.code === 'video.clips_not_adjacent',
  );

  project = (
    await studio.editProject({
      projectId: project.id,
      operations: [
        { op: 'move_clip', clipId: b.id, startUs: 5_000_000 },
        { op: 'set_transition', fromClipId: a.id, toClipId: b.id, preset: 'cross-dissolve' },
      ],
    })
  ).project;
  assert.equal(onTrack(project, 'video-main').find((clip) => clip.id === b.id)?.transitionIn?.preset, 'cross-dissolve');
  project = (
    await studio.editProject({
      projectId: project.id,
      operations: [{ op: 'move_clip', clipId: a.id, startUs: 20_000_000 }],
    })
  ).project;
  assert.equal(
    onTrack(project, 'video-main').some((clip) => clip.transitionIn || clip.transitionOut),
    false,
    'a transition goes once its clips no longer meet',
  );

  const before = project;
  await assert.rejects(
    studio.editProject({ projectId: project.id, operations: [{ op: 'undo' }, { op: 'delete_clip', clipId: 'nope' }] }),
    (err: unknown) => err instanceof AppError && err.code === 'video.invalid_operation',
  );
  const after = studio.getProject(project.id);
  assert.deepEqual(
    [after.revision, onTrack(after, 'video-main').map((clip) => clip.startUs)],
    [before.revision, onTrack(before, 'video-main').map((clip) => clip.startUs)],
    'a request that fails part way changes nothing, the undo before it included',
  );
});

test('removing silence the first time analyses the clip without tripping its own revision check', async (t) => {
  const engine = makeFakeEngine();
  const analyze = engine.analyzeMedia.bind(engine);
  engine.analyzeMedia = async (payload) => {
    const probe = await analyze(payload);
    return payload.detectSilence ? probe : { ...probe, silences: undefined };
  };
  const { studio, file } = studioIn(tempDir(t, 'aelion-vid-silence-rev-'), engine);
  const project = await studio.createProjectFromMedia({ source: { kind: 'host', path: file('talk.mp4') } });
  const picture = onTrack(project, 'video-main')[0]!;
  const cut = await studio.editProject({
    projectId: project.id,
    expectedRevision: project.revision,
    operations: [{ op: 'remove_silence', clipId: picture.id }],
  });
  assert.equal(onTrack(cut.project, 'video-main').length, 2);
  assertInSync(cut.project, 'silence removed from picture and sound');
});

test('auto_captions recognizes the part of the sound a clip plays and adds it as captions', async (t) => {
  const dir = tempDir(t, 'aelion-vid-captions-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  // Five seconds of a tone, as 16 kHz mono WAV.
  const samples = new Int16Array(16_000 * 5).map((_, index) => Math.round(8000 * Math.sin(index / 5)));
  const voice = join(workspace, 'voice.wav');
  writeFileSync(voice, wavFile(samples, 16_000));
  const heard: number[] = [];
  const speech = {
    transcribeTimeline: async (bytes: Buffer) => {
      heard.push((bytes.length - 44) / 2 / 16_000);
      return { segments: [{ startMs: 100, endMs: 1_900, text: '你好，世界。今天天气很好' }] };
    },
  };
  const engine = makeFakeEngine({ probe: { hasVideo: false, width: undefined, height: undefined } });
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
    speech,
  });
  const project = studio.createProject({ title: 'Captions' });
  const { asset } = await studio.importAsset({ projectId: project.id, source: { kind: 'host', path: voice } });
  await studio.editProject({
    projectId: project.id,
    operations: [
      {
        op: 'add_clip',
        clipId: 'vo',
        trackId: 'audio-voice',
        assetId: asset.id,
        kind: 'audio',
        startUs: 2_000_000,
        sourceStartUs: 1_000_000,
        durationUs: 2_000_000,
      },
    ],
  });
  const result = await studio.editProject({
    projectId: project.id,
    operations: [{ op: 'auto_captions', clipId: 'vo', style: { fontSizePx: 30 } }],
  });
  assert.deepEqual(heard, [2], 'only the two seconds the clip plays are recognized');
  const captions = onTrack(result.project, 'captions');
  assert.deepEqual(
    captions.map((clip) => [clip.text, clip.startUs]),
    [
      ['你好，世界', 2_100_000],
      ['今天天气很好', captions[1]!.startUs],
    ],
  );
  assert.equal(captions[1]!.startUs + captions[1]!.durationUs, 3_900_000);
  assert.equal(captions[0]!.textStyle?.fontSizePx, 30);

  const withoutSpeech = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });
  await assert.rejects(
    withoutSpeech.editProject({ projectId: project.id, operations: [{ op: 'auto_captions', clipId: 'vo' }] }),
    (err: unknown) => err instanceof AppError && err.code === 'video.speech_unavailable',
  );
});

test('video_edit offers every operation and catalog preset, and answers with only what changed', async (t) => {
  const edit = VIDEO_STUDIO_DEFINITIONS.find((tool) => tool.function.name === 'video_edit')!;
  const item = (
    edit.function.parameters as { properties: { operations: { items: { properties: Record<string, any> } } } }
  ).properties.operations.items.properties;
  for (const op of [
    'set_speed',
    'freeze_frame',
    'roll_edit',
    'delete_range',
    'auto_captions',
    'set_animation',
    'add_marker',
  ]) {
    assert.ok(item.op.enum.includes(op), op);
  }
  const presets: string[] = item.preset.anyOf[0].enum;
  for (const id of [...VIDEO_TRANSITIONS, ...VIDEO_EFFECTS].map((entry) => entry.id))
    assert.ok(presets.includes(id), id);
  assert.ok(
    item.style.properties.fontSizePx && item.clipStyle.properties.positionPx,
    'text style and clip style differ',
  );

  const { studio, file } = studioIn(tempDir(t, 'aelion-vid-tool-summary-'));
  const store = new Store(tempDir(t, 'aelion-vid-tool-store-'));
  t.after(() => store.close());
  const bot = store.createBot('Editor', 'owner');
  const created = await studio.createProjectFromMedia({ source: { kind: 'host', path: file('a.mp4') }, botId: bot.id });
  const { project } = await studio.importAsset({
    projectId: created.id,
    source: { kind: 'host', path: file('b.mp4') },
  });
  const ctx = (args: Record<string, unknown>) =>
    ({
      bot,
      args,
      runId: 'run-summary',
      workspace: '',
      signal: new AbortController().signal,
      deps: { store, videoStudio: studio, changed: () => {} },
    }) as unknown as ToolContext;

  const listed = (await VIDEO_STUDIO_HANDLERS.video_project_inspect!(ctx({}))) as {
    projects: Array<{ projectId: string }>;
  };
  assert.deepEqual(
    listed.projects.map((entry) => entry.projectId),
    [project.id],
    'without projectId it lists projects',
  );

  const picture = onTrack(project, 'video-main')[0]!;
  const result = (await VIDEO_STUDIO_HANDLERS.video_edit!(
    ctx({
      projectId: project.id,
      expectedRevision: project.revision,
      operations: [
        { op: 'set_clip_style', clipId: picture.id, clipStyle: { scale: { x: 1.2, y: 1.2 } }, gainDb: -3 },
        { op: 'set_animation', clipId: picture.id, in: { preset: 'fade' } },
        { op: 'add_marker', markerId: 'm1', timeUs: 1_000_000, label: 'hook' },
      ],
    }),
  )) as Record<string, any>;
  assert.equal(result.tracks, undefined, 'no full project in an edit result');
  assert.deepEqual(
    result.changedClips.map((clip: { id: string }) => clip.id).sort(),
    [picture.id, picture.linkedClipIds![0]].sort(),
  );
  const changedPicture = result.changedClips.find((clip: { id: string }) => clip.id === picture.id);
  assert.deepEqual(changedPicture.clipStyle, { scale: { x: 1.2, y: 1.2 } });
  assert.deepEqual(changedPicture.animation, { in: { preset: 'fade', durationUs: 500_000 } });
  assert.equal(result.changedClips.find((clip: { id: string }) => clip.id !== picture.id).gainDb, -3);
  assert.deepEqual(result.markers, [{ id: 'm1', timeUs: 1_000_000, durationUs: 0, label: 'hook' }]);

  const full = (await VIDEO_STUDIO_HANDLERS.video_project_inspect!(ctx({ projectId: project.id }))) as Record<
    string,
    any
  >;
  assert.equal(full.markers.length, 1);
  assert.ok(full.tracks.find((track: { id: string }) => track.id === 'video-main').clips[0].linkedClipIds);
});

test('what tripped a Bot cutting a drama: picture-only videos, linked deletes, subtitle files, export timing, reopening an export', async (t) => {
  const dir = tempDir(t, 'aelion-vid-drama-');
  const workspace = join(dir, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const shot = join(workspace, 'shot.mp4');
  writeFileSync(shot, Buffer.from('shot-bytes'));
  writeFileSync(
    join(workspace, 'lines.srt'),
    '1\n00:00:00,500 --> 00:00:02,000\n本人李明\n\n2\n00:00:02,500 --> 00:00:04,000\n从明天起\n',
  );

  const store = new Store(dir);
  t.after(() => store.close());
  const bot = store.createBot('导演', 'director');
  const engine = makeFakeEngine();
  const studio = new VideoStudioService({
    dataDir: dir,
    projects: new VideoProjects({ workspaceRoot: () => workspace }),
    engine,
    mediaTokens: new VideoMediaTokenRegistry(),
    imageDir: join(dir, 'screenshots'),
  });
  const permissions: Array<{ operation: string; path?: string }> = [];
  const ctx = (args: Record<string, unknown>): ToolContext =>
    ({
      bot,
      args,
      runId: 'run-drama',
      workspace,
      signal: new AbortController().signal,
      deps: {
        store,
        videoStudio: studio,
        interactions: {
          permission: async (_bot: string, _run: string, request: { operation: string; path?: string }) => {
            permissions.push(request);
          },
        },
        changed: () => {},
      },
    }) as unknown as ToolContext;
  type EditAnswer = {
    revision: string;
    changedClips: Array<{ id: string; trackId: string; kind: string }>;
    removedClipIds?: string[];
    warnings?: string[];
  };
  const edit = async (projectId: string, revision: string, operations: unknown[]) =>
    (await VIDEO_STUDIO_HANDLERS.video_edit!(ctx({ projectId, expectedRevision: revision, operations }))) as EditAnswer;

  const project = studio.createProject({ botId: bot.id, title: '我把自己优化了' });
  const { asset, project: withAsset } = await studio.importAsset({
    projectId: project.id,
    source: { kind: 'host', path: shot },
  });
  assert.equal(asset.hasAudio, true);

  // A video placed without its sound brings only the picture.
  const silent = await edit(project.id, withAsset.revision, [
    { op: 'add_clip', clipId: 'quiet', assetId: asset.id, startUs: 0, sound: false },
  ]);
  assert.deepEqual(
    silent.changedClips.map((clip) => [clip.id, clip.trackId]),
    [['quiet', 'video-main']],
  );

  // Deleting the sound of a linked video takes the picture too, and the result says so in words.
  const placed = await edit(project.id, silent.revision, [
    { op: 'add_clip', clipId: 'loud', assetId: asset.id, startUs: 5_000_000 },
  ]);
  const sound = placed.changedClips.find((clip) => clip.trackId === 'audio-voice');
  assert.ok(sound);
  const deleted = await edit(project.id, placed.revision, [{ op: 'delete_clip', clipId: sound.id }]);
  assert.deepEqual(deleted.removedClipIds?.sort(), ['loud', sound.id].sort());
  assert.match(deleted.warnings?.join('\n') ?? '', /also deleted its linked video loud.*unlink_clip.*sound:false/s);

  // Subtitles can come from a file, so a retry need not carry them again; reading it asks like any file read.
  const subtitled = await edit(project.id, deleted.revision, [{ op: 'import_subtitles', path: 'lines.srt' }]);
  assert.deepEqual(subtitled.changedClips.filter((clip) => clip.trackId === 'captions').length, 2);
  assert.deepEqual(permissions.at(-1), {
    operation: 'read_file',
    reason: '读取字幕文件导入视频项目',
    path: join(workspace, 'lines.srt'),
    tool: 'video_edit',
  });

  // A running export reports real seconds, waits when asked, and a cancel answers with the outcome.
  let release!: () => void;
  const cancelled = new Set<string>();
  engine.exportProjectToFile = async (request) => {
    request.onProgress?.({ jobId: request.jobId, progress: 0.25, stage: 'encoding' });
    await new Promise<void>((resolve) => (release = resolve));
    if (cancelled.has(request.jobId)) throw new Error('Export cancelled');
    mkdirSync(join(request.outputPath, '..'), { recursive: true });
    writeFileSync(request.outputPath, Buffer.from(`export of ${request.jobId}`));
    return { negotiatedFormat: 'mp4', negotiatedCodec: 'h264/aac', bytesWritten: 20, outputPath: request.outputPath };
  };
  engine.cancelExport = (jobId) => {
    cancelled.add(jobId);
    release();
  };
  type ExportAnswer = {
    job: { id: string; status: string; elapsedSec?: number; remainingSec?: number; outputPath?: string };
  };
  const first = (await VIDEO_STUDIO_HANDLERS.video_export!(
    ctx({ projectId: project.id, format: 'mp4', wait: false }),
  )) as ExportAnswer & { message: string };
  await until(() => studio.exportStatus(first.job.id)?.progress === 0.25);
  const running = (await VIDEO_STUDIO_HANDLERS.video_export_status!(ctx({ jobId: first.job.id }))) as ExportAnswer;
  assert.equal(running.job.status, 'running');
  assert.equal(typeof running.job.elapsedSec, 'number');
  assert.equal(typeof running.job.remainingSec, 'number');
  const stopped = (await VIDEO_STUDIO_HANDLERS.video_export_status!(
    ctx({ jobId: first.job.id, cancel: true }),
  )) as ExportAnswer;
  assert.equal(stopped.job.status, 'cancelled');

  const second = (await VIDEO_STUDIO_HANDLERS.video_export!(
    ctx({ projectId: project.id, format: 'mp4', wait: false }),
  )) as ExportAnswer;
  await until(() => studio.exportStatus(second.job.id)?.progress === 0.25);
  setTimeout(() => release(), 50);
  const waited = (await VIDEO_STUDIO_HANDLERS.video_export_status!(
    ctx({ jobId: second.job.id, waitSec: 10 }),
  )) as ExportAnswer;
  assert.equal(waited.job.status, 'completed');

  // Opening that export in the editor opens its project; any other video still starts a new one.
  const output = waited.job.outputPath!;
  await until(() => existsSync(join(dir, 'video-export-index.json')));
  const reopened = await studio.quickEdit({
    source: { kind: 'host', path: output },
    edit: { action: 'promote_to_project' },
  });
  assert.equal(reopened.fromExport, true);
  assert.equal(reopened.project?.id, project.id);
  const fresh = await studio.quickEdit({
    source: { kind: 'host', path: shot },
    edit: { action: 'promote_to_project' },
  });
  assert.equal(fresh.fromExport, undefined);
  assert.notEqual(fresh.project?.id, project.id);
});
