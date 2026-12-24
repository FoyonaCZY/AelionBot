import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import type { PreviewPick } from './preview-runtime';

/** Where selected words can be commented on: a document, a source file, a page of a PDF. */
const TEXT = '.fp-paper,.fp-lines,.textLayer';

/** The words selected in the preview, once the pointer is let go. */
export function useTextPick(content: RefObject<HTMLElement | null>, enabled: boolean) {
  const [pick, setPick] = useState<PreviewPick>();
  useEffect(() => {
    if (!enabled) {
      setPick(undefined);
      return;
    }
    let held = false,
      frame = 0;
    const read = () => {
      const selection = getSelection(),
        range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : undefined,
        owner = (node: Node) => (node instanceof Element ? node : node.parentElement),
        from = range && owner(range.startContainer),
        to = range && owner(range.endContainer),
        host = from?.closest(TEXT),
        text = selection?.toString().trim() || '';
      if (!range || !text || !host || !content.current?.contains(host) || !to?.closest(TEXT)) {
        setPick(undefined);
        return;
      }
      const line = (node?: Element | null) => Number(node?.closest<HTMLElement>('[data-line]')?.dataset.line) || 0,
        first = line(from),
        last = line(to);
      setPick({
        text,
        rect: () => (range.startContainer.isConnected ? range.getBoundingClientRect() : undefined),
        ...(first && last ? { lines: { from: Math.min(first, last), to: Math.max(first, last) } } : {}),
      });
    };
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    };
    const down = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.('.fp-pick')) return;
      held = true;
      setPick(undefined);
    };
    const up = () => {
      if (!held) return;
      held = false;
      later();
    };
    const change = () => {
      if (!held) later();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('selectionchange', change);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      document.removeEventListener('selectionchange', change);
    };
  }, [enabled]);
  return pick;
}

/** What can be done with a selection, floating over it. */
export function SelectionBar({
  pick,
  onComment,
  onAsk,
  onCopied,
}: {
  pick: PreviewPick;
  onComment?: () => void;
  onAsk?: () => void;
  onCopied: () => void;
}) {
  const { t } = useI18n(),
    bar = useRef<HTMLDivElement>(null),
    [place, setPlace] = useState<{ x: number; y: number }>();
  useLayoutEffect(() => {
    let frame = 0,
      last = '';
    const follow = () => {
      const node = bar.current,
        box = node?.closest('.fp-content')?.getBoundingClientRect(),
        r = pick.rect();
      if (node && box) {
        const visible = r && r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right,
          width = node.offsetWidth,
          height = node.offsetHeight,
          above = r ? r.top - box.top - height - 8 : 0,
          next = visible
            ? {
                x: Math.max(8, Math.min(box.width - width - 8, r.left - box.left + r.width / 2 - width / 2)),
                y: above >= 6 ? above : Math.min(box.height - height - 8, r.bottom - box.top + 8),
              }
            : undefined,
          key = next ? Math.round(next.x) + ',' + Math.round(next.y) : '';
        if (key !== last) {
          last = key;
          setPlace(next);
        }
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [pick]);
  return (
    <div
      ref={bar}
      className="fp-pick"
      role="toolbar"
      aria-label={t('选中的内容')}
      style={place ? { left: place.x, top: place.y } : { visibility: 'hidden' }}
      // Keeps the selection while a button is pressed.
      onPointerDown={(event) => event.preventDefault()}
    >
      {onComment && (
        <button type="button" onClick={onComment}>
          <PreviewIcon name="comment" />
          {t('评论')}
        </button>
      )}
      {onAsk && (
        <button type="button" onClick={onAsk}>
          <PreviewIcon name="edit" />
          {t('让 Bot 改')}
        </button>
      )}
      <button type="button" onClick={() => void navigator.clipboard.writeText(pick.text).then(onCopied, () => {})}>
        <PreviewIcon name="copy" />
        {t('复制')}
      </button>
    </div>
  );
}
