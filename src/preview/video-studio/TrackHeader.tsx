// A track's header: its kind and name (double-click to rename), lock, show or mute, solo, its height, and a menu to
// add or remove tracks. The grip on its left drags it up or down among tracks of its kind.
import { memo, useEffect, useRef, useState } from 'react';
import type { VideoTrackKind, VideoTrackSummary } from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { Glyph } from './glyphs';
import { trackDisplayName } from './studio-context';

export type TrackHeight = 'compact' | 'normal' | 'tall';

export interface TrackActions {
  update: (
    trackId: string,
    change: { name?: string; muted?: boolean; solo?: boolean; enabled?: boolean; locked?: boolean },
  ) => void;
  add: (kind: VideoTrackKind, nextTo: VideoTrackSummary) => void;
  remove: (track: VideoTrackSummary) => void;
  height: (trackId: string, height: TrackHeight) => void;
  /** The grip was pressed: the timeline takes the drag from here. */
  beginReorder: (event: React.PointerEvent, trackId: string) => void;
  autoCaptions: (track: VideoTrackSummary) => void;
}

const MUSIC_TRACK = /bgm|music|背景|配乐/i;

function TrackGlyph({ track }: { track: VideoTrackSummary }) {
  if (track.kind === 'caption') return <Icon name="captions" size={14} />;
  if (track.kind === 'audio')
    return MUSIC_TRACK.test(track.name) ? <Glyph name="music" size={14} /> : <Icon name="mic" size={14} />;
  return track.role === 'storyline' ? <Icon name="film" size={14} /> : <Glyph name="image" size={14} />;
}

export const TrackHeader = memo(function TrackHeader({
  track,
  height,
  removable,
  actions,
  busy,
  captionsBusy,
}: {
  track: VideoTrackSummary;
  height: TrackHeight;
  removable: boolean;
  actions: TrackActions;
  busy: boolean;
  captionsBusy: boolean;
}) {
  const { t } = useI18n();
  const name = trackDisplayName(track, t);
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setMenu(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [menu]);

  const audio = track.kind === 'audio';
  return (
    <div className="vs-track-head" data-height={height}>
      <span
        className="vs-track-grip"
        title={t('拖动调整轨道顺序')}
        aria-hidden="true"
        onPointerDown={(event) => actions.beginReorder(event, track.id)}
      >
        <Glyph name="handle" size={12} />
      </span>
      <span className="vs-track-icon" aria-hidden="true">
        <TrackGlyph track={track} />
      </span>
      {renaming ? (
        <input
          className="vs-track-rename"
          defaultValue={name}
          aria-label={t('轨道名称')}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => {
            setRenaming(false);
            const next = event.currentTarget.value.trim();
            if (next && next !== name) actions.update(track.id, { name: next });
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              event.currentTarget.value = name;
              event.currentTarget.blur();
            }
          }}
        />
      ) : (
        <span className="vs-track-name" title={name} onDoubleClick={() => setRenaming(true)}>
          {name}
        </span>
      )}
      <span className="vs-track-buttons">
        {audio ? (
          <>
            <button
              type="button"
              className="vs-toggle"
              aria-pressed={Boolean(track.muted)}
              aria-label={t('静音轨道')}
              title={t('静音轨道')}
              disabled={busy}
              onClick={() => actions.update(track.id, { muted: !track.muted })}
            >
              M
            </button>
            <button
              type="button"
              className="vs-toggle"
              aria-pressed={Boolean(track.solo)}
              aria-label={t('独奏轨道')}
              title={t('独奏轨道')}
              disabled={busy}
              onClick={() => actions.update(track.id, { solo: !track.solo })}
            >
              S
            </button>
          </>
        ) : (
          <button
            type="button"
            className="vs-toggle"
            aria-pressed={!track.enabled}
            aria-label={track.enabled ? t('隐藏轨道') : t('显示轨道')}
            title={track.enabled ? t('隐藏轨道') : t('显示轨道')}
            disabled={busy}
            onClick={() => actions.update(track.id, { enabled: !track.enabled })}
          >
            <Icon name={track.enabled ? 'eye' : 'eyeOff'} size={14} />
          </button>
        )}
        <button
          type="button"
          className="vs-toggle"
          aria-pressed={track.locked}
          aria-label={track.locked ? t('解锁轨道') : t('锁定轨道')}
          title={track.locked ? t('解锁轨道') : t('锁定轨道')}
          disabled={busy}
          onClick={() => actions.update(track.id, { locked: !track.locked })}
        >
          <Icon name="lock" size={13} />
        </button>
        <span className="vs-track-menu-wrap" ref={menuRef}>
          <button
            type="button"
            className="vs-toggle"
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-label={t('轨道选项')}
            title={t('轨道选项')}
            onClick={() => setMenu((open) => !open)}
          >
            <Icon name="more" size={14} />
          </button>
          {menu && (
            <div className="vs-menu vs-track-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  setRenaming(true);
                }}
              >
                {t('重命名')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(false);
                  actions.add(track.kind, track);
                }}
              >
                {track.kind === 'audio'
                  ? t('添加音频轨道')
                  : track.kind === 'caption'
                    ? t('添加字幕轨道')
                    : t('添加视频轨道')}
              </button>
              {audio && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={captionsBusy || !track.clips.length}
                  onClick={() => {
                    setMenu(false);
                    actions.autoCaptions(track);
                  }}
                >
                  {t('为这条轨道生成字幕')}
                </button>
              )}
              <hr />
              <span className="vs-menu-label">{t('轨道高度')}</span>
              <div className="vs-menu-seg" role="group" aria-label={t('轨道高度')}>
                {(
                  [
                    ['compact', t('小')],
                    ['normal', t('中')],
                    ['tall', t('大')],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={height === id}
                    onClick={() => actions.height(track.id, id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <hr />
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                disabled={!removable || busy}
                onClick={() => {
                  setMenu(false);
                  actions.remove(track);
                }}
              >
                {t('删除轨道')}
              </button>
            </div>
          )}
        </span>
      </span>
    </div>
  );
});
