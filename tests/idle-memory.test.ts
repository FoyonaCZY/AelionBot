import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseMemoryWhenIdle } from '../electron/core/app/idle-memory';

test('memory is given back once while nobody is there, not while they are or a Bot works', async () => {
  const state = { away: 0, hidden: false, busy: false };
  let collected = 0;
  const stop = releaseMemoryWhenIdle(
      { idleSeconds: () => state.away, hidden: () => state.hidden, busy: () => state.busy },
      async () => void collected++,
      5,
    ),
    ticks = () => new Promise((resolve) => setTimeout(resolve, 60));
  await ticks();
  assert.equal(collected, 0, 'someone is at the computer');
  state.busy = state.hidden = true;
  await ticks();
  assert.equal(collected, 0, 'a Bot works');
  state.busy = false;
  await ticks();
  assert.equal(collected, 1, 'and only once while the heap stays as it is');
  stop();
});

test('the collection V8 offers can be asked for', async () => {
  const stop = releaseMemoryWhenIdle({ idleSeconds: () => 999, hidden: () => false, busy: () => false }, undefined, 5);
  await new Promise((resolve) => setTimeout(resolve, 80));
  stop();
});
