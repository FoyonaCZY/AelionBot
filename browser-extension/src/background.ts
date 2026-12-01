// The extension's service worker. It finds the AelionBot app on this computer, keeps a WebSocket to it, and carries
// out what the app asks on the user's tabs: reading pages through a content script, and clicking and typing through
// the DevTools protocol only while a Bot is actually acting, so Chrome's "debugging" bar is up no longer than needed.

import {
  BROWSER_BRIDGE_PATH,
  BROWSER_BRIDGE_PORTS,
  BROWSER_PROTOCOL,
  type AppHello,
  type AppMessage,
  type BrowserErrorCode,
  type BrowserGroup,
  type BrowserInfo,
  type BrowserMethod,
  type BrowserRequests,
  type BrowserStep,
  type BrowserTab,
  type ExtensionMessage,
} from '../../shared/browser/protocol';
import { click, hover, insertText, pressKeys, wheel } from './input';
import {
  pageChooseOption,
  pageHasText,
  pageLocate,
  pageOverlay,
  pageSelectContents,
  pageSnapshot,
  pageText,
} from './page';
import type { PopupStatus } from './status';

/** A tab no Bot has touched for this long is let go: its cue goes and the debugger detaches. */
const IDLE_MS = 30_000;
const COMMAND_MS = 8_000;

class BrowserError extends Error {
  constructor(
    readonly code: BrowserErrorCode,
    message: string,
  ) {
    super(message);
  }
}
const message = (name: string, substitutions?: string[]) => chrome.i18n.getMessage(name, substitutions);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------------------------------------------------
// Connection to the app

let socket: WebSocket | undefined;
let connecting: Promise<void> | undefined;
let connection: PopupStatus['connection'] = 'searching';
let refusal: PopupStatus['refusal'];
let appVersion: string | undefined;
/** Set when the user refused this browser or the versions differ: no more tries until the popup asks for one. */
let held = false;

async function identity() {
  const stored = await chrome.storage.local.get(['installId', 'token']);
  let installId = typeof stored.installId === 'string' ? stored.installId : undefined;
  if (!installId) {
    installId = crypto.randomUUID();
    await chrome.storage.local.set({ installId });
  }
  return { installId, token: typeof stored.token === 'string' ? stored.token : undefined };
}

let platform: string | undefined;
async function browserInfo(): Promise<BrowserInfo> {
  platform ??= (await chrome.runtime.getPlatformInfo()).os;
  const brands = (navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string; version: string }> } })
    .userAgentData?.brands;
  const brand =
    brands?.find((item) => !/not.?a.?brand|chromium/i.test(item.brand)) ||
    brands?.find((item) => /chromium/i.test(item.brand));
  return { name: brand?.brand.replace(/^Google /, '') || 'Chrome', version: brand?.version || '', platform };
}

/**
 * Asks each port over plain HTTP first, so that a closed port costs a failed fetch rather than a WebSocket error, and
 * only a port that answers as AelionBot gets a WebSocket.
 */
async function findApp() {
  for (const port of BROWSER_BRIDGE_PORTS) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${BROWSER_BRIDGE_PATH}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(1500),
      });
      const body = (await response.json()) as { app?: string };
      if (body.app === 'AelionBot') return port;
    } catch {
      // Nothing there, or not AelionBot.
    }
  }
  return undefined;
}

function connect(force = false): Promise<void> {
  if (force) held = false;
  if (socket || held) return Promise.resolve();
  connecting ??= (async () => {
    try {
      const port = await findApp();
      if (port === undefined) {
        setConnection('searching');
        return;
      }
      const [{ installId, token }, browser] = await Promise.all([identity(), browserInfo()]);
      const ws = new WebSocket(`ws://127.0.0.1:${port}${BROWSER_BRIDGE_PATH}`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 4000);
        ws.onopen = () => {
          clearTimeout(timer);
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error('closed'));
        };
      });
      socket = ws;
      ws.onmessage = (event) => void receive(String(event.data));
      ws.onclose = () => {
        if (socket !== ws) return;
        socket = undefined;
        appVersion = undefined;
        if (connection !== 'refused') setConnection('searching');
        // Without the app nothing will release these tabs; let them go now.
        for (const tabId of work.keys()) void finish(tabId);
        // A refused browser waits for the alarm (or, when held, for the popup) instead of knocking straight back.
        if (!held && connection !== 'refused') setTimeout(() => void connect(), 2000);
      };
      const hello: ExtensionMessage = {
        type: 'hello',
        protocol: BROWSER_PROTOCOL,
        version: chrome.runtime.getManifest().version,
        installId,
        ...(token ? { token } : {}),
        browser,
      };
      ws.send(JSON.stringify(hello));
    } catch {
      setConnection('searching');
    } finally {
      connecting = undefined;
    }
  })();
  return connecting;
}

function send(value: ExtensionMessage) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

async function hello(answer: AppHello) {
  if (answer.type === 'welcome' || answer.type === 'paired') {
    if (answer.type === 'paired') await chrome.storage.local.set({ token: answer.token });
    appVersion = answer.version;
    refusal = undefined;
    setConnection('connected');
  } else if (answer.type === 'pairing') {
    appVersion = answer.version;
    setConnection('pairing');
  } else {
    refusal = { reason: answer.reason, ...(answer.update ? { update: answer.update } : {}) };
    if (answer.reason === 'revoked') await chrome.storage.local.remove('token');
    // Asking again would only ask the user again: wait until they choose to reconnect from the popup.
    held = answer.reason !== 'disabled';
    setConnection('refused');
    socket?.close();
  }
}

async function receive(raw: string) {
  let value: AppMessage;
  try {
    value = JSON.parse(raw) as AppMessage;
  } catch {
    return;
  }
  if (value.type === 'ping') return send({ type: 'pong' });
  if (value.type !== 'request') return hello(value);
  const { id, method, params } = value;
  try {
    const handler = handlers[method] as (params: unknown) => Promise<unknown>;
    if (!handler) throw new BrowserError('browser.invalid', `未知请求 ${method}`);
    send({ type: 'response', id, result: await handler(params) });
  } catch (error) {
    const code = error instanceof BrowserError ? error.code : 'browser.invalid';
    send({ type: 'response', id, error: { code, message: (error as Error).message || String(error) } });
  }
}

function setConnection(next: PopupStatus['connection']) {
  connection = next;
  publish();
}

// ---------------------------------------------------------------------------------------------------------------------
// Tabs a Bot is working on

interface Work {
  tabId: number;
  group: BrowserGroup;
  attached: boolean;
  idle?: ReturnType<typeof setTimeout>;
  /** A file picker the page opened, waiting for files (Page.fileChooserOpened). */
  chooser?: { backendNodeId: number; multiple: boolean };
}
const work = new Map<number, Work>();
/** Counts page loads per tab, to tell whether an action navigated. */
const loads = new Map<number, number>();

const RESTRICTED =
  /^(?:chrome|chrome-extension|chrome-search|chrome-untrusted|edge|brave|opera|vivaldi|devtools|view-source|about|file):/i;
const STORES =
  /^https:\/\/(?:chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/i;

function restricted() {
  return new BrowserError(
    'browser.restricted_page',
    '这个页面受浏览器保护（例如浏览器设置页、扩展商店），插件无法读取或操作，请换一个页面',
  );
}

async function usable(tabId: number) {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new BrowserError('browser.tab_missing', `标签页 ${tabId} 已经关闭，请用 list_tabs 查看现有标签页`);
  }
  const url = tab.pendingUrl || tab.url || '';
  if (RESTRICTED.test(url) || STORES.test(url)) throw restricted();
  return tab;
}

async function groupIds() {
  const stored = await chrome.storage.session.get('groups');
  return (stored.groups || {}) as Record<string, number>;
}

async function tabInfo(tab: chrome.tabs.Tab, groups?: Record<string, number>): Promise<BrowserTab> {
  const known = new Set(Object.values(groups ?? (await groupIds())));
  return {
    tabId: tab.id!,
    windowId: tab.windowId,
    title: tab.title || '',
    url: tab.pendingUrl || tab.url || '',
    active: tab.active,
    grouped: tab.groupId !== -1 && known.has(tab.groupId),
    loading: tab.status === 'loading',
  };
}

/** Puts a tab a Bot opened into that Bot's group in its window, making the group the first time. */
async function addToGroup(tabId: number, group: BrowserGroup) {
  const tab = await chrome.tabs.get(tabId);
  const groups = await groupIds(),
    key = `${group.key}@${tab.windowId}`;
  let groupId: number | undefined = groups[key];
  if (groupId !== undefined) {
    try {
      if ((await chrome.tabGroups.get(groupId)).windowId !== tab.windowId) groupId = undefined;
    } catch {
      groupId = undefined;
    }
  }
  groupId = await chrome.tabs.group(
    groupId === undefined
      ? { tabIds: [tabId], createProperties: { windowId: tab.windowId } }
      : { tabIds: [tabId], groupId },
  );
  await chrome.tabGroups.update(groupId, { title: group.title, color: 'purple' });
  groups[key] = groupId;
  await chrome.storage.session.set({ groups });
}

function label(group: BrowserGroup) {
  return message('overlayWorking', [group.title]) || `${group.title} 正在操作此页面`;
}

async function overlay(tabId: number, mode: 'show' | 'busy' | 'hide') {
  const item = work.get(tabId);
  const text = item ? label(item.group) : '';
  await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [0] },
      func: pageOverlay,
      args: [mode, text, message('overlayStop') || '停止'],
    })
    .catch(() => {});
}

function touch(item: Work) {
  clearTimeout(item.idle);
  item.idle = setTimeout(() => void finish(item.tabId), IDLE_MS);
}

function begin(tabId: number, group: BrowserGroup) {
  let item = work.get(tabId);
  const fresh = !item;
  item ??= { tabId, group, attached: false };
  item.group = group;
  work.set(tabId, item);
  touch(item);
  if (fresh) {
    void overlay(tabId, 'show');
    publish();
  }
  return item;
}

async function finish(tabId: number) {
  const item = work.get(tabId);
  if (!item) return;
  work.delete(tabId);
  clearTimeout(item.idle);
  await overlay(tabId, 'hide');
  if (item.attached) await chrome.debugger.detach({ tabId }).catch(() => {});
  publish();
}

/** The user stopped a Bot: let the tab (or every tab) go and tell the app, which stops the task. */
async function stop(tabId?: number) {
  const tabs = tabId === undefined ? [...work.keys()] : [tabId];
  await Promise.all(tabs.map((id) => finish(id)));
  send(tabId === undefined ? { type: 'event', event: 'stopped' } : { type: 'event', event: 'stopped', tabId });
}

// ---------------------------------------------------------------------------------------------------------------------
// The page

async function inPage<A extends unknown[], R>(tabId: number, func: (...args: A) => R, args: A): Promise<R> {
  for (let attempt = 0; ; attempt++) {
    try {
      const [result] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args });
      // A script that threw, or a page that went away under it, leaves no result.
      if (result?.result === undefined)
        throw new BrowserError('browser.invalid', '页面没有返回结果，它可能正在跳转：请稍后重新 snapshot');
      return result.result as R;
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      const text = String((error as Error).message || error);
      if (/no tab with id/i.test(text)) throw new BrowserError('browser.tab_missing', `标签页 ${tabId} 已经关闭`);
      if (/cannot be scripted|cannot access a chrome|chrome:\/\//i.test(text)) throw restricted();
      if (/must request permission|cannot access contents/i.test(text))
        throw new BrowserError(
          'browser.restricted_page',
          '插件没有这个网站的访问权限：请用户在扩展的“网站访问权限”里允许 AelionBot 访问所有网站',
        );
      // The page was replaced under the script, usually by a navigation: try once more on the new one.
      if (attempt === 0 && /frame|document|navigat/i.test(text)) {
        await settle(tabId);
        continue;
      }
      throw new BrowserError('browser.invalid', text);
    }
  }
}

async function attach(item: Work) {
  if (item.attached) return;
  try {
    await chrome.debugger.attach({ tabId: item.tabId }, '1.3');
  } catch (error) {
    const text = String((error as Error).message || error);
    if (/already attached/i.test(text))
      throw new BrowserError('browser.debugger_busy', '这个标签页已被开发者工具或其他调试程序占用，请关闭后再试');
    if (/cannot access|cannot attach|chrome:\/\//i.test(text)) throw restricted();
    throw new BrowserError('browser.invalid', text);
  }
  item.attached = true;
  // A click on an upload button would open the system's file dialog, which nothing here can operate; the page reports
  // the picker instead (Page.fileChooserOpened), and an upload step fills it.
  const send = command(item.tabId);
  await send('Page.enable');
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
}

function command(tabId: number) {
  return async (method: string, params?: Record<string, unknown>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        chrome.debugger.sendCommand({ tabId }, method, params),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new BrowserError('browser.timeout', '浏览器没有及时响应这次操作')),
            COMMAND_MS,
          );
        }),
      ]);
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      const text = String((error as Error).message || error);
      if (/detached|not attached/i.test(text)) throw new BrowserError('browser.stopped', '对这个标签页的操作已被停止');
      throw new BrowserError('browser.invalid', text);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Input and pictures need the tab drawn: it becomes the active tab of its window, which is restored if minimised. */
async function bringForward(tabId: number) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) {
    await chrome.tabs.update(tabId, { active: true });
    await sleep(150);
  }
  const window = await chrome.windows.get(tab.windowId);
  if (window.state === 'minimized') {
    await chrome.windows.update(tab.windowId, { state: 'normal' });
    await sleep(250);
  }
}

/** A covered or background window may not draw; when input stalls, bring the window to the front and try once more. */
async function drawn<T>(tabId: number, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof BrowserError) || error.code !== 'browser.timeout') throw error;
    const tab = await chrome.tabs.get(tabId);
    await chrome.windows.update(tab.windowId, { focused: true });
    await sleep(300);
    return work();
  }
}

/** Waits for the tab to finish loading. With `since`, first waits briefly for a load to start after that count. */
async function settle(tabId: number, since?: number) {
  if (since !== undefined) {
    const start = Date.now();
    while ((loads.get(tabId) || 0) === since && Date.now() - start < 1500) await sleep(100);
  } else await sleep(250);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab) throw new BrowserError('browser.tab_missing', `标签页 ${tabId} 已经关闭`);
    if (tab.status === 'complete') break;
    await sleep(150);
  }
  await sleep(200);
}

async function capture(item: Work) {
  await bringForward(item.tabId);
  await attach(item);
  const send = command(item.tabId);
  await overlay(item.tabId, 'busy');
  try {
    const shot = (await drawn(item.tabId, () =>
      send('Page.captureScreenshot', { format: 'jpeg', quality: 70, fromSurface: true }),
    )) as { data: string };
    const bitmap = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${shot.data}`)).blob());
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return { data: shot.data, ...size };
  } finally {
    await overlay(item.tabId, 'show');
  }
}

async function point(tabId: number, ref?: number, x?: number, y?: number) {
  if (ref !== undefined) {
    const located = await inPage(tabId, pageLocate, [ref]);
    if ('error' in located) {
      if (located.error === 'covered')
        throw new BrowserError(
          'browser.covered',
          `元素 ${ref} 被 ${located.cover} 挡住了：先处理挡在前面的内容（例如关闭弹窗或横幅），再重新 snapshot`,
        );
      throw new BrowserError('browser.stale_ref', `元素 ${ref} 已失效：页面已经变化，请重新 snapshot 后使用新的编号`);
    }
    return located;
  }
  if (typeof x !== 'number' || typeof y !== 'number')
    throw new BrowserError('browser.invalid', '需要 ref，或者 x 和 y 坐标');
  const viewport = await inPage(tabId, () => ({ width: innerWidth, height: innerHeight }), []);
  if (x < 0 || y < 0 || x > viewport.width || y > viewport.height)
    throw new BrowserError('browser.invalid', `坐标 (${x}, ${y}) 在页面可见区域之外`);
  return { x, y };
}

async function step(item: Work, value: BrowserStep, mac: boolean) {
  const { tabId } = item;
  const send = command(tabId);
  if (value.kind === 'click') {
    const at = await point(tabId, value.ref, value.x, value.y);
    await drawn(tabId, () => click(send, at.x, at.y, value.button, value.double ? 2 : 1));
  } else if (value.kind === 'hover') {
    const at = await point(tabId, value.ref, value.x, value.y);
    await drawn(tabId, () => hover(send, at.x, at.y));
  } else if (value.kind === 'type') {
    if (value.ref !== undefined) {
      const at = await point(tabId, value.ref);
      await drawn(tabId, () => click(send, at.x, at.y));
      if (value.clear) await inPage(tabId, pageSelectContents, [value.ref]);
    } else if (value.clear) await pressKeys(send, 'Mod+A', mac);
    if (value.text) await drawn(tabId, () => insertText(send, value.text));
    else if (value.clear) await pressKeys(send, 'Backspace', mac);
    if (value.submit) await pressKeys(send, 'Enter', mac);
  } else if (value.kind === 'press') {
    await drawn(tabId, () => pressKeys(send, value.keys, mac));
  } else if (value.kind === 'scroll') {
    const viewport = await inPage(tabId, () => ({ width: innerWidth, height: innerHeight }), []);
    const at =
      value.ref !== undefined
        ? await point(tabId, value.ref)
        : { x: Math.round(viewport.width / 2), y: Math.round(viewport.height / 2) };
    const vertical = value.direction === 'up' || value.direction === 'down';
    const amount = Math.max(1, value.amount ?? Math.round((vertical ? viewport.height : viewport.width) * 0.8));
    const sign = value.direction === 'up' || value.direction === 'left' ? -1 : 1;
    await drawn(tabId, () => wheel(send, at.x, at.y, vertical ? 0 : sign * amount, vertical ? sign * amount : 0));
    await sleep(300);
  } else if (value.kind === 'select') {
    const result = await inPage(tabId, pageChooseOption, [value.ref, value.option]);
    if ('error' in result) {
      if (result.error === 'stale')
        throw new BrowserError('browser.stale_ref', `元素 ${value.ref} 已失效，请重新 snapshot`);
      if (result.error === 'not_select')
        throw new BrowserError('browser.invalid', `元素 ${value.ref} 不是下拉选择框，请点击它再点选项`);
      throw new BrowserError(
        'browser.invalid',
        `没有找到选项「${value.option}」。可选：${(result.options || []).join('、')}`,
      );
    }
  } else if (value.kind === 'wait') {
    if (value.text) {
      const deadline = Date.now() + Math.min(value.ms ?? 10_000, 30_000);
      while (!(await inPage(tabId, pageHasText, [value.text]))) {
        if (Date.now() > deadline) throw new BrowserError('browser.timeout', `页面上没有等到「${value.text}」出现`);
        await sleep(300);
      }
    } else await sleep(Math.min(Math.max(value.ms ?? 1000, 0), 10_000));
  } else if (value.kind === 'upload') {
    if (value.ref !== undefined) {
      item.chooser = undefined;
      const at = await point(tabId, value.ref);
      await drawn(tabId, () => click(send, at.x, at.y));
      const deadline = Date.now() + 3000;
      while (!item.chooser && Date.now() < deadline) await sleep(100);
    }
    const chooser = item.chooser;
    if (!chooser)
      throw new BrowserError(
        'browser.no_file_chooser',
        value.ref === undefined
          ? '页面没有打开文件选择框：先点击页面上的上传按钮，或在 upload 里给出它的 ref'
          : `点击元素 ${value.ref} 没有打开文件选择框，请换成真正的上传按钮`,
      );
    if (!chooser.multiple && value.files.length > 1)
      throw new BrowserError('browser.invalid', '这个文件选择框只接受一个文件');
    await send('DOM.setFileInputFiles', { files: value.files, backendNodeId: chooser.backendNodeId });
    item.chooser = undefined;
    await sleep(300);
  } else throw new BrowserError('browser.invalid', '未知的操作');
}

const INPUT_STEPS = new Set(['click', 'hover', 'type', 'press', 'scroll', 'upload']);

type Handlers = {
  [M in BrowserMethod]: (params: BrowserRequests[M]['params']) => Promise<BrowserRequests[M]['result']>;
};
const handlers: Handlers = {
  async listTabs() {
    const [tabs, groups] = await Promise.all([chrome.tabs.query({}), groupIds()]);
    return {
      tabs: await Promise.all(
        tabs.filter((tab) => typeof tab.id === 'number' && tab.id >= 0).map((tab) => tabInfo(tab, groups)),
      ),
    };
  },
  async openTab({ url, group }) {
    let windowId: number | undefined;
    try {
      windowId = (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id;
    } catch {
      windowId = undefined;
    }
    const tab =
      windowId === undefined
        ? (await chrome.windows.create({ url, focused: false }))?.tabs?.[0]
        : await chrome.tabs.create({ windowId, url, active: true });
    if (tab?.id === undefined) throw new BrowserError('browser.invalid', '没能打开新的标签页');
    await addToGroup(tab.id!, group);
    begin(tab.id!, group);
    await settle(tab.id!);
    return { tab: await tabInfo(await chrome.tabs.get(tab.id!)) };
  },
  async navigate({ tabId, url, history, group }) {
    await usable(tabId);
    const item = begin(tabId, group);
    const before = loads.get(tabId) || 0;
    if (url) await chrome.tabs.update(tabId, { url });
    else if (history === 'back' || history === 'forward') {
      // Straight to the history entry: chrome.tabs.goBack skips entries Chrome thinks were added without the user's
      // gesture, which is every page a Bot reached, and then finds nothing to go back to.
      await attach(item);
      const send = command(tabId);
      const { currentIndex, entries } = (await send('Page.getNavigationHistory')) as {
        currentIndex: number;
        entries: Array<{ id: number }>;
      };
      const target = entries[currentIndex + (history === 'back' ? -1 : 1)];
      if (!target)
        throw new BrowserError('browser.invalid', history === 'back' ? '没有可以后退的页面' : '没有可以前进的页面');
      await send('Page.navigateToHistoryEntry', { entryId: target.id });
    } else if (history === 'reload') await chrome.tabs.reload(tabId);
    else throw new BrowserError('browser.invalid', '需要 url 或 history');
    await settle(tabId, before);
    return { tab: await tabInfo(await chrome.tabs.get(tabId)) };
  },
  async snapshot({ tabId, group, screenshot, maxElements, maxText }) {
    // A page still loading would be read half-built; wait for it first.
    if ((await usable(tabId)).status === 'loading') await settle(tabId);
    const item = begin(tabId, group);
    const page = await inPage(tabId, pageSnapshot, [maxElements, maxText]);
    const picture = screenshot ? await capture(item) : undefined;
    return {
      tab: await tabInfo(await chrome.tabs.get(tabId)),
      viewport: page.viewport,
      elements: page.elements,
      omitted: page.omitted,
      text: page.text,
      textLength: page.textLength,
      ...(picture ? { screenshot: picture } : {}),
    };
  },
  async readText({ tabId, group }) {
    await usable(tabId);
    begin(tabId, group);
    const page = await inPage(tabId, pageText, []);
    return { tab: await tabInfo(await chrome.tabs.get(tabId)), text: page.text };
  },
  async act({ tabId, group, steps }) {
    await usable(tabId);
    const item = begin(tabId, group);
    platform ??= (await chrome.runtime.getPlatformInfo()).os;
    const mac = platform === 'mac';
    if (steps.some((value) => INPUT_STEPS.has(value.kind))) {
      await bringForward(tabId);
      await attach(item);
    }
    const before = loads.get(tabId) || 0;
    let completed = 0;
    await overlay(tabId, 'busy');
    try {
      for (const value of steps) {
        touch(item);
        await step(item, value, mac);
        completed++;
        // The page went away under the remaining steps: their element numbers are from the old one.
        if ((loads.get(tabId) || 0) !== before) break;
      }
    } finally {
      if (work.has(tabId)) await overlay(tabId, 'show');
    }
    // A click on a link starts its load within moments; then the result is the new page, not the one being left.
    await sleep(300);
    const loading = (await chrome.tabs.get(tabId)).status === 'loading';
    const navigated = (loads.get(tabId) || 0) !== before || loading;
    if (navigated) await settle(tabId);
    return {
      tab: await tabInfo(await chrome.tabs.get(tabId)),
      navigated,
      completed,
      ...(item.chooser ? { fileChooser: { multiple: item.chooser.multiple } } : {}),
    };
  },
  async closeTab({ tabId }) {
    const tab = await usable(tabId).catch(() => chrome.tabs.get(tabId));
    if (!(await tabInfo(tab)).grouped)
      throw new BrowserError('browser.not_grouped', '只能关闭 Bot 自己打开的标签页（它的标签组里的）');
    await finish(tabId);
    await chrome.tabs.remove(tabId);
    return { closed: true };
  },
  async release({ tabIds }) {
    await Promise.all(tabIds.map((tabId) => finish(tabId)));
    return { released: true };
  },
};

// ---------------------------------------------------------------------------------------------------------------------
// Browser events, the popup and the badge

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') loads.set(tabId, (loads.get(tabId) || 0) + 1);
  // A new page has no cue on it yet.
  if (change.status === 'complete' && work.has(tabId)) void overlay(tabId, 'show');
  if (work.has(tabId) && (change.title || change.url)) publish();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  loads.delete(tabId);
  const item = work.get(tabId);
  if (item) {
    clearTimeout(item.idle);
    work.delete(tabId);
    publish();
  }
});
chrome.debugger.onEvent.addListener((source, method, params) => {
  const item = source.tabId === undefined ? undefined : work.get(source.tabId);
  if (!item || method !== 'Page.fileChooserOpened') return;
  const opened = params as { backendNodeId?: number; mode?: string };
  if (typeof opened.backendNodeId === 'number')
    item.chooser = { backendNodeId: opened.backendNodeId, multiple: opened.mode === 'selectMultiple' };
});
chrome.debugger.onDetach.addListener((source, reason) => {
  const item = source.tabId === undefined ? undefined : work.get(source.tabId);
  if (!item) return;
  item.attached = false;
  // The Cancel button on Chrome's debugging bar: the user wants the Bot to stop.
  if (reason === 'canceled_by_user') void stop(item.tabId);
});

async function popupStatus(): Promise<PopupStatus> {
  const tabs = await Promise.all(
    [...work.values()].map(async (item) => {
      const tab = await chrome.tabs.get(item.tabId).catch(() => undefined);
      return tab ? { tabId: item.tabId, title: tab.title || tab.url || '', bot: item.group.title } : undefined;
    }),
  );
  return {
    connection,
    ...(refusal ? { refusal } : {}),
    ...(appVersion ? { appVersion } : {}),
    working: tabs.filter((tab): tab is NonNullable<typeof tab> => Boolean(tab)),
  };
}

function publish() {
  const working = work.size > 0;
  const badge =
    connection === 'connected'
      ? working
        ? '●'
        : ''
      : connection === 'pairing'
        ? '…'
        : connection === 'refused'
          ? '!'
          : '';
  void chrome.action.setBadgeText({ text: badge });
  void chrome.action.setBadgeBackgroundColor({ color: connection === 'refused' ? '#d93025' : '#7c5cff' });
  void chrome.action.setTitle({
    title:
      message(
        connection === 'connected'
          ? working
            ? 'titleWorking'
            : 'titleConnected'
          : connection === 'pairing'
            ? 'titlePairing'
            : connection === 'refused'
              ? 'titleRefused'
              : 'titleSearching',
      ) || 'AelionBot',
  });
  void popupStatus().then((status) =>
    chrome.runtime.sendMessage({ type: 'aelion-status', status }).catch(() => {
      // No popup is open.
    }),
  );
}

chrome.runtime.onMessage.addListener((value: { type?: string }, sender, respond) => {
  if (value?.type === 'aelion-stop' && sender.tab?.id !== undefined) {
    void stop(sender.tab.id);
    return false;
  }
  // Only the extension's own pages (the popup) may do the rest: a page script's messages carry the page's address.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  if (value?.type === 'aelion-stop-all') void stop();
  else if (value?.type === 'aelion-reconnect') void connect(true);
  else if (value?.type === 'aelion-get-status') {
    void popupStatus().then(respond);
    return true;
  }
  return false;
});

// The service worker sleeps when idle; the alarm wakes it to look for the app again.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'aelion-connect') void connect();
});
chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.create('aelion-connect', { periodInMinutes: 0.5 });
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.alarms.create('aelion-connect', { periodInMinutes: 0.5 });
});

publish();
void connect();
