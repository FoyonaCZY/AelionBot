import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { highlightMessageCode } from '../chat/code-highlight';
import { sourceLanguage } from '../../shared/preview/source-language';
import { useI18n } from '../i18n';
import { ChangeNav } from './ChangeNav';
import { highlightedLines, jsonFolds } from './code-lines';
import { PreviewIcon } from './PreviewIcon';
import { PreviewToolbar } from './PreviewToolbar';
import { useScrollMemory } from './preview-memory';
import { changedRanges } from './text-changes';
import { useTextFind } from './use-text-find';
import './code-preview.css';

/** Lines are drawn in blocks the browser skips while they are far from view. */
const BLOCK = 200;
interface Line {
  /** Counted from 1. */
  n: number;
  text: string;
  html?: string;
  changed?: 'changed' | 'cut';
  fold?: 'open' | 'closed';
  hidden?: number;
}
/** The lines of a file, without the empty one after its last line end. */
const sourceLines = (content: string) => content.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
function readSource(content: string, name: string) {
  const texts = sourceLines(content),
    code = texts.join('\n'),
    language = sourceLanguage(name),
    { html, label } = highlightMessageCode(code, language, 120_000);
  return {
    code,
    texts,
    label,
    html: html ? highlightedLines(html) : undefined,
    folds: language === 'json' ? jsonFolds(code) : new Map<number, number>(),
  };
}
const Block = memo(function Block({ lines, onFold }: { lines: Line[]; onFold: (line: number) => void }) {
  const { t } = useI18n();
  return (
    <div className="fp-line-block" style={{ containIntrinsicBlockSize: `auto ${lines.length * 24}px` }}>
      {lines.map((line) => (
        <div key={line.n} className="fp-line" data-line={line.n} data-changed={line.changed}>
          {line.fold && (
            <button
              type="button"
              className="fp-fold"
              aria-expanded={line.fold === 'open'}
              aria-label={line.fold === 'open' ? t('折叠') : t('展开')}
              onClick={() => onFold(line.n - 1)}
            >
              <PreviewIcon name={line.fold === 'open' ? 'down' : 'right'} />
            </button>
          )}
          {line.html !== undefined ? (
            <code dangerouslySetInnerHTML={{ __html: line.html || '\n' }} />
          ) : (
            <code>{line.text || '\n'}</code>
          )}
          {line.fold === 'closed' && (
            <button type="button" className="fp-folded" onClick={() => onFold(line.n - 1)}>
              {t('{count} 行', { count: line.hidden || 0 })}
            </button>
          )}
        </div>
      ))}
    </div>
  );
});
export function CodePreview({
  id,
  content,
  before,
  name,
  onSeen,
}: {
  id: string;
  content: string;
  /** What the file said when it was last on screen, to mark what changed since. */
  before?: string;
  name: string;
  onSeen?: () => void;
}) {
  const { t } = useI18n();
  const { code, texts, html, folds, label } = useMemo(() => readSource(content, name), [content, name]),
    changes = useMemo(
      () => (before === undefined ? [] : changedRanges(sourceLines(before), sourceLines(content))),
      [before, content],
    );
  const [closed, setClosed] = useState<ReadonlySet<number>>(new Set()),
    [wrap, setWrap] = useState(false),
    [copied, setCopied] = useState(false);
  useEffect(() => setClosed(new Set()), [id]);
  const blocks = useMemo(() => {
    const marks = new Map<number, 'changed' | 'cut'>();
    for (const { from, to } of changes) {
      for (let i = from; i < to; i++) marks.set(i, 'changed');
      if (from === to) marks.set(Math.min(from, texts.length - 1), 'cut');
    }
    const lines: Line[] = [];
    for (let i = 0; i < texts.length; i++) {
      const end = folds.get(i),
        shut = end !== undefined && closed.has(i);
      lines.push({
        n: i + 1,
        text: texts[i],
        html: html?.[i],
        changed: marks.get(i),
        ...(end !== undefined ? { fold: shut ? 'closed' : 'open', hidden: end - i - 1 } : {}),
      });
      if (shut) i = end - 1;
    }
    return Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, i) => lines.slice(i * BLOCK, (i + 1) * BLOCK));
  }, [texts, html, folds, closed, changes]);
  const stage = useRef<HTMLDivElement>(null),
    body = useRef<HTMLDivElement>(null);
  useScrollMemory(stage, id);
  useTextFind(body, code, () => {
    if (closed.size) flushSync(() => setClosed(new Set()));
  });
  const fold = useCallback(
    (line: number) =>
      setClosed((old) => {
        const next = new Set(old);
        if (!next.delete(line)) next.add(line);
        return next;
      }),
    [],
  );
  const showLine = (line: number) => {
    if (closed.size) flushSync(() => setClosed(new Set()));
    body.current?.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'center' });
  };
  return (
    <>
      <PreviewToolbar>
        <ChangeNav
          count={changes.length}
          onShow={(index) => showLine(Math.min(texts.length, changes[index].from + 1))}
          onDismiss={() => onSeen?.()}
        />
        <div className="fp-tools">
          {folds.size > 1 && (
            <button
              type="button"
              // The outermost object stays open, or nothing would be left to see.
              onClick={() => setClosed(closed.size ? new Set() : new Set([...folds.keys()].filter((line) => line > 0)))}
            >
              {closed.size ? t('全部展开') : t('全部折叠')}
            </button>
          )}
          <button type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            {t('自动换行')}
          </button>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(content).then(
                () => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1400);
                },
                () => {},
              )
            }
          >
            {copied ? t('已复制') : t('复制全部')}
          </button>
        </div>
      </PreviewToolbar>
      <div
        ref={stage}
        className="fp-code-stage"
        data-wrap={wrap || undefined}
        data-scrolls
        tabIndex={0}
        role="region"
        aria-label={t('{label} 源码，可滚动查看', { label })}
        style={{ '--digits': String(texts.length).length } as React.CSSProperties}
      >
        <div ref={body} className="fp-lines" data-folds={folds.size ? '' : undefined}>
          {blocks.map((lines, i) => (
            <Block key={i} lines={lines} onFold={fold} />
          ))}
        </div>
      </div>
    </>
  );
}
