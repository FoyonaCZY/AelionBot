// 画面: where the picture sits and how it is drawn — position, scale, rotation, opacity, crop, blend, fit and a mask.
// Each animatable value has a keyframe toggle; with keyframes, a change at the playhead adds or moves one.
import { useState } from 'react';
import type {
  VideoClipCrop,
  VideoClipFit,
  VideoClipStyle,
  VideoClipSummary,
  VideoEditOperation,
} from '../../../../shared/types/video-studio-types';
import { useI18n } from '../../../i18n';
import { Select } from '../../../ui/Select';
import { KeyframeToggle, NumberInput, PropRow, Section, Segmented, SliderNumber } from '../fields';
import { Glyph } from '../glyphs';
import type { StudioProjectView } from '../studio-context';
import { clipDisplayLabel } from '../studio-context';
import { storedCropSide } from '../viewer-geometry';
import { keyframeControl, type ClipTabProps } from './keyframe-control';

const FIT_MODES: ReadonlyArray<{ id: VideoClipFit; label: string }> = [
  { id: 'contain', label: '适应' },
  { id: 'cover', label: '填充' },
  { id: 'fill', label: '拉伸' },
  { id: 'none', label: '原始' },
];

const BLEND_MODES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'normal', label: '正常' },
  { id: 'multiply', label: '正片叠底' },
  { id: 'screen', label: '滤色' },
  { id: 'overlay', label: '叠加' },
  { id: 'darken', label: '变暗' },
  { id: 'lighten', label: '变亮' },
  { id: 'color-dodge', label: '颜色减淡' },
  { id: 'color-burn', label: '颜色加深' },
  { id: 'hard-light', label: '强光' },
  { id: 'soft-light', label: '柔光' },
  { id: 'difference', label: '差值' },
  { id: 'exclusion', label: '排除' },
];

type Vec = { x: number; y: number };

const CROP_LABELS = { left: '左', right: '右', top: '上', bottom: '下' } as const;

export function VisualTab(props: ClipTabProps & { view: StudioProjectView }) {
  const { t } = useI18n();
  const { clip, view, applyEdit, inside, busy } = props;
  const canvas = { width: view.project.width || 1920, height: view.project.height || 1080 };
  const style = clip.style ?? {};
  const keyframes = clip.keyframes ?? {};
  const [lockScale, setLockScale] = useState(() => Math.abs((style.scale?.x ?? 1) - (style.scale?.y ?? 1)) < 1e-6);
  const media = clip.kind === 'video' || clip.kind === 'image';
  const setStyle = (change: Partial<VideoClipStyle>): VideoEditOperation[] => [
    { op: 'set_clip_style', clipId: clip.id, style: change },
  ];

  const position = keyframeControl<Vec>({
    target: clip,
    property: 'position',
    keyframes: keyframes.position,
    staticValue: style.positionPx ?? { x: canvas.width / 2, y: canvas.height / 2 },
    staticOps: (value) => setStyle({ positionPx: value }),
    props,
    label: t('位置'),
  });
  const scale = keyframeControl<Vec>({
    target: clip,
    property: 'scale',
    keyframes: keyframes.scale,
    staticValue: style.scale ?? { x: 1, y: 1 },
    staticOps: (value) => setStyle({ scale: value }),
    props,
    label: t('缩放'),
  });
  const rotation = keyframeControl<number>({
    target: clip,
    property: 'rotation',
    keyframes: keyframes.rotation,
    staticValue: style.rotationDeg ?? 0,
    staticOps: (value) => setStyle({ rotationDeg: value }),
    props,
    label: t('旋转'),
  });
  const opacity = keyframeControl<number>({
    target: clip,
    property: 'opacity',
    keyframes: keyframes.opacity,
    staticValue: style.opacity ?? 1,
    staticOps: (value) => setStyle({ opacity: value }),
    props,
    label: t('不透明度'),
  });
  const crop = keyframeControl<VideoClipCrop>({
    target: clip,
    property: 'crop',
    keyframes: keyframes.crop,
    staticValue: { left: 0, top: 0, right: 0, bottom: 0, ...style.crop },
    staticOps: (value) => setStyle({ crop: value }),
    props,
    label: t('裁剪'),
  });
  const key = (control: {
    state: 'off' | 'animated' | 'on';
    toggle: () => void;
    prev?: () => void;
    next?: () => void;
  }) => (
    <KeyframeToggle
      state={control.state}
      onToggle={control.toggle}
      onPrev={control.prev}
      onNext={control.next}
      disabled={!inside || busy}
    />
  );
  const round = (value: number, digits = 1) => Number(value.toFixed(digits));
  const scaleValue = scale.value;
  /** A new width or height percentage; locked (or from the label) both change by the same ratio. */
  const setScale = (axis: 'x' | 'y', percent: number, together = lockScale) => {
    const factor = percent / 100;
    const sx = Math.sign(scaleValue.x || 1),
      sy = Math.sign(scaleValue.y || 1);
    let x = Math.abs(scaleValue.x),
      y = Math.abs(scaleValue.y);
    if (together) {
      const ratio = factor / ((axis === 'x' ? x : y) || 1);
      x *= ratio;
      y *= ratio;
    } else if (axis === 'x') x = factor;
    else y = factor;
    scale.commit({ x: round(sx * x, 4), y: round(sy * y, 4) });
  };
  const cropValue = { left: 0, top: 0, right: 0, bottom: 0, ...crop.value };
  const reset = () =>
    void applyEdit(
      [
        ...(['position', 'scale', 'rotation', 'opacity', 'crop', 'anchor'] as const)
          .filter((property) => keyframes[property]?.length)
          .map((property) => ({ op: 'set_keyframes' as const, clipId: clip.id, property, keyframes: [] })),
        {
          op: 'set_clip_style',
          clipId: clip.id,
          style: {
            positionPx: { x: canvas.width / 2, y: canvas.height / 2 },
            anchor: { x: 0.5, y: 0.5 },
            scale: { x: 1, y: 1 },
            rotationDeg: 0,
            opacity: 1,
            crop: { left: 0, top: 0, right: 0, bottom: 0 },
          },
        },
      ],
      t('重置画面'),
    );

  return (
    <>
      <Section
        title={t('变换')}
        actions={
          <button type="button" className="vs-link-btn" disabled={busy} onClick={reset}>
            {t('重置')}
          </button>
        }
      >
        <PropRow
          label={t('位置')}
          keyframe={key(position)}
          scrub={{
            value: position.value.x,
            step: 1,
            onPreview: () => {},
            onCommit: (x) => position.commit({ x: round(x), y: position.value.y }),
          }}
        >
          <span className="vs-pair">
            <NumberInput
              label="X"
              unit="X"
              value={position.value.x}
              onCommit={(x) => position.commit({ x: round(x), y: position.value.y })}
            />
            <NumberInput
              label="Y"
              unit="Y"
              value={position.value.y}
              onCommit={(y) => position.commit({ x: position.value.x, y: round(y) })}
            />
          </span>
        </PropRow>
        <PropRow
          label={t('缩放')}
          keyframe={key(scale)}
          scrub={{
            value: Math.abs(scaleValue.x) * 100,
            step: 1,
            min: 1,
            max: 1000,
            onPreview: () => {},
            onCommit: (percent) => setScale('x', percent, true),
          }}
        >
          <span className="vs-pair">
            <NumberInput
              label={t('宽')}
              unit="%"
              min={1}
              max={1000}
              value={Math.abs(scaleValue.x) * 100}
              onCommit={(percent) => setScale('x', percent)}
            />
            <button
              type="button"
              className="vs-lock"
              aria-pressed={lockScale}
              title={lockScale ? t('等比缩放') : t('分别缩放宽高')}
              aria-label={t('等比缩放')}
              onClick={() => setLockScale((value) => !value)}
            >
              <Glyph name={lockScale ? 'link' : 'unlink'} size={13} />
            </button>
            <NumberInput
              label={t('高')}
              unit="%"
              min={1}
              max={1000}
              value={Math.abs(scaleValue.y) * 100}
              onCommit={(percent) => setScale('y', percent)}
            />
          </span>
        </PropRow>
        <PropRow
          label={t('旋转')}
          keyframe={key(rotation)}
          scrub={{
            value: rotation.value,
            step: 1,
            onPreview: () => {},
            onCommit: (value) => rotation.commit(round(value)),
          }}
        >
          <NumberInput
            label={t('旋转')}
            unit="°"
            precision={1}
            value={rotation.value}
            onCommit={(value) => rotation.commit(round(value))}
          />
        </PropRow>
        <PropRow label={t('翻转')}>
          <span className="vs-pair">
            <button
              type="button"
              className="vc-btn is-sm is-quiet"
              aria-pressed={scaleValue.x < 0}
              disabled={busy}
              onClick={() => scale.commit({ x: -scaleValue.x || -1, y: scaleValue.y })}
            >
              {t('水平翻转')}
            </button>
            <button
              type="button"
              className="vc-btn is-sm is-quiet"
              aria-pressed={scaleValue.y < 0}
              disabled={busy}
              onClick={() => scale.commit({ x: scaleValue.x, y: -scaleValue.y || -1 })}
            >
              {t('垂直翻转')}
            </button>
          </span>
        </PropRow>
        <PropRow label={t('不透明度')} keyframe={key(opacity)}>
          <SliderNumber
            label={t('不透明度')}
            value={opacity.value}
            min={0}
            max={1}
            step={0.01}
            display={100}
            unit="%"
            onCommit={(value) => opacity.commit(round(value, 3))}
          />
        </PropRow>
      </Section>

      {media && (
        <Section title={t('裁剪')} actions={key(crop)}>
          {(['left', 'right', 'top', 'bottom'] as const).map((edge) => {
            // The edge on screen and the field the project keeps it in (the renderer counts y upwards).
            const side = edge === 'top' || edge === 'bottom' ? storedCropSide(edge) : edge;
            return (
              <PropRow key={edge} label={t(CROP_LABELS[edge])}>
                <SliderNumber
                  label={t('裁剪')}
                  value={cropValue[side]}
                  min={0}
                  max={0.9}
                  step={0.005}
                  display={100}
                  unit="%"
                  onCommit={(value) => crop.commit({ ...cropValue, [side]: round(value, 4) })}
                />
              </PropRow>
            );
          })}
        </Section>
      )}

      <Section title={t('合成')}>
        {media && (
          <PropRow label={t('适配')}>
            <Segmented
              label={t('适配')}
              value={style.fit ?? 'contain'}
              options={FIT_MODES.map((mode) => ({ id: mode.id, label: t(mode.label) }))}
              disabled={busy}
              onChange={(fit) => void applyEdit(setStyle({ fit }), t('画面适配'))}
            />
          </PropRow>
        )}
        <PropRow label={t('混合模式')}>
          <Select
            value={style.blendMode ?? 'normal'}
            aria-label={t('混合模式')}
            disabled={busy}
            onChange={(event) => void applyEdit(setStyle({ blendMode: event.target.value }), t('混合模式'))}
          >
            {BLEND_MODES.map((mode) => (
              <option key={mode.id} value={mode.id}>
                {t(mode.label)}
              </option>
            ))}
          </Select>
        </PropRow>
        <MaskRow {...props} />
      </Section>
    </>
  );
}

/** A matte from another clip above this one in the same stretch of time. */
function MaskRow({ clip, view, applyEdit, busy }: ClipTabProps & { view: StudioProjectView }) {
  const { t } = useI18n();
  const candidates: VideoClipSummary[] = [];
  for (const track of view.project.tracks) {
    if (track.kind !== 'visual') continue;
    for (const other of track.clips)
      if (
        other.id !== clip.id &&
        other.kind !== 'audio' &&
        other.startUs < clip.startUs + clip.durationUs &&
        other.startUs + other.durationUs > clip.startUs
      )
        candidates.push(other);
  }
  const mask = clip.mask;
  if (!candidates.length && !mask) return null;
  return (
    <>
      <PropRow label={t('遮罩')}>
        <Select
          value={mask?.sourceClipId ?? ''}
          aria-label={t('遮罩')}
          disabled={busy}
          onChange={(event) =>
            void applyEdit(
              [
                {
                  op: 'set_mask',
                  clipId: clip.id,
                  sourceClipId: event.target.value || null,
                  ...(event.target.value ? { channel: mask?.channel ?? 'alpha' } : {}),
                },
              ],
              t('遮罩'),
            )
          }
        >
          <option value="">{t('无')}</option>
          {candidates.map((other) => (
            <option key={other.id} value={other.id}>
              {clipDisplayLabel(other, view.assets, t)}
            </option>
          ))}
        </Select>
      </PropRow>
      {mask && (
        <PropRow label={t('遮罩通道')}>
          <Segmented
            label={t('遮罩通道')}
            value={`${mask.channel}${mask.invert ? '-invert' : ''}`}
            disabled={busy}
            options={[
              { id: 'alpha', label: t('透明度') },
              { id: 'luma', label: t('亮度') },
              { id: 'alpha-invert', label: t('反转') },
            ]}
            onChange={(value) =>
              void applyEdit(
                [
                  {
                    op: 'set_mask',
                    clipId: clip.id,
                    sourceClipId: mask.sourceClipId,
                    channel: value === 'luma' ? 'luma' : 'alpha',
                    invert: value === 'alpha-invert',
                  },
                ],
                t('遮罩'),
              )
            }
          />
        </PropRow>
      )}
    </>
  );
}
