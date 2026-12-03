// The inspector's controls: rows of a label and a value, numbers you can type or scrub by dragging their label,
// sliders that preview while they move and commit once let go, colours, switches and keyframe toggles.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { VideoRange } from '../video-controls';
import { Glyph } from './glyphs';

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="vs-section">
      <header className="vs-section-head">
        <h4>{title}</h4>
        {actions ? <div className="vs-section-actions">{actions}</div> : null}
      </header>
      <div className="vs-section-body">{children}</div>
    </section>
  );
}

/** A label and its control on one line; `keyframe` sits at the right end. */
export function PropRow({
  label,
  children,
  keyframe,
  scrub,
  wide,
}: {
  label: string;
  children: ReactNode;
  keyframe?: ReactNode;
  /** Dragging the label sideways changes the value. */
  scrub?: {
    value: number;
    step: number;
    min?: number;
    max?: number;
    onPreview: (value: number) => void;
    onCommit: (value: number) => void;
  };
  /** The control takes the whole row under its label. */
  wide?: boolean;
}) {
  return (
    <div className={`vs-prop${wide ? ' is-wide' : ''}`}>
      {scrub ? <ScrubLabel {...scrub}>{label}</ScrubLabel> : <span className="vs-prop-label">{label}</span>}
      <div className="vs-prop-control">{children}</div>
      {keyframe !== undefined && <div className="vs-prop-key">{keyframe}</div>}
    </div>
  );
}

/** A label that scrubs a number: drag sideways, ⇧ for ten times the step, ⌥ for a tenth. */
function ScrubLabel({
  children,
  value,
  step,
  min = -Infinity,
  max = Infinity,
  onPreview,
  onCommit,
}: {
  children: ReactNode;
  value: number;
  step: number;
  min?: number;
  max?: number;
  onPreview: (value: number) => void;
  onCommit: (value: number) => void;
}) {
  const drag = useRef<{ x: number; start: number; last: number; moved: boolean } | null>(null);
  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  return (
    <span
      className="vs-prop-label is-scrub"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, start: value, last: value, moved: false };
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        const dx = event.clientX - state.x;
        if (!state.moved && Math.abs(dx) < 2) return;
        state.moved = true;
        const unit = step * (event.shiftKey ? 10 : event.altKey ? 0.1 : 1);
        const next = clamp(Number((state.start + Math.round(dx / 2) * unit).toFixed(6)));
        if (next !== state.last) {
          state.last = next;
          onPreview(next);
        }
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        if (state?.moved && state.last !== state.start) onCommit(state.last);
      }}
      onPointerCancel={() => {
        const state = drag.current;
        drag.current = null;
        if (state?.moved) onPreview(state.start);
      }}
    >
      {children}
    </span>
  );
}

/** A number field: type and press Enter (or leave it) to commit; ↑/↓ step it, ⇧ by ten. */
export function NumberInput({
  value,
  onCommit,
  min,
  max,
  step = 1,
  precision = 0,
  unit,
  disabled,
  label,
  width,
}: {
  value: number;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  unit?: string;
  disabled?: boolean;
  label: string;
  width?: number;
}) {
  const format = (next: number) => (Number.isFinite(next) ? next.toFixed(precision) : '');
  const [text, setText] = useState(() => format(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(format(value));
  }, [value, precision]);
  const clamp = (next: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));
  const commit = (raw: string) => {
    const parsed = Number(raw.replace(/[^\d.+-]/g, ''));
    if (!raw.trim() || !Number.isFinite(parsed)) {
      setText(format(value));
      return;
    }
    const next = clamp(parsed);
    setText(format(next));
    if (Math.abs(next - value) > 1e-9) onCommit(next);
  };
  return (
    <span className="vs-number" style={width ? { width } : undefined} data-disabled={disabled || undefined}>
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={text}
        disabled={disabled}
        onFocus={(event) => {
          focused.current = true;
          event.currentTarget.select();
        }}
        onChange={(event) => setText(event.target.value)}
        onBlur={(event) => {
          focused.current = false;
          commit(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(event.currentTarget.value);
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            setText(format(value));
            event.currentTarget.blur();
          } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1);
            const next = clamp(Number((value + delta).toFixed(Math.max(precision, 3))));
            setText(format(next));
            onCommit(next);
          }
        }}
      />
      {unit ? <em>{unit}</em> : null}
    </span>
  );
}

/**
 * A slider with its number beside it. The slider previews while it moves (`onPreview`) and sends one edit when it
 * is let go (`onCommit`); the number commits as typed.
 */
export function SliderNumber({
  value,
  min,
  max,
  step,
  precision = 0,
  unit,
  label,
  onCommit,
  onPreview,
  disabled,
  display,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  precision?: number;
  unit?: string;
  label: string;
  onCommit: (value: number) => void;
  onPreview?: (value: number) => void;
  disabled?: boolean;
  /** Shown value = value × display (percentages of a 0..1 value). */
  display?: number;
}) {
  const [draft, setDraft] = useState<number | undefined>(undefined);
  const shown = draft ?? value;
  const factor = display ?? 1;
  return (
    <span className="vs-slider">
      <VideoRange
        value={shown}
        min={min}
        max={max}
        step={step}
        aria-label={label}
        disabled={disabled}
        onChange={(next) => {
          setDraft(next);
          onPreview?.(next);
        }}
        onCommit={(next) => {
          setDraft(undefined);
          if (Math.abs(next - value) > 1e-9) onCommit(next);
        }}
      />
      <NumberInput
        value={shown * factor}
        min={min * factor}
        max={max * factor}
        step={step * factor}
        precision={precision}
        unit={unit}
        label={label}
        disabled={disabled}
        width={unit ? 64 : 56}
        onCommit={(next) => onCommit(next / factor)}
      />
    </span>
  );
}

/** A colour: the native picker behind a round swatch, with the hex value. Commits a moment after it stops changing. */
export function ColorInput({
  value,
  onCommit,
  label,
  disabled,
}: {
  value: string;
  onCommit: (value: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef(onCommit);
  latest.current = onCommit;
  useEffect(() => setDraft(value), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const hex = /^#[0-9a-f]{6}/i.test(draft) ? draft.slice(0, 7) : '#ffffff';
  return (
    <label className="vs-color" data-disabled={disabled || undefined}>
      <input
        type="color"
        value={hex}
        aria-label={label}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => latest.current(next), 250);
        }}
      />
      <span>{hex.toUpperCase()}</span>
    </label>
  );
}

/** The app's switch (controls.css .plugin-switch). */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="plugin-switch vs-switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

/** Options as a pill segment. */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T | undefined;
  options: ReadonlyArray<{ id: T; label: ReactNode; title?: string }>;
  onChange: (value: T) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <div className="vc-seg is-sm vs-seg" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.id)}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          title={option.title}
          disabled={disabled}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export type KeyframeState = 'off' | 'animated' | 'on';

/** ◆: animate this property. Filled where there is a keyframe at the playhead; the arrows step between them. */
export function KeyframeToggle({
  state,
  onToggle,
  onPrev,
  onNext,
  disabled,
}: {
  state: KeyframeState;
  onToggle: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <span className="vs-keyframe" data-state={state}>
      {state !== 'off' && (
        <button
          type="button"
          className="vs-keyframe-step"
          disabled={!onPrev}
          aria-label={t('上一个关键帧')}
          title={t('上一个关键帧')}
          onClick={onPrev}
        >
          <Glyph name="prev" size={12} />
        </button>
      )}
      <button
        type="button"
        className="vs-keyframe-toggle"
        disabled={disabled}
        aria-pressed={state === 'on'}
        aria-label={state === 'on' ? t('删除关键帧') : t('添加关键帧')}
        title={state === 'off' ? t('添加关键帧（开始动画）') : state === 'on' ? t('删除关键帧') : t('添加关键帧')}
        onClick={onToggle}
      >
        <Glyph name="keyframe" size={12} filled={state === 'on'} />
      </button>
      {state !== 'off' && (
        <button
          type="button"
          className="vs-keyframe-step"
          disabled={!onNext}
          aria-label={t('下一个关键帧')}
          title={t('下一个关键帧')}
          onClick={onNext}
        >
          <Glyph name="next" size={12} />
        </button>
      )}
    </span>
  );
}

/** A quiet empty state inside a panel. */
export function EmptyNote({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="vs-empty-note">
      {icon}
      <span>{children}</span>
    </div>
  );
}
