import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
/**
 * Puts a viewer's own controls in the panel without moving their state out of the viewer: in the bar floating at the
 * foot of the content, or for a web page, which nothing can float over, in the row above it.
 */
export function PreviewToolbar({ children, place = 'dock' }: { children: ReactNode; place?: 'dock' | 'bar' }) {
  const anchor = useRef<HTMLSpanElement>(null),
    [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHost(
      anchor.current
        ?.closest('.fp-panel')
        ?.querySelector<HTMLElement>(place === 'bar' ? '.fp-bar-slot' : '.fp-dock-slot') || null,
    );
  }, []);
  return (
    <>
      <span hidden ref={anchor} />
      {host && createPortal(children, host)}
    </>
  );
}
