import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Zooms about the pointer: with Ctrl/⌘ and the wheel, a pinch on a trackpad, and — for pictures (`plain`) — the wheel
 * alone. A trackpad's two-finger scroll keeps scrolling; it comes in small steps or sideways, a mouse wheel does not.
 */
export function useWheelZoom(
  view: RefObject<HTMLElement | null>,
  scale: number,
  onZoom: (scale: number) => void,
  { min, max, plain = false, ready = true }: { min: number; max: number; plain?: boolean; ready?: boolean },
) {
  const state = useRef({ scale, onZoom }),
    /** The point of the content under the pointer, to be put back there once the new size is laid out. */
    hold = useRef<{ x: number; y: number; from: number; left: number; top: number }>(undefined);
  state.current = { scale, onZoom };
  useEffect(() => {
    const el = view.current;
    if (!el || !ready) return;
    const wheel = (event: WheelEvent) => {
      const pinch = event.ctrlKey || event.metaKey,
        mouse = event.deltaMode !== 0 || (!event.deltaX && Math.abs(event.deltaY) >= 60);
      if (!pinch && !(plain && mouse)) return;
      event.preventDefault();
      const { scale, onZoom } = state.current,
        lines = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY,
        next = Math.max(min, Math.min(max, scale * Math.exp(-Math.max(-120, Math.min(120, lines)) / 480)));
      if (Math.abs(next - scale) < 0.001) return;
      const box = el.getBoundingClientRect(),
        x = event.clientX - box.left,
        y = event.clientY - box.top;
      hold.current = { x, y, from: scale, left: el.scrollLeft, top: el.scrollTop };
      onZoom(next);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [ready, min, max, plain]);
  useLayoutEffect(() => {
    const el = view.current,
      at = hold.current;
    hold.current = undefined;
    if (!el || !at) return;
    const by = scale / at.from;
    el.scrollLeft = (at.left + at.x) * by - at.x;
    el.scrollTop = (at.top + at.y) * by - at.y;
  }, [scale]);
}
