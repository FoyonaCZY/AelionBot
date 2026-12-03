// A drag handle between two panels. It moves a CSS length on the studio's root while it is dragged (no re-render)
// and reports the final size once, which the studio keeps in localStorage.
import { useRef } from 'react';
import { useI18n } from '../../i18n';

export interface PanelSizes {
  left: number;
  right: number;
  bottom: number;
}

const STORAGE_KEY = 'aelion.videoStudio.layout';
const DEFAULT_SIZES: PanelSizes = { left: 268, right: 312, bottom: 300 };
const LIMITS: Record<keyof PanelSizes, [number, number]> = { left: [200, 460], right: [260, 480], bottom: [170, 720] };

function clampSize(side: keyof PanelSizes, value: number): number {
  const [min, max] = LIMITS[side];
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function loadSizes(): PanelSizes {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<PanelSizes>;
    return {
      left: clampSize('left', saved.left ?? DEFAULT_SIZES.left),
      right: clampSize('right', saved.right ?? DEFAULT_SIZES.right),
      bottom: clampSize('bottom', saved.bottom ?? DEFAULT_SIZES.bottom),
    };
  } catch {
    return { ...DEFAULT_SIZES };
  }
}

export function saveSizes(sizes: PanelSizes) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sizes));
  } catch {}
}

export function Splitter({
  side,
  rootRef,
  value,
  onCommit,
}: {
  side: keyof PanelSizes;
  rootRef: React.RefObject<HTMLDivElement | null>;
  value: number;
  onCommit: (value: number) => void;
}) {
  const { t } = useI18n();
  const drag = useRef<{ start: number; value: number; next: number } | null>(null);
  const vertical = side === 'bottom';
  const property = `--vs-${side}`;
  const sign = side === 'left' ? 1 : -1;
  return (
    <div
      className={`vs-splitter is-${vertical ? 'row' : 'col'}`}
      role="separator"
      aria-orientation={vertical ? 'horizontal' : 'vertical'}
      aria-label={t('拖动调整面板大小')}
      aria-valuenow={value}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.dragging = '';
        drag.current = { start: vertical ? event.clientY : event.clientX, value, next: value };
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        const delta = (vertical ? event.clientY : event.clientX) - state.start;
        state.next = clampSize(side, state.value + (vertical ? -delta : sign * delta));
        rootRef.current?.style.setProperty(property, `${state.next}px`);
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        drag.current = null;
        delete event.currentTarget.dataset.dragging;
        if (state && state.next !== state.value) onCommit(state.next);
      }}
      onPointerCancel={(event) => {
        drag.current = null;
        delete event.currentTarget.dataset.dragging;
        rootRef.current?.style.setProperty(property, `${value}px`);
      }}
      onDoubleClick={() => onCommit(DEFAULT_SIZES[side])}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 40 : 10;
        const keys: Record<string, number> = vertical
          ? { ArrowUp: step, ArrowDown: -step }
          : { ArrowLeft: -step * sign, ArrowRight: step * sign };
        const delta = keys[event.key];
        if (delta === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        onCommit(clampSize(side, value + delta));
      }}
    />
  );
}
