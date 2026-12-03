// The resources panel on the left: the project's media (import, drop files from the Finder), text styles, layers,
// effects, transitions and animations. Everything can be dragged onto the timeline — media and text onto a track,
// effects and animations onto a clip, transitions onto a cut — or clicked to apply to the selection / playhead.
import { memo, useMemo, useState, type CSSProperties } from 'react';
import type {
  VideoAnimationPreset,
  VideoAssetInfo,
  VideoEditOperation,
  VideoLayerKind,
  VideoLoopAnimationPreset,
} from '../../../shared/types/video-studio-types';
import {
  VIDEO_ANIMATIONS,
  VIDEO_EFFECT_CATEGORIES,
  VIDEO_EFFECTS,
  VIDEO_LAYERS,
  VIDEO_LOOP_ANIMATIONS,
  VIDEO_TRANSITION_CATEGORIES,
  VIDEO_TRANSITIONS,
} from '../../../shared/video/video-effects-catalog';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { EmptyNote } from './fields';
import { Glyph, type StudioGlyphName } from './glyphs';
import { EFFECT_LOOKS } from './inspector/EffectsTab';
import { beginResourceDrag, carriesFiles, endResourceDrag, TEXT_PRESETS, type StudioDragPayload } from './presets';
import { cssImage } from './css-image';
import type { StudioProjectView } from './studio-context';
import { formatTimecode } from './timecode';

export type ResourceTab = 'media' | 'text' | 'layers' | 'effects' | 'transitions' | 'animations';

const TABS: ReadonlyArray<{ id: ResourceTab; label: string; glyph: StudioGlyphName | 'film' }> = [
  { id: 'media', label: '素材', glyph: 'film' },
  { id: 'text', label: '文字', glyph: 'text' },
  { id: 'layers', label: '图层', glyph: 'shape' },
  { id: 'effects', label: '效果', glyph: 'fx' },
  { id: 'transitions', label: '转场', glyph: 'blend' },
  { id: 'animations', label: '动画', glyph: 'wand' },
];

export interface ResourceActions {
  /** Adds a resource at the playhead, or applies it to what is selected. */
  apply: (payload: StudioDragPayload) => void;
  importMedia: () => void;
  importFiles: (files: File[]) => void;
  renameAsset: (asset: VideoAssetInfo, name: string) => void;
  removeAsset: (asset: VideoAssetInfo) => void;
  autoCaptions: () => void;
}

export const ResourcesPanel = memo(function ResourcesPanel({
  view,
  tab,
  onTab,
  actions,
  importing,
  busy,
  captionsBusy,
  samplePoster,
}: {
  view: StudioProjectView;
  tab: ResourceTab;
  onTab: (tab: ResourceTab) => void;
  actions: ResourceActions;
  importing: number;
  busy: boolean;
  captionsBusy: boolean;
  /** A picture to preview effects on: the selected clip's, or the first one in the project. */
  samplePoster: string | undefined;
}) {
  const { t } = useI18n();
  const [dropping, setDropping] = useState(false);
  return (
    <aside
      className="vs-resources"
      aria-label={t('素材与效果')}
      data-dropping={dropping || undefined}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false);
      }}
      onDrop={(event) => {
        setDropping(false);
        if (!carriesFiles(event)) return;
        event.preventDefault();
        actions.importFiles([...event.dataTransfer.files]);
      }}
    >
      <nav className="vs-res-tabs" role="tablist" aria-label={t('素材与效果')}>
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            title={t(item.label)}
            onClick={() => onTab(item.id)}
          >
            {item.glyph === 'film' ? <Icon name="film" size={16} /> : <Glyph name={item.glyph} size={16} />}
            <span>{t(item.label)}</span>
          </button>
        ))}
      </nav>
      <div className="vs-res-body" key={tab}>
        {tab === 'media' && <MediaBin view={view} actions={actions} importing={importing} busy={busy} />}
        {tab === 'text' && <TextBin actions={actions} busy={busy} captionsBusy={captionsBusy} />}
        {tab === 'layers' && <LayerBin actions={actions} busy={busy} />}
        {tab === 'effects' && <EffectBin actions={actions} busy={busy} samplePoster={samplePoster} />}
        {tab === 'transitions' && <TransitionBin actions={actions} busy={busy} />}
        {tab === 'animations' && <AnimationBin actions={actions} busy={busy} />}
      </div>
      {dropping && (
        <div className="vs-res-drop" aria-hidden="true">
          <Icon name="download" size={22} />
          <span>{t('松开以导入')}</span>
        </div>
      )}
    </aside>
  );
});

/** A tile that can be dragged out or clicked. */
function Tile({
  payload,
  actions,
  busy,
  title,
  children,
  className,
}: {
  payload: StudioDragPayload;
  actions: ResourceActions;
  busy: boolean;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`vs-tile${className ? ` ${className}` : ''}`}
      draggable={!busy}
      title={title}
      disabled={busy}
      onDragStart={(event) => beginResourceDrag(event, payload)}
      onDragEnd={endResourceDrag}
      onClick={() => actions.apply(payload)}
    >
      {children}
    </button>
  );
}

function MediaBin({
  view,
  actions,
  importing,
  busy,
}: {
  view: StudioProjectView;
  actions: ResourceActions;
  importing: number;
  busy: boolean;
}) {
  const { t } = useI18n();
  const used = useMemo(() => {
    const ids = new Set<string>();
    for (const track of view.project.tracks) for (const clip of track.clips) if (clip.assetId) ids.add(clip.assetId);
    return ids;
  }, [view.project.tracks]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const assets = view.project.assets.filter((asset) => asset.kind !== 'font');
  return (
    <>
      <div className="vs-res-actions">
        <button
          type="button"
          className="vc-btn is-sm is-ink"
          disabled={busy || importing > 0}
          onClick={actions.importMedia}
        >
          {importing > 0 ? <i className="vc-spinner" aria-hidden="true" /> : <Icon name="plus" size={14} />}
          {importing > 0 ? t('正在导入 {count} 个文件…', { count: importing }) : t('导入素材')}
        </button>
      </div>
      {assets.length === 0 ? (
        <EmptyNote icon={<Icon name="folder" size={18} />}>{t('导入视频、音频或图片，或把文件拖到这里')}</EmptyNote>
      ) : (
        <div className="vs-media-grid">
          {assets.map((asset) => (
            <div key={asset.id} className="vs-media" data-kind={asset.kind}>
              <button
                type="button"
                className="vs-media-thumb"
                draggable={!busy}
                title={t('拖到时间轴，或点击加到播放头位置')}
                disabled={busy}
                style={
                  asset.posterDataUrl ? ({ '--vs-poster': cssImage(asset.posterDataUrl) } as CSSProperties) : undefined
                }
                onDragStart={(event) => beginResourceDrag(event, { kind: 'asset', assetId: asset.id })}
                onDragEnd={endResourceDrag}
                onClick={() => actions.apply({ kind: 'asset', assetId: asset.id })}
              >
                {!asset.posterDataUrl && (
                  <Icon
                    name={asset.kind === 'audio' ? 'waveform' : asset.kind === 'image' ? 'canvas' : 'film'}
                    size={20}
                  />
                )}
                {asset.durationUs && asset.kind !== 'image' ? (
                  <em>{formatTimecode(asset.durationUs, asset.fps || 30).slice(3, 8)}</em>
                ) : null}
                {used.has(asset.id) && <i className="vs-media-used" title={t('已在时间轴上')} />}
                <span className="vs-media-add" aria-hidden="true">
                  <Icon name="plus" size={14} />
                </span>
              </button>
              {renaming === asset.id ? (
                <input
                  className="vs-media-rename"
                  autoFocus
                  defaultValue={asset.name}
                  aria-label={t('素材名称')}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={(event) => {
                    setRenaming(null);
                    const name = event.currentTarget.value.trim();
                    if (name && name !== asset.name) actions.renameAsset(asset, name);
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') {
                      event.currentTarget.value = asset.name;
                      event.currentTarget.blur();
                    }
                  }}
                />
              ) : (
                <span className="vs-media-name" title={asset.name} onDoubleClick={() => setRenaming(asset.id)}>
                  {asset.name}
                </span>
              )}
              {!used.has(asset.id) && (
                <button
                  type="button"
                  className="vs-media-remove"
                  aria-label={t('从项目中移除')}
                  title={t('从项目中移除')}
                  disabled={busy}
                  onClick={() => actions.removeAsset(asset)}
                >
                  <Icon name="close" size={11} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function TextBin({ actions, busy, captionsBusy }: { actions: ResourceActions; busy: boolean; captionsBusy: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <div className="vs-res-section">
        <h4>{t('文字样式')}</h4>
        <div className="vs-tile-grid is-text">
          {TEXT_PRESETS.map((preset) => (
            <Tile
              key={preset.id}
              payload={{ kind: 'text', presetId: preset.id }}
              actions={actions}
              busy={busy}
              title={t('拖到时间轴，或点击加到播放头位置')}
              className="is-text"
            >
              <span className="vs-text-sample" data-preset={preset.id}>
                {t(preset.sample)}
              </span>
              <span className="vs-tile-label">{t(preset.label)}</span>
            </Tile>
          ))}
        </div>
      </div>
      <div className="vs-res-section">
        <h4>{t('自动字幕')}</h4>
        <p className="vs-res-note">
          {t('识别选中片段（或配音轨）里的语音，按停顿和标点生成字幕。需要先在设置中配置语音识别。')}
        </p>
        <button
          type="button"
          className="vc-btn is-sm"
          disabled={busy || captionsBusy}
          aria-busy={captionsBusy || undefined}
          onClick={actions.autoCaptions}
        >
          {captionsBusy ? <i className="vc-spinner" aria-hidden="true" /> : <Icon name="captions" size={14} />}
          {captionsBusy ? t('正在识别语音…') : t('生成字幕')}
        </button>
      </div>
    </>
  );
}

const LAYER_GLYPHS: Record<VideoLayerKind, string> = {
  solid: 'linear-gradient(#1f2a44, #1f2a44)',
  gradient: 'linear-gradient(135deg, #4f6df5, #c86dd7)',
  rectangle: 'linear-gradient(#fff, #fff) center / 46% 52% no-repeat, linear-gradient(135deg, #2a2f3a, #46506a)',
  ellipse: 'radial-gradient(circle at center, #fff 0 30%, transparent 31%), linear-gradient(135deg, #2a2f3a, #46506a)',
  adjustment: 'repeating-conic-gradient(rgba(127,127,127,0.25) 0 25%, transparent 0 50%) 0 0 / 12px 12px',
};

function LayerBin({ actions, busy }: { actions: ResourceActions; busy: boolean }) {
  const { t } = useI18n();
  return (
    <div className="vs-res-section">
      <h4>{t('图层')}</h4>
      <div className="vs-tile-grid">
        {VIDEO_LAYERS.map((layer) => (
          <Tile
            key={layer.id}
            payload={{ kind: 'layer', layer: layer.id }}
            actions={actions}
            busy={busy}
            title={t('拖到时间轴，或点击加到播放头位置')}
          >
            <span className="vs-tile-swatch is-layer" style={{ background: LAYER_GLYPHS[layer.id] }} />
            <span className="vs-tile-label">{t(layer.label)}</span>
          </Tile>
        ))}
      </div>
      <p className="vs-res-note">{t('调整图层上的效果作用于它下方的所有画面。')}</p>
    </div>
  );
}

function EffectBin({
  actions,
  busy,
  samplePoster,
}: {
  actions: ResourceActions;
  busy: boolean;
  samplePoster: string | undefined;
}) {
  const { t } = useI18n();
  const sample = samplePoster ? cssImage(samplePoster) : undefined;
  return (
    <>
      {VIDEO_EFFECT_CATEGORIES.map((category) => (
        <div key={category.id} className="vs-res-section">
          <h4>{t(category.label)}</h4>
          <div className="vs-tile-grid">
            {VIDEO_EFFECTS.filter((effect) => effect.category === category.id).map((effect) => (
              <Tile
                key={effect.id}
                payload={{ kind: 'effect', preset: effect.id }}
                actions={actions}
                busy={busy}
                title={t('拖到片段上，或选中片段后点击')}
              >
                <span
                  className="vs-tile-swatch is-effect"
                  style={
                    {
                      '--fx': EFFECT_LOOKS[effect.id] ?? 'none',
                      ...(sample ? { '--vs-poster': sample } : {}),
                    } as CSSProperties
                  }
                >
                  <i />
                </span>
                <span className="vs-tile-label">{t(effect.label)}</span>
              </Tile>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

function TransitionBin({ actions, busy }: { actions: ResourceActions; busy: boolean }) {
  const { t } = useI18n();
  return (
    <>
      {VIDEO_TRANSITION_CATEGORIES.map((category) => (
        <div key={category.id} className="vs-res-section">
          <h4>{t(category.label)}</h4>
          <div className="vs-tile-grid">
            {VIDEO_TRANSITIONS.filter((item) => item.category === category.id).map((item) => (
              <Tile
                key={item.id}
                payload={{ kind: 'transition', preset: item.id }}
                actions={actions}
                busy={busy}
                title={t('拖到两个片段之间，或选中剪辑点后点击')}
              >
                <span className="vs-tile-swatch is-transition" data-transition={item.id}>
                  <i />
                  <b />
                </span>
                <span className="vs-tile-label">{t(item.label)}</span>
              </Tile>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

function AnimationBin({ actions, busy }: { actions: ResourceActions; busy: boolean }) {
  const { t } = useI18n();
  const group = (title: string, slot: 'in' | 'out' | 'loop', items: ReadonlyArray<{ id: string; label: string }>) => (
    <div className="vs-res-section">
      <h4>{title}</h4>
      <div className="vs-tile-grid">
        {items.map((item) => (
          <Tile
            key={item.id}
            payload={
              slot === 'loop'
                ? { kind: 'loop', preset: item.id as VideoLoopAnimationPreset }
                : { kind: 'animation', slot, preset: item.id as VideoAnimationPreset }
            }
            actions={actions}
            busy={busy}
            title={t('拖到片段上，或选中片段后点击')}
          >
            <span className="vs-tile-swatch is-anim" data-anim={item.id} data-slot={slot}>
              <i />
            </span>
            <span className="vs-tile-label">{t(item.label)}</span>
          </Tile>
        ))}
      </div>
    </div>
  );
  return (
    <>
      {group(t('入场'), 'in', VIDEO_ANIMATIONS)}
      {group(t('出场'), 'out', VIDEO_ANIMATIONS)}
      {group(t('循环'), 'loop', VIDEO_LOOP_ANIMATIONS)}
    </>
  );
}

/** The operations that apply an entrance, exit or loop animation to the clips that have a picture. */
export function applyResourceOperations(
  payload: StudioDragPayload,
  clipIds: readonly string[],
  view: StudioProjectView,
): VideoEditOperation[] {
  const clips = clipIds
    .map((id) => view.clips.get(id)?.clip)
    .filter((clip): clip is NonNullable<typeof clip> => Boolean(clip));
  if (payload.kind === 'animation') {
    const spec = VIDEO_ANIMATIONS.find((item) => item.id === payload.preset);
    return clips
      .filter((clip) => clip.kind !== 'audio')
      .map((clip) => ({
        op: 'set_animation',
        clipId: clip.id,
        [payload.slot]: {
          preset: payload.preset,
          durationUs: Math.min(spec?.defaultDurationUs ?? 500_000, clip.durationUs / 2),
        },
      }));
  }
  if (payload.kind === 'loop') {
    const spec = VIDEO_LOOP_ANIMATIONS.find((item) => item.id === payload.preset);
    return clips
      .filter((clip) => clip.kind !== 'audio')
      .map((clip) => ({
        op: 'set_animation',
        clipId: clip.id,
        loop: { preset: payload.preset, periodUs: spec?.defaultPeriodUs ?? 2_000_000 },
      }));
  }
  return [];
}
