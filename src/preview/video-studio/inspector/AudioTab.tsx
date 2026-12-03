// 音频: volume and pan with keyframes, fades, and the sound tools (remove silence, captions from speech). For a video
// the values are its sound clip's: the picture and the sound are two clips, linked.
import type { VideoClipSummary, VideoEditOperation } from '../../../../shared/types/video-studio-types';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/Icon';
import { KeyframeToggle, PropRow, Section, SliderNumber } from '../fields';
import { keyframeControl, type ClipTabProps } from './keyframe-control';

export function AudioTab(
  props: ClipTabProps & {
    sound: VideoClipSummary;
    onRemoveSilence: () => void;
    silenceBusy: boolean;
    onAutoCaptions: () => void;
    captionsBusy: boolean;
  },
) {
  const { t } = useI18n();
  const { sound, applyEdit, busy, inside } = props;
  // Keyframes are kept in the sound clip's own time, which starts with the picture's.
  const target = { ...props, clip: sound };
  const style = (change: { gainDb?: number; pan?: number }): VideoEditOperation[] => [
    { op: 'set_clip_style', clipId: sound.id, style: {}, ...change },
  ];
  const gain = keyframeControl<number>({
    target: sound,
    property: 'gain',
    keyframes: sound.keyframes?.gain,
    staticValue: sound.gainDb ?? 0,
    staticOps: (gainDb) => style({ gainDb }),
    props: target,
    label: t('音量'),
  });
  const pan = keyframeControl<number>({
    target: sound,
    property: 'pan',
    keyframes: sound.keyframes?.pan,
    staticValue: sound.pan ?? 0,
    staticOps: (value) => style({ pan: value }),
    props: target,
    label: t('声像'),
  });
  const maxFade = Math.max(0.1, Math.min(10, sound.durationUs / 2 / 1_000_000));
  const toggle = (control: typeof gain) => (
    <KeyframeToggle
      state={control.state}
      onToggle={control.toggle}
      onPrev={control.prev}
      onNext={control.next}
      disabled={!inside || busy}
    />
  );
  return (
    <>
      <Section title={t('音量')}>
        <PropRow label={t('音量')} keyframe={toggle(gain)}>
          <SliderNumber
            label={t('音量')}
            value={gain.value}
            min={-60}
            max={12}
            step={0.5}
            precision={1}
            unit="dB"
            disabled={busy}
            onCommit={(value) => gain.commit(Number(value.toFixed(1)))}
          />
        </PropRow>
        <PropRow label={t('声像')} keyframe={toggle(pan)}>
          <SliderNumber
            label={t('声像')}
            value={pan.value}
            min={-1}
            max={1}
            step={0.01}
            display={100}
            unit={pan.value < 0 ? 'L' : pan.value > 0 ? 'R' : ''}
            disabled={busy}
            onCommit={(value) => pan.commit(Number(value.toFixed(2)))}
          />
        </PropRow>
      </Section>
      <Section title={t('淡入淡出')}>
        <PropRow label={t('淡入')}>
          <SliderNumber
            label={t('淡入')}
            value={(sound.fadeInUs ?? 0) / 1_000_000}
            min={0}
            max={maxFade}
            step={0.05}
            precision={2}
            unit={t('秒')}
            disabled={busy}
            onCommit={(seconds) =>
              void applyEdit(
                [{ op: 'set_clip_style', clipId: sound.id, style: {}, fadeInUs: Math.round(seconds * 1_000_000) }],
                t('淡入'),
              )
            }
          />
        </PropRow>
        <PropRow label={t('淡出')}>
          <SliderNumber
            label={t('淡出')}
            value={(sound.fadeOutUs ?? 0) / 1_000_000}
            min={0}
            max={maxFade}
            step={0.05}
            precision={2}
            unit={t('秒')}
            disabled={busy}
            onCommit={(seconds) =>
              void applyEdit(
                [{ op: 'set_clip_style', clipId: sound.id, style: {}, fadeOutUs: Math.round(seconds * 1_000_000) }],
                t('淡出'),
              )
            }
          />
        </PropRow>
      </Section>
      <Section title={t('工具')}>
        <div className="vs-tool-buttons">
          <button
            type="button"
            className="vc-btn is-sm"
            disabled={busy}
            aria-busy={props.silenceBusy || undefined}
            title={t('找出这个片段里没有声音的段落并剪掉，画面和声音一起剪')}
            onClick={props.onRemoveSilence}
          >
            {props.silenceBusy ? <i className="vc-spinner" aria-hidden="true" /> : <Icon name="waveform" size={14} />}
            {t('一键去静音')}
          </button>
          <button
            type="button"
            className="vc-btn is-sm"
            disabled={busy || props.captionsBusy}
            aria-busy={props.captionsBusy || undefined}
            title={t('识别这个片段里的语音，生成字幕')}
            onClick={props.onAutoCaptions}
          >
            {props.captionsBusy ? <i className="vc-spinner" aria-hidden="true" /> : <Icon name="captions" size={14} />}
            {t('自动字幕')}
          </button>
        </div>
      </Section>
    </>
  );
}
