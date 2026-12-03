// One clip on the timeline: its thumbnails or waveform (only the part in view is drawn), its name and badges, the
// ramps of its fades and animations, its keyframes when selected, and the grips that trim it. Placed by CSS from
// --s and --d (seconds) and the grid's --vs-pps, so zooming and dragging never re-render it.
import { memo, useMemo, type CSSProperties } from 'react';
import type { VideoAssetInfo, VideoClipSummary } from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { Glyph } from './glyphs';
import { keyframeTimes } from './keyframes';
import { filmstripCount, frameNear, useFilmstrip, useWaveform, wavePeaks } from './media-cache';
import { cssImage } from './studio-context';
import { formatSeconds } from './timecode';

/** A clip's place while a drag that moved it is being saved. */
export interface ClipOverride {
  readonly startUs?: number;
  readonly durationUs?: number;
  readonly sourceStartUs?: number;
}

export interface VisibleWindow {
  readonly fromUs: number;
  readonly toUs: number;
}

const BAR_PX = 3;

export const TimelineClip = memo(function TimelineClip({
  clip,
  label,
  asset,
  projectId,
  pps,
  rowHeight,
  selected,
  locked,
  showKeyframes,
  window: view,
  override,
  dropTarget,
}: {
  clip: VideoClipSummary;
  label: string;
  asset: VideoAssetInfo | undefined;
  projectId: string;
  pps: number;
  rowHeight: number;
  selected: boolean;
  locked: boolean;
  showKeyframes: boolean;
  window: VisibleWindow;
  override: ClipOverride | undefined;
  dropTarget: boolean;
}) {
  const { t } = useI18n();
  const startUs = override?.startUs ?? clip.startUs,
    durationUs = override?.durationUs ?? clip.durationUs,
    sourceStartUs = override?.sourceStartUs ?? clip.sourceStartUs ?? 0,
    rate = Math.abs(clip.rate || 1);
  const widthPx = (durationUs / 1_000_000) * pps;
  // The part of the clip in view, in pixels from its left edge.
  const visFrom = Math.max(0, ((view.fromUs - startUs) / 1_000_000) * pps),
    visTo = Math.min(widthPx, ((view.toUs - startUs) / 1_000_000) * pps);
  const visual = clip.kind === 'video' || clip.kind === 'image';
  const sound = clip.kind === 'audio';
  const layer = clip.layer;
  const layerFill = layer
    ? layer.layer === 'gradient'
      ? `linear-gradient(${layer.angleDeg ?? 90}deg, ${(layer.colors?.length ? layer.colors : ['#444', '#888']).join(', ')})`
      : layer.layer === 'adjustment'
        ? undefined
        : layer.color
    : undefined;
  const effectCount = clip.effects?.filter((effect) => effect.enabled !== false).length ?? 0;
  const keyframes = useMemo(() => (showKeyframes ? keyframeTimes(clip) : []), [clip, showKeyframes]);

  return (
    <>
      {visual && asset && visTo > visFrom && (
        <Filmstrip
          projectId={projectId}
          asset={asset}
          still={clip.kind === 'image'}
          sourceStartUs={sourceStartUs}
          durationUs={durationUs}
          rate={rate}
          reverse={Boolean(clip.reverse)}
          pps={pps}
          height={rowHeight}
          from={visFrom}
          to={visTo}
        />
      )}
      {sound && asset && visTo > visFrom && (
        <Waveform
          projectId={projectId}
          asset={asset}
          sourceStartUs={sourceStartUs}
          rate={rate}
          pps={pps}
          from={visFrom}
          to={visTo}
          gainDb={clip.gainDb ?? 0}
          muted={!clip.enabled}
        />
      )}
      {layerFill && <span className="vs-clip-fill" style={{ background: layerFill }} />}
      {sound && (clip.fadeInUs || clip.fadeOutUs) ? (
        <>
          {clip.fadeInUs ? (
            <span className="vs-clip-fade is-in" style={{ width: (clip.fadeInUs / 1_000_000) * pps }} />
          ) : null}
          {clip.fadeOutUs ? (
            <span className="vs-clip-fade is-out" style={{ width: (clip.fadeOutUs / 1_000_000) * pps }} />
          ) : null}
        </>
      ) : null}
      {clip.animation?.in && (
        <span className="vs-clip-anim is-in" style={{ width: (clip.animation.in.durationUs / 1_000_000) * pps }} />
      )}
      {clip.animation?.out && (
        <span className="vs-clip-anim is-out" style={{ width: (clip.animation.out.durationUs / 1_000_000) * pps }} />
      )}
      <span
        className={`vs-clip-label${visual || sound || layerFill ? ' is-tag' : ''}${visual && asset ? ' is-dark' : ''}`}
      >
        {(clip.kind === 'text' || clip.kind === 'caption') && widthPx > 40 && <Glyph name="text" size={11} />}
        <span className="vs-clip-name">{label}</span>
        {widthPx > 150 && <em>{t('{sec} 秒', { sec: formatSeconds(durationUs) })}</em>}
      </span>
      {widthPx > 60 && (
        <span className="vs-clip-badges" aria-hidden="true">
          {clip.speedRamp?.length ? (
            <b title={t('曲线变速')}>
              <Glyph name="speed" size={11} />
            </b>
          ) : rate !== 1 ? (
            <b>{`${Number(rate.toFixed(2))}×`}</b>
          ) : null}
          {clip.reverse && (
            <b title={t('倒放')}>
              <Glyph name="reverse" size={11} />
            </b>
          )}
          {effectCount > 0 && <b title={t('{count} 个效果', { count: effectCount })}>fx</b>}
          {clip.linkedClipIds?.length ? (
            <b className="is-link" title={t('画面和声音已链接')}>
              <Glyph name="link" size={10} />
            </b>
          ) : null}
          {clip.animation?.loop && (
            <b title={t('循环动画')}>
              <Glyph name="loop" size={11} />
            </b>
          )}
          {clip.mask && (
            <b title={t('遮罩')}>
              <Icon name="layers" size={11} />
            </b>
          )}
        </span>
      )}
      {keyframes.length > 0 && (
        <span className="vs-clip-keys" aria-hidden="true">
          {keyframes.map((time) => (
            <i key={time} style={{ left: (time / 1_000_000) * pps }} />
          ))}
        </span>
      )}
      {dropTarget && <span className="vs-clip-drop" aria-hidden="true" />}
      {!locked && (
        <>
          <span className="vs-clip-grip is-left" data-grip="start" />
          <span className="vs-clip-grip is-right" data-grip="end" />
        </>
      )}
      {selected && <span className="vs-clip-ring" aria-hidden="true" />}
    </>
  );
});

/** Thumbnails along the clip: real frames once fetched, the asset's poster until then. */
function Filmstrip({
  projectId,
  asset,
  still,
  sourceStartUs,
  durationUs,
  rate,
  reverse,
  pps,
  height,
  from,
  to,
}: {
  projectId: string;
  asset: VideoAssetInfo;
  still: boolean;
  sourceStartUs: number;
  durationUs: number;
  rate: number;
  reverse: boolean;
  pps: number;
  height: number;
  from: number;
  to: number;
}) {
  const aspect = asset.width && asset.height ? asset.width / asset.height : 16 / 9;
  const tileW = Math.max(20, Math.round(height * aspect));
  const assetUs = asset.durationUs || durationUs;
  const count = filmstripCount(assetUs / rate, pps, tileW);
  const frames = useFilmstrip(projectId, asset.id, count, 72, !still && height >= 30);
  const poster = asset.posterDataUrl;
  if (!frames?.length) {
    if (!poster) return null;
    return (
      <span
        className="vs-clip-film"
        style={{ '--vs-poster': cssImage(poster), backgroundSize: `${tileW}px 100%` } as CSSProperties}
      />
    );
  }
  const first = Math.floor(from / tileW),
    last = Math.min(first + 160, Math.ceil(to / tileW));
  const tiles = [];
  for (let index = first; index < last; index++) {
    const offsetUs = (((index + 0.5) * tileW) / pps) * 1_000_000 * rate;
    const sourceUs = reverse ? sourceStartUs + durationUs * rate - offsetUs : sourceStartUs + offsetUs;
    const frame = frameNear(frames, sourceUs);
    if (!frame) continue;
    tiles.push(
      <span
        key={index}
        className="vs-clip-tile"
        style={{ left: index * tileW, width: tileW, backgroundImage: cssImage(frame.dataUrl) }}
      />,
    );
  }
  return <span className="vs-clip-film is-tiles">{tiles}</span>;
}

/** The clip's part of its asset's waveform, as bars of a fixed width, only where it is in view. */
function Waveform({
  projectId,
  asset,
  sourceStartUs,
  rate,
  pps,
  from,
  to,
  gainDb,
  muted,
}: {
  projectId: string;
  asset: VideoAssetInfo;
  sourceStartUs: number;
  rate: number;
  pps: number;
  from: number;
  to: number;
  gainDb: number;
  muted: boolean;
}) {
  const precise = useWaveform(projectId, asset.id, asset.hasAudio !== false);
  const coarse = asset.waveform;
  const peaks = precise?.peaks ?? coarse;
  const perSecond =
    precise?.pointsPerSecond ??
    (coarse?.length && asset.durationUs ? coarse.length / (asset.durationUs / 1_000_000) : 0);
  const shape = useMemo(() => {
    if (!peaks?.length || !perSecond) return undefined;
    const start = Math.floor(from / BAR_PX) * BAR_PX;
    const columns = Math.max(1, Math.min(3000, Math.ceil((to - start) / BAR_PX)));
    const fromUs = sourceStartUs + (start / pps) * 1_000_000 * rate,
      toUs = fromUs + ((columns * BAR_PX) / pps) * 1_000_000 * rate;
    const gain = Math.min(4, 10 ** (gainDb / 20));
    const values = wavePeaks(peaks, perSecond, fromUs, toUs, columns);
    let d = '';
    values.forEach((value, index) => {
      const half = Math.max(1.5, Math.min(1, value * gain) * 48);
      d += `M${index * BAR_PX} ${50 - half}h2v${half * 2}h-2Z`;
    });
    return { d, start, width: columns * BAR_PX };
  }, [peaks, perSecond, from, to, sourceStartUs, pps, rate, gainDb]);
  if (!shape) return null;
  return (
    <svg
      className={`vs-clip-wave${muted ? ' is-muted' : ''}`}
      style={{ left: shape.start, width: shape.width }}
      viewBox={`0 0 ${shape.width} 100`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={shape.d} />
    </svg>
  );
}
