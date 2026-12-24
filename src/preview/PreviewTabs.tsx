import { useLayoutEffect, useRef } from 'react';
import { FileKindIcon } from '../files/FileAppearance';
import { useI18n } from '../i18n';
import type { PreviewItem } from './FilePreviewContext';
import { PreviewIcon } from './PreviewIcon';

/** The open files, each on a tab, the way a browser shows its pages. */
export function PreviewTabs({
  items,
  index,
  unsaved,
  onSelect,
  onClose,
}: {
  items: PreviewItem[];
  index: number;
  unsaved: (item: PreviewItem) => boolean;
  onSelect: (index: number) => void;
  onClose: (index: number) => void;
}) {
  const { t } = useI18n(),
    strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const show = () => {
      const tab = el.children[index] as HTMLElement | undefined;
      if (!tab) return;
      if (tab.offsetLeft < el.scrollLeft) el.scrollLeft = tab.offsetLeft;
      else if (tab.offsetLeft + tab.offsetWidth > el.scrollLeft + el.clientWidth)
        el.scrollLeft = tab.offsetLeft + tab.offsetWidth - el.clientWidth;
    };
    // Also when the panel gets narrower.
    const observer = new ResizeObserver(show);
    observer.observe(el);
    show();
    return () => observer.disconnect();
  }, [index, items.length]);
  return (
    <div
      ref={strip}
      className="fp-tabs"
      role="tablist"
      aria-label={t('打开的文件')}
      onWheel={(event) => {
        if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
      }}
      onKeyDown={(event) => {
        const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: items.length - 1 }[event.key];
        if (next === undefined || next < 0 || next >= items.length) return;
        event.preventDefault();
        event.stopPropagation();
        onSelect(next);
        strip.current?.children[next]?.querySelector<HTMLElement>('[role=tab]')?.focus();
      }}
    >
      {items.map((item, i) => (
        <div
          key={item.id}
          role="presentation"
          className={`fp-tab ${i === index ? 'selected' : ''}`}
          onAuxClick={(event) => {
            if (event.button === 1) {
              event.preventDefault();
              onClose(i);
            }
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={i === index}
            tabIndex={i === index ? 0 : -1}
            title={item.workspace?.path || item.name}
            onClick={() => onSelect(i)}
          >
            <FileKindIcon
              name={item.videoProjectId ? 'project.mp4' : item.name}
              web={item.id.startsWith('web:')}
              size={15}
            />
            <span>{item.name}</span>
            {unsaved(item) && <i className="fp-tab-unsaved" aria-label={t('未保存')} />}
          </button>
          <button
            type="button"
            className="fp-tab-close"
            aria-label={t('关闭 {name}', { name: item.name })}
            tabIndex={-1}
            onClick={() => onClose(i)}
          >
            <PreviewIcon name="close" />
          </button>
        </div>
      ))}
    </div>
  );
}
