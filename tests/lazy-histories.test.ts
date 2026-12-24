import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { copyHistories, historyLength, historySlots } from '../electron/core/storage/lazy-histories';
import { StateDatabase } from '../electron/core/storage/state-database';
import { Store } from '../electron/core/storage/store';
import { tempDir } from './helpers';

const REST_MS = 60;
const initial = (): any => ({
  version: 1,
  messages: [{ id: 'm1', content: '你好' }],
  conversations: {
    a: Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: '甲 ' + i })),
    b: [{ role: 'user', content: 'b', images: [{ id: 'shot-1' }] }],
  },
  peerContexts: {},
  groupContexts: { 'group:1:a': [{ role: 'user', content: 'g' }] },
});
const inMemory = (histories: any) =>
  [...historySlots(histories)].filter(([, slot]) => slot.list || slot.ref?.deref()).map(([scope]) => scope);
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(done());
};
function reopened(dir: string, restMs?: number) {
  const db = new StateDatabase(dir, restMs);
  return { db, data: db.read()! as any };
}
function saved(t: test.TestContext) {
  const dir = tempDir(t, 'aelion-lazy-'),
    db = new StateDatabase(dir);
  db.write(initial());
  db.close();
  return dir;
}

test('a history is read when it is asked for, and not by listing, copying or saving', (t) => {
  const { db, data } = reopened(saved(t));
  assert.deepEqual(Object.keys(data.conversations), ['a', 'b']);
  assert.equal(historyLength(data.conversations, 'a'), 40);
  const copy = copyHistories(data.conversations);
  delete copy.b;
  db.write(data, 'quick');
  db.write(data, 'full');
  assert.deepEqual([...db.historyImageIds(data)], ['shot-1']);
  assert.deepEqual(inMemory(data.conversations), []);
  assert.deepEqual(data.conversations.a, initial().conversations.a);
  assert.deepEqual(inMemory(data.conversations), ['a']);
  assert.equal(copy.a, data.conversations.a, 'a copy shares the histories');
  assert.deepEqual(Object.keys(data.conversations), ['a', 'b'], 'and has its own scopes');
  assert.equal(data.conversations.missing, undefined);
  db.close();
});

test('changes to read and unread histories are stored, and nothing else is lost', (t) => {
  const dir = saved(t),
    first = reopened(dir);
  first.data.conversations.a.push({ role: 'assistant', content: 'new' });
  (first.data.conversations.c ||= []).push({ role: 'user', content: 'c' });
  delete first.data.groupContexts['group:1:a'];
  first.db.write(first.data, 'quick');
  first.data.conversations.a.splice(5);
  first.db.write(first.data, 'full');
  first.db.close();
  const { db, data } = reopened(dir),
    expected = initial().conversations;
  assert.deepEqual(
    { ...data.conversations },
    { a: expected.a.slice(0, 5), b: expected.b, c: [{ role: 'user', content: 'c' }] },
  );
  assert.deepEqual(Object.keys(data.groupContexts), []);
  db.close();
});

test('a history not in use is let go, and an edit made just before is stored first', async (t) => {
  const dir = saved(t),
    { db, data } = reopened(dir, REST_MS);
  let writes = 0;
  db.onStale = () => {
    writes++;
    db.write(data, 'quick');
  };
  const slot = () => new Map(historySlots(data.conversations)).get('a')!;
  data.conversations.a[2].content = 'edited in place';
  await until(() => !slot().list);
  assert.ok(writes > 0, 'the check found the edit');
  assert.equal(data.conversations.a[2].content, 'edited in place');
  db.close();
  const again = reopened(dir);
  assert.equal(again.data.conversations.a[2].content, 'edited in place');
  again.db.close();
});

test('whoever still holds a history that was let go keeps editing the only copy', async (t) => {
  const dir = saved(t),
    { db, data } = reopened(dir, REST_MS),
    held = data.conversations.a,
    slot = new Map(historySlots(data.conversations)).get('a')!;
  await until(() => !slot.list);
  held.push({ role: 'user', content: 'late' });
  held[0].content = 'changed';
  db.write(data, 'quick');
  assert.equal(data.conversations.a, held);
  db.close();
  const again = reopened(dir);
  assert.equal(again.data.conversations.a.length, 41);
  assert.equal(again.data.conversations.a[0].content, 'changed');
  assert.equal(again.data.conversations.a[40].content, 'late');
  again.db.close();
});

test('the copy written on exit holds the whole state', (t) => {
  const dir = saved(t),
    { db } = reopened(dir),
    file = join(dir, 'state.json');
  db.exportJson(file);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), initial());
  db.close();
});

test('a store repairs an unfinished tool call when it first reads that history', (t) => {
  const dir = tempDir(t, 'aelion-lazy-store-'),
    first = new Store(dir, { incremental: true }),
    botId = first.data.bots[0].id,
    call = { id: 'call-1', type: 'function' as const, function: { name: 'file_read', arguments: '{}' } };
  first.data.conversations[botId] = [
    { role: 'user', content: 'read it' },
    { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'user', content: 'and then' },
  ] as any;
  first.close();
  const store = new Store(dir, { incremental: true });
  assert.deepEqual(inMemory(store.data.conversations), []);
  const history = store.data.conversations[botId];
  assert.equal(history[2].role, 'tool');
  assert.equal(history[2].tool_call_id, 'call-1');
  store.close();
  const again = new Store(dir, { incremental: true });
  assert.equal(again.data.conversations[botId].length, 4);
  again.close();
});

test('the event log keeps its end when it grows too large', (t) => {
  const dir = tempDir(t, 'aelion-journal-'),
    file = join(dir, 'events.jsonl'),
    line = JSON.stringify({ type: 'old', payload: 'x'.repeat(990) }) + '\n';
  writeFileSync(file, line.repeat(9000));
  const store = new Store(dir, { incremental: true });
  store.journal('new', { n: 1 });
  store.journal('new', { n: 2 });
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  assert.ok(statSync(file).size < 3 * 1024 * 1024);
  assert.ok(lines.every((text) => JSON.parse(text).type));
  assert.equal(JSON.parse(lines.at(-1)!).payload.n, 2);
  store.close();
  assert.ok(existsSync(join(dir, 'state.json')));
});

test('only the latest usage records keep their prompt cache details', (t) => {
  const store = new Store(tempDir(t, 'aelion-usage-'), { incremental: true });
  for (let i = 0; i < 230; i++)
    store.recordUsage({ id: 'u' + i, purpose: 'foreground', model: 'm', time: '', requestCache: {} as any });
  const kept = store.data.modelUsage!.filter((record) => record.requestCache);
  assert.equal(kept.length, 200);
  assert.equal(kept[0].id, 'u30');
  assert.equal(store.data.modelUsage!.length, 230);
  store.close();
});
