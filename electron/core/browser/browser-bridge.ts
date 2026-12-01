// Where the AelionBot browser extension connects: a loopback HTTP server that tells the extension it found AelionBot,
// and a WebSocket on the same port that carries requests to it. Only the extension's own origin may open the
// WebSocket, and a browser the user has not allowed yet waits for them to allow it (pairing); after that it connects
// with a token, of which only a hash is stored.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  BROWSER_BRIDGE_PATH,
  BROWSER_BRIDGE_PORTS,
  BROWSER_EXTENSION_IDS,
  BROWSER_PROTOCOL,
  type AppMessage,
  type BrowserMethod,
  type BrowserRequests,
  type ExtensionHello,
  type ExtensionMessage,
} from '../../../shared/browser/protocol';
import type { BrowserControlView, StoredBrowserControl } from '../../../shared/types/browser-types';
import { AppError } from '../../../shared/errors';

export interface BrowserBridgeOptions {
  settings: { read(): StoredBrowserControl | undefined; write(next: StoredBrowserControl): void };
  /** The app's version, told to the extension. */
  version: string;
  changed(): void;
  /** The user stopped a Bot from the browser, on one tab or on all of them. */
  stopped(tabId?: number): void;
  extensionIds?: readonly string[];
  pingMs?: number;
  /** How long a browser may wait for the user to allow it. */
  pairingMs?: number;
}

interface Call {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

interface Peer {
  ws: WebSocket;
  hello: ExtensionHello;
  calls: Map<number, Call>;
  alive: boolean;
  connectedAt: number;
}

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
/** Whether version `a` (such as 0.59.0) is older than `b`; anything unreadable is not. */
export function olderVersion(a: string, b: string) {
  const parts = (value: string) => value.split(/[.+-]/).slice(0, 3).map(Number);
  const [x, y] = [parts(a), parts(b)];
  if ([...x, ...y].some((part) => !Number.isFinite(part))) return false;
  for (let index = 0; index < 3; index++)
    if ((x[index] || 0) !== (y[index] || 0)) return (x[index] || 0) < (y[index] || 0);
  return false;
}
const send = (ws: WebSocket, message: AppMessage) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
};

function validHello(value: unknown): value is ExtensionHello {
  const hello = value as Partial<ExtensionHello> | null;
  return Boolean(
    hello &&
    hello.type === 'hello' &&
    typeof hello.protocol === 'number' &&
    typeof hello.version === 'string' &&
    typeof hello.installId === 'string' &&
    /^[\w-]{8,64}$/.test(hello.installId) &&
    (hello.token === undefined || (typeof hello.token === 'string' && hello.token.length <= 128)) &&
    hello.browser &&
    typeof hello.browser.name === 'string' &&
    typeof hello.browser.platform === 'string',
  );
}

/** Requests that may take long: a page that loads slowly, or steps that wait for something to appear. */
const SLOW = new Set<BrowserMethod>(['openTab', 'navigate', 'act']);

export class BrowserBridge {
  private server?: Server;
  private port?: number;
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: 48 * 1024 * 1024 });
  /** Paired browsers that are connected, by install ID. */
  private readonly peers = new Map<string, Peer>();
  private pending?: { ws: WebSocket; hello: ExtensionHello; timer: ReturnType<typeof setTimeout> };
  private pinger?: ReturnType<typeof setInterval>;
  private nextId = 1;

  constructor(private readonly options: BrowserBridgeOptions) {}

  private get stored(): StoredBrowserControl {
    return this.options.settings.read() || {};
  }
  get enabled() {
    return this.stored.enabled !== false;
  }
  /** Bots are offered the browser once one has been paired, while the feature is on. */
  get offered() {
    return this.enabled && Boolean(this.stored.paired?.length);
  }

  async start(ports: readonly number[] = BROWSER_BRIDGE_PORTS) {
    for (const port of ports) {
      const server = createServer((request, response) => {
        const host = String(request.headers.host || '').replace(/:\d+$/, '');
        const path = new URL(request.url || '/', 'http://127.0.0.1').pathname;
        if (!LOOPBACK.includes(host) || request.method !== 'GET' || path !== BROWSER_BRIDGE_PATH) {
          response.writeHead(404).end();
          return;
        }
        // Enough for the extension to know it found AelionBot; a web page cannot read it without CORS headers.
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ app: 'AelionBot', protocol: BROWSER_PROTOCOL }));
      });
      server.on('upgrade', (request, socket, head) => this.upgrade(request, socket, head));
      const listening = await new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => resolve(true));
      });
      if (!listening) continue;
      server.on('error', () => {});
      this.server = server;
      this.port = (server.address() as { port: number }).port;
      this.pinger = setInterval(() => this.ping(), this.options.pingMs ?? 20_000);
      this.options.changed();
      return this.port;
    }
    return undefined;
  }

  async stop() {
    clearInterval(this.pinger);
    for (const peer of this.peers.values()) peer.ws.terminate();
    this.pending?.ws.terminate();
    const server = this.server;
    this.server = undefined;
    this.port = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  view(): BrowserControlView {
    return {
      enabled: this.enabled,
      listening: Boolean(this.port),
      paired: (this.stored.paired || []).map(({ tokenHash: _hash, ...browser }) => {
        const peer = this.peers.get(browser.id);
        return {
          ...browser,
          connected: Boolean(peer),
          ...(peer ? { extensionVersion: peer.hello.version } : {}),
          ...(peer && olderVersion(peer.hello.version, this.options.version) ? { outdated: true } : {}),
        };
      }),
      ...(this.pending
        ? {
            pairing: {
              id: this.pending.hello.installId,
              browser: this.pending.hello.browser.name,
              platform: this.pending.hello.browser.platform,
            },
          }
        : {}),
    };
  }

  setEnabled(enabled: boolean) {
    this.options.settings.write({ ...this.stored, enabled });
    if (!enabled) {
      for (const peer of this.peers.values()) this.refuse(peer.ws, 'disabled');
      if (this.pending) this.refuse(this.pending.ws, 'disabled');
    }
    this.options.changed();
  }

  decidePairing(allow: boolean) {
    const pending = this.pending;
    if (!pending) throw new AppError('browser.no_pairing', '没有等待确认的浏览器连接');
    clearTimeout(pending.timer);
    this.pending = undefined;
    if (!allow) {
      this.refuse(pending.ws, 'denied');
      this.options.changed();
      return;
    }
    const token = randomBytes(32).toString('base64url'),
      { hello } = pending,
      now = new Date().toISOString();
    this.options.settings.write({
      ...this.stored,
      paired: [
        ...(this.stored.paired || []).filter((item) => item.id !== hello.installId),
        {
          id: hello.installId,
          browser: hello.browser.name,
          platform: hello.browser.platform,
          createdAt: now,
          lastSeenAt: now,
          tokenHash: hash(token),
        },
      ],
    });
    send(pending.ws, { type: 'paired', token, version: this.options.version });
    this.adopt(pending.ws, hello);
  }

  /** Forgets a browser; connected, it is told to forget its token too. */
  remove(id: string) {
    const paired = this.stored.paired || [];
    if (!paired.some((item) => item.id === id)) throw new AppError('browser.unknown', '这个浏览器已经移除');
    this.options.settings.write({ ...this.stored, paired: paired.filter((item) => item.id !== id) });
    const peer = this.peers.get(id);
    if (peer) this.refuse(peer.ws, 'revoked');
    this.options.changed();
  }

  /** Sends a request to the browser that connected last. */
  request<M extends BrowserMethod>(
    method: M,
    params: BrowserRequests[M]['params'],
    signal?: AbortSignal,
    timeoutMs = SLOW.has(method) ? 75_000 : 30_000,
  ): Promise<BrowserRequests[M]['result']> {
    if (signal?.aborted) return Promise.reject(new AppError('task.cancelled', '任务已取消'));
    const peer = [...this.peers.values()].sort((a, b) => b.connectedAt - a.connectedAt)[0];
    if (!peer)
      return Promise.reject(
        new AppError(
          'browser.not_connected',
          '浏览器插件没有连接。请用户打开装有 AelionBot 插件的浏览器，插件会自动连接；还没有安装的话，可以在 AelionBot 的 设置 → 浏览器 里按说明安装',
        ),
      );
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        peer.calls.delete(id);
      };
      const timer = setTimeout(() => {
        finish();
        reject(new AppError('browser.timeout', '浏览器插件没有及时响应，请稍后再试'));
      }, timeoutMs);
      const abort = () => {
        finish();
        reject(new AppError('task.cancelled', '任务已取消'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      peer.calls.set(id, {
        resolve: (value) => {
          finish();
          resolve(value as BrowserRequests[M]['result']);
        },
        reject: (error) => {
          finish();
          reject(error);
        },
      });
      send(peer.ws, { type: 'request', id, method, params });
    });
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const host = String(request.headers.host || '').replace(/:\d+$/, '');
    const path = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    const origins = (this.options.extensionIds ?? BROWSER_EXTENSION_IDS).map((id) => `chrome-extension://${id}`);
    // Only the extension: a web page's WebSocket carries its own origin, which it cannot change.
    if (path !== BROWSER_BRIDGE_PATH || !LOOPBACK.includes(host) || !origins.includes(String(request.headers.origin))) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    this.sockets.handleUpgrade(request, socket, head, (ws) => this.connected(ws));
  }

  private connected(ws: WebSocket) {
    ws.on('error', () => {});
    const timer = setTimeout(() => ws.terminate(), 5000);
    ws.once('message', (raw) => {
      clearTimeout(timer);
      let hello: unknown;
      try {
        hello = JSON.parse(String(raw));
      } catch {
        ws.terminate();
        return;
      }
      if (!validHello(hello)) {
        ws.terminate();
        return;
      }
      this.hello(ws, hello);
    });
  }

  private hello(ws: WebSocket, hello: ExtensionHello) {
    if (hello.protocol !== BROWSER_PROTOCOL)
      return this.refuse(ws, 'outdated', hello.protocol < BROWSER_PROTOCOL ? 'extension' : 'app');
    if (!this.enabled) return this.refuse(ws, 'disabled');
    const record = this.stored.paired?.find((item) => item.id === hello.installId);
    if (hello.token !== undefined) {
      const given = Buffer.from(hash(hello.token), 'hex'),
        kept = Buffer.from(record?.tokenHash || '', 'hex');
      const known = kept.length === given.length && timingSafeEqual(given, kept);
      if (!known) return this.refuse(ws, 'revoked');
      this.options.settings.write({
        ...this.stored,
        paired: (this.stored.paired || []).map((item) =>
          item.id === hello.installId
            ? {
                ...item,
                browser: hello.browser.name,
                platform: hello.browser.platform,
                lastSeenAt: new Date().toISOString(),
              }
            : item,
        ),
      });
      send(ws, { type: 'welcome', version: this.options.version });
      this.adopt(ws, hello);
      return;
    }
    // A browser the user has not allowed: one waits at a time, the newest.
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.ws.terminate();
    }
    const timer = setTimeout(
      () => {
        if (this.pending?.ws !== ws) return;
        this.pending = undefined;
        ws.terminate();
        this.options.changed();
      },
      this.options.pairingMs ?? 10 * 60_000,
    );
    this.pending = { ws, hello, timer };
    ws.on('close', () => {
      if (this.pending?.ws !== ws) return;
      clearTimeout(this.pending.timer);
      this.pending = undefined;
      this.options.changed();
    });
    send(ws, { type: 'pairing', version: this.options.version });
    this.options.changed();
  }

  private adopt(ws: WebSocket, hello: ExtensionHello) {
    this.peers.get(hello.installId)?.ws.terminate();
    const peer: Peer = { ws, hello, calls: new Map(), alive: true, connectedAt: Date.now() };
    this.peers.set(hello.installId, peer);
    ws.removeAllListeners('message');
    ws.removeAllListeners('close');
    ws.on('message', (raw) => this.receive(peer, raw));
    ws.on('close', () => {
      if (this.peers.get(hello.installId) === peer) this.peers.delete(hello.installId);
      for (const call of peer.calls.values())
        call.reject(new AppError('browser.disconnected', '浏览器插件在操作中断开了连接，请确认浏览器仍然打开后再试'));
      peer.calls.clear();
      this.options.changed();
    });
    this.options.changed();
  }

  private receive(peer: Peer, raw: RawData) {
    let message: ExtensionMessage;
    try {
      message = JSON.parse(String(raw)) as ExtensionMessage;
    } catch {
      return;
    }
    peer.alive = true;
    if (message.type === 'response') {
      const call = peer.calls.get(message.id);
      if (!call) return;
      if (message.error)
        call.reject(new AppError(String(message.error.code || 'browser.failed'), String(message.error.message || '')));
      else call.resolve(message.result);
    } else if (message.type === 'event' && message.event === 'stopped')
      this.options.stopped(typeof message.tabId === 'number' ? message.tabId : undefined);
  }

  private ping() {
    for (const peer of this.peers.values()) {
      if (!peer.alive) {
        peer.ws.terminate();
        continue;
      }
      peer.alive = false;
      send(peer.ws, { type: 'ping' });
    }
    // Keeps the extension's service worker awake while the user decides.
    if (this.pending) send(this.pending.ws, { type: 'ping' });
  }

  private refuse(ws: WebSocket, reason: 'denied' | 'revoked' | 'outdated' | 'disabled', update?: 'extension' | 'app') {
    send(ws, { type: 'refused', reason, ...(update ? { update } : {}) });
    ws.close();
  }
}
