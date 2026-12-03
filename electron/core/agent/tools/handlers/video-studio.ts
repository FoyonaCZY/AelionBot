// Tool handlers for the 7 AelionSDK Video Studio creative tools.
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { AppError } from '../../../../../shared/errors';
import type {
  VideoAspectPreset,
  VideoEditOperation,
  VideoExportCodec,
  VideoExportFormat,
  VideoExportJob,
  VideoExportQuality,
  VideoProjectCreateInput,
  VideoProjectDetail,
} from '../../../../../shared/types/video-studio-types';
import type { VideoAssetImportExtendedInput } from '../../../video/video-projects';
import { VIDEO_STUDIO_TOOLS as VIDEO_STUDIO_DEFERRED_SET } from '../../tool-loading';
import type { ToolContext, ToolHandler } from '../context';
import { requiredText } from '../validation';
import { attachToReply } from './attachments';

function requireVideoStudio(context: ToolContext) {
  if (!context.deps.videoStudio) {
    throw new AppError('video.engine_unavailable', '视频工作室引擎尚未就绪');
  }
  return context.deps.videoStudio;
}

function assertBotOwnsProject(
  studio: NonNullable<ToolContext['deps']['videoStudio']>,
  botId: string,
  projectId: string,
): VideoProjectDetail {
  const project = studio.getProject(projectId);
  if (project.botId && project.botId !== botId) {
    throw new AppError('video.project_not_found', `未找到视频项目：${projectId}`);
  }
  return project;
}

type ClipSummary = VideoProjectDetail['tracks'][number]['clips'][number];

const round = (value: number, digits = 3) => Number(value.toFixed(digits));

/** A clip as the model reads it: what is set, leaving out defaults. */
function clipForModel(clip: ClipSummary, canvas: { width: number; height: number }) {
  const style = clip.style ?? {};
  const picture: Record<string, unknown> = {};
  const mediaFit = clip.kind === 'video' || clip.kind === 'image' ? 'contain' : undefined;
  if (style.fit && style.fit !== mediaFit && mediaFit) picture.fit = style.fit;
  if (style.opacity !== undefined && style.opacity !== 1) picture.opacity = style.opacity;
  const { positionPx: position, scale, anchor, crop } = style;
  if (position && (round(position.x) !== round(canvas.width / 2) || round(position.y) !== round(canvas.height / 2))) {
    picture.positionPx = position;
  }
  if (scale && (scale.x !== 1 || scale.y !== 1)) picture.scale = scale;
  if (anchor && (anchor.x !== 0.5 || anchor.y !== 0.5)) picture.anchor = anchor;
  if (style.rotationDeg) picture.rotationDeg = style.rotationDeg;
  if (crop && Object.values(crop).some(Boolean)) picture.crop = crop;
  if (style.blendMode && style.blendMode !== 'normal') picture.blendMode = style.blendMode;
  const keyframes = clip.keyframes
    ? Object.fromEntries(
        Object.entries(clip.keyframes).map(([property, list]) => [
          property,
          list?.map(({ interpolation, ...keyframe }) =>
            interpolation && interpolation !== 'linear' ? { ...keyframe, interpolation } : keyframe,
          ),
        ]),
      )
    : undefined;
  return {
    id: clip.id,
    kind: clip.kind,
    ...(clip.name ? { name: clip.name } : {}),
    ...(clip.assetId ? { assetId: clip.assetId } : {}),
    startUs: clip.startUs,
    durationUs: clip.durationUs,
    ...(clip.sourceStartUs ? { sourceStartUs: clip.sourceStartUs } : {}),
    ...(clip.rate !== undefined && clip.rate !== 1 ? { rate: clip.rate } : {}),
    ...(clip.reverse ? { reverse: true } : {}),
    ...(clip.speedRamp ? { speedRamp: clip.speedRamp } : {}),
    ...(clip.preservePitch ? { preservePitch: true } : {}),
    ...(clip.enabled ? {} : { enabled: false }),
    ...(clip.linkedClipIds?.length ? { linkedClipIds: clip.linkedClipIds } : {}),
    ...(clip.text !== undefined ? { text: clip.text } : {}),
    ...(clip.textStyle ? { textStyle: clip.textStyle } : {}),
    ...(clip.textBox ? { textBox: clip.textBox } : {}),
    ...(clip.layer ? { layer: clip.layer } : {}),
    ...(Object.keys(picture).length ? { clipStyle: picture } : {}),
    ...(clip.gainDb ? { gainDb: clip.gainDb } : {}),
    ...(clip.pan ? { pan: clip.pan } : {}),
    ...(clip.fadeInUs ? { fadeInUs: clip.fadeInUs } : {}),
    ...(clip.fadeOutUs ? { fadeOutUs: clip.fadeOutUs } : {}),
    ...(clip.effects?.length
      ? {
          effects: clip.effects.map((effect) => ({
            id: effect.id,
            preset: effect.preset,
            ...(effect.enabled === false ? { enabled: false } : {}),
            params: effect.params,
            ...(effect.keyframes ? { keyframes: effect.keyframes } : {}),
          })),
        }
      : {}),
    ...(keyframes ? { keyframes } : {}),
    ...(clip.animation ? { animation: clip.animation } : {}),
    ...(clip.mask ? { mask: clip.mask } : {}),
    ...(clip.transitionIn ? { transitionIn: clip.transitionIn } : {}),
    ...(clip.transitionOut ? { transitionOut: clip.transitionOut } : {}),
  };
}

function trackForModel(track: VideoProjectDetail['tracks'][number]) {
  return {
    id: track.id,
    kind: track.kind,
    name: track.name,
    ...(track.role === 'storyline' ? { role: track.role } : {}),
    ...(track.enabled ? {} : { enabled: false }),
    ...(track.locked ? { locked: true } : {}),
    ...(track.muted ? { muted: true } : {}),
    ...(track.solo ? { solo: true } : {}),
    ...(track.gainDb ? { gainDb: track.gainDb } : {}),
    ...(track.pan ? { pan: track.pan } : {}),
  };
}

function settingsForModel(project: VideoProjectDetail) {
  return {
    title: project.title,
    aspect: project.aspect,
    width: project.width,
    height: project.height,
    fps: project.fps,
    sampleRate: project.sampleRate,
    ...(project.backgroundColor ? { backgroundColor: project.backgroundColor } : {}),
    ...(project.mastering ? { mastering: project.mastering } : {}),
  };
}

function summarizeProjectForModel(project: VideoProjectDetail, includeProjectJson = false) {
  return {
    projectId: project.id,
    ...settingsForModel(project),
    durationUs: project.durationUs,
    durationSec: Number((project.durationUs / 1_000_000).toFixed(3)),
    revision: project.revision,
    canUndo: project.canUndo,
    canRedo: project.canRedo,
    tracks: project.tracks.map((track) => ({
      ...trackForModel(track),
      clips: track.clips.map((clip) => clipForModel(clip, project)),
    })),
    ...(project.markers?.length ? { markers: project.markers } : {}),
    assets: project.assets.map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      name: asset.name,
      mimeType: asset.mimeType,
      byteLength: asset.byteLength,
      ...(asset.durationUs !== undefined ? { durationUs: asset.durationUs } : {}),
      ...(asset.width !== undefined ? { width: asset.width } : {}),
      ...(asset.height !== undefined ? { height: asset.height } : {}),
      ...(asset.fps !== undefined ? { fps: asset.fps } : {}),
      ...(asset.hasAudio !== undefined ? { hasAudio: asset.hasAudio } : {}),
    })),
    ...(project.recentExports?.length ? { recentExports: project.recentExports.slice(0, 5) } : {}),
    ...(includeProjectJson ? { projectJson: project.projectJson } : {}),
  };
}

const MAX_CHANGED_CLIPS = 60;

/** What an edit changed, for the model: the clips that differ, what went, and tracks, markers or settings if changed. */
function summarizeEditForModel(before: VideoProjectDetail, after: VideoProjectDetail) {
  const json = (value: unknown) => JSON.stringify(value);
  const beforeClips = new Map(
    before.tracks.flatMap((track) =>
      track.clips.map((clip) => [clip.id, json({ trackId: track.id, ...clipForModel(clip, before) })] as const),
    ),
  );
  const changed = after.tracks.flatMap((track) =>
    track.clips
      .map((clip) => ({ trackId: track.id, ...clipForModel(clip, after) }))
      .filter((clip) => beforeClips.get(clip.id) !== json(clip)),
  );
  const afterIds = new Set(after.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
  const removed = [...beforeClips.keys()].filter((id) => !afterIds.has(id));
  const tracks = (detail: VideoProjectDetail) => detail.tracks.map(trackForModel);
  return {
    durationUs: after.durationUs,
    changedClips: changed.slice(0, MAX_CHANGED_CLIPS),
    ...(changed.length > MAX_CHANGED_CLIPS
      ? { moreChangedClips: `${changed.length - MAX_CHANGED_CLIPS} more; video_project_inspect lists all` }
      : {}),
    ...(removed.length ? { removedClipIds: removed } : {}),
    ...(json(tracks(before)) !== json(tracks(after)) ? { tracks: tracks(after) } : {}),
    ...(json(before.markers) !== json(after.markers) ? { markers: after.markers } : {}),
    ...(json(settingsForModel(before)) !== json(settingsForModel(after)) ? { settings: settingsForModel(after) } : {}),
    ...(json(before.assets.map((a) => [a.id, a.name])) !== json(after.assets.map((a) => [a.id, a.name]))
      ? { assets: after.assets.map((asset) => ({ id: asset.id, kind: asset.kind, name: asset.name })) }
      : {}),
  };
}

/**
 * The tool's operations as the editor takes them: the tool names a clip's picture `clipStyle` and keeps `style` for
 * text, while add_clip and set_clip_style call the picture `style`.
 */
function editOperations(raw: unknown[]): VideoEditOperation[] {
  return raw.map((entry) => {
    const op = { ...(entry as Record<string, unknown>) };
    if ((op.op === 'add_clip' || op.op === 'set_clip_style') && op.clipStyle !== undefined) {
      op.style = op.clipStyle;
      delete op.clipStyle;
    }
    return op as unknown as VideoEditOperation;
  });
}

const SUBTITLE_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** import_subtitles may name an SRT or VTT file instead of carrying it, so a retry after a conflict costs nothing. */
async function readSubtitleFiles(context: ToolContext, operations: VideoEditOperation[]) {
  const { bot, workspace, signal, runId, deps } = context;
  const read: VideoEditOperation[] = [];
  for (const op of operations) {
    const { path, ...rest } = op as VideoEditOperation & { path?: unknown };
    if (op.op !== 'import_subtitles' || typeof path !== 'string' || !path.trim()) {
      read.push(op);
      continue;
    }
    const resolved = deps.host
      ? deps.host.resolveFilePath(path.trim(), workspace)
      : resolve(workspace || '.', path.trim());
    if (deps.interactions) {
      await deps.interactions.permission(
        bot.id,
        runId,
        { operation: 'read_file', reason: '读取字幕文件导入视频项目', path: resolved, tool: 'video_edit' },
        signal,
      );
      signal.throwIfAborted();
    }
    let size: number;
    try {
      size = statSync(resolved).size;
    } catch {
      throw new AppError('video.asset_not_found', `未找到字幕文件：${path}`);
    }
    if (size > SUBTITLE_FILE_MAX_BYTES) throw new AppError('video.invalid_operation', '字幕文件不能超过 2 MB');
    const format = (rest as { format?: string }).format ?? (/\.vtt$/i.test(resolved) ? 'vtt' : 'srt');
    read.push({ ...rest, format, content: readFileSync(resolved, 'utf8') } as VideoEditOperation);
  }
  return read;
}

/**
 * Deleting one half of a linked video takes the other half too. The result lists the IDs that went, but a model reading
 * only what changed misses it (a Bot once lost five shots deleting their sound), so it is said in words.
 */
function linkedDeleteWarnings(operations: VideoEditOperation[], before: VideoProjectDetail, after: VideoProjectDetail) {
  const named = new Set(operations.flatMap((op) => (op.op === 'delete_clip' ? [op.clipId] : [])));
  if (!named.size) return [];
  const clips = new Map(before.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)));
  const remaining = new Set(after.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
  const warnings: string[] = [];
  for (const id of named) {
    const partners = (clips.get(id)?.linkedClipIds ?? []).filter((other) => !named.has(other) && !remaining.has(other));
    if (!partners.length) continue;
    const list = partners.map((other) => `${clips.get(other)?.kind ?? 'clip'} ${other}`).join(', ');
    warnings.push(
      `Deleting ${id} also deleted its linked ${list} (a video's picture and sound go together). To remove only one, unlink_clip first; add_clip with sound:false places a video without its sound.`,
    );
  }
  return warnings;
}

/** The job once it finishes, or as it stands after `ms` (or when the run is stopped). */
async function settledExport(
  studio: ReturnType<typeof requireVideoStudio>,
  jobId: string,
  ms: number,
  signal: AbortSignal,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([studio.waitForExport(jobId), timeout]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
  const job = studio.exportStatus(jobId);
  if (!job) throw new AppError('video.invalid_operation', `未找到导出任务：${jobId}`);
  return job;
}

/** How long a running export has taken and has left, in real seconds: the model has no clock between calls. */
function exportTiming(job: VideoExportJob): string {
  if (job.elapsedSec === undefined) return '';
  return ` for ${job.elapsedSec}s${job.remainingSec !== undefined ? `, about ${job.remainingSec}s left` : ''}`;
}

/** Exports asked to be attached to the chat that were still running when video_export returned: job ID to Bot ID. */
const pendingDeliveries = new Map<string, string>();

/**
 * Attaches a completed export to the reply of the run in `context`, as generate_image keeps its files. Files over
 * 100 MB are not attached and stay at job.outputPath.
 */
function deliverExport(
  context: ToolContext,
  job: VideoExportJob,
): { attachmentId?: string; attachedToReply?: boolean } {
  if (job.status !== 'completed' || !job.outputPath) return {};
  try {
    if (statSync(job.outputPath).size > 100 * 1024 * 1024) return {};
    const { file, attached } = attachToReply(context, basename(job.outputPath), readFileSync(job.outputPath));
    context.deps.store.save();
    return { attachmentId: file.id, attachedToReply: attached };
  } catch {
    // Export output remains available at job.outputPath
    return {};
  }
}

type MediaSource = Exclude<VideoAssetImportExtendedInput['source'], { kind: 'design' }>;

/** Resolves a tool's attachmentId / path / sourceKind arguments to a media source, asking before reading host files. */
async function resolveMediaSource(context: ToolContext, tool: string, reason: string): Promise<MediaSource> {
  const { bot, args, workspace, signal, runId, deps } = context;
  const rawKind = typeof args.sourceKind === 'string' ? args.sourceKind : undefined;
  const rawPath = typeof args.path === 'string' ? args.path.trim() : undefined;
  const attachmentId = typeof args.attachmentId === 'string' ? args.attachmentId.trim() : undefined;
  if (rawKind === 'attachment' || (!rawKind && attachmentId)) {
    if (!attachmentId) throw new AppError('video.invalid_operation', '导入附件素材需要 attachmentId');
    try {
      deps.attachments.forBot(bot.id, [attachmentId]);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('video.asset_not_found', `未找到附件素材：${attachmentId}`);
    }
    return { kind: 'attachment', attachmentId };
  }
  if (!rawPath) throw new AppError('video.invalid_operation', '请提供 path 或 attachmentId');
  const prefix = `/work/${bot.id}/`;
  if (rawKind === 'workspace' || rawKind === 'artifact') {
    return { kind: rawKind, botId: bot.id, path: rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath };
  }
  if (!rawKind && rawPath.startsWith(prefix))
    return { kind: 'workspace', botId: bot.id, path: rawPath.slice(prefix.length) };
  const resolved = deps.host ? deps.host.resolveFilePath(rawPath, workspace) : rawPath;
  if (deps.interactions) {
    await deps.interactions.permission(bot.id, runId, { operation: 'read_file', reason, path: resolved, tool }, signal);
    signal.throwIfAborted();
  }
  return { kind: 'host', path: resolved };
}

export const VIDEO_STUDIO_HANDLERS: Record<string, ToolHandler> = {
  video_project_create: async (context) => {
    const studio = requireVideoStudio(context);
    const { bot, args, run, runId, deps } = context;
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
    const sessionId = run?.sessionId;
    const canvas: Omit<VideoProjectCreateInput, 'title' | 'botId' | 'sessionId'> = {
      ...(typeof args.aspect === 'string' ? { aspect: args.aspect as VideoAspectPreset } : {}),
      ...(typeof args.width === 'number' ? { width: args.width } : {}),
      ...(typeof args.height === 'number' ? { height: args.height } : {}),
      ...(typeof args.fps === 'number' ? { fps: args.fps } : {}),
      ...(args.sampleRate === 44100 || args.sampleRate === 48000 || args.sampleRate === 96000
        ? { sampleRate: args.sampleRate as 44100 | 48000 | 96000 }
        : {}),
      ...(typeof args.backgroundColor === 'string' ? { backgroundColor: args.backgroundColor } : {}),
    };
    const fromSource = typeof args.attachmentId === 'string' || typeof args.path === 'string';
    const project = fromSource
      ? await studio.createProjectFromMedia({
          source: await resolveMediaSource(context, 'video_project_create', '打开本机视频进行剪辑'),
          botId: bot.id,
          ...(sessionId ? { sessionId } : {}),
          ...(title ? { title } : {}),
          canvas,
        })
      : studio.createProject({
          botId: bot.id,
          ...(sessionId ? { sessionId } : {}),
          ...(title ? { title } : {}),
          ...canvas,
        });
    const activated = deps.activateTools?.(runId, VIDEO_STUDIO_DEFERRED_SET) ?? [];
    return {
      ...summarizeProjectForModel(project),
      ...(activated.length ? { activatedTools: activated } : {}),
      message: fromSource
        ? 'Video project created from the source: the canvas matches its size and frame rate, and it is on the timeline (picture on video-main, sound on audio-voice). Edit the picture only (trim, split, delete, speed, volume, fades) using video_edit; its sound on audio-voice follows automatically. Check frames with video_preview_frame, then video_export.'
        : 'Video project created. Import assets with video_asset_import, edit timeline with video_edit, visually check frames with video_preview_frame, and open interactively with open_preview(videoProjectId).',
    };
  },

  video_project_inspect: (context) => {
    const studio = requireVideoStudio(context);
    if (typeof context.args.projectId !== 'string' || !context.args.projectId.trim()) {
      return {
        projects: studio.listProjects({ botId: context.bot.id }).map((project) => ({
          projectId: project.id,
          title: project.title,
          durationSec: Number((project.durationUs / 1_000_000).toFixed(3)),
          width: project.width,
          height: project.height,
          clipCount: project.clipCount,
          revision: project.revision,
          updatedAt: project.updatedAt,
        })),
      };
    }
    const projectId = requiredText(context.args, 'projectId', 128);
    const project = assertBotOwnsProject(studio, context.bot.id, projectId);
    return summarizeProjectForModel(project, Boolean(context.args.includeProjectJson));
  },

  video_asset_import: async (context) => {
    const studio = requireVideoStudio(context);
    const { bot, args } = context;
    const projectId = requiredText(args, 'projectId', 128);
    assertBotOwnsProject(studio, bot.id, projectId);
    const rawKind = typeof args.sourceKind === 'string' ? args.sourceKind : undefined;
    const rawPath = typeof args.path === 'string' ? args.path.trim() : undefined;
    const designSessionId = typeof args.designSessionId === 'string' ? args.designSessionId.trim() : undefined;

    let source: VideoAssetImportExtendedInput['source'];
    if (rawKind === 'design' || (!rawKind && designSessionId)) {
      if (!rawPath) throw new AppError('video.invalid_operation', '导入设计稿需要 path');
      source = {
        kind: 'design',
        path: rawPath,
        botId: bot.id,
        ...(designSessionId ? { sessionId: designSessionId } : {}),
      };
    } else {
      source = await resolveMediaSource(context, 'video_asset_import', '导入本机素材到视频项目');
    }

    const { asset, project } = await studio.importAsset({
      projectId,
      source,
      ...(typeof args.name === 'string' && args.name.trim() ? { name: args.name.trim() } : {}),
      ...(typeof args.assetId === 'string' && args.assetId.trim() ? { assetId: args.assetId.trim() } : {}),
      ...(typeof args.analyze === 'boolean' ? { analyze: args.analyze } : {}),
    });

    return {
      projectId: project.id,
      revision: project.revision,
      assetId: asset.id,
      asset: {
        id: asset.id,
        kind: asset.kind,
        name: asset.name,
        mimeType: asset.mimeType,
        byteLength: asset.byteLength,
        ...(asset.durationUs !== undefined ? { durationUs: asset.durationUs } : {}),
        ...(asset.width !== undefined ? { width: asset.width } : {}),
        ...(asset.height !== undefined ? { height: asset.height } : {}),
        ...(asset.fps !== undefined ? { fps: asset.fps } : {}),
        ...(asset.hasAudio !== undefined ? { hasAudio: asset.hasAudio } : {}),
      },
    };
  },

  video_edit: async (context) => {
    const studio = requireVideoStudio(context);
    const { bot, args, signal } = context;
    const projectId = requiredText(args, 'projectId', 128);
    const before = assertBotOwnsProject(studio, bot.id, projectId);
    if (!Array.isArray(args.operations) || args.operations.length === 0) {
      throw new AppError('video.invalid_operation', 'operations 必须是非空数组');
    }
    const operations = await readSubtitleFiles(context, editOperations(args.operations));
    const result = await studio.editProject(
      {
        projectId,
        ...(args.expectedRevision !== undefined ? { expectedRevision: String(args.expectedRevision) } : {}),
        ...(typeof args.historyLabel === 'string' ? { historyLabel: args.historyLabel } : {}),
        operations,
      },
      signal,
    );
    const warnings = [...(result.warnings ?? []), ...linkedDeleteWarnings(operations, before, result.project)];
    return {
      projectId,
      revision: result.revision,
      applied: result.applied,
      canUndo: result.project.canUndo,
      ...summarizeEditForModel(before, result.project),
      ...(warnings.length ? { warnings } : {}),
    };
  },

  video_preview_frame: async (context) => {
    const studio = requireVideoStudio(context);
    const { bot, args } = context;
    const projectId = requiredText(args, 'projectId', 128);
    const detail = assertBotOwnsProject(studio, bot.id, projectId);

    let timestampsUs: number[];
    if (Array.isArray(args.timestampsSec) && args.timestampsSec.length > 0) {
      timestampsUs = (args.timestampsSec as number[]).slice(0, 9).map((sec) => {
        if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) {
          throw new AppError('video.invalid_operation', 'timestampsSec 必须是非负数字');
        }
        return Math.round(sec * 1_000_000);
      });
    } else {
      const dur = Math.max(1_000_000, detail.durationUs);
      const count = detail.durationUs > 2_000_000 ? 4 : 2;
      timestampsUs = Array.from({ length: count }, (_, idx) =>
        Math.round(((idx + 0.5) / count) * Math.max(1, dur - 1)),
      );
    }

    const maxWidth = typeof args.maxWidth === 'number' ? Math.max(160, Math.min(1280, Math.round(args.maxWidth))) : 480;
    const sheet = await studio.renderContactSheet({
      projectId,
      timestampsUs,
      maxWidth,
    });

    return {
      projectId: sheet.projectId,
      revision: sheet.revision,
      frameCount: sheet.frameCount,
      timestampsSec: sheet.timestampsSec,
      images: [sheet.image],
      message: `Rendered ${sheet.frameCount} composited frame(s) into a timestamped contact sheet for visual verification.`,
    };
  },

  video_export: async (context) => {
    const studio = requireVideoStudio(context);
    const { bot, args, workspace, signal, runId, deps } = context;
    const projectId = requiredText(args, 'projectId', 128);
    assertBotOwnsProject(studio, bot.id, projectId);
    const format = (typeof args.format === 'string' ? args.format : 'mp4') as VideoExportFormat;
    const quality = (typeof args.quality === 'string' ? args.quality : 'standard') as VideoExportQuality;
    const outputPath =
      typeof args.outputPath === 'string' && args.outputPath.trim()
        ? deps.host
          ? deps.host.resolveFilePath(args.outputPath.trim(), workspace)
          : args.outputPath.trim()
        : undefined;
    if (outputPath && deps.interactions) {
      await deps.interactions.permission(
        bot.id,
        runId,
        {
          operation: 'write_file',
          reason: '导出视频文件到本机路径',
          path: outputPath,
          overwrite: true,
          tool: 'video_export',
        },
        signal,
      );
      signal.throwIfAborted();
    }
    const attachToChat = Boolean(args.attachToChat);

    const started = studio.startExport({
      projectId,
      format,
      quality,
      ...(outputPath ? { outputPath } : {}),
      attachToChat: false, // Attach cleanly to this run's reply below if requested
      ...(typeof args.timeSec === 'number' ? { timeUs: Math.max(0, Math.round(args.timeSec * 1_000_000)) } : {}),
      ...(typeof args.fps === 'number' ? { fps: args.fps } : {}),
      ...(typeof args.width === 'number' ? { width: args.width } : {}),
      ...(typeof args.height === 'number' ? { height: args.height } : {}),
      ...(typeof args.codec === 'string' ? { codec: args.codec as VideoExportCodec } : {}),
      ...(typeof args.videoBitrateKbps === 'number' ? { videoBitrateKbps: args.videoBitrateKbps } : {}),
      ...(typeof args.audioBitrateKbps === 'number' ? { audioBitrateKbps: args.audioBitrateKbps } : {}),
      ...(typeof args.rangeStartSec === 'number' ? { rangeStartUs: Math.round(args.rangeStartSec * 1_000_000) } : {}),
      ...(typeof args.rangeEndSec === 'number' ? { rangeEndUs: Math.round(args.rangeEndSec * 1_000_000) } : {}),
    });

    const job = args.wait !== false ? await settledExport(studio, started.id, 15_000, signal) : started;

    const unfinished = job.status === 'queued' || job.status === 'running';
    // An export that outlasts the wait is attached when video_export_status first sees it completed.
    if (attachToChat && unfinished) pendingDeliveries.set(job.id, bot.id);

    return {
      job,
      ...(attachToChat ? deliverExport(context, job) : {}),
      ...(job.status === 'failed' ? { isError: true } : {}),
      ...(unfinished
        ? {
            message: `Export job ${job.id} is ${job.status}${exportTiming(job)}. Check it with video_export_status (waitSec waits for it)${
              attachToChat ? '; the file is attached to your reply once it reports completed' : ''
            }.`,
          }
        : job.status === 'completed'
          ? { message: `Export completed: ${job.outputPath}` }
          : { message: `Export ${job.status}: ${job.error || ''}`.trim() }),
    };
  },

  video_export_status: async (context) => {
    const studio = requireVideoStudio(context);
    const jobId = requiredText(context.args, 'jobId', 128);
    const existing = studio.exportStatus(jobId);
    if (!existing) throw new AppError('video.invalid_operation', `未找到导出任务：${jobId}`);
    assertBotOwnsProject(studio, context.bot.id, existing.projectId);
    const waitSec = typeof context.args.waitSec === 'number' ? Math.max(0, Math.min(120, context.args.waitSec)) : 0;
    if (context.args.cancel === true) {
      studio.cancelExport(jobId);
      // The engine stops at its next frame: answer with the outcome rather than a job that still says running.
      await settledExport(studio, jobId, 5_000, context.signal);
    } else if (waitSec > 0) await settledExport(studio, jobId, waitSec * 1000, context.signal);
    const status = studio.exportStatus(jobId);
    if (!status) throw new AppError('video.invalid_operation', `未找到导出任务：${jobId}`);
    const deliverTo = pendingDeliveries.get(jobId);
    let delivery: ReturnType<typeof deliverExport> = {};
    if (deliverTo && status.status !== 'queued' && status.status !== 'running') {
      // Settled: deliver at most once, whatever the outcome.
      pendingDeliveries.delete(jobId);
      if (deliverTo === context.bot.id) delivery = deliverExport(context, status);
    }
    return { job: status, ...delivery, ...(status.status === 'failed' ? { isError: true } : {}) };
  },
};
