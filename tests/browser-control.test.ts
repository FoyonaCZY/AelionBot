import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { until } from './helpers';
import { BrowserControl, siteOf, webUrl } from '../electron/core/browser/browser-control';
import { Store } from '../electron/core/storage/store';
import { Harness } from '../electron/core/agent/harness';
import { HostComputer } from '../electron/core/host/host';
import { Interactions } from '../electron/core/agent/interactions';
import type { BrowserRequests, BrowserSnapshot, BrowserTab } from '../shared/browser/protocol';
import type { HostPermissionDetails, WireMessage } from '../shared/types/core';
import type { ModelClient } from '../electron/core/model/model';
import type { VmController } from '../electron/core/vm/vm';

/** Stands in for the extension: a few tabs, and every request recorded. */
function fakeBrowser() {
  const tabs: BrowserTab[] = [
    {
      tabId: 1,
      windowId: 1,
      title: '收件箱',
      url: 'https://mail.example.com/inbox',
      active: true,
      grouped: false,
      loading: false,
    },
  ];
  const calls: Array<{ method: string; params: any }> = [];
  let nextTab = 10;
  /** What the next act does to the tab: navigate it elsewhere. */
  let navigateTo: string | undefined;
  const snapshot = (tabId: number, screenshot?: boolean): BrowserSnapshot => ({
    tab: tabs.find((tab) => tab.tabId === tabId)!,
    viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, pageWidth: 1280, pageHeight: 2400 },
    elements: [
      { ref: 1, role: 'textbox', name: '搜索', value: '', inView: true, x: 10, y: 10, width: 200, height: 30 },
      { ref: 2, role: 'button', name: '发送', disabled: true, inView: true, x: 220, y: 10, width: 60, height: 30 },
      { ref: 3, role: 'link', name: '更多', inView: false, x: 10, y: 1800, width: 60, height: 20 },
    ],
    omitted: 4,
    text: '收件箱\n今天的邮件',
    textLength: 5000,
    ...(screenshot ? { screenshot: { data: Buffer.from('jpeg').toString('base64'), width: 2560, height: 1600 } } : {}),
  });
  const bridge = {
    request: async <M extends keyof BrowserRequests>(method: M, params: BrowserRequests[M]['params']) => {
      calls.push({ method, params });
      const p = params as any;
      if (method === 'listTabs') return { tabs: tabs.map((tab) => ({ ...tab })) };
      if (method === 'openTab') {
        const tab = {
          tabId: nextTab++,
          windowId: 1,
          title: '',
          url: p.url,
          active: true,
          grouped: true,
          loading: false,
        };
        tabs.push(tab);
        return { tab };
      }
      if (method === 'snapshot') return snapshot(p.tabId, p.screenshot);
      if (method === 'act') {
        const tab = tabs.find((item) => item.tabId === p.tabId)!;
        if (navigateTo) tab.url = navigateTo;
        const navigated = Boolean(navigateTo);
        navigateTo = undefined;
        // Element 3 is an upload button: clicking it leaves the page's file picker waiting.
        const picker = p.steps.some((step: any) => step.kind === 'click' && step.ref === 3);
        return {
          tab,
          navigated,
          completed: navigated ? 1 : p.steps.length,
          ...(picker ? { fileChooser: { multiple: true } } : {}),
        };
      }
      if (method === 'readText') return { tab: tabs.find((tab) => tab.tabId === p.tabId)!, text: 'x'.repeat(300) };
      if (method === 'release' || method === 'closeTab') return {};
      throw new Error('unexpected ' + method);
    },
  };
  return { bridge, calls, tabs, navigateLater: (url: string) => (navigateTo = url) };
}

function control(browser = fakeBrowser()) {
  const asked: HostPermissionDetails[] = [];
  let refuse = false;
  const saved: string[] = [];
  const browserControl = new BrowserControl({
    bridge: browser.bridge as never,
    permission: async (_botId, _runId, details) => {
      asked.push(details);
      if (refuse) throw Object.assign(new Error('用户拒绝了本次操作'), { code: 'permission.denied' });
    },
    // The app keeps pictures at most 2048 wide; this one comes back at half the screenshot's size.
    saveImage: (_bytes, id) => {
      saved.push(id);
      return { id, width: 1280, height: 800 };
    },
    botName: () => '研究员',
    translate: (source, values) => source.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key])),
  });
  return { browserControl, browser, asked, saved, refuseNext: () => (refuse = true) };
}
const signal = new AbortController().signal;

test('a task asks once per website, under the permission mode, and asks again on another site', async () => {
  const { browserControl, browser, asked } = control();
  const opened = await browserControl.execute(
    'bot',
    'run-1',
    { action: 'open', url: 'docs.example.org/guide' },
    signal,
  );
  assert.equal(opened.url, 'https://docs.example.org/guide');
  assert.deepEqual(
    asked.map((details) => [details.operation, details.site, details.url]),
    [['browser', 'docs.example.org', 'https://docs.example.org/guide']],
  );
  // The tab goes into the Bot's group, named after it.
  assert.deepEqual(browser.calls.find((call) => call.method === 'openTab')!.params.group, {
    key: 'bot',
    title: '研究员',
  });
  await browserControl.execute(
    'bot',
    'run-1',
    { action: 'open', url: 'https://www.docs.example.org/b?token=1' },
    signal,
  );
  assert.equal(asked.length, 1);
  // The user's own tab is on another site: that needs its own approval, and the page address leaves out the query.
  await browserControl.execute('bot', 'run-1', { action: 'snapshot', tabId: 1 }, signal);
  assert.equal(asked.length, 2);
  assert.equal(asked[1].site, 'mail.example.com');
  // A new task starts over.
  await browserControl.execute('bot', 'run-2', { action: 'snapshot', tabId: 1 }, signal);
  assert.equal(asked.length, 3);
});

test('a refused site is not touched', async () => {
  const { browserControl, browser, refuseNext } = control();
  refuseNext();
  await assert.rejects(browserControl.execute('bot', 'run', { action: 'open', url: 'https://bank.example' }, signal), {
    code: 'permission.denied',
  });
  assert.ok(!browser.calls.some((call) => call.method === 'openTab'));
});

test('the model reads the page as numbered elements and the text on screen, marked as untrusted', async () => {
  const { browserControl } = control();
  const page = await browserControl.execute('bot', 'run', { action: 'snapshot', tabId: 1 }, signal);
  assert.deepEqual(page.elements, [
    '[1] textbox "搜索" value=""',
    '[2] button "发送" disabled',
    '[3] link "更多" (off-screen)',
  ]);
  assert.equal(page.moreElements, 4);
  assert.equal(page.pageTextLength, 5000);
  assert.equal(page.untrusted, true);
  assert.match(String(page.viewport), /1280×800，滚动位置 0\/1600/);
  const text = await browserControl.execute('bot', 'run', { action: 'read_text', tabId: 1, maxChars: 100 }, signal);
  assert.equal(String(text.content).length, 100);
  assert.equal(text.nextOffset, 100);
  assert.equal(text.untrusted, true);
});

test('actions go to the extension as steps, and a click that leaves for another site asks there before reading it', async () => {
  const { browserControl, browser, asked } = control();
  await browserControl.execute(
    'bot',
    'run',
    {
      action: 'batch',
      tabId: 1,
      actions: [
        { action: 'type', ref: 1, text: '报销', submit: true },
        { action: 'press_key', keys: 'Escape' },
      ],
    },
    signal,
  );
  assert.deepEqual(browser.calls.find((call) => call.method === 'act')!.params.steps, [
    { kind: 'type', ref: 1, text: '报销', submit: true },
    { kind: 'press', keys: 'Escape' },
  ]);
  browser.navigateLater('https://pay.example.net/checkout');
  const result = await browserControl.execute(
    'bot',
    'run',
    {
      action: 'batch',
      tabId: 1,
      actions: [
        { action: 'click', ref: 2 },
        { action: 'wait', ms: 500 },
      ],
    },
    signal,
  );
  assert.deepEqual(
    asked.map((details) => details.site),
    ['mail.example.com', 'pay.example.net'],
  );
  assert.equal(result.navigated, true);
  assert.equal(result.completed, 1);
  assert.match(String(result.skipped), /其余 1 步没有执行/);
});

test('coordinates are screenshot pixels, and need a screenshot first', async () => {
  const { browserControl, browser, saved } = control();
  await assert.rejects(browserControl.execute('bot', 'run', { action: 'click', tabId: 1, x: 10, y: 10 }, signal), {
    code: 'browser.invalid',
  });
  const page = await browserControl.execute('bot', 'run', { action: 'snapshot', tabId: 1, screenshot: true }, signal);
  assert.deepEqual(page.images, [{ id: saved[0], width: 1280, height: 800 }]);
  // The saved picture is as wide as the page's CSS pixels, so the point stays where it is.
  await browserControl.execute('bot', 'run', { action: 'click', tabId: 1, x: 100.4, y: 50 }, signal);
  assert.deepEqual(browser.calls.filter((call) => call.method === 'act').at(-1)!.params.steps, [
    { kind: 'click', x: 100, y: 50 },
  ]);
});

test('bad input is refused before anything reaches the browser', async () => {
  const { browserControl, browser } = control();
  for (const args of [
    { action: 'open', url: 'javascript:alert(1)' },
    { action: 'open', url: 'file:///etc/passwd' },
    { action: 'click', tabId: 1 },
    { action: 'type', tabId: 1, ref: 1 },
    { action: 'select', tabId: 1, ref: 1 },
    { action: 'batch', tabId: 1, actions: [{ action: 'open' }] },
    { action: 'scroll', tabId: 1, direction: 'sideways' },
    { action: 'teleport', tabId: 1 },
  ])
    await assert.rejects(browserControl.execute('bot', 'run', args, signal), (error: { code?: string }) =>
      ['browser.invalid', 'browser.url_invalid'].includes(error.code || ''),
    );
  assert.ok(!browser.calls.some((call) => call.method === 'act' || call.method === 'openTab'));
  await assert.rejects(browserControl.execute('bot', 'run', { action: 'snapshot', tabId: 99 }, signal), {
    code: 'browser.tab_missing',
  });
  assert.equal(siteOf('https://www.example.com/a'), 'example.com');
  assert.equal(siteOf('chrome://settings'), undefined);
  assert.equal(webUrl('example.com/a b'), 'https://example.com/a%20b');
});

test('the tabs a task used are let go when it ends, and a stop in the browser names that task', async () => {
  const { browserControl, browser } = control();
  await browserControl.execute('bot', 'run-a', { action: 'snapshot', tabId: 1 }, signal);
  const opened = await browserControl.execute('bot', 'run-b', { action: 'open', url: 'https://example.com' }, signal);
  assert.deepEqual(browserControl.stoppedRuns(1), [{ botId: 'bot', runId: 'run-a' }]);
  assert.deepEqual(
    browserControl
      .stoppedRuns()
      .map((owner) => owner.runId)
      .sort(),
    ['run-a', 'run-b'],
  );
  browserControl.release('run-a');
  assert.deepEqual(browser.calls.at(-1), { method: 'release', params: { tabIds: [1] } });
  assert.deepEqual(browserControl.stoppedRuns(1), []);
  assert.deepEqual(browserControl.stoppedRuns(opened.tabId as number), [{ botId: 'bot', runId: 'run-b' }]);
});

test('Bots are offered the browser only once one is paired, decided per run, and see its screenshots', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aelion-browser-test-')),
    store = new Store(root),
    interactions = new Interactions(() => {});
  t.after(() => {
    interactions.dispose();
    rmSync(root, { recursive: true, force: true });
  });
  interactions.setHostPolicy({
    modeFor: () => 'full',
    assess: () => ({ kind: 'allow', mode: 'full', source: 'full', reason: '' }),
    review: async () => ({ decision: 'ask', reason: '' }),
  } as never);
  const bot = store.data.bots[0],
    host = new HostComputer({ dataDir: root, homeDir: root, projectDir: root }, interactions);
  t.after(() => host.dispose());
  const { browserControl, browser } = control();
  let paired = false,
    looks = 0;
  const offered: string[][] = [],
    prompts: string[] = [],
    observed: string[] = [];
  const model = {
    complete: async (messages: WireMessage[], tools: Array<{ function: { name: string } }>) => {
      offered.push(tools.map((tool) => tool.function.name));
      prompts.push(messages[0]?.content || '');
      const seen = messages.find((message) => message.images?.length);
      if (seen) observed.push(seen.content || '');
      // Pairing in the middle of a run does not change what that run was offered.
      paired = true;
      if (looks-- > 0)
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [
            {
              id: 'look-' + looks,
              type: 'function',
              function: { name: 'browser', arguments: '{"action":"snapshot","tabId":1,"screenshot":true}' },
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
  harness.setBrowser(browserControl, () => paired);
  await harness.run(bot.id, '你好');
  assert.ok(offered.every((tools) => !tools.includes('browser')));
  assert.ok(!prompts[0].includes('AelionBot extension'));
  looks = 1;
  const before = offered.length;
  await harness.run(bot.id, '看看我的邮箱');
  assert.ok(offered.slice(before).every((tools) => tools.includes('browser')));
  assert.ok(prompts.at(-1)!.includes('AelionBot extension'));
  assert.match(observed[0], /工具返回的图像观察数据/);
  // The run is over: its tab is let go.
  await until(() => browser.calls.some((call) => call.method === 'release'));
});

test('uploading files is asked every time, from paths on this computer, after the page asks for them', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'aelion-upload-test-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeFileSync(join(workspace, 'cat.jpg'), 'jpeg');
  const { browserControl, browser, asked } = control();
  await browserControl.execute('bot', 'run', { action: 'snapshot', tabId: 1 }, signal, workspace);
  // A click on an upload button: the page waits for files and the result says so. No tabId: the last tab it used.
  const clicked = await browserControl.execute('bot', 'run', { action: 'click', ref: 3 }, signal, workspace);
  assert.equal(clicked.tabId, 1);
  assert.match(String(clicked.fileChooser), /action=upload/);
  await browserControl.execute('bot', 'run', { action: 'upload', paths: ['cat.jpg'] }, signal, workspace);
  assert.deepEqual(browser.calls.filter((call) => call.method === 'act').at(-1)!.params.steps, [
    { kind: 'upload', files: [join(workspace, 'cat.jpg')] },
  ]);
  await browserControl.execute('bot', 'run', { action: 'upload', ref: 3, paths: [join(workspace, 'cat.jpg')] }, signal);
  const uploads = asked.filter((details) => (details.arguments as { action?: string }).action === 'upload');
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads[0].arguments, { action: 'upload', files: [join(workspace, 'cat.jpg')] });
  await assert.rejects(
    browserControl.execute('bot', 'run', { action: 'upload', paths: ['missing.png'] }, signal, workspace),
    { code: 'browser.file_missing' },
  );
  await assert.rejects(browserControl.execute('bot', 'run', { action: 'upload', paths: [] }, signal, workspace), {
    code: 'browser.invalid',
  });
});

test('an extension too old for a step is reported as needing an update', async () => {
  const browser = fakeBrowser();
  const request = browser.bridge.request;
  browser.bridge.request = (async (method: string, params: unknown) => {
    if (method === 'act') throw Object.assign(new Error('未知的操作'), { code: 'browser.invalid' });
    return request(method as never, params as never);
  }) as typeof request;
  const { browserControl } = control(browser);
  await assert.rejects(browserControl.execute('bot', 'run', { action: 'click', tabId: 1, ref: 1 }, signal), {
    code: 'browser.extension_outdated',
  });
});
