// Shared Video Studio contracts between the Electron main process (video-engine) and the React renderer (video-ui).
// Keep framework-free (no React or DOM runtime dependencies).

export const VIDEO_RUNTIME_DIR = 'video-runtime';

export const VIDEO_RUNTIME_ASSETS = {
  rendererWorker: 'webgl2-worker.js',
  exportWorker: 'mux-export-worker.js',
  sharedAudioWorklet: 'pcm-player.worklet.js',
  transferableAudioWorklet: 'pcm-message-player.worklet.js',
} as const;

export type VideoAspectPreset = '16:9' | '9:16' | '1:1' | '4:5' | '4:3' | 'custom';

export const VIDEO_ASPECT_DIMENSIONS: Readonly<
  Record<Exclude<VideoAspectPreset, 'custom'>, { readonly width: number; readonly height: number }>
> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
  '4:3': { width: 1440, height: 1080 },
};

/** Labels, categories and defaults of every preset live in shared/video/video-effects-catalog.ts. */
export type VideoTransitionPreset =
  | 'cross-dissolve'
  | 'fade-black'
  | 'fade-white'
  | 'slide-left'
  | 'slide-right'
  | 'slide-up'
  | 'slide-down'
  | 'push-left'
  | 'push-right'
  | 'push-up'
  | 'push-down'
  | 'wipe-left'
  | 'wipe-right'
  | 'wipe-up'
  | 'wipe-down'
  | 'iris'
  | 'clock-wipe'
  | 'zoom-in'
  | 'zoom-out'
  | 'blur-dissolve'
  | 'spin'
  | 'pixelate'
  | 'glitch';

export type VideoEffectPreset =
  // Looks: one intensity each.
  | 'warm-film'
  | 'soft-glow'
  | 'cinematic'
  | 'teal-orange'
  | 'bleach-bypass'
  | 'vintage'
  | 'cool'
  | 'noir'
  | 'faded'
  | 'grayscale'
  | 'sepia'
  | 'invert'
  // Color correction.
  | 'color-adjust'
  | 'color-balance'
  | 'brightness'
  | 'contrast'
  | 'saturate'
  | 'hue-rotate'
  // Blur and detail.
  | 'blur'
  | 'directional-blur'
  | 'zoom-blur'
  | 'sharpen'
  // Stylize.
  | 'vignette'
  | 'grain'
  | 'pixelate'
  | 'rgb-split'
  | 'posterize'
  | 'flip'
  // Keying.
  | 'chroma-key'
  | 'luma-key';

export type VideoExportFormat = 'mp4' | 'webm' | 'wav' | 'gif' | 'png' | 'jpeg' | 'webp' | 'srt' | 'vtt';
/** Video codec for mp4 (h264, hevc, av1) and webm (vp9). */
export type VideoExportCodec = 'h264' | 'hevc' | 'av1' | 'vp9';
export type VideoExportQuality = 'draft' | 'standard' | 'high';
export type VideoExportStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export type VideoClipFit = 'contain' | 'cover' | 'fill' | 'none';
export type VideoTrackKind = 'visual' | 'audio' | 'caption';
export type VideoClipKind =
  'video' | 'audio' | 'image' | 'text' | 'caption' | 'shape' | 'generator' | 'adjustment' | 'gap';

export interface VideoSilenceSegment {
  startUs: number;
  endUs: number;
  durationUs: number;
  peakDb?: number;
}

export interface VideoBeatMarker {
  timeUs: number;
  strength: number;
}

export interface VideoLoudnessSummary {
  integratedLufs: number;
  truePeakDbtp: number;
  loudnessRangeLu?: number;
}

export interface VideoFilmstripFrame {
  timeUs: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface VideoMediaProbe {
  path?: string;
  attachmentId?: string;
  mimeType?: string;
  byteLength?: number;
  durationUs: number;
  width?: number;
  height?: number;
  fps?: number;
  hasVideo?: boolean;
  hasAudio: boolean;
  sampleRate?: number;
  channels?: number;
  codecs?: {
    video?: string;
    audio?: string;
  };
  posterDataUrl?: string;
  filmstrip?: VideoFilmstripFrame[];
  waveform?: number[];
  silences?: VideoSilenceSegment[];
  beats?: VideoBeatMarker[];
  loudness?: VideoLoudnessSummary;
}

export interface VideoAssetInfo {
  id: string;
  kind: 'video' | 'audio' | 'image' | 'font' | 'image-sequence';
  name: string;
  sourcePath?: string;
  attachmentId?: string;
  streamUrl?: string;
  mimeType?: string;
  byteLength?: number;
  durationUs?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  sampleRate?: number;
  channels?: number;
  posterDataUrl?: string;
  waveform?: number[];
}

export interface VideoClipCrop {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
}

export interface VideoClipStyle {
  fit?: VideoClipFit;
  opacity?: number;
  positionPx?: { x: number; y: number };
  anchor?: { x: number; y: number };
  scale?: { x: number; y: number };
  rotationDeg?: number;
  crop?: VideoClipCrop;
  blendMode?: string;
}

export interface VideoTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoTextStyle {
  fontFamily?: string;
  fontSizePx?: number;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
  fill?: string;
  stroke?: string;
  strokeWidthPx?: number;
  align?: 'start' | 'center' | 'end';
  backgroundFill?: string;
  backgroundOpacity?: number;
  backgroundPaddingPx?: number;
  backgroundRadiusPx?: number;
  lineHeightPx?: number;
  letterSpacingPx?: number;
}

export interface VideoClipEffect {
  id: string;
  preset: VideoEffectPreset;
  intensity?: number;
  enabled?: boolean;
  params?: Record<string, number>;
  /** Parameters that change over time, by parameter name. */
  keyframes?: Record<string, VideoKeyframe[]>;
}

export interface VideoClipMask {
  /** The clip whose picture is the matte (a shape, text, image or video above this clip). */
  sourceClipId: string;
  channel: 'alpha' | 'luma';
  invert?: boolean;
  featherPx?: number;
}

export interface VideoMarker {
  id: string;
  timeUs: number;
  /** 0 for a point marker; more for a range such as a chapter. */
  durationUs: number;
  label?: string;
  /** #RRGGBB */
  color?: string;
  note?: string;
  /** Set when the marker belongs to a clip and moves with it. */
  clipId?: string;
}

/** How a keyframe eases into the next one. `cubic` is the older name for `ease-in-out`. */
export type VideoKeyframeEasing = 'linear' | 'hold' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'cubic';

export interface VideoKeyframe {
  /** Item time: 0 is the clip's first frame on the timeline. */
  timeUs: number;
  /** A number; {x, y} for position, scale and anchor; {left, top, right, bottom} for crop. */
  value: number | { x: number; y: number } | VideoClipCrop;
  interpolation?: VideoKeyframeEasing;
}

/** `effect` animates one parameter of one effect: set effectId and param. */
export type VideoKeyframeProperty =
  'opacity' | 'position' | 'scale' | 'rotation' | 'anchor' | 'crop' | 'gain' | 'pan' | 'effect';

/** Entrance (in) and exit (out) animations; `loop` presets repeat for the whole clip. */
export type VideoAnimationPreset =
  | 'fade'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'zoom-in'
  | 'zoom-out'
  | 'pop'
  | 'spin'
  | 'drop'
  | 'rise';
export type VideoLoopAnimationPreset = 'breathe' | 'pulse' | 'shake' | 'float' | 'spin';

export interface VideoClipAnimation {
  in?: { preset: VideoAnimationPreset; durationUs: number };
  out?: { preset: VideoAnimationPreset; durationUs: number };
  loop?: { preset: VideoLoopAnimationPreset; periodUs: number; amount?: number };
}

/** A built-in visual layer that needs no asset. */
export type VideoLayerKind = 'solid' | 'gradient' | 'rectangle' | 'ellipse' | 'adjustment';

export interface VideoLayerProperties {
  layer: VideoLayerKind;
  /** CSS hex colour (#RRGGBB or #RRGGBBAA): solid fill and shape fill. */
  color?: string;
  /** Gradient stops, 2 to 16 CSS hex colours. */
  colors?: string[];
  angleDeg?: number;
  /** Shape box in canvas pixels. */
  box?: VideoTextBox;
  cornerRadiusPx?: number;
  strokeColor?: string;
  strokeWidthPx?: number;
}

export interface VideoSpeedRampPoint {
  /** Item time where this speed applies. */
  atUs: number;
  /** Playback speed from this point on, 0.1 to 16; 0 freezes. */
  rate: number;
}

export interface VideoClipTransitionRef {
  id: string;
  preset: VideoTransitionPreset;
  durationUs: number;
}

export interface VideoClipSummary {
  id: string;
  trackId: string;
  kind: VideoClipKind;
  name?: string;
  assetId?: string;
  startUs: number;
  durationUs: number;
  sourceStartUs?: number;
  sourceDurationUs?: number;
  rate?: number;
  enabled: boolean;
  style?: VideoClipStyle;
  gainDb?: number;
  pan?: number;
  fadeInUs?: number;
  fadeOutUs?: number;
  text?: string;
  textBox?: VideoTextBox;
  textStyle?: VideoTextStyle;
  effects?: VideoClipEffect[];
  transitionIn?: VideoClipTransitionRef;
  transitionOut?: VideoClipTransitionRef;
  /** @deprecated The asset's posterDataUrl is the same picture; kept only for older callers. */
  posterDataUrl?: string;
  reverse?: boolean;
  /** Present when the speed changes over the clip. */
  speedRamp?: VideoSpeedRampPoint[];
  /** Pitch-preserving time stretch for sound at a constant speed other than 1. */
  preservePitch?: boolean;
  /** Animated properties, by property name (opacity, position, scale, rotation, anchor, crop, gain, pan). */
  keyframes?: Partial<Record<Exclude<VideoKeyframeProperty, 'effect'>, VideoKeyframe[]>>;
  animation?: VideoClipAnimation;
  /** solid, gradient, rectangle, ellipse and adjustment clips. */
  layer?: VideoLayerProperties;
  mask?: VideoClipMask;
  /** The clips this one is linked with (a video's picture and its sound); edits to one apply to all. */
  linkedClipIds?: string[];
}

export interface VideoTrackSummary {
  id: string;
  kind: VideoTrackKind;
  name: string;
  role?: 'storyline' | 'overlay';
  enabled: boolean;
  locked: boolean;
  muted?: boolean;
  solo?: boolean;
  gainDb?: number;
  pan?: number;
  clips: VideoClipSummary[];
}

export interface VideoProjectSummary {
  id: string;
  botId?: string;
  sessionId?: string;
  title: string;
  aspect: VideoAspectPreset;
  width: number;
  height: number;
  fps: number;
  sampleRate: number;
  durationUs: number;
  revision: string;
  trackCount: number;
  clipCount: number;
  assetCount: number;
  posterDataUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VideoExportJob {
  id: string;
  projectId: string;
  status: VideoExportStatus;
  format: VideoExportFormat;
  quality: VideoExportQuality;
  progress: number;
  stage: string;
  outputPath?: string;
  artifactId?: string;
  error?: string;
  negotiatedCodec?: string;
  startedAt: string;
  endedAt?: string;
  /** Seconds since the engine started on it (time waiting in the queue left out). */
  elapsedSec?: number;
  /** A running export's estimate of the seconds left, from its progress so far. */
  remainingSec?: number;
}

export interface VideoProjectDetail extends VideoProjectSummary {
  sequenceId: string;
  canUndo: boolean;
  canRedo: boolean;
  tracks: VideoTrackSummary[];
  assets: VideoAssetInfo[];
  /** Canonical AelionSDK v2.0 project JSON document for renderer preview/editing. */
  projectJson: Record<string, unknown>;
  /** Asset ID to streamable URL (e.g. aelion-video:// or aelion-media://) map for renderer playback. */
  assetUrls: Record<string, string>;
  recentExports?: VideoExportJob[];
  /** Sequence markers and clip markers, in time order. */
  markers: VideoMarker[];
  /** CSS hex colour behind everything. */
  backgroundColor?: string;
  /** Export-time sound processing set by auto_duck and normalize_loudness. */
  mastering?: {
    ducking?: { programTrackIds: string[]; sidechainTrackIds: string[]; reductionDb: number };
    loudness?: { targetLufs: number };
  };
}

export interface VideoProjectCreateInput {
  botId?: string;
  sessionId?: string;
  title?: string;
  aspect?: VideoAspectPreset;
  width?: number;
  height?: number;
  fps?: number;
  sampleRate?: 44_100 | 48_000 | 96_000;
  backgroundColor?: string;
}

export interface VideoAssetImportInput {
  projectId: string;
  source:
    | { kind: 'host'; path: string }
    | { kind: 'workspace'; botId: string; path: string }
    | { kind: 'attachment'; attachmentId: string };
  name?: string;
  assetId?: string;
  analyze?: boolean;
}

export interface VideoSubtitleCue {
  startUs: number;
  endUs: number;
  text: string;
}

export type VideoEditOperation =
  | {
      op: 'add_clip';
      clipId?: string;
      trackId?: string;
      trackKind?: VideoTrackKind;
      assetId: string;
      kind?: 'video' | 'audio' | 'image';
      startUs?: number;
      durationUs?: number;
      sourceStartUs?: number;
      name?: string;
      style?: VideoClipStyle;
      gainDb?: number;
      fadeInUs?: number;
      fadeOutUs?: number;
      rate?: number;
      /** insert pushes later clips on the track (and its linked tracks) to make room; overwrite replaces what is there. */
      mode?: 'insert' | 'overwrite';
      /** A video with sound brings it onto the voice track, linked to the picture; false places the picture alone. */
      sound?: boolean;
    }
  | {
      op: 'move_clip';
      clipId: string;
      startUs: number;
      trackId?: string;
      ripple?: boolean;
    }
  | {
      op: 'trim_clip';
      clipId: string;
      startUs?: number;
      durationUs?: number;
      sourceStartUs?: number;
      ripple?: boolean;
    }
  | {
      op: 'split_clip';
      clipId: string;
      atUs: number;
      rightClipId?: string;
    }
  | {
      op: 'delete_clip';
      clipId: string;
      ripple?: boolean;
    }
  | {
      op: 'replace_asset';
      clipId: string;
      assetId: string;
      sourceStartUs?: number;
      keepDuration?: boolean;
    }
  | {
      op: 'add_text';
      clipId?: string;
      trackId?: string;
      text: string;
      startUs: number;
      durationUs: number;
      role?: 'text' | 'caption';
      box?: VideoTextBox;
      style?: VideoTextStyle;
      clipStyle?: VideoClipStyle;
    }
  | {
      op: 'update_text';
      clipId: string;
      text?: string;
      box?: Partial<VideoTextBox>;
      style?: Partial<VideoTextStyle>;
    }
  | {
      op: 'import_subtitles';
      trackId?: string;
      format?: 'srt' | 'vtt' | 'cues';
      content?: string;
      cues?: VideoSubtitleCue[];
      replaceExisting?: boolean;
      box?: VideoTextBox;
      style?: VideoTextStyle;
    }
  | {
      op: 'set_transition';
      fromClipId: string;
      toClipId: string;
      preset: VideoTransitionPreset | null;
      durationUs?: number;
    }
  | {
      /**
       * Adds an effect, or updates/removes one. effectId picks one instance when a clip has the same preset twice;
       * without it the first instance of the preset is updated (or a new one added).
       */
      op: 'set_effect';
      clipId: string;
      preset: VideoEffectPreset;
      effectId?: string;
      enabled?: boolean;
      intensity?: number;
      params?: Record<string, number>;
      remove?: boolean;
    }
  | {
      /** An empty list removes the animation and keeps the value at the playhead-independent static value. */
      op: 'set_keyframes';
      clipId: string;
      property: VideoKeyframeProperty;
      /** With property 'effect': which effect and which of its parameters. */
      effectId?: string;
      param?: string;
      keyframes: VideoKeyframe[];
    }
  | {
      op: 'remove_silence';
      clipId: string;
      thresholdDb?: number;
      minimumSilenceUs?: number;
      paddingUs?: number;
    }
  | {
      op: 'auto_duck';
      /** Required unless removing; removing without it clears every rule. */
      programTrackIds?: string[];
      sidechainTrackIds?: string[];
      thresholdDb?: number;
      reductionDb?: number;
      attackUs?: number;
      releaseUs?: number;
      /** Turn ducking off instead of on. */
      remove?: boolean;
    }
  | {
      op: 'normalize_loudness';
      targetLufs?: number;
      maximumGainDb?: number;
      ceilingDbtp?: number;
      /** Turn loudness normalization off. */
      remove?: boolean;
    }
  | {
      op: 'snap_to_beats';
      audioTrackId?: string;
      audioClipId?: string;
      clipIds?: string[];
      maxOffsetUs?: number;
    }
  | {
      op: 'set_track_audio';
      trackId: string;
      muted?: boolean;
      solo?: boolean;
      enabled?: boolean;
      locked?: boolean;
      gainDb?: number;
    }
  | {
      op: 'set_clip_style';
      clipId: string;
      style?: Partial<VideoClipStyle>;
      gainDb?: number;
      pan?: number;
      fadeInUs?: number;
      fadeOutUs?: number;
      rate?: number;
      /** A disabled clip stays on the timeline but is not seen or heard. */
      enabled?: boolean;
      name?: string;
    }
  | {
      /** Adds a track. Visual tracks stack upwards: a higher index draws on top. */
      op: 'add_track';
      trackId?: string;
      kind: VideoTrackKind;
      name?: string;
      /** Position in the track order (0 = bottom). Defaults to the top of tracks of its kind. */
      index?: number;
    }
  | {
      /** Removes a track and every clip on it. The main video track cannot be removed. */
      op: 'remove_track';
      trackId: string;
    }
  | {
      /** Renames, reorders or mixes a track; set_track_audio is the older name for the mixing fields. */
      op: 'update_track';
      trackId: string;
      name?: string;
      index?: number;
      muted?: boolean;
      solo?: boolean;
      enabled?: boolean;
      locked?: boolean;
      gainDb?: number;
      pan?: number;
    }
  | {
      op: 'add_marker';
      markerId?: string;
      timeUs: number;
      durationUs?: number;
      label?: string;
      color?: string;
      note?: string;
      /** Attach to a clip so the marker moves with it; timeUs stays sequence time. */
      clipId?: string;
    }
  | {
      op: 'update_marker';
      markerId: string;
      timeUs?: number;
      durationUs?: number;
      label?: string;
      color?: string;
      note?: string;
    }
  | {
      op: 'remove_marker';
      markerId: string;
    }
  | {
      /** Copies a clip with its effects, keyframes and animation (and its linked sound). */
      op: 'duplicate_clip';
      clipId: string;
      newClipId?: string;
      /** Defaults to right after the original on the same track. */
      startUs?: number;
      trackId?: string;
    }
  | ({
      /** Adds a solid, gradient, rectangle, ellipse or adjustment layer (effects on it apply to the picture below). */
      op: 'add_layer';
      clipId?: string;
      trackId?: string;
      startUs: number;
      durationUs: number;
      name?: string;
    } & VideoLayerProperties)
  | ({
      op: 'update_layer';
      clipId: string;
    } & Partial<VideoLayerProperties>)
  | {
      /**
       * Constant speed (rate), reverse, or a speed ramp. A ramp replaces the constant speed; null clears it.
       * The clip's length on the timeline follows the new speed unless keepDuration is set.
       */
      op: 'set_speed';
      clipId: string;
      rate?: number;
      reverse?: boolean;
      ramp?: VideoSpeedRampPoint[] | null;
      preservePitch?: boolean;
      keepDuration?: boolean;
    }
  | {
      /** Holds the frame at atUs (timeline time, inside the clip) for durationUs (default 2 s), pushing the rest later. */
      op: 'freeze_frame';
      clipId: string;
      atUs: number;
      durationUs?: number;
    }
  | {
      /** Shows a different part of the source without moving or resizing the clip. */
      op: 'slip_clip';
      clipId: string;
      deltaUs: number;
    }
  | {
      /** Moves the cut between the clip and its neighbour on that edge; both clips change length. */
      op: 'roll_edit';
      clipId: string;
      edge: 'start' | 'end';
      deltaUs: number;
    }
  | {
      /** Moves the clip between its neighbours, which give and take the time. */
      op: 'slide_clip';
      clipId: string;
      deltaUs: number;
    }
  | {
      /**
       * Removes everything between startUs and endUs on the given tracks (default: all unlocked tracks).
       * ripple closes the gap (extract); without it the gap stays (lift).
       */
      op: 'delete_range';
      startUs: number;
      endUs: number;
      trackIds?: string[];
      ripple?: boolean;
    }
  | {
      /** Opens a gap at atUs on the given tracks (default: all unlocked tracks) by pushing later clips. */
      op: 'insert_gap';
      atUs: number;
      durationUs: number;
      trackIds?: string[];
    }
  | {
      /** Entrance, exit and looping animation presets; null removes one. */
      op: 'set_animation';
      clipId: string;
      in?: { preset: VideoAnimationPreset; durationUs?: number } | null;
      out?: { preset: VideoAnimationPreset; durationUs?: number } | null;
      loop?: { preset: VideoLoopAnimationPreset; periodUs?: number; amount?: number } | null;
    }
  | {
      /** Uses another clip as a matte; sourceClipId null removes it. */
      op: 'set_mask';
      clipId: string;
      sourceClipId: string | null;
      channel?: 'alpha' | 'luma';
      invert?: boolean;
      featherPx?: number;
    }
  | {
      /** Links clips so moves, trims, splits and deletes apply to all of them. */
      op: 'link_clips';
      clipIds: string[];
    }
  | {
      /** Unlinks a clip from its group, e.g. to move a video's sound on its own (J/L cuts). */
      op: 'unlink_clip';
      clipId: string;
    }
  | {
      /** Moves an effect within the clip's effect stack (0 = applied first). */
      op: 'reorder_effect';
      clipId: string;
      effectId: string;
      index: number;
    }
  | {
      op: 'set_project';
      title?: string;
      aspect?: Exclude<VideoAspectPreset, 'custom'>;
      width?: number;
      height?: number;
      fps?: number;
      backgroundColor?: string;
    }
  | {
      /** Removes an asset no clip uses. */
      op: 'remove_asset';
      assetId: string;
    }
  | {
      op: 'rename_asset';
      assetId: string;
      name: string;
    }
  | {
      /**
       * Recognises the speech in a clip (or every enabled clip on an audio track) and adds it as captions.
       * Needs speech recognition set up in Settings. Runs before the rest of the request, which then sees the captions.
       */
      op: 'auto_captions';
      clipId?: string;
      trackId?: string;
      replaceExisting?: boolean;
      /** Longest caption on screen, default 5 s; longer phrases are broken at pauses and punctuation. */
      maxCueUs?: number;
      /** Longest caption line in characters (CJK characters count as 2), default 32. */
      maxChars?: number;
      box?: VideoTextBox;
      style?: VideoTextStyle;
    }
  | {
      op: 'undo';
    }
  | {
      op: 'redo';
    };

export interface VideoEditRequest {
  projectId: string;
  expectedRevision?: string;
  operations: VideoEditOperation[];
  historyLabel?: string;
}

export interface VideoEditResult {
  project: VideoProjectDetail;
  revision: string;
  applied: number;
  warnings?: string[];
}

export interface VideoExportRequest {
  projectId: string;
  format: VideoExportFormat;
  quality?: VideoExportQuality;
  outputPath?: string;
  attachToChat?: boolean;
  /** Required when format === 'png' (defaults to 0). */
  timeUs?: number;
  /** Optional FPS override for GIF/video exports; 23.976, 29.97 and 59.94 are kept as NTSC rates. */
  fps?: number;
  /** Optional width/height override (defaults to project format or quality preset). */
  width?: number;
  height?: number;
  /** mp4: h264 (default), hevc or av1; webm: vp9. Falls back to what the device can encode. */
  codec?: VideoExportCodec;
  /** Overrides the quality preset's bitrate. */
  videoBitrateKbps?: number;
  audioBitrateKbps?: number;
  /** Export only part of the timeline. */
  rangeStartUs?: number;
  rangeEndUs?: number;
}

export interface VideoMediaSourceRef {
  kind: 'host' | 'workspace' | 'attachment' | 'artifact';
  path?: string;
  botId?: string;
  attachmentId?: string;
  artifactId?: string;
}

export interface VideoMediaAnalyzeInput {
  source: VideoMediaSourceRef;
  includeFilmstrip?: boolean;
  filmstripCount?: number;
  includeWaveform?: boolean;
  waveformPoints?: number;
  detectSilence?: boolean;
  detectBeats?: boolean;
  measureLoudness?: boolean;
}

export interface VideoMediaPosterInput {
  source: VideoMediaSourceRef;
  timeSec?: number;
  maxWidth?: number;
}

export interface VideoMediaPosterResult {
  posterDataUrl: string;
  durationSec?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
}

export type VideoQuickEditAction =
  | {
      action: 'trim';
      startSec: number;
      endSec: number;
      format?: 'mp4' | 'webm';
      quality?: VideoExportQuality;
      outputPath?: string;
    }
  | {
      action: 'remove_silence';
      thresholdDb?: number;
      minimumSilenceMs?: number;
      paddingMs?: number;
      format?: 'mp4' | 'webm';
      quality?: VideoExportQuality;
      outputPath?: string;
    }
  | {
      action: 'capture_frame';
      timeSec: number;
      outputPath?: string;
    }
  | {
      action: 'promote_to_project';
      title?: string;
      botId?: string;
      sessionId?: string;
    };

export interface VideoQuickEditRequest {
  source: VideoMediaSourceRef;
  edit: VideoQuickEditAction;
}

export interface VideoQuickEditResult {
  action: VideoQuickEditAction['action'];
  outputPath?: string;
  attachmentId?: string;
  posterDataUrl?: string;
  project?: VideoProjectDetail;
  /** promote_to_project: the video is an export of this existing project, which was opened instead of a new one. */
  fromExport?: boolean;
  job?: VideoExportJob;
  removedSec?: number;
}

export interface VideoProjectFrameInput {
  projectId: string;
  timestampsUs: number[];
  maxWidth?: number;
}

export interface VideoProjectFrameResult {
  projectId: string;
  revision: string;
  frames: VideoFilmstripFrame[];
}

export interface VideoEngineState {
  ready: boolean;
  runtimeOrigin?: string;
  supportedExportFormats: VideoExportFormat[];
  codecs: {
    h264: boolean;
    vp9: boolean;
    av1: boolean;
    hevc: boolean;
    aac: boolean;
    opus: boolean;
  };
  activeExports: VideoExportJob[];
  projectCount: number;
}

export interface VideoAssetFilmstripInput {
  projectId: string;
  assetId: string;
  /** Source time range to cover; defaults to the whole asset. */
  startUs?: number;
  endUs?: number;
  count: number;
  /** Thumbnail height in pixels, default 48. */
  height?: number;
}

export interface VideoAssetWaveformInput {
  projectId: string;
  assetId: string;
  /** Peaks per second of source, default 50; the result is capped at 20,000 points. */
  pointsPerSecond?: number;
}

export interface VideoAssetWaveform {
  assetId: string;
  durationUs: number;
  pointsPerSecond: number;
  /** Peak amplitude 0..1 per point. */
  peaks: number[];
}
