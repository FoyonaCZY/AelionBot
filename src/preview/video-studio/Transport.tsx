// Under the picture: the playhead's timecode (type one to jump there), in and out, step, play and shuttle, the
// loop, and speed and volume. In the preview and annotate modes a slim scrubber with the comment pins sits below.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { Select } from '../../ui/Select';
import { VideoRange } from '../video-controls';
import { Glyph } from './glyphs';
import type { InOut, TimelinePin } from './Timeline';
import { formatTimecode, parseTimecode, US_PER_SEC } from './timecode';
import type { StudioPlayer } from './use-studio-player';

const RATES = [0.25, 0.5, 1, 1.25, 1.5, 2] as const;

export function Transport({
  player,
  fps,
  durationUs,
  inOut,
  onMarkIn,
  onMarkOut,
  onClearInOut,
  loopOn,
  onLoop,
  compact,
}: {
  player: StudioPlayer;
  fps: number;
  durationUs: number;
  inOut: InOut;
  onMarkIn: () => void;
  onMarkOut: () => void;
  onClearInOut: () => void;
  loopOn: boolean;
  onLoop: () => void;
  compact: boolean;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const rateShown = RATES.includes(player.rate as (typeof RATES)[number]) ? player.rate : 1;
  const shuttling = player.playing && player.rate !== rateShown;
  const hasRange = inOut.inUs !== undefined || inOut.outUs !== undefined;
  const rangeUs = (inOut.outUs ?? durationUs) - (inOut.inUs ?? 0);
  return (
    <div className="vs-transport">
      <div className="vs-transport-side is-start">
        {editing ? (
          <input
            className="vs-timecode-input"
            autoFocus
            aria-label={t('跳到时间码')}
            defaultValue={formatTimecode(player.timeRef.current, fps)}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => {
              const next = parseTimecode(event.currentTarget.value, fps);
              setEditing(false);
              if (next !== undefined) player.seek(next);
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') {
                event.currentTarget.value = '';
                event.currentTarget.blur();
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="vs-timecode"
            title={t('点击输入时间码跳转')}
            onClick={() => {
              player.pause();
              setEditing(true);
            }}
          >
            <span ref={player.timeLabelRef} />
            <em>{formatTimecode(durationUs, fps)}</em>
          </button>
        )}
      </div>
      <div className="vs-transport-center">
        {!compact && (
          <button
            type="button"
            className="vc-icon-btn"
            title={`${t('设置入点')} (I)`}
            aria-label={t('设置入点')}
            onClick={onMarkIn}
          >
            <Glyph name="inPoint" size={16} />
          </button>
        )}
        <button
          type="button"
          className="vc-icon-btn"
          title={`${t('上一帧')} (←)`}
          aria-label={t('上一帧')}
          onClick={() => player.stepFrames(-1)}
        >
          <Icon name="stepBack" size={16} />
        </button>
        <button
          type="button"
          className="vc-play"
          disabled={player.fallbackMode}
          title={player.playing ? `${t('暂停')} (Space)` : `${t('播放')} (Space)`}
          aria-label={player.playing ? t('暂停') : t('播放')}
          onClick={player.togglePlay}
        >
          <Icon name={player.playing ? 'pause' : 'play'} size={16} />
        </button>
        <button
          type="button"
          className="vc-icon-btn"
          title={`${t('下一帧')} (→)`}
          aria-label={t('下一帧')}
          onClick={() => player.stepFrames(1)}
        >
          <Icon name="stepForward" size={16} />
        </button>
        {!compact && (
          <button
            type="button"
            className="vc-icon-btn"
            title={`${t('设置出点')} (O)`}
            aria-label={t('设置出点')}
            onClick={onMarkOut}
          >
            <Glyph name="outPoint" size={16} />
          </button>
        )}
      </div>
      <div className="vs-transport-side is-end">
        {hasRange && !compact && (
          <span className="vs-range-chip" title={t('入出点之间的长度')}>
            {formatTimecode(Math.max(0, rangeUs), fps)}
            <button type="button" aria-label={t('清除入出点')} title={`${t('清除入出点')} (⌥X)`} onClick={onClearInOut}>
              <Icon name="close" size={12} />
            </button>
          </span>
        )}
        {shuttling && (
          <span className="vs-shuttle-chip">{`${player.rate > 0 ? '▶' : '◀'} ${Math.abs(player.rate)}×`}</span>
        )}
        <button
          type="button"
          className="vc-icon-btn is-sm"
          aria-pressed={loopOn}
          title={`${t('循环播放')} (⌘L)`}
          aria-label={t('循环播放')}
          onClick={onLoop}
        >
          <Glyph name="loop" size={15} />
        </button>
        <Select
          className="vc-select"
          aria-label={t('播放倍速')}
          value={rateShown}
          onChange={(event) => player.setRate(Number(event.target.value))}
        >
          {RATES.map((value) => (
            <option key={value} value={value}>
              {value}x
            </option>
          ))}
        </Select>
        <button
          type="button"
          className="vc-icon-btn is-sm"
          aria-pressed={player.muted}
          title={player.muted ? t('取消静音') : t('静音')}
          aria-label={player.muted ? t('取消静音') : t('静音')}
          onClick={() => player.setMuted((value) => !value)}
        >
          <Icon name={player.muted || player.volume === 0 ? 'speakerOff' : 'speaker'} size={16} />
        </button>
        {!compact && (
          <VideoRange
            value={player.muted ? 0 : player.volume}
            step={0.05}
            aria-label={t('音量')}
            onChange={(next) => {
              player.setVolume(next);
              if (next > 0 && player.muted) player.setMuted(false);
            }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The slim scrubber of the preview and annotate modes, with the numbered comment pins. Its fill and knob follow the
 * clock through --vs-time.
 */
export function MiniScrubber({
  durationUs,
  player,
  pins,
  selectedPinId,
  onPin,
}: {
  durationUs: number;
  player: StudioPlayer;
  pins: readonly TimelinePin[];
  selectedPinId: string | undefined;
  onPin: (id: string, sec: number) => void;
}) {
  const { t } = useI18n();
  const scrub = useRef({ active: false, frame: 0, clientX: 0 });
  const currentUs = useSyncExternalStore(player.coarseTime.subscribe, player.coarseTime.get);
  const seekAt = (element: HTMLElement, clientX: number) => {
    const box = element.getBoundingClientRect();
    player.seek(Math.max(0, Math.min(1, (clientX - box.left) / Math.max(1, box.width))) * durationUs);
  };
  const end = (event: React.PointerEvent<HTMLElement>, commit: boolean) => {
    if (!scrub.current.active) return;
    scrub.current.active = false;
    cancelAnimationFrame(scrub.current.frame);
    scrub.current.frame = 0;
    if (commit) seekAt(event.currentTarget, event.clientX);
    delete event.currentTarget.dataset.scrubbing;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => () => cancelAnimationFrame(scrub.current.frame), []);
  const durationSec = durationUs / US_PER_SEC;
  return (
    <div
      className="vs-mini-scrubber"
      role="slider"
      tabIndex={0}
      aria-label={t('视频播放进度')}
      aria-valuemin={0}
      aria-valuemax={Math.round(durationSec * 10) / 10}
      aria-valuenow={Math.round(currentUs / 100_000) / 10}
      onPointerDown={(event) => {
        if (event.button !== 0 || (event.target as HTMLElement).closest('.vs-pin-dot')) return;
        scrub.current.active = true;
        event.currentTarget.dataset.scrubbing = '';
        event.currentTarget.setPointerCapture(event.pointerId);
        seekAt(event.currentTarget, event.clientX);
      }}
      onPointerMove={(event) => {
        if (!scrub.current.active) return;
        scrub.current.clientX = event.clientX;
        const element = event.currentTarget;
        if (!scrub.current.frame)
          scrub.current.frame = requestAnimationFrame(() => {
            scrub.current.frame = 0;
            seekAt(element, scrub.current.clientX);
          });
      }}
      onPointerUp={(event) => end(event, true)}
      onPointerCancel={(event) => end(event, false)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        player.stepFrames(event.key === 'ArrowLeft' ? -1 : 1);
      }}
    >
      <span className="vs-mini-track">
        <span className="vs-mini-fill" ref={player.clockRef} />
      </span>
      <span className="vs-mini-rail" ref={player.clockRef}>
        <span className="vs-mini-knob" />
      </span>
      {pins.map((pin) => (
        <button
          key={pin.id}
          type="button"
          className={`vs-pin-dot ${selectedPinId === pin.id ? 'is-active' : ''}`}
          style={{ left: `${Math.min(100, Math.max(0, (pin.sec / Math.max(0.001, durationSec)) * 100))}%` }}
          title={`#${pin.n} · ${formatTimecode(pin.sec * US_PER_SEC, 30)}`}
          onClick={(event) => {
            event.stopPropagation();
            onPin(pin.id, pin.sec);
          }}
        >
          {pin.n}
        </button>
      ))}
    </div>
  );
}
