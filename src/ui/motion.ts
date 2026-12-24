import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const prefersReducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** --motion-glide in src/styles/motion.css: a spring that settles without passing its mark. */
const GLIDE =
  'linear(0, 0.064, 0.199, 0.349, 0.489, 0.608, 0.705, 0.781, 0.839, 0.883, 0.916, 0.94, 0.957, 0.97, 0.978, 0.985, 0.989, 0.993, 0.995, 0.996, 1)';
/** How far apart the items of a group arrive (--motion-step), and after how many they stop waiting for each other. */
const STEP_MS = 26,
  STEP_LIMIT = 7;

/** The view-in and fade-in motions of src/styles/motion.css, for content that switches without a mount to start them. */
const SWITCH_IN: Record<'rise' | 'fade', Keyframe[]> = {
  rise: [
    { opacity: 0, translate: '0 10px' },
    { opacity: 1, translate: '0 0' },
  ],
  fade: [{ opacity: 0 }, { opacity: 1 }],
};
const SWITCH_TIMING: KeyframeAnimationOptions = { duration: 380, easing: GLIDE, fill: 'backwards' };

/**
 * Plays the view-in motion each time `key` changes after the first render: on `ref`'s element, or on the elements
 * inside it that match `selector` (`:scope > …` for its own children), looked up once the switch has rendered; they
 * arrive one just after the other. For tabs and pages that switch in place or behind [hidden]; content that remounts
 * can use a CSS animation.
 * `fade` keeps the content in place: a native preview surface is laid out from where its slot is measured.
 */
export function useSwitchMotion(
  ref: RefObject<HTMLElement | null>,
  key: unknown,
  selector?: string,
  motion: 'rise' | 'fade' = 'rise',
) {
  const last = useRef(key),
    running = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    if (Object.is(last.current, key)) return;
    last.current = key;
    for (const animation of running.current) animation.cancel();
    running.current = [];
    const root = ref.current;
    if (!root || prefersReducedMotion()) return;
    const targets = selector ? [...root.querySelectorAll(selector)] : [root];
    running.current = targets.map((target, index) =>
      target.animate(SWITCH_IN[motion], { ...SWITCH_TIMING, delay: Math.min(index, STEP_LIMIT) * STEP_MS }),
    );
  }, [key]);
}

/**
 * Keeps a list continuous while its rows change: when `order` changes, rows that moved glide from where they were and
 * new ones rise in. Rows are told apart by their element, which React keeps for the same key. `offsetTop` is read
 * rather than the painted box, so a row still gliding is not taken for one that moved.
 */
export function useListMotion(ref: RefObject<HTMLElement | null>, order: string) {
  const places = useRef<WeakMap<Element, number>>(undefined);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const before = places.current,
      after = new WeakMap<Element, number>();
    places.current = after;
    const still = !before || prefersReducedMotion();
    let arrived = 0;
    const moves: Array<[HTMLElement, number | undefined]> = [];
    for (const row of root.children) {
      if (!(row instanceof HTMLElement)) continue;
      const top = row.offsetTop,
        was = before?.get(row);
      after.set(row, top);
      if (!still && was !== top) moves.push([row, was === undefined ? undefined : was - top]);
    }
    for (const [row, distance] of moves)
      if (distance === undefined)
        row.animate(SWITCH_IN.rise, { ...SWITCH_TIMING, delay: Math.min(arrived++, STEP_LIMIT) * STEP_MS });
      else row.animate([{ translate: `0 ${distance}px` }, { translate: '0 0' }], { duration: 380, easing: GLIDE });
  }, [order]);
}

/** Longer than a conversation takes to lay itself out and settle at its end. */
const SETTLE_MS = 600;

/**
 * Marks a conversation's message list with data-settled once it has been open for a moment, so that what is added
 * from then on can arrive with a motion while the messages it opened with are simply there. `key` names the
 * conversation; its list is a new element for each.
 */
export function useSettled(ref: RefObject<HTMLElement | null>, key: unknown) {
  useEffect(() => {
    const list = ref.current;
    if (!list) return;
    const timer = setTimeout(() => (list.dataset.settled = ''), SETTLE_MS);
    return () => {
      clearTimeout(timer);
      delete list.dataset.settled;
    };
  }, [key]);
}
