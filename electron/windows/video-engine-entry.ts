// Browser entry running inside the hidden sandboxed Chromium video engine (aelion-video://engine/index.html).
// Executes AelionSDK media analysis, WebGL2 frame rendering, contact-sheet composition, and WebCodecs streaming export.
import { buildWaveformPeaks, detectBeats, detectSilence, StreamingLoudnessAnalyzer } from '@aelionsdk/audio';
import { probeCapabilities } from '@aelionsdk/capability';
import type { AelionProject } from '@aelionsdk/project-schema';
import {
  Aelion,
  ProductionMediaProvider,
  RuntimeMaterialRegistry,
  type AelionProfileExportOptions,
  type AelionRuntimeAssets,
} from '@aelionsdk/sdk';
import type { StreamTargetChunk } from 'mediabunny';
import {
  VIDEO_RUNTIME_ASSETS,
  VIDEO_RUNTIME_DIR,
  type VideoBeatMarker,
  type VideoExportFormat,
  type VideoExportQuality,
  type VideoFilmstripFrame,
  type VideoMediaProbe,
  type VideoSilenceSegment,
} from '../../shared/types/video-studio-types';
import { registerBuiltinVideoMaterials } from '../core/video/video-presets';
import type { VideoEngineBridge, VideoEngineRpcRequest } from './video-engine-preload';

declare global {
  interface Window {
    videoEngineBridge?: VideoEngineBridge;
  }
}

export interface EngineAssetRef {
  url: string;
  kind: 'video' | 'audio' | 'image' | 'font' | 'image-sequence';
  mime?: string;
}

export interface EngineAnalyzeMediaPayload {
  url: string;
  mimeType?: string;
  byteLength?: number;
  includeFilmstrip?: boolean;
  filmstripCount?: number;
  includeWaveform?: boolean;
  waveformPoints?: number;
  detectSilence?: boolean;
  detectBeats?: boolean;
  measureLoudness?: boolean;
  posterTimeSec?: number;
  maxPosterWidth?: number;
  /** Posters are WebP: a photo is a twentieth of its PNG, and transparency stays. A frame saved as a file asks for PNG. */
  posterType?: 'webp' | 'png';
}

export interface EngineRenderFramesPayload {
  projectJson: AelionProject;
  assets: Record<string, EngineAssetRef>;
  timestampsUs: number[];
  maxWidth?: number;
  contactSheet?: boolean;
}

export interface EngineRenderFramesResult {
  frames: VideoFilmstripFrame[];
  contactSheetPng?: Uint8Array;
  contactSheetWidth?: number;
  contactSheetHeight?: number;
}

/** One encoder to try for an mp4/webm export, with its bitrates in bits per second. */
interface EngineExportCandidate {
  profile: 'mp4-h264-aac' | 'mp4-hevc-aac' | 'mp4-av1-aac' | 'webm-vp9-opus';
  codec: 'h264' | 'hevc' | 'av1' | 'vp9';
  format: 'mp4' | 'webm';
  videoBitrate: number;
  audioBitrate: number;
}

/**
 * An export of a project the host has already sized for the output (planVideoExport and scaleProjectForExport in
 * electron/core/video/video-studio-media.ts): the engine renders the sequence as it is.
 */
export interface EngineExportPayload {
  jobId: string;
  projectJson: AelionProject;
  assets: Record<string, EngineAssetRef>;
  format: VideoExportFormat;
  quality: VideoExportQuality;
  /** mp4/webm: encoders in order of preference; the first that passes preflight is used. */
  candidates?: EngineExportCandidate[];
  /** png/jpeg/webp: the frame to export. */
  timeUs?: number;
  /** jpeg/webp: encoder quality 0..1. */
  stillQuality?: number;
  /** Video, sound and GIF: only this part of the timeline. */
  range?: { startUs: number; endUs: number };
}

export interface EngineExportResult {
  negotiatedFormat: VideoExportFormat;
  negotiatedCodec: string;
  bytesWritten: number;
}

export interface EngineAssetFilmstripPayload {
  url: string;
  mimeType?: string;
  /** Changes when the file does; decoders opened for an older file are not reused. */
  stamp: string;
  image?: boolean;
  /** Source times to show, ascending. */
  timesUs: number[];
  height: number;
}

export interface EngineAssetFilmstripResult {
  /** JPEG data URLs, one per requested time (in order). */
  frames: VideoFilmstripFrame[];
}

export interface EngineAssetWaveformPayload {
  url: string;
  mimeType?: string;
  stamp: string;
  pointsPerSecond: number;
  maxPoints: number;
}

export interface EngineAssetWaveformResult {
  durationUs: number;
  pointsPerSecond: number;
  peaks: number[];
}

export interface EngineCapabilitiesResult {
  supportedExportFormats: VideoExportFormat[];
  codecs: {
    h264: boolean;
    vp9: boolean;
    av1: boolean;
    hevc: boolean;
    aac: boolean;
    opus: boolean;
  };
}

/** Worker and worklet URLs, resolved on use so the module can also be loaded outside the engine page. */
function runtimeAssets(): AelionRuntimeAssets {
  const url = (name: string) => new URL(`/${VIDEO_RUNTIME_DIR}/${name}`, location.href).href;
  return {
    rendererWorker: url(VIDEO_RUNTIME_ASSETS.rendererWorker),
    exportWorker: url(VIDEO_RUNTIME_ASSETS.exportWorker),
    sharedAudioWorklet: url(VIDEO_RUNTIME_ASSETS.sharedAudioWorklet),
    transferableAudioWorklet: url(VIDEO_RUNTIME_ASSETS.transferableAudioWorklet),
  };
}

const STANDARD_FRAME_RATES = [24_000 / 1_001, 24, 25, 30_000 / 1_001, 30, 50, 60_000 / 1_001, 60];

/**
 * A video track's frame rate from its own frames' presentation times, so a longer audio track does not lower it.
 * Rates within 0.1% of a standard rate are that rate.
 */
export function videoTrackFrameRate(
  samples: readonly { presentationTimestampUs: number; durationUs: number }[] | undefined,
): number | undefined {
  if (!samples?.length) return undefined;
  let firstUs = Infinity;
  let lastUs = -Infinity;
  for (const sample of samples) {
    firstUs = Math.min(firstUs, sample.presentationTimestampUs);
    lastUs = Math.max(lastUs, sample.presentationTimestampUs);
  }
  // Frame intervals between the first and last frame; a single frame only has its own duration.
  const measured =
    samples.length > 1 && lastUs > firstUs
      ? ((samples.length - 1) * 1_000_000) / (lastUs - firstUs)
      : samples[0]!.durationUs > 0
        ? 1_000_000 / samples[0]!.durationUs
        : undefined;
  if (measured === undefined || !Number.isFinite(measured)) return undefined;
  const nearest = STANDARD_FRAME_RATES.reduce((best, rate) =>
    Math.abs(measured - rate) < Math.abs(measured - best) ? rate : best,
  );
  return Number((Math.abs(measured - nearest) <= nearest * 0.001 ? nearest : measured).toFixed(3));
}

const materialRegistry = new RuntimeMaterialRegistry();
registerBuiltinVideoMaterials(materialRegistry);

const activeExportAborts = new Map<string, AbortController>();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function bitmapToImageBytes(
  source: ImageBitmap | VideoFrame | OffscreenCanvas,
  maxWidth?: number,
  type: 'image/png' | 'image/webp' = 'image/png',
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const srcW =
    source instanceof VideoFrame ? source.displayWidth : source instanceof ImageBitmap ? source.width : source.width;
  const srcH =
    source instanceof VideoFrame ? source.displayHeight : source instanceof ImageBitmap ? source.height : source.height;
  const scale = maxWidth && srcW > maxWidth ? maxWidth / srcW : 1;
  const width = Math.max(2, Math.round(srcW * scale));
  const height = Math.max(2, Math.round(srcH * scale));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
  ctx.drawImage(source, 0, 0, width, height);
  const blob = await canvas.convertToBlob(type === 'image/webp' ? { type, quality: 0.82 } : { type });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, width, height };
}

function formatTimeBadge(timeUs: number): string {
  const sec = Math.max(0, timeUs / 1_000_000);
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

async function buildContactSheet(
  frames: Array<{ timeUs: number; bitmap: ImageBitmap | VideoFrame; width: number; height: number }>,
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const count = frames.length;
  const cols = count === 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const cellW = frames[0]!.width;
  const cellH = frames[0]!.height;
  const pad = 8;
  const totalW = cols * cellW + (cols + 1) * pad;
  const totalH = rows * cellH + (rows + 1) * pad;
  const canvas = new OffscreenCanvas(totalW, totalH);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');

  ctx.fillStyle = '#111318';
  ctx.fillRect(0, 0, totalW, totalH);

  const fontSize = Math.max(12, Math.min(20, Math.round(cellH * 0.06)));
  ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;

  frames.forEach((frame, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const x = pad + col * (cellW + pad);
    const y = pad + row * (cellH + pad);
    ctx.drawImage(frame.bitmap, x, y, cellW, cellH);

    const label = `#${index + 1}  ${formatTimeBadge(frame.timeUs)}`;
    const metrics = ctx.measureText(label);
    const badgeW = Math.ceil(metrics.width) + 16;
    const badgeH = fontSize + 10;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(x + 6, y + 6, badgeW, badgeH);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 14, y + 6 + badgeH / 2);
  });

  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, width: totalW, height: totalH };
}

function registerProjectAssets(provider: ProductionMediaProvider, assets: Record<string, EngineAssetRef>): void {
  for (const [assetId, info] of Object.entries(assets)) {
    if (info.kind === 'font' || info.kind === 'image-sequence') continue;
    provider.registerUrl(assetId, info.url, {
      kind: info.kind === 'image' ? 'image' : 'media',
      ...(info.mime ? { mimeType: info.mime } : {}),
    });
  }
}

/** Whether any of these codec strings encodes 1080p30 here. */
async function encodes(codecs: string[]): Promise<boolean> {
  if (typeof VideoEncoder !== 'function') return false;
  for (const codec of codecs) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported({
        codec,
        width: 1920,
        height: 1080,
        framerate: 30,
        bitrate: 6_000_000,
      });
      if (supported) return true;
    } catch {
      // Not this one.
    }
  }
  return false;
}

async function handleCapabilities(): Promise<EngineCapabilitiesResult> {
  const report = await probeCapabilities();
  const videoEnc = new Set(
    report.codecs.filter((c) => c.kind === 'video-encoder' && c.supported).map((c) => c.codec.toLowerCase()),
  );
  const audioEnc = new Set(
    report.codecs.filter((c) => c.kind === 'audio-encoder' && c.supported).map((c) => c.codec.toLowerCase()),
  );
  const hasAny = (set: Set<string>, prefixes: string[]) =>
    [...set].some((codec) => prefixes.some((p) => codec.startsWith(p)));

  // The generic probe asks for H.264 at level 3.0, which cannot hold 1080p; ask for a level that can.
  const h264 = hasAny(videoEnc, ['avc1', 'h264']) || (await encodes(['avc1.640028', 'avc1.4d0028', 'avc1.420028']));
  const vp9 = hasAny(videoEnc, ['vp09', 'vp9']);
  const av1 = hasAny(videoEnc, ['av01', 'av1']);
  const hevc = hasAny(videoEnc, ['hvc1', 'hev1', 'hevc']);
  const aac = hasAny(audioEnc, ['mp4a', 'aac']);
  const opus = hasAny(audioEnc, ['opus']);

  const supportedExportFormats: VideoExportFormat[] = ['wav', 'gif', 'png', 'jpeg', 'webp'];
  if (h264 || vp9) supportedExportFormats.unshift('mp4');
  if (vp9) supportedExportFormats.splice(supportedExportFormats.includes('mp4') ? 1 : 0, 0, 'webm');

  return {
    supportedExportFormats,
    codecs: { h264, vp9, av1, hevc, aac, opus },
  };
}

async function analyzeAudioFallback(url: string, payload: EngineAnalyzeMediaPayload): Promise<VideoMediaProbe> {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Failed to fetch media for audio fallback: ${resp.status}`);
  const arr = await resp.arrayBuffer();
  const ctx = new OfflineAudioContext(2, 1, 48_000);
  const decoded = await ctx.decodeAudioData(arr);
  const sampleRate = decoded.sampleRate;
  const channels = decoded.numberOfChannels;
  const totalFrames = decoded.length;
  const durationUs = Math.max(1, Math.round((totalFrames / sampleRate) * 1_000_000));
  const interleaved = new Float32Array(totalFrames * channels);
  for (let ch = 0; ch < channels; ch += 1) {
    const channelData = decoded.getChannelData(ch);
    for (let f = 0; f < totalFrames; f += 1) {
      interleaved[f * channels + ch] = channelData[f] ?? 0;
    }
  }
  const readFrames = async (startFrame: number, frameCount: number): Promise<Float32Array> => {
    const out = new Float32Array(frameCount * channels);
    const start = startFrame * channels;
    const end = Math.min(interleaved.length, start + out.length);
    if (start < end) out.set(interleaved.subarray(start, end), 0);
    return out;
  };
  const extras = await runAudioAnalysis(sampleRate, channels, totalFrames, readFrames, payload);
  return {
    mimeType: payload.mimeType,
    byteLength: payload.byteLength ?? arr.byteLength,
    durationUs,
    hasVideo: false,
    hasAudio: true,
    sampleRate,
    channels,
    ...extras,
  };
}

async function runAudioAnalysis(
  sampleRate: number,
  channelCount: number,
  totalFrames: number,
  readFrames: (startFrame: number, frameCount: number, signal?: AbortSignal) => Promise<Float32Array>,
  payload: EngineAnalyzeMediaPayload,
): Promise<Pick<VideoMediaProbe, 'waveform' | 'silences' | 'beats' | 'loudness'>> {
  const result: Pick<VideoMediaProbe, 'waveform' | 'silences' | 'beats' | 'loudness'> = {};
  if (totalFrames <= 0) return result;

  if (payload.includeWaveform) {
    const maxPoints = Math.min(2000, Math.max(16, payload.waveformPoints ?? 120));
    const windowFrames = Math.max(1, Math.ceil(totalFrames / maxPoints));
    const wf = await buildWaveformPeaks({
      sampleRate,
      channelCount,
      totalFrames,
      windowFrames,
      maxPoints,
      readFrames,
    });
    result.waveform = wf.peaks.map((peak) => {
      let maxAbs = 0;
      for (let i = 0; i < peak.max.length; i += 1) {
        maxAbs = Math.max(maxAbs, Math.abs(peak.max[i] ?? 0), Math.abs(peak.min[i] ?? 0));
      }
      return Number(Math.min(1, maxAbs).toFixed(4));
    });
  }

  if (payload.detectSilence) {
    const sil = await detectSilence({
      sampleRate,
      channelCount,
      totalFrames,
      thresholdDb: -42,
      minimumSilenceUs: 250_000,
      paddingUs: 20_000,
      readFrames,
    });
    result.silences = sil.silent.map((seg): VideoSilenceSegment => {
      const startUs = Math.round((seg.startFrame / sampleRate) * 1_000_000);
      const endUs = Math.round(((seg.startFrame + seg.frameCount) / sampleRate) * 1_000_000);
      return { startUs, endUs, durationUs: Math.max(0, endUs - startUs) };
    });
  }

  if (payload.detectBeats) {
    const beatsRes = await detectBeats({
      sampleRate,
      channelCount,
      totalFrames,
      readFrames,
    });
    result.beats = beatsRes.beats.map((b): VideoBeatMarker => ({
      timeUs: Math.round((b.frame / sampleRate) * 1_000_000),
      strength: Number(b.strength.toFixed(3)),
    }));
  }

  if (payload.measureLoudness) {
    const analyzer = new StreamingLoudnessAnalyzer(sampleRate, channelCount);
    const block = 16_384;
    for (let start = 0; start < totalFrames; start += block) {
      const count = Math.min(block, totalFrames - start);
      analyzer.process(await readFrames(start, count));
    }
    const report = analyzer.finish();
    result.loudness = {
      integratedLufs: Number.isFinite(report.integratedLufs) ? Number(report.integratedLufs.toFixed(2)) : -70,
      truePeakDbtp: Number.isFinite(report.truePeakDbtp) ? Number(report.truePeakDbtp.toFixed(2)) : -70,
    };
  }

  return result;
}

async function handleAnalyzeMedia(payload: EngineAnalyzeMediaPayload): Promise<VideoMediaProbe> {
  const isImage = Boolean(payload.mimeType?.startsWith('image/'));
  const provider = new ProductionMediaProvider({ maxConcurrentOperations: 2 });
  const assetId = 'analyze_asset';
  try {
    provider.registerUrl(assetId, payload.url, {
      kind: isImage ? 'image' : 'media',
      ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
    });

    let probed: Awaited<ReturnType<ProductionMediaProvider['probe']>>;
    try {
      probed = await provider.probe(assetId, { purpose: 'export' });
    } catch (error) {
      if (!isImage && (payload.mimeType?.startsWith('audio/') || /\.(wav|mp3|ogg|flac|m4a|aac)/i.test(payload.url))) {
        return await analyzeAudioFallback(payload.url, payload);
      }
      throw error;
    }

    const index = probed.index;
    const videoTrack = index.tracks.find((t) => t.kind === 'video');
    const audioTrack = index.tracks.find((t) => t.kind === 'audio');
    const durationUs = index.durationUs;

    const fps = videoTrack && !isImage ? videoTrackFrameRate(index.samples[videoTrack.id]) : undefined;

    let posterDataUrl: string | undefined;
    let filmstrip: VideoFilmstripFrame[] | undefined;

    if (videoTrack) {
      const posterTimeUs = isImage
        ? 0
        : payload.posterTimeSec !== undefined
          ? Math.max(0, Math.min(durationUs - 1, Math.round(payload.posterTimeSec * 1_000_000)))
          : Math.min(Math.round(durationUs * 0.1), 1_000_000);
      try {
        const frame = await provider.frameAt(assetId, 0, posterTimeUs, undefined, {
          purpose: 'preview',
          maxDimension: payload.maxPosterWidth ?? 480,
          transient: true,
        });
        try {
          const type = payload.posterType === 'png' ? 'image/png' : 'image/webp';
          const poster = await bitmapToImageBytes(frame, payload.maxPosterWidth ?? 480, type);
          posterDataUrl = `data:${type};base64,${bytesToBase64(poster.bytes)}`;
        } finally {
          frame.close();
        }
      } catch {
        // Non-fatal if poster decode fails
      }

      if (payload.includeFilmstrip && !isImage && durationUs > 0) {
        const count = Math.min(24, Math.max(1, payload.filmstripCount ?? 8));
        filmstrip = [];
        for (let i = 0; i < count; i += 1) {
          const tUs = Math.min(durationUs - 1, Math.round(((i + 0.5) / count) * durationUs));
          try {
            const frame = await provider.frameAt(assetId, 0, tUs, undefined, {
              purpose: 'preview',
              maxDimension: 240,
              transient: true,
            });
            try {
              const png = await bitmapToImageBytes(frame, 240);
              filmstrip.push({
                timeUs: tUs,
                dataUrl: `data:image/png;base64,${bytesToBase64(png.bytes)}`,
                width: png.width,
                height: png.height,
              });
            } finally {
              frame.close();
            }
          } catch {
            // Skip failed frame
          }
        }
      }
    }

    let sampleRate: number | undefined;
    let channels: number | undefined;
    let audioExtras: Pick<VideoMediaProbe, 'waveform' | 'silences' | 'beats' | 'loudness'> = {};

    if (audioTrack) {
      const needAudioScan = Boolean(
        payload.includeWaveform || payload.detectSilence || payload.detectBeats || payload.measureLoudness,
      );
      try {
        const probeBlock = await provider.pcmRange(assetId, 0, 0, Math.min(durationUs, 100_000));
        sampleRate = probeBlock.sampleRate;
        channels = probeBlock.channelCount;
        if (needAudioScan && sampleRate > 0 && channels > 0) {
          const totalFrames = Math.max(0, Math.floor((durationUs * sampleRate) / 1_000_000));
          const sr = sampleRate;
          const ch = channels;
          const readFrames = async (startFrame: number, frameCount: number, signal?: AbortSignal) => {
            const startUs = Math.round((startFrame / sr) * 1_000_000);
            const durUs = Math.max(1, Math.ceil((frameCount / sr) * 1_000_000));
            const block = await provider.pcmRange(assetId, 0, startUs, durUs, signal);
            const out = new Float32Array(frameCount * ch);
            const copyLen = Math.min(out.length, block.interleaved.length);
            if (copyLen > 0) out.set(block.interleaved.subarray(0, copyLen), 0);
            return out;
          };
          audioExtras = await runAudioAnalysis(sr, ch, totalFrames, readFrames, payload);
        }
      } catch {
        // Non-fatal if PCM decode fails
      }
    }

    return {
      ...(payload.mimeType ? { mimeType: payload.mimeType } : {}),
      ...(payload.byteLength !== undefined ? { byteLength: payload.byteLength } : {}),
      durationUs,
      ...(videoTrack ? { width: videoTrack.codedWidth, height: videoTrack.codedHeight } : {}),
      ...(fps !== undefined ? { fps } : {}),
      hasVideo: Boolean(videoTrack),
      hasAudio: Boolean(audioTrack),
      ...(sampleRate !== undefined ? { sampleRate } : {}),
      ...(channels !== undefined ? { channels } : {}),
      codecs: {
        ...(videoTrack?.codec ? { video: videoTrack.codec } : {}),
        ...(audioTrack?.codec ? { audio: audioTrack.codec } : {}),
      },
      ...(posterDataUrl ? { posterDataUrl } : {}),
      ...(filmstrip ? { filmstrip } : {}),
      ...audioExtras,
    };
  } finally {
    await provider.dispose();
  }
}

async function handleRenderFrames(payload: EngineRenderFramesPayload): Promise<EngineRenderFramesResult> {
  const provider = new ProductionMediaProvider({ maxConcurrentOperations: 2 });
  registerProjectAssets(provider, payload.assets);
  const session = await Aelion.createSession({
    media: provider,
    materials: materialRegistry,
    runtimeAssets: runtimeAssets(),
    skipAjvCompile: true,
    schemaValidationMode: 'structural',
  });

  const bitmapsToClose: Array<ImageBitmap | VideoFrame> = [];
  try {
    await session.loadProject(payload.projectJson);
    const seq = payload.projectJson.sequences[payload.projectJson.settings.defaultSequenceId];
    const seqWidth = seq?.format.width ?? 1920;
    const renderScale =
      payload.maxWidth && seqWidth > payload.maxWidth ? Math.max(0.1, Math.min(1, payload.maxWidth / seqWidth)) : 1;

    const frames: VideoFilmstripFrame[] = [];
    const sheetInputs: Array<{ timeUs: number; bitmap: ImageBitmap | VideoFrame; width: number; height: number }> = [];

    for (const rawTimeUs of payload.timestampsUs) {
      const timeUs = Math.max(0, Math.round(rawTimeUs));
      const rendered = await session.preview.renderFrame({
        timeUs,
        quality: 'full',
        renderScale,
      });
      if (payload.contactSheet) {
        bitmapsToClose.push(rendered.bitmap);
        const png = await bitmapToImageBytes(rendered.bitmap, payload.maxWidth);
        frames.push({
          timeUs,
          dataUrl: `data:image/png;base64,${bytesToBase64(png.bytes)}`,
          width: png.width,
          height: png.height,
        });
        sheetInputs.push({ timeUs, bitmap: rendered.bitmap, width: png.width, height: png.height });
      } else {
        try {
          const png = await bitmapToImageBytes(rendered.bitmap, payload.maxWidth);
          frames.push({
            timeUs,
            dataUrl: `data:image/png;base64,${bytesToBase64(png.bytes)}`,
            width: png.width,
            height: png.height,
          });
        } finally {
          rendered.bitmap.close();
        }
      }
    }

    if (payload.contactSheet && sheetInputs.length > 0) {
      const sheet = await buildContactSheet(sheetInputs);
      return {
        frames,
        contactSheetPng: sheet.bytes,
        contactSheetWidth: sheet.width,
        contactSheetHeight: sheet.height,
      };
    }

    return { frames };
  } finally {
    for (const bmp of bitmapsToClose) bmp.close();
    await session.dispose();
    await provider.dispose();
  }
}

function stillProfile(format: VideoExportFormat): 'still-png' | 'still-jpeg' | 'still-webp' {
  return format === 'jpeg' ? 'still-jpeg' : format === 'webp' ? 'still-webp' : 'still-png';
}

async function handleExportProject(
  payload: EngineExportPayload,
  bridge: VideoEngineBridge,
): Promise<EngineExportResult> {
  const controller = new AbortController();
  activeExportAborts.set(payload.jobId, controller);
  const provider = new ProductionMediaProvider({ maxConcurrentOperations: 2 });
  registerProjectAssets(provider, payload.assets);

  const session = await Aelion.createSession({
    media: provider,
    materials: materialRegistry,
    runtimeAssets: runtimeAssets(),
    skipAjvCompile: true,
    schemaValidationMode: 'structural',
  });

  try {
    bridge.sendProgress({ jobId: payload.jobId, progress: 0.02, stage: 'preparing' });
    await session.loadProject(payload.projectJson);

    let bytesWritten = 0;
    const createChunkSink = () =>
      new WritableStream<StreamTargetChunk>({
        async write(chunk) {
          if (controller.signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
          const copy = new Uint8Array(chunk.data.byteLength);
          copy.set(chunk.data);
          bytesWritten = Math.max(bytesWritten, chunk.position + copy.byteLength);
          await bridge.sendExportChunk({
            jobId: payload.jobId,
            position: chunk.position,
            data: copy,
          });
        },
      });
    const noopSink = () => new WritableStream<StreamTargetChunk>({});
    const progress = (stage: string) => (p: number) =>
      bridge.sendProgress({ jobId: payload.jobId, progress: p, stage });
    const range = payload.range ? { range: payload.range } : {};

    let negotiatedFormat: VideoExportFormat = payload.format;
    let negotiatedCodec = '';
    let exportOpts: AelionProfileExportOptions;

    if (payload.format === 'mp4' || payload.format === 'webm') {
      const candidates = payload.candidates?.length
        ? payload.candidates
        : [
            payload.format === 'webm'
              ? ({ profile: 'webm-vp9-opus', codec: 'vp9', format: 'webm' } as const)
              : ({ profile: 'mp4-h264-aac', codec: 'h264', format: 'mp4' } as const),
          ].map((candidate) => ({ ...candidate, videoBitrate: 6_000_000, audioBitrate: 192_000 }));
      const rejected: string[] = [];
      let chosen: EngineExportCandidate | undefined;
      for (const candidate of candidates) {
        const preflight = await session.export.preflightProfile({
          profile: candidate.profile,
          sink: noopSink(),
          videoBitrate: candidate.videoBitrate,
          audioBitrate: candidate.audioBitrate,
          execution: 'worker',
        });
        if (preflight.ok) {
          chosen = candidate;
          break;
        }
        rejected.push(
          `${candidate.codec}: ${preflight.issues.map((issue) => issue.message).join('; ') || 'unsupported'}`,
        );
      }
      if (!chosen) throw new Error(`Export preflight failed: ${rejected.join(' | ') || 'No supported video encoder'}`);
      const requested = candidates[0]!;
      negotiatedFormat = chosen.format;
      negotiatedCodec = `${chosen.codec}/${chosen.format === 'webm' ? 'opus' : 'aac'}`;
      if (chosen !== requested) negotiatedCodec += ` (fallback from ${requested.codec})`;
      exportOpts = {
        profile: chosen.profile,
        sink: createChunkSink(),
        videoBitrate: chosen.videoBitrate,
        audioBitrate: chosen.audioBitrate,
        execution: 'worker',
        signal: controller.signal,
        onProgress: progress('encoding'),
        ...range,
      };
    } else if (payload.format === 'wav') {
      negotiatedCodec = 'pcm-s16';
      exportOpts = {
        profile: 'audio-wav',
        sampleFormat: 's16',
        sink: createChunkSink(),
        signal: controller.signal,
        onProgress: progress('mixing'),
        ...range,
      };
    } else if (payload.format === 'gif') {
      negotiatedCodec = 'gif';
      exportOpts = {
        profile: 'animated-gif',
        loopCount: 0,
        sink: createChunkSink(),
        signal: controller.signal,
        onProgress: progress('encoding'),
        ...range,
      };
    } else if (payload.format === 'png' || payload.format === 'jpeg' || payload.format === 'webp') {
      negotiatedCodec = payload.format;
      exportOpts = {
        profile: stillProfile(payload.format),
        timeUs: Math.max(0, Math.round(payload.timeUs ?? 0)),
        ...(payload.format !== 'png' && payload.stillQuality !== undefined ? { quality: payload.stillQuality } : {}),
        sink: createChunkSink(),
        signal: controller.signal,
        onProgress: progress('rendering'),
      };
    } else {
      throw new Error(`The video engine does not export ${payload.format}`);
    }

    bridge.sendProgress({ jobId: payload.jobId, progress: 0.05, stage: 'encoding' });
    await session.export.startProfile(exportOpts);
    bridge.sendProgress({ jobId: payload.jobId, progress: 1, stage: 'completed' });
    return { negotiatedFormat, negotiatedCodec, bytesWritten };
  } finally {
    activeExportAborts.delete(payload.jobId);
    await session.dispose();
    await provider.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Asset filmstrips and waveforms. Each asset keeps one provider for a while, so its sample index is read once and
// its decoder carries on from one request to the next; work on one asset runs in order.

interface AssetDecoder {
  provider: ProductionMediaProvider;
  lastUsed: number;
  chain: Promise<unknown>;
}

const ASSET_DECODER_LIMIT = 3;
const ASSET_DECODER_IDLE_MS = 30_000;
const assetDecoders = new Map<string, AssetDecoder>();
let assetDecoderSweep: ReturnType<typeof setInterval> | undefined;

function disposeAssetDecoder(key: string): void {
  const entry = assetDecoders.get(key);
  if (!entry) return;
  assetDecoders.delete(key);
  void entry.chain.catch(() => undefined).finally(() => entry.provider.dispose());
}

/** Runs `work` with the asset's provider, after the work already queued for that asset. */
function withAssetDecoder<T>(
  input: { url: string; mimeType?: string; stamp: string; image?: boolean },
  work: (provider: ProductionMediaProvider) => Promise<T>,
): Promise<T> {
  const key = `${input.url}#${input.stamp}`;
  let entry = assetDecoders.get(key);
  if (!entry) {
    const provider = new ProductionMediaProvider({ maxConcurrentOperations: 1, maxDecodeSessions: 1 });
    provider.registerUrl('asset', input.url, {
      kind: input.image || input.mimeType?.startsWith('image/') ? 'image' : 'media',
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
    });
    entry = { provider, lastUsed: Date.now(), chain: Promise.resolve() };
    assetDecoders.set(key, entry);
    while (assetDecoders.size > ASSET_DECODER_LIMIT) {
      const oldest = [...assetDecoders.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]!;
      disposeAssetDecoder(oldest[0]);
    }
    assetDecoderSweep ??= setInterval(() => {
      for (const [k, value] of assetDecoders)
        if (Date.now() - value.lastUsed > ASSET_DECODER_IDLE_MS) disposeAssetDecoder(k);
      if (!assetDecoders.size) {
        clearInterval(assetDecoderSweep);
        assetDecoderSweep = undefined;
      }
    }, 10_000);
  }
  const current = entry;
  const run = current.chain
    .catch(() => undefined)
    .then(() => {
      current.lastUsed = Date.now();
      return work(current.provider);
    })
    .finally(() => {
      current.lastUsed = Date.now();
    });
  current.chain = run;
  return run;
}

async function frameToJpeg(frame: VideoFrame, height: number): Promise<VideoFilmstripFrame> {
  const sourceW = frame.displayWidth || frame.codedWidth;
  const sourceH = frame.displayHeight || frame.codedHeight;
  const width = Math.max(2, Math.round((height * sourceW) / Math.max(1, sourceH)));
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
  ctx.drawImage(frame, 0, 0, width, height);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { timeUs: 0, dataUrl: `data:image/jpeg;base64,${bytesToBase64(bytes)}`, width, height };
}

async function handleAssetFilmstrip(payload: EngineAssetFilmstripPayload): Promise<EngineAssetFilmstripResult> {
  const height = Math.max(8, Math.min(720, Math.round(payload.height)));
  return withAssetDecoder(payload, async (provider) => {
    const frames: VideoFilmstripFrame[] = [];
    let still: VideoFilmstripFrame | undefined;
    for (const rawTimeUs of payload.timesUs) {
      const timeUs = Math.max(0, Math.round(rawTimeUs));
      if (payload.image && still) {
        frames.push({ ...still, timeUs });
        continue;
      }
      // Preview decode keeps the resident decoder: frames asked in order decode on from the last one.
      const frame = await provider.frameAt('asset', 0, timeUs, undefined, {
        purpose: 'preview',
        maxDimension: height * 4,
      });
      try {
        const jpeg = { ...(await frameToJpeg(frame, height)), timeUs };
        if (payload.image) still = jpeg;
        frames.push(jpeg);
      } finally {
        frame.close();
      }
    }
    return { frames };
  });
}

/** Folds interleaved PCM starting at `startFrame` into per-point peaks (max |sample| over all channels). */
function accumulatePeaks(
  peaks: Float32Array,
  pcm: Float32Array,
  channels: number,
  startFrame: number,
  framesPerPoint: number,
): void {
  const frames = Math.floor(pcm.length / channels);
  let frame = 0;
  while (frame < frames) {
    const point = Math.floor((startFrame + frame) / framesPerPoint);
    if (point >= peaks.length) return;
    const pointEnd = Math.min(frames, Math.ceil((point + 1) * framesPerPoint) - startFrame);
    let peak = peaks[point]!;
    for (let at = frame * channels, end = Math.max(frame + 1, pointEnd) * channels; at < end; at += 1) {
      const value = Math.abs(pcm[at] ?? 0);
      if (value > peak) peak = value;
    }
    peaks[point] = Math.min(1, peak);
    frame = Math.max(frame + 1, pointEnd);
  }
}

const WAVEFORM_WINDOW_US = 10_000_000;

async function handleAssetWaveform(payload: EngineAssetWaveformPayload): Promise<EngineAssetWaveformResult> {
  const pointsFor = (durationUs: number) => {
    const seconds = Math.max(1, durationUs) / 1_000_000;
    const pointsPerSecond = Math.max(0.001, Math.min(payload.pointsPerSecond, payload.maxPoints / seconds));
    const count = Math.max(1, Math.min(payload.maxPoints, Math.ceil(seconds * pointsPerSecond - 1e-9)));
    return { pointsPerSecond, count };
  };
  try {
    return await withAssetDecoder(payload, async (provider) => {
      const probed = await provider.probe('asset', { purpose: 'export' });
      const durationUs = probed.index.durationUs;
      if (!probed.index.tracks.some((track) => track.kind === 'audio')) {
        throw new Error('This media has no sound');
      }
      const first = await provider.pcmRange('asset', 0, 0, Math.min(durationUs, 100_000));
      const { pointsPerSecond, count } = pointsFor(durationUs);
      const peaks = new Float32Array(count);
      const framesPerPoint = first.sampleRate / pointsPerSecond;
      // Decoded a window at a time, so a long file never sits in memory whole.
      for (let startUs = 0; startUs < durationUs; startUs += WAVEFORM_WINDOW_US) {
        const lengthUs = Math.min(WAVEFORM_WINDOW_US, durationUs - startUs);
        const block = await provider.pcmRange('asset', 0, startUs, lengthUs);
        const startFrame = Math.round((startUs * block.sampleRate) / 1_000_000);
        accumulatePeaks(peaks, block.interleaved, block.channelCount, startFrame, framesPerPoint);
      }
      return { durationUs, pointsPerSecond, peaks: Array.from(peaks, (peak) => Math.round(peak * 10_000) / 10_000) };
    });
  } catch (error) {
    // Containers the demuxer cannot read (some MP3 and OGG files) go through the browser's own decoder, whole.
    if (!(payload.mimeType?.startsWith('audio/') || /\.(wav|mp3|ogg|flac|m4a|aac|opus)(?:$|[?#])/i.test(payload.url))) {
      throw error;
    }
    const resp = await fetch(payload.url);
    if (!resp.ok) throw new Error(`Failed to fetch media for waveform: ${resp.status}`);
    const decoded = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await resp.arrayBuffer());
    const durationUs = Math.max(1, Math.round((decoded.length / decoded.sampleRate) * 1_000_000));
    const { pointsPerSecond, count } = pointsFor(durationUs);
    const peaks = new Float32Array(count);
    const framesPerPoint = decoded.sampleRate / pointsPerSecond;
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      accumulatePeaks(peaks, decoded.getChannelData(channel), 1, 0, framesPerPoint);
    }
    return { durationUs, pointsPerSecond, peaks: Array.from(peaks, (peak) => Math.round(peak * 10_000) / 10_000) };
  }
}

function bootstrap(): void {
  // Only the engine page has the bridge; loading this module anywhere else (tests) does nothing.
  const bridge = typeof window === 'undefined' ? undefined : window.videoEngineBridge;
  if (!bridge) return;

  bridge.onCancel((jobId) => {
    activeExportAborts.get(jobId)?.abort(new DOMException('Export cancelled by user', 'AbortError'));
  });

  bridge.onRequest((req: VideoEngineRpcRequest) => {
    void (async () => {
      try {
        let result: unknown;
        switch (req.action) {
          case 'capabilities':
            result = await handleCapabilities();
            break;
          case 'analyzeMedia':
            result = await handleAnalyzeMedia(req.payload as EngineAnalyzeMediaPayload);
            break;
          case 'renderFrames':
            result = await handleRenderFrames(req.payload as EngineRenderFramesPayload);
            break;
          case 'exportProject':
            result = await handleExportProject(req.payload as EngineExportPayload, bridge);
            break;
          case 'assetFilmstrip':
            result = await handleAssetFilmstrip(req.payload as EngineAssetFilmstripPayload);
            break;
          case 'assetWaveform':
            result = await handleAssetWaveform(req.payload as EngineAssetWaveformPayload);
            break;
          default:
            throw new Error(`Unknown video engine action: ${String(req.action)}`);
        }
        bridge.sendResponse({ id: req.id, ok: true, result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        bridge.sendResponse({ id: req.id, ok: false, error: message });
      }
    })();
  });

  bridge.ready();
}

bootstrap();
