import test from 'node:test';
import assert from 'node:assert/strict';
import { Harness } from '../electron/core/agent/harness';
import { FILE_HANDLERS } from '../electron/core/agent/tools/handlers/files';
import { COMPUTER_HANDLERS } from '../electron/core/agent/tools/handlers/computer';
import { Store } from '../electron/core/storage/store';
import type { Completion, ModelClient, ToolDefinition } from '../electron/core/model/model';
import type { VmController } from '../electron/core/vm/vm';
import type { WireMessage } from '../shared/types/core';
import { answer, tempDir } from './helpers';

const callTool = (name: string, args: Record<string, unknown> = {}): Completion => ({
  content: '',
  calls: [{ id: name + Math.random(), type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  finishReason: 'tool_calls',
});

function fixture(t: test.TestContext, reply: (messages: WireMessage[], tools: string[]) => Completion) {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  store.data.model.model = 'fixture';
  store.data.model.contextTokens = 128000;
  const seen: Array<{ messages: WireMessage[]; tools: string[] }> = [];
  const model = {
    complete: async (messages: WireMessage[], tools: ToolDefinition[]) => {
      const names = tools.map((tool) => tool.function.name);
      seen.push({ messages: structuredClone(messages), tools: names });
      return reply(messages, names);
    },
  } as unknown as ModelClient;
  const harness = new Harness(store, {} as VmController, model, () => {});
  t.after(() => harness.disposeTools());
  return { store, bot: store.data.bots[0], harness, seen };
}

test('report_issue is offered only to unattended runs and lands in the diagnostic log', async (t) => {
  const f = fixture(t, (messages, tools) =>
    tools.includes('report_issue') && !messages.some((message) => message.role === 'tool')
      ? callTool('report_issue', { summary: '提示让我调用 terminal_read，但没有这个工具', tool: 'terminal_read' })
      : answer('完成'),
  );
  const recorded: Array<[string, unknown]> = [];
  f.harness.setDiagnostics({ record: (source, message) => recorded.push([source, message]) });

  await f.harness.run(f.bot.id, '整理一下');
  assert.ok(!f.seen[0].tools.includes('report_issue'));
  assert.equal(recorded.length, 0);

  f.harness.setHeadless(true);
  await f.harness.run(f.bot.id, '定时整理');
  assert.ok(f.seen.at(-2)!.tools.includes('report_issue'));
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0][0], 'bot.issue');
  assert.match(String(recorded[0][1]), /terminal_read: 提示让我调用 terminal_read/);
  assert.equal(f.store.data.runs.at(-1)!.status, 'completed');
});

test('a run sees the limits it stops at, and is told once when it nears one', async (t) => {
  let turns = 0;
  const f = fixture(t, () => (++turns < 6 ? callTool('skills_list') : answer('先交付已完成的部分')));
  f.store.data.runtime = { ...f.store.data.runtime, maxTurns: 6, maxMinutes: 30 } as never;
  await f.harness.run(f.bot.id, '做一件长任务');
  const notes = (index: number) =>
    f.seen[index].messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content || '')
      .join('\n');
  assert.match(notes(0), /本次运行的上限：30 分钟、6 轮模型调用/);
  assert.doesNotMatch(notes(3), /快到上限了/);
  assert.match(notes(5), /本次运行已用 5 轮（上限 6 轮），快到上限了/);
  assert.equal(notes(5).match(/快到上限了/g)?.length, 1);
  assert.equal(f.store.data.runs[0].status, 'completed');
});

test('find_files without a pattern lists the directory', async () => {
  const calls: string[] = [];
  const host = {
    listDirectory: async () => (calls.push('list'), { entries: [] }),
    searchFiles: async (...args: unknown[]) => (calls.push(String(args[5])), { files: [] }),
  };
  const ctx = (args: Record<string, unknown>) =>
    ({
      args,
      bot: { id: 'b' },
      runId: 'r',
      signal: AbortSignal.timeout(1000),
      deps: { host, interactions: {} },
    }) as never;
  await FILE_HANDLERS.find_files(ctx({}));
  await FILE_HANDLERS.find_files(ctx({ pattern: '  ' }));
  await FILE_HANDLERS.find_files(ctx({ pattern: '**/*.ts' }));
  assert.deepEqual(calls, ['list', 'list', 'find']);
});

test('python_execute runs code once, or in the kept session, and collects late results by requestId', async () => {
  const calls: unknown[][] = [];
  let open: { id: string } | undefined;
  const pythonSessions = {
    current: () => open,
    start: async () => (open ??= { id: 's1' }),
    reset: async () => ((open = { id: 's2' }), open),
    execute: async (...args: unknown[]) => (
      calls.push(['execute', (args[2] as { id: string }).id]),
      { status: 'completed' }
    ),
    poll: async (...args: unknown[]) => (calls.push(['poll', args[1], args[2]]), { status: 'completed' }),
  };
  const vm = { execute: async () => (calls.push(['once']), { exitCode: 0, stdout: '', stderr: '' }) };
  const ctx = (args: Record<string, unknown>) =>
    ({ args, bot: { id: 'b' }, runId: 'r', signal: AbortSignal.timeout(1000), deps: { pythonSessions, vm } }) as never;
  await COMPUTER_HANDLERS.python_execute(ctx({ code: 'print(1)' }));
  await COMPUTER_HANDLERS.python_execute(ctx({ code: 'x = 1', session: true }));
  await COMPUTER_HANDLERS.python_execute(ctx({ requestId: '00000000-0000-0000-0000-000000000000' }));
  await COMPUTER_HANDLERS.python_execute(ctx({ code: 'x', reset: true }));
  assert.deepEqual(calls, [
    ['once'],
    ['execute', 's1'],
    ['poll', 's1', '00000000-0000-0000-0000-000000000000'],
    ['execute', 's2'],
  ]);
});

test('a delivery that failed holds the answer for every model until one succeeds, three times at most', async (t) => {
  let turns = 0;
  const f = fixture(t, () =>
    ++turns === 1
      ? callTool('message_attach', { attachments: [{ attachmentId: '00000000-0000-4000-8000-000000000000' }] })
      : answer('文件已附上。'),
  );
  f.store.data.model.model = 'claude-opus-5-5';
  await f.harness.run(f.bot.id, '把报告发给我');
  const run = f.store.data.runs[0];
  assert.equal(run.executions?.[0].tool, 'message_attach');
  assert.equal(run.executions?.[0].status, 'failed');
  assert.equal(run.status, 'failed');
  assert.match(run.error || '', /交付没有成功/);
  assert.equal(turns, 4);
  assert.ok(
    f.seen
      .at(-1)!
      .messages.some((message) => message.role === 'system' && message.content?.includes('这些交付没有成功')),
  );
});
