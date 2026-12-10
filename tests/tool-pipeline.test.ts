import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Harness } from '../electron/core/agent/harness';
import { HostComputer } from '../electron/core/host/host';
import { HostApprovals } from '../electron/core/host/host-approvals';
import { Interactions } from '../electron/core/agent/interactions';
import { CommandPermissions } from '../electron/core/host/command-permissions';
import { Store } from '../electron/core/storage/store';
import type { ModelClient } from '../electron/core/model/model';
import type { VmController } from '../electron/core/vm/vm';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
};

test('independent tool calls in one turn overlap while later serial work waits', async (t) => {
  const parent = realpathSync.native(tmpdir()),
    root = mkdtempSync(join(parent, 'aelion-parallel-')),
    project = join(root, 'project'),
    store = new Store(join(root, 'data'));
  mkdirSync(project);
  writeFileSync(join(project, 'a.txt'), 'A');
  writeFileSync(join(project, 'b.txt'), 'B');
  const interactions = new Interactions(() => {});
  const policy = new HostApprovals(
    store,
    new CommandPermissions(join(store.dir, 'rules.json')),
    async () => ({ decision: 'allow', reason: 'fixture' }),
    {
      homeDir: root,
      defaultModel: () => ({ baseUrl: 'http://localhost', model: 'fixture', hasKey: false, contextTokens: 32000 }),
    },
  );
  interactions.setHostPolicy(policy);
  policy.set({ kind: 'bot', id: store.data.bots[0].id }, 'full');
  const host = new HostComputer({ dataDir: store.dir, homeDir: root, projectDir: project }, interactions);
  t.after(() => {
    host.dispose();
    interactions.dispose();
    store.close();
    assert.equal(dirname(resolve(root)), parent);
    rmSync(root, { recursive: true, force: true });
  });
  const started: string[] = [],
    gate = deferred<void>();
  const original = host.readFile.bind(host);
  host.readFile = async (...args) => {
    started.push(String(args[2].path));
    if (started.length === 1) await gate.promise;
    return original(...args);
  };
  let modelCalls = 0;
  const model = {
    complete: async () =>
      ++modelCalls === 1
        ? {
            content: '',
            calls: [
              {
                id: 'a',
                type: 'function',
                function: { name: 'file_read', arguments: JSON.stringify({ path: 'a.txt', reason: 'read a' }) },
              },
              {
                id: 'b',
                type: 'function',
                function: { name: 'file_read', arguments: JSON.stringify({ path: 'b.txt', reason: 'read b' }) },
              },
            ],
            finishReason: 'tool_calls',
          }
        : { content: '已并行读取', calls: [], finishReason: 'stop' },
  } as unknown as ModelClient;
  const harness = new Harness(
    store,
    {} as VmController,
    model,
    () => {},
    undefined,
    undefined,
    undefined,
    host,
    interactions,
  );
  const pending = harness.run(store.data.bots[0].id, '同时读两个文件', { workspaceDir: project });
  for (let i = 0; i < 40 && started.length < 2; i++) await flush();
  assert.deepEqual(started, ['a.txt', 'b.txt']);
  gate.resolve();
  await pending;
  assert.equal(store.data.runs[0].status, 'completed');
  assert.equal(
    store.data.runs[0].executions?.filter((entry) => entry.tool === 'file_read' && entry.status === 'succeeded').length,
    2,
  );
});
