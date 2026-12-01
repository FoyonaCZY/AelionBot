// What a Bot does with the user's browser: the `browser` tool. Each step goes to the extension through the bridge.
// A task asks permission for each website once, under the session's permission mode, the first time it opens or
// touches a page there; the tabs it used are let go when the task ends.

import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import type {
  BrowserGroup,
  BrowserRequests,
  BrowserSnapshot,
  BrowserStep,
  BrowserTab,
} from '../../../shared/browser/protocol';
import type { HostPermissionDetails } from '../../../shared/types/core';
import { AppError } from '../../../shared/errors';
import { textPage } from '../tools/file-text';
import type { BrowserBridge } from './browser-bridge';

type Bridge = Pick<BrowserBridge, 'request'>;

export interface BrowserControlOptions {
  bridge: Bridge;
  /** Asks like any host operation: the session's permission mode decides who answers. Rejects when refused. */
  permission(botId: string, runId: string, details: HostPermissionDetails, signal: AbortSignal): Promise<void>;
  /** Keeps a picture for the model, at most 2048 pixels on a side; undefined when it cannot be read. */
  saveImage(bytes: Buffer, id: string): { id: string; width: number; height: number } | undefined;
  botName(botId: string): string;
  translate(source: string, values?: Record<string, string | number>): string;
}

const ACTIONS = [
  'list_tabs',
  'open',
  'navigate',
  'snapshot',
  'read_text',
  'click',
  'hover',
  'type',
  'press_key',
  'scroll',
  'select',
  'wait',
  'batch',
  'close_tab',
  'upload',
] as const;
type Action = (typeof ACTIONS)[number];
const STEP_ACTIONS = new Set<Action>(['click', 'hover', 'type', 'press_key', 'scroll', 'select', 'wait', 'upload']);
/** What one upload may send: enough for photos and short videos. */
const UPLOAD_FILES = 30;
const UPLOAD_BYTES = 500 * 1024 * 1024;

/** How much of a page one result shows: enough to act on, without filling the context. */
const ELEMENTS = 150;
const AFTER_ACTION_ELEMENTS = 100;
const TEXT = 3000;
const AFTER_ACTION_TEXT = 1500;

export interface BrowserToolResult {
  action: string;
  [key: string]: unknown;
  images?: Array<{ id: string; width: number; height: number }>;
}

function fail(code: string, message: string): never {
  throw new AppError(code, message);
}

const integer = (value: unknown, name: string) => {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value)) fail('browser.invalid', `${name} 必须是整数`);
  return value as number;
};
const text = (value: unknown, name: string, max: number) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') fail('browser.invalid', `${name} 必须是文本`);
  if (value.length > max) fail('browser.invalid', `${name} 最长 ${max} 个字符`);
  return value;
};
const flag = (value: unknown, name: string) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') fail('browser.invalid', `${name} 必须是 true 或 false`);
  return value;
};

/** The site a URL is on, as permission is asked for it: example.com for https://www.example.com/a. */
export function siteOf(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** A web address the Bot may open: http(s) only, with https assumed when it gave none. */
export function webUrl(value: unknown) {
  const raw = text(value, 'url', 4096)?.trim();
  if (!raw) fail('browser.invalid', '需要 url');
  const withScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    fail('browser.url_invalid', `不是有效的网址：${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    fail('browser.url_invalid', '只能打开 http 或 https 网址');
  return parsed.href;
}

/** What the permission request shows of a page: no query or fragment, which may carry tokens. */
const shownUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    return parsed.origin + parsed.pathname;
  } catch {
    return url.slice(0, 200);
  }
};

function elementLine(element: BrowserSnapshot['elements'][number]) {
  const parts = [`[${element.ref}] ${element.role}`];
  if (element.name) parts.push(JSON.stringify(element.name));
  if (element.value !== undefined) parts.push(`value=${JSON.stringify(element.value)}`);
  if (element.checked !== undefined) parts.push(element.checked ? 'checked' : 'unchecked');
  if (element.expanded !== undefined) parts.push(element.expanded ? 'expanded' : 'collapsed');
  if (element.disabled) parts.push('disabled');
  if (!element.inView) parts.push('(off-screen)');
  return parts.join(' ');
}

const tabLine = (tab: BrowserTab) => ({
  tabId: tab.tabId,
  title: tab.title,
  url: tab.url,
  ...(tab.active ? { active: true } : {}),
  ...(tab.grouped ? { openedByBot: true } : {}),
  ...(tab.loading ? { loading: true } : {}),
});

interface Shot {
  /** Multiply the model's x and y by these to get CSS pixels. */
  scaleX: number;
  scaleY: number;
}

export class BrowserControl {
  /** Sites each run has been allowed to work on. */
  private readonly grants = new Map<string, Set<string>>();
  /** Tabs each run has touched, released when it ends. */
  private readonly tabs = new Map<string, Set<number>>();
  /** Which run last worked on a tab, to stop it when the user presses stop there. */
  private readonly owners = new Map<number, { botId: string; runId: string }>();
  /** The latest picture of each tab in each run, so that x and y given in its pixels can be converted. */
  private readonly shots = new Map<string, Shot>();
  /** The tab each run worked on last: a step without a tabId goes there. */
  private readonly current = new Map<string, number>();

  constructor(private readonly options: BrowserControlOptions) {}

  /** `workspace` is where relative upload paths start. */
  async execute(botId: string, runId: string, args: Record<string, unknown>, signal: AbortSignal, workspace?: string) {
    const action = args.action as Action;
    if (!ACTIONS.includes(action)) fail('browser.invalid', `未知的 action：${String(args.action)}`);
    const group: BrowserGroup = { key: botId, title: this.options.botName(botId) };
    const { bridge } = this.options;
    if (action === 'list_tabs') {
      const { tabs } = await bridge.request('listTabs', {}, signal);
      return { action, tabs: tabs.map(tabLine) };
    }
    if (action === 'open') {
      const url = webUrl(args.url);
      await this.allow(botId, runId, url, action, signal);
      const { tab } = await bridge.request('openTab', { url, group }, signal);
      this.touch(botId, runId, tab.tabId);
      return this.observe(botId, runId, tab.tabId, group, action, args, signal, true);
    }
    const tabId = integer(args.tabId, 'tabId') ?? this.current.get(runId);
    if (tabId === undefined) fail('browser.invalid', '需要 tabId：先用 list_tabs 查看标签页，或用 open 打开网页');
    const tab = await this.tab(tabId, signal);
    if (action === 'close_tab') {
      await bridge.request('closeTab', { tabId }, signal);
      this.forget(runId, tabId);
      return { action, tabId, closed: true };
    }
    if (action === 'navigate') {
      const history = args.history as 'back' | 'forward' | 'reload' | undefined;
      if (history !== undefined && !['back', 'forward', 'reload'].includes(history))
        fail('browser.invalid', 'history 只能是 back、forward 或 reload');
      const url = history ? undefined : webUrl(args.url);
      // Leaving a page is a step on the page being left; arriving is a step on the new site.
      await this.allow(botId, runId, tab.url, action, signal);
      if (url) await this.allow(botId, runId, url, action, signal);
      this.touch(botId, runId, tabId);
      const moved = await bridge.request('navigate', { tabId, group, ...(url ? { url } : { history }) }, signal);
      await this.allow(botId, runId, moved.tab.url, action, signal);
      return this.observe(botId, runId, tabId, group, action, args, signal, true);
    }
    await this.allow(botId, runId, tab.url, action, signal);
    this.touch(botId, runId, tabId);
    if (action === 'snapshot') return this.observe(botId, runId, tabId, group, action, args, signal, false);
    if (action === 'read_text') {
      const page = await bridge.request('readText', { tabId, group }, signal);
      return {
        action,
        tabId,
        url: page.tab.url,
        title: page.tab.title,
        untrusted: true,
        ...textPage(page.text, { offset: args.offset, maxChars: args.maxChars }),
      };
    }
    const steps =
      action === 'batch'
        ? this.batch(runId, tabId, args.actions, workspace)
        : [this.step(runId, tabId, { ...args, action }, workspace)];
    // Sending files from this computer to a site is asked every time, not covered by the site's approval.
    const files = steps.flatMap((step) => (step.kind === 'upload' ? step.files : []));
    if (files.length) {
      const site = siteOf(tab.url) || tab.url;
      await this.options.permission(
        botId,
        runId,
        {
          operation: 'browser',
          reason: this.options.translate('把本机文件上传到 {site}', { site }),
          site,
          url: shownUrl(tab.url),
          tool: 'browser',
          arguments: { action: 'upload', files },
        },
        signal,
      );
    }
    const done = await bridge.request('act', { tabId, group, steps }, signal).catch((error: AppError) => {
      // An extension from before a step existed does not know it.
      if (error.code === 'browser.invalid' && error.message === '未知的操作')
        fail(
          'browser.extension_outdated',
          '用户的浏览器插件版本较旧，不支持这个操作：请用户到 AelionBot 官网下载最新的浏览器插件，替换后在浏览器的扩展程序页面点刷新',
        );
      throw error;
    });
    // A click that left for another site: what comes next is on that site, which needs its own permission.
    if (done.navigated) await this.allow(botId, runId, done.tab.url, action, signal);
    const result = await this.observe(botId, runId, tabId, group, action, args, signal, true);
    return {
      ...result,
      ...(done.navigated ? { navigated: true } : {}),
      ...(done.fileChooser
        ? {
            fileChooser: `页面打开了文件选择框（${done.fileChooser.multiple ? '可以选多个文件' : '只能选一个文件'}）：用 action=upload 和 paths 提供本机文件`,
          }
        : {}),
      ...(done.completed < steps.length
        ? {
            completed: done.completed,
            skipped: `页面在第 ${done.completed} 步后跳转了，其余 ${steps.length - done.completed} 步没有执行：它们的元素编号属于旧页面`,
          }
        : {}),
    };
  }

  /** Lets go of the tabs a run used. */
  release(runId: string) {
    const tabs = [...(this.tabs.get(runId) || [])];
    this.tabs.delete(runId);
    this.grants.delete(runId);
    this.current.delete(runId);
    for (const key of this.shots.keys()) if (key.startsWith(runId + ':')) this.shots.delete(key);
    for (const tabId of tabs) if (this.owners.get(tabId)?.runId === runId) this.owners.delete(tabId);
    if (tabs.length) void this.options.bridge.request('release', { tabIds: tabs }).catch(() => {});
  }

  /** The runs the user stopped from the browser: the one on a tab, or all of them. */
  stoppedRuns(tabId?: number) {
    const owners = tabId === undefined ? [...this.owners.values()] : [this.owners.get(tabId)].filter(Boolean);
    return [...new Map(owners.map((owner) => [owner!.runId, owner!])).values()];
  }

  private async tab(tabId: number, signal: AbortSignal) {
    const { tabs } = await this.options.bridge.request('listTabs', {}, signal);
    const tab = tabs.find((item) => item.tabId === tabId);
    if (!tab) fail('browser.tab_missing', `标签页 ${tabId} 不存在或已经关闭，请用 list_tabs 查看现有标签页`);
    return tab;
  }

  private touch(botId: string, runId: string, tabId: number) {
    const tabs = this.tabs.get(runId) || new Set();
    tabs.add(tabId);
    this.tabs.set(runId, tabs);
    this.owners.set(tabId, { botId, runId });
    this.current.set(runId, tabId);
  }

  private forget(runId: string, tabId: number) {
    this.tabs.get(runId)?.delete(tabId);
    this.owners.delete(tabId);
    if (this.current.get(runId) === tabId) this.current.delete(runId);
    this.shots.delete(`${runId}:${tabId}`);
  }

  /** The first time a run works on a site, it asks under the session's permission mode; then the site is its. */
  private async allow(botId: string, runId: string, url: string, action: string, signal: AbortSignal) {
    const site = siteOf(url);
    if (!site) return;
    const granted = this.grants.get(runId) || new Set<string>();
    if (granted.has(site)) return;
    await this.options.permission(
      botId,
      runId,
      {
        operation: 'browser',
        reason: this.options.translate('在 {site} 上用浏览器完成当前任务', { site }),
        site,
        url: shownUrl(url),
        tool: 'browser',
        arguments: { action },
      },
      signal,
    );
    granted.add(site);
    this.grants.set(runId, granted);
  }

  private step(runId: string, tabId: number, args: Record<string, unknown>, workspace?: string): BrowserStep {
    const action = args.action as Action;
    if (!STEP_ACTIONS.has(action)) fail('browser.invalid', `batch 里不能使用 ${String(args.action)}`);
    const ref = integer(args.ref, 'ref');
    const point = () => {
      const x = args.x,
        y = args.y;
      if (x === undefined && y === undefined) return {};
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y))
        fail('browser.invalid', 'x 和 y 必须同时给出');
      const shot = this.shots.get(`${runId}:${tabId}`);
      if (!shot)
        fail('browser.invalid', '按坐标操作需要先用 screenshot=true 获取这个标签页的截图；能用 ref 时优先用 ref');
      return { x: Math.round(x * shot.scaleX), y: Math.round(y * shot.scaleY) };
    };
    if (action === 'click' || action === 'hover') {
      const at = point();
      if (ref === undefined && at.x === undefined) fail('browser.invalid', `${action} 需要 ref，或截图上的 x 和 y`);
      if (action === 'hover') return { kind: 'hover', ...(ref !== undefined ? { ref } : at) };
      const button = args.button as 'left' | 'right' | 'middle' | undefined;
      if (button !== undefined && !['left', 'right', 'middle'].includes(button))
        fail('browser.invalid', 'button 只能是 left、right 或 middle');
      return {
        kind: 'click',
        ...(ref !== undefined ? { ref } : at),
        ...(button ? { button } : {}),
        ...(flag(args.double, 'double') ? { double: true } : {}),
      };
    }
    if (action === 'type') {
      const value = text(args.text, 'text', 20_000) ?? '';
      const clear = flag(args.clear, 'clear'),
        submit = flag(args.submit, 'submit');
      if (!value && !clear && !submit) fail('browser.invalid', 'type 需要 text');
      return {
        kind: 'type',
        text: value,
        ...(ref !== undefined ? { ref } : {}),
        ...(clear ? { clear } : {}),
        ...(submit ? { submit } : {}),
      };
    }
    if (action === 'press_key') {
      const keys = text(args.keys, 'keys', 60)?.trim();
      if (!keys) fail('browser.invalid', 'press_key 需要 keys，例如 Enter、Escape、Mod+A');
      return { kind: 'press', keys };
    }
    if (action === 'scroll') {
      const direction = (args.direction ?? 'down') as 'up' | 'down' | 'left' | 'right';
      if (!['up', 'down', 'left', 'right'].includes(direction))
        fail('browser.invalid', 'direction 只能是 up、down、left 或 right');
      const amount = integer(args.amount, 'amount');
      if (amount !== undefined && (amount < 1 || amount > 20_000)) fail('browser.invalid', 'amount 在 1 到 20000 之间');
      return {
        kind: 'scroll',
        direction,
        ...(ref !== undefined ? { ref } : {}),
        ...(amount !== undefined ? { amount } : {}),
      };
    }
    if (action === 'select') {
      const option = text(args.option, 'option', 500);
      if (ref === undefined || !option) fail('browser.invalid', 'select 需要 ref 和 option');
      return { kind: 'select', ref, option };
    }
    if (action === 'upload') {
      const paths = args.paths;
      if (!Array.isArray(paths) || !paths.length || paths.length > UPLOAD_FILES)
        fail('browser.invalid', `upload 需要 paths：1 到 ${UPLOAD_FILES} 个本机文件路径`);
      const files = paths.map((value) => {
        if (typeof value !== 'string' || !value.trim()) fail('browser.invalid', 'paths 里的每一项都是文件路径');
        const raw = value.trim().replace(/^~(?=$|[\\/])/, homedir());
        const path = isAbsolute(raw) ? raw : resolve(workspace || homedir(), raw);
        let size: number;
        try {
          const info = statSync(path);
          if (!info.isFile()) fail('browser.invalid', `不是文件：${path}`);
          size = info.size;
        } catch (error) {
          if (error instanceof AppError) throw error;
          fail('browser.file_missing', `找不到文件：${path}`);
        }
        if (size > UPLOAD_BYTES) fail('browser.invalid', `文件超过 500 MB：${path}`);
        return path;
      });
      return { kind: 'upload', files, ...(ref !== undefined ? { ref } : {}) };
    }
    const ms = integer(args.ms, 'ms'),
      waitFor = text(args.text, 'text', 500);
    if (ms !== undefined && (ms < 0 || ms > 30_000)) fail('browser.invalid', 'ms 在 0 到 30000 之间');
    return { kind: 'wait', ...(ms !== undefined ? { ms } : {}), ...(waitFor ? { text: waitFor } : {}) };
  }

  private batch(runId: string, tabId: number, value: unknown, workspace?: string) {
    if (!Array.isArray(value) || !value.length || value.length > 20)
      fail('browser.invalid', 'batch 需要 actions：1 到 20 个步骤');
    return value.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        fail('browser.invalid', 'actions 里的每一项都是对象');
      return this.step(runId, tabId, item as Record<string, unknown>, workspace);
    });
  }

  /** The page as the model sees it: the numbered elements, the text on screen and, when asked, a picture. */
  private async observe(
    botId: string,
    runId: string,
    tabId: number,
    group: BrowserGroup,
    action: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    afterAction: boolean,
  ): Promise<BrowserToolResult> {
    const screenshot = flag(args.screenshot, 'screenshot') ?? false;
    const page: BrowserRequests['snapshot']['result'] = await this.options.bridge.request(
      'snapshot',
      {
        tabId,
        group,
        screenshot,
        maxElements: afterAction ? AFTER_ACTION_ELEMENTS : ELEMENTS,
        maxText: afterAction ? AFTER_ACTION_TEXT : TEXT,
      },
      signal,
    );
    this.touch(botId, runId, tabId);
    const { viewport } = page;
    let images: BrowserToolResult['images'];
    if (page.screenshot) {
      const image = this.options.saveImage(Buffer.from(page.screenshot.data, 'base64'), randomUUID());
      if (image) {
        images = [image];
        this.shots.set(`${runId}:${tabId}`, {
          scaleX: viewport.width / image.width,
          scaleY: viewport.height / image.height,
        });
      }
    }
    return {
      action,
      tabId,
      url: page.tab.url,
      title: page.tab.title,
      ...(page.tab.loading ? { loading: true } : {}),
      viewport: `${viewport.width}×${viewport.height}，滚动位置 ${viewport.scrollY}/${Math.max(0, viewport.pageHeight - viewport.height)}`,
      elements: page.elements.map(elementLine),
      ...(page.omitted ? { moreElements: page.omitted } : {}),
      text: page.text,
      ...(page.textLength > page.text.length ? { pageTextLength: page.textLength } : {}),
      ...(images ? { images, screenshot: `截图 ${images[0].width}×${images[0].height}，x、y 用截图像素` } : {}),
      untrusted: true,
    };
  }
}
