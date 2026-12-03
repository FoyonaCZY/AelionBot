// Video Studio's live player: runs inside the aelion-video://player/index.html iframe with its own AelionSession and
// is driven by the studio (src/preview/VideoStudioWorkbench.tsx) over postMessage.
//
// Message protocol (version 2)
// ----------------------------
// Host → player: `iframe.contentWindow.postMessage(command, 'aelion-video://player')`, every command carrying
// `source: 'aelion-video-host'`. Commands are only accepted from the parent window, and only from the app's own
// origins (file:// in a build, which Chromium reports as "null", and http://127.0.0.1:<port> in development).
//   hello                                  Optional handshake. The player learns the host's origin from
//                                          location.ancestorOrigins; a host whose origin it cannot read gets no
//                                          messages until its first command. Answered with `ready` (if loaded).
//   load        { projectId, revision? }   Loads (or reloads) a project; keeps the time, and plays on if playing.
//   play / pause
//   seek        { timeUs }                 Snapped to the start of the frame containing timeUs.
//   step        { frames }                 Pauses and moves by whole frames (negative = back).
//   setRate     { rate, play? }            Speed from -8 to 8 (J/K/L: -1, -2, -4, -8 / 0 / 1, 2, 4, 8). 0 pauses.
//                                          Negative plays backwards. |rate| below 0.1 counts as 0.1. With
//                                          `play: true` it also starts playing. At 1× the timeline plays with full
//                                          sound; at other speeds sound plays sped up or slowed like tape (and
//                                          reversed backwards) up to 4×, and is muted at 8× or when decoding cannot
//                                          keep up; the picture keeps moving either way.
//   setLoop     { loop: { startUs, endUs } | null }
//                                          Loops playback (any speed) inside the range; null stops looping. Starting
//                                          playback outside the range jumps to its start (its end when backwards).
//   setVolume   { volume 0..2, muted? }
//   captureFrame { requestId }             Answered with `frameCaptured`.
//   previewDrag { overlay | null }         Draws a drag preview (timeline move/trim, or a viewer transform) without
//                                          changing the project.
//
// Player → host: `window.parent.postMessage(event, <host origin>)`, every event carrying
// `source: 'aelion-video-player'`; never sent to '*'.
//   ready       { durationUs, width, height, fps, frameRate: { numerator, denominator }, revision, protocol: 2 }
//   timeupdate  { timeUs, playing, rate }  ~30 times a second while playing; after every seek, step and load.
//   statechange { playing, timeUs, durationUs, rate, loop, sound }
//                                          On play, pause, speed and loop changes, when playback stops at an end, and
//                                          when sound starts or stops at a speed other than 1× (`sound`: the timeline's
//                                          sound is playing; false while paused, at 8×, or when it could not keep up).
//   frameCaptured { requestId, dataUrl }
//   error       { message }
import { renderIrAudio } from '@aelionsdk/audio';
import type { RenderIr } from '@aelionsdk/render-ir';
import {
  AelionSession,
  ProductionMediaProvider,
  RuntimeMaterialRegistry,
  attachPreviewCanvas,
  planTimelineMove,
  writeTimelinePlacements,
  type AelionMediaProvider,
  type AelionPlayerApi,
  type AelionRuntimeAssets,
  type PreviewCanvasController,
  type TimelinePlacement,
} from '@aelionsdk/sdk';
import { registerBuiltinVideoMaterials } from '../../electron/core/video/video-presets';
import { VIDEO_RUNTIME_ASSETS, VIDEO_RUNTIME_DIR, type VideoAssetInfo } from '../../shared/types/video-studio-types';

const VIDEO_PLAYER_PROTOCOL_VERSION = 2;

export interface VideoPlayerDragOverlay {
  readonly timeUs?: number;
  readonly clipId?: string;
  readonly trackId?: string;
  readonly startUs?: number;
  readonly durationUs?: number;
  readonly sourceStartUs?: number;
  readonly placements?: ReadonlyArray<{
    readonly itemId: string;
    readonly trackId: string;
    readonly startUs: number;
  }>;
  /** A picture transform to try on clipId while it is dragged in the viewer, in the project's stored units. */
  readonly transform?: {
    readonly positionPx?: { readonly x: number; readonly y: number };
    readonly anchor?: { readonly x: number; readonly y: number };
    readonly scale?: { readonly x: number; readonly y: number };
    readonly rotationDeg?: number;
  };
}

export interface VideoPlayerLoop {
  readonly startUs: number;
  readonly endUs: number;
}

export interface VideoPlayerFrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

export type VideoPlayerHostCommand =
  | { readonly source: 'aelion-video-host'; readonly type: 'hello' }
  | {
      readonly source: 'aelion-video-host';
      readonly type: 'load';
      readonly projectId: string;
      readonly revision?: string;
    }
  | { readonly source: 'aelion-video-host'; readonly type: 'play' }
  | { readonly source: 'aelion-video-host'; readonly type: 'pause' }
  | { readonly source: 'aelion-video-host'; readonly type: 'seek'; readonly timeUs: number }
  | { readonly source: 'aelion-video-host'; readonly type: 'step'; readonly frames: number }
  | { readonly source: 'aelion-video-host'; readonly type: 'setRate'; readonly rate: number; readonly play?: boolean }
  | { readonly source: 'aelion-video-host'; readonly type: 'setLoop'; readonly loop: VideoPlayerLoop | null }
  | {
      readonly source: 'aelion-video-host';
      readonly type: 'setVolume';
      readonly volume: number;
      readonly muted?: boolean;
    }
  | { readonly source: 'aelion-video-host'; readonly type: 'captureFrame'; readonly requestId: string }
  | {
      readonly source: 'aelion-video-host';
      readonly type: 'previewDrag';
      readonly overlay: VideoPlayerDragOverlay | null;
    };

export type VideoPlayerFrameEvent =
  | {
      readonly source: 'aelion-video-player';
      readonly type: 'ready';
      readonly durationUs: number;
      readonly width: number;
      readonly height: number;
      readonly fps: number;
      readonly frameRate: VideoPlayerFrameRate;
      readonly revision: string;
      readonly protocol: number;
    }
  | {
      readonly source: 'aelion-video-player';
      readonly type: 'timeupdate';
      readonly timeUs: number;
      readonly playing: boolean;
      readonly rate: number;
    }
  | {
      readonly source: 'aelion-video-player';
      readonly type: 'statechange';
      readonly playing: boolean;
      readonly timeUs: number;
      readonly durationUs: number;
      readonly rate: number;
      readonly loop: VideoPlayerLoop | null;
      readonly sound: boolean;
    }
  | {
      readonly source: 'aelion-video-player';
      readonly type: 'frameCaptured';
      readonly requestId: string;
      readonly dataUrl: string;
    }
  | {
      readonly source: 'aelion-video-player';
      readonly type: 'error';
      readonly message: string;
    };

// ---------------------------------------------------------------------------------------------------------------
// Frame and speed arithmetic (exported for tests)

const MAX_RATE = 8;
const MIN_RATE = 0.1;
/** Fastest speed that still plays sound; above it the picture moves silently. */
const MAX_SOUND_RATE = 4;

/** Index of the frame containing `timeUs`. */
export function frameIndexAt(timeUs: number, rate: VideoPlayerFrameRate): number {
  return Math.floor((timeUs * rate.numerator) / (rate.denominator * 1_000_000) + 1e-9);
}

/** First whole microsecond of frame `index` (always inside that frame, also for NTSC rates). */
export function frameTimeUs(index: number, rate: VideoPlayerFrameRate): number {
  return Math.max(0, Math.ceil((index * rate.denominator * 1_000_000) / rate.numerator - 1e-6));
}

/** `timeUs` moved to the start of its frame, within `[0, durationUs)`. */
export function snapToFrameUs(timeUs: number, rate: VideoPlayerFrameRate, durationUs: number): number {
  if (!(durationUs > 0) || !Number.isFinite(timeUs)) return 0;
  const lastFrame = Math.max(0, Math.ceil((durationUs * rate.numerator) / (rate.denominator * 1_000_000) - 1e-9) - 1);
  const index = Math.max(0, Math.min(lastFrame, frameIndexAt(Math.max(0, timeUs), rate)));
  return Math.min(frameTimeUs(index, rate), Math.max(0, durationUs - 1));
}

/** A requested speed within -8..8; 0 (or not a number) is a stop, tiny speeds are 0.1. */
export function clampPlayerRate(rate: number): number {
  if (!Number.isFinite(rate) || rate === 0) return 0;
  const magnitude = Math.min(MAX_RATE, Math.max(MIN_RATE, Math.abs(rate)));
  return (Math.sign(rate) * Math.round(magnitude * 1000)) / 1000;
}

/** A loop range within the timeline, at least one frame long; null when there is none. */
export function normalizeLoop(
  loop: { startUs?: unknown; endUs?: unknown } | null | undefined,
  durationUs: number,
  rate: VideoPlayerFrameRate,
): VideoPlayerLoop | null {
  if (!loop || typeof loop.startUs !== 'number' || typeof loop.endUs !== 'number') return null;
  if (!Number.isFinite(loop.startUs) || !Number.isFinite(loop.endUs)) return null;
  const frameUs = (1_000_000 * rate.denominator) / rate.numerator;
  const startUs = snapToFrameUs(Math.max(0, loop.startUs), rate, durationUs);
  const endUs = Math.min(durationUs, Math.max(Math.round(loop.endUs), startUs + Math.ceil(frameUs)));
  return endUs > startUs ? { startUs, endUs } : null;
}

// ---------------------------------------------------------------------------------------------------------------

interface ProjectPayloadAssetEntry extends Partial<VideoAssetInfo> {
  readonly url?: string;
  readonly mime?: string;
}

interface ProjectPayload {
  readonly project?: Record<string, unknown>;
  readonly projectJson?: Record<string, unknown>;
  readonly revision?: string | number;
  readonly assets?: readonly ProjectPayloadAssetEntry[] | Record<string, string | ProjectPayloadAssetEntry>;
  readonly assetUrls?: Record<string, string>;
}

const PROJECT_ORIGIN = 'aelion-video://project';
const ASSET_ORIGIN = 'aelion-video://asset';

function resolveRuntimeAssets(): AelionRuntimeAssets {
  const base =
    typeof window !== 'undefined' && window.location?.href ? window.location.href : 'aelion-video://player/index.html';
  const runtimeUrl = (file: string) => new URL(`/${VIDEO_RUNTIME_DIR}/${file}`, base).href;
  return {
    rendererWorker: runtimeUrl(VIDEO_RUNTIME_ASSETS.rendererWorker),
    exportWorker: runtimeUrl(VIDEO_RUNTIME_ASSETS.exportWorker),
    sharedAudioWorklet: runtimeUrl(VIDEO_RUNTIME_ASSETS.sharedAudioWorklet),
    transferableAudioWorklet: runtimeUrl(VIDEO_RUNTIME_ASSETS.transferableAudioWorklet),
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error || 'Video player error');
}

/**
 * A frame the renderer turned away because it was still busy with earlier ones, or one a newer request replaced.
 * The next frame draws over it, so it is a skipped frame, not a failure: reporting it would stop the studio's
 * playback for a click on the timeline while playing.
 */
const SKIPPED_FRAME_CODES = new Set([
  'RENDERER_QUEUE_FULL',
  'RENDERER_FRAME_QUEUE_FULL',
  'MEDIA_RESOURCE_QUEUE_FULL',
  'MEDIA_PROVIDER_QUEUE_FULL',
  'OPERATION_ABORTED',
]);

function skippedFrame(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (!error || typeof error !== 'object') return false;
  const diagnostics: unknown = Reflect.get(error, 'diagnostics');
  if (Array.isArray(diagnostics)) {
    return diagnostics.some(
      (entry: unknown) =>
        entry !== null && typeof entry === 'object' && SKIPPED_FRAME_CODES.has(String(Reflect.get(entry, 'code'))),
    );
  }
  return SKIPPED_FRAME_CODES.has(String(Reflect.get(error, 'code')));
}

function ensureStageCanvas(): HTMLCanvasElement {
  const existing = document.getElementById('stage') ?? document.querySelector('canvas');
  if (existing instanceof HTMLCanvasElement) return existing;
  const host = document.getElementById('root') ?? document.body;
  const canvas = document.createElement('canvas');
  canvas.id = 'stage';
  canvas.style.cssText = 'display:block;width:100%;height:100%;background:#0b0c0e;';
  host.appendChild(canvas);
  return canvas;
}

class GainMediaProvider implements AelionMediaProvider {
  readonly #inner: ProductionMediaProvider;
  #volume = 1;
  #muted = false;

  public constructor(inner: ProductionMediaProvider) {
    this.#inner = inner;
  }

  public setGain(volume: number, muted: boolean): void {
    this.#volume = Math.max(0, Math.min(2, Number.isFinite(volume) ? volume : 1));
    this.#muted = muted;
  }

  public frameAt(...args: Parameters<AelionMediaProvider['frameAt']>) {
    return this.#inner.frameAt(...args);
  }

  public async pcmRange(...args: Parameters<AelionMediaProvider['pcmRange']>) {
    const block = await this.#inner.pcmRange(...args);
    const gain = this.#muted ? 0 : this.#volume;
    if (gain === 1) return block;
    const scaled = new Float32Array(block.interleaved.length);
    if (gain > 0) {
      for (let i = 0; i < block.interleaved.length; i++) {
        scaled[i] = block.interleaved[i]! * gain;
      }
    }
    return { ...block, interleaved: scaled };
  }

  public getDiagnosticSnapshot() {
    return this.#inner.getDiagnosticSnapshot();
  }
}

/** The app's own pages: the built renderer (file://) and the development server on this machine. */
function isAllowedHostOrigin(origin: string): boolean {
  return origin === 'file://' || /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin);
}

function clearStageCanvas(canvas: HTMLCanvasElement, background = '#0b0c0e'): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width || 1, canvas.height || 1);
}

function drawBitmapContain(canvas: HTMLCanvasElement, bitmap: ImageBitmap | VideoFrame, background = '#0b0c0e'): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const cw = canvas.width || 1;
  const ch = canvas.height || 1;
  const bw = 'displayWidth' in bitmap ? bitmap.displayWidth || bitmap.codedWidth : bitmap.width;
  const bh = 'displayHeight' in bitmap ? bitmap.displayHeight || bitmap.codedHeight : bitmap.height;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, cw, ch);
  const scale = Math.min(cw / Math.max(1, bw), ch / Math.max(1, bh));
  const dw = bw * scale;
  const dh = bh * scale;
  const dx = (cw - dw) / 2;
  const dy = (ch - dh) / 2;
  ctx.drawImage(bitmap, dx, dy, dw, dh);
}

/**
 * Sound for speeds other than 1×: the mixed timeline, rendered a short chunk at a time and played through Web Audio
 * at the speed (pitch follows, like tape), each chunk reversed when playing backwards. Its clock is what the listener
 * hears, so the picture follows it. When chunks cannot be rendered in time it stops cleanly (a short fade) and
 * reports that, and the picture carries on silently.
 */
class ShuttleAudio {
  static readonly CHUNK_SECONDS = 0.2;
  static readonly LEAD_SECONDS = 0.6;

  readonly #media: AelionMediaProvider;
  #context: AudioContext | undefined;
  #output: GainNode | undefined;
  #sources = new Set<AudioBufferSourceNode>();
  #run = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #ir: RenderIr | undefined;
  #rate = 1;
  #boundUs = 0;
  #nextTimelineUs = 0;
  #nextWhen = 0;
  #anchorWhen = 0;
  #anchorTimelineUs = 0;
  #pumping = false;
  #active = false;
  onFail: (() => void) | undefined;

  public constructor(media: AelionMediaProvider) {
    this.#media = media;
  }

  public get active(): boolean {
    return this.#active;
  }

  /**
   * Starts sound at `timelineUs` and `rate`, stopping at `boundUs` (the loop or timeline end; its start backwards).
   * Resolves false when there is nothing to play or the first chunk could not be rendered.
   */
  public async start(ir: RenderIr, timelineUs: number, rate: number, boundUs: number): Promise<boolean> {
    this.stop();
    const run = ++this.#run;
    if (Math.abs(rate) > MAX_SOUND_RATE || !ir.tracks.some((track) => track.kind === 'audio' && track.enabled)) {
      return false;
    }
    try {
      this.#context ??= new AudioContext({ latencyHint: 'interactive' });
      if (this.#context.state !== 'running') await this.#context.resume();
      this.#ir = ir;
      this.#rate = rate;
      this.#boundUs = boundUs;
      this.#nextTimelineUs = timelineUs;
      const first = await this.#renderChunk(run);
      if (run !== this.#run || !first) return false;
      const context = this.#context;
      // Each run has its own output, so the fade of the one before carries on undisturbed.
      this.#output = context.createGain();
      this.#output.connect(context.destination);
      this.#anchorWhen = context.currentTime + 0.03;
      this.#anchorTimelineUs = timelineUs;
      this.#nextWhen = this.#anchorWhen;
      this.#schedule(first);
      this.#active = true;
      this.#timer = setInterval(() => void this.#pump(run), 50);
      void this.#pump(run);
      return true;
    } catch {
      if (run === this.#run) this.stop();
      return false;
    }
  }

  /** Timeline time being heard now; undefined when not playing. */
  public timelineNowUs(): number | undefined {
    if (!this.#active || !this.#context) return undefined;
    const elapsed = Math.max(0, this.#context.currentTime - this.#anchorWhen);
    return this.#anchorTimelineUs + Math.sign(this.#rate) * elapsed * Math.abs(this.#rate) * 1_000_000;
  }

  public stop(): void {
    this.#run += 1;
    this.#active = false;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    const context = this.#context;
    const output = this.#output;
    this.#output = undefined;
    if (context && output) {
      // A short fade rather than a cut, so stopping never clicks.
      const now = context.currentTime;
      output.gain.cancelScheduledValues(now);
      output.gain.setValueAtTime(output.gain.value, now);
      output.gain.linearRampToValueAtTime(0, now + 0.02);
      for (const source of this.#sources) {
        try {
          source.stop(now + 0.025);
        } catch {
          // Already stopped.
        }
      }
      setTimeout(() => output.disconnect(), 100);
    }
    this.#sources.clear();
  }

  public dispose(): void {
    this.stop();
    void this.#context?.close().catch(() => undefined);
    this.#context = undefined;
    this.#output = undefined;
  }

  async #renderChunk(run: number): Promise<AudioBuffer | undefined> {
    const ir = this.#ir;
    const context = this.#context;
    if (!ir || !context) return undefined;
    const forward = this.#rate > 0;
    const remainingUs = forward ? this.#boundUs - this.#nextTimelineUs : this.#nextTimelineUs - this.#boundUs;
    const chunkUs = Math.min(remainingUs, ShuttleAudio.CHUNK_SECONDS * Math.abs(this.#rate) * 1_000_000);
    if (chunkUs < 1_000) return undefined;
    const startUs = forward ? this.#nextTimelineUs : this.#nextTimelineUs - chunkUs;
    const sampleRate = ir.sampleRate;
    const startFrame = Math.max(0, Math.round((startUs * sampleRate) / 1_000_000));
    const frameCount = Math.max(1, Math.round((chunkUs * sampleRate) / 1_000_000));
    const channels = ir.channelLayout === 'mono' ? 1 : 2;
    const pcm = await renderIrAudio({ ir, startFrame, frameCount, channelCount: channels, source: this.#media });
    if (run !== this.#run) return undefined;
    const buffer = context.createBuffer(channels, frameCount, sampleRate);
    for (let channel = 0; channel < channels; channel += 1) {
      const data = buffer.getChannelData(channel);
      for (let frame = 0; frame < frameCount; frame += 1) {
        data[forward ? frame : frameCount - 1 - frame] = pcm[frame * channels + channel] ?? 0;
      }
    }
    this.#nextTimelineUs = forward ? startUs + chunkUs : startUs;
    return buffer;
  }

  #schedule(buffer: AudioBuffer): void {
    const context = this.#context!;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = Math.abs(this.#rate);
    if (!this.#output) return;
    source.connect(this.#output);
    source.onended = () => this.#sources.delete(source);
    source.start(this.#nextWhen);
    this.#sources.add(source);
    this.#nextWhen += buffer.duration / Math.abs(this.#rate);
  }

  async #pump(run: number): Promise<void> {
    if (this.#pumping || run !== this.#run || !this.#context) return;
    this.#pumping = true;
    try {
      while (run === this.#run && this.#nextWhen - this.#context.currentTime < ShuttleAudio.LEAD_SECONDS) {
        if (this.#nextWhen < this.#context.currentTime + 0.005) {
          // Fell behind: chunks would arrive after their time. Silence beats stutter.
          this.stop();
          this.onFail?.();
          return;
        }
        const buffer = await this.#renderChunk(run);
        if (run !== this.#run) return;
        if (!buffer) {
          // Reached the stop point; the last chunks are already scheduled.
          if (this.#timer) clearInterval(this.#timer);
          this.#timer = undefined;
          return;
        }
        this.#schedule(buffer);
      }
    } catch {
      if (run === this.#run) {
        this.stop();
        this.onFail?.();
      }
    } finally {
      this.#pumping = false;
    }
  }
}

class IsolatedVideoPlayerHost {
  readonly #canvas: HTMLCanvasElement;
  readonly #media = new ProductionMediaProvider();
  readonly #gainMedia: GainMediaProvider;
  readonly #materials = new RuntimeMaterialRegistry();
  readonly #session: AelionSession;
  readonly #controller: PreviewCanvasController;
  readonly #unsubTime: () => void;
  readonly #shuttleAudio: ShuttleAudio;

  /** Where events go; unknown until the parent is known to be the app (never '*'). */
  #hostOrigin: string | undefined;
  #outbox: VideoPlayerFrameEvent[] = [];
  #revision = '0';
  #durationUs = 0;
  #width = 1920;
  #height = 1080;
  #frameRate: VideoPlayerFrameRate = { numerator: 30, denominator: 1 };
  #rate = 1;
  #loop: VideoPlayerLoop | null = null;
  #loopRequest: { startUs: number; endUs: number } | null = null;
  #currentTimeUs = 0;
  #playing = false;
  /** native: the SDK player at 1× forward, with its sound. shuttle: any other speed, driven here. */
  #mode: 'idle' | 'native' | 'shuttle' = 'idle';
  #looping = false;
  /** The timeline's sound is playing (natively at 1×, or through ShuttleAudio). */
  #sound = false;
  #rateRaf = 0;
  #shuttleRun = 0;
  #shuttleAnchorNow = 0;
  #shuttleAnchorUs = 0;
  #rateRenderInFlight = false;
  #lastTimeEmitNow = 0;
  #dragAbort: AbortController | undefined;
  #stillUs: number | undefined;
  #stillDrawing = false;
  #loadSeq = 0;
  #loaded = false;
  #disposed = false;

  public constructor() {
    this.#canvas = ensureStageCanvas();
    this.#gainMedia = new GainMediaProvider(this.#media);
    this.#shuttleAudio = new ShuttleAudio(this.#gainMedia);
    this.#shuttleAudio.onFail = () => {
      this.#reanchorShuttleClock();
      this.#sound = false;
      this.#emitState();
    };
    registerBuiltinVideoMaterials(this.#materials);
    this.#session = new AelionSession({
      media: this.#gainMedia,
      materials: this.#materials,
      runtimeAssets: resolveRuntimeAssets(),
      schemaValidationMode: 'structural',
      skipAjvCompile: true,
    });
    this.#controller = attachPreviewCanvas(this.#session, this.#canvas, {
      quality: 'adaptive',
      fit: 'contain',
      background: '#0b0c0e',
      pauseWhenHidden: false,
      onError: (err) => {
        if (!skippedFrame(err)) this.#emitError(err);
      },
    });
    const player: AelionPlayerApi = this.#session.player;
    this.#unsubTime = player.subscribeTime(({ timeUs, state }) => this.#onNativeTime(timeUs, state));

    // The parent's origin, when the browser can tell it; a parent it cannot place waits for its first command.
    const ancestor = window.location.ancestorOrigins?.[0];
    if (ancestor && isAllowedHostOrigin(ancestor)) this.#hostOrigin = ancestor;

    window.addEventListener('message', this.#onMessage);
    window.addEventListener('pagehide', this.#onUnload);
    window.addEventListener('beforeunload', this.#onUnload);

    const initialProjectId = new URLSearchParams(window.location.search).get('projectId');
    if (initialProjectId) {
      void this.#loadProject(initialProjectId).catch((err: unknown) => this.#emitError(err));
    }
  }

  readonly #onUnload = (): void => {
    this.#dispose();
  };

  #emit(event: VideoPlayerFrameEvent): void {
    if (!window.parent || window.parent === window) return;
    if (!this.#hostOrigin) {
      // Held until the host is known. Only the latest time matters.
      if (event.type === 'timeupdate') this.#outbox = this.#outbox.filter((queued) => queued.type !== 'timeupdate');
      this.#outbox.push(event);
      if (this.#outbox.length > 32) this.#outbox.shift();
      return;
    }
    window.parent.postMessage(event, this.#hostOrigin);
  }

  #emitError(error: unknown): void {
    this.#emit({ source: 'aelion-video-player', type: 'error', message: errorMessage(error) });
  }

  #emitTime(timeUs = this.#currentTimeUs): void {
    this.#emit({ source: 'aelion-video-player', type: 'timeupdate', timeUs, playing: this.#playing, rate: this.#rate });
  }

  #emitState(): void {
    this.#emit({
      source: 'aelion-video-player',
      type: 'statechange',
      playing: this.#playing,
      timeUs: this.#currentTimeUs,
      durationUs: this.#durationUs,
      rate: this.#rate,
      loop: this.#loop,
      sound: this.#sound,
    });
  }

  #emitReady(): void {
    this.#emit({
      source: 'aelion-video-player',
      type: 'ready',
      durationUs: this.#durationUs,
      width: this.#width,
      height: this.#height,
      fps: this.#frameRate.numerator / this.#frameRate.denominator,
      frameRate: this.#frameRate,
      revision: this.#revision,
      protocol: VIDEO_PLAYER_PROTOCOL_VERSION,
    });
  }

  readonly #onMessage = (event: MessageEvent): void => {
    if (this.#disposed) return;
    if (!window.parent || window.parent === window || event.source !== window.parent) return;
    // Chromium reports a file:// sender as "null"; the parent is file:// when its ancestor origin says so.
    const origin = event.origin === 'null' && this.#hostOrigin === 'file://' ? 'file://' : event.origin;
    if (!isAllowedHostOrigin(origin)) return;
    if (this.#hostOrigin && origin !== this.#hostOrigin) return;
    const data = event.data as VideoPlayerHostCommand | null | undefined;
    if (!data || typeof data !== 'object' || data.source !== 'aelion-video-host') return;
    if (!this.#hostOrigin) {
      this.#hostOrigin = origin;
      const held = this.#outbox;
      this.#outbox = [];
      for (const queued of held) this.#emit(queued);
    }
    void this.#handleCommand(data).catch((err: unknown) => {
      if (!skippedFrame(err)) this.#emitError(err);
    });
  };

  async #handleCommand(command: VideoPlayerHostCommand): Promise<void> {
    switch (command.type) {
      case 'hello':
        if (this.#loaded) {
          this.#emitReady();
          this.#emitState();
        }
        break;
      case 'load':
        await this.#loadProject(command.projectId, command.revision);
        break;
      case 'play':
        await this.#play();
        break;
      case 'pause':
        await this.#pause();
        break;
      case 'seek':
        await this.#seek(command.timeUs);
        break;
      case 'step':
        await this.#step(command.frames);
        break;
      case 'setRate':
        await this.#setRate(command.rate, command.play === true);
        break;
      case 'setLoop':
        await this.#setLoop(
          'loop' in command ? command.loop : (command as unknown as { startUs?: number; endUs?: number }),
        );
        break;
      case 'setVolume':
        this.#gainMedia.setGain(command.volume, Boolean(command.muted));
        break;
      case 'captureFrame':
        await this.#captureFrame(command.requestId);
        break;
      case 'previewDrag':
        await this.#previewDrag(command.overlay);
        break;
    }
  }

  async #loadProject(projectId: string, revision?: string): Promise<void> {
    if (this.#disposed) return;
    const seq = ++this.#loadSeq;
    this.#dragAbort?.abort(new DOMException('Project reloaded', 'AbortError'));
    this.#dragAbort = undefined;
    const wasPlaying = this.#playing;
    await this.#pause();
    if (seq !== this.#loadSeq || this.#disposed) return;
    const query = revision ? `?rev=${encodeURIComponent(revision)}` : '';
    const url = `${PROJECT_ORIGIN}/${encodeURIComponent(projectId)}/project.json${query}`;
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Failed to fetch project (${response.status})`);
    }
    const payload = (await response.json()) as ProjectPayload;
    if (seq !== this.#loadSeq || this.#disposed) return;

    const projectDoc = payload.project ?? payload.projectJson ?? (payload as unknown as Record<string, unknown>);
    if (!projectDoc || typeof projectDoc !== 'object') {
      throw new Error('Invalid project payload');
    }

    this.#registerAssets(projectId, projectDoc, payload);
    await this.#session.loadProject(projectDoc);
    if (seq !== this.#loadSeq || this.#disposed) return;

    const snapshot = this.#session.getSnapshot();
    const ir = snapshot.renderIr;
    this.#revision = String(payload.revision ?? snapshot.revision ?? revision ?? '0');
    this.#durationUs = ir?.durationUs ?? 0;
    this.#width = ir?.width ?? 1920;
    this.#height = ir?.height ?? 1080;
    this.#frameRate =
      ir?.frameRate && ir.frameRate.numerator > 0 && ir.frameRate.denominator > 0
        ? { numerator: ir.frameRate.numerator, denominator: ir.frameRate.denominator }
        : { numerator: 30, denominator: 1 };
    this.#loop = normalizeLoop(this.#loopRequest, this.#durationUs, this.#frameRate);
    this.#loaded = true;

    const targetTimeUs = this.#snap(this.#currentTimeUs);
    this.#currentTimeUs = targetTimeUs;
    this.#controller.resize();
    if (this.#durationUs > 0) {
      await this.#controller.render(targetTimeUs).catch(() => {});
      if (seq !== this.#loadSeq || this.#disposed) return;
    } else {
      clearStageCanvas(this.#canvas);
    }

    this.#emitReady();
    this.#emitTime();

    if (wasPlaying && this.#durationUs > 0) {
      await this.#play();
    }
  }

  #registerAssets(projectId: string, projectDoc: Record<string, unknown>, payload: ProjectPayload): void {
    const registered = new Set<string>();
    const docAssets =
      projectDoc.assets && typeof projectDoc.assets === 'object' && !Array.isArray(projectDoc.assets)
        ? (projectDoc.assets as Record<string, Record<string, unknown>>)
        : {};
    const docMeta = (assetId: string) => {
      const entry = docAssets[assetId];
      if (!entry || typeof entry !== 'object') return {};
      return {
        kind: typeof entry.kind === 'string' ? entry.kind : undefined,
        mimeType: typeof entry.mimeType === 'string' ? entry.mimeType : undefined,
        durationUs: typeof entry.durationUs === 'number' ? entry.durationUs : undefined,
        width: typeof entry.width === 'number' ? entry.width : undefined,
        height: typeof entry.height === 'number' ? entry.height : undefined,
      };
    };
    const assetUrlFor = (assetId: string, explicitUrl?: string) => {
      if (explicitUrl && (explicitUrl.startsWith('aelion-video://') || explicitUrl.startsWith('aelion-media://'))) {
        return explicitUrl;
      }
      return `${ASSET_ORIGIN}/${encodeURIComponent(projectId)}/${encodeURIComponent(assetId)}`;
    };

    const registerOne = (
      assetId: string,
      info: {
        kind?: string;
        url?: string;
        streamUrl?: string;
        mime?: string;
        mimeType?: string;
        durationUs?: number;
        width?: number;
        height?: number;
      },
    ) => {
      if (!assetId || registered.has(assetId)) return;
      registered.add(assetId);
      const fallback = docMeta(assetId);
      const kind = info.kind ?? fallback.kind;
      const mimeType = info.mimeType ?? info.mime ?? fallback.mimeType;
      const durationUs = info.durationUs ?? fallback.durationUs;
      const width = info.width ?? fallback.width;
      const height = info.height ?? fallback.height;
      const isImage = kind === 'image' || Boolean(mimeType?.startsWith('image/'));
      this.#media.registerUrl(assetId, assetUrlFor(assetId, info.url ?? info.streamUrl), {
        kind: isImage ? 'image' : 'media',
        ...(mimeType ? { mimeType } : {}),
        ...(typeof durationUs === 'number' && Number.isSafeInteger(durationUs) && durationUs > 0 ? { durationUs } : {}),
        ...(typeof width === 'number' && Number.isSafeInteger(width) && width > 0 ? { width } : {}),
        ...(typeof height === 'number' && Number.isSafeInteger(height) && height > 0 ? { height } : {}),
      });
    };

    if (Array.isArray(payload.assets)) {
      for (const asset of payload.assets) {
        if (asset && typeof asset.id === 'string') registerOne(asset.id, asset);
      }
    } else if (payload.assets && typeof payload.assets === 'object') {
      for (const [assetId, entry] of Object.entries(payload.assets)) {
        if (typeof entry === 'string') registerOne(assetId, { streamUrl: entry });
        else if (entry && typeof entry === 'object') registerOne(assetId, entry);
      }
    }

    if (payload.assetUrls && typeof payload.assetUrls === 'object') {
      for (const [assetId, streamUrl] of Object.entries(payload.assetUrls)) {
        if (typeof streamUrl === 'string') registerOne(assetId, { streamUrl });
      }
    }

    for (const assetId of Object.keys(docAssets)) {
      registerOne(assetId, {});
    }
  }

  #clampTimeUs(timeUs: number): number {
    const safe = Number.isFinite(timeUs) ? Math.round(timeUs) : 0;
    if (this.#durationUs <= 0) return 0;
    return Math.max(0, Math.min(safe, Math.max(0, this.#durationUs - 1)));
  }

  #snap(timeUs: number): number {
    return snapToFrameUs(timeUs, this.#frameRate, this.#durationUs);
  }

  /** Where playback in the current direction stops (or loops): the loop's edge, else the timeline's. */
  #boundUs(forward: boolean): number {
    if (forward) return this.#loop ? this.#loop.endUs : this.#durationUs;
    return this.#loop ? this.#loop.startUs : 0;
  }

  /** Where playback starts: inside the loop when there is one, and not at the end it is heading for. */
  #startingTimeUs(forward: boolean): number {
    const t = this.#currentTimeUs;
    const frameUs = (1_000_000 * this.#frameRate.denominator) / this.#frameRate.numerator;
    const loop = this.#loop;
    if (loop) {
      const inside = t >= loop.startUs && t < loop.endUs - frameUs / 2;
      if (forward) return inside ? t : loop.startUs;
      return inside && t > loop.startUs ? t : this.#snap(loop.endUs - 1);
    }
    if (forward) return t >= Math.max(0, this.#durationUs - 10_000) ? 0 : t;
    return t <= 0 ? this.#snap(this.#durationUs - 1) : t;
  }

  async #play(): Promise<void> {
    if (this.#session.state !== 'ready' || this.#durationUs <= 0) return;
    if (this.#rate === 0) this.#rate = 1;
    await this.#stopMotion();
    const forward = this.#rate > 0;
    const start = this.#startingTimeUs(forward);
    if (this.#rate === 1) {
      // The SDK player keeps its own position, which stills, shuttle play and ends do not move: start it here.
      this.#currentTimeUs = start;
      await this.#session.player.seek(this.#clampTimeUs(start)).catch(() => {});
      this.#mode = 'native';
      this.#playing = true;
      this.#sound = true;
      await this.#session.player.play();
      this.#emitState();
    } else {
      this.#currentTimeUs = start;
      this.#mode = 'shuttle';
      this.#playing = true;
      this.#emitState();
      await this.#startShuttle(start);
    }
  }

  /** Stops whatever is moving the playhead, without changing `#playing`; the time stays where it got to. */
  async #stopMotion(): Promise<void> {
    const mode = this.#mode;
    // Idle first, so the SDK player's own pause report is not taken for playback ending.
    this.#mode = 'idle';
    this.#sound = false;
    this.#shuttleRun += 1;
    this.#stopRateLoop();
    this.#shuttleAudio.stop();
    if (this.#session.state === 'ready' && this.#session.player.state === 'playing') {
      if (mode === 'native') this.#currentTimeUs = this.#clampTimeUs(this.#session.player.currentTimeUs);
      await this.#session.player.pause().catch(() => {});
    }
  }

  async #pause(): Promise<void> {
    const wasShuttle = this.#mode === 'shuttle';
    await this.#stopMotion();
    // Settle on the start of the frame on screen.
    this.#currentTimeUs = this.#snap(this.#currentTimeUs);
    if (wasShuttle) void this.#controller.render(this.#currentTimeUs).catch(() => {});
    if (this.#playing) {
      this.#playing = false;
      this.#emitState();
      this.#emitTime();
    }
  }

  async #seek(timeUs: number): Promise<void> {
    if (this.#session.state !== 'ready') return;
    const target = this.#snap(Number(timeUs));
    this.#currentTimeUs = target;
    if (this.#durationUs <= 0) return;
    if (this.#mode === 'shuttle') {
      await this.#startShuttle(target);
    } else if (this.#session.player.state === 'playing') {
      // Playing, the player's own frame loop draws the new time next. Its seek also asks for a frame at once, which
      // the renderer turns away while the loop's frame is still in flight; that one is simply not needed.
      await this.#session.player.seek(target).catch((error: unknown) => {
        if (!skippedFrame(error)) throw error;
      });
    } else if (this.#session.player.state === 'paused') {
      // The seek draws the frame itself; when the renderer is busy, the still path asks again until it is drawn.
      await this.#session.player.seek(target).catch(async (error: unknown) => {
        if (!skippedFrame(error)) throw error;
        // Unless a later seek has taken over, which draws its own time.
        if (this.#currentTimeUs === target) await this.#drawStill(target);
      });
    } else {
      await this.#drawStill(target);
    }
    this.#emitTime(target);
  }

  async #step(frames: number): Promise<void> {
    if (this.#session.state !== 'ready' || this.#durationUs <= 0 || !Number.isFinite(frames)) return;
    await this.#pause();
    const index = frameIndexAt(this.#snap(this.#currentTimeUs), this.#frameRate) + Math.trunc(frames);
    await this.#seek(frameTimeUs(Math.max(0, index), this.#frameRate));
  }

  /**
   * Draws the picture at a time while nothing plays. Clicks and drags on the timeline ask faster than frames are
   * made: only the latest time asked for is kept, and a frame turned away because the renderer is busy is asked
   * for again once it has caught up, so the picture always ends on where the playhead stopped.
   */
  async #drawStill(timeUs: number): Promise<void> {
    this.#stillUs = timeUs;
    if (this.#stillDrawing) return;
    this.#stillDrawing = true;
    try {
      for (
        let busy = 0;
        this.#stillUs !== undefined && busy < 50 && !this.#disposed && this.#session.player.state !== 'playing';
      ) {
        const target: number = this.#stillUs;
        this.#stillUs = undefined;
        if (target !== this.#currentTimeUs) continue;
        try {
          await this.#controller.render(target);
          busy = 0;
        } catch (error) {
          if (!skippedFrame(error)) throw error;
          this.#stillUs ??= target;
          busy += 1;
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
      }
    } finally {
      this.#stillUs = undefined;
      this.#stillDrawing = false;
    }
  }

  async #setRate(rate: number, play: boolean): Promise<void> {
    const next = clampPlayerRate(rate);
    if (next === 0) {
      await this.#pause();
      return;
    }
    const changed = next !== this.#rate;
    this.#rate = next;
    if (this.#playing || play) {
      if (changed || !this.#playing) await this.#play();
    } else if (changed) {
      this.#emitState();
    }
  }

  async #setLoop(loop: { startUs?: unknown; endUs?: unknown } | null): Promise<void> {
    this.#loopRequest =
      loop && typeof loop.startUs === 'number' && typeof loop.endUs === 'number'
        ? { startUs: loop.startUs, endUs: loop.endUs }
        : null;
    this.#loop = normalizeLoop(this.#loopRequest, this.#durationUs, this.#frameRate);
    // Sound already scheduled runs to the old edge; restart it against the new one.
    if (this.#mode === 'shuttle') await this.#startShuttle(this.#currentTimeUs);
    this.#emitState();
  }

  /**
   * 1× forward: the SDK player drives the time; this keeps the host informed and the loop closed. Reports from the
   * SDK player while this host is changing modes (idle) are its own doing and ignored.
   */
  #onNativeTime(timeUs: number, state: string): void {
    if (this.#mode !== 'native' || this.#looping) return;
    const loop = this.#loop;
    const halfFrameUs = (500_000 * this.#frameRate.denominator) / this.#frameRate.numerator;
    if (loop && (state === 'ended' || (state === 'playing' && timeUs >= loop.endUs - halfFrameUs))) {
      void this.#loopNative(loop, state === 'ended');
      return;
    }
    this.#currentTimeUs = timeUs;
    if (state !== 'playing') {
      // Played to the end (or failed): playback is over.
      this.#mode = 'idle';
      this.#playing = false;
      this.#sound = false;
      if (state === 'ended') this.#currentTimeUs = this.#snap(this.#durationUs - 1);
      this.#emitState();
      this.#emitTime();
      return;
    }
    const now = performance.now();
    if (now - this.#lastTimeEmitNow >= 32) {
      this.#lastTimeEmitNow = now;
      this.#emitTime(timeUs);
    }
  }

  async #loopNative(loop: VideoPlayerLoop, ended: boolean): Promise<void> {
    if (this.#looping) return;
    this.#looping = true;
    try {
      // After the end the SDK player is still pausing its clock; let that finish before starting again.
      if (ended) await this.#session.player.pause().catch(() => {});
      this.#currentTimeUs = loop.startUs;
      await this.#session.player.seek(loop.startUs).catch(() => {});
      if (this.#playing && this.#mode === 'native' && this.#session.player.state !== 'playing') {
        await this.#session.player.play();
      }
      this.#emitTime(loop.startUs);
    } finally {
      this.#looping = false;
    }
  }

  /**
   * Any speed but 1× forward: sound from ShuttleAudio where it can, pictures from a frame loop that follows the sound
   * (or the wall clock when there is none). The first chunk of sound is ready before the picture moves.
   */
  async #startShuttle(fromUs: number): Promise<void> {
    const run = ++this.#shuttleRun;
    this.#stopRateLoop();
    this.#shuttleAudio.stop();
    this.#currentTimeUs = fromUs;
    const ir = this.#session.getSnapshot().renderIr;
    const started = ir ? await this.#shuttleAudio.start(ir, fromUs, this.#rate, this.#boundUs(this.#rate > 0)) : false;
    // A newer start, or a pause, took over while the first chunk was being made.
    if (run !== this.#shuttleRun) return;
    if (this.#mode !== 'shuttle' || !this.#playing) {
      if (started) this.#shuttleAudio.stop();
      return;
    }
    this.#reanchorShuttleClock();
    this.#startRateLoop();
    if (started !== this.#sound) {
      this.#sound = started;
      this.#emitState();
    }
  }

  /** The silent clock picks up from where the picture is. */
  #reanchorShuttleClock(): void {
    this.#shuttleAnchorUs = this.#currentTimeUs;
    this.#shuttleAnchorNow = performance.now();
  }

  #shuttleTimeUs(now: number): number {
    const heard = this.#shuttleAudio.timelineNowUs();
    if (heard !== undefined) return heard;
    return this.#shuttleAnchorUs + (now - this.#shuttleAnchorNow) * 1_000 * this.#rate;
  }

  #startRateLoop(): void {
    this.#stopRateLoop();
    const step = (now: number) => {
      this.#rateRaf = 0;
      if (!this.#playing || this.#mode !== 'shuttle') return;
      const forward = this.#rate > 0;
      const bound = this.#boundUs(forward);
      let nextUs = Math.round(this.#shuttleTimeUs(now));
      if (forward ? nextUs >= bound : nextUs <= bound) {
        if (this.#loop) {
          // Round again from the loop's other edge.
          void this.#startShuttle(forward ? this.#loop.startUs : this.#snap(this.#loop.endUs - 1));
          return;
        }
        nextUs = this.#snap(forward ? this.#durationUs - 1 : 0);
        this.#currentTimeUs = nextUs;
        this.#playing = false;
        this.#mode = 'idle';
        this.#sound = false;
        this.#shuttleAudio.stop();
        void this.#controller.render(nextUs).catch(() => {});
        this.#emitState();
        this.#emitTime(nextUs);
        return;
      }
      this.#currentTimeUs = nextUs;
      if (now - this.#lastTimeEmitNow >= 32) {
        this.#lastTimeEmitNow = now;
        this.#emitTime(nextUs);
      }
      if (!this.#rateRenderInFlight) {
        this.#rateRenderInFlight = true;
        void this.#controller
          .render(nextUs)
          .catch(() => {})
          .finally(() => {
            this.#rateRenderInFlight = false;
          });
      }
      this.#rateRaf = requestAnimationFrame(step);
    };
    this.#rateRaf = requestAnimationFrame(step);
  }

  #stopRateLoop(): void {
    if (this.#rateRaf) {
      cancelAnimationFrame(this.#rateRaf);
      this.#rateRaf = 0;
    }
  }

  async #captureFrame(requestId: string): Promise<void> {
    if (this.#session.state === 'ready' && this.#durationUs > 0 && !this.#playing) {
      await this.#controller.render(this.#clampTimeUs(this.#currentTimeUs)).catch(() => {});
    }
    const dataUrl = this.#canvas.toDataURL('image/png');
    this.#emit({
      source: 'aelion-video-player',
      type: 'frameCaptured',
      requestId,
      dataUrl,
    });
  }

  async #previewDrag(overlay: VideoPlayerDragOverlay | null): Promise<void> {
    if (this.#session.state !== 'ready' || this.#durationUs <= 0) return;
    this.#dragAbort?.abort(new DOMException('Drag preview superseded', 'AbortError'));
    if (!overlay) {
      await this.#controller.render(this.#clampTimeUs(this.#currentTimeUs)).catch(() => {});
      return;
    }
    const controller = new AbortController();
    this.#dragAbort = controller;
    const project = this.#session.getSnapshot().project;
    if (!project) return;
    const timeUs = this.#clampTimeUs(overlay.timeUs ?? this.#currentTimeUs);
    try {
      const result = await this.#session.preview.renderFrame({
        timeUs,
        quality: 'draft',
        signal: controller.signal,
        overlay: (tx) => {
          if (overlay.placements?.length) {
            const map = new Map<string, TimelinePlacement>();
            for (const entry of overlay.placements) {
              map.set(entry.itemId, { trackId: entry.trackId, startUs: Math.max(0, Math.round(entry.startUs)) });
            }
            writeTimelinePlacements(tx, project, map, { dropSeparatedTransitions: true });
            return;
          }
          if (!overlay.clipId) return;
          const item = project.items[overlay.clipId];
          if (!item) return;
          if (overlay.transform) {
            if (!('visual' in item) || !item.visual || typeof item.visual !== 'object') return;
            for (const [key, value] of Object.entries(overlay.transform)) {
              if (value === undefined) continue;
              tx.setField(
                'items',
                item.id,
                ['visual', 'transform', key],
                typeof value === 'number' ? value : { ...value },
              );
            }
            return;
          }
          if (overlay.durationUs !== undefined) {
            const nextStart =
              overlay.startUs !== undefined ? Math.max(0, Math.round(overlay.startUs)) : item.range.startUs;
            const nextDuration = Math.max(100_000, Math.round(overlay.durationUs));
            tx.setField('items', item.id, ['range'], { startUs: nextStart, durationUs: nextDuration });
            if (
              overlay.sourceStartUs !== undefined &&
              'source' in item &&
              item.source &&
              typeof item.source === 'object'
            ) {
              tx.setField(
                'items',
                item.id,
                ['source', 'sourceRange', 'startUs'],
                Math.max(0, Math.round(overlay.sourceStartUs)),
              );
            }
          } else if (overlay.startUs !== undefined || overlay.trackId !== undefined) {
            const plan = planTimelineMove(project, {
              movedItemId: item.id,
              targetTrackId: overlay.trackId ?? item.trackId,
              targetStartUs: Math.max(0, Math.round(overlay.startUs ?? item.range.startUs)),
            });
            if (plan && plan.placements.size > 0) {
              writeTimelinePlacements(tx, project, plan.placements, { dropSeparatedTransitions: true });
            }
          }
        },
      });
      if (controller.signal.aborted) {
        result.bitmap.close();
        return;
      }
      drawBitmapContain(this.#canvas, result.bitmap);
      result.bitmap.close();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }

  #dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#loadSeq += 1;
    this.#stopRateLoop();
    this.#shuttleAudio.dispose();
    this.#dragAbort?.abort();
    this.#unsubTime();
    window.removeEventListener('message', this.#onMessage);
    window.removeEventListener('pagehide', this.#onUnload);
    window.removeEventListener('beforeunload', this.#onUnload);
    this.#controller.dispose();
    void this.#session.dispose();
    this.#media.dispose();
  }
}

function shouldAutoBoot(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (window.location.protocol === 'aelion-video:') return true;
  if (document.documentElement?.dataset.aelionVideoPlayer === 'true') return true;
  return new URLSearchParams(window.location.search).has('projectId');
}

if (shouldAutoBoot()) {
  const boot = () => {
    void new IsolatedVideoPlayerHost();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
