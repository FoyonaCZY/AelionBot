import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from '../chat/MessageMarkdown';
import { useI18n } from '../i18n';
import { ChangeNav } from './ChangeNav';
import { PreviewIcon } from './PreviewIcon';
import { PreviewToolbar } from './PreviewToolbar';
import { useScrollMemory } from './preview-memory';
import { changedRanges } from './text-changes';
import { useTextFind } from './use-text-find';

const Paper = memo(function Paper({ content }: { content: string }) {
  return <Markdown>{content}</Markdown>;
});
/** The smallest pieces worth marking as changed: list items and table rows, and otherwise whole blocks. */
const pieces = (root: Element) =>
  [...root.children].flatMap((block) =>
    block.matches('ul,ol')
      ? [...block.children]
      : block.querySelector('tr')
        ? [...block.querySelectorAll('tr')]
        : [block],
  );
const words = (piece: Element) => piece.tagName + (piece.textContent || '').replace(/\s+/g, ' ').trim();
const OUTLINE = 'aelion-preview-outline';

export function MarkdownPreview({
  id,
  content,
  before,
  onSeen,
}: {
  id: string;
  content: string;
  /** What the file said when it was last on screen, to mark what changed since. */
  before?: string;
  onSeen?: () => void;
}) {
  const { t } = useI18n(),
    stage = useRef<HTMLDivElement>(null),
    paper = useRef<HTMLElement>(null),
    earlier = useRef<HTMLDivElement>(null);
  const [headings, setHeadings] = useState<Array<{ level: number; text: string; el: HTMLElement }>>([]),
    [current, setCurrent] = useState(0),
    [outline, setOutline] = useState(() => {
      try {
        return localStorage.getItem(OUTLINE) !== 'off';
      } catch {
        return true;
      }
    }),
    [changed, setChanged] = useState<Element[]>([]);
  useScrollMemory(stage, id);
  useTextFind(paper, content);
  useLayoutEffect(() => {
    const found = [...(paper.current?.querySelectorAll<HTMLElement>(':scope > :is(h1,h2,h3,h4)') || [])].filter((el) =>
      el.textContent?.trim(),
    );
    const top = Math.min(...found.map((el) => Number(el.tagName[1])));
    setHeadings(found.map((el) => ({ level: Number(el.tagName[1]) - top, text: el.textContent!.trim(), el })));
  }, [content]);
  // The old version is laid out unseen beside the new one, so what is compared is what people read, not its markup.
  useLayoutEffect(() => {
    if (before === undefined || !paper.current || !earlier.current) {
      setChanged([]);
      return;
    }
    const now = pieces(paper.current),
      marks = changedRanges(pieces(earlier.current).map(words), now.map(words)),
      first: Element[] = [],
      touched: HTMLElement[] = [];
    for (const { from, to } of marks) {
      const part = (from === to ? [now[from] || now[from - 1]] : now.slice(from, to)).filter(Boolean) as HTMLElement[];
      if (!part.length) continue;
      first.push(part[0]);
      for (const piece of part) {
        piece.dataset.changed = from === to ? 'cut' : 'changed';
        touched.push(piece);
      }
    }
    setChanged(first);
    return () => {
      for (const piece of touched) delete piece.dataset.changed;
    };
  }, [before, content]);
  useEffect(() => {
    const view = stage.current;
    if (!view || !headings.length) return;
    const spy = () => {
      const line = view.getBoundingClientRect().top + 90;
      let at = headings.findLastIndex((heading) => heading.el.getBoundingClientRect().top <= line);
      // The last sections may be too short to ever reach the top.
      if (view.scrollTop + view.clientHeight >= view.scrollHeight - 4 && view.scrollTop > 0) at = headings.length - 1;
      setCurrent(Math.max(0, at));
    };
    spy();
    view.addEventListener('scroll', spy, { passive: true });
    return () => view.removeEventListener('scroll', spy);
  }, [headings]);
  const show = (el: Element, block: ScrollLogicalPosition = 'start') =>
    el.scrollIntoView({
      block,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  const toggleOutline = () => {
    setOutline(!outline);
    try {
      localStorage.setItem(OUTLINE, outline ? 'off' : 'on');
    } catch {}
  };
  const listed = headings.length > 2,
    old = useMemo(() => (before === undefined ? null : <Paper content={before} />), [before]);
  return (
    <>
      <PreviewToolbar>
        <ChangeNav
          count={changed.length}
          onShow={(index) => show(changed[index], 'center')}
          onDismiss={() => onSeen?.()}
        />
      </PreviewToolbar>
      <div className="fp-reader">
        {listed && outline && (
          <nav className="fp-outline" aria-label={t('大纲')}>
            <header>
              {t('大纲')}
              <button type="button" aria-label={t('收起大纲')} title={t('收起大纲')} onClick={toggleOutline}>
                <PreviewIcon name="close" />
              </button>
            </header>
            {headings.map((heading, i) => (
              <button
                key={i}
                type="button"
                aria-current={i === current ? 'true' : undefined}
                style={{ paddingInlineStart: 12 + Math.min(heading.level, 3) * 12 }}
                title={heading.text}
                onClick={() => show(heading.el)}
              >
                {heading.text}
              </button>
            ))}
          </nav>
        )}
        {listed && !outline && (
          <button
            type="button"
            className="fp-outline-open"
            aria-label={t('大纲')}
            title={t('大纲')}
            onClick={toggleOutline}
          >
            <PreviewIcon name="outline" />
          </button>
        )}
        <div ref={stage} className="fp-document-stage" data-scrolls tabIndex={0} aria-label={t('文档内容')}>
          <article ref={paper} className="fp-paper markdown">
            <Paper content={content} />
          </article>
        </div>
      </div>
      {old && (
        <div ref={earlier} className="fp-earlier markdown" inert aria-hidden="true">
          {old}
        </div>
      )}
    </>
  );
}
