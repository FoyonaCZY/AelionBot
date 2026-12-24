import { useEffect, useRef, type RefObject } from 'react';
import { usePreviewFind, usePreviewRuntime } from './preview-runtime';
import { textIndex, textMatches } from './text-index';

const paint = (name: string, ranges: Range[]) => {
  if (ranges.length) CSS.highlights?.set(name, new Highlight(...ranges));
  else CSS.highlights?.delete(name);
};
/** Marks every match; the one being looked at in a colour of its own (::highlight in file-preview.css). */
export function paintMatches(ranges: Range[], at = -1) {
  paint('fp-find', ranges);
  paint('fp-find-now', ranges[at] ? [ranges[at]] : []);
}
/**
 * Ctrl+F over a document shown whole in the page. `reveal` runs before a search, for a viewer that has something
 * folded away; `version` changes with the content, and the search then runs again.
 */
export function useTextFind(root: RefObject<HTMLElement | null>, version: unknown, reveal?: () => void) {
  const runtime = usePreviewRuntime(),
    state = useRef<{ query: string; ranges: Range[]; at: number }>({ query: '', ranges: [], at: -1 });
  const find = (query: string, step: 0 | 1 | -1) => {
    const el = root.current,
      now = state.current;
    if (!el || !query.trim()) {
      state.current = { query: '', ranges: [], at: -1 };
      paintMatches([]);
      runtime?.found(undefined);
      return;
    }
    if (!step || query !== now.query) {
      reveal?.();
      const index = textIndex(el);
      now.ranges = textMatches(index.text, query).map(({ from, to }) => index.range(from, to));
      now.query = query;
      // Start from what is on screen rather than from the top.
      const top = el.closest('[data-scrolls]')?.getBoundingClientRect().top ?? 0;
      now.at = now.ranges.length
        ? Math.max(
            0,
            now.ranges.findIndex((range) => range.getBoundingClientRect().bottom > top),
          )
        : -1;
    } else if (now.ranges.length) now.at = (now.at + step + now.ranges.length) % now.ranges.length;
    paintMatches(now.ranges, now.at);
    showRange(now.ranges[now.at]);
    runtime?.found({ active: now.at + 1, total: now.ranges.length });
  };
  usePreviewFind(find);
  useEffect(() => {
    if (state.current.query) find(state.current.query, 0);
  }, [version]);
  useEffect(() => () => paintMatches([]), []);
}
/** Brings a range into the middle of its scrolling container unless it is already in view. */
function showRange(range: Range | undefined) {
  const owner = range?.startContainer.parentElement,
    view = owner?.closest<HTMLElement>('[data-scrolls]');
  if (!range || !owner || !view) return;
  const box = view.getBoundingClientRect(),
    r = range.getBoundingClientRect();
  view.scrollBy({
    top: r.top < box.top + 40 || r.bottom > box.bottom - 70 ? r.top - box.top - box.height / 3 : 0,
    left: r.left < box.left + 60 || r.right > box.right - 20 ? r.left - box.left - box.width / 3 : 0,
  });
}
