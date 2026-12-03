// Video Studio media work in the main process: export planning (size, frame rate, codec order and bitrates), subtitle
// files, and the asset filmstrips, waveforms and file dialogs the editor asks for. Filmstrips and waveforms are
// decoded by the hidden engine window and cached under the project's cache directory.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { JsonObject, JsonValue } from '@aelionsdk/core';
import type { AelionProject } from '@aelionsdk/project-schema';
import type { OpenDialogOptions, SaveDialogOptions } from 'electron';
import { serializeSrt, serializeWebVtt, type CaptionCue } from '@aelionsdk/render-ir';
import { AppError } from '../../../shared/errors';
import { translate } from '../../../shared/i18n';
import type {
  VideoAssetFilmstripInput,
  VideoAssetWaveform,
  VideoAssetWaveformInput,
  VideoExportCodec,
  VideoExportFormat,
  VideoExportQuality,
  VideoEffectPreset,
  VideoExportRequest,
  VideoFilmstripFrame,
} from '../../../shared/types/video-studio-types';
import type { VideoEngineBackend } from '../../windows/video-engine-window';
import { presetForEffectDefinition } from './video-presets';
import type { VideoProjects } from './video-projects';

export interface FrameRate {
  numerator: number;
  denominator: number;
}

export const VIDEO_EXPORT_FORMATS: readonly VideoExportFormat[] = [
  'mp4',
  'webm',
  'wav',
  'gif',
  'png',
  'jpeg',
  'webp',
  'srt',
  'vtt',
];

const EXPORT_CODECS: Readonly<Record<VideoExportCodec, 'mp4' | 'webm'>> = {
  h264: 'mp4',
  hevc: 'mp4',
  av1: 'mp4',
  vp9: 'webm',
};

const MUXED_PROFILE: Readonly<Record<VideoExportCodec, EngineMuxedProfile>> = {
  h264: 'mp4-h264-aac',
  hevc: 'mp4-hevc-aac',
  av1: 'mp4-av1-aac',
  vp9: 'webm-vp9-opus',
};

type EngineMuxedProfile = 'mp4-h264-aac' | 'mp4-hevc-aac' | 'mp4-av1-aac' | 'webm-vp9-opus';

function extensionForExportFormat(format: VideoExportFormat): string {
  return format === 'jpeg' ? '.jpg' : `.${format}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Frame rate

const NTSC_RATES: readonly FrameRate[] = [
  { numerator: 24_000, denominator: 1_001 },
  { numerator: 30_000, denominator: 1_001 },
  { numerator: 48_000, denominator: 1_001 },
  { numerator: 60_000, denominator: 1_001 },
  { numerator: 120_000, denominator: 1_001 },
];

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** An exact frame rate for `fps`: 23.976, 29.97, 59.94 (and 47.952, 119.88) stay NTSC rationals such as 30000/1001. */
export function exportFrameRate(fps: number): FrameRate {
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) {
    throw new AppError('video.invalid_operation', '帧率必须在 (0, 240] 之间');
  }
  const ntsc = NTSC_RATES.find((rate) => Math.abs(fps - rate.numerator / rate.denominator) < 0.0075);
  if (ntsc) return { ...ntsc };
  if (Math.abs(fps - Math.round(fps)) < 0.001) return { numerator: Math.round(fps), denominator: 1 };
  const numerator = Math.round(fps * 1000);
  const divisor = gcd(numerator, 1000);
  return { numerator: numerator / divisor, denominator: 1000 / divisor };
}

function frameRateValue(rate: FrameRate): number {
  return rate.numerator / rate.denominator;
}

// ---------------------------------------------------------------------------------------------------------------
// Bitrates

/**
 * Bits per pixel per frame at `standard` quality. H.264 needs about 0.1 for clean 1080p30 (≈ 6 Mbps); HEVC, VP9 and
 * AV1 reach the same picture with less.
 */
const BITS_PER_PIXEL: Readonly<Record<VideoExportCodec, number>> = {
  h264: 0.1,
  hevc: 0.065,
  vp9: 0.07,
  av1: 0.055,
};

/** Quality multiplier on the standard rate. Draft also renders at most 720p, which saves more than the bitrate. */
const QUALITY_FACTOR: Readonly<Record<VideoExportQuality, number>> = { draft: 0.8, standard: 1, high: 2 };

const MIN_VIDEO_BITRATE = 250_000;
const MAX_VIDEO_BITRATE = 200_000_000;

/** Video bitrate in bits per second for a codec at a quality, scaled by pixels per second. */
export function exportVideoBitrate(input: {
  codec: VideoExportCodec;
  quality: VideoExportQuality;
  width: number;
  height: number;
  fps: number;
}): number {
  const raw =
    BITS_PER_PIXEL[input.codec] * QUALITY_FACTOR[input.quality] * input.width * input.height * Math.max(1, input.fps);
  const rounded = Math.round(raw / 50_000) * 50_000;
  return Math.max(MIN_VIDEO_BITRATE, Math.min(MAX_VIDEO_BITRATE, rounded));
}

/** Audio bitrate in bits per second: AAC (mp4) or Opus (webm). */
function exportAudioBitrate(codec: VideoExportCodec, quality: VideoExportQuality): number {
  const opus = codec === 'vp9';
  if (quality === 'draft') return opus ? 96_000 : 128_000;
  if (quality === 'high') return opus ? 192_000 : 256_000;
  return opus ? 128_000 : 192_000;
}

// ---------------------------------------------------------------------------------------------------------------
// Export plan

interface VideoExportCandidate {
  profile: EngineMuxedProfile;
  codec: VideoExportCodec;
  format: 'mp4' | 'webm';
  /** bits per second */
  videoBitrate: number;
  audioBitrate: number;
}

export interface VideoExportPlan {
  format: VideoExportFormat;
  width: number;
  height: number;
  frameRate: FrameRate;
  /** mp4 and webm: encoders to try in order; the first the device supports is used. */
  candidates: VideoExportCandidate[];
  /** Part of the timeline, snapped to frames; absent for the whole timeline. */
  range?: { startUs: number; endUs: number };
  /** png, jpeg, webp: the frame to export. */
  timeUs?: number;
  /** jpeg, webp: encoder quality 0..1. */
  stillQuality?: number;
}

export interface VideoSequenceFormat {
  width: number;
  height: number;
  frameRate: FrameRate;
  durationUs: number;
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

function positiveNumber(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new AppError('video.invalid_operation', `${name} 必须在 ${min}–${max} 之间`);
  }
  return value;
}

/** Rejects an export request that cannot work, before it is queued. */
export function validateExportRequest(request: VideoExportRequest): void {
  if (!VIDEO_EXPORT_FORMATS.includes(request.format)) {
    throw new AppError('video.invalid_operation', `不支持的导出格式：${String(request.format)}`);
  }
  if (request.quality !== undefined && !['draft', 'standard', 'high'].includes(request.quality)) {
    throw new AppError('video.invalid_operation', `不支持的导出质量：${String(request.quality)}`);
  }
  if (request.codec !== undefined) {
    const container = EXPORT_CODECS[request.codec];
    if (!container) throw new AppError('video.invalid_operation', `不支持的编码：${String(request.codec)}`);
    if (container !== request.format) {
      throw new AppError('video.invalid_operation', `${request.format} 不能使用 ${request.codec} 编码`);
    }
  }
  positiveNumber(request.videoBitrateKbps, 'videoBitrateKbps', 100, 500_000);
  positiveNumber(request.audioBitrateKbps, 'audioBitrateKbps', 32, 512);
  positiveNumber(request.width, 'width', 16, 8192);
  positiveNumber(request.height, 'height', 16, 8192);
  if (request.fps !== undefined) exportFrameRate(request.fps);
  const start = positiveNumber(request.rangeStartUs, 'rangeStartUs', 0, Number.MAX_SAFE_INTEGER);
  const end = positiveNumber(request.rangeEndUs, 'rangeEndUs', 0, Number.MAX_SAFE_INTEGER);
  if (start !== undefined && end !== undefined && end <= start) {
    throw new AppError('video.invalid_operation', '导出范围的结束时间必须晚于开始时间');
  }
  positiveNumber(request.timeUs, 'timeUs', 0, Number.MAX_SAFE_INTEGER);
}

/** Index of the frame that contains `timeUs`. */
function frameIndexAt(timeUs: number, rate: FrameRate): number {
  return Math.floor((timeUs * rate.numerator) / (rate.denominator * 1_000_000) + 1e-9);
}

/** First whole microsecond of frame `index` (inside the frame also at NTSC rates). */
function frameTimeUs(index: number, rate: FrameRate): number {
  return Math.max(0, Math.ceil((index * rate.denominator * 1_000_000) / rate.numerator - 1e-6));
}

/**
 * The timeline part to export on the output's frame grid: from the start of the frame the start falls in to the end
 * of the frame the end falls in. Undefined for the whole timeline.
 */
function exportRange(
  request: Pick<VideoExportRequest, 'rangeStartUs' | 'rangeEndUs'>,
  sequence: VideoSequenceFormat,
): { startUs: number; endUs: number } | undefined {
  if (request.rangeStartUs === undefined && request.rangeEndUs === undefined) return undefined;
  const { durationUs, frameRate } = sequence;
  const startUs = frameTimeUs(frameIndexAt(Math.max(0, request.rangeStartUs ?? 0), frameRate), frameRate);
  const rawEnd = Math.min(durationUs, request.rangeEndUs ?? durationUs);
  const endFrame = Math.ceil((rawEnd * frameRate.numerator) / (frameRate.denominator * 1_000_000) - 1e-9);
  const endUs = Math.min(durationUs, frameTimeUs(endFrame, frameRate));
  if (startUs >= durationUs || endUs <= startUs) {
    throw new AppError('video.invalid_operation', '导出范围在时间线之外或短于一帧');
  }
  if (startUs === 0 && endUs >= durationUs) return undefined;
  return { startUs, endUs };
}

/**
 * What an export renders: its size, frame rate, timeline range and, for video, the encoders to try. Draft renders at
 * most 720p on the short side, GIF at most 480 px wide and 12 fps; an explicit width or height wins (the other side
 * follows the canvas shape).
 */
export function planVideoExport(request: VideoExportRequest, sequence: VideoSequenceFormat): VideoExportPlan {
  const quality = request.quality ?? 'standard';
  const aspect = sequence.width / sequence.height;
  let width = sequence.width;
  let height = sequence.height;
  if (request.width !== undefined || request.height !== undefined) {
    width = request.width ?? (request.height ?? height) * aspect;
    height = request.height ?? width / aspect;
  } else if (request.format === 'gif') {
    if (width > 480) {
      height = (height * 480) / width;
      width = 480;
    }
  } else if (quality === 'draft' && Math.min(width, height) > 720) {
    const scale = 720 / Math.min(width, height);
    width *= scale;
    height *= scale;
  }
  width = Math.min(8192, even(width));
  height = Math.min(8192, even(height));

  let frameRate = request.fps !== undefined ? exportFrameRate(request.fps) : { ...sequence.frameRate };
  if (request.format === 'gif') {
    frameRate = { numerator: Math.max(1, Math.min(12, Math.round(frameRateValue(frameRate)))), denominator: 1 };
  }

  const plan: VideoExportPlan = { format: request.format, width, height, frameRate, candidates: [] };
  if (request.format === 'png' || request.format === 'jpeg' || request.format === 'webp') {
    const at = request.timeUs ?? request.rangeStartUs ?? 0;
    plan.timeUs = Math.max(0, Math.min(Math.round(at), Math.max(0, sequence.durationUs - 1)));
    if (request.format !== 'png') plan.stillQuality = quality === 'draft' ? 0.75 : quality === 'high' ? 0.97 : 0.9;
    return plan;
  }
  const range = exportRange(request, { ...sequence, frameRate });
  if (range) plan.range = range;
  if (request.format !== 'mp4' && request.format !== 'webm') return plan;

  const requested: VideoExportCodec = request.codec ?? (request.format === 'webm' ? 'vp9' : 'h264');
  // The requested encoder first; then H.264, which every Mac and PC encodes; VP9 in WebM as the last resort.
  const order = [...new Set<VideoExportCodec>([requested, 'h264', 'vp9'])];
  const fps = frameRateValue(frameRate);
  plan.candidates = order.map((codec) => ({
    profile: MUXED_PROFILE[codec],
    codec,
    format: EXPORT_CODECS[codec],
    videoBitrate:
      request.videoBitrateKbps !== undefined
        ? Math.round(request.videoBitrateKbps * 1000)
        : exportVideoBitrate({ codec, quality, width, height, fps }),
    audioBitrate:
      request.audioBitrateKbps !== undefined
        ? Math.round(request.audioBitrateKbps * 1000)
        : exportAudioBitrate(codec, quality),
  }));
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------
// Rescaling a project for a different output size

function asRecord(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

/** Applies `map` to a value, or to every keyframe value of an animated one (`{ animation: { keyframes } }`). */
function mapAnimatable(value: JsonValue | undefined, map: (value: JsonValue) => JsonValue): JsonValue | undefined {
  if (value === undefined) return undefined;
  const animation = asRecord(asRecord(value)?.animation);
  if (animation && Array.isArray(animation.keyframes)) {
    for (const keyframe of animation.keyframes) {
      const record = asRecord(keyframe);
      if (record && record.value !== undefined) record.value = map(record.value);
    }
    return value;
  }
  return map(value);
}

const scaleNumber =
  (factor: number, min = 0) =>
  (value: JsonValue) =>
    typeof value === 'number' ? Math.max(min, value * factor) : value;

const TEXT_PX_FIELDS = [
  'fontSizePx',
  'strokeWidthPx',
  'lineHeightPx',
  'letterSpacingPx',
  'backgroundPaddingPx',
  'backgroundRadiusPx',
] as const;

/**
 * Effect parameters measured in render pixels, which have to follow the canvas. Only the soft glow's compiled graph
 * works in texels; the other pixel parameters are in 1080p-short-side pixels that the shaders rescale themselves, and
 * the blur radius is kept resolution-independent by its hidden canvas width and height, so all of those stay as they
 * are.
 */
const EFFECT_RENDER_PIXEL_PARAMS: ReadonlyMap<VideoEffectPreset, readonly string[]> = new Map([
  ['soft-glow', ['radiusPx']],
]);

/**
 * A copy of the project drawn at another size and frame rate. Everything measured in canvas pixels scales with the
 * canvas: positions, text and shape boxes, text sizes, strokes and padding, mask feathering, the soft glow's radius
 * and media shown at its own pixel size (fit `none`).
 */
export function scaleProjectForExport(
  projectJson: AelionProject,
  targetWidth: number,
  targetHeight: number,
  frameRate?: FrameRate,
): AelionProject {
  const project = structuredClone(projectJson);
  const sequence = project.sequences[project.settings.defaultSequenceId];
  if (!sequence) return project;
  if (frameRate) sequence.format.frameRate = { numerator: frameRate.numerator, denominator: frameRate.denominator };
  const width = even(targetWidth);
  const height = even(targetHeight);
  const sx = width / sequence.format.width;
  const sy = height / sequence.format.height;
  if (sx === 1 && sy === 1) return project;
  const s = Math.min(sx, sy);
  sequence.format.width = width;
  sequence.format.height = height;

  const scalePoint = (value: JsonValue): JsonValue => {
    const point = asRecord(value);
    if (point && typeof point.x === 'number' && typeof point.y === 'number') {
      return { ...point, x: point.x * sx, y: point.y * sy };
    }
    return value;
  };
  const scaleBox = (box: unknown) => {
    const record = asRecord(box);
    if (!record) return;
    if (typeof record.x === 'number') record.x *= sx;
    if (typeof record.y === 'number') record.y *= sy;
    if (typeof record.width === 'number') record.width = Math.max(1, record.width * sx);
    if (typeof record.height === 'number') record.height = Math.max(1, record.height * sy);
  };
  const scaleTextStyle = (style: unknown) => {
    const record = asRecord(style);
    if (!record) return;
    for (const field of TEXT_PX_FIELDS) {
      if (typeof record[field] === 'number') {
        record[field] = Math.max(
          field === 'fontSizePx' ? 1 : field === 'letterSpacingPx' ? -Infinity : 0,
          record[field] * s,
        );
      }
    }
  };

  for (const item of Object.values(project.items)) {
    const record = item as JsonObject;
    scaleBox(record.box);
    scaleTextStyle(record.style);
    if (Array.isArray(record.paragraphs)) {
      for (const paragraph of record.paragraphs) {
        const p = asRecord(paragraph);
        scaleTextStyle(p?.style);
        if (Array.isArray(p?.runs)) for (const run of p.runs) scaleTextStyle(asRecord(run)?.style);
      }
    }
    const shape = asRecord(record.shape);
    if (shape) {
      scaleBox(shape.box);
      if (typeof shape.strokeWidthPx === 'number') shape.strokeWidthPx *= s;
      if (typeof shape.cornerRadiusPx === 'number') shape.cornerRadiusPx *= s;
      if (Array.isArray(shape.points)) shape.points = shape.points.map(scalePoint);
    }
    const visual = asRecord(record.visual);
    if (!visual) continue;
    const transform = asRecord(visual.transform);
    if (transform && transform.positionPx !== undefined) {
      transform.positionPx = mapAnimatable(transform.positionPx, scalePoint)!;
    }
    if (visual.fit === 'none' && transform) {
      // Media at its own pixel size: scale it with the canvas so it covers the same part of the picture.
      transform.scale = mapAnimatable(transform.scale ?? { x: 1, y: 1 }, (value) => {
        const scale = asRecord(value);
        return scale ? { ...scale, x: Number(scale.x ?? 1) * sx, y: Number(scale.y ?? 1) * sy } : value;
      })!;
    }
    const mask = asRecord(visual.mask);
    if (mask && typeof mask.featherPx === 'number') mask.featherPx *= s;
  }

  for (const instance of Object.values(project.materialInstances)) {
    const record = instance as JsonObject;
    const preset = presetForEffectDefinition(asRecord(record.definition) as never);
    const pixelParams = preset ? EFFECT_RENDER_PIXEL_PARAMS.get(preset) : undefined;
    const parameters = asRecord(record.parameters);
    if (!pixelParams || !parameters) continue;
    for (const id of pixelParams) {
      if (parameters[id] !== undefined) parameters[id] = mapAnimatable(parameters[id], scaleNumber(s))!;
    }
  }
  return project;
}

// ---------------------------------------------------------------------------------------------------------------
// Subtitles

/** Caption cues of the main sequence's enabled caption tracks, in time order; a range shifts them to start at 0. */
export function captionCues(project: AelionProject, range?: { startUs: number; endUs: number }): CaptionCue[] {
  const sequence = project.sequences[project.settings.defaultSequenceId];
  if (!sequence) return [];
  const cues: CaptionCue[] = [];
  for (const trackId of sequence.trackIds) {
    const track = project.tracks[trackId];
    if (!track || track.kind !== 'caption' || track.enabled === false) continue;
    for (const itemId of track.itemIds) {
      const item = project.items[itemId] as
        (JsonObject & { range: { startUs: number; durationUs: number } }) | undefined;
      if (!item || item.type !== 'caption' || item.enabled === false || typeof item.text !== 'string') continue;
      let startUs = item.range.startUs;
      let endUs = item.range.startUs + item.range.durationUs;
      if (range) {
        startUs = Math.max(startUs, range.startUs) - range.startUs;
        endUs = Math.min(endUs, range.endUs) - range.startUs;
      }
      // One blank line ends a cue in both formats, and "-->" is the timing arrow.
      const text = item.text
        .replace(/\r\n?/g, '\n')
        .replace(/\n{2,}/g, '\n')
        .replace(/-->/g, '->')
        .trim();
      if (endUs > startUs && text) cues.push({ startUs: Math.round(startUs), endUs: Math.round(endUs), text });
    }
  }
  return cues.sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
}

export function serializeCaptions(
  project: AelionProject,
  format: 'srt' | 'vtt',
  range?: { startUs: number; endUs: number },
): { text: string; cueCount: number } {
  const cues = captionCues(project, range);
  const serialized = format === 'srt' ? serializeSrt(cues) : serializeWebVtt(cues);
  return { text: serialized.text, cueCount: cues.length };
}

// ---------------------------------------------------------------------------------------------------------------
// Waveforms

const WAVEFORM_MAX_POINTS = 20_000;
const WAVEFORM_DEFAULT_POINTS_PER_SECOND = 50;
/** The finest resolution computed and cached; requests at or below it are derived from the cache. */
const WAVEFORM_MAX_POINTS_PER_SECOND = 1_000;

/** Peaks per second actually returned for a source of `durationUs`: at most 20,000 points in all. */
export function waveformPointsPerSecond(durationUs: number, requested = WAVEFORM_DEFAULT_POINTS_PER_SECOND): number {
  const seconds = Math.max(durationUs, 1) / 1_000_000;
  return Math.min(requested, WAVEFORM_MAX_POINTS_PER_SECOND, WAVEFORM_MAX_POINTS / seconds);
}

export function waveformPointCount(durationUs: number, pointsPerSecond: number): number {
  return Math.max(1, Math.min(WAVEFORM_MAX_POINTS, Math.ceil((durationUs / 1_000_000) * pointsPerSecond - 1e-9)));
}

/** Peaks at a lower rate: each output point is the loudest base point it covers. */
export function downsamplePeaks(
  peaks: readonly number[],
  fromPointsPerSecond: number,
  toPointsPerSecond: number,
  durationUs: number,
): number[] {
  if (toPointsPerSecond >= fromPointsPerSecond) return [...peaks];
  const count = waveformPointCount(durationUs, toPointsPerSecond);
  const ratio = fromPointsPerSecond / toPointsPerSecond;
  const out: number[] = Array.from({ length: count }, () => 0);
  for (let index = 0; index < count; index += 1) {
    const from = Math.floor(index * ratio + 1e-9);
    const to = Math.min(peaks.length, Math.max(from + 1, Math.ceil((index + 1) * ratio - 1e-9)));
    let peak = 0;
    for (let at = from; at < to; at += 1) peak = Math.max(peak, peaks[at] ?? 0);
    out[index] = peak;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Filmstrips

const FILMSTRIP_MAX_COUNT = 200;
const FILMSTRIP_DEFAULT_HEIGHT = 48;

/**
 * The source frames a filmstrip shows: `count` evenly spaced cells over `[startUs, endUs)`, each showing the frame at
 * its left edge, as the index of that frame on the source's frame grid.
 */
export function filmstripFrameIndexes(input: {
  startUs: number;
  endUs: number;
  count: number;
  durationUs: number;
  fps: number;
}): number[] {
  const lastFrame = Math.max(0, Math.ceil((input.durationUs * input.fps) / 1_000_000 - 1e-6) - 1);
  const step = (input.endUs - input.startUs) / input.count;
  return Array.from({ length: input.count }, (_, cell) =>
    Math.min(lastFrame, Math.max(0, Math.floor(((input.startUs + cell * step) * input.fps) / 1_000_000 + 1e-6))),
  );
}

/** Cache directory name of an asset's file: its ID plus a stamp of its size and modification time. */
export function assetCacheStamp(assetId: string, size: number, mtimeMs: number): string {
  const digest = createHash('sha256')
    .update(`${assetId}:${size}:${Math.floor(mtimeMs)}`)
    .digest('hex')
    .slice(0, 12);
  return `${assetId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48)}-${digest}`;
}

/** Cache key of one filmstrip frame. */
export function filmstripFrameKey(stamp: string, height: number, frameIndex: number): string {
  return `${stamp}/h${height}/${frameIndex}`;
}

/** Width and height from a JPEG's start-of-frame marker. */
export function jpegSize(bytes: Buffer): { width: number; height: number } | undefined {
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    const length = bytes.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Service

export interface VideoStudioDialogs {
  /** Paths picked, empty when cancelled. */
  openMedia(options: OpenDialogOptions): Promise<string[]>;
  /** Path chosen, null when cancelled. */
  saveFile(options: SaveDialogOptions): Promise<string | null>;
  /** Default folder for exports (the system Movies folder). */
  defaultExportDir(): Promise<string>;
}

/** Dialogs parented to the focused window. Loads Electron only when a dialog opens, so tests can do without it. */
const electronDialogs: VideoStudioDialogs = {
  async openMedia(options) {
    const { BrowserWindow, dialog } = await import('electron');
    const parent = BrowserWindow.getFocusedWindow();
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  },
  async saveFile(options) {
    const { BrowserWindow, dialog } = await import('electron');
    const parent = BrowserWindow.getFocusedWindow();
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  },
  async defaultExportDir() {
    try {
      const { app } = await import('electron');
      return app.getPath('videos');
    } catch {
      return join(homedir(), 'Movies');
    }
  },
};

const MEDIA_EXTENSIONS = {
  video: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'],
};

const MAX_MEMORY_FRAMES = 2_000;

export interface VideoStudioMediaDeps {
  projects: VideoProjects;
  engine: VideoEngineBackend;
  dialogs?: VideoStudioDialogs;
}

interface AssetFile {
  path: string;
  mimeType: string;
  url: string;
  stamp: string;
  kind: 'video' | 'audio' | 'image';
  durationUs: number;
  fps: number;
  /** False when analysis found no sound. */
  hasAudio: boolean;
}

export class VideoStudioMedia {
  private readonly frames = new Map<string, VideoFilmstripFrame>();
  /** Filmstrip work per asset and height runs one request at a time, so overlapping requests decode a frame once. */
  private readonly filmstripQueues = new Map<string, Promise<unknown>>();
  private readonly waveforms = new Map<
    string,
    Promise<{ durationUs: number; pointsPerSecond: number; peaks: number[] }>
  >();
  private lastExportDir?: string;

  constructor(private readonly deps: VideoStudioMediaDeps) {}

  private get dialogs(): VideoStudioDialogs {
    return this.deps.dialogs ?? electronDialogs;
  }

  private assetFile(projectId: string, assetId: string): AssetFile {
    const resolved = this.deps.projects.resolveAssetPath(projectId, assetId);
    const stat = statSync(resolved.path);
    const probe = this.deps.projects.getAssetProbe(projectId, assetId);
    const kind = resolved.mimeType.startsWith('image/')
      ? 'image'
      : resolved.mimeType.startsWith('audio/') || probe?.hasVideo === false
        ? 'audio'
        : 'video';
    return {
      path: resolved.path,
      mimeType: resolved.mimeType,
      url: this.deps.projects.assetUrl(projectId, assetId),
      stamp: assetCacheStamp(assetId, stat.size, stat.mtimeMs),
      kind,
      durationUs: probe?.durationUs ?? 0,
      fps: probe?.fps && probe.fps > 0 && probe.fps <= 240 ? probe.fps : 30,
      hasAudio: probe?.hasAudio !== false,
    };
  }

  /**
   * `count` thumbnails `height` px tall across a source range, each the frame at the left edge of its cell. Frames are
   * cached one by one (memory, then `cache/filmstrip` in the project), so a zoom or a scroll only decodes frames not
   * seen before. An image asset gives the same picture in every cell; a sound gives none.
   */
  async assetFilmstrip(input: VideoAssetFilmstripInput): Promise<VideoFilmstripFrame[]> {
    const count = Math.round(Number(input.count));
    if (!Number.isFinite(count) || count < 1 || count > FILMSTRIP_MAX_COUNT) {
      throw new AppError('video.invalid_operation', `count 必须在 1–${FILMSTRIP_MAX_COUNT} 之间`);
    }
    const height = Math.round(Number(input.height ?? FILMSTRIP_DEFAULT_HEIGHT));
    if (!Number.isFinite(height) || height < 16 || height > 360) {
      throw new AppError('video.invalid_operation', 'height 必须在 16–360 之间');
    }
    const asset = this.assetFile(input.projectId, input.assetId);
    if (asset.kind === 'audio') return [];
    const durationUs = asset.kind === 'image' ? 1 : asset.durationUs;
    if (durationUs <= 0) throw new AppError('video.probe_failed', '素材还没有分析出时长');
    const startUs = Math.max(0, Math.min(durationUs - 1, Math.round(input.startUs ?? 0)));
    const endUs = Math.max(startUs + 1, Math.min(durationUs, Math.round(input.endUs ?? durationUs)));
    const indexes =
      asset.kind === 'image'
        ? Array.from({ length: count }, () => 0)
        : filmstripFrameIndexes({ startUs, endUs, count, durationUs, fps: asset.fps });

    const queueKey = `${input.projectId}:${asset.stamp}:${height}`;
    const previous = this.filmstripQueues.get(queueKey) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => this.filmstripFrames(input.projectId, asset, height, indexes));
    this.filmstripQueues.set(queueKey, run);
    try {
      return await run;
    } finally {
      if (this.filmstripQueues.get(queueKey) === run) this.filmstripQueues.delete(queueKey);
    }
  }

  private async filmstripFrames(
    projectId: string,
    asset: AssetFile,
    height: number,
    indexes: number[],
  ): Promise<VideoFilmstripFrame[]> {
    const dir = join(this.deps.projects.cacheDir(projectId), 'filmstrip');
    const frameTimeUs = (index: number) => Math.ceil((index * 1_000_000) / asset.fps);
    const found = new Map<number, VideoFilmstripFrame>();
    const missing: number[] = [];
    for (const index of new Set(indexes)) {
      const key = filmstripFrameKey(asset.stamp, height, index);
      const cached = this.frames.get(key) ?? this.readFrame(join(dir, `${key}.jpg`), frameTimeUs(index));
      if (cached) {
        this.remember(key, cached);
        found.set(index, cached);
      } else missing.push(index);
    }
    if (missing.length) {
      if (!this.deps.engine.assetFilmstrip) throw new AppError('video.engine_unavailable', '视频引擎不支持缩略图');
      missing.sort((a, b) => a - b);
      const decoded = await this.deps.engine.assetFilmstrip({
        url: asset.url,
        mimeType: asset.mimeType,
        stamp: asset.stamp,
        image: asset.kind === 'image',
        // The middle of each frame, so a timestamp rounded by the container still lands on it.
        timesUs: missing.map((index) => Math.round(((index + 0.5) * 1_000_000) / asset.fps)),
        height,
      });
      missing.forEach((index, at) => {
        const frame = decoded.frames[at];
        if (!frame) return;
        const result = { ...frame, timeUs: frameTimeUs(index) };
        const key = filmstripFrameKey(asset.stamp, height, index);
        this.remember(key, result);
        found.set(index, result);
        try {
          const file = join(dir, `${key}.jpg`);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, Buffer.from(frame.dataUrl.slice(frame.dataUrl.indexOf(',') + 1), 'base64'));
        } catch {
          // The cache is an optimisation; the frame is still returned.
        }
      });
    }
    return indexes.flatMap((index) => {
      const frame = found.get(index);
      return frame ? [frame] : [];
    });
  }

  private readFrame(file: string, timeUs: number): VideoFilmstripFrame | undefined {
    if (!existsSync(file)) return undefined;
    try {
      const bytes = readFileSync(file);
      const size = jpegSize(bytes);
      if (!size) return undefined;
      return { timeUs, dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`, ...size };
    } catch {
      return undefined;
    }
  }

  private remember(key: string, frame: VideoFilmstripFrame): void {
    this.frames.delete(key);
    this.frames.set(key, frame);
    while (this.frames.size > MAX_MEMORY_FRAMES) this.frames.delete(this.frames.keys().next().value!);
  }

  /**
   * Peak level (0..1) per point of a sound or a video's sound, `pointsPerSecond` points (default 50, at most 20,000
   * in all); no points for a video without sound. The whole file is decoded once, streamed in windows, at the finest rate the cap allows; that is cached in
   * `cache/waveform` and every other rate is derived from it.
   */
  async assetWaveform(input: VideoAssetWaveformInput): Promise<VideoAssetWaveform> {
    const requested = input.pointsPerSecond ?? WAVEFORM_DEFAULT_POINTS_PER_SECOND;
    if (!Number.isFinite(requested) || requested <= 0 || requested > WAVEFORM_MAX_POINTS) {
      throw new AppError('video.invalid_operation', `pointsPerSecond 必须在 0–${WAVEFORM_MAX_POINTS} 之间`);
    }
    const asset = this.assetFile(input.projectId, input.assetId);
    if (asset.kind === 'image') throw new AppError('video.invalid_operation', '图片没有声音');
    if (!asset.hasAudio) {
      // A silent video: nothing to draw, no decode needed.
      const pointsPerSecond = waveformPointsPerSecond(asset.durationUs, requested);
      return { assetId: input.assetId, durationUs: asset.durationUs, pointsPerSecond, peaks: [] };
    }
    const base = await this.baseWaveform(input.projectId, asset);
    const pointsPerSecond = Math.min(waveformPointsPerSecond(base.durationUs, requested), base.pointsPerSecond);
    const peaks = downsamplePeaks(base.peaks, base.pointsPerSecond, pointsPerSecond, base.durationUs);
    return { assetId: input.assetId, durationUs: base.durationUs, pointsPerSecond, peaks };
  }

  private baseWaveform(
    projectId: string,
    asset: AssetFile,
  ): Promise<{ durationUs: number; pointsPerSecond: number; peaks: number[] }> {
    const file = join(this.deps.projects.cacheDir(projectId), 'waveform', `${asset.stamp}.json`);
    const pending = this.waveforms.get(file);
    if (pending) return pending;
    const work = (async () => {
      try {
        const cached = JSON.parse(readFileSync(file, 'utf8')) as {
          durationUs: number;
          pointsPerSecond: number;
          peaks: number[];
        };
        if (cached.durationUs > 0 && cached.pointsPerSecond > 0 && Array.isArray(cached.peaks)) return cached;
      } catch {
        // Not cached yet.
      }
      if (!this.deps.engine.assetWaveform) throw new AppError('video.engine_unavailable', '视频引擎不支持波形');
      const result = await this.deps.engine.assetWaveform({
        url: asset.url,
        mimeType: asset.mimeType,
        stamp: asset.stamp,
        pointsPerSecond: waveformPointsPerSecond(asset.durationUs || 1, WAVEFORM_MAX_POINTS_PER_SECOND),
        maxPoints: WAVEFORM_MAX_POINTS,
      });
      const base = {
        durationUs: result.durationUs,
        pointsPerSecond: result.pointsPerSecond,
        peaks: result.peaks.map((peak) => Math.round(Math.min(1, Math.max(0, peak)) * 10_000) / 10_000),
      };
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(base));
      } catch {
        // Recomputed next time.
      }
      return base;
    })();
    this.waveforms.set(file, work);
    // Keep the in-memory copy only while it is being computed; the disk cache serves later calls.
    void work.finally(() => this.waveforms.delete(file)).catch(() => undefined);
    return work;
  }

  /** Lets the person pick video, sound and image files; resolves to their paths (empty when cancelled). */
  async pickMedia(): Promise<string[]> {
    const all = [...MEDIA_EXTENSIONS.video, ...MEDIA_EXTENSIONS.audio, ...MEDIA_EXTENSIONS.image];
    return this.dialogs.openMedia({
      title: translate('导入'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: translate('素材'), extensions: all },
        { name: translate('视频'), extensions: MEDIA_EXTENSIONS.video },
        { name: translate('音频'), extensions: MEDIA_EXTENSIONS.audio },
        { name: translate('图片'), extensions: MEDIA_EXTENSIONS.image },
      ],
    });
  }

  /** Asks where to save an export, suggesting the project title with the format's extension. */
  async chooseExportPath(input: { projectId: string; format: VideoExportFormat }): Promise<string | null> {
    if (!VIDEO_EXPORT_FORMATS.includes(input.format)) {
      throw new AppError('video.invalid_operation', `不支持的导出格式：${String(input.format)}`);
    }
    const title = this.deps.projects.get(input.projectId).title;
    const extension = extensionForExportFormat(input.format);
    const name = `${exportFileStem(title)}${extension}`;
    const kind =
      input.format === 'wav'
        ? '音频'
        : input.format === 'png' || input.format === 'jpeg' || input.format === 'webp'
          ? '图片'
          : input.format === 'srt' || input.format === 'vtt'
            ? '字幕'
            : '视频';
    const chosen = await this.dialogs.saveFile({
      title: translate('导出'),
      defaultPath: join(this.lastExportDir ?? (await this.dialogs.defaultExportDir()), name),
      filters: [{ name: translate(kind), extensions: [extension.slice(1)] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (!chosen) return null;
    this.lastExportDir = dirname(chosen);
    return chosen;
  }
}

/** A file name from a project title: no path separators or characters file systems refuse. */
export function exportFileStem(title: string): string {
  const stem = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim();
  return stem || 'video';
}
