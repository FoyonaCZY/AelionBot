import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import { PreviewPicker } from './PreviewPicker';

const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
/** − 100% + : one zoom control for pictures, PDF pages and web pages. The number opens the presets. */
export function ZoomControl({
  scale,
  min,
  max,
  fits = [],
  fit,
  disabled,
  onZoom,
  onFit,
}: {
  scale: number;
  min: number;
  max: number;
  /** Ways to fit the window, above the percentages; `fit` is the one in use. */
  fits?: Array<{ value: string; label: string }>;
  fit?: string;
  disabled?: boolean;
  onZoom: (scale: number) => void;
  onFit?: (value: string) => void;
}) {
  const { t } = useI18n(),
    percent = Math.round(scale * 100),
    steps = STEPS.filter((step) => step >= min && step <= max);
  return (
    <div className="fp-tools fp-zoom">
      <button
        type="button"
        disabled={disabled || scale <= min + 0.001}
        aria-label={t('缩小')}
        title={t('缩小')}
        onClick={() => onZoom(steps.findLast((step) => step < scale - 0.005) ?? min)}
      >
        <PreviewIcon name="minus" />
      </button>
      <PreviewPicker
        className="fp-zoom-picker"
        label={t('显示比例')}
        disabled={disabled}
        value={fit || String(percent)}
        shown={percent + '%'}
        options={[
          ...fits,
          ...(fit || steps.some((step) => Math.round(step * 100) === percent)
            ? []
            : [{ value: String(percent), label: percent + '%' }]),
          ...steps.map((step) => ({ value: String(Math.round(step * 100)), label: Math.round(step * 100) + '%' })),
        ]}
        onChange={(value) =>
          fits.some((entry) => entry.value === value) ? onFit?.(value) : onZoom(Number(value) / 100)
        }
      />
      <button
        type="button"
        disabled={disabled || scale >= max - 0.001}
        aria-label={t('放大')}
        title={t('放大')}
        onClick={() => onZoom(steps.find((step) => step > scale + 0.005) ?? max)}
      >
        <PreviewIcon name="plus" />
      </button>
    </div>
  );
}
