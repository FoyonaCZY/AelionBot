// The project as the studio's panels read it: the detail plus lookups built once per revision.
import { useMemo } from 'react';
import type {
  VideoAssetInfo,
  VideoClipSummary,
  VideoProjectDetail,
  VideoTrackSummary,
} from '../../../shared/types/video-studio-types';
import { clipIndex } from './selection';
import { frameRate } from './timecode';

export interface StudioProjectView {
  readonly project: VideoProjectDetail;
  readonly assets: ReadonlyMap<string, VideoAssetInfo>;
  readonly clips: ReadonlyMap<string, { clip: VideoClipSummary; track: VideoTrackSummary }>;
  readonly fps: number;
}

export function useProjectView(project: VideoProjectDetail): StudioProjectView {
  return useMemo(
    () => ({
      project,
      assets: new Map(project.assets.map((asset) => [asset.id, asset])),
      clips: clipIndex(project),
      fps: frameRate(project.fps),
    }),
    [project],
  );
}

const STANDARD_TRACK_LABELS: Readonly<Record<string, string>> = {
  'Main Video': '主视频',
  Overlay: '叠加',
  Captions: '字幕',
  Voiceover: '配音',
  'Background Music': '背景音乐',
};

export function trackDisplayName(track: VideoTrackSummary, t: (key: string) => string): string {
  const raw = track.name.trim();
  if (raw) {
    const mapped = STANDARD_TRACK_LABELS[raw];
    return mapped ? t(mapped) : raw;
  }
  if (track.kind === 'caption') return t('字幕');
  if (track.kind === 'audio') return t('音轨');
  return track.role === 'storyline' ? t('主视频') : t('叠加');
}

export function clipDisplayLabel(
  clip: VideoClipSummary,
  assets: ReadonlyMap<string, VideoAssetInfo>,
  t: (key: string) => string,
): string {
  if (clip.name?.trim()) return clip.name.trim();
  if (clip.text?.trim()) return clip.text.trim();
  if (clip.assetId) {
    const asset = assets.get(clip.assetId);
    if (asset?.name) return asset.name;
  }
  if (clip.layer) {
    const names: Record<string, string> = {
      solid: '纯色',
      gradient: '渐变',
      rectangle: '矩形',
      ellipse: '椭圆',
      adjustment: '调整图层',
    };
    return t(names[clip.layer.layer] ?? '图层');
  }
  if (clip.kind === 'caption') return t('字幕');
  if (clip.kind === 'text') return t('文字');
  if (clip.kind === 'audio') return t('音频');
  if (clip.kind === 'image') return t('图片');
  if (clip.kind === 'adjustment') return t('调整图层');
  return t('视频片段');
}

/** A track's hue family in the timeline. */
export function trackHue(track: VideoTrackSummary): 'visual' | 'overlay' | 'caption' | 'audio' {
  if (track.kind === 'audio' || track.kind === 'caption') return track.kind;
  return track.role === 'storyline' ? 'visual' : 'overlay';
}

/** A data or blob URL as a CSS image value. */
export const cssImage = (url: string) => `url("${url.replace(/["\\\n\r]/g, (char) => encodeURIComponent(char))}")`;
