import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import WebSocket from 'ws';
import { settle, until } from './helpers';
import { BrowserBridge, olderVersion } from '../electron/core/browser/browser-bridge';
import {
  BROWSER_BRIDGE_PATH,
  BROWSER_EXTENSION_IDS,
  BROWSER_PROTOCOL,
  type AppMessage,
  type ExtensionHello,
} from '../shared/browser/protocol';
import type { StoredBrowserControl } from '../shared/types/browser-types';

const ORIGIN = `chrome-extension://${BROWSER_EXTENSION_IDS[0]}`;

async function fixture(t: test.TestContext) {
  let stored: StoredBrowserControl | undefined;
  const stopped: Array<number | undefined> = [];
  let changes = 0;
  const bridge = new BrowserBridge({
    settings: { read: () => stored, write: (next) => void (stored = next) },
    version: '9.9.9',
    changed: () => changes++,
    stopped: (tabId) => stopped.push(tabId),
    pingMs: 60_000,
  });
  const port = await bridge.start([0]);
  assert.ok(port);
  t.after(() => bridge.stop());
  return { bridge, port: port!, stopped, stored: () => stored, changes: () => changes };
}

/** Plays the extension: connects with its origin, says hello, and answers requests through `serve`. */
async function extension(
  port: number,
  hello: Partial<ExtensionHello> = {},
  { origin = ORIGIN, serve }: { origin?: string; serve?: (method: string, params: unknown) => unknown } = {},
) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${BROWSER_BRIDGE_PATH}`, { headers: { Origin: origin } });
  const received: AppMessage[] = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(String(raw)) as AppMessage;
    received.push(message);
    if (message.type === 'request' && serve) {
      try {
        ws.send(JSON.stringify({ type: 'response', id: message.id, result: serve(message.method, message.params) }));
      } catch (error) {
        ws.send(
          JSON.stringify({
            type: 'response',
            id: message.id,
            error: { code: (error as { code?: string }).code || 'browser.invalid', message: (error as Error).message },
          }),
        );
      }
    }
  });
  const closed = new Promise<void>((resolve) => ws.on('close', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(
    JSON.stringify({
      type: 'hello',
      protocol: BROWSER_PROTOCOL,
      version: '1.0.0',
      installId: 'install-one',
      browser: { name: 'Chrome', version: '158', platform: 'mac' },
      ...hello,
    }),
  );
  return { ws, received, closed };
}

test('a new browser waits for the user, then connects with its token from then on', async (t) => {
  const { bridge, port, stored } = await fixture(t);
  assert.equal(bridge.offered, false);
  const first = await extension(port);
  await until(() => first.received.some((message) => message.type === 'pairing'));
  assert.deepEqual(bridge.view().pairing, { id: 'install-one', browser: 'Chrome', platform: 'mac' });
  bridge.decidePairing(true);
  await until(() => first.received.some((message) => message.type === 'paired'));
  const paired = first.received.find((message) => message.type === 'paired') as { token: string };
  assert.ok(paired.token.length >= 40);
  // Only a hash of the token is kept.
  assert.ok(!JSON.stringify(stored()).includes(paired.token));
  assert.equal(bridge.offered, true);
  assert.deepEqual(
    bridge.view().paired.map(({ id, connected, extensionVersion, outdated }) => ({
      id,
      connected,
      extensionVersion,
      outdated,
    })),
    // The app here is 9.9.9: a 1.0.0 extension is behind it.
    [{ id: 'install-one', connected: true, extensionVersion: '1.0.0', outdated: true }],
  );
  first.ws.close();
  await first.closed;
  await until(() => !bridge.view().paired[0].connected);

  // Next time it brings the token and is let straight in.
  const again = await extension(port, { token: paired.token }, { serve: () => ({ tabs: [] }) });
  await until(() => again.received.some((message) => message.type === 'welcome'));
  assert.equal(bridge.view().pairing, undefined);
  assert.deepEqual(await bridge.request('listTabs', {}), { tabs: [] });
  again.ws.close();
  await again.closed;

  // A token that does not match is refused, and the extension is told to forget it.
  const wrong = await extension(port, { token: 'not-the-token' });
  await wrong.closed;
  assert.deepEqual(wrong.received, [{ type: 'refused', reason: 'revoked' }]);
});

test('only the extension may connect, and only through a loopback name', async (t) => {
  const { port, bridge } = await fixture(t);
  await assert.rejects(extension(port, {}, { origin: 'https://example.com' }));
  await assert.rejects(extension(port, {}, { origin: 'chrome-extension://someoneelseaaaaaaaaaaaaaaaaaaaaa' }));
  assert.equal(bridge.view().pairing, undefined);
  const get = (host: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = httpRequest(
        { host: '127.0.0.1', port, path: BROWSER_BRIDGE_PATH, headers: { Host: host } },
        (response) => {
          let body = '';
          response.on('data', (chunk) => (body += chunk));
          response.on('end', () => resolve({ status: response.statusCode || 0, body }));
        },
      );
      request.on('error', reject);
      request.end();
    });
  const found = await get(`127.0.0.1:${port}`);
  assert.equal(found.status, 200);
  assert.deepEqual(JSON.parse(found.body), { app: 'AelionBot', protocol: BROWSER_PROTOCOL });
  // A rebinding attack arrives with the attacker's host name.
  assert.equal((await get(`evil.example:${port}`)).status, 404);
});

test('a refused, outdated or switched-off browser is told why', async (t) => {
  const { bridge, port } = await fixture(t);
  const denied = await extension(port);
  await until(() => denied.received.length === 1);
  bridge.decidePairing(false);
  await denied.closed;
  assert.deepEqual(denied.received.at(-1), { type: 'refused', reason: 'denied' });
  assert.equal(bridge.view().paired.length, 0);
  assert.throws(() => bridge.decidePairing(true), { code: 'browser.no_pairing' });

  const old = await extension(port, { protocol: BROWSER_PROTOCOL - 1 });
  await old.closed;
  assert.deepEqual(old.received, [{ type: 'refused', reason: 'outdated', update: 'extension' }]);
  const newer = await extension(port, { protocol: BROWSER_PROTOCOL + 1 });
  await newer.closed;
  assert.deepEqual(newer.received, [{ type: 'refused', reason: 'outdated', update: 'app' }]);

  bridge.setEnabled(false);
  const off = await extension(port);
  await off.closed;
  assert.deepEqual(off.received, [{ type: 'refused', reason: 'disabled' }]);
});

test('requests reach the browser, its errors come back with their codes, and its stop button stops the task', async (t) => {
  const { bridge, port, stopped } = await fixture(t);
  await assert.rejects(bridge.request('listTabs', {}), { code: 'browser.not_connected' });
  const peer = await extension(
    port,
    {},
    {
      serve: (method, params) => {
        if (method === 'closeTab')
          throw Object.assign(new Error('只能关闭 Bot 自己打开的标签页'), { code: 'browser.not_grouped' });
        return { echoed: method, params };
      },
    },
  );
  await until(() => peer.received.length === 1);
  bridge.decidePairing(true);
  await until(() => bridge.view().paired[0]?.connected === true);
  assert.deepEqual(await bridge.request('readText', { tabId: 4, group: { key: 'b', title: 'B' } }), {
    echoed: 'readText',
    params: { tabId: 4, group: { key: 'b', title: 'B' } },
  });
  await assert.rejects(bridge.request('closeTab', { tabId: 4 }), { code: 'browser.not_grouped' });
  // An aborted task stops waiting.
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(bridge.request('listTabs', {}, controller.signal), { code: 'task.cancelled' });

  peer.ws.send(JSON.stringify({ type: 'event', event: 'stopped', tabId: 4 }));
  peer.ws.send(JSON.stringify({ type: 'event', event: 'stopped' }));
  await until(() => stopped.length === 2);
  assert.deepEqual(stopped, [4, undefined]);
});

test('a request in flight fails when the browser goes away, and a removed browser is told to forget its token', async (t) => {
  const { bridge, port } = await fixture(t);
  const peer = await extension(port);
  await until(() => peer.received.length === 1);
  bridge.decidePairing(true);
  await until(() => bridge.view().paired[0]?.connected === true);
  const waiting = bridge.request('snapshot', {
    tabId: 1,
    group: { key: 'b', title: 'B' },
    maxElements: 10,
    maxText: 10,
  });
  await until(() => peer.received.some((message) => message.type === 'request'));
  peer.ws.close();
  await assert.rejects(waiting, { code: 'browser.disconnected' });

  const back = await extension(port, {
    token: (peer.received.find((message) => message.type === 'paired') as { token: string }).token,
  });
  await until(() => back.received.some((message) => message.type === 'welcome'));
  bridge.remove('install-one');
  await back.closed;
  assert.deepEqual(back.received.at(-1), { type: 'refused', reason: 'revoked' });
  assert.equal(bridge.offered, false);
  await settle(50);
  assert.throws(() => bridge.remove('install-one'), { code: 'browser.unknown' });
});

test('versions compare by their numbers', () => {
  assert.equal(olderVersion('0.59.0', '0.59.1'), true);
  assert.equal(olderVersion('0.59.1', '0.59.1'), false);
  assert.equal(olderVersion('0.60.0', '0.59.9'), false);
  assert.equal(olderVersion('0.9.0', '0.10.0'), true);
  assert.equal(olderVersion('dev', '0.59.0'), false);
});
