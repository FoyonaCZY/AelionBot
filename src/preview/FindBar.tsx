import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import type { PreviewFind, PreviewFound } from './preview-runtime';

/** Ctrl+F for whatever the preview shows. `target` changes when another viewer answers; the search moves to it. */
export function FindBar({
  find,
  target,
  found,
  focusSeq,
  onClose,
}: {
  find: PreviewFind;
  target: number;
  found?: PreviewFound;
  focusSeq: number;
  onClose: () => void;
}) {
  const { t } = useI18n(),
    [query, setQuery] = useState(''),
    input = useRef<HTMLInputElement>(null),
    findRef = useRef(find);
  findRef.current = find;
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSeq]);
  useEffect(() => {
    const timer = setTimeout(() => void findRef.current(query, 0), query ? 90 : 0);
    return () => clearTimeout(timer);
  }, [query, target]);
  useEffect(() => () => void findRef.current('', 0), []);
  const step = (by: 1 | -1) => void findRef.current(query, by);
  return (
    <div
      className="fp-find"
      role="search"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <input
        ref={input}
        type="text"
        value={query}
        placeholder={t('查找')}
        aria-label={t('在文件中查找')}
        spellCheck={false}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          step(event.shiftKey ? -1 : 1);
        }}
      />
      <output aria-live="polite">{query && found ? `${found.active} / ${found.total}` : ''}</output>
      <button
        type="button"
        disabled={!found?.total}
        aria-label={t('上一处')}
        title={t('上一处')}
        onClick={() => step(-1)}
      >
        <PreviewIcon name="up" />
      </button>
      <button
        type="button"
        disabled={!found?.total}
        aria-label={t('下一处')}
        title={t('下一处')}
        onClick={() => step(1)}
      >
        <PreviewIcon name="down" />
      </button>
      <button type="button" aria-label={t('关闭查找')} title={t('关闭查找')} onClick={onClose}>
        <PreviewIcon name="close" />
      </button>
    </div>
  );
}
