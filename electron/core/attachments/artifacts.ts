import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { extname, basename, join } from 'node:path';
import type { ArtifactPreview } from '../../../shared/types/core';
import { ATTACHMENT_LIMITS } from '../../../shared/types/attachment-types';
import type { MediaStreamRegistry } from './media-stream';
import { Store } from '../storage/store';
import { officeExtensions, officePreview, OFFICE_PREVIEW_LIMIT } from '../designer/office-preview';
import { VmController, shQuote } from '../vm/vm';
import { WORKSPACE_DIRECTORY_SCRIPT, WORKSPACE_FILE_STATE_SCRIPT } from '../host/workspace-directory';
import type { PreviewFileState } from '../../../shared/preview/web-preview';
import { isRunArtifact, type WorkspaceDirectory } from '../../../shared/preview/workspace-files';
import { sourceTextFile } from '../../../shared/preview/source-language';
import type { TextEdit } from '../../../shared/chat/editable-text';
import { editableText, editedBytes } from '../preview/preview-editing';
import { readVmBytes, VM_WRITE } from '../vm/vm-files';
import { vmPython } from '../vm/vm-python';
import { decodeText } from '../tools/file-text';
import { FileCheckpoints } from '../tools/file-checkpoints';

export function artifactPath(value: string) {
  if (
    !value ||
    value.length > 500 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    /^[a-z][a-z0-9+.-]*:/i.test(value) ||
    value.split('/').includes('..') ||
    value.includes('\0')
  )
    throw new Error('文件必须位于当前 Bot 工作目录');
  return value;
}
import type { DesignerFiles } from '../designer/designer-files';
import { AppError } from '../../../shared/errors';
/** What a web page is made of besides its own HTML. */
const PAGE_ASSETS = 'css js mjs json svg png jpg jpeg webp gif avif woff woff2 ttf otf'.split(' ');
export class ArtifactService {
  designerFiles?: DesignerFiles;
  mediaStreams?: MediaStreamRegistry;
  openLocal?: (path: string) => Promise<string>;
  /** Optional cached video/audio probe lookup (durationSec/width/height/posterDataUrl) by host file path. */
  videoMediaMeta?: (hostPath: string) =>
    | {
        durationSec?: number;
        width?: number;
        height?: number;
        posterDataUrl?: string;
      }
    | undefined;
  isLocal(botId: string, path: string) {
    return Boolean(this.designerFiles?.owns(botId, path));
  }
  private local(botId: string, path = '') {
    if (this.isLocal(botId, path) || path.startsWith('designers/')) {
      if (!this.designerFiles) throw Error('本机设计文件服务未就绪');
      return this.designerFiles;
    }
  }
  constructor(
    private store: Store,
    private vm: VmController,
  ) {}
  async readEditable(botId: string, path: string) {
    this.store.bot(botId);
    path = artifactPath(path);
    if (!sourceTextFile(path)) throw new AppError('preview.edit_unsupported', '此格式暂不支持文本编辑');
    const local = this.local(botId, path);
    if (local) return local.readEditable(botId, path);
    const source = await readVmBytes(this.vm, botId, path, new AbortController().signal);
    return editableText(source.bytes, source.path);
  }
  async saveEditable(botId: string, path: string, edit: TextEdit) {
    this.store.bot(botId);
    path = artifactPath(path);
    if (!sourceTextFile(path) || typeof edit?.revision !== 'string' || !/^[a-f0-9]{64}$/.test(edit.revision))
      throw Error('无效的文本保存请求');
    const local = this.local(botId, path);
    if (local) return local.saveEditable(botId, path, edit);
    const signal = new AbortController().signal,
      source = await readVmBytes(this.vm, botId, path, signal);
    if (editableText(source.bytes, source.path).revision !== edit.revision)
      throw new AppError('preview.edit_conflict', '文件已被其他操作修改，未覆盖原文件。请保留草稿或重新加载后再编辑。');
    const bytes = editedBytes(edit.content, source.bytes),
      checkpoints = new FileCheckpoints(this.store, this.vm),
      checkpoint = await checkpoints.vmBefore(botId, 'preview-edit-' + randomUUID(), source.path, signal);
    const result = await vmPython(
      this.vm,
      botId,
      {
        path,
        expectedPath: source.path,
        expectedSha256: decodeText(source.bytes).sha256,
        content: bytes.toString('utf8'),
      },
      VM_WRITE,
      signal,
    );
    if (result.exitCode !== 0) {
      if (/FILE_CHANGED|PATH_CHANGED/.test(result.stderr))
        throw new AppError(
          'preview.edit_changed_during_save',
          '文件在保存前发生变化，未覆盖原文件。请保留草稿或重新加载后再编辑。',
        );
      throw Error('保存失败，请确认工作电脑连接正常且文件可写。');
    }
    const receipt = JSON.parse(result.stdout);
    if (checkpoint) checkpoints.vmReceipt(checkpoint, receipt.sha256);
    return editableText(bytes, source.path);
  }
  /**
   * What the file looks like on disk now, for a preview that is open on it. The work computer is only asked while the
   * Bot is at work there: asking costs a command, and nothing else writes to it behind the preview's back.
   */
  async fileState(botId: string, path: string): Promise<PreviewFileState | null> {
    this.store.bot(botId);
    path = artifactPath(path);
    const assets = /\.html?$/i.test(path) ? PAGE_ASSETS : [];
    const local = this.local(botId, path);
    if (local) return local.fileState(botId, path, assets);
    const now = Date.now(),
      working = this.store.data.runs.some((run) => run.botId === botId && run.status === 'running');
    if (working) this.lastWork.set(botId, now);
    // The last write often lands just before the run ends.
    if (this.vm.state.status !== 'ready' || now - (this.lastWork.get(botId) || 0) > 8000) return null;
    try {
      const result = await this.vm.executePython(
        WORKSPACE_FILE_STATE_SCRIPT,
        Buffer.from(JSON.stringify({ path, assets })),
        botId,
      );
      return result.exitCode === 0 ? JSON.parse(result.stdout) : null;
    } catch {
      return null;
    }
  }
  private lastWork = new Map<string, number>();
  async directory(botId: string, path = ''): Promise<WorkspaceDirectory> {
    this.store.bot(botId);
    if (path) path = artifactPath(path);
    const local = this.local(botId, path);
    if (local) return local.directory(botId, path);
    const result = await this.vm.executePython(
      WORKSPACE_DIRECTORY_SCRIPT,
      Buffer.from(JSON.stringify({ path })),
      botId,
      undefined,
      600_000,
    );
    if (result.exitCode !== 0) throw new Error('无法读取目录，请确认工作电脑已启动且目录仍然存在。');
    return JSON.parse(result.stdout);
  }
  importKnown(botId: string, files: Array<{ name: string; path: string; size: number; modifiedAt: string }>) {
    let added = 0;
    for (const file of files) {
      if (
        this.store.data.artifacts.some(
          (item) => item.botId === botId && item.path === file.path && item.modifiedAt === file.modifiedAt,
        )
      )
        continue;
      const source = [...this.store.data.messages, ...this.store.data.peerMessages, ...this.store.data.groupRunMessages]
        .reverse()
        .find((message) => {
          if (message.botId !== botId || message.tool !== 'file_write' || message.status !== 'done' || !message.runId)
            return false;
          try {
            return JSON.parse(JSON.parse(message.content).result.stdout).path === `/work/${botId}/${file.path}`;
          } catch {
            return false;
          }
        });
      if (source) {
        this.store.data.artifacts.push({ id: randomUUID(), botId, runId: source.runId!, ...file });
        added++;
      }
    }
    if (added) this.store.save();
    return added;
  }
  async list(botId: string): Promise<Array<{ name: string; path: string; size: number; modifiedAt: string }>> {
    this.store.bot(botId);
    const local = this.local(botId);
    if (local) return local.list(botId);
    const script = String.raw`import os,json,pathlib,datetime
root=pathlib.Path.cwd().resolve(); files=[]
for directory, dirs, names in os.walk(root,followlinks=False):
    dirs[:]=[d for d in dirs if not d.startswith('.') and d not in ['node_modules','__pycache__','venv'] and not (pathlib.Path(directory)/d).is_symlink()]
    if len(pathlib.Path(directory).relative_to(root).parts)>=3: dirs[:]=[]
    for name in names:
        path=pathlib.Path(directory)/name
        if name.startswith('.') or path.is_symlink() or not path.is_file(): continue
        rel=str(path.relative_to(root)).replace(os.sep,'/')
        if rel.startswith('Desktop/') and rel.endswith('.desktop') and rel.count('/')==1: continue
        stat=path.stat()
        files.append({'name':name,'path':rel,'size':stat.st_size,'modifiedAt':datetime.datetime.fromtimestamp(stat.st_mtime,datetime.timezone.utc).isoformat()})
        if len(files)>=200: break
    if len(files)>=200: break
print(json.dumps(files,ensure_ascii=False))`;
    const result = await this.vm.execute(`python3 -c ${shQuote(script)}`, botId);
    if (result.exitCode !== 0) throw new Error(result.stderr || '无法读取工作文件');
    return JSON.parse(result.stdout);
  }
  async collect(botId: string, runId: string) {
    const run = this.store.data.runs.find((item) => item.id === runId && item.botId === botId);
    if (!run) return;
    // A run bound to a design task wrote its files on this computer; the work computer may also hold some.
    const files = [
      ...(run.designSessionId && this.designerFiles ? await this.designerFiles.list(botId, run.designSessionId) : []),
      ...(this.vm.state.status === 'ready' ? await this.list(botId) : []),
    ];
    for (const file of files) {
      if (!isRunArtifact(file.path)) continue;
      if (
        file.path.startsWith('attachments/') &&
        this.store.data.attachments.some((attachment) => file.path.startsWith(`attachments/${attachment.id}/`))
      )
        continue;
      if (Date.parse(file.modifiedAt) < Date.parse(run.startedAt) - 2000) continue;
      if (
        this.store.data.artifacts.some(
          (item) => item.botId === botId && item.path === file.path && item.modifiedAt === file.modifiedAt,
        )
      )
        continue;
      this.store.data.artifacts.push({ id: randomUUID(), botId, runId, ...file });
    }
    this.store.save();
  }
  async read(botId: string, path: string, maxBytes = ATTACHMENT_LIMITS.fileBytes): Promise<Buffer> {
    this.store.bot(botId);
    path = artifactPath(path);
    const local = this.local(botId, path);
    if (local) return local.read(botId, path, maxBytes);
    const payload = Buffer.from(JSON.stringify({ path, maxBytes })).toString('base64');
    const script = `import pathlib,base64,json; a=json.loads(base64.b64decode('${payload}')); root=pathlib.Path.cwd().resolve(); p=(root/a['path']).resolve(); assert p.is_relative_to(root) and p.is_file(), 'File is outside workspace or missing'; assert p.stat().st_size<=a['maxBytes'], 'File exceeds preview/export limit'; data=p.open('rb').read(a['maxBytes']+1); assert len(data)<=a['maxBytes']; print(base64.b64encode(data).decode())`;
    const result = await this.vm.execute(
      `python3 -c ${shQuote(script)}`,
      botId,
      undefined,
      Math.ceil(maxBytes * 1.4) + 10000,
    );
    if (result.exitCode !== 0) throw new Error(result.stderr || '无法读取文件');
    return Buffer.from(result.stdout.trim(), 'base64');
  }
  /** `exact` only accepts a design file with this name and size, so a work-computer file never shows a design. */
  async previewLocalOffice(botId: string, name: string, size?: number, exact = false) {
    if (!this.designerFiles) return;
    const files = await this.designerFiles!.list(botId),
      stem = basename(name).replace(/\.[^.]+$/, '');
    const pptx =
      files.find((file) => file.name === name && (size === undefined || file.size === size)) ||
      (exact ? undefined : files.find((file) => file.name === name));
    if (pptx) return this.preview(botId, pptx.path);
    if (exact) return;
    const html = files.find((file) => file.name === stem + '.html' || file.name === stem + '.htm');
    if (html) return this.preview(botId, html.path);
  }
  private async localOfficeCompanion(botId: string, path: string) {
    const normalized = artifactPath(path),
      stem = basename(normalized).replace(/\.[^.]+$/, '');
    const parent = normalized.includes('/') ? normalized.slice(0, normalized.lastIndexOf('/')) : '';
    for (const ext of ['.html', '.htm']) {
      const companion = parent ? parent + '/' + stem + ext : stem + ext;
      try {
        const bytes = await this.read(botId, companion, 2 * 1024 * 1024);
        return {
          kind: 'web' as const,
          web: {
            kind: 'document' as const,
            format: 'html' as const,
            name: basename(companion),
            content: bytes.toString('utf8'),
            workspace: { botId, path: companion },
          },
        };
      } catch {}
    }
  }
  async preview(botId: string, path: string): Promise<ArtifactPreview> {
    const extension = extname(artifactPath(path)).toLowerCase();
    if (officeExtensions.has(extension) && this.local(botId, path))
      return (await this.localOfficeCompanion(botId, path)) || { kind: 'unsupported' };
    if (officeExtensions.has(extension))
      return officePreview(this.vm, botId, extension, await this.read(botId, path, OFFICE_PREVIEW_LIMIT));
    const imageTypes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp',
      '.avif': 'image/avif',
    };
    const videoTypes: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.m4v': 'video/x-m4v',
      '.mov': 'video/quicktime',
      '.webm': 'video/webm',
      '.mkv': 'video/x-matroska',
      '.ogv': 'video/ogg',
    };
    const audioTypes: Record<string, string> = {
      '.wav': 'audio/wav',
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.ogg': 'audio/ogg',
      '.opus': 'audio/ogg',
    };
    const isText = !imageTypes[extension] && sourceTextFile(path);
    if (videoTypes[extension] || audioTypes[extension]) {
      const kind = videoTypes[extension] ? ('video' as const) : ('audio' as const);
      const mime = videoTypes[extension] || audioTypes[extension];
      const normalized = artifactPath(path),
        local = this.local(botId, normalized);
      if (local && this.mediaStreams) {
        const hostPath = local.hostPath(botId, normalized);
        const link = lstatSync(hostPath),
          stat = statSync(hostPath);
        if (link.isSymbolicLink() || !stat.isFile() || stat.size > ATTACHMENT_LIMITS.fileBytes)
          throw Error('设计文件不存在或超过读取限制');
        const meta = this.videoMediaMeta?.(hostPath);
        return {
          kind,
          dataUrl: this.mediaStreams.register(
            { kind: 'file', path: hostPath, size: stat.size, mime },
            `local:${hostPath}:${stat.mtimeMs}:${stat.size}`,
          ),
          ...(meta?.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
          ...(meta?.width !== undefined ? { width: meta.width } : {}),
          ...(meta?.height !== undefined ? { height: meta.height } : {}),
          ...(meta?.posterDataUrl ? { posterDataUrl: meta.posterDataUrl } : {}),
        };
      }
      const bytes = await this.read(botId, path, ATTACHMENT_LIMITS.fileBytes);
      if (this.mediaStreams) {
        // Avoid holding large VM video/audio buffers in RAM by spilling to a bounded temp cache file
        if (bytes.byteLength > 4 * 1024 * 1024 && this.store.dir) {
          const cacheDir = join(this.store.dir, 'media-cache');
          mkdirSync(cacheDir, { recursive: true });
          const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 24);
          const cacheFile = join(cacheDir, `${digest}${extension}`);
          writeFileSync(cacheFile, bytes);
          this.pruneMediaCache(cacheDir, 16);
          const meta = this.videoMediaMeta?.(cacheFile);
          return {
            kind,
            dataUrl: this.mediaStreams.register(
              { kind: 'file', path: cacheFile, size: bytes.byteLength, mime },
              `artifact-file:${botId}:${normalized}:${digest}`,
            ),
            ...(meta?.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
            ...(meta?.width !== undefined ? { width: meta.width } : {}),
            ...(meta?.height !== undefined ? { height: meta.height } : {}),
            ...(meta?.posterDataUrl ? { posterDataUrl: meta.posterDataUrl } : {}),
          };
        }
        return {
          kind,
          dataUrl: this.mediaStreams.register({ kind: 'buffer', bytes, mime }, `artifact:${botId}:${normalized}`),
        };
      }
      return { kind, dataUrl: `data:${mime};base64,${bytes.toString('base64')}` };
    }
    if (!isText && !imageTypes[extension] && extension !== '.pdf') return { kind: 'unsupported' };
    const bytes = await this.read(botId, path, isText ? 2 * 1024 * 1024 : 15 * 1024 * 1024);
    if (imageTypes[extension])
      return { kind: 'image', dataUrl: `data:${imageTypes[extension]};base64,${bytes.toString('base64')}` };
    if (extension === '.pdf')
      return { kind: 'pdf', dataUrl: `data:application/pdf;base64,${bytes.toString('base64')}` };
    return {
      kind: extension === '.md' ? 'markdown' : ['.html', '.htm'].includes(extension) ? 'html' : 'text',
      content: bytes.toString('utf8').slice(0, 120000),
      truncated: bytes.toString('utf8').length > 120000,
    };
  }
  private pruneMediaCache(cacheDir: string, maxFiles: number) {
    try {
      const files = readdirSync(cacheDir);
      if (files.length <= maxFiles) return;
      const entries = files
        .map((name) => {
          const full = join(cacheDir, name);
          return { full, mtime: statSync(full).mtimeMs };
        })
        .sort((a, b) => a.mtime - b.mtime);
      for (const old of entries.slice(0, entries.length - maxFiles)) {
        try {
          unlinkSync(old.full);
        } catch {}
      }
    } catch {}
  }
  async open(botId: string, path: string) {
    this.store.bot(botId);
    path = artifactPath(path);
    const local = this.local(botId, path);
    if (local) {
      if (!this.openLocal) throw Error('请使用应用内预览或下载本机设计文件');
      await local.read(botId, path);
      const error = await this.openLocal(local.hostPath(botId, path));
      if (error) throw Error(error);
      return;
    }
    const payload = Buffer.from(path).toString('base64');
    const script = `import pathlib,base64,subprocess; root=pathlib.Path.cwd().resolve(); p=(root/base64.b64decode('${payload}').decode()).resolve(); assert p.is_relative_to(root) and p.is_file(); subprocess.Popen(['/usr/local/bin/aelion-session','xdg-open',str(p)],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)`;
    const result = await this.vm.execute(`python3 -c ${shQuote(script)}`, botId);
    if (result.exitCode !== 0) throw new Error(result.stderr);
  }
}
