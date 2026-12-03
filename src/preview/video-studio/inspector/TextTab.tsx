// 文字: what a text or caption says and how it looks — font, size, weight, colours, outline, background, alignment,
// spacing and its box on the canvas.
import { useEffect, useRef, useState } from 'react';
import type { VideoTextBox, VideoTextStyle } from '../../../../shared/types/video-studio-types';
import { useI18n } from '../../../i18n';
import { Select } from '../../../ui/Select';
import { ColorInput, NumberInput, PropRow, Section, Segmented, SliderNumber, Switch } from '../fields';
import type { ClipTabProps } from './keyframe-control';

/** Common fonts, Chinese ones first; a font the computer lacks falls back to the system's sans. */
const FONTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'sans-serif', label: '默认无衬线' },
  { id: 'PingFang SC', label: '苹方' },
  { id: 'Hiragino Sans GB', label: '冬青黑体' },
  { id: 'Heiti SC', label: '黑体-简' },
  { id: 'Songti SC', label: '宋体-简' },
  { id: 'Kaiti SC', label: '楷体-简' },
  { id: 'Microsoft YaHei', label: '微软雅黑' },
  { id: 'SimHei', label: '黑体' },
  { id: 'Noto Sans SC', label: 'Noto Sans SC' },
  { id: 'Noto Serif SC', label: 'Noto Serif SC' },
  { id: 'Helvetica Neue', label: 'Helvetica Neue' },
  { id: 'Arial', label: 'Arial' },
  { id: 'Georgia', label: 'Georgia' },
  { id: 'Times New Roman', label: 'Times New Roman' },
  { id: 'Courier New', label: 'Courier New' },
  { id: 'serif', label: '默认衬线' },
  { id: 'monospace', label: '等宽' },
];

const WEIGHTS = [300, 400, 500, 600, 700, 800, 900] as const;

export function TextTab(props: ClipTabProps & { canvas: { width: number; height: number } }) {
  const { t } = useI18n();
  const { clip, applyEdit, busy, canvas } = props;
  const style: VideoTextStyle = clip.textStyle ?? {};
  const box: VideoTextBox = clip.textBox ?? { x: 0, y: 0, width: canvas.width, height: canvas.height };
  const [text, setText] = useState(clip.text ?? '');
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(clip.text ?? '');
  }, [clip.text]);
  const setStyle = (change: Partial<VideoTextStyle>, label = t('文字样式')) =>
    void applyEdit([{ op: 'update_text', clipId: clip.id, style: change }], label);
  const setBox = (change: Partial<VideoTextBox>) =>
    void applyEdit([{ op: 'update_text', clipId: clip.id, box: change }], t('文本框'));
  const commitText = () => {
    if (text !== (clip.text ?? '')) void applyEdit([{ op: 'update_text', clipId: clip.id, text }], t('编辑文字'));
  };
  const font = style.fontFamily ?? 'sans-serif';
  const hasBackground = Boolean(style.backgroundFill) && (style.backgroundOpacity ?? 1) > 0;
  const hasStroke = Boolean(style.stroke) && (style.strokeWidthPx ?? 0) > 0;

  return (
    <>
      <Section title={t('内容')}>
        <textarea
          className="vs-textarea"
          rows={3}
          value={text}
          aria-label={t('文字内容')}
          disabled={busy && !focused.current}
          onFocus={() => {
            focused.current = true;
          }}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => {
            focused.current = false;
            commitText();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </Section>

      <Section title={t('字体')}>
        <PropRow label={t('字体')}>
          <Select
            value={font}
            aria-label={t('字体')}
            disabled={busy}
            onChange={(event) => setStyle({ fontFamily: event.target.value })}
          >
            {!FONTS.some((item) => item.id === font) && <option value={font}>{font}</option>}
            {FONTS.map((item) => (
              <option key={item.id} value={item.id} style={{ fontFamily: item.id }}>
                {t(item.label)}
              </option>
            ))}
          </Select>
        </PropRow>
        <PropRow label={t('字号')}>
          <SliderNumber
            label={t('字号')}
            value={style.fontSizePx ?? 56}
            min={8}
            max={400}
            step={1}
            unit="px"
            disabled={busy}
            onCommit={(value) => setStyle({ fontSizePx: Math.round(value) })}
          />
        </PropRow>
        <PropRow label={t('粗细')}>
          <span className="vs-pair">
            <Select
              value={String(style.fontWeight ?? 700)}
              aria-label={t('粗细')}
              disabled={busy}
              onChange={(event) => setStyle({ fontWeight: Number(event.target.value) })}
            >
              {WEIGHTS.map((weight) => (
                <option key={weight} value={weight}>
                  {weight}
                </option>
              ))}
            </Select>
            <button
              type="button"
              className="vs-style-btn is-italic"
              aria-pressed={style.fontStyle === 'italic'}
              title={t('斜体')}
              aria-label={t('斜体')}
              disabled={busy}
              onClick={() => setStyle({ fontStyle: style.fontStyle === 'italic' ? 'normal' : 'italic' })}
            >
              I
            </button>
          </span>
        </PropRow>
        <PropRow label={t('对齐')}>
          <Segmented
            label={t('对齐')}
            value={style.align ?? 'center'}
            disabled={busy}
            options={[
              { id: 'start', label: t('左') },
              { id: 'center', label: t('中') },
              { id: 'end', label: t('右') },
            ]}
            onChange={(align) => setStyle({ align })}
          />
        </PropRow>
        <PropRow label={t('行高')}>
          <NumberInput
            label={t('行高')}
            unit="px"
            min={0}
            max={1000}
            value={style.lineHeightPx ?? Math.round((style.fontSizePx ?? 56) * 1.25)}
            onCommit={(value) => setStyle({ lineHeightPx: Math.round(value) })}
          />
        </PropRow>
        <PropRow label={t('字距')}>
          <NumberInput
            label={t('字距')}
            unit="px"
            min={-50}
            max={200}
            precision={1}
            value={style.letterSpacingPx ?? 0}
            onCommit={(value) => setStyle({ letterSpacingPx: value })}
          />
        </PropRow>
      </Section>

      <Section title={t('颜色')}>
        <PropRow label={t('文字颜色')}>
          <ColorInput
            label={t('文字颜色')}
            value={style.fill ?? '#ffffff'}
            disabled={busy}
            onCommit={(fill) => setStyle({ fill })}
          />
        </PropRow>
        <PropRow label={t('描边')}>
          <span className="vs-pair">
            <Switch
              checked={hasStroke}
              label={t('描边')}
              disabled={busy}
              onChange={(on) =>
                setStyle(
                  on
                    ? { stroke: style.stroke || '#000000', strokeWidthPx: Math.max(2, style.strokeWidthPx ?? 4) }
                    : { strokeWidthPx: 0 },
                )
              }
            />
            {hasStroke && (
              <ColorInput
                label={t('描边颜色')}
                value={style.stroke ?? '#000000'}
                disabled={busy}
                onCommit={(stroke) => setStyle({ stroke })}
              />
            )}
          </span>
        </PropRow>
        {hasStroke && (
          <PropRow label={t('描边粗细')}>
            <SliderNumber
              label={t('描边粗细')}
              value={style.strokeWidthPx ?? 4}
              min={0}
              max={40}
              step={0.5}
              precision={1}
              unit="px"
              disabled={busy}
              onCommit={(value) => setStyle({ strokeWidthPx: value })}
            />
          </PropRow>
        )}
        <PropRow label={t('背景')}>
          <span className="vs-pair">
            <Switch
              checked={hasBackground}
              label={t('背景')}
              disabled={busy}
              onChange={(on) =>
                setStyle(
                  on
                    ? {
                        backgroundFill: style.backgroundFill || '#000000',
                        backgroundOpacity:
                          style.backgroundOpacity && style.backgroundOpacity > 0 ? style.backgroundOpacity : 0.6,
                        backgroundPaddingPx: style.backgroundPaddingPx ?? 12,
                        backgroundRadiusPx: style.backgroundRadiusPx ?? 8,
                      }
                    : { backgroundOpacity: 0 },
                )
              }
            />
            {hasBackground && (
              <ColorInput
                label={t('背景颜色')}
                value={style.backgroundFill ?? '#000000'}
                disabled={busy}
                onCommit={(backgroundFill) => setStyle({ backgroundFill })}
              />
            )}
          </span>
        </PropRow>
        {hasBackground && (
          <>
            <PropRow label={t('背景不透明度')}>
              <SliderNumber
                label={t('背景不透明度')}
                value={style.backgroundOpacity ?? 1}
                min={0}
                max={1}
                step={0.01}
                display={100}
                unit="%"
                disabled={busy}
                onCommit={(value) => setStyle({ backgroundOpacity: Number(value.toFixed(2)) })}
              />
            </PropRow>
            <PropRow label={t('内边距')}>
              <NumberInput
                label={t('内边距')}
                unit="px"
                min={0}
                max={200}
                value={style.backgroundPaddingPx ?? 0}
                onCommit={(value) => setStyle({ backgroundPaddingPx: Math.round(value) })}
              />
            </PropRow>
            <PropRow label={t('圆角')}>
              <NumberInput
                label={t('圆角')}
                unit="px"
                min={0}
                max={200}
                value={style.backgroundRadiusPx ?? 0}
                onCommit={(value) => setStyle({ backgroundRadiusPx: Math.round(value) })}
              />
            </PropRow>
          </>
        )}
      </Section>

      <Section title={t('文本框')}>
        <PropRow label={t('位置')}>
          <span className="vs-pair">
            <NumberInput label="X" unit="X" value={box.x} onCommit={(x) => setBox({ x: Math.round(x) })} />
            <NumberInput label="Y" unit="Y" value={box.y} onCommit={(y) => setBox({ y: Math.round(y) })} />
          </span>
        </PropRow>
        <PropRow label={t('大小')}>
          <span className="vs-pair">
            <NumberInput
              label={t('宽')}
              unit="W"
              min={8}
              value={box.width}
              onCommit={(width) => setBox({ width: Math.round(width) })}
            />
            <NumberInput
              label={t('高')}
              unit="H"
              min={8}
              value={box.height}
              onCommit={(height) => setBox({ height: Math.round(height) })}
            />
          </span>
        </PropRow>
        <div className="vs-chip-row">
          {(
            [
              ['top', t('顶部')],
              ['middle', t('居中')],
              ['bottom', t('底部')],
            ] as const
          ).map(([where, label]) => (
            <button
              key={where}
              type="button"
              className="vc-btn is-sm is-quiet"
              disabled={busy}
              onClick={() =>
                setBox({
                  x: Math.round((canvas.width - box.width) / 2),
                  y: Math.round(
                    where === 'top'
                      ? canvas.height * 0.08
                      : where === 'middle'
                        ? (canvas.height - box.height) / 2
                        : canvas.height * 0.92 - box.height,
                  ),
                })
              }
            >
              {label}
            </button>
          ))}
        </div>
      </Section>
    </>
  );
}
