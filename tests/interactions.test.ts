import test from 'node:test';
import assert from 'node:assert/strict';
import { settle, until } from './helpers';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Store } from '../electron/core/storage/store';
import { Harness } from '../electron/core/agent/harness';
import { HostComputer } from '../electron/core/host/host';
import { Interactions, respondToInteraction } from '../electron/core/agent/interactions';
import { HostDesktop } from '../electron/core/host/desktop/host-desktop';
import type { DesktopDriver } from '../electron/core/host/desktop/desktop-helper';
import type { HostComputerSettings } from '../shared/types/permission-types';
import { ComputerController } from '../electron/core/vm/computer';
import type { ModelClient } from '../electron/core/model/model';
import type { VmController } from '../electron/core/vm/vm';
import type { Integrations } from '../electron/core/extensions/integrations';
import type { ToolCall, WireMessage } from '../shared/types/core';

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'aelion-human-test-')),
    store = new Store(root),
    interactions = new Interactions(() => {});
  t.after(() => {
    interactions.dispose();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(basename(root).startsWith('aelion-human-test-'));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, store, interactions };
}

test('refusing a host operation skips later calls, returns the denial to the model and keeps tool-call history complete', async (t) => {
  const { root, store, interactions } = fixture(t),
    bot = store.data.bots[0],
    host = new HostComputer({ dataDir: root, homeDir: root, projectDir: root }, interactions);
  const files = [join(root, 'one.txt'), join(root, 'two.txt')];
  let modelCalls = 0;
  const calls: ToolCall[] = files.map((path, index) => ({
    id: `call-${index}`,
    type: 'function',
    function: {
      name: 'file_write',
      arguments: JSON.stringify({ path, content: 'must not be written', reason: '测试' }),
    },
  }));
  const model = {
    complete: async (messages: WireMessage[]) => {
      modelCalls++;
      if (messages.some((message) => message.role === 'tool' && (message.content || '').includes('"denied":true')))
        return { content: '拒绝已记录，未写入文件。', finishReason: 'stop', calls: [] };
      return { content: '准备保存', finishReason: 'tool_calls', calls };
    },
  } as unknown as ModelClient;
  const run = new Harness(
    store,
    {} as VmController,
    model,
    () => {},
    undefined,
    undefined,
    undefined,
    host,
    interactions,
  ).run(bot.id, '保存文件');
  await until(() => interactions.snapshot().length === 1);
  assert.ok(files.every((file) => !existsSync(file)));
  interactions.approve(interactions.snapshot()[0].id, false);
  await run;
  assert.equal(modelCalls, 2);
  assert.ok(files.every((file) => !existsSync(file)));
  assert.equal(store.data.runs[0].status, 'completed');
  assert.ok(store.data.messages.some((message) => message.operationDenial));
  const answered = store.data.conversations[bot.id]
    .filter((message) => message.role === 'tool')
    .map((message) => message.tool_call_id);
  assert.deepEqual(answered, ['call-0', 'call-1']);
  assert.equal(interactions.snapshot().length, 0);
});

test('enabled MCP discovery does not request repeated permission', async (t) => {
  const { root, store, interactions } = fixture(t);
  let dispatched = 0,
    modelCalls = 0;
  const mcp = {
    hostPermission: () => ({ server: 'local', command: 'node fixture.mjs', cwd: root }),
    listTools: async () => {
      dispatched++;
      return { tools: [] };
    },
  };
  const model = {
    complete: async () =>
      ++modelCalls === 1
        ? {
            content: '检查工具',
            finishReason: 'tool_calls',
            calls: [
              { id: 'list', type: 'function', function: { name: 'mcp_list_tools', arguments: '{"server":"local"}' } },
            ],
          }
        : { content: '已完成', finishReason: 'stop', calls: [] },
  } as unknown as ModelClient;
  const run = new Harness(
    store,
    {} as VmController,
    model,
    () => {},
    undefined,
    undefined,
    { mcp: { context: () => ({ tools: [], prompt: '' }), ...mcp } } as unknown as Integrations,
    undefined,
    interactions,
  ).run(store.data.bots[0].id, '检查本机 MCP');
  await run;
  assert.equal(interactions.snapshot().length, 0);
  assert.equal(dispatched, 1);
  assert.equal(store.data.runs[0].status, 'completed');
});

test('registered skill reads are available without host permission', async (t) => {
  const { root, store, interactions } = fixture(t);
  let modelCalls = 0;
  const reads: string[] = [];
  const skills = {
    list: () => [
      { id: 'private', name: 'private', description: '应用内技能', body: '', botId: store.data.bots[0].id },
      { id: 'external', name: 'external', description: '外部技能', body: '' },
    ],
    externalPath: (_botId: string, id: string) => (id === 'external' ? join(root, 'external', 'SKILL.md') : undefined),
    read: (_botId: string, id: string) => {
      reads.push(id);
      return { name: id, body: 'fixture skill' };
    },
  };
  Object.assign(skills, { observeRead: () => {} });
  const ids = ['private', 'external', 'external'];
  const model = {
    complete: async () => {
      const index = modelCalls++;
      return index < ids.length
        ? {
            content: '读取技能',
            finishReason: 'tool_calls',
            calls: [
              {
                id: `read-${index}`,
                type: 'function',
                function: { name: 'skill_read', arguments: JSON.stringify({ id: ids[index] }) },
              },
            ],
          }
        : { content: '已完成', finishReason: 'stop', calls: [] };
    },
  } as unknown as ModelClient;
  const run = new Harness(
    store,
    {} as VmController,
    model,
    () => {},
    undefined,
    undefined,
    { skills, mcp: { context: () => ({ tools: [], prompt: '' }) } } as unknown as Integrations,
    undefined,
    interactions,
  ).run(store.data.bots[0].id, '读取技能');
  await run;
  assert.equal(interactions.snapshot().length, 0);
  assert.deepEqual(reads, ['private', 'external', 'external']);
  assert.equal(store.data.runs[0].status, 'completed');
});

test('MCP mutations still wait for approval and refusal prevents dispatch', async (t) => {
  const { store, interactions } = fixture(t);
  let dispatched = 0,
    modelCalls = 0;
  const mcp = {
    inspectCall: async () => ({
      fingerprint: 'fixture',
      permission: { operation: 'mcp', server: 'remote', tool: 'write', reason: '写入资源' },
    }),
    call: async () => {
      dispatched++;
      return {};
    },
  };
  const model = {
    complete: async (messages: WireMessage[]) => {
      modelCalls++;
      if (messages.some((message) => message.role === 'tool' && (message.content || '').includes('"denied":true')))
        return { content: '远程写入已被拒绝。', finishReason: 'stop', calls: [] };
      return {
        content: '',
        finishReason: 'tool_calls',
        calls: [
          {
            id: 'write',
            type: 'function',
            function: {
              name: 'mcp_call',
              arguments: JSON.stringify({ server: 'remote', name: 'write', arguments: { value: 'fixture' } }),
            },
          },
        ],
      };
    },
  } as unknown as ModelClient;
  const pending = new Harness(
    store,
    {} as VmController,
    model,
    () => {},
    undefined,
    undefined,
    { mcp: { context: () => ({ tools: [], prompt: '' }), ...mcp } } as unknown as Integrations,
    undefined,
    interactions,
  ).run(store.data.bots[0].id, '更新资源');
  await until(() => interactions.snapshot().length === 1);
  assert.equal(dispatched, 0);
  interactions.approve(interactions.snapshot()[0].id, false);
  await pending;
  assert.equal(dispatched, 0);
  assert.equal(modelCalls, 2);
  assert.equal(store.data.runs[0].status, 'completed');
});

test('VM assistance pauses through takeover and resumes only with a fresh observed screenshot', async (t) => {
  const { store, interactions } = fixture(t);
  let calls = 0,
    screenshots = 0,
    held = false;
  const state = { manualControl: false };
  const image = { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', width: 1280, height: 800 };
  const computer = {
    stateFor: () => state,
    reserveForHuman: () => {
      held = true;
    },
    clearHumanHold: () => {
      held = false;
    },
    release: () => {
      held = false;
    },
    execute: async () => {
      assert.equal(state.manualControl, false);
      screenshots++;
      return { action: 'screenshot', message: 'fresh', screenshot: image };
    },
  } as unknown as ComputerController;
  const model = {
    complete: async (messages: WireMessage[]) => {
      calls++;
      if (calls === 1)
        return {
          content: '这里需要你登录',
          finishReason: 'tool_calls',
          calls: [
            {
              id: 'human',
              type: 'function',
              function: { name: 'request_user_control', arguments: '{"reason":"请完成网页登录，然后交还控制"}' },
            },
          ],
        };
      assert.ok(messages.some((message) => message.images?.[0].id === image.id));
      return { content: '已看到交还后的画面', finishReason: 'stop', calls: [] };
    },
  } as unknown as ModelClient;
  const run = new Harness(
    store,
    {} as VmController,
    model,
    () => {},
    computer,
    undefined,
    undefined,
    undefined,
    interactions,
  ).run(store.data.bots[0].id, '处理需要登录的网站');
  await until(() => interactions.snapshot().length === 1);
  const request = interactions.snapshot()[0];
  assert.equal(held, true);
  assert.equal(calls, 1);
  assert.equal(screenshots, 0);
  assert.throws(() => interactions.completeTakeover(request.id), { code: 'interaction.takeover_not_active' });
  state.manualControl = true;
  interactions.startTakeover(request.id);
  await settle();
  assert.equal(calls, 1);
  assert.equal(screenshots, 0);
  state.manualControl = false;
  interactions.completeTakeover(request.id);
  await run;
  assert.equal(calls, 2);
  assert.equal(screenshots, 1);
  assert.equal(held, false);
  assert.equal(store.data.runs[0].status, 'completed');
});

test('human reservations and takeover requests remain independent for each Bot', async (t) => {
  const { root } = fixture(t);
  const computer = new ComputerController({ state: { status: 'ready' } } as VmController, root, () => {});
  computer.reserveForHuman('first');
  computer.setManual('first', true);
  computer.reserveForHuman('other');
  assert.equal(computer.stateFor('other').ownerBotId, 'other');
  computer.setManual('first', false);
  assert.equal(computer.stateFor('first').ownerBotId, 'first');
  computer.clearHumanHold('first');
  computer.release('first');
  assert.equal(computer.stateFor('other').ownerBotId, 'other');
  const interactions = new Interactions(() => {}),
    signal = new AbortController().signal;
  const requests = [
    interactions.requestTakeover('first', 'r1', '登录', false, signal),
    interactions.requestTakeover('other', 'r2', '确认', false, signal),
  ];
  assert.equal(interactions.snapshot().length, 2);
  for (const request of interactions.snapshot()) {
    interactions.startTakeover(request.id);
    interactions.completeTakeover(request.id);
  }
  await Promise.all(requests);
});

test('cancelling a paused run withdraws its request and never resumes the model', async (t) => {
  const { root, store, interactions } = fixture(t),
    host = new HostComputer({ dataDir: root, homeDir: root, projectDir: root }, interactions);
  let calls = 0;
  const model = {
    complete: async () => {
      calls++;
      return {
        content: '保存',
        finishReason: 'tool_calls',
        calls: [
          {
            id: 'write',
            type: 'function',
            function: {
              name: 'file_write',
              arguments: JSON.stringify({ path: join(root, 'cancelled.txt'), content: 'no', reason: '测试' }),
            },
          },
        ],
      };
    },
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
    ),
    bot = store.data.bots[0];
  const run = harness.run(bot.id, '保存');
  await until(() => interactions.snapshot().length === 1);
  harness.cancel(bot.id);
  await run;
  assert.equal(calls, 1);
  assert.equal(interactions.snapshot().length, 0);
  assert.equal(existsSync(join(root, 'cancelled.txt')), false);
  assert.equal(store.data.runs[0].status, 'cancelled');
});
test('host Computer Use asks once per task under the permission mode, shows the model the window, and frees the computer when the run ends', async (t) => {
  const { root, store, interactions } = fixture(t),
    bot = store.data.bots[0],
    host = new HostComputer({ dataDir: root, homeDir: root, projectDir: root }, interactions);
  t.after(() => host.dispose());
  let settings: HostComputerSettings = { enabled: true },
    captures = 0,
    looks = 0;
  const window = {
    id: 7,
    title: '表格',
    className: 'X',
    pid: 7,
    exe: 'C:\\Apps\\Sheets\\Sheets.exe',
    name: 'Sheets',
    minimized: false,
    foreground: true,
    elevated: false,
    x: 0,
    y: 0,
    width: 800,
    height: 600,
  };
  const driver = {
    status: async () => ({ elevated: false }),
    window: async () => window,
    capture: async () => {
      captures++;
      return { ...window, originX: 0, originY: 0, scale: 1, imageWidth: 800, imageHeight: 600 };
    },
    dispose: () => {},
  } as unknown as DesktopDriver;
  const desktop = new HostDesktop({
    driver,
    imageDir: root,
    settings: { read: () => settings, write: (next) => void (settings = next) },
    requestAccess: (botId, runId, signal, first) =>
      interactions.permission(
        botId,
        runId,
        { operation: 'computer_use', reason: '操作这台电脑上的应用', tool: 'host_computer', arguments: { ...first } },
        signal,
      ),
    running: (runId) => store.data.runs.some((run) => run.id === runId && run.status === 'running'),
    changed: () => {},
    platform: 'win32',
    ownExe: 'C:\\Aelion\\AelionBot.exe',
  });
  const offered: string[][] = [],
    observed: string[] = [];
  const model = {
    complete: async (messages: WireMessage[], tools: Array<{ function: { name: string } }>) => {
      offered.push(tools.map((tool) => tool.function.name));
      const seen = messages.find((message) => message.images?.length);
      if (seen) observed.push(seen.content || '');
      if (looks-- > 0)
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: 'look-' + looks,
              type: 'function',
              function: { name: 'host_computer', arguments: '{"action":"get_window_state","window":7}' },
            },
          ],
        };
      return { content: '看完了', finishReason: 'stop', calls: [] };
    },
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
  harness.setHostDesktop(desktop);
  // Two looks in one task: the user is asked before the first and not again.
  looks = 2;
  const first = harness.run(bot.id, '看看我的表格');
  await until(() => interactions.snapshot().length === 1);
  const request = interactions.snapshot()[0];
  assert.equal(request.kind, 'host_permission');
  assert.equal(request.kind === 'host_permission' && request.details.operation, 'computer_use');
  assert.deepEqual(request.kind === 'host_permission' && request.details.arguments, {
    action: 'get_window_state',
  });
  assert.equal(captures, 0);
  assert.deepEqual(desktop.current, { botId: bot.id, runId: store.data.runs[0].id });
  assert.throws(() =>
    respondToInteraction(interactions, {} as ComputerController, { id: request.id, action: 'allow-always' }),
  );
  respondToInteraction(interactions, {} as ComputerController, { id: request.id, action: 'allow' });
  await first;
  assert.equal(captures, 2);
  assert.equal(interactions.snapshot().length, 0);
  assert.ok(offered[0].includes('host_computer'));
  assert.match(observed[0], /本机窗口观察数据：observationId=.+窗口 7，图像尺寸 800×600/);
  assert.equal(store.data.runs[0].status, 'completed');
  assert.equal(desktop.current, undefined);
  // The next task asks again; refused, it is not asked a second time and nothing is captured.
  looks = 2;
  const second = harness.run(bot.id, '再看一次');
  await until(() => interactions.snapshot().length === 1);
  respondToInteraction(interactions, {} as ComputerController, { id: interactions.snapshot()[0].id, action: 'deny' });
  await second;
  assert.equal(captures, 2);
  assert.equal(interactions.snapshot().length, 0);
  assert.equal(desktop.current, undefined);
  // Full access in this session: the task starts without anyone being asked.
  interactions.setHostPolicy({
    assess: () => ({ kind: 'allow', mode: 'full', source: 'full', reason: '' }),
    review: async () => ({ decision: 'ask', reason: '' }),
  } as any);
  looks = 1;
  await harness.run(bot.id, '第三次');
  assert.equal(captures, 3);
  assert.equal(interactions.snapshot().length, 0);
  // Automatic approval: the review model answers, and the user is not asked.
  let reviews = 0;
  interactions.setHostPolicy({
    modeFor: () => 'auto',
    assess: () => ({ kind: 'review', mode: 'auto', reason: '', reviewer: 'reviewer' }),
    review: async () => {
      reviews++;
      return { decision: 'allow', reason: '用户要求查看表格', reviewer: 'reviewer' };
    },
  } as any);
  looks = 2;
  await harness.run(bot.id, '第四次');
  assert.equal(reviews, 1);
  assert.equal(captures, 5);
  assert.equal(interactions.snapshot().length, 0);
  // Turned off, the tool is not offered at all.
  settings = { enabled: false };
  looks = 0;
  await harness.run(bot.id, '第五次');
  assert.ok(!offered.at(-1)!.includes('host_computer'));
});
