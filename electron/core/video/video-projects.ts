// Host-side Video Studio project repository and atomic AelionSDK v2.0 editor.
// Projects live under <workspaceRoot>/videos/<botId>/<projectId>/ to break the 100 MiB attachment ceiling.
// The edit operations themselves live in video-edit-*.ts; the detail the UI and Bot read is built in video-detail.ts.
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { AelionError, type JsonObject } from '@aelionsdk/core';
import { ProjectValidator, type AelionProject } from '@aelionsdk/project-schema';
import { createProject, defaultSchemas } from '@aelionsdk/sdk';
import { TransactionEngine, TransactionHistory } from '@aelionsdk/transaction';
import { AppError } from '../../../shared/errors';
import {
  VIDEO_ASPECT_DIMENSIONS,
  type VideoAspectPreset,
  type VideoAssetImportInput,
  type VideoAssetInfo,
  type VideoEditOperation,
  type VideoEditRequest,
  type VideoEditResult,
  type VideoExportJob,
  type VideoMediaProbe,
  type VideoProjectCreateInput,
  type VideoProjectDetail,
  type VideoProjectSummary,
} from '../../../shared/types/video-studio-types';
import { backgroundColorOf, markersOf, masteringOf, trackSummaries } from './video-detail';
import {
  asObj,
  assertUnusedEntityId,
  EditDraft,
  emitDraftChanges,
  findUnusedEntityId,
  makeEntityId,
  sanitizeEntityId,
  STANDARD_TRACK_IDS,
} from './video-edit-draft';
import { applyEditOperation, beginEditBatch, finishEditBatch } from './video-edit-ops';
import { fpsToRational, STUDIO_EXTENSION } from './video-edit-project';

export { STANDARD_TRACK_IDS };

export const VIDEO_ENGINE_SCHEME = 'aelion-video';
const GLOBAL_BOT_DIR = '_global';
const MAX_IMPORT_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB ceiling

interface StoredAssetMeta {
  id: string;
  filename: string;
  sha256: string;
  kind: VideoAssetInfo['kind'];
  name: string;
  mimeType: string;
  byteLength: number;
  sourcePath?: string;
  attachmentId?: string;
  artifactId?: string;
  probe?: VideoMediaProbe;
}

interface ProjectMeta {
  id: string;
  botId?: string;
  sessionId?: string;
  title: string;
  aspect: VideoAspectPreset;
  createdAt: string;
  updatedAt: string;
  revision: string;
  posterDataUrl?: string;
  assets: Record<string, StoredAssetMeta>;
}

interface LoadedProject {
  dir: string;
  meta: ProjectMeta;
  engine: TransactionEngine;
  history: TransactionHistory;
  revisionOffset: bigint;
}

export interface VideoAssetImportExtendedInput {
  projectId: string;
  source:
    | VideoAssetImportInput['source']
    | { kind: 'artifact'; botId: string; path: string }
    | { kind: 'design'; path: string; botId?: string; sessionId?: string; width?: number; height?: number };
  name?: string;
  assetId?: string;
  analyze?: boolean;
}

export interface VideoProjectsDeps {
  /** Base folder containing per-bot project dirs (`<workspaceRoot>/videos/<botId>/<projectId>`). */
  workspaceRoot: () => string;
  /** Optional reader for VM/artifact workspace files. */
  readWorkspaceFile?: (botId: string, path: string) => Promise<{ bytes: Buffer; name: string; resolvedPath?: string }>;
  /** Optional reader for stored chat attachments. */
  readAttachment?: (attachmentId: string) => { bytes: Buffer; name: string; mime?: string };
  /** Optional HTML DesignWork slide -> PNG renderer. */
  renderDesignPageToPng?: (input: {
    botId?: string;
    sessionId?: string;
    path: string;
    width: number;
    height: number;
    allowHostFile?: boolean;
  }) => Promise<{ bytes: Buffer; name?: string }>;
  /** Optional host path validator / resolver. */
  resolveHostPath?: (rawPath: string) => string;
  /** Optional provider of recent exports for project detail snapshots. */
  listExports?: (projectId: string) => VideoExportJob[];
}

function assertSafeDirSegment(value: string): string {
  const cleaned = value.trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || !/^[A-Za-z0-9._-]{1,128}$/.test(cleaned)) {
    throw new AppError('video.invalid_operation', '无效标识符');
  }
  return cleaned;
}

function writeAtomicJson(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, filePath);
}

export function sha256File(filePath: string): Promise<{ hash: string; size: number }> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    let size = 0;
    const stream = createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += buf.byteLength;
      hash.update(buf);
    });
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash({ hash: hash.digest('hex'), size }));
  });
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

const MIME_BY_EXT: Record<string, { mime: string; kind: VideoAssetInfo['kind'] }> = {
  '.mp4': { mime: 'video/mp4', kind: 'video' },
  '.m4v': { mime: 'video/mp4', kind: 'video' },
  '.mov': { mime: 'video/quicktime', kind: 'video' },
  '.webm': { mime: 'video/webm', kind: 'video' },
  '.mkv': { mime: 'video/x-matroska', kind: 'video' },
  '.avi': { mime: 'video/x-msvideo', kind: 'video' },
  '.mp3': { mime: 'audio/mpeg', kind: 'audio' },
  '.wav': { mime: 'audio/wav', kind: 'audio' },
  '.m4a': { mime: 'audio/mp4', kind: 'audio' },
  '.aac': { mime: 'audio/aac', kind: 'audio' },
  '.ogg': { mime: 'audio/ogg', kind: 'audio' },
  '.opus': { mime: 'audio/opus', kind: 'audio' },
  '.flac': { mime: 'audio/flac', kind: 'audio' },
  '.png': { mime: 'image/png', kind: 'image' },
  '.jpg': { mime: 'image/jpeg', kind: 'image' },
  '.jpeg': { mime: 'image/jpeg', kind: 'image' },
  '.webp': { mime: 'image/webp', kind: 'image' },
  '.gif': { mime: 'image/gif', kind: 'image' },
  '.bmp': { mime: 'image/bmp', kind: 'image' },
  '.avif': { mime: 'image/avif', kind: 'image' },
  '.ttf': { mime: 'font/ttf', kind: 'font' },
  '.otf': { mime: 'font/otf', kind: 'font' },
  '.woff2': { mime: 'font/woff2', kind: 'font' },
};

export function inferMediaKindAndMime(
  filename: string,
  providedMime?: string,
): { mime: string; kind: VideoAssetInfo['kind'] } {
  const ext = extname(filename).toLowerCase();
  const byExt = MIME_BY_EXT[ext];
  if (byExt) return { mime: providedMime || byExt.mime, kind: byExt.kind };
  if (providedMime) {
    if (providedMime.startsWith('video/')) return { mime: providedMime, kind: 'video' };
    if (providedMime.startsWith('audio/')) return { mime: providedMime, kind: 'audio' };
    if (providedMime.startsWith('image/')) return { mime: providedMime, kind: 'image' };
    if (providedMime.startsWith('font/')) return { mime: providedMime, kind: 'font' };
  }
  return { mime: providedMime || 'application/octet-stream', kind: 'video' };
}

function computeProjectDurationUs(project: Readonly<AelionProject>): number {
  let maxEnd = 0;
  for (const item of Object.values(project.items)) {
    if (!item.enabled) continue;
    maxEnd = Math.max(maxEnd, item.range.startUs + item.range.durationUs);
  }
  return maxEnd;
}

export class VideoProjects {
  private readonly loaded = new Map<string, LoadedProject>();
  private readonly validator: ProjectValidator;

  constructor(private readonly deps: VideoProjectsDeps) {
    this.validator = new ProjectValidator({
      projectSchema: defaultSchemas.project,
      materialInstanceSchema: defaultSchemas.materialInstance,
    });
  }

  private videosRoot(): string {
    const root = join(this.deps.workspaceRoot(), 'videos');
    mkdirSync(root, { recursive: true });
    return root;
  }

  private projectDirFor(botId: string | undefined, projectId: string): string {
    const botSeg = botId ? assertSafeDirSegment(botId) : GLOBAL_BOT_DIR;
    const projSeg = assertSafeDirSegment(projectId);
    return join(this.videosRoot(), botSeg, projSeg);
  }

  private findProjectDir(projectId: string): string | undefined {
    let safeId: string;
    try {
      safeId = assertSafeDirSegment(projectId);
    } catch {
      return undefined;
    }
    const existing = this.loaded.get(safeId);
    if (existing && existsSync(join(existing.dir, 'project.json'))) return existing.dir;
    const root = this.videosRoot();
    if (!existsSync(root)) return undefined;
    for (const botEntry of readdirSync(root, { withFileTypes: true })) {
      if (!botEntry.isDirectory()) continue;
      const botRoot = resolve(root, botEntry.name);
      const candidate = resolve(botRoot, safeId);
      if (!candidate.startsWith(botRoot + sep)) continue;
      if (existsSync(join(candidate, 'project.json')) && existsSync(join(candidate, 'meta.json'))) {
        return candidate;
      }
    }
    return undefined;
  }

  private currentRevision(entry: LoadedProject): string {
    return (entry.revisionOffset + entry.history.revision).toString();
  }

  private load(projectId: string): LoadedProject {
    const cached = this.loaded.get(projectId);
    if (cached) return cached;
    const dir = this.findProjectDir(projectId);
    if (!dir) throw new AppError('video.project_not_found', `未找到视频项目：${projectId}`);
    const rawProject = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as AelionProject;
    const rawMeta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as ProjectMeta;
    const revisionOffset = /^\d+$/.test(rawMeta.revision || '') ? BigInt(rawMeta.revision) : 1n;
    const engine = new TransactionEngine(rawProject, (candidate) => this.validator.validate(candidate));
    const history = new TransactionHistory(engine, { maxEntries: 100 });
    const entry: LoadedProject = { dir, meta: rawMeta, engine, history, revisionOffset };
    this.loaded.set(projectId, entry);
    return entry;
  }

  private persist(entry: LoadedProject): void {
    entry.meta.revision = this.currentRevision(entry);
    entry.meta.updatedAt = new Date().toISOString();
    writeAtomicJson(join(entry.dir, 'project.json'), entry.history.getSnapshot());
    writeAtomicJson(join(entry.dir, 'meta.json'), entry.meta);
  }

  assetUrl(projectId: string, assetId: string): string {
    return `${VIDEO_ENGINE_SCHEME}://asset/${encodeURIComponent(projectId)}/${encodeURIComponent(assetId)}`;
  }

  projectDir(projectId: string): string {
    return this.load(projectId).dir;
  }

  exportsDir(projectId: string): string {
    const dir = join(this.load(projectId).dir, 'exports');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  cacheDir(projectId: string): string {
    const dir = join(this.load(projectId).dir, 'cache');
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  resolveAssetPath(projectId: string, assetId: string): { path: string; mimeType: string; name: string } {
    const entry = this.load(projectId);
    const meta = entry.meta.assets[assetId];
    if (!meta) throw new AppError('video.asset_not_found', `未找到素材：${assetId}`);
    const assetsRoot = resolve(entry.dir, 'assets');
    const fullPath = resolve(assetsRoot, meta.filename);
    if (!fullPath.startsWith(assetsRoot + sep) || !existsSync(fullPath)) {
      throw new AppError('video.asset_not_found', `素材文件缺失：${assetId}`);
    }
    return { path: fullPath, mimeType: meta.mimeType, name: meta.name };
  }

  readProjectJson(projectId: string): {
    project: AelionProject;
    revision: string;
    assets: Record<
      string,
      {
        url: string;
        kind: VideoAssetInfo['kind'];
        name: string;
        mime: string;
        width?: number;
        height?: number;
        durationUs?: number;
      }
    >;
  } {
    const entry = this.load(projectId);
    const project = structuredClone(entry.history.getSnapshot()) as AelionProject;
    const assets: Record<
      string,
      {
        url: string;
        kind: VideoAssetInfo['kind'];
        name: string;
        mime: string;
        width?: number;
        height?: number;
        durationUs?: number;
      }
    > = {};
    for (const [assetId, meta] of Object.entries(entry.meta.assets)) {
      assets[assetId] = {
        url: this.assetUrl(projectId, assetId),
        kind: meta.kind,
        name: meta.name,
        mime: meta.mimeType,
        ...(meta.probe?.width !== undefined ? { width: meta.probe.width } : {}),
        ...(meta.probe?.height !== undefined ? { height: meta.probe.height } : {}),
        ...(meta.probe?.durationUs !== undefined ? { durationUs: meta.probe.durationUs } : {}),
      };
    }
    return { project, revision: this.currentRevision(entry), assets };
  }

  list(filter?: { botId?: string; sessionId?: string }): VideoProjectSummary[] {
    const root = this.videosRoot();
    if (!existsSync(root)) return [];
    const results: VideoProjectSummary[] = [];
    for (const botEntry of readdirSync(root, { withFileTypes: true })) {
      if (!botEntry.isDirectory()) continue;
      if (filter?.botId && botEntry.name !== filter.botId) continue;
      const botDir = join(root, botEntry.name);
      for (const projEntry of readdirSync(botDir, { withFileTypes: true })) {
        if (!projEntry.isDirectory()) continue;
        const metaFile = join(botDir, projEntry.name, 'meta.json');
        const projectFile = join(botDir, projEntry.name, 'project.json');
        if (!existsSync(metaFile) || !existsSync(projectFile)) continue;
        try {
          const loaded = this.load(projEntry.name);
          if (filter?.botId && loaded.meta.botId !== filter.botId) continue;
          if (filter?.sessionId && loaded.meta.sessionId !== filter.sessionId) continue;
          results.push(this.toSummary(loaded));
        } catch {
          // Skip corrupted folders rather than breaking listing
        }
      }
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results;
  }

  get(projectId: string): VideoProjectDetail {
    return this.toDetail(this.load(projectId));
  }

  inspect(projectId: string): VideoProjectDetail {
    return this.get(projectId);
  }

  create(input: VideoProjectCreateInput = {}): VideoProjectDetail {
    const aspect: VideoAspectPreset = input.aspect ?? '16:9';
    const presetDim = aspect === 'custom' ? { width: 1920, height: 1080 } : VIDEO_ASPECT_DIMENSIONS[aspect];
    const width = Math.max(16, Math.min(8192, Math.round(input.width ?? presetDim.width)));
    const height = Math.max(16, Math.min(8192, Math.round(input.height ?? presetDim.height)));
    const fps = input.fps ?? 30;
    const frameRate = fpsToRational(fps);
    const sampleRate = input.sampleRate ?? 48_000;
    const title = (input.title?.trim() || 'Untitled Video').slice(0, 200);
    const projectId = makeEntityId('proj');
    const sequenceId = 'seq_main';

    const builder = createProject({
      projectId,
      sequenceId,
      title,
      width,
      height,
      frameRate,
      sampleRate,
      backgroundColor: input.backgroundColor ?? '#000000',
    });

    // Standard track layout: bottom-to-top visual order + captions + voice/bgm audio
    builder.addTrack({
      id: STANDARD_TRACK_IDS.videoMain,
      kind: 'visual',
      name: 'Main Video',
      role: 'storyline',
      occupancy: 'exclusive',
    });
    builder.addTrack({
      id: STANDARD_TRACK_IDS.videoOverlay,
      kind: 'visual',
      name: 'Overlay',
      role: 'overlay',
      occupancy: 'free',
    });
    builder.addTrack({
      id: STANDARD_TRACK_IDS.captions,
      kind: 'caption',
      name: 'Captions',
      role: 'overlay',
      occupancy: 'free',
    });
    builder.addTrack({
      id: STANDARD_TRACK_IDS.audioVoice,
      kind: 'audio',
      name: 'Voiceover',
      role: 'overlay',
      occupancy: 'free',
    });
    builder.addTrack({
      id: STANDARD_TRACK_IDS.audioBgm,
      kind: 'audio',
      name: 'Background Music',
      role: 'overlay',
      occupancy: 'free',
    });

    const project = builder.build();
    const dir = this.projectDirFor(input.botId, projectId);
    mkdirSync(join(dir, 'assets'), { recursive: true });
    mkdirSync(join(dir, 'exports'), { recursive: true });
    mkdirSync(join(dir, 'cache'), { recursive: true });

    const now = new Date().toISOString();
    const engine = new TransactionEngine(project, (candidate) => this.validator.validate(candidate), {
      adoptValidatedProject: true,
    });
    const history = new TransactionHistory(engine, { maxEntries: 100 });
    const revisionOffset = 1n;
    const meta: ProjectMeta = {
      id: projectId,
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      title,
      aspect,
      createdAt: now,
      updatedAt: now,
      revision: (revisionOffset + history.revision).toString(),
      assets: {},
    };

    const loaded: LoadedProject = { dir, meta, engine, history, revisionOffset };
    this.loaded.set(projectId, loaded);
    this.persist(loaded);
    return this.toDetail(loaded);
  }

  delete(projectId: string): void {
    const dir = this.findProjectDir(projectId);
    this.loaded.delete(projectId);
    if (!dir) throw new AppError('video.project_not_found', `未找到视频项目：${projectId}`);
    rmSync(dir, { recursive: true, force: true });
  }

  async importAsset(
    input: VideoAssetImportExtendedInput,
    probe?: VideoMediaProbe,
  ): Promise<{ asset: VideoAssetInfo; project: VideoProjectDetail; deduplicated: boolean }> {
    const entry = this.load(input.projectId);
    const snapshot = entry.history.getSnapshot();
    const seq = snapshot.sequences[snapshot.settings.defaultSequenceId]!;
    const canvasWidth = seq.format.width;
    const canvasHeight = seq.format.height;

    let bytes: Buffer | undefined;
    let hostCopyPath: string | undefined;
    // Real file name of the source: kind, MIME and stored extension come from it, never from the display name.
    let fileName: string;
    let sourceMime: string | undefined;
    let sourcePath: string | undefined;
    let attachmentId: string | undefined;
    let artifactId: string | undefined;

    const src = input.source;
    if (src.kind === 'host') {
      const full = this.deps.resolveHostPath ? this.deps.resolveHostPath(src.path) : resolve(src.path);
      if (!existsSync(full)) throw new AppError('video.asset_not_found', `文件不存在：${src.path}`);
      const st = statSync(full);
      if (!st.isFile()) throw new AppError('video.invalid_operation', `路径不是文件：${src.path}`);
      if (st.size > MAX_IMPORT_BYTES) throw new AppError('video.invalid_operation', '文件超过 4 GiB 上限');
      const ext = extname(full).toLowerCase();
      if ((ext === '.html' || ext === '.htm') && this.deps.renderDesignPageToPng) {
        const rendered = await this.deps.renderDesignPageToPng({
          botId: entry.meta.botId,
          path: full,
          width: canvasWidth,
          height: canvasHeight,
          allowHostFile: true,
        });
        bytes = rendered.bytes;
        fileName = `${basename(full, ext)}.png`;
        sourceMime = 'image/png';
      } else {
        hostCopyPath = full;
        fileName = basename(full);
      }
      sourcePath = full;
    } else if (src.kind === 'workspace' || src.kind === 'artifact') {
      if (!this.deps.readWorkspaceFile) {
        throw new AppError('video.invalid_operation', '工作区文件服务尚未就绪');
      }
      const ext = extname(src.path).toLowerCase();
      if ((ext === '.html' || ext === '.htm') && this.deps.renderDesignPageToPng) {
        const rendered = await this.deps.renderDesignPageToPng({
          botId: src.botId,
          path: src.path,
          width: canvasWidth,
          height: canvasHeight,
        });
        bytes = rendered.bytes;
        fileName = rendered.name || `${basename(src.path, ext)}.png`;
        sourceMime = 'image/png';
        sourcePath = src.path;
        if (src.kind === 'artifact') artifactId = `${src.botId}:${src.path}`;
      } else {
        const file = await this.deps.readWorkspaceFile(src.botId, src.path);
        bytes = file.bytes;
        fileName = file.name;
        sourcePath = file.resolvedPath || src.path;
        if (src.kind === 'artifact') artifactId = `${src.botId}:${src.path}`;
      }
    } else if (src.kind === 'attachment') {
      if (!this.deps.readAttachment) {
        throw new AppError('video.invalid_operation', '附件服务尚未就绪');
      }
      const att = this.deps.readAttachment(src.attachmentId);
      bytes = att.bytes;
      fileName = att.name;
      sourceMime = att.mime;
      attachmentId = src.attachmentId;
    } else if (src.kind === 'design') {
      if (!this.deps.renderDesignPageToPng) {
        throw new AppError('video.invalid_operation', '设计稿渲染服务尚未就绪');
      }
      const rendered = await this.deps.renderDesignPageToPng({
        botId: src.botId ?? entry.meta.botId,
        sessionId: src.sessionId,
        path: src.path,
        width: src.width ?? canvasWidth,
        height: src.height ?? canvasHeight,
      });
      bytes = rendered.bytes;
      const ext = extname(src.path);
      fileName = rendered.name || `${basename(src.path, ext)}.png`;
      sourceMime = 'image/png';
      sourcePath = src.path;
    } else {
      throw new AppError('video.invalid_operation', '不支持的素材来源');
    }

    const sourceName = input.name?.trim() || fileName;
    const { mime, kind } = inferMediaKindAndMime(fileName, sourceMime);
    let sha256: string;
    let byteLength: number;
    if (hostCopyPath) {
      const info = await sha256File(hostCopyPath);
      sha256 = info.hash;
      byteLength = info.size;
    } else if (bytes) {
      sha256 = sha256Buffer(bytes);
      byteLength = bytes.byteLength;
    } else {
      throw new AppError('video.invalid_operation', '无法读取素材内容');
    }

    // Deduplicate by sha256 unless caller requested a distinct explicit assetId that does not match
    const existingMeta = Object.values(entry.meta.assets).find(
      (item) => item.sha256 === sha256 && (!input.assetId || item.id === input.assetId),
    );
    if (existingMeta && entry.history.getSnapshot().assets[existingMeta.id]) {
      // An earlier import may have mistyped the same file, as when its type was guessed from a display name without
      // an extension; the real file corrects it, so importing it again repairs the asset.
      if (existingMeta.kind !== kind || existingMeta.mimeType !== mime) {
        existingMeta.kind = kind;
        existingMeta.mimeType = mime;
        entry.history.edit(
          { label: `Correct type of ${existingMeta.id}`, historyGroup: `asset:${existingMeta.id}` },
          (tx) => {
            tx.setField('assets', existingMeta.id, ['kind'], kind);
            tx.setField('assets', existingMeta.id, ['mimeType'], mime);
          },
        );
        this.persist(entry);
      }
      if (probe) this.updateAssetProbe(input.projectId, existingMeta.id, probe);
      const refreshed = this.load(input.projectId);
      const detail = this.toDetail(refreshed);
      const assetInfo = detail.assets.find((a) => a.id === existingMeta.id)!;
      return { asset: assetInfo, project: detail, deduplicated: true };
    }

    const requestedId = input.assetId
      ? sanitizeEntityId(input.assetId, 'asset')
      : findUnusedEntityId(snapshot, 'asset');
    assertUnusedEntityId(snapshot, requestedId);

    const rawExt = extname(fileName).toLowerCase();
    const ext = /^\.[a-z0-9]{1,10}$/.test(rawExt)
      ? rawExt
      : kind === 'image'
        ? '.png'
        : kind === 'audio'
          ? '.wav'
          : '.mp4';
    const safeStem = requestedId.replace(/[^A-Za-z0-9_-]/g, '_');
    const filename = `${safeStem}${ext}`;
    const assetsRoot = resolve(entry.dir, 'assets');
    const destPath = resolve(assetsRoot, filename);
    if (!destPath.startsWith(assetsRoot + sep)) {
      throw new AppError('video.invalid_operation', '非法的素材文件名');
    }
    mkdirSync(assetsRoot, { recursive: true });
    if (hostCopyPath) {
      copyFileSync(hostCopyPath, destPath);
    } else if (bytes) {
      writeFileSync(destPath, bytes);
    }

    const probeHint = buildProbeHint(probe);
    const assetEntity: JsonObject = {
      id: requestedId,
      kind,
      name: sourceName.slice(0, 256),
      locator: { type: 'url', uri: this.assetUrl(input.projectId, requestedId) },
      mimeType: mime,
      contentHash: { algorithm: 'sha256', value: sha256 },
      byteLength,
      ...(probeHint ? { probeHint } : {}),
    };

    // Its analysis lands in the same step (see updateAssetProbe), so one undo takes back the whole import.
    entry.history.edit({ label: `Import asset ${sourceName}`, historyGroup: `asset:${requestedId}` }, (tx) => {
      tx.createEntity('assets', requestedId, assetEntity);
    });

    entry.meta.assets[requestedId] = {
      id: requestedId,
      filename,
      sha256,
      kind,
      name: sourceName,
      mimeType: mime,
      byteLength,
      ...(sourcePath ? { sourcePath } : {}),
      ...(attachmentId ? { attachmentId } : {}),
      ...(artifactId ? { artifactId } : {}),
      ...(probe ? { probe } : {}),
    };
    if (!entry.meta.posterDataUrl && probe?.posterDataUrl) {
      entry.meta.posterDataUrl = probe.posterDataUrl;
    }
    this.persist(entry);

    const detail = this.toDetail(entry);
    const assetInfo = detail.assets.find((a) => a.id === requestedId)!;
    return { asset: assetInfo, project: detail, deduplicated: false };
  }

  updateAssetProbe(projectId: string, assetId: string, probe: VideoMediaProbe): VideoProjectDetail {
    const entry = this.load(projectId);
    const meta = entry.meta.assets[assetId];
    if (!meta) throw new AppError('video.asset_not_found', `未找到素材：${assetId}`);
    meta.probe = { ...(meta.probe ?? { durationUs: 0, hasAudio: false }), ...probe };
    if (!entry.meta.posterDataUrl && probe.posterDataUrl) {
      entry.meta.posterDataUrl = probe.posterDataUrl;
    }
    const asset = entry.history.getSnapshot().assets[assetId];
    const probeHint = buildProbeHint(meta.probe);
    const hintChanged = probeHint && JSON.stringify(probeHint) !== JSON.stringify(asset?.probeHint ?? null);
    // A ".mp4" or ".webm" holding only sound is audio, so it goes on an audio track rather than as a blank picture.
    const soundOnly = meta.kind === 'video' && meta.probe.hasVideo === false && meta.probe.hasAudio;
    if (soundOnly) meta.kind = 'audio';
    // Analysis that only adds silences or beats leaves the document as it is, and so adds no step to undo.
    if (asset && (hintChanged || soundOnly)) {
      entry.history.edit({ label: `Update probe for ${assetId}`, historyGroup: `asset:${assetId}` }, (tx) => {
        if (hintChanged) tx.setField('assets', assetId, ['probeHint'], probeHint);
        if (soundOnly) tx.setField('assets', assetId, ['kind'], 'audio');
      });
    }
    this.persist(entry);
    return this.toDetail(entry);
  }

  setProjectPoster(projectId: string, posterDataUrl: string): void {
    const entry = this.load(projectId);
    entry.meta.posterDataUrl = posterDataUrl;
    this.persist(entry);
  }

  getAssetProbe(projectId: string, assetId: string): VideoMediaProbe | undefined {
    const entry = this.load(projectId);
    return entry.meta.assets[assetId]?.probe;
  }

  /** The project's current revision, read without building its detail. */
  revision(projectId: string): string {
    return this.currentRevision(this.load(projectId));
  }

  edit(request: VideoEditRequest): VideoEditResult {
    const entry = this.load(request.projectId);
    if (request.expectedRevision !== undefined && this.currentRevision(entry) !== String(request.expectedRevision)) {
      throw new AppError(
        'video.revision_conflict',
        `项目版本冲突：期望 ${request.expectedRevision}，当前为 ${this.currentRevision(entry)}`,
      );
    }
    if (!Array.isArray(request.operations) || request.operations.length === 0) {
      throw new AppError('video.invalid_operation', 'operations 不能为空');
    }

    const warnings: string[] = [];
    let applied = 0;
    // What this request has done so far, so a later failure can take it back: the request succeeds or changes nothing.
    const steps: Array<'undo' | 'redo' | 'edit'> = [];
    try {
      // Partition runs of undo/redo vs regular atomic edits so a batch of regular ops becomes ONE undo step.
      let idx = 0;
      while (idx < request.operations.length) {
        const current = request.operations[idx]!;
        if (current.op === 'undo' || current.op === 'redo') {
          try {
            if (current.op === 'undo') entry.history.undo();
            else entry.history.redo();
            steps.push(current.op);
            applied += 1;
          } catch (error) {
            const what = current.op === 'undo' ? '撤销' : '重做';
            throw new AppError('video.invalid_operation', `无法${what}：${(error as Error).message}`);
          }
          idx += 1;
          continue;
        }

        const batch: VideoEditOperation[] = [];
        while (idx < request.operations.length) {
          const nextOp = request.operations[idx]!;
          if (nextOp.op === 'undo' || nextOp.op === 'redo') break;
          batch.push(nextOp);
          idx += 1;
        }

        const label =
          request.historyLabel || (batch.length === 1 ? `video:${batch[0]!.op}` : `video:batch(${batch.length})`);
        // Assets whose sound this batch places itself; a video added without it gets its sound added alongside.
        const tracks = entry.history.getSnapshot().tracks;
        const soundPlaced = new Set(
          batch.flatMap((op) =>
            op.op === 'add_clip' &&
            (op.kind === 'audio' || op.trackKind === 'audio' || (op.trackId && tracks[op.trackId]?.kind === 'audio'))
              ? [op.assetId]
              : [],
          ),
        );

        let batchApplied = 0;
        try {
          // The operations change a copy of the project; the transaction is what differs once they are done.
          entry.history.edit({ label }, (tx) => {
            const before = entry.history.getSnapshot();
            const ctx = new EditDraft(structuredClone(before) as AelionProject, entry.meta.assets, warnings);
            beginEditBatch(ctx);
            for (const op of batch) {
              applyEditOperation(ctx, op, soundPlaced);
              batchApplied += 1;
            }
            finishEditBatch(ctx, before);
            emitDraftChanges(before, ctx.doc, tx);
          });
          steps.push('edit');
          applied += batchApplied;
        } catch (error) {
          if (error instanceof AppError) throw error;
          const code = error instanceof AelionError ? error.diagnostics[0]?.code : undefined;
          // Nothing to change, such as removing silence from a clip without any: the warnings say why.
          if (code === 'TRANSACTION_EMPTY') continue;
          const message = (error as Error).message;
          if (/overlaps .* on exclusive Track/.test(message)) {
            throw new AppError('video.clip_overlap', '主轨道上的片段不能重叠：这次修改会让片段压到相邻的片段上');
          }
          throw new AppError('video.invalid_operation', message);
        }
      }
    } catch (error) {
      const startRevision = entry.history.revision - BigInt(steps.length);
      for (const step of steps.reverse()) {
        try {
          if (step === 'undo') entry.history.redo();
          else entry.history.undo();
        } catch {
          // The history no longer holds the step; the project on disk is still the one before this request.
        }
      }
      // Back where it started, it keeps the revision it had, so a caller holding that revision can carry on.
      entry.revisionOffset -= entry.history.revision - startRevision;
      throw error;
    }

    this.persist(entry);
    return {
      project: this.toDetail(entry),
      revision: this.currentRevision(entry),
      applied,
      ...(warnings.length ? { warnings } : {}),
    };
  }

  /** Title and aspect: set_project keeps them in the document so they undo with it; older projects have them in meta. */
  private studioSettings(entry: LoadedProject): { title: string; aspect: VideoAspectPreset } {
    const project = entry.history.getSnapshot();
    const seq = project.sequences[project.settings.defaultSequenceId];
    const studio = asObj(asObj(seq?.extensions)?.[STUDIO_EXTENSION]);
    const aspect = studio?.aspect;
    return {
      title: typeof studio?.title === 'string' ? studio.title : entry.meta.title,
      aspect:
        aspect === 'custom' || (typeof aspect === 'string' && aspect in VIDEO_ASPECT_DIMENSIONS)
          ? (aspect as VideoAspectPreset)
          : entry.meta.aspect,
    };
  }

  private toSummary(entry: LoadedProject): VideoProjectSummary {
    const project = entry.history.getSnapshot();
    const seq = project.sequences[project.settings.defaultSequenceId]!;
    const fps = Number((seq.format.frameRate.numerator / seq.format.frameRate.denominator).toFixed(3));
    const { title, aspect } = this.studioSettings(entry);
    return {
      id: entry.meta.id,
      ...(entry.meta.botId ? { botId: entry.meta.botId } : {}),
      ...(entry.meta.sessionId ? { sessionId: entry.meta.sessionId } : {}),
      title,
      aspect,
      width: seq.format.width,
      height: seq.format.height,
      fps,
      sampleRate: seq.format.sampleRate,
      durationUs: computeProjectDurationUs(project),
      revision: this.currentRevision(entry),
      trackCount: seq.trackIds.length,
      clipCount: Object.keys(project.items).length,
      assetCount: Object.keys(project.assets).length,
      ...(entry.meta.posterDataUrl ? { posterDataUrl: entry.meta.posterDataUrl } : {}),
      createdAt: entry.meta.createdAt,
      updatedAt: entry.meta.updatedAt,
    };
  }

  private toDetail(entry: LoadedProject): VideoProjectDetail {
    const project = entry.history.getSnapshot();
    const seqId = project.settings.defaultSequenceId;
    const seq = project.sequences[seqId]!;
    const assetUrls: Record<string, string> = {};
    // An import that was undone, or an asset removed, is no longer in the document: it is not offered for use.
    const assets: VideoAssetInfo[] = Object.values(entry.meta.assets)
      .filter((meta) => project.assets[meta.id])
      .map((meta) => {
        const streamUrl = this.assetUrl(entry.meta.id, meta.id);
        const docName = project.assets[meta.id]?.name;
        assetUrls[meta.id] = streamUrl;
        return {
          id: meta.id,
          kind: meta.kind,
          name: typeof docName === 'string' && docName ? docName : meta.name,
          ...(meta.sourcePath ? { sourcePath: meta.sourcePath } : {}),
          ...(meta.attachmentId ? { attachmentId: meta.attachmentId } : {}),
          streamUrl,
          mimeType: meta.mimeType,
          byteLength: meta.byteLength,
          ...(meta.probe?.durationUs !== undefined ? { durationUs: meta.probe.durationUs } : {}),
          ...(meta.probe?.width !== undefined ? { width: meta.probe.width } : {}),
          ...(meta.probe?.height !== undefined ? { height: meta.probe.height } : {}),
          ...(meta.probe?.fps !== undefined ? { fps: meta.probe.fps } : {}),
          ...(meta.probe?.hasAudio !== undefined ? { hasAudio: meta.probe.hasAudio } : {}),
          ...(meta.probe?.sampleRate !== undefined ? { sampleRate: meta.probe.sampleRate } : {}),
          ...(meta.probe?.channels !== undefined ? { channels: meta.probe.channels } : {}),
          ...(meta.probe?.posterDataUrl ? { posterDataUrl: meta.probe.posterDataUrl } : {}),
          ...(meta.probe?.waveform ? { waveform: meta.probe.waveform } : {}),
        };
      });
    const recentExports = this.deps.listExports?.(entry.meta.id);
    const backgroundColor = backgroundColorOf(seq);
    const mastering = masteringOf(seq);
    return {
      ...this.toSummary(entry),
      sequenceId: seqId,
      canUndo: entry.history.state.canUndo,
      canRedo: entry.history.state.canRedo,
      tracks: trackSummaries(project, seq),
      assets,
      projectJson: structuredClone(project) as unknown as Record<string, unknown>,
      markers: markersOf(project, seq),
      assetUrls,
      ...(backgroundColor ? { backgroundColor } : {}),
      ...(mastering ? { mastering } : {}),
      ...(recentExports && recentExports.length > 0 ? { recentExports } : {}),
    };
  }
}

function buildProbeHint(probe: VideoMediaProbe | undefined): JsonObject | undefined {
  if (!probe) return undefined;
  const hint: JsonObject = {};
  if (Number.isSafeInteger(probe.durationUs) && probe.durationUs > 0) hint.durationUs = probe.durationUs;
  if (probe.width && Number.isInteger(probe.width) && probe.width >= 1 && probe.width <= 65_535) {
    hint.width = probe.width;
  }
  if (probe.height && Number.isInteger(probe.height) && probe.height >= 1 && probe.height <= 65_535) {
    hint.height = probe.height;
  }
  if (probe.codecs?.video) hint.videoCodec = probe.codecs.video.slice(0, 256);
  if (probe.codecs?.audio) hint.audioCodec = probe.codecs.audio.slice(0, 256);
  return Object.keys(hint).length > 0 ? hint : undefined;
}
