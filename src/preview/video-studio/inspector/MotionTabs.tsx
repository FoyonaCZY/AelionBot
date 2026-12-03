// 动画 (entrance, exit and loop presets) and 变速 (speed, reverse, ramps, freeze frame, pitch).
import { useState } from 'react';
import type {
  VideoAnimationPreset,
  VideoEditOperation,
  VideoLoopAnimationPreset,
} from '../../../../shared/types/video-studio-types';
import { VIDEO_ANIMATIONS, VIDEO_LOOP_ANIMATIONS } from '../../../../shared/video/video-effects-catalog';
import { useI18n } from '../../../i18n';
import { matchSpeedRamp, SPEED_RAMPS, speedRampPoints } from '../edit-ops';
import { VideoRange } from '../../video-controls';
import { NumberInput, PropRow, Section, SliderNumber, Switch } from '../fields';
import { Glyph } from '../glyphs';
import type { ClipTabProps } from './keyframe-control';

export function AnimationTab(props: ClipTabProps) {
  const { t } = useI18n();
  const { clip, applyEdit, busy } = props;
  const animation = clip.animation ?? {};
  const maxUs = Math.max(100_000, Math.min(5_000_000, clip.durationUs / 2));
  const send = (change: Omit<Extract<VideoEditOperation, { op: 'set_animation' }>, 'op' | 'clipId'>, label: string) =>
    void applyEdit([{ op: 'set_animation', clipId: clip.id, ...change }], label);
  const slot = (which: 'in' | 'out') => {
    const current = animation[which];
    return (
      <Section title={which === 'in' ? t('入场') : t('出场')}>
        <div className="vs-preset-grid" role="radiogroup" aria-label={which === 'in' ? t('入场') : t('出场')}>
          <button
            type="button"
            role="radio"
            aria-checked={!current}
            disabled={busy}
            onClick={() => current && send({ [which]: null }, t('移除动画'))}
          >
            <span className="vs-preset-swatch is-none" />
            {t('无')}
          </button>
          {VIDEO_ANIMATIONS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={current?.preset === preset.id}
              disabled={busy}
              onClick={() =>
                send(
                  {
                    [which]: {
                      preset: preset.id,
                      durationUs: Math.min(maxUs, current?.durationUs ?? preset.defaultDurationUs),
                    },
                  },
                  which === 'in' ? t('入场动画') : t('出场动画'),
                )
              }
            >
              <span className={`vs-preset-swatch is-anim`} data-anim={preset.id} data-slot={which} />
              {t(preset.label)}
            </button>
          ))}
        </div>
        {current && (
          <PropRow label={t('时长')}>
            <SliderNumber
              label={t('时长')}
              value={current.durationUs / 1_000_000}
              min={0.1}
              max={maxUs / 1_000_000}
              step={0.05}
              precision={2}
              unit={t('秒')}
              disabled={busy}
              onCommit={(seconds) =>
                send(
                  {
                    [which]: {
                      preset: current.preset as VideoAnimationPreset,
                      durationUs: Math.round(seconds * 1_000_000),
                    },
                  },
                  t('动画时长'),
                )
              }
            />
          </PropRow>
        )}
      </Section>
    );
  };
  const loop = animation.loop;
  return (
    <>
      {slot('in')}
      {slot('out')}
      <Section title={t('循环')}>
        <div className="vs-preset-grid" role="radiogroup" aria-label={t('循环')}>
          <button
            type="button"
            role="radio"
            aria-checked={!loop}
            disabled={busy}
            onClick={() => loop && send({ loop: null }, t('移除动画'))}
          >
            <span className="vs-preset-swatch is-none" />
            {t('无')}
          </button>
          {VIDEO_LOOP_ANIMATIONS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={loop?.preset === preset.id}
              disabled={busy}
              onClick={() => send({ loop: { preset: preset.id, periodUs: preset.defaultPeriodUs } }, t('循环动画'))}
            >
              <span className="vs-preset-swatch is-anim" data-anim={preset.id} data-slot="loop" />
              {t(preset.label)}
            </button>
          ))}
        </div>
        {loop && (
          <>
            <PropRow label={t('周期')}>
              <SliderNumber
                label={t('周期')}
                value={loop.periodUs / 1_000_000}
                min={0.1}
                max={10}
                step={0.05}
                precision={2}
                unit={t('秒')}
                disabled={busy}
                onCommit={(seconds) =>
                  send(
                    {
                      loop: {
                        preset: loop.preset as VideoLoopAnimationPreset,
                        periodUs: Math.round(seconds * 1_000_000),
                        ...(loop.amount !== undefined ? { amount: loop.amount } : {}),
                      },
                    },
                    t('循环动画'),
                  )
                }
              />
            </PropRow>
            <PropRow label={t('幅度')}>
              <SliderNumber
                label={t('幅度')}
                value={loop.amount ?? 1}
                min={0}
                max={3}
                step={0.05}
                precision={2}
                disabled={busy}
                onCommit={(amount) =>
                  send(
                    { loop: { preset: loop.preset as VideoLoopAnimationPreset, periodUs: loop.periodUs, amount } },
                    t('循环动画'),
                  )
                }
              />
            </PropRow>
          </>
        )}
      </Section>
    </>
  );
}

const QUICK_RATES = [0.25, 0.5, 1, 1.5, 2, 4] as const;

export function SpeedTab(props: ClipTabProps & { audible: boolean; playheadUs: number }) {
  const { t } = useI18n();
  const { clip, applyEdit, busy, audible, playheadUs } = props;
  const [keepLength, setKeepLength] = useState(false);
  const rate = Math.abs(clip.rate || 1);
  const ramp = matchSpeedRamp(clip.speedRamp, clip.durationUs) ?? (clip.speedRamp?.length ? 'custom' : '');
  const send = (change: Omit<Extract<VideoEditOperation, { op: 'set_speed' }>, 'op' | 'clipId'>, label = t('变速')) =>
    void applyEdit(
      [{ op: 'set_speed', clipId: clip.id, ...change, ...(keepLength ? { keepDuration: true } : {}) }],
      label,
    );
  const freezeAt = playheadUs;
  const canFreeze = clip.kind === 'video' && freezeAt > clip.startUs && freezeAt < clip.startUs + clip.durationUs;
  return (
    <>
      <Section title={t('常规变速')}>
        <PropRow label={t('速度')}>
          <SpeedSlider
            rate={rate}
            disabled={busy || Boolean(clip.speedRamp?.length)}
            onCommit={(value) => send({ rate: value })}
          />
        </PropRow>
        <div className="vs-chip-row">
          {QUICK_RATES.map((value) => (
            <button
              key={value}
              type="button"
              className="vc-btn is-sm is-quiet"
              aria-pressed={!clip.speedRamp?.length && Math.abs(rate - value) < 0.001}
              disabled={busy}
              onClick={() => send({ rate: value, ramp: null })}
            >
              {value}×
            </button>
          ))}
        </div>
        <PropRow label={t('倒放')}>
          <Switch
            checked={Boolean(clip.reverse)}
            label={t('倒放')}
            disabled={busy}
            onChange={(reverse) => send({ reverse }, t('倒放'))}
          />
        </PropRow>
        {audible && (
          <PropRow label={t('声音变调')}>
            <Switch
              checked={!clip.preservePitch}
              label={t('声音变调')}
              disabled={busy}
              onChange={(pitchShift) => send({ preservePitch: !pitchShift }, t('声音变调'))}
            />
          </PropRow>
        )}
        <PropRow label={t('保持片段长度')}>
          <Switch checked={keepLength} label={t('保持片段长度')} onChange={setKeepLength} />
        </PropRow>
      </Section>
      <Section title={t('曲线变速')}>
        <div className="vs-preset-grid" role="radiogroup" aria-label={t('曲线变速')}>
          <button
            type="button"
            role="radio"
            aria-checked={!ramp}
            disabled={busy}
            onClick={() => ramp && send({ ramp: null }, t('曲线变速'))}
          >
            <span className="vs-preset-swatch is-none" />
            {t('无')}
          </button>
          {SPEED_RAMPS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={ramp === preset.id}
              disabled={busy}
              onClick={() => send({ ramp: speedRampPoints(preset.id, clip.durationUs) ?? null }, t('曲线变速'))}
            >
              <RampCurve points={preset.points} />
              {t(preset.label)}
            </button>
          ))}
        </div>
      </Section>
      {clip.kind === 'video' && (
        <Section title={t('定格')}>
          <button
            type="button"
            className="vc-btn is-sm"
            disabled={busy || !canFreeze}
            title={canFreeze ? undefined : t('把播放头放到片段上')}
            onClick={() =>
              void applyEdit(
                [{ op: 'freeze_frame', clipId: clip.id, atUs: Math.round(freezeAt), durationUs: 2_000_000 }],
                t('定格'),
              )
            }
          >
            <Glyph name="freeze" size={14} />
            {t('在播放头定格 2 秒')}
          </button>
        </Section>
      )}
    </>
  );
}

/** Speed on a log slider (0.1× to 16×, 1× in the middle of its travel) with the number beside it. */
function SpeedSlider({
  rate,
  disabled,
  onCommit,
}: {
  rate: number;
  disabled: boolean;
  onCommit: (rate: number) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<number | undefined>(undefined);
  const shown = draft ?? rate;
  return (
    <span className="vs-slider">
      <VideoRange
        value={Math.log2(shown)}
        min={Math.log2(0.1)}
        max={Math.log2(16)}
        step={0.01}
        aria-label={t('速度')}
        disabled={disabled}
        onChange={(value) => setDraft(Number((2 ** value).toFixed(2)))}
        onCommit={(value) => {
          setDraft(undefined);
          const next = Number((2 ** value).toFixed(2));
          if (Math.abs(next - rate) > 0.001) onCommit(next);
        }}
      />
      <NumberInput
        label={t('速度')}
        unit="×"
        min={0.1}
        max={16}
        step={0.1}
        precision={2}
        width={64}
        value={shown}
        disabled={disabled}
        onCommit={onCommit}
      />
    </span>
  );
}

/** A preset's speed over the clip, as a small step curve. */
function RampCurve({ points }: { points: ReadonlyArray<readonly [number, number]> }) {
  const y = (rate: number) => 24 - (Math.log2(rate) + 3) * (20 / 6.3);
  let d = '';
  points.forEach(([at, rate], index) => {
    const x = at * 44 + 2,
      nextX = (points[index + 1]?.[0] ?? 1) * 44 + 2;
    d += `${index ? 'L' : 'M'}${x} ${y(rate)}H${nextX}`;
  });
  return (
    <svg className="vs-preset-swatch is-curve" viewBox="0 0 48 28" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
