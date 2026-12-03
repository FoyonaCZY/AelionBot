// The inspector on the right: what is selected decides what it shows — one clip in tabs (画面, 效果, 动画, 变速,
// 音频, 文字, 图层), several clips' shared actions, a marker, a transition, or the project.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type {
  VideoClipSummary,
  VideoEditOperation,
  VideoMarker,
  VideoTrackSummary,
} from '../../../../shared/types/video-studio-types';
import {
  VIDEO_ANIMATIONS,
  VIDEO_EFFECT_CATEGORIES,
  VIDEO_EFFECTS,
  VIDEO_TRANSITION_CATEGORIES,
  VIDEO_TRANSITIONS,
} from '../../../../shared/video/video-effects-catalog';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/Icon';
import { Select } from '../../../ui/Select';
import { deleteOperations } from '../edit-ops';
import { EmptyNote, NumberInput, PropRow, Section, SliderNumber, Switch } from '../fields';
import { Glyph } from '../glyphs';
import { oneClipPerGroup, linkedClips, type ClipSelection } from '../selection';
import { cssImage } from '../css-image';
import { clipDisplayLabel, type StudioProjectView } from '../studio-context';
import type { SelectedCut } from '../Timeline';
import { formatSeconds, formatTimecode, parseTimecode } from '../timecode';
import type { CoarseTime } from '../use-studio-player';
import type { ApplyEdit } from '../use-studio-project';
import { AudioTab } from './AudioTab';
import { addEffectOperation, EffectsTab } from './EffectsTab';
import type { ClipTabProps } from './keyframe-control';
import { LayerTab } from './LayerTab';
import { AnimationTab, SpeedTab } from './MotionTabs';
import { TextTab } from './TextTab';
import { VisualTab } from './VisualTab';

export type InspectorTab = 'visual' | 'effects' | 'animation' | 'speed' | 'audio' | 'text' | 'layer';

const TAB_LABELS: Record<InspectorTab, string> = {
  text: '文字',
  layer: '图层',
  visual: '画面',
  effects: '效果',
  animation: '动画',
  speed: '变速',
  audio: '音频',
};

const MARKER_COLORS = ['#e5484d', '#f5a524', '#f7ce46', '#30a46c', '#2f80ed', '#8e4ec6', '#e93d82', '#8b8d98'];

export interface InspectorProps {
  view: StudioProjectView;
  selection: ClipSelection;
  onSelection: (next: ClipSelection) => void;
  marker: VideoMarker | undefined;
  onMarker: (markerId: string | undefined) => void;
  cut: SelectedCut | undefined;
  onCut: (cut: SelectedCut | undefined) => void;
  /** The tab last chosen for each kind of clip (inspectorKind), so a text opens on 文字 and a video on 画面. */
  tab: Readonly<Record<string, InspectorTab>>;
  onTab: (kind: string, tab: InspectorTab) => void;
  applyEdit: ApplyEdit;
  busy: boolean;
  coarseTime: CoarseTime;
  seek: (timeUs: number) => void;
  onOpenSettings: () => void;
  onRemoveSilence: (clip: VideoClipSummary) => void;
  silenceBusy: boolean;
  onAutoCaptions: (target: { clipId: string } | { trackId: string }) => void;
  captionsBusy: boolean;
}

/** The sound clip of a clip: itself when it is sound, or the sound linked to a video. */
function soundFor(view: StudioProjectView, clip: VideoClipSummary): VideoClipSummary | undefined {
  if (clip.kind === 'audio') return clip;
  if (clip.kind !== 'video') return undefined;
  for (const id of linkedClips(view.project, clip.id)) {
    const other = view.clips.get(id);
    if (other && other.clip.kind === 'audio') return other.clip;
  }
  return undefined;
}

/** The kind of clip the inspector remembers a tab for. */
export const inspectorKind = (clip: VideoClipSummary) => (clip.layer ? 'layer' : clip.kind);

function tabsFor(clip: VideoClipSummary, sound: VideoClipSummary | undefined): InspectorTab[] {
  if (clip.layer?.layer === 'adjustment') return ['effects', 'layer'];
  if (clip.layer) return ['layer', 'visual', 'effects', 'animation'];
  switch (clip.kind) {
    case 'video':
      return sound ? ['visual', 'effects', 'animation', 'speed', 'audio'] : ['visual', 'effects', 'animation', 'speed'];
    case 'image':
      return ['visual', 'effects', 'animation'];
    case 'text':
    case 'caption':
      return ['text', 'visual', 'effects', 'animation'];
    case 'audio':
      return ['audio', 'speed'];
    default:
      return ['visual', 'effects'];
  }
}

export function Inspector(props: InspectorProps) {
  const { t } = useI18n();
  const { view, selection, marker, cut } = props;
  const clips = useMemo(
    () =>
      [...selection]
        .map((id) => view.clips.get(id))
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry)),
    [selection, view.clips],
  );
  // A video and its sound selected together are one clip to edit: the picture.
  const groups = useMemo(() => oneClipPerGroup(view.project, selection), [view.project, selection]);
  if (cut) return <TransitionInspector {...props} cut={cut} />;
  if (!clips.length && marker) return <MarkerInspector {...props} marker={marker} />;
  if (groups.length === 1) {
    const entry = view.clips.get(groups[0]!);
    if (entry) return <ClipInspector key={entry.clip.id} {...props} clip={entry.clip} track={entry.track} />;
  }
  if (clips.length > 1) return <MultiInspector {...props} clips={clips.map((entry) => entry.clip)} />;
  return (
    <div className="vs-inspector-body is-project">
      <ProjectSummary {...props} />
      <EmptyNote icon={<Icon name="sliders" size={18} />}>{t('选中时间轴上的片段，在这里调整它')}</EmptyNote>
    </div>
  );
}

function ClipInspector(props: InspectorProps & { clip: VideoClipSummary; track: VideoTrackSummary }) {
  const { t } = useI18n();
  const { view, clip, track, applyEdit, busy, tab, onTab } = props;
  const timeUs = useSyncExternalStore(props.coarseTime.subscribe, props.coarseTime.get);
  const sound = soundFor(view, clip);
  const tabs = tabsFor(clip, sound);
  const kind = inspectorKind(clip);
  const chosen = tab[kind];
  const active = chosen && tabs.includes(chosen) ? chosen : tabs[0]!;
  const asset = clip.assetId ? view.assets.get(clip.assetId) : undefined;
  const poster = (clip.kind === 'video' || clip.kind === 'image') && asset?.posterDataUrl;
  const inside = timeUs >= clip.startUs && timeUs <= clip.startUs + clip.durationUs;
  const itemUs = Math.max(0, Math.min(clip.durationUs, Math.round(timeUs - clip.startUs)));
  const tabProps: ClipTabProps = { clip, itemUs, inside, applyEdit, seek: props.seek, busy };
  const canvas = { width: view.project.width || 1920, height: view.project.height || 1080 };
  const label = clipDisplayLabel(clip, view.assets, t);
  const [naming, setNaming] = useState(false);
  return (
    <div className="vs-inspector-body" data-kind={clip.layer ? 'shape' : clip.kind}>
      <header className="vs-inspector-head">
        <span
          className="vs-thumb"
          style={poster ? ({ '--vs-poster': cssImage(poster) } as CSSProperties) : undefined}
          aria-hidden="true"
        >
          {!poster &&
            (clip.kind === 'text' ? (
              <Glyph name="text" size={16} />
            ) : (
              <Icon
                name={
                  clip.kind === 'audio'
                    ? 'waveform'
                    : clip.kind === 'caption'
                      ? 'captions'
                      : clip.kind === 'video'
                        ? 'film'
                        : 'layers'
                }
                size={16}
              />
            ))}
        </span>
        <div className="vs-inspector-title">
          {naming ? (
            <input
              className="vs-name-input"
              autoFocus
              defaultValue={clip.name ?? label}
              aria-label={t('片段名称')}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={(event) => {
                setNaming(false);
                const name = event.currentTarget.value.trim();
                if (name !== (clip.name ?? label) && name)
                  void applyEdit([{ op: 'set_clip_style', clipId: clip.id, style: {}, name }], t('重命名片段'));
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') {
                  event.currentTarget.value = clip.name ?? label;
                  event.currentTarget.blur();
                }
              }}
            />
          ) : (
            <strong title={t('双击重命名')} onDoubleClick={() => setNaming(true)}>
              {label}
            </strong>
          )}
          <small>
            {formatTimecode(clip.startUs, view.fps)} · {t('{sec} 秒', { sec: formatSeconds(clip.durationUs) })}
            {track.locked ? ` · ${t('已锁定')}` : ''}
          </small>
        </div>
        <Switch
          checked={clip.enabled}
          label={clip.enabled ? t('停用片段') : t('启用片段')}
          disabled={busy}
          onChange={(enabled) =>
            void applyEdit(
              [{ op: 'set_clip_style', clipId: clip.id, style: {}, enabled }],
              enabled ? t('启用片段') : t('停用片段'),
            )
          }
        />
      </header>
      {tabs.length > 1 && (
        <nav className="vs-tabs" role="tablist" aria-label={t('片段属性')}>
          {tabs.map((id) => (
            <button key={id} type="button" role="tab" aria-selected={active === id} onClick={() => onTab(kind, id)}>
              {t(TAB_LABELS[id])}
            </button>
          ))}
        </nav>
      )}
      <div className="vs-inspector-scroll" key={active}>
        {active === 'visual' && <VisualTab {...tabProps} view={view} />}
        {active === 'effects' && <EffectsTab {...tabProps} />}
        {active === 'animation' && <AnimationTab {...tabProps} />}
        {active === 'speed' && <SpeedTab {...tabProps} audible={Boolean(sound)} playheadUs={timeUs} />}
        {active === 'text' && <TextTab {...tabProps} canvas={canvas} />}
        {active === 'layer' && clip.layer && <LayerTab {...tabProps} layer={clip.layer} canvas={canvas} />}
        {active === 'audio' && sound && (
          <AudioTab
            {...tabProps}
            sound={sound}
            onRemoveSilence={() => props.onRemoveSilence(clip)}
            silenceBusy={props.silenceBusy}
            onAutoCaptions={() => props.onAutoCaptions({ clipId: sound.id })}
            captionsBusy={props.captionsBusy}
          />
        )}
        {!inside && (active === 'visual' || active === 'effects' || active === 'audio') && (
          <p className="vs-inspector-hint">{t('把播放头移到片段上，才能添加关键帧')}</p>
        )}
      </div>
    </div>
  );
}

function MultiInspector(props: InspectorProps & { clips: VideoClipSummary[] }) {
  const { t } = useI18n();
  const { view, clips, applyEdit, busy } = props;
  const ids = oneClipPerGroup(
    view.project,
    clips.map((clip) => clip.id),
  );
  const allEnabled = clips.every((clip) => clip.enabled);
  const visual = clips.filter((clip) => clip.kind !== 'audio');
  const totalUs =
    Math.max(...clips.map((clip) => clip.startUs + clip.durationUs)) - Math.min(...clips.map((clip) => clip.startUs));
  return (
    <div className="vs-inspector-body">
      <header className="vs-inspector-head">
        <span className="vs-thumb is-multi" aria-hidden="true">
          {clips.length}
        </span>
        <div className="vs-inspector-title">
          <strong>{t('已选中 {count} 个片段', { count: clips.length })}</strong>
          <small>{t('跨度 {sec} 秒', { sec: formatSeconds(totalUs) })}</small>
        </div>
      </header>
      <div className="vs-inspector-scroll">
        <Section title={t('全部片段')}>
          <PropRow label={t('启用')}>
            <Switch
              checked={allEnabled}
              label={t('启用')}
              disabled={busy}
              onChange={(enabled) =>
                void applyEdit(
                  clips.map((clip) => ({ op: 'set_clip_style' as const, clipId: clip.id, style: {}, enabled })),
                  enabled ? t('启用片段') : t('停用片段'),
                )
              }
            />
          </PropRow>
          <div className="vs-tool-buttons">
            <button
              type="button"
              className="vc-btn is-sm"
              disabled={busy}
              onClick={() => {
                props.onSelection(new Set());
                void applyEdit(deleteOperations(view.project, ids, false), t('删除片段'));
              }}
            >
              <Icon name="trash" size={14} />
              {t('删除')}
            </button>
            <button
              type="button"
              className="vc-btn is-sm"
              disabled={busy}
              onClick={() => {
                props.onSelection(new Set());
                void applyEdit(deleteOperations(view.project, ids, true), t('波纹删除'));
              }}
            >
              <Glyph name="ripple" size={14} />
              {t('波纹删除')}
            </button>
          </div>
        </Section>
        {visual.length > 0 && (
          <Section title={t('给所有画面添加效果')}>
            <Select
              value=""
              aria-label={t('添加效果')}
              disabled={busy}
              onChange={(event) => {
                const preset = event.target.value as (typeof VIDEO_EFFECTS)[number]['id'];
                if (!preset) return;
                void applyEdit(
                  visual.map((clip) => addEffectOperation(clip.id, preset)),
                  t('添加效果'),
                );
              }}
            >
              <option value="">{t('选择效果…')}</option>
              {VIDEO_EFFECT_CATEGORIES.map((category) => (
                <optgroup key={category.id} label={t(category.label)}>
                  {VIDEO_EFFECTS.filter((effect) => effect.category === category.id).map((effect) => (
                    <option key={effect.id} value={effect.id}>
                      {t(effect.label)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Section>
        )}
        {visual.length > 0 && (
          <Section title={t('给所有画面添加入场动画')}>
            <Select
              value=""
              aria-label={t('入场动画')}
              disabled={busy}
              onChange={(event) => {
                const preset = VIDEO_ANIMATIONS.find((item) => item.id === event.target.value);
                if (!preset) return;
                void applyEdit(
                  visual.map((clip) => ({
                    op: 'set_animation' as const,
                    clipId: clip.id,
                    in: { preset: preset.id, durationUs: Math.min(preset.defaultDurationUs, clip.durationUs / 2) },
                  })),
                  t('入场动画'),
                );
              }}
            >
              <option value="">{t('选择动画…')}</option>
              {VIDEO_ANIMATIONS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {t(preset.label)}
                </option>
              ))}
            </Select>
          </Section>
        )}
      </div>
    </div>
  );
}

function MarkerInspector(props: InspectorProps & { marker: VideoMarker }) {
  const { t } = useI18n();
  const { marker, applyEdit, busy, view } = props;
  const update = (
    change: Omit<Extract<VideoEditOperation, { op: 'update_marker' }>, 'op' | 'markerId'>,
    label = t('编辑标记'),
  ) => void applyEdit([{ op: 'update_marker', markerId: marker.id, ...change }], label);
  const [label, setLabel] = useState(marker.label ?? '');
  const [note, setNote] = useState(marker.note ?? '');
  useEffect(() => setLabel(marker.label ?? ''), [marker.label]);
  useEffect(() => setNote(marker.note ?? ''), [marker.note]);
  const timeInput = useRef<HTMLInputElement>(null);
  return (
    <div className="vs-inspector-body">
      <header className="vs-inspector-head">
        <span
          className="vs-thumb is-marker"
          style={{ '--mc': marker.color || 'var(--vs-marker)' } as CSSProperties}
          aria-hidden="true"
        >
          <Glyph name="marker" size={16} filled />
        </span>
        <div className="vs-inspector-title">
          <strong>{marker.label || t('标记')}</strong>
          <small>{formatTimecode(marker.timeUs, view.fps)}</small>
        </div>
        <button
          type="button"
          className="vc-icon-btn is-sm"
          aria-label={t('删除标记')}
          title={t('删除标记')}
          disabled={busy}
          onClick={() => {
            props.onMarker(undefined);
            void applyEdit([{ op: 'remove_marker', markerId: marker.id }], t('删除标记'));
          }}
        >
          <Icon name="trash" size={14} />
        </button>
      </header>
      <div className="vs-inspector-scroll">
        <Section title={t('标记')}>
          <PropRow label={t('名称')}>
            <input
              className="vs-input"
              value={label}
              aria-label={t('名称')}
              onChange={(event) => setLabel(event.target.value)}
              onBlur={() => label !== (marker.label ?? '') && update({ label })}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </PropRow>
          <PropRow label={t('颜色')}>
            <span className="vs-swatches" role="radiogroup" aria-label={t('颜色')}>
              {MARKER_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={(marker.color ?? '').toLowerCase() === color}
                  aria-label={color}
                  style={{ '--mc': color } as CSSProperties}
                  disabled={busy}
                  onClick={() => update({ color })}
                />
              ))}
            </span>
          </PropRow>
          <PropRow label={t('时间')}>
            <input
              ref={timeInput}
              className="vs-input is-mono"
              defaultValue={formatTimecode(marker.timeUs, view.fps)}
              key={marker.timeUs}
              aria-label={t('时间')}
              onBlur={(event) => {
                const next = parseTimecode(event.currentTarget.value, view.fps);
                if (next !== undefined && next !== marker.timeUs) update({ timeUs: next }, t('移动标记'));
                else event.currentTarget.value = formatTimecode(marker.timeUs, view.fps);
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
            />
          </PropRow>
          <PropRow label={t('时长')}>
            <NumberInput
              label={t('时长')}
              unit={t('秒')}
              min={0}
              max={3600}
              precision={2}
              step={0.1}
              value={marker.durationUs / 1_000_000}
              onCommit={(seconds) => update({ durationUs: Math.round(seconds * 1_000_000) })}
            />
          </PropRow>
          <PropRow label={t('备注')} wide>
            <textarea
              className="vs-textarea"
              rows={3}
              value={note}
              aria-label={t('备注')}
              onChange={(event) => setNote(event.target.value)}
              onBlur={() => note !== (marker.note ?? '') && update({ note })}
              onKeyDown={(event) => event.stopPropagation()}
            />
          </PropRow>
          <div className="vs-tool-buttons">
            <button type="button" className="vc-btn is-sm is-quiet" onClick={() => props.seek(marker.timeUs)}>
              {t('跳到标记')}
            </button>
          </div>
        </Section>
      </div>
    </div>
  );
}

function TransitionInspector(props: InspectorProps & { cut: SelectedCut }) {
  const { t } = useI18n();
  const { cut, view, applyEdit, busy } = props;
  const from = view.clips.get(cut.fromClipId)?.clip,
    to = view.clips.get(cut.toClipId)?.clip;
  if (!from || !to) return null;
  const transition = to.transitionIn;
  const maxUs = Math.max(200_000, Math.min(from.durationUs, to.durationUs, 5_000_000));
  const set = (preset: (typeof VIDEO_TRANSITIONS)[number]['id'] | null, durationUs?: number) =>
    void applyEdit(
      [
        {
          op: 'set_transition',
          fromClipId: from.id,
          toClipId: to.id,
          preset,
          ...(durationUs ? { durationUs: Math.min(maxUs, durationUs) } : {}),
        },
      ],
      preset ? t('转场') : t('移除转场'),
    );
  return (
    <div className="vs-inspector-body">
      <header className="vs-inspector-head">
        <span className="vs-thumb is-cut" aria-hidden="true">
          <Glyph name="blend" size={16} />
        </span>
        <div className="vs-inspector-title">
          <strong>
            {transition
              ? t(VIDEO_TRANSITIONS.find((item) => item.id === transition.preset)?.label ?? '转场')
              : t('剪辑点')}
          </strong>
          <small>
            {clipDisplayLabel(from, view.assets, t)} → {clipDisplayLabel(to, view.assets, t)}
          </small>
        </div>
        {transition && (
          <button
            type="button"
            className="vc-icon-btn is-sm"
            aria-label={t('移除转场')}
            title={t('移除转场')}
            disabled={busy}
            onClick={() => set(null)}
          >
            <Icon name="trash" size={14} />
          </button>
        )}
      </header>
      <div className="vs-inspector-scroll">
        {transition && (
          <Section title={t('时长')}>
            <SliderNumber
              label={t('时长')}
              value={transition.durationUs / 1_000_000}
              min={0.1}
              max={maxUs / 1_000_000}
              step={0.05}
              precision={2}
              unit={t('秒')}
              disabled={busy}
              onCommit={(seconds) => set(transition.preset, Math.round(seconds * 1_000_000))}
            />
          </Section>
        )}
        {VIDEO_TRANSITION_CATEGORIES.map((category) => (
          <Section key={category.id} title={t(category.label)}>
            <div className="vs-preset-grid">
              {VIDEO_TRANSITIONS.filter((item) => item.category === category.id).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={transition?.preset === item.id}
                  disabled={busy}
                  onClick={() => set(item.id, transition?.durationUs ?? item.defaultDurationUs)}
                >
                  <span className="vs-preset-swatch is-transition" data-transition={item.id} />
                  {t(item.label)}
                </button>
              ))}
            </div>
          </Section>
        ))}
      </div>
    </div>
  );
}

function ProjectSummary(props: InspectorProps) {
  const { t } = useI18n();
  const { view, applyEdit, busy } = props;
  const { project } = view;
  return (
    <>
      <header className="vs-inspector-head">
        <span
          className="vs-thumb"
          style={
            project.posterDataUrl ? ({ '--vs-poster': cssImage(project.posterDataUrl) } as CSSProperties) : undefined
          }
          aria-hidden="true"
        >
          {!project.posterDataUrl && <Icon name="film" size={16} />}
        </span>
        <div className="vs-inspector-title">
          <strong>{project.title}</strong>
          <small>
            {project.width}×{project.height} · {Number(view.fps.toFixed(3))} fps ·{' '}
            {formatTimecode(project.durationUs, view.fps)}
          </small>
        </div>
        <button
          type="button"
          className="vc-icon-btn is-sm"
          aria-label={t('项目设置')}
          title={t('项目设置')}
          onClick={props.onOpenSettings}
        >
          <Glyph name="gear" size={15} />
        </button>
      </header>
      <Section title={t('项目')}>
        <PropRow label={t('背景色')}>
          <input
            type="color"
            className="vs-color-dot"
            aria-label={t('背景色')}
            disabled={busy}
            defaultValue={project.backgroundColor ?? '#000000'}
            key={project.backgroundColor}
            onChange={(event) => {
              const value = event.currentTarget.value;
              window.clearTimeout(Number(event.currentTarget.dataset.timer));
              event.currentTarget.dataset.timer = String(
                window.setTimeout(
                  () => void applyEdit([{ op: 'set_project', backgroundColor: value }], t('背景色')),
                  300,
                ),
              );
            }}
          />
        </PropRow>
        <PropRow label={t('片段')}>
          <span className="vs-prop-value">
            {t('{count} 个', { count: project.clipCount })} · {t('{count} 条轨道', { count: project.trackCount })}
          </span>
        </PropRow>
      </Section>
    </>
  );
}
