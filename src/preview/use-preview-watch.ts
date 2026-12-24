import { useEffect, useRef } from 'react';
import type { PreviewItem } from './FilePreviewContext';
import type { PreviewFileState } from '../../shared/preview/web-preview';

const EVERY = 1500,
  /** A file still being written settles first; half a page is not a new version. */
  SETTLE = 250;

/** Calls `onChange` when the open workspace file, or for a web page something around it, changes on disk. */
export function usePreviewWatch(item: PreviewItem, onChange: (what: 'file' | 'around') => void) {
  const latest = useRef(onChange);
  latest.current = onChange;
  const botId = item.workspace?.botId,
    path = item.workspace?.path;
  useEffect(() => {
    if (!botId || !path || !window.aelion.previewFileState) return;
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined,
      known: PreviewFileState | null = null;
    const read = () => window.aelion.previewFileState({ botId, path }).catch(() => null);
    const tick = async () => {
      if (document.visibilityState !== 'hidden') {
        let next = await read();
        if (live && known && next && (next.file !== known.file || next.around !== known.around)) {
          for (let i = 0; i < 12 && live; i++) {
            await new Promise((resolve) => setTimeout(resolve, SETTLE));
            const again: PreviewFileState | null = await read();
            const settled = again?.file === next?.file && again?.around === next?.around;
            next = again;
            if (settled) break;
          }
          if (live && next) latest.current(next.file !== known.file ? 'file' : 'around');
        }
        if (next) known = next;
      }
      if (live) timer = setTimeout(() => void tick(), EVERY);
    };
    void tick();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [botId, path]);
}
