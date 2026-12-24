import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { TimelineItem } from '../../shared/chat/activity';
import { REVEAL_MESSAGE_EVENT } from '../chat/reveal-message';

/**
 * How many timeline items render at first, and how many more each time the reader nears the top. Rendering is what
 * opening a chat waits for, so a page is a few screens; short items that do not fill the pane get another.
 */
const TIMELINE_PAGE = 30;
/** Distance from the top, in pixels, at which the earlier items start rendering. */
const GROW_AT = 1200;
/**
 * How long a jump to an earlier message has to get there. The items it renders above first leave the reader at the
 * end, and the scroll event for that must not put them away again.
 */
const REVEAL_MS = 1500;

/**
 * Which part of a long timeline renders: the newest items, a page or as many as fill the pane, and earlier ones as the reader scrolls up
 * or a search jumps to them. While the reader stays among earlier items the window keeps its first item, so new
 * items do not push the page; back at the end it returns to the newest items. Growing keeps what is on screen in
 * place.
 */
export function useTimelineWindow(input: {
  botId: string;
  timeline: TimelineItem[];
  keys: string[];
  pane: RefObject<HTMLElement | null>;
  follow: RefObject<boolean>;
}) {
  const { botId, timeline, keys, pane, follow } = input;
  const [pinned, setPinned] = useState<{ botId: string; key: string }>(),
    [filled, setFilled] = useState({ botId, pages: 1 }),
    pages = filled.botId === botId ? filled.pages : 1;
  const tail = Math.max(0, keys.length - TIMELINE_PAGE * pages),
    pinnedAt = pinned?.botId === botId ? keys.indexOf(pinned.key) : -1,
    start = pinnedAt >= 0 && pinnedAt < tail ? pinnedAt : tail;
  const latest = useRef({ timeline, keys, start, pinned });
  latest.current = { timeline, keys, start, pinned };
  const anchor = useRef<{ element: Element; offset: number }>(undefined);
  const pin = (index: number, keepPlace: boolean) => {
    const element = pane.current;
    anchor.current = undefined;
    if (keepPlace && element) {
      const top = element.getBoundingClientRect().top;
      for (const child of element.children) {
        const box = child.getBoundingClientRect();
        if (box.bottom > top) {
          anchor.current = { element: child, offset: box.top - top };
          break;
        }
      }
    }
    setPinned({ botId, key: latest.current.keys[index] });
  };
  // Items rendered above the reader push the page down unless the browser anchored it already; either way, put the
  // item that was at the top back where it was.
  useLayoutEffect(() => {
    const saved = anchor.current,
      element = pane.current;
    anchor.current = undefined;
    if (!saved || !element || !saved.element.isConnected) return;
    element.scrollTop += saved.element.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset;
  }, [start]);
  // Without enough to scroll, nothing would ever ask for the earlier items. Looked at in the next frame, when the
  // page has been laid out anyway.
  useEffect(() => {
    if (!start) return;
    const frame = requestAnimationFrame(() => {
      const element = pane.current;
      if (element && follow.current && element.scrollHeight - element.clientHeight < GROW_AT)
        setFilled({ botId, pages: pages + 1 });
    });
    return () => cancelAnimationFrame(frame);
  }, [botId, start === 0, pages]);
  const revealedAt = useRef(-REVEAL_MS);
  const onScroll = (element: HTMLElement) => {
    const { start, pinned } = latest.current;
    if (follow.current) {
      if (pinned && performance.now() - revealedAt.current > REVEAL_MS) setPinned(undefined);
    } else if (element.scrollTop < GROW_AT && start > 0) pin(Math.max(0, start - TIMELINE_PAGE), true);
    else if (pinned?.botId !== botId) pin(start, false);
  };
  // A search or a quote jumps to a message: render from a little above it, then ask again so a run process that
  // just rendered unfolds to it.
  const [revealed, setRevealed] = useState<string>();
  useEffect(() => {
    const onReveal = (event: Event) => {
      const id = (event as CustomEvent<string>).detail,
        { timeline, start } = latest.current;
      const index = timeline.findIndex((item) =>
        item.kind === 'message' ? item.id === id : item.messages.some((message) => message.id === id),
      );
      if (index < 0 || index >= start) return;
      follow.current = false;
      revealedAt.current = performance.now();
      pin(Math.max(0, index - 2), false);
      setRevealed(id);
    };
    window.addEventListener(REVEAL_MESSAGE_EVENT, onReveal);
    return () => window.removeEventListener(REVEAL_MESSAGE_EVENT, onReveal);
  }, [botId]);
  useEffect(() => {
    if (!revealed) return;
    setRevealed(undefined);
    window.dispatchEvent(new CustomEvent(REVEAL_MESSAGE_EVENT, { detail: revealed }));
  }, [revealed]);
  return { start, onScroll };
}
