// Bot creative tools for AelionSDK Video Studio project creation, timeline editing, visual frame self-check, and export.
import {
  VIDEO_ANIMATIONS,
  VIDEO_EFFECTS,
  VIDEO_LAYERS,
  VIDEO_LOOP_ANIMATIONS,
  VIDEO_TRANSITIONS,
} from '../../../../../shared/video/video-effects-catalog';
import type { ToolDefinition } from '../../../model/model';
import { string, tool } from './shared';

const TRANSITION_ENUM = VIDEO_TRANSITIONS.map((transition) => transition.id);
const EFFECT_ENUM = VIDEO_EFFECTS.map((effect) => effect.id);

/** Parameters of the effects that have more than a strength, e.g. `vignette(amount,size,softness)`. */
const EFFECT_PARAMS = VIDEO_EFFECTS.flatMap((effect) => {
  const params = effect.params.filter((param) => !param.hidden).map((param) => param.id);
  return params.length === 1 && (params[0] === 'value' || params[0] === 'intensity')
    ? []
    : [`${effect.id}(${params.join(',')})`];
}).join(' ');

const integer = (minimum: number) => ({ type: 'integer', minimum });
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });

const VEC2_SCHEMA = {
  type: 'object',
  properties: { x: { type: 'number' }, y: { type: 'number' } },
  required: ['x', 'y'],
  additionalProperties: false,
};

const CROP_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(
    ['left', 'top', 'right', 'bottom'].map((side) => [side, { type: 'number', minimum: 0, maximum: 1 }]),
  ),
  additionalProperties: false,
};

const CLIP_STYLE_SCHEMA = {
  type: 'object',
  description: "A clip's picture: position in canvas px, anchor 0–1, scale, rotation, opacity, crop 0–1",
  properties: {
    fit: { type: 'string', enum: ['contain', 'cover', 'fill', 'none'] },
    opacity: { type: 'number', minimum: 0, maximum: 1 },
    positionPx: VEC2_SCHEMA,
    anchor: VEC2_SCHEMA,
    scale: VEC2_SCHEMA,
    rotationDeg: { type: 'number' },
    crop: CROP_SCHEMA,
    blendMode: {
      type: 'string',
      enum: [
        'normal',
        'multiply',
        'screen',
        'overlay',
        'darken',
        'lighten',
        'color-dodge',
        'color-burn',
        'hard-light',
        'soft-light',
        'difference',
        'exclusion',
      ],
    },
  },
  additionalProperties: false,
};

const TEXT_STYLE_SCHEMA = {
  type: 'object',
  description: 'Text style; colours are #RRGGBB',
  properties: {
    fontFamily: string,
    fontSizePx: { type: 'number', minimum: 1 },
    fontWeight: { type: 'number', minimum: 100, maximum: 900 },
    fontStyle: { type: 'string', enum: ['normal', 'italic'] },
    fill: string,
    stroke: string,
    strokeWidthPx: { type: 'number', minimum: 0 },
    align: { type: 'string', enum: ['start', 'center', 'end'] },
    backgroundFill: string,
    backgroundOpacity: { type: 'number', minimum: 0, maximum: 1 },
    backgroundPaddingPx: { type: 'number', minimum: 0 },
    backgroundRadiusPx: { type: 'number', minimum: 0 },
    lineHeightPx: { type: 'number', minimum: 1 },
    letterSpacingPx: { type: 'number' },
  },
  additionalProperties: false,
};

const BOX_SCHEMA = {
  type: 'object',
  description: 'Canvas px',
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    width: { type: 'number', minimum: 1 },
    height: { type: 'number', minimum: 1 },
  },
  additionalProperties: false,
};

const EDGE_ANIMATION_SCHEMA = nullable({
  type: 'object',
  properties: {
    preset: { type: 'string', enum: VIDEO_ANIMATIONS.map((animation) => animation.id) },
    durationUs: integer(1),
  },
  required: ['preset'],
  additionalProperties: false,
});

const OPERATIONS = [
  'add_clip',
  'move_clip',
  'trim_clip',
  'split_clip',
  'delete_clip',
  'duplicate_clip',
  'replace_asset',
  'slip_clip',
  'roll_edit',
  'slide_clip',
  'delete_range',
  'insert_gap',
  'set_speed',
  'freeze_frame',
  'add_text',
  'update_text',
  'import_subtitles',
  'auto_captions',
  'set_transition',
  'set_effect',
  'reorder_effect',
  'set_keyframes',
  'set_animation',
  'add_layer',
  'update_layer',
  'set_mask',
  'set_clip_style',
  'link_clips',
  'unlink_clip',
  'add_track',
  'update_track',
  'remove_track',
  'add_marker',
  'update_marker',
  'remove_marker',
  'set_project',
  'rename_asset',
  'remove_asset',
  'remove_silence',
  'auto_duck',
  'normalize_loudness',
  'snap_to_beats',
  'set_track_audio',
  'undo',
  'redo',
];

const VIDEO_EDIT_DESCRIPTION = `Edit a Video Studio project; all operations apply as one undo step. Pass expectedRevision from the last result. Times are integer microseconds (1 s = 1000000) on the timeline; keyframe timeUs and ramp atUs count from the clip's start. A video's picture and sound are linked: moves, trims, splits, deletes, speed, slip and freeze apply to both (unlink_clip to edit one alone; add_clip sound:false places a video without its sound). style = text style; clipStyle = a clip's picture. The result lists only changed clips; video_project_inspect shows everything.
Ops: add_clip (mode insert|overwrite), move_clip, trim_clip, split_clip, delete_clip, duplicate_clip, replace_asset, slip_clip (deltaUs>0 shows later media), roll_edit (edge, deltaUs moves the cut), slide_clip (deltaUs moves the clip between its neighbours), delete_range (ripple closes the gap), insert_gap, set_speed (rate 0.05–16, reverse, ramp [{atUs,rate}] or null, preservePitch, keepDuration), freeze_frame (atUs, durationUs), add_text, update_text, import_subtitles (content, or path of an SRT/VTT file), auto_captions (recognizes a clip's or track's speech into captions), set_transition (preset null removes), set_effect (effectId picks one; remove), reorder_effect, set_keyframes (property; effect needs effectId+param; [] removes), set_animation (in/out/loop, null removes), add_layer/update_layer, set_mask (sourceClipId null removes), set_clip_style (clipStyle, gainDb, pan, fades, enabled, name), link_clips, unlink_clip, add_track/update_track/remove_track, add_marker/update_marker/remove_marker, set_project, rename_asset, remove_asset, remove_silence, auto_duck, normalize_loudness, snap_to_beats, undo, redo.
Effect params: ${EFFECT_PARAMS}; others take intensity 0–1.`;

export const VIDEO_STUDIO_TOOLS: ToolDefinition[] = [
  tool(
    'video_project_create',
    'Create a new AelionSDK Video Studio project with standard tracks (video-main, video-overlay, captions, audio-voice, audio-bgm). To edit an existing video, audio file, or image, pass its attachmentId or path: the canvas takes its size and frame rate, and its picture and sound are placed on the timeline. Also use it to assemble generated video clips, images, voiceovers, music, DesignWork HTML slides, titles, subtitles, transitions, and effects into an editable timeline. Returns projectId and initial revision.',
    {
      title: { type: 'string', description: 'Project title (up to 200 chars)' },
      attachmentId: { type: 'string', description: 'Start from this video, audio, or image attachment' },
      path: {
        type: 'string',
        description: 'Start from this video, audio, or image file: a host path or a VM /work/<botId>/... path',
      },
      aspect: {
        type: 'string',
        enum: ['16:9', '9:16', '1:1', '4:5', '4:3', 'custom'],
        description: 'Canvas aspect ratio preset (default 16:9, or the source when one is given)',
      },
      width: { type: 'integer', minimum: 16, maximum: 8192, description: 'Custom width in pixels' },
      height: { type: 'integer', minimum: 16, maximum: 8192, description: 'Custom height in pixels' },
      fps: { type: 'number', minimum: 1, maximum: 120, description: 'Frame rate (default 30)' },
      sampleRate: { type: 'integer', enum: [44100, 48000, 96000], description: 'Audio sample rate (default 48000)' },
      backgroundColor: { type: 'string', description: 'Canvas background hex color #RRGGBB (default #000000)' },
    },
    [],
  ),
  tool(
    'video_project_inspect',
    'Inspect a Video Studio project: tracks and clips (times in microseconds, picture style, sound, effects, keyframes, animation, layers, masks, links, transitions), markers, assets, revision and recent exports. Without projectId, lists your projects.',
    {
      projectId: { type: 'string', description: 'Video project ID; omit to list projects' },
      includeProjectJson: { type: 'boolean', description: 'Include full canonical AelionSDK v2.0 project JSON' },
    },
    [],
  ),
  tool(
    'video_asset_import',
    'Import a video, audio, image, or DesignWork HTML slide into a Video Studio project. Deduplicates by sha256 and automatically probes duration, dimensions, fps, audio, poster, and waveform. HTML slides are rendered to PNG at project resolution.',
    {
      projectId: { type: 'string', description: 'Target video project ID' },
      sourceKind: {
        type: 'string',
        enum: ['host', 'workspace', 'attachment', 'artifact', 'design'],
        description: 'Source type (inferred automatically from attachmentId or path when omitted)',
      },
      path: {
        type: 'string',
        description: 'Host file path, VM /work/<botId>/... relative path, or DesignWork HTML path',
      },
      attachmentId: {
        type: 'string',
        description: 'Attachment ID (e.g. from generate_video, generate_image, text_to_speech, or user upload)',
      },
      designSessionId: {
        type: 'string',
        description: 'Optional DesignWork session ID when importing a design HTML slide',
      },
      name: { type: 'string', description: 'Optional display name for the asset' },
      assetId: { type: 'string', description: 'Optional explicit asset entity ID (must start with a letter)' },
      analyze: { type: 'boolean', description: 'Probe media metadata and waveform on import (default true)' },
    },
    ['projectId'],
  ),
  tool(
    'video_edit',
    VIDEO_EDIT_DESCRIPTION,
    {
      projectId: { type: 'string', description: 'Video project ID' },
      expectedRevision: { type: 'string', description: 'Expected revision string for optimistic locking' },
      historyLabel: { type: 'string', description: 'Short human-readable label for the undo stack' },
      operations: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: OPERATIONS },
            clipId: string,
            rightClipId: string,
            newClipId: string,
            trackId: string,
            trackIds: { type: 'array', items: string },
            trackKind: { type: 'string', enum: ['visual', 'audio', 'caption'] },
            assetId: string,
            kind: {
              type: 'string',
              enum: ['video', 'audio', 'image', 'visual', 'caption'],
              description: 'add_clip: video|audio|image; add_track: visual|audio|caption',
            },
            mode: { type: 'string', enum: ['insert', 'overwrite'] },
            sound: { type: 'boolean', description: 'add_clip of a video: false places the picture without its sound' },
            path: {
              type: 'string',
              description: 'import_subtitles: an SRT or VTT file on the host, instead of content',
            },
            startUs: integer(0),
            endUs: integer(0),
            durationUs: integer(1),
            sourceStartUs: integer(0),
            atUs: integer(0),
            deltaUs: { type: 'integer' },
            edge: { type: 'string', enum: ['start', 'end'] },
            index: { type: 'integer', minimum: 0, description: 'Track or effect position (0 = bottom/first)' },
            name: string,
            ripple: { type: 'boolean' },
            keepDuration: { type: 'boolean' },
            rate: { type: 'number', minimum: 0.05, maximum: 16 },
            reverse: { type: 'boolean' },
            ramp: nullable({
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: { atUs: integer(0), rate: { type: 'number', minimum: 0, maximum: 16 } },
                required: ['atUs', 'rate'],
                additionalProperties: false,
              },
            }),
            preservePitch: { type: 'boolean' },
            gainDb: { type: 'number', minimum: -96, maximum: 36 },
            pan: { type: 'number', minimum: -1, maximum: 1 },
            fadeInUs: integer(0),
            fadeOutUs: integer(0),
            enabled: { type: 'boolean' },
            locked: { type: 'boolean' },
            muted: { type: 'boolean' },
            solo: { type: 'boolean' },
            role: { type: 'string', enum: ['text', 'caption'] },
            text: string,
            box: BOX_SCHEMA,
            style: TEXT_STYLE_SCHEMA,
            clipStyle: CLIP_STYLE_SCHEMA,
            format: { type: 'string', enum: ['srt', 'vtt', 'cues'] },
            content: string,
            cues: {
              type: 'array',
              items: {
                type: 'object',
                properties: { startUs: integer(0), endUs: integer(1), text: string },
                required: ['startUs', 'endUs', 'text'],
                additionalProperties: false,
              },
            },
            replaceExisting: { type: 'boolean' },
            maxCueUs: integer(500_000),
            maxChars: integer(4),
            fromClipId: string,
            toClipId: string,
            preset: nullable({ type: 'string', enum: [...new Set([...TRANSITION_ENUM, ...EFFECT_ENUM])] }),
            effectId: string,
            intensity: { type: 'number', minimum: 0, maximum: 4 },
            params: { type: 'object', additionalProperties: { type: 'number' } },
            remove: { type: 'boolean' },
            property: {
              type: 'string',
              enum: ['opacity', 'position', 'scale', 'rotation', 'anchor', 'crop', 'gain', 'pan', 'effect'],
            },
            param: string,
            keyframes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  timeUs: integer(0),
                  value: { anyOf: [{ type: 'number' }, VEC2_SCHEMA, CROP_SCHEMA] },
                  interpolation: { type: 'string', enum: ['linear', 'hold', 'ease-in', 'ease-out', 'ease-in-out'] },
                },
                required: ['timeUs', 'value'],
                additionalProperties: false,
              },
            },
            in: EDGE_ANIMATION_SCHEMA,
            out: EDGE_ANIMATION_SCHEMA,
            loop: nullable({
              type: 'object',
              properties: {
                preset: { type: 'string', enum: VIDEO_LOOP_ANIMATIONS.map((animation) => animation.id) },
                periodUs: integer(50_000),
                amount: { type: 'number', minimum: 0, maximum: 10 },
              },
              required: ['preset'],
              additionalProperties: false,
            }),
            layer: { type: 'string', enum: VIDEO_LAYERS.map((layer) => layer.id) },
            color: { type: 'string', description: '#RRGGBB' },
            colors: { type: 'array', minItems: 2, maxItems: 16, items: string },
            angleDeg: { type: 'number' },
            cornerRadiusPx: { type: 'number', minimum: 0 },
            strokeColor: string,
            strokeWidthPx: { type: 'number', minimum: 0 },
            sourceClipId: nullable(string),
            channel: { type: 'string', enum: ['alpha', 'luma'] },
            invert: { type: 'boolean' },
            featherPx: { type: 'number', minimum: 0 },
            clipIds: { type: 'array', items: string },
            markerId: string,
            timeUs: integer(0),
            label: string,
            note: string,
            title: string,
            aspect: { type: 'string', enum: ['16:9', '9:16', '1:1', '4:5', '4:3'] },
            width: { type: 'integer', minimum: 16, maximum: 8192 },
            height: { type: 'integer', minimum: 16, maximum: 8192 },
            fps: { type: 'number', minimum: 1, maximum: 120 },
            backgroundColor: string,
            thresholdDb: { type: 'number' },
            minimumSilenceUs: integer(0),
            paddingUs: integer(0),
            programTrackIds: { type: 'array', items: string },
            sidechainTrackIds: { type: 'array', items: string },
            reductionDb: { type: 'number' },
            attackUs: integer(0),
            releaseUs: integer(0),
            targetLufs: { type: 'number' },
            maximumGainDb: { type: 'number', minimum: 0 },
            ceilingDbtp: { type: 'number' },
            audioTrackId: string,
            audioClipId: string,
            maxOffsetUs: integer(1),
          },
          required: ['op'],
          additionalProperties: false,
        },
      },
    },
    ['projectId', 'operations'],
  ),
  tool(
    'video_preview_frame',
    'Render 1–9 real composited frames from a Video Studio project at given timestamps (in seconds) and return a labeled contact sheet image so you can visually verify layout, titles, captions, transitions, and color grading before exporting.',
    {
      projectId: { type: 'string', description: 'Video project ID' },
      timestampsSec: {
        type: 'array',
        minItems: 1,
        maxItems: 9,
        items: { type: 'number', minimum: 0 },
        description: 'Timestamps in seconds to render (defaults to 4 evenly spaced frames across the timeline)',
      },
      maxWidth: {
        type: 'integer',
        minimum: 160,
        maximum: 1280,
        description: 'Max width per frame in pixels (default 480)',
      },
    },
    ['projectId'],
  ),
  tool(
    'video_export',
    'Export a Video Studio project: mp4 (codec h264, hevc or av1), webm (vp9), wav, gif (<= 480 px, 12 fps), png/jpeg/webp stills at timeSec, or srt/vtt captions. Falls back to a codec the device encodes (job.negotiatedCodec says which). Optionally only part of the timeline.',
    {
      projectId: { type: 'string', description: 'Video project ID' },
      format: {
        type: 'string',
        enum: ['mp4', 'webm', 'wav', 'gif', 'png', 'jpeg', 'webp', 'srt', 'vtt'],
        description: 'Export format (default mp4)',
      },
      quality: {
        type: 'string',
        enum: ['draft', 'standard', 'high'],
        description: 'Quality preset (default standard)',
      },
      codec: { type: 'string', enum: ['h264', 'hevc', 'av1', 'vp9'] },
      videoBitrateKbps: {
        type: 'integer',
        minimum: 100,
        maximum: 500_000,
        description: "Overrides the quality preset's bitrate",
      },
      audioBitrateKbps: { type: 'integer', minimum: 32, maximum: 512 },
      rangeStartSec: { type: 'number', minimum: 0, description: 'Export from here (default the start)' },
      rangeEndSec: { type: 'number', minimum: 0, description: 'Export up to here (default the end)' },
      outputPath: { type: 'string', description: 'Optional destination file path on the host' },
      attachToChat: { type: 'boolean', description: 'Attach exported file to the current reply when <= 100 MB' },
      timeSec: { type: 'number', minimum: 0, description: 'Timestamp in seconds for a still (default 0)' },
      fps: { type: 'number', minimum: 1, maximum: 60, description: 'Optional FPS override' },
      width: { type: 'integer', minimum: 16, maximum: 4096, description: 'Width override; alone keeps the aspect' },
      height: { type: 'integer', minimum: 16, maximum: 4096, description: 'Height override; alone keeps the aspect' },
      wait: {
        type: 'boolean',
        description: 'Wait up to 15s for fast exports to finish before returning (default true)',
      },
    },
    ['projectId'],
  ),
  tool(
    'video_export_status',
    'Check a Video Studio export job (status, progress, elapsedSec and remainingSec in real seconds) or cancel it.',
    {
      jobId: { type: 'string', description: 'Export job ID returned by video_export' },
      cancel: { type: 'boolean', description: 'Set true to cancel the export job' },
      waitSec: {
        type: 'integer',
        minimum: 0,
        maximum: 120,
        description: 'Wait up to this many seconds for the job to finish before answering, instead of polling often',
      },
    },
    ['jobId'],
  ),
];
