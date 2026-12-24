import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const CHECK_MS = 60_000;
/** The person has to be away this long: a collection holds the main process, and with it input, for a moment. */
const AWAY_SECONDS = 45;
/** Not worth collecting again before the heap has grown by this much. */
const GROWTH_BYTES = 24 * 1024 * 1024;

type Collect = (options: { type: 'major'; execution: 'async'; flavor: 'last-resort' }) => Promise<void>;
function collector(): Collect {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as Collect;
  setFlagsFromString('--no-expose-gc');
  return collect;
}

/**
 * Gives memory back while nobody is looking. V8 collects as it allocates, so a process that has gone quiet keeps
 * what its last work left behind, often for hours. Returns a stop function.
 */
export function releaseMemoryWhenIdle(
  state: { idleSeconds: () => number; hidden: () => boolean; busy: () => boolean },
  collect: Collect = collector(),
  checkMs = CHECK_MS,
) {
  let after: number | undefined;
  const timer = setInterval(() => {
    if (state.busy() || (!state.hidden() && state.idleSeconds() < AWAY_SECONDS)) return;
    if (after !== undefined && process.memoryUsage().heapUsed < after + GROWTH_BYTES) return;
    after = Infinity;
    void collect({ type: 'major', execution: 'async', flavor: 'last-resort' })
      .catch(() => {})
      .then(() => (after = process.memoryUsage().heapUsed));
  }, checkMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
