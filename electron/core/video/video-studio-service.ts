// High-level Video Studio coordinator: manages projects, hidden Chromium render/export queue,
// poster LRU disk cache, quick edits, contact-sheet visual self-checks, and artifact/attachment delivery.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type { AelionProject } from '@aelionsdk/project-schema';
import { AppError } from '../../../shared/errors';
import type { ScreenReference } from '../../../shared/types/core';
import {
  VIDEO_ASPECT_DIMENSIONS,
  type VideoAspectPreset,
  type VideoAssetFilmstripInput,
  type VideoAssetInfo,
  type VideoAssetWaveform,
  type VideoAssetWaveformInput,
  type VideoEditRequest,
  type VideoEditResult,
  type VideoEngineState,
  type VideoExportFormat,
  type VideoExportJob,
  type VideoExportRequest,
  type VideoFilmstripFrame,
  type VideoMediaAnalyzeInput,
  type VideoMediaPosterInput,
  type VideoMediaPosterResult,
  type VideoMediaProbe,
  type VideoMediaSourceRef,
  type VideoProjectCreateInput,
  type VideoProjectDetail,
  type VideoProjectFrameInput,
  type VideoProjectFrameResult,
  type VideoProjectSummary,
  type VideoQuickEditRequest,
  type VideoQuickEditResult,
} from '../../../shared/types/video-studio-types';
import type { EngineAssetRef, EngineCapabilitiesResult } from '../../windows/video-engine-entry';
import type { VideoEngineBackend } from '../../windows/video-engine-window';
import { atomicJson } from '../storage/store';
import { VideoMediaTokenRegistry } from './video-engine-protocol';
import { recognizeCaptions, type CaptionSpeech, type DecodeAudio } from './video-captions';
import {
  planVideoExport,
  scaleProjectForExport,
  serializeCaptions,
  validateExportRequest,
  VIDEO_EXPORT_FORMATS,
  VideoStudioMedia,
  type VideoStudioDialogs,
} from './video-studio-media';
import {
  inferMediaKindAndMime,
  sha256File,
  STANDARD_TRACK_IDS,
  VIDEO_ENGINE_SCHEME,
  VideoProjects,
  type VideoAssetImportExtendedInput,
} from './video-projects';

const MAX_POSTER_CACHE_ENTRIES = 200;

interface CachedPosterDiskEntry extends VideoMediaPosterResult {
  key: string;
  accessedAt: number;
}

/** A copy of an export job with how long it has run and, once it has made some progress, roughly how long is left. */
function exportJobView(entry: ExportQueueEntry): VideoExportJob {
  const { job, runningSince } = entry;
  if (runningSince === undefined) return { ...job };
  const end = job.endedAt ? Date.parse(job.endedAt) : Date.now();
  const elapsedSec = Math.max(0, Math.round((end - runningSince) / 1000));
  const remainingSec =
    job.status === 'running' && job.progress >= 0.03
      ? Math.max(0, Math.round((elapsedSec * (1 - job.progress)) / job.progress))
      : undefined;
  return { ...job, elapsedSec, ...(remainingSec !== undefined ? { remainingSec } : {}) };
}

interface ExportIndexEntry {
  sha256: string;
  size: number;
  projectId: string;
  at: string;
}
const MAX_EXPORT_INDEX = 300;

interface ExportQueueEntry {
  job: VideoExportJob;
  request: VideoExportRequest;
  cancelled: boolean;
  /** When the engine started on it (Date.now()); the time in the queue does not count. */
  runningSince?: number;
  resolveWait: (job: VideoExportJob) => void;
  promise: Promise<VideoExportJob>;
}

export interface VideoStudioServiceDeps {
  dataDir: string;
  projects: VideoProjects;
  engine: VideoEngineBackend;
  mediaTokens: VideoMediaTokenRegistry;
  /** Directory where visual observation PNGs are saved (computer.imageDir). */
  imageDir: string;
  /** Read VM/artifact file into bytes or temp path. */
  readWorkspaceFile?: (botId: string, path: string) => Promise<{ bytes: Buffer; name: string; resolvedPath?: string }>;
  /** Read attachment bytes by ID. */
  readAttachment?: (attachmentId: string) => { bytes: Buffer; name: string; mime?: string };
  /** Import an exported file as a chat attachment for a bot. */
  importAttachmentForBot?: (botId: string, name: string, bytes: Buffer, sourcePath?: string) => { id: string };
  /** Resolve a host path with permission checks if applicable. */
  resolveHostPath?: (rawPath: string) => string;
  /** Notify UI state listeners on project/export changes. */
  changed?: () => void;
  /** File dialogs for importing media and choosing where exports go; Electron's own by default. */
  dialogs?: VideoStudioDialogs;
  /** Speech recognition for auto_captions; without it auto_captions fails. */
  speech?: CaptionSpeech;
  /** The system's audio decoder, for the sound of video and compressed audio files (auto_captions). */
  decodeAudio?: DecodeAudio;
}

function extForExportFormat(format: VideoExportFormat): string {
  switch (format) {
    case 'mp4':
      return '.mp4';
    case 'webm':
      return '.webm';
    case 'wav':
      return '.wav';
    case 'gif':
      return '.gif';
    case 'png':
      return '.png';
    case 'jpeg':
      return '.jpg';
    case 'webp':
      return '.webp';
    case 'srt':
      return '.srt';
    case 'vtt':
      return '.vtt';
  }
}

function importSourceFor(source: VideoMediaSourceRef): VideoAssetImportExtendedInput['source'] {
  if (source.kind === 'host') {
    if (!source.path) throw new AppError('video.invalid_operation', '缺少 path');
    return { kind: 'host', path: source.path };
  }
  if (source.kind === 'workspace' || source.kind === 'artifact') {
    if (!source.botId || !source.path) throw new AppError('video.invalid_operation', '缺少 botId 或 path');
    return { kind: source.kind, botId: source.botId, path: source.path };
  }
  if (!source.attachmentId) throw new AppError('video.invalid_operation', '缺少 attachmentId');
  return { kind: 'attachment', attachmentId: source.attachmentId };
}

const ASPECT_PRESETS = Object.keys(VIDEO_ASPECT_DIMENSIONS) as Exclude<VideoAspectPreset, 'custom'>[];

/** Canvas that keeps a source's size, orientation and frame rate; empty when the source has no picture size. */
function canvasForMedia(
  probe: Pick<VideoMediaProbe, 'width' | 'height' | 'fps'> | undefined,
): Pick<VideoProjectCreateInput, 'aspect' | 'width' | 'height' | 'fps'> {
  if (!probe?.width || !probe.height) return {};
  // A source larger than the canvas allows is scaled down whole, keeping its shape. Encoders need even sizes.
  const scale = Math.min(1, 8192 / Math.max(probe.width, probe.height));
  const width = Math.max(16, Math.round((probe.width * scale) / 2) * 2);
  const height = Math.max(16, Math.round((probe.height * scale) / 2) * 2);
  const aspect =
    ASPECT_PRESETS.find((key) => {
      const preset = VIDEO_ASPECT_DIMENSIONS[key];
      return Math.abs(width / height - preset.width / preset.height) < 0.01;
    }) ?? 'custom';
  const fps = probe.fps && probe.fps >= 1 && probe.fps <= 120 ? probe.fps : undefined;
  return { aspect, width, height, ...(fps ? { fps } : {}) };
}

export class VideoStudioService {
  private readonly posterDir: string;
  private readonly posterMemory = new Map<string, CachedPosterDiskEntry>();
  private readonly jobs = new Map<string, ExportQueueEntry>();
  /** Finished video exports by content, so opening one of them in the editor opens its project. */
  private readonly exportIndexFile: string;
  private readonly queue: ExportQueueEntry[] = [];
  private runningJob?: ExportQueueEntry;
  private cachedCapabilities?: EngineCapabilitiesResult;
  private readonly media: VideoStudioMedia;

  constructor(private readonly deps: VideoStudioServiceDeps) {
    this.exportIndexFile = join(deps.dataDir, 'video-export-index.json');
    this.posterDir = join(deps.dataDir, 'video-posters');
    mkdirSync(this.posterDir, { recursive: true });
    this.media = new VideoStudioMedia({
      projects: deps.projects,
      engine: deps.engine,
      ...(deps.dialogs ? { dialogs: deps.dialogs } : {}),
    });
  }

  get projects(): VideoProjects {
    return this.deps.projects;
  }

  get mediaTokens(): VideoMediaTokenRegistry {
    return this.deps.mediaTokens;
  }

  listProjects(filter?: { botId?: string; sessionId?: string }): VideoProjectSummary[] {
    return this.deps.projects.list(filter);
  }

  hasProjectsForBot(botId: string): boolean {
    return this.deps.projects.list({ botId }).length > 0;
  }

  getProject(id: string): VideoProjectDetail {
    return this.deps.projects.get(id);
  }

  createProject(input: VideoProjectCreateInput): VideoProjectDetail {
    const project = this.deps.projects.create(input);
    this.deps.changed?.();
    return project;
  }

  /**
   * An imported video or sound whose own analysis failed (a long file runs out of time) takes what the first look at
   * its source found: its length and whether it has sound. Without a length it cannot be placed, so that fails.
   */
  private withSourceProbe(
    projectId: string,
    asset: VideoAssetInfo,
    probe: VideoMediaProbe | undefined,
  ): VideoAssetInfo {
    if ((asset.kind !== 'video' && asset.kind !== 'audio') || asset.durationUs) return asset;
    const probed = probe?.durationUs
      ? this.deps.projects.updateAssetProbe(projectId, asset.id, probe).assets.find((item) => item.id === asset.id)
      : undefined;
    if (!probed?.durationUs) {
      throw new AppError('video.probe_failed', '无法读取这个文件的时长：格式可能不受支持，或视频引擎没有启动');
    }
    return probed;
  }

  /** What a source is, read before it is imported; undefined when it cannot be read. */
  private async probeSource(source: VideoMediaSourceRef): Promise<VideoMediaProbe | undefined> {
    try {
      return await this.analyzeMedia({ source });
    } catch {
      return undefined;
    }
  }

  /**
   * Starts a project for editing an existing video, audio file or image: the canvas keeps the source's size and frame
   * rate (explicit `canvas` values win), the picture goes on the main video track and the sound on the voice track.
   */
  async createProjectFromMedia(input: {
    source: VideoMediaSourceRef;
    title?: string;
    botId?: string;
    sessionId?: string;
    canvas?: Omit<VideoProjectCreateInput, 'title' | 'botId' | 'sessionId'>;
  }): Promise<VideoProjectDetail> {
    const { source, canvas } = input;
    const probe = await this.probeSource(source);
    // A chosen aspect sets the canvas shape; the source then only lends its frame rate.
    const { width: _width, height: _height, aspect: _aspect, ...sourceRate } = canvasForMedia(probe);
    const fromSource =
      canvas?.aspect && canvas.aspect !== 'custom' && canvas.width === undefined && canvas.height === undefined
        ? sourceRate
        : canvasForMedia(probe);
    const project = this.createProject({
      title: input.title || (source.path ? basename(source.path, extname(source.path)) : 'Video Project'),
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...fromSource,
      ...canvas,
    });
    try {
      const imported = await this.importAsset({
        projectId: project.id,
        source: importSourceFor(source),
        analyze: true,
      });
      const asset = this.withSourceProbe(project.id, imported.asset, probe);
      const operations: VideoEditRequest['operations'] = [];
      if (asset.kind !== 'audio') {
        operations.push({ op: 'add_clip', trackId: STANDARD_TRACK_IDS.videoMain, assetId: asset.id, startUs: 0 });
      }
      if (asset.kind === 'audio' || (asset.kind === 'video' && asset.hasAudio)) {
        operations.push({
          op: 'add_clip',
          trackId: STANDARD_TRACK_IDS.audioVoice,
          assetId: asset.id,
          kind: 'audio',
          startUs: 0,
        });
      }
      const edited = await this.editProject({
        projectId: project.id,
        operations,
        historyLabel: 'Promote media to project',
      });
      return edited.project;
    } catch (error) {
      this.deleteProject(project.id);
      throw error;
    }
  }

  deleteProject(id: string): void {
    this.deps.projects.delete(id);
    this.deps.changed?.();
  }

  private readExportIndex(): ExportIndexEntry[] {
    try {
      const entries: unknown = JSON.parse(readFileSync(this.exportIndexFile, 'utf8'));
      return Array.isArray(entries)
        ? entries.filter(
            (entry): entry is ExportIndexEntry =>
              typeof entry?.sha256 === 'string' &&
              typeof entry.size === 'number' &&
              typeof entry.projectId === 'string',
          )
        : [];
    } catch {
      return [];
    }
  }

  private async rememberExport(projectId: string, outputPath: string): Promise<void> {
    try {
      const { hash, size } = await sha256File(outputPath);
      const entries = this.readExportIndex().filter((entry) => entry.sha256 !== hash);
      atomicJson(
        this.exportIndexFile,
        [{ sha256: hash, size, projectId, at: new Date().toISOString() }, ...entries].slice(0, MAX_EXPORT_INDEX),
      );
    } catch {
      // Only a shortcut for reopening the project is lost.
    }
  }

  /**
   * The project a video was exported from, when the file is exactly one of its exports (sizes first, so most files
   * are never read). A Bot only gets its own projects back.
   */
  private async exportedProject(source: VideoMediaSourceRef, botId: string | undefined) {
    const entries = this.readExportIndex();
    if (!entries.length) return undefined;
    let size: number;
    let digest: () => Promise<string>;
    if (source.kind === 'attachment') {
      if (!source.attachmentId || !this.deps.readAttachment) return undefined;
      const { bytes } = this.deps.readAttachment(source.attachmentId);
      size = bytes.byteLength;
      digest = async () => createHash('sha256').update(bytes).digest('hex');
    } else if (source.kind === 'host' && source.path) {
      const full = this.deps.resolveHostPath ? this.deps.resolveHostPath(source.path) : resolve(source.path);
      size = statSync(full).size;
      digest = async () => (await sha256File(full)).hash;
    } else if ((source.kind === 'workspace' || source.kind === 'artifact') && source.botId && source.path) {
      if (!this.deps.readWorkspaceFile) return undefined;
      const file = await this.deps.readWorkspaceFile(source.botId, source.path);
      size = file.bytes.byteLength;
      digest = async () => createHash('sha256').update(file.bytes).digest('hex');
    } else return undefined;
    const candidates = entries.filter((entry) => entry.size === size);
    if (!candidates.length) return undefined;
    const hash = await digest();
    for (const entry of candidates) {
      if (entry.sha256 !== hash) continue;
      try {
        const project = this.deps.projects.get(entry.projectId);
        if (!botId || !project.botId || project.botId === botId) return project;
      } catch {
        // The project has since been deleted.
      }
    }
    return undefined;
  }

  listExportsForProject(projectId: string): VideoExportJob[] {
    return [...this.jobs.values()]
      .filter((entry) => entry.job.projectId === projectId)
      .map((entry) => ({ ...entry.job }))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async importAsset(
    input: VideoAssetImportExtendedInput,
  ): Promise<{ asset: VideoAssetInfo; project: VideoProjectDetail }> {
    const imported = await this.deps.projects.importAsset(input);
    if (input.analyze !== false && imported.asset.kind !== 'font' && imported.asset.kind !== 'image-sequence') {
      const waveform = imported.asset.kind === 'audio' || imported.asset.kind === 'video';
      try {
        await this.analyzeProjectAsset(input.projectId, imported.asset.id, { includeWaveform: waveform });
      } catch {
        // The waveform pass reads the whole file and is the part a long one runs out of time on; without it the
        // asset still learns its length, size and sound. Failing that the import stands, unanalysed (an engine that
        // is not running, as in headless tests).
        if (waveform) await this.analyzeProjectAsset(input.projectId, imported.asset.id).catch(() => undefined);
      }
    }
    const project = this.deps.projects.get(input.projectId);
    const asset = project.assets.find((a) => a.id === imported.asset.id) ?? imported.asset;
    this.deps.changed?.();
    return { asset, project };
  }

  private async analyzeProjectAsset(
    projectId: string,
    assetId: string,
    options: {
      includeWaveform?: boolean;
      detectSilence?: boolean;
      detectBeats?: boolean;
      measureLoudness?: boolean;
    } = {},
  ): Promise<VideoMediaProbe> {
    const resolved = this.deps.projects.resolveAssetPath(projectId, assetId);
    const url = this.deps.projects.assetUrl(projectId, assetId);
    const size = statSync(resolved.path).size;
    const probe = await this.deps.engine.analyzeMedia({
      url,
      mimeType: resolved.mimeType,
      byteLength: size,
      includeWaveform: options.includeWaveform,
      detectSilence: options.detectSilence,
      detectBeats: options.detectBeats,
      measureLoudness: options.measureLoudness,
    });
    this.deps.projects.updateAssetProbe(projectId, assetId, probe);
    return probe;
  }

  /**
   * Applies an edit request. A video's picture and its sound are linked in the document, so edits to one reach the
   * other there. auto_captions runs first: the speech it recognizes becomes import_subtitles in its place.
   */
  async editProject(
    input: VideoEditRequest,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<VideoEditResult> {
    const request = { ...input, operations: [...input.operations] };
    const captionWarnings: string[] = [];
    if (request.operations.some((op) => op.op === 'auto_captions')) {
      request.operations = await this.expandAutoCaptions(request, signal, captionWarnings);
      if (!request.operations.length) {
        const project = this.deps.projects.get(request.projectId);
        return { project, revision: project.revision, applied: 0, warnings: captionWarnings };
      }
    }
    // Auto-run silence / beat analysis if requested operations rely on probe metadata that hasn't been gathered yet
    const needsSilence = request.operations.some((op) => op.op === 'remove_silence');
    const needsBeats = request.operations.some((op) => op.op === 'snap_to_beats');
    if (needsSilence || needsBeats) {
      try {
        const detail = this.deps.projects.get(request.projectId);
        const clipById = new Map(detail.tracks.flatMap((t) => t.clips.map((c) => [c.id, c])));
        const assetIdsToAnalyze = new Set<string>();
        for (const op of request.operations) {
          if (op.op === 'remove_silence') {
            const clip = clipById.get(op.clipId);
            if (clip?.assetId && !this.deps.projects.getAssetProbe(request.projectId, clip.assetId)?.silences) {
              assetIdsToAnalyze.add(clip.assetId);
            }
          } else if (op.op === 'snap_to_beats') {
            if (op.audioClipId) {
              const clip = clipById.get(op.audioClipId);
              if (clip?.assetId && !this.deps.projects.getAssetProbe(request.projectId, clip.assetId)?.beats) {
                assetIdsToAnalyze.add(clip.assetId);
              }
            } else {
              for (const track of detail.tracks) {
                if (track.kind !== 'audio') continue;
                if (op.audioTrackId && track.id !== op.audioTrackId) continue;
                for (const clip of track.clips) {
                  if (clip.assetId && !this.deps.projects.getAssetProbe(request.projectId, clip.assetId)?.beats) {
                    assetIdsToAnalyze.add(clip.assetId);
                  }
                }
              }
            }
          }
        }
        // The analysis is this edit's own groundwork: a caller that had the latest revision still has it after.
        const upToDate = request.expectedRevision === undefined || request.expectedRevision === detail.revision;
        for (const assetId of assetIdsToAnalyze) {
          await this.analyzeProjectAsset(request.projectId, assetId, {
            detectSilence: needsSilence,
            detectBeats: needsBeats,
          });
        }
        if (upToDate && request.expectedRevision !== undefined) {
          request.expectedRevision = this.deps.projects.get(request.projectId).revision;
        }
      } catch {
        // Proceed even if engine analysis fails; edit() will emit a clean warning if no silences/beats exist
      }
    }

    const result = this.deps.projects.edit(request);
    this.deps.changed?.();
    if (!captionWarnings.length) return result;
    return { ...result, warnings: [...captionWarnings, ...(result.warnings ?? [])] };
  }

  /** Each auto_captions operation as the import_subtitles of what it recognizes (or nothing, with a warning). */
  private async expandAutoCaptions(
    request: VideoEditRequest,
    signal: AbortSignal,
    warnings: string[],
  ): Promise<VideoEditRequest['operations']> {
    const { speech, decodeAudio } = this.deps;
    if (!speech) throw new AppError('video.speech_unavailable', '自动字幕需要语音识别，这里不可用');
    const detail = this.deps.projects.get(request.projectId);
    const operations: VideoEditRequest['operations'] = [];
    for (const op of request.operations) {
      if (op.op !== 'auto_captions') {
        operations.push(op);
        continue;
      }
      const cues = await recognizeCaptions(
        op,
        detail,
        {
          speech,
          ...(decodeAudio ? { decodeAudio } : {}),
          assetPath: (assetId) => this.deps.projects.resolveAssetPath(request.projectId, assetId).path,
        },
        signal,
        warnings,
      );
      if (!cues.length) continue;
      operations.push({
        op: 'import_subtitles',
        format: 'cues',
        cues,
        ...(op.replaceExisting ? { replaceExisting: true } : {}),
        ...(op.box ? { box: op.box } : {}),
        ...(op.style ? { style: op.style } : {}),
      });
    }
    return operations;
  }

  async renderFrames(input: VideoProjectFrameInput): Promise<VideoProjectFrameResult> {
    if (!Array.isArray(input.timestampsUs) || input.timestampsUs.length === 0 || input.timestampsUs.length > 24) {
      throw new AppError('video.invalid_operation', 'timestampsUs 需提供 1–24 个时间点');
    }
    const { project, revision, assets } = this.deps.projects.readProjectJson(input.projectId);
    const assetRefs: Record<string, EngineAssetRef> = {};
    for (const [id, info] of Object.entries(assets)) {
      assetRefs[id] = { url: info.url, kind: info.kind, mime: info.mime };
    }
    const rendered = await this.deps.engine.renderFrames({
      projectJson: project,
      assets: assetRefs,
      timestampsUs: input.timestampsUs,
      maxWidth: input.maxWidth ?? 640,
      contactSheet: false,
    });
    if (rendered.frames[0]?.dataUrl) {
      this.deps.projects.setProjectPoster(input.projectId, rendered.frames[0].dataUrl);
    }
    return {
      projectId: input.projectId,
      revision,
      frames: rendered.frames,
    };
  }

  async renderContactSheet(input: { projectId: string; timestampsUs: number[]; maxWidth?: number }): Promise<{
    projectId: string;
    revision: string;
    image: ScreenReference;
    frameCount: number;
    timestampsSec: number[];
  }> {
    if (!Array.isArray(input.timestampsUs) || input.timestampsUs.length === 0 || input.timestampsUs.length > 9) {
      throw new AppError('video.invalid_operation', 'timestamps 需提供 1–9 个时间点');
    }
    const { project, revision, assets } = this.deps.projects.readProjectJson(input.projectId);
    const assetRefs: Record<string, EngineAssetRef> = {};
    for (const [id, info] of Object.entries(assets)) {
      assetRefs[id] = { url: info.url, kind: info.kind, mime: info.mime };
    }
    const rendered = await this.deps.engine.renderFrames({
      projectJson: project,
      assets: assetRefs,
      timestampsUs: input.timestampsUs,
      maxWidth: input.maxWidth ?? 480,
      contactSheet: true,
    });
    if (!rendered.contactSheetPng || !rendered.contactSheetWidth || !rendered.contactSheetHeight) {
      throw new AppError('video.export_failed', '未能渲染预览帧拼图');
    }

    const outDir = join(this.deps.imageDir, 'video-frames');
    mkdirSync(outDir, { recursive: true });
    const id = randomUUID();
    writeFileSync(join(outDir, `${id}.png`), rendered.contactSheetPng);

    if (rendered.frames[0]?.dataUrl) {
      this.deps.projects.setProjectPoster(input.projectId, rendered.frames[0].dataUrl);
    }

    return {
      projectId: input.projectId,
      revision,
      image: {
        id,
        width: rendered.contactSheetWidth,
        height: rendered.contactSheetHeight,
      },
      frameCount: rendered.frames.length,
      timestampsSec: rendered.frames.map((f) => Number((f.timeUs / 1_000_000).toFixed(3))),
    };
  }

  startExport(request: VideoExportRequest): VideoExportJob {
    validateExportRequest(request);
    // Validate project exists up front
    const detail = this.deps.projects.get(request.projectId);
    const jobId = `exp_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const quality = request.quality ?? 'standard';
    const job: VideoExportJob = {
      id: jobId,
      projectId: request.projectId,
      status: 'queued',
      format: request.format,
      quality,
      progress: 0,
      stage: 'queued',
      startedAt: new Date().toISOString(),
    };
    let resolveWait!: (j: VideoExportJob) => void;
    const promise = new Promise<VideoExportJob>((resolveFn) => {
      resolveWait = resolveFn;
    });
    const entry: ExportQueueEntry = {
      job,
      request: { ...request, quality },
      cancelled: false,
      resolveWait,
      promise,
    };
    this.jobs.set(jobId, entry);
    this.queue.push(entry);
    void detail;
    this.deps.changed?.();
    this.drainExportQueue();
    return { ...job };
  }

  waitForExport(jobId: string): Promise<VideoExportJob | null> {
    const entry = this.jobs.get(jobId);
    return entry ? entry.promise : Promise.resolve(null);
  }

  exportStatus(jobId: string): VideoExportJob | null {
    const entry = this.jobs.get(jobId);
    return entry ? exportJobView(entry) : null;
  }

  cancelExport(jobId: string): void {
    const entry = this.jobs.get(jobId);
    if (!entry) return;
    if (entry.job.status === 'completed' || entry.job.status === 'failed' || entry.job.status === 'cancelled') return;
    entry.cancelled = true;
    // The engine stops at its next frame; until then the job shows it is stopping rather than still exporting.
    entry.job.stage = 'cancelling';
    if (entry.job.status === 'queued') {
      const idx = this.queue.indexOf(entry);
      if (idx >= 0) this.queue.splice(idx, 1);
      entry.job.status = 'cancelled';
      entry.job.stage = 'cancelled';
      entry.job.endedAt = new Date().toISOString();
      entry.resolveWait({ ...entry.job });
      this.deps.changed?.();
      return;
    }
    this.deps.engine.cancelExport(jobId);
  }

  private drainExportQueue(): void {
    if (this.runningJob || this.queue.length === 0) return;
    const next = this.queue.shift()!;
    if (next.cancelled) {
      this.drainExportQueue();
      return;
    }
    this.runningJob = next;
    void this.runExportEntry(next).finally(() => {
      if (this.runningJob === next) this.runningJob = undefined;
      this.drainExportQueue();
    });
  }

  private async runExportEntry(entry: ExportQueueEntry): Promise<void> {
    const { job, request } = entry;
    job.status = 'running';
    job.stage = 'preparing';
    entry.runningSince = Date.now();
    this.deps.changed?.();

    try {
      const detail = this.deps.projects.get(request.projectId);
      const { project, assets } = this.deps.projects.readProjectJson(request.projectId);
      const assetRefs: Record<string, EngineAssetRef> = {};
      for (const [id, info] of Object.entries(assets)) {
        assetRefs[id] = { url: info.url, kind: info.kind, mime: info.mime };
      }

      const defaultName = `${detail.title.replace(/[^A-Za-z0-9\u4e00-\u9fff._-]+/g, '_').slice(0, 60) || 'video'}-${job.id}${extForExportFormat(request.format)}`;
      const outputPath = request.outputPath
        ? this.deps.resolveHostPath
          ? this.deps.resolveHostPath(request.outputPath)
          : resolve(request.outputPath)
        : join(this.deps.projects.exportsDir(request.projectId), defaultName);

      const sequence = (project as AelionProject).sequences[(project as AelionProject).settings.defaultSequenceId];
      if (!sequence) throw new AppError('video.invalid_operation', '项目缺少主序列');
      const plan = planVideoExport(request, {
        width: sequence.format.width,
        height: sequence.format.height,
        frameRate: sequence.format.frameRate,
        durationUs: detail.durationUs,
      });
      const res =
        request.format === 'srt' || request.format === 'vtt'
          ? this.writeCaptions(project as AelionProject, request.format, plan.range, outputPath)
          : await this.deps.engine.exportProjectToFile({
              jobId: job.id,
              projectJson: scaleProjectForExport(project as AelionProject, plan.width, plan.height, plan.frameRate),
              assets: assetRefs,
              format: request.format,
              quality: request.quality ?? 'standard',
              outputPath,
              ...(plan.candidates.length ? { candidates: plan.candidates } : {}),
              ...(plan.timeUs !== undefined ? { timeUs: plan.timeUs } : {}),
              ...(plan.stillQuality !== undefined ? { stillQuality: plan.stillQuality } : {}),
              ...(plan.range ? { range: plan.range } : {}),
              onProgress: (evt) => {
                job.progress = Math.max(0, Math.min(1, evt.progress));
                if (!entry.cancelled) job.stage = evt.stage;
                this.deps.changed?.();
              },
            });

      job.format = res.negotiatedFormat;
      job.negotiatedCodec = res.negotiatedCodec;
      job.outputPath = res.outputPath;
      job.progress = 1;
      job.stage = 'completed';
      job.status = 'completed';
      job.endedAt = new Date().toISOString();
      if (job.format === 'mp4' || job.format === 'webm') void this.rememberExport(request.projectId, res.outputPath);

      if (request.attachToChat && detail.botId && this.deps.importAttachmentForBot) {
        try {
          const st = statSync(res.outputPath);
          if (st.size <= 100 * 1024 * 1024) {
            const bytes = readFileSync(res.outputPath);
            const att = this.deps.importAttachmentForBot(detail.botId, basename(res.outputPath), bytes, res.outputPath);
            job.artifactId = att.id;
          }
        } catch {
          // Export still succeeded on disk even if attachment copy skipped
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (entry.cancelled || /abort|cancel/i.test(msg)) {
        job.status = 'cancelled';
        job.stage = 'cancelled';
      } else {
        job.status = 'failed';
        job.stage = 'failed';
        job.error = msg;
      }
      job.endedAt = new Date().toISOString();
    }

    this.deps.changed?.();
    entry.resolveWait(exportJobView(entry));
  }

  /** SRT and WebVTT need no engine: the caption clips are written out directly. */
  private writeCaptions(
    project: AelionProject,
    format: 'srt' | 'vtt',
    range: { startUs: number; endUs: number } | undefined,
    outputPath: string,
  ): { negotiatedFormat: VideoExportFormat; negotiatedCodec: string; bytesWritten: number; outputPath: string } {
    const { text, cueCount } = serializeCaptions(project, format, range);
    if (cueCount === 0) throw new AppError('video.invalid_operation', '时间线上没有字幕可导出');
    const bytes = Buffer.from(text, 'utf8');
    mkdirSync(join(outputPath, '..'), { recursive: true });
    writeFileSync(outputPath, bytes);
    return {
      negotiatedFormat: format,
      negotiatedCodec: format === 'srt' ? 'subrip' : 'webvtt',
      bytesWritten: bytes.length,
      outputPath,
    };
  }

  private async resolveSourceToToken(source: VideoMediaSourceRef): Promise<{
    url: string;
    mimeType: string;
    byteLength: number;
    cacheKey: string;
    release: () => void;
    hostPath?: string;
    name: string;
  }> {
    if (source.kind === 'host') {
      if (!source.path) throw new AppError('video.invalid_operation', '缺少本机文件路径');
      const full = this.deps.resolveHostPath ? this.deps.resolveHostPath(source.path) : resolve(source.path);
      if (!existsSync(full)) throw new AppError('video.asset_not_found', `文件不存在：${source.path}`);
      const st = statSync(full);
      const { mime } = inferMediaKindAndMime(full);
      const reg = this.deps.mediaTokens.registerFile(full, mime);
      const key = createHash('sha256')
        .update(`host:${full}:${st.size}:${Math.floor(st.mtimeMs)}`)
        .digest('hex');
      return {
        url: reg.url,
        mimeType: mime,
        byteLength: st.size,
        cacheKey: key,
        release: reg.release,
        hostPath: full,
        name: basename(full),
      };
    }
    if (source.kind === 'workspace' || source.kind === 'artifact') {
      if (!source.botId || !source.path) throw new AppError('video.invalid_operation', '缺少 botId 或 path');
      if (!this.deps.readWorkspaceFile) throw new AppError('video.invalid_operation', '工作区文件服务尚未就绪');
      const file = await this.deps.readWorkspaceFile(source.botId, source.path);
      const { mime } = inferMediaKindAndMime(file.name);
      const reg =
        file.resolvedPath && existsSync(file.resolvedPath)
          ? this.deps.mediaTokens.registerFile(file.resolvedPath, mime)
          : this.deps.mediaTokens.registerBuffer(file.bytes, mime);
      const hash = createHash('sha256').update(file.bytes).digest('hex');
      return {
        url: reg.url,
        mimeType: mime,
        byteLength: file.bytes.byteLength,
        cacheKey: `ws_${hash}`,
        release: reg.release,
        hostPath: file.resolvedPath,
        name: file.name,
      };
    }
    if (source.kind === 'attachment') {
      if (!source.attachmentId) throw new AppError('video.invalid_operation', '缺少 attachmentId');
      if (!this.deps.readAttachment) throw new AppError('video.invalid_operation', '附件服务尚未就绪');
      const att = this.deps.readAttachment(source.attachmentId);
      const { mime } = inferMediaKindAndMime(att.name, att.mime);
      const reg = this.deps.mediaTokens.registerBuffer(att.bytes, mime);
      const key = createHash('sha256').update(`att:${source.attachmentId}:${att.bytes.byteLength}`).digest('hex');
      return {
        url: reg.url,
        mimeType: mime,
        byteLength: att.bytes.byteLength,
        cacheKey: key,
        release: reg.release,
        name: att.name,
      };
    }
    throw new AppError('video.invalid_operation', '不支持的媒体来源');
  }

  async analyzeMedia(input: VideoMediaAnalyzeInput): Promise<VideoMediaProbe> {
    const resolved = await this.resolveSourceToToken(input.source);
    try {
      const probe = await this.deps.engine.analyzeMedia({
        url: resolved.url,
        mimeType: resolved.mimeType,
        byteLength: resolved.byteLength,
        includeFilmstrip: input.includeFilmstrip,
        filmstripCount: input.filmstripCount,
        includeWaveform: input.includeWaveform,
        waveformPoints: input.waveformPoints,
        detectSilence: input.detectSilence,
        detectBeats: input.detectBeats,
        measureLoudness: input.measureLoudness,
      });
      if (probe.posterDataUrl) {
        this.writePosterCache(resolved.cacheKey, {
          posterDataUrl: probe.posterDataUrl,
          durationSec: probe.durationUs ? Number((probe.durationUs / 1_000_000).toFixed(3)) : undefined,
          width: probe.width,
          height: probe.height,
          hasAudio: probe.hasAudio,
        });
      }
      return {
        ...probe,
        ...(input.source.path ? { path: input.source.path } : {}),
        ...(input.source.attachmentId ? { attachmentId: input.source.attachmentId } : {}),
      };
    } finally {
      resolved.release();
    }
  }

  private safeCacheKey(key: string): string {
    return key.replace(/[^A-Za-z0-9_-]/g, '_');
  }

  private readPosterCache(rawKey: string): VideoMediaPosterResult | undefined {
    const key = this.safeCacheKey(rawKey);
    const mem = this.posterMemory.get(key);
    if (mem) {
      mem.accessedAt = Date.now();
      return {
        posterDataUrl: mem.posterDataUrl,
        ...(mem.durationSec !== undefined ? { durationSec: mem.durationSec } : {}),
        ...(mem.width !== undefined ? { width: mem.width } : {}),
        ...(mem.height !== undefined ? { height: mem.height } : {}),
        ...(mem.hasAudio !== undefined ? { hasAudio: mem.hasAudio } : {}),
      };
    }
    const file = join(this.posterDir, `${key}.json`);
    if (!existsSync(file)) return undefined;
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as CachedPosterDiskEntry;
      if (!parsed?.posterDataUrl) return undefined;
      parsed.accessedAt = Date.now();
      this.posterMemory.set(key, parsed);
      return {
        posterDataUrl: parsed.posterDataUrl,
        ...(parsed.durationSec !== undefined ? { durationSec: parsed.durationSec } : {}),
        ...(parsed.width !== undefined ? { width: parsed.width } : {}),
        ...(parsed.height !== undefined ? { height: parsed.height } : {}),
        ...(parsed.hasAudio !== undefined ? { hasAudio: parsed.hasAudio } : {}),
      };
    } catch {
      return undefined;
    }
  }

  private writePosterCache(rawKey: string, value: VideoMediaPosterResult): void {
    const key = this.safeCacheKey(rawKey);
    const entry: CachedPosterDiskEntry = { ...value, key, accessedAt: Date.now() };
    this.posterMemory.set(key, entry);
    try {
      writeFileSync(join(this.posterDir, `${key}.json`), JSON.stringify(entry), 'utf8');
      this.prunePosterCache();
    } catch {
      // Cache write failure is non-fatal
    }
  }

  private prunePosterCache(): void {
    try {
      const files = readdirSync(this.posterDir).filter((f) => f.endsWith('.json'));
      if (files.length <= MAX_POSTER_CACHE_ENTRIES) return;
      const stats = files
        .map((f) => {
          const p = join(this.posterDir, f);
          return { p, key: f.slice(0, -5), mtime: statSync(p).mtimeMs };
        })
        .sort((a, b) => a.mtime - b.mtime);
      for (const old of stats.slice(0, stats.length - MAX_POSTER_CACHE_ENTRIES)) {
        this.posterMemory.delete(old.key);
        try {
          unlinkSync(old.p);
        } catch {}
      }
    } catch {}
  }

  getCachedMediaMetaForFile(filePath: string): VideoMediaPosterResult | undefined {
    try {
      if (!existsSync(filePath)) return undefined;
      const st = statSync(filePath);
      const key = createHash('sha256')
        .update(`host:${filePath}:${st.size}:${Math.floor(st.mtimeMs)}`)
        .digest('hex');
      return this.readPosterCache(key);
    } catch {
      return undefined;
    }
  }

  /** A still for showing (WebP); `png` asks for a lossless one, for a frame saved as a file. */
  async mediaPoster(
    input: VideoMediaPosterInput,
    options: { png?: boolean } = {},
  ): Promise<VideoMediaPosterResult | null> {
    const resolved = await this.resolveSourceToToken(input.source);
    const cacheKey =
      input.timeSec === undefined && (input.maxWidth === undefined || input.maxWidth === 480) && !options.png
        ? resolved.cacheKey
        : createHash('sha256')
            .update(
              `${resolved.cacheKey}:${input.timeSec ?? 'auto'}:${input.maxWidth ?? 480}${options.png ? ':png' : ''}`,
            )
            .digest('hex');
    const cached = this.readPosterCache(cacheKey);
    if (cached) {
      resolved.release();
      return cached;
    }
    try {
      const probe = await this.deps.engine.analyzeMedia({
        url: resolved.url,
        mimeType: resolved.mimeType,
        byteLength: resolved.byteLength,
        posterTimeSec: input.timeSec,
        maxPosterWidth: input.maxWidth ?? 480,
        ...(options.png ? { posterType: 'png' as const } : {}),
      });
      if (!probe.posterDataUrl) return null;
      const result: VideoMediaPosterResult = {
        posterDataUrl: probe.posterDataUrl,
        ...(probe.durationUs ? { durationSec: Number((probe.durationUs / 1_000_000).toFixed(3)) } : {}),
        ...(probe.width !== undefined ? { width: probe.width } : {}),
        ...(probe.height !== undefined ? { height: probe.height } : {}),
        hasAudio: probe.hasAudio,
      };
      this.writePosterCache(cacheKey, result);
      return result;
    } catch {
      return null;
    } finally {
      resolved.release();
    }
  }

  async quickEdit(request: VideoQuickEditRequest): Promise<VideoQuickEditResult> {
    const { source, edit } = request;

    if (edit.action === 'promote_to_project') {
      const botId = edit.botId ?? source.botId;
      const exported = await this.exportedProject(source, botId).catch(() => undefined);
      if (exported) return { action: 'promote_to_project', project: exported, fromExport: true };
      const project = await this.createProjectFromMedia({
        source,
        ...(edit.title ? { title: edit.title } : {}),
        ...((edit.botId ?? source.botId) ? { botId: edit.botId ?? source.botId } : {}),
        ...(edit.sessionId ? { sessionId: edit.sessionId } : {}),
      });
      return { action: 'promote_to_project', project };
    }

    if (edit.action === 'capture_frame') {
      const poster = await this.mediaPoster({ source, timeSec: edit.timeSec, maxWidth: 1920 }, { png: true });
      if (!poster) throw new AppError('video.export_failed', '未能提取视频帧');
      let outputPath: string | undefined;
      if (edit.outputPath) {
        const resolvedOut = this.deps.resolveHostPath
          ? this.deps.resolveHostPath(edit.outputPath)
          : resolve(edit.outputPath);
        mkdirSync(join(resolvedOut, '..'), { recursive: true });
        const b64 = poster.posterDataUrl.replace(/^data:image\/\w+;base64,/, '');
        writeFileSync(resolvedOut, Buffer.from(b64, 'base64'));
        outputPath = resolvedOut;
      }
      return { action: 'capture_frame', outputPath, posterDataUrl: poster.posterDataUrl };
    }

    // For trim / remove_silence: create a temporary project, edit, export, and clean up temp project
    const probe = await this.probeSource(source);
    const tmpProject = this.deps.projects.create({
      title: `quick-${edit.action}`,
      botId: source.botId,
      ...canvasForMedia(probe),
    });
    try {
      const imported = await this.importAsset({
        projectId: tmpProject.id,
        source: importSourceFor(source),
        analyze: true,
      });
      const asset = this.withSourceProbe(tmpProject.id, imported.asset, probe);
      const durationUs = asset.durationUs ?? 0;
      let removedSec: number | undefined;

      if (edit.action === 'trim') {
        const startUs = Math.max(0, Math.round(edit.startSec * 1_000_000));
        const endUs = Math.min(durationUs, Math.round(edit.endSec * 1_000_000));
        if (endUs <= startUs) throw new AppError('video.invalid_operation', '结束时间必须大于开始时间');
        const trimDur = endUs - startUs;
        const ops: VideoEditRequest['operations'] = [];
        if (asset.kind === 'audio') {
          ops.push({
            op: 'add_clip',
            trackId: STANDARD_TRACK_IDS.audioVoice,
            assetId: asset.id,
            kind: 'audio',
            startUs: 0,
            sourceStartUs: startUs,
            durationUs: trimDur,
          });
        } else {
          ops.push({
            op: 'add_clip',
            trackId: STANDARD_TRACK_IDS.videoMain,
            assetId: asset.id,
            startUs: 0,
            sourceStartUs: startUs,
            durationUs: trimDur,
          });
          if (asset.hasAudio) {
            ops.push({
              op: 'add_clip',
              trackId: STANDARD_TRACK_IDS.audioVoice,
              assetId: asset.id,
              kind: 'audio',
              startUs: 0,
              sourceStartUs: startUs,
              durationUs: trimDur,
            });
          }
        }
        await this.editProject({ projectId: tmpProject.id, operations: ops });
      } else {
        // remove_silence
        await this.analyzeProjectAsset(tmpProject.id, asset.id, { detectSilence: true });
        const ops: VideoEditRequest['operations'] = [];
        if (asset.kind === 'audio') {
          ops.push({
            op: 'add_clip',
            clipId: 'main_audio',
            trackId: STANDARD_TRACK_IDS.audioVoice,
            assetId: asset.id,
            kind: 'audio',
            startUs: 0,
          });
          ops.push({
            op: 'remove_silence',
            clipId: 'main_audio',
            thresholdDb: edit.thresholdDb,
            minimumSilenceUs: edit.minimumSilenceMs !== undefined ? edit.minimumSilenceMs * 1000 : undefined,
            paddingUs: edit.paddingMs !== undefined ? edit.paddingMs * 1000 : undefined,
          });
        } else {
          ops.push({
            op: 'add_clip',
            clipId: 'main_video',
            trackId: STANDARD_TRACK_IDS.videoMain,
            assetId: asset.id,
            startUs: 0,
          });
          ops.push({
            op: 'remove_silence',
            clipId: 'main_video',
            thresholdDb: edit.thresholdDb,
            minimumSilenceUs: edit.minimumSilenceMs !== undefined ? edit.minimumSilenceMs * 1000 : undefined,
            paddingUs: edit.paddingMs !== undefined ? edit.paddingMs * 1000 : undefined,
          });
          if (asset.hasAudio) {
            ops.push({
              op: 'add_clip',
              clipId: 'main_audio',
              trackId: STANDARD_TRACK_IDS.audioVoice,
              assetId: asset.id,
              kind: 'audio',
              startUs: 0,
            });
            ops.push({
              op: 'remove_silence',
              clipId: 'main_audio',
              thresholdDb: edit.thresholdDb,
              minimumSilenceUs: edit.minimumSilenceMs !== undefined ? edit.minimumSilenceMs * 1000 : undefined,
              paddingUs: edit.paddingMs !== undefined ? edit.paddingMs * 1000 : undefined,
            });
          }
        }
        const edited = await this.editProject({ projectId: tmpProject.id, operations: ops });
        removedSec = Math.max(0, Number(((durationUs - edited.project.durationUs) / 1_000_000).toFixed(3)));
      }

      const fmt = edit.format ?? (asset.kind === 'audio' ? 'wav' : 'mp4');
      const fallbackOut = join(
        this.deps.dataDir,
        'video-quick-exports',
        `${edit.action}-${randomUUID().slice(0, 8)}${extForExportFormat(fmt)}`,
      );
      const started = this.startExport({
        projectId: tmpProject.id,
        format: fmt,
        quality: edit.quality ?? 'standard',
        outputPath: edit.outputPath ?? fallbackOut,
      });
      const finished = (await this.waitForExport(started.id)) ?? started;
      if (finished.status !== 'completed') {
        throw new AppError('video.export_failed', finished.error || '快捷导出失败');
      }
      return {
        action: edit.action,
        outputPath: finished.outputPath,
        job: finished,
        ...(removedSec !== undefined ? { removedSec } : {}),
      };
    } finally {
      try {
        this.deps.projects.delete(tmpProject.id);
      } catch {}
    }
  }

  // Contract placeholders (docs/design/Video-Studio-Pro-20261202.md); each workstream replaces its own.
  projectRevision(id: string): string {
    return this.deps.projects.revision(id);
  }

  /** Thumbnails across a source range of an asset, cached per frame (see VideoStudioMedia.assetFilmstrip). */
  assetFilmstrip(input: VideoAssetFilmstripInput): Promise<VideoFilmstripFrame[]> {
    return this.media.assetFilmstrip(input);
  }

  /** Peak levels of an asset's sound (see VideoStudioMedia.assetWaveform). */
  assetWaveform(input: VideoAssetWaveformInput): Promise<VideoAssetWaveform> {
    return this.media.assetWaveform(input);
  }

  pickMedia(): Promise<string[]> {
    return this.media.pickMedia();
  }

  chooseExportPath(input: { projectId: string; format: VideoExportFormat }): Promise<string | null> {
    return this.media.chooseExportPath(input);
  }

  async engineState(): Promise<VideoEngineState> {
    let caps = this.cachedCapabilities;
    if (!caps) {
      try {
        caps = await this.deps.engine.capabilities();
        this.cachedCapabilities = caps;
      } catch {
        caps = {
          supportedExportFormats: [],
          codecs: { h264: false, vp9: false, av1: false, hevc: false, aac: false, opus: false },
        };
      }
    }
    // Subtitles are written without the engine.
    const supported = new Set<VideoExportFormat>([...caps.supportedExportFormats, 'srt', 'vtt']);
    return {
      ready: this.deps.engine.isReady(),
      runtimeOrigin: `${VIDEO_ENGINE_SCHEME}://engine`,
      supportedExportFormats: VIDEO_EXPORT_FORMATS.filter((format) => supported.has(format)),
      codecs: caps.codecs,
      activeExports: [...this.jobs.values()]
        .filter((e) => e.job.status === 'queued' || e.job.status === 'running')
        .map((e) => ({ ...e.job })),
      projectCount: this.deps.projects.list().length,
    };
  }

  dispose(): void {
    for (const entry of this.jobs.values()) {
      if (entry.job.status === 'queued' || entry.job.status === 'running') {
        this.cancelExport(entry.job.id);
      }
    }
    this.deps.engine.dispose();
    this.deps.mediaTokens.clear();
  }
}
