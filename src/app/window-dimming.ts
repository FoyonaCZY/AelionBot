import { useEffect } from 'react';

// Chat text and the composer change many times a second and never paint under the caption buttons.
const UNRELATED = '.messages, [contenteditable="true"]';
/** The least time between two looks at the page. */
const LOOK_EVERY_MS = 120;
/** Dialogs and pages over the whole window, while they are not on their way out. */
const DIALOGS =
  ':is(dialog[open], .modal-backdrop, .group-editor-layer, .scheduled-layer, .plugins-layer, .peer-chat-layer):not([data-leaving] *)';
const unrelated = (node: EventTarget | Node | null) =>
  Boolean((node instanceof Element ? node : node instanceof Node ? node.parentElement : null)?.closest(UNRELATED));

// Derive the native titlebar state from all mounted dialogs. A nested dialog
// closing must not restore the titlebar while its parent is still visible.
export function useWindowDimming() {
  useEffect(() => {
    let previous = '',
      frame = 0,
      lookedAt = -LOOK_EVERY_MS,
      timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      // A dialog animating out (Presence) no longer counts; its backdrop already fades.
      const dimmed = Boolean(document.querySelector('[aria-modal="true"]:not([data-leaving] *)'));
      // For style sheets, which would otherwise each have to ask the page (see usePageState).
      const over = Boolean(document.querySelector(DIALOGS));
      if (over !== 'dialog' in document.body.dataset) document.body.toggleAttribute('data-dialog', over);
      let color = [247, 247, 247];
      // Native caption buttons sit on a transparent overlay. Sample the backdrop at
      // their location (modal opacities, nested layers) so their symbols stay legible.
      for (const element of document.elementsFromPoint(Math.max(0, window.innerWidth - 80), 18).reverse()) {
        const style = getComputedStyle(element),
          rgba = style.backgroundColor
            .match(/^rgba?\(([^)]+)\)$/)?.[1]
            .split(/[,\s/]+/)
            .filter(Boolean)
            .map(Number);
        if (!rgba || rgba.length < 3) continue;
        const alpha = (rgba[3] ?? 1) * Number(style.opacity);
        color = color.map((base, index) => rgba[index] * alpha + base * (1 - alpha));
      }
      const hex =
          '#' +
          color
            .map((value) =>
              Math.round(Math.max(0, Math.min(255, value)))
                .toString(16)
                .padStart(2, '0'),
            )
            .join(''),
        key = dimmed + hex;
      if (previous === key) return;
      previous = key;
      void window.aelion.setWindowDimmed?.(dimmed, hex).catch(() => {});
    };
    // Reading what paints at a point lays the page out, so look once per frame, when the frame lays it out anyway,
    // rather than in the middle of every DOM change.
    const schedule = () => {
      // A working Bot changes the page several times a second; a dialog comes after a pause and is seen at once.
      const wait = lookedAt + LOOK_EVERY_MS - performance.now();
      if (wait > 0) {
        timer ??= setTimeout(() => {
          timer = undefined;
          schedule();
        }, wait);
        return;
      }
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        lookedAt = performance.now();
        sync();
      });
    };
    const observer = new MutationObserver((records) => {
      if (!records.every((record) => unrelated(record.target))) schedule();
    });
    const onMotionEnd = (event: Event) => {
      if (!unrelated(event.target)) schedule();
    };
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-modal', 'class', 'style', 'data-leaving', 'open'],
    });
    window.addEventListener('resize', schedule);
    window.addEventListener('aelion-appearance-change', schedule);
    document.addEventListener('transitionend', onMotionEnd, true);
    document.addEventListener('animationend', onMotionEnd, true);
    sync();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('aelion-appearance-change', schedule);
      document.removeEventListener('transitionend', onMotionEnd, true);
      document.removeEventListener('animationend', onMotionEnd, true);
      void window.aelion.setWindowDimmed?.(false).catch(() => {});
    };
  }, []);
}
