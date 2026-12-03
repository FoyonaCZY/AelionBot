// 图层: a solid's colour, a gradient's stops and angle, a shape's fill, box, corners and outline.
import type { VideoLayerProperties, VideoTextBox } from '../../../../shared/types/video-studio-types';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/Icon';
import { ColorInput, EmptyNote, NumberInput, PropRow, Section, SliderNumber, Switch } from '../fields';
import type { ClipTabProps } from './keyframe-control';

export function LayerTab(
  props: ClipTabProps & { layer: VideoLayerProperties; canvas: { width: number; height: number } },
) {
  const { t } = useI18n();
  const { clip, layer, applyEdit, busy, canvas } = props;
  const update = (change: Partial<VideoLayerProperties>, label = t('图层属性')) =>
    void applyEdit([{ op: 'update_layer', clipId: clip.id, ...change }], label);
  if (layer.layer === 'adjustment')
    return (
      <EmptyNote icon={<Icon name="layers" size={18} />}>
        {t('调整图层没有自己的画面：加在它上面的效果作用于下方所有轨道。在“效果”页添加效果。')}
      </EmptyNote>
    );
  const colors = layer.colors?.length ? layer.colors : ['#4f6df5', '#c86dd7'];
  const shape = layer.layer === 'rectangle' || layer.layer === 'ellipse';
  const box: VideoTextBox = layer.box ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
  return (
    <>
      {layer.layer === 'gradient' ? (
        <Section title={t('渐变')}>
          {colors.map((color, index) => (
            <PropRow key={index} label={t('颜色 {n}', { n: index + 1 })}>
              <span className="vs-pair">
                <ColorInput
                  label={t('颜色 {n}', { n: index + 1 })}
                  value={color}
                  disabled={busy}
                  onCommit={(next) => update({ colors: colors.map((item, at) => (at === index ? next : item)) })}
                />
                {colors.length > 2 && (
                  <button
                    type="button"
                    className="vc-icon-btn is-sm"
                    aria-label={t('删除颜色')}
                    disabled={busy}
                    onClick={() => update({ colors: colors.filter((_, at) => at !== index) })}
                  >
                    <Icon name="close" size={13} />
                  </button>
                )}
              </span>
            </PropRow>
          ))}
          {colors.length < 16 && (
            <div className="vs-chip-row">
              <button
                type="button"
                className="vc-btn is-sm is-quiet"
                disabled={busy}
                onClick={() => update({ colors: [...colors, colors.at(-1) ?? '#ffffff'] })}
              >
                <Icon name="plus" size={13} />
                {t('添加颜色')}
              </button>
            </div>
          )}
          <PropRow label={t('角度')}>
            <SliderNumber
              label={t('角度')}
              value={layer.angleDeg ?? 90}
              min={0}
              max={360}
              step={1}
              unit="°"
              disabled={busy}
              onCommit={(angleDeg) => update({ angleDeg: Math.round(angleDeg) })}
            />
          </PropRow>
        </Section>
      ) : (
        <Section title={t('填充')}>
          <PropRow label={t('颜色')}>
            <ColorInput
              label={t('颜色')}
              value={layer.color ?? '#ffffff'}
              disabled={busy}
              onCommit={(color) => update({ color })}
            />
          </PropRow>
        </Section>
      )}
      {shape && (
        <Section title={t('形状')}>
          <PropRow label={t('位置')}>
            <span className="vs-pair">
              <NumberInput
                label="X"
                unit="X"
                value={box.x}
                onCommit={(x) => update({ box: { ...box, x: Math.round(x) } })}
              />
              <NumberInput
                label="Y"
                unit="Y"
                value={box.y}
                onCommit={(y) => update({ box: { ...box, y: Math.round(y) } })}
              />
            </span>
          </PropRow>
          <PropRow label={t('大小')}>
            <span className="vs-pair">
              <NumberInput
                label={t('宽')}
                unit="W"
                min={1}
                value={box.width}
                onCommit={(width) => update({ box: { ...box, width: Math.round(width) } })}
              />
              <NumberInput
                label={t('高')}
                unit="H"
                min={1}
                value={box.height}
                onCommit={(height) => update({ box: { ...box, height: Math.round(height) } })}
              />
            </span>
          </PropRow>
          {layer.layer === 'rectangle' && (
            <PropRow label={t('圆角')}>
              <SliderNumber
                label={t('圆角')}
                value={layer.cornerRadiusPx ?? 0}
                min={0}
                max={Math.round(Math.min(box.width, box.height) / 2)}
                step={1}
                unit="px"
                disabled={busy}
                onCommit={(value) => update({ cornerRadiusPx: Math.round(value) })}
              />
            </PropRow>
          )}
          <PropRow label={t('描边')}>
            <span className="vs-pair">
              <Switch
                checked={(layer.strokeWidthPx ?? 0) > 0}
                label={t('描边')}
                disabled={busy}
                onChange={(on) =>
                  update(on ? { strokeColor: layer.strokeColor ?? '#000000', strokeWidthPx: 6 } : { strokeWidthPx: 0 })
                }
              />
              {(layer.strokeWidthPx ?? 0) > 0 && (
                <ColorInput
                  label={t('描边颜色')}
                  value={layer.strokeColor ?? '#000000'}
                  disabled={busy}
                  onCommit={(strokeColor) => update({ strokeColor })}
                />
              )}
            </span>
          </PropRow>
          {(layer.strokeWidthPx ?? 0) > 0 && (
            <PropRow label={t('描边粗细')}>
              <SliderNumber
                label={t('描边粗细')}
                value={layer.strokeWidthPx ?? 0}
                min={0}
                max={60}
                step={1}
                unit="px"
                disabled={busy}
                onCommit={(value) => update({ strokeWidthPx: Math.round(value) })}
              />
            </PropRow>
          )}
        </Section>
      )}
    </>
  );
}
