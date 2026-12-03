// The studio's dialogs: a sheet over the studio (not the whole window) with the app's dialog look and motion.
import { useEffect, useRef, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';

/**
 * The preview shell closes on Escape from a capture listener on window that it re-adds whenever its state changes,
 * so one added later cannot be sure to run first. This one is added once, when the module loads, and hands Escape
 * to whatever the studio has open before the shell sees it.
 */
const escapeClaims: Array<() => void> = [];
if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || event.isComposing || !escapeClaims.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      escapeClaims.at(-1)!();
    },
    true,
  );
}

/** While mounted, Escape calls `onEscape` instead of closing the preview. */
export function useClaimEscape(onEscape: (() => void) | undefined) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  const active = Boolean(onEscape);
  useEffect(() => {
    if (!active) return;
    const claim = () => latest.current?.();
    escapeClaims.push(claim);
    return () => {
      const index = escapeClaims.indexOf(claim);
      if (index >= 0) escapeClaims.splice(index, 1);
    };
  }, [active]);
}

export function StudioDialog({
  title,
  onClose,
  children,
  footer,
  width = 520,
  className,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
}) {
  const { t } = useI18n();
  const card = useRef<HTMLDivElement>(null);
  useClaimEscape(onClose);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    card.current?.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  return (
    <div
      className="vs-dialog-layer"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={`vs-dialog${className ? ` ${className}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={card}
        style={{ width }}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <header className="vs-dialog-head">
          <h2>{title}</h2>
          <button type="button" className="vc-icon-btn" aria-label={t('关闭')} onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="vs-dialog-body">{children}</div>
        {footer && <footer className="vs-dialog-foot">{footer}</footer>}
      </div>
    </div>
  );
}
