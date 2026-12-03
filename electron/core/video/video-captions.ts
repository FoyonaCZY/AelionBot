// Captions from the speech in a project's clips: the clip's sound is decoded from its media file, cut to the part
// the clip plays, recognized in short phrases, and the phrases broken into captions at punctuation and pauses.
import { readFileSync, statSync } from 'node:fs';
import { AppError } from '../../../shared/errors';
import type {
  VideoClipSummary,
  VideoEditOperation,
  VideoProjectDetail,
  VideoSubtitleCue,
} from '../../../shared/types/video-studio-types';
import { readWav, speechPieces, wavFile, type Pcm } from '../speech/speech-audio';
import type { SpeechSegmentOptions } from '../speech/speech-timeline';
import { STANDARD_TRACK_IDS } from './video-edit-draft';

type AutoCaptions = Extract<VideoEditOperation, { op: 'auto_captions' }>;

/** Recognition with timestamps, as SpeechService.transcribeTimeline. */
export interface CaptionSpeech {
  transcribeTimeline(
    bytes: Buffer,
    signal: AbortSignal,
    options?: SpeechSegmentOptions,
  ): Promise<{ segments: Array<{ startMs: number; endMs: number; text: string }> }>;
}

/** The system decoder: any audio or video file as mono samples. */
export type DecodeAudio = (bytes: Buffer, signal: AbortSignal, sampleRate?: number) => Promise<Pcm>;

export interface SpokenPhrase {
  startUs: number;
  endUs: number;
  text: string;
}

const DEFAULT_MAX_CUE_US = 5_000_000;
const DEFAULT_MAX_CHARS = 32;
/** Recognition takes at most 25 MB, about 13 minutes of 16 kHz WAV: longer sound goes in pieces. */
const PIECE_SECONDS = 600;
const MAX_MEDIA_BYTES = 1536 * 1024 * 1024;

const WIDE_CHARS = '\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6';
const WIDE = new RegExp(`[${WIDE_CHARS}]`, 'u');
/** A CJK character, or a run of anything else. */
const WIDE_OR_RUN = new RegExp(`[${WIDE_CHARS}]|[^${WIDE_CHARS}]+`, 'gu');
const STRONG_BREAK = /[。！？!?；;…]$/u;
const SOFT_BREAK = /[，、,：:]$/u;
const TRAILING_SOFT = /[，、,；;：:。]+$/u;

/** A caption line's width: CJK and full-width characters count as two. */
export function captionWidth(text: string): number {
  let width = 0;
  for (const char of text) width += WIDE.test(char) ? 2 : 1;
  return width;
}

/** Words and CJK characters, each with the punctuation and space that follow it. */
function units(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}'’_-]+[^\p{L}\p{N}\s]*\s*|\S\s*/gu)) {
    const token = match[0];
    const head = token.match(/^[\p{L}\p{N}'’_-]+/u)?.[0];
    if (head && WIDE.test(head)) {
      // CJK is split into characters (words in other scripts stay whole), the punctuation staying with the last.
      const pieces = head.match(WIDE_OR_RUN) ?? [head];
      out.push(...pieces.slice(0, -1), `${pieces.at(-1)!}${token.slice(head.length)}`);
    } else if (!head && out.length && /^[^\p{L}\p{N}]/u.test(token)) out[out.length - 1] += token;
    else out.push(token);
  }
  return out;
}

function tidy(text: string): string {
  const trimmed = text.trim();
  // CJK captions leave off the soft punctuation at their ends.
  return WIDE.test(trimmed) ? trimmed.replace(TRAILING_SOFT, '') || trimmed : trimmed;
}

/**
 * Breaks recognized phrases into captions no wider than maxChars and no longer than maxCueUs. A break falls after a
 * sentence's end where one comes late enough, else after a comma, else where the line is full; each caption's time
 * is its share of the phrase by width.
 */
export function splitIntoCues(
  phrases: readonly SpokenPhrase[],
  options: { maxCueUs?: number; maxChars?: number } = {},
): VideoSubtitleCue[] {
  const maxCueUs = Math.max(500_000, options.maxCueUs ?? DEFAULT_MAX_CUE_US);
  const maxChars = Math.max(4, options.maxChars ?? DEFAULT_MAX_CHARS);
  const cues: VideoSubtitleCue[] = [];
  for (const phrase of [...phrases].sort((a, b) => a.startUs - b.startUs)) {
    const parts = units(phrase.text.trim());
    if (!parts.length || phrase.endUs <= phrase.startUs) continue;
    // A word's width includes the space after it, which the line shows between words.
    const widths = parts.map((part) => Math.max(1, captionWidth(part.replace(/\s+$/u, ' '))));
    const total = widths.reduce((sum, w) => sum + w, 0);
    const usPerWidth = (phrase.endUs - phrase.startUs) / total;
    const lines: Array<{ from: number; to: number }> = [];
    let from = 0;
    while (from < parts.length) {
      let width = 0;
      let to = from;
      let soft = -1;
      const fits = (index: number) =>
        width + widths[index]! <= maxChars && (width + widths[index]!) * usPerWidth <= maxCueUs;
      while (to < parts.length && (to === from || fits(to))) {
        const unit = parts[to]!.trim();
        width += widths[to]!;
        to += 1;
        // A sentence ends its caption.
        if (STRONG_BREAK.test(unit)) break;
        if (SOFT_BREAK.test(unit) && width >= maxChars * 0.5) soft = to;
      }
      // A full line breaks after its last comma, if that leaves it at least half full.
      if (to < parts.length && !STRONG_BREAK.test(parts[to - 1]!.trim()) && soft > from) to = soft;
      lines.push({ from, to });
      from = to;
    }
    let cursor = phrase.startUs;
    lines.forEach(({ from: a, to: b }, index) => {
      const width = widths.slice(a, b).reduce((sum, w) => sum + w, 0);
      const endUs = index === lines.length - 1 ? phrase.endUs : Math.round(cursor + width * usPerWidth);
      const text = tidy(parts.slice(a, b).join(''));
      if (text && endUs > cursor) cues.push({ startUs: Math.round(cursor), endUs, text });
      cursor = endUs;
    });
  }
  return cues;
}

/** The clips whose speech an auto_captions operation reads: the clip (a video's sound for its picture) or a track's. */
function captionSources(op: AutoCaptions, detail: VideoProjectDetail): VideoClipSummary[] {
  const clips = detail.tracks.flatMap((track) => track.clips);
  if (op.clipId) {
    const clip = clips.find((candidate) => candidate.id === op.clipId);
    if (!clip) throw new AppError('video.invalid_operation', `片段不存在：${op.clipId}`);
    const sound =
      clip.kind === 'audio'
        ? clip
        : clips.find((candidate) => candidate.kind === 'audio' && clip.linkedClipIds?.includes(candidate.id));
    if (!sound && clip.kind !== 'video') throw new AppError('video.no_sound', `片段没有声音：${op.clipId}`);
    return [sound ?? clip];
  }
  const trackId = op.trackId ?? STANDARD_TRACK_IDS.audioVoice;
  const track = detail.tracks.find((candidate) => candidate.id === trackId);
  if (!track) throw new AppError('video.invalid_operation', `轨道不存在：${trackId}`);
  if (track.kind === 'caption') throw new AppError('video.invalid_operation', 'auto_captions 要读的是有声音的轨道');
  return track.clips.filter((clip) => clip.enabled && clip.assetId && (clip.kind === 'audio' || clip.kind === 'video'));
}

export interface AutoCaptionDeps {
  speech: CaptionSpeech;
  decodeAudio?: DecodeAudio;
  assetPath: (assetId: string) => string;
}

/**
 * Recognizes the speech an auto_captions operation names and returns its captions in sequence time, from the
 * project as it is before the request. A clip played backwards or on a speed ramp is skipped with a warning.
 */
export async function recognizeCaptions(
  op: AutoCaptions,
  detail: VideoProjectDetail,
  deps: AutoCaptionDeps,
  signal: AbortSignal,
  warnings: string[],
): Promise<VideoSubtitleCue[]> {
  const decoded = new Map<string, Pcm>();
  const phrases: SpokenPhrase[] = [];
  for (const clip of captionSources(op, detail)) {
    signal.throwIfAborted();
    if (clip.reverse || clip.speedRamp || !clip.assetId) {
      warnings.push(`Clip ${clip.id} plays backwards or at a changing speed; its speech was not captioned`);
      continue;
    }
    let pcm = decoded.get(clip.assetId);
    if (!pcm) {
      pcm = await decodeAsset(deps, clip.assetId, signal);
      decoded.set(clip.assetId, pcm);
    }
    const rate = clip.rate ?? 1;
    const sourceStartUs = clip.sourceStartUs ?? 0;
    const sourceEndUs = sourceStartUs + (clip.sourceDurationUs ?? Math.round(clip.durationUs * rate));
    const toSample = (us: number) =>
      Math.max(0, Math.min(pcm!.samples.length, Math.round((us / 1e6) * pcm!.sampleRate)));
    const window = pcm.samples.subarray(toSample(sourceStartUs), toSample(sourceEndUs));
    const toSequence = (sampleInWindow: number) => {
      const sourceUs = sourceStartUs + (sampleInWindow / pcm!.sampleRate) * 1e6;
      return Math.round(clip.startUs + (sourceUs - sourceStartUs) / rate);
    };
    const clipEndUs = clip.startUs + clip.durationUs;
    for (const [from, to] of speechPieces(window, pcm.sampleRate, PIECE_SECONDS)) {
      signal.throwIfAborted();
      const wav = wavFile(window.subarray(from, to), pcm.sampleRate);
      const { segments } = await deps.speech.transcribeTimeline(wav, signal, { maxSeconds: 8, minChunkSeconds: 1 });
      for (const segment of segments) {
        const startUs = toSequence(from + (segment.startMs / 1000) * pcm.sampleRate);
        const endUs = Math.min(clipEndUs, toSequence(from + (segment.endMs / 1000) * pcm.sampleRate));
        if (endUs > startUs && segment.text.trim()) phrases.push({ startUs, endUs, text: segment.text });
      }
    }
  }
  const cues = splitIntoCues(phrases, {
    ...(op.maxCueUs !== undefined ? { maxCueUs: op.maxCueUs } : {}),
    ...(op.maxChars !== undefined ? { maxChars: op.maxChars } : {}),
  });
  if (!cues.length) warnings.push('No speech was recognized, so no captions were added');
  return cues;
}

async function decodeAsset(deps: AutoCaptionDeps, assetId: string, signal: AbortSignal): Promise<Pcm> {
  const path = deps.assetPath(assetId);
  if (statSync(path).size > MAX_MEDIA_BYTES) {
    throw new AppError('video.media_too_large', '这个素材太大，不能直接识别字幕：请先剪短或导出声音再识别');
  }
  const bytes = readFileSync(path);
  const wav = readWav(bytes);
  if (wav) return wav;
  if (!deps.decodeAudio) throw new AppError('video.speech_unavailable', '这里只能识别 16 位 PCM WAV 声音');
  return deps.decodeAudio(bytes, signal, 16_000);
}
