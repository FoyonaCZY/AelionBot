// The office capabilities WeCom opens to AI agents (https://work.weixin.qq.com/nl/index/aicli): calendar, meetings,
// to-dos, documents, sheets, smart sheets, smart pages, mail, WeDrive, contacts, chats and messages, reached through
// the same smart bot (BotID and Secret) as the WeCom connector. This is the client side of WeCom's own CLI
// (github.com/WecomTeam/wecom-cli 1.3.4, MIT): a signed token, services and their JSON schemas discovered from the
// server, calls wrapped as {"payload": "<JSON>"} with replies in {errcode, errmsg, results_json}, long tasks polled
// to completion, local files uploaded first and files in replies kept as the Bot's attachments.
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../../../shared/errors';

const BASE_URL = 'https://qyapi.weixin.qq.com/cli';
const AUTH_URL = 'https://qyapi.weixin.qq.com/cgi-bin/aibot/cli/get_cli_config';
const TOKEN_EXPIRED = 853004;
/** The backend's code for a request that does not fit the method. */
const USAGE_ERROR = 10021;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_RANGE_BYTES = 64 * 1024 * 1024;
const MAX_RANGE_SEGMENTS = 4096;
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const CATALOG_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 120_000;
const TASK_TIMEOUT_S = 120;
/** Text the API returns as a "file" (a document's content, a mail, a sheet range) is given inline up to this size. */
const INLINE_TEXT_CHARS = 60_000;
/** Identifies the client as wecom-cli does; the version is the CLI protocol this client follows. */
const CLIENT_INFO = JSON.stringify({
  platform: `${{ darwin: 'macos', win32: 'windows' }[process.platform as string] || process.platform}/${
    { arm64: 'aarch64', x64: 'x86_64' }[process.arch as string] || process.arch
  }`,
  version: '1.3.4',
  distribution: 'aelionbot',
});
/** The last part of a method that only reads; the rest change something and are approved like other writes. */
const READ_VERBS = new Set(['get', 'list', 'search', 'query', 'whoami', 'download']);

export interface WecomCredentials {
  connectorId: string;
  botId: string;
  secret: string;
}
type Schema = Record<string, any>;
interface MethodEntry {
  /** Dotted: service.resource.method. */
  name: string;
  service: string;
  url: string;
  description: string;
  request?: Schema;
  response?: Schema;
  rangeSize?: number;
  longTask: boolean;
  confirm: boolean;
  schemas: Record<string, Schema>;
}
interface Catalog {
  services: Array<{ name: string; description: string; aliases: string[] }>;
  methods: Map<string, MethodEntry>;
}
export interface WecomFile {
  name: string;
  bytes: Buffer;
}
export interface WecomCallHooks {
  signal: AbortSignal;
  /** Reads a file the model named: an attachment ID or a path. */
  readFile(ref: unknown): Promise<WecomFile>;
  /** Keeps a file a reply carried; what it returns stands for the file in the result. */
  saveFile(file: WecomFile, mime?: string): unknown;
}
interface Inner {
  result?: unknown;
  error?: { code?: number; message?: string };
  taskid?: string;
  poll_mode?: number;
  long_task_poll?: { done?: boolean; task_timeout?: number; polling_interval_ms?: number };
}
type Reply = { kind: 'json'; inner: Inner } | { kind: 'binary'; bytes: Buffer; response: Response };

class TokenExpired extends Error {}

const object = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function wecomError(code: number | undefined, message: string | undefined, url: string) {
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (code === USAGE_ERROR)
    return new AppError(
      'wecom.usage',
      `企业微信认为参数不对（${path}）：${message || '参数错误'}。用 wecom_list 核对这个方法的参数`,
    );
  return new AppError('wecom.api_error', `企业微信返回错误 ${code ?? ''}（${path}）：${message || '未知错误'}`.trim());
}

/** Inlines bare `$ref` names from the service's schemas (siblings of a `$ref` merge over it) and cuts cycles. */
function resolveSchema(
  schema: unknown,
  schemas: Record<string, Schema>,
  forModel: boolean,
  stack: string[] = [],
): Schema | undefined {
  if (!object(schema)) return schema as Schema | undefined;
  let node: Schema = schema;
  if (typeof node.$ref === 'string') {
    const name = node.$ref.replace(/^#\/(?:schemas|\$defs|definitions)\//, ''),
      { $ref: _ref, ...siblings } = node;
    if (stack.includes(name) || !schemas[name])
      return { type: 'object', description: `${siblings.description || ''}（结构同上层 ${name}）`.trim() };
    return resolveSchema(merge(schemas[name], siblings), schemas, forModel, [...stack, name]);
  }
  const out: Schema = {};
  for (const [key, value] of Object.entries(node)) {
    if (forModel && (key.startsWith('x-wecom') || (key === 'format' && typeof value !== 'string'))) continue;
    if (key === 'properties' && object(value)) {
      const properties: Schema = {};
      for (const [name, child] of Object.entries(value)) {
        if (forModel && object(child) && child['x-wecom-hidden']) continue;
        const resolved = resolveSchema(child, schemas, forModel, stack);
        if (forModel && object(child) && child['x-wecom-file-upload'] && resolved)
          resolved.description = `${resolved.description || ''}（本机文件路径或附件 ID，会先上传）`;
        properties[name] = resolved;
      }
      out.properties = properties;
    } else if (key === 'required' && Array.isArray(value) && forModel && object(node.properties)) {
      out.required = value.filter((name) => !node.properties[name]?.['x-wecom-hidden']);
    } else if (['items', 'additionalProperties', 'not'].includes(key) && object(value))
      out[key] = resolveSchema(value, schemas, forModel, stack);
    else if (['oneOf', 'anyOf', 'allOf'].includes(key) && Array.isArray(value))
      out[key] = value.map((item) => resolveSchema(item, schemas, forModel, stack));
    else out[key] = value;
  }
  return out;
}
function merge(base: Schema, over: Schema): Schema {
  const out: Schema = { ...base };
  for (const [key, value] of Object.entries(over))
    out[key] = object(value) && object(base[key]) ? merge(base[key], value) : value;
  return out;
}
function has(schema: unknown, key: string, seen = new Set<unknown>()): boolean {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return false;
  seen.add(schema);
  if (object(schema) && schema[key]) return true;
  return Object.values(schema).some((value) => has(value, key, seen));
}

/** A file name from Content-Disposition (filename* first), or undefined. */
function dispositionName(header: string | null) {
  if (!header) return;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)?''([^;]+)/.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      /* Falls through to the plain name. */
    }
  }
  return /filename\s*=\s*"?([^";]+)"?/.exec(header)?.[1]?.trim();
}

export class WecomOffice {
  private tokens = new Map<string, Promise<string>>();
  private catalogs = new Map<string, { at: number; catalog: Promise<Catalog> }>();
  private fetch: typeof fetch;
  private base: string;
  private auth: string;
  private minPollMs: number;
  constructor(
    private deps: {
      /** The smart bot behind the Bot's WeCom connector, when it has one that allows office capabilities. */
      credentials(botId: string): WecomCredentials | undefined;
      fetch?: typeof fetch;
      baseUrl?: string;
      authUrl?: string;
      /** Shortest wait between long-task polls; tests shorten it. */
      minPollMs?: number;
    },
  ) {
    this.fetch = deps.fetch || fetch;
    this.base = (deps.baseUrl || BASE_URL).replace(/\/+$/, '');
    this.auth = deps.authUrl || AUTH_URL;
    this.minPollMs = deps.minPollMs ?? 500;
  }
  available(botId: string) {
    return Boolean(this.deps.credentials(botId));
  }
  /** Whether a method only reads, so it is approved as a read. */
  static readOnly(method: string) {
    return READ_VERBS.has(method.split('.').at(-1) || '');
  }
  /** Services and their methods, optionally narrowed by a keyword. */
  async list(botId: string, query: string, signal: AbortSignal) {
    const catalog = await this.catalog(botId, signal),
      needle = query.trim().toLowerCase();
    return {
      services: catalog.services
        .map((service) => {
          const serviceMatch =
            !needle ||
            [service.name, service.description, ...service.aliases].some((text) => text.toLowerCase().includes(needle));
          const methods = [...catalog.methods.values()]
            .filter((method) => method.service === service.name)
            .filter(
              (method) =>
                serviceMatch ||
                method.name.toLowerCase().includes(needle) ||
                method.description.toLowerCase().includes(needle),
            )
            .map((method) => ({ method: method.name, description: method.description }));
          return { service: service.name, description: service.description, methods };
        })
        .filter((service) => service.methods.length),
    };
  }
  /** A method's description, its parameters as one JSON schema, and what to expect from it. */
  async describe(botId: string, name: string, signal: AbortSignal) {
    const method = await this.method(botId, name, signal),
      parameters = resolveSchema(method.request, method.schemas, true) || { type: 'object', properties: {} },
      notes: string[] = [];
    if (method.longTask) notes.push('耗时任务：调用会等到完成，最多约 2 分钟。');
    if (method.confirm) notes.push('会对外发送或覆盖内容：只在用户明确要求时调用。');
    if (has(method.response, 'x-wecom-file-save') || method.rangeSize)
      notes.push('返回的文件会存为 Bot 的附件，文字内容较短时直接给出。');
    return { method: method.name, description: method.description, parameters, ...(notes.length ? { notes } : {}) };
  }
  /** Calls a method and returns its result, with files uploaded before and kept after. */
  async call(botId: string, name: string, args: Record<string, unknown>, hooks: WecomCallHooks) {
    const credentials = this.credentials(botId),
      method = await this.method(botId, name, hooks.signal),
      request = resolveSchema(method.request, method.schemas, false) || {},
      response = resolveSchema(method.response, method.schemas, false),
      multipart = has(request, 'x-wecom-octet-stream');
    const payload = multipart ? args : await this.uploadFiles(credentials, args, request, hooks);
    const reply = await this.authorized(credentials, hooks.signal, async (token) => {
      const body = multipart ? await this.multipartBody(payload, request, hooks) : undefined;
      const first = await this.send(method.url, token, hooks.signal, {
        ...(body ? { form: body } : { json: { payload: JSON.stringify(payload) } }),
        ...(method.rangeSize ? { range: [0, Math.min(method.rangeSize, MAX_RANGE_BYTES) - 1] } : {}),
      });
      if (first.kind === 'binary') return method.rangeSize ? this.ranged(method, token, payload, first, hooks) : first;
      return first.inner.taskid ? this.poll(method.url, token, first.inner, hooks.signal) : first;
    });
    if (reply.kind === 'binary') {
      const type = reply.response.headers.get('content-type') || 'application/octet-stream',
        file = {
          name: dispositionName(reply.response.headers.get('content-disposition')) || `${name.replace(/\./g, '_')}.bin`,
          bytes: reply.bytes,
        };
      return { file: hooks.saveFile(file, type.split(';')[0]), size: reply.bytes.length, content_type: type };
    }
    return this.keepFiles(this.result(reply.inner, method.url), response, hooks);
  }

  private credentials(botId: string) {
    const credentials = this.deps.credentials(botId);
    if (!credentials)
      throw new AppError(
        'wecom.unavailable',
        '这个 Bot 没有开启办公能力的企业微信连接器，请在设置的连接器页面添加或开启',
      );
    return credentials;
  }
  private token(credentials: WecomCredentials, signal: AbortSignal) {
    const key = createHash('sha256').update(`${credentials.botId}\0${credentials.secret}`).digest('hex');
    let token = this.tokens.get(key);
    if (!token) {
      token = this.fetchToken(credentials, signal);
      this.tokens.set(key, token);
      token.catch(() => this.tokens.delete(key));
    }
    return { key, token };
  }
  private async fetchToken({ botId, secret }: WecomCredentials, signal: AbortSignal) {
    const time = Math.floor(Date.now() / 1000),
      nonce = `cli_${Date.now()}_${randomBytes(4).toString('hex')}`,
      signature = createHash('sha256').update(`${secret}${botId}${time}${nonce}`).digest('hex');
    const response = await this.fetch(this.auth, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WeCom-Cli-Info': CLIENT_INFO },
      body: JSON.stringify({ bot_id: botId, time, nonce, signature, bind_source: 1 }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!response.ok) throw new AppError('wecom.http_error', `企业微信授权请求失败（HTTP ${response.status}）`);
    const body = (await response.json().catch(() => ({}))) as { errcode?: number; errmsg?: string; token?: string };
    if (body.errcode || !body.token) {
      const reason = [body.errcode, body.errmsg || '没有返回 token'].filter(Boolean).join(' ');
      throw new AppError(
        'wecom.auth_failed',
        `企业微信没有给这个智能机器人授权（${reason}）。请确认 BotID 和 Secret 正确，并已在企业微信里开通 AI 开放能力`,
      );
    }
    return body.token;
  }
  /** Runs a request with the bot's token; an expired token is replaced once and the request sent again. */
  private async authorized<T>(credentials: WecomCredentials, signal: AbortSignal, run: (token: string) => Promise<T>) {
    const { key, token } = this.token(credentials, signal);
    try {
      return await run(await token);
    } catch (error) {
      if (!(error instanceof TokenExpired)) throw error;
      if (this.tokens.get(key) === token) this.tokens.delete(key);
      return run(await this.token(credentials, signal).token);
    }
  }
  private async send(
    url: string,
    token: string | undefined,
    signal: AbortSignal,
    body: { json?: unknown; form?: FormData; range?: [number, number]; headers?: Record<string, string> },
  ): Promise<Reply> {
    const response = await this.fetch(url, {
      method: 'POST',
      headers: {
        ...(body.form ? {} : { 'Content-Type': 'application/json' }),
        'X-WeCom-Cli-Info': CLIENT_INFO,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body.range ? { Range: `bytes=${body.range[0]}-${body.range[1]}` } : {}),
        ...body.headers,
      },
      body: body.form ?? JSON.stringify(body.json ?? {}),
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (response.status === 416) return { kind: 'binary', bytes: Buffer.alloc(0), response };
    if (!response.ok)
      throw new AppError(
        'wecom.http_error',
        `企业微信请求失败（HTTP ${response.status}，${url.replace(this.base, '')}）`,
      );
    const type = response.headers.get('content-type');
    if (type && !/\bjson\b/i.test(type))
      return { kind: 'binary', bytes: Buffer.from(await response.arrayBuffer()), response };
    let outer: { errcode?: number; errmsg?: string; results_json?: string };
    try {
      outer = (await response.json()) as typeof outer;
    } catch {
      throw new AppError('wecom.bad_response', '企业微信返回的内容无法解析');
    }
    if (outer.errcode === TOKEN_EXPIRED && token) throw new TokenExpired();
    if (outer.errcode) throw wecomError(outer.errcode, outer.errmsg, url);
    if (typeof outer.results_json !== 'string') throw new AppError('wecom.bad_response', '企业微信返回缺少结果');
    let inner: Inner;
    try {
      inner = JSON.parse(outer.results_json) as Inner;
    } catch {
      throw new AppError('wecom.bad_response', '企业微信返回的结果无法解析');
    }
    if (inner.error?.code) {
      if (inner.error.code === TOKEN_EXPIRED && token) throw new TokenExpired();
      throw wecomError(inner.error.code, inner.error.message, url);
    }
    return { kind: 'json', inner };
  }
  private result(inner: Inner, url: string) {
    if (typeof inner.result !== 'string' || !inner.result)
      throw new AppError('wecom.bad_response', `企业微信没有返回结果（${url.replace(this.base, '')}）`);
    try {
      return JSON.parse(inner.result) as unknown;
    } catch {
      throw new AppError('wecom.bad_response', '企业微信返回的结果无法解析');
    }
  }
  /** Polls a long task until the server says it is done. */
  private async poll(url: string, token: string, first: Inner, signal: AbortSignal): Promise<Reply> {
    const taskid = first.taskid!,
      started = Date.now();
    let timeoutMs: number | undefined,
      failures = 0;
    for (;;) {
      signal.throwIfAborted();
      let reply: Reply;
      try {
        reply = first.poll_mode
          ? await this.send(url, token, signal, { json: {}, headers: { 'X-Long-Poll-TaskId': taskid } })
          : // The task query goes as it is, outside the payload envelope.
            await this.send(`${this.base}/task/query`, token, signal, {
              json: { method: 'PollClawLongTask', payload: JSON.stringify({ taskid }) },
            });
        failures = 0;
      } catch (error) {
        // Network failures are retried a few times; what the server answered is final.
        if (error instanceof AppError || error instanceof TokenExpired || signal.aborted || ++failures > 3) throw error;
        await sleep(1000 * 2 ** (failures - 1), signal);
        continue;
      }
      if (reply.kind !== 'json' || !reply.inner.long_task_poll)
        throw new AppError('wecom.bad_response', '企业微信耗时任务的状态无法解析');
      const state = reply.inner.long_task_poll;
      if (state.done === true) return reply;
      timeoutMs ??= (state.task_timeout ?? TASK_TIMEOUT_S) * 1000;
      if (Date.now() - started > timeoutMs) throw new AppError('wecom.task_timeout', '企业微信耗时任务没有按时完成');
      await sleep(Math.max(state.polling_interval_ms ?? 500, this.minPollMs), signal);
    }
  }
  /** The rest of a download served in ranges, after the first segment. */
  private async ranged(
    method: MethodEntry,
    token: string,
    payload: unknown,
    first: Extract<Reply, { kind: 'binary' }>,
    hooks: WecomCallHooks,
  ): Promise<Reply> {
    const size = Math.min(method.rangeSize!, MAX_RANGE_BYTES),
      total = (response: Response) => Number(/\/(\d+)\s*$/.exec(response.headers.get('content-range') || '')?.[1]),
      known = total(first.response);
    if (first.response.status !== 206 && !first.response.headers.get('content-range')) return first;
    const parts = [first.bytes];
    let next = first.bytes.length;
    for (let segment = 1; segment < MAX_RANGE_SEGMENTS; segment++) {
      if ((Number.isFinite(known) && next >= known) || !parts.at(-1)!.length) break;
      if (next > MAX_DOWNLOAD_BYTES) throw new AppError('wecom.file_too_large', '企业微信返回的文件超过 1 GB');
      const reply = await this.send(method.url, token, hooks.signal, {
        json: { payload: JSON.stringify(payload) },
        range: [next, next + size - 1],
      });
      if (reply.kind !== 'binary') throw new AppError('wecom.bad_response', '企业微信分段下载中断');
      if (reply.response.status === 416 || !reply.bytes.length) break;
      parts.push(reply.bytes);
      next += reply.bytes.length;
    }
    return { kind: 'binary', bytes: Buffer.concat(parts), response: first.response };
  }
  /** Replaces local files named in fields marked for upload with the media they become. */
  private async uploadFiles(
    credentials: WecomCredentials,
    args: Record<string, unknown>,
    schema: Schema,
    hooks: WecomCallHooks,
  ) {
    const uploads: Array<{ ref: unknown; withPath: boolean; set: (value: unknown) => void }> = [];
    const walk = (value: unknown, node: Schema | undefined, set: (value: unknown) => void) => {
      if (!node) return;
      const directive = node['x-wecom-file-upload'];
      if (directive && (typeof value === 'string' || object(value)) && value !== '') {
        if (object(value) && (value.media_id || !(value.attachmentId || value.path))) return;
        uploads.push({ ref: value, withPath: object(directive) && directive.withFilePath === true, set });
        return;
      }
      if (Array.isArray(value) && object(node.items))
        value.forEach((item, index) => walk(item, node.items, (next) => (value[index] = next)));
      else if (object(value) && object(node.properties))
        for (const [key, child] of Object.entries(value))
          walk(child, node.properties[key], (next) => (value[key] = next));
    };
    const copy = structuredClone(args);
    walk(copy, schema, () => {});
    if (!uploads.length) return copy;
    const files = await Promise.all(uploads.map((item) => hooks.readFile(item.ref)));
    for (const file of files)
      if (file.bytes.length > MAX_UPLOAD_BYTES)
        throw new AppError('wecom.file_too_large', `${file.name} 超过 100 MB，企业微信不接收`);
    await Promise.all(
      uploads.map(async (item, index) => {
        const file = files[index],
          form = new FormData();
        form.append('media', new Blob([new Uint8Array(file.bytes)]), file.name);
        form.append('type', 'file');
        const reply = await this.authorized(credentials, hooks.signal, (token) =>
          this.send(`${this.base}/file/upload`, token, hooks.signal, { form }),
        );
        const result = reply.kind === 'json' ? this.result(reply.inner, `${this.base}/file/upload`) : undefined,
          mediaId = object(result) && typeof result.media_id === 'string' ? result.media_id : undefined;
        if (!mediaId) throw new AppError('wecom.bad_response', `企业微信没有返回 ${file.name} 的 media_id`);
        // The server takes the file name from file_path; only the name is sent, not where it is on this computer.
        item.set(item.withPath ? { media_id: mediaId, file_path: file.name } : mediaId);
      }),
    );
    return copy;
  }
  /** A request sent as multipart form fields (a.b[0].c), with the marked field as the file itself. */
  private async multipartBody(payload: Record<string, unknown>, schema: Schema, hooks: WecomCallHooks) {
    const form = new FormData(),
      files: Array<Promise<void>> = [];
    let total = 0;
    const walk = (value: unknown, node: Schema | undefined, path: string) => {
      if (value === null || value === undefined) return;
      if (node?.['x-wecom-octet-stream'] && (typeof value === 'string' || object(value))) {
        files.push(
          hooks.readFile(value).then((file) => {
            total += file.bytes.length;
            if (total > MAX_UPLOAD_BYTES) throw new AppError('wecom.file_too_large', '上传的文件合计超过 100 MB');
            form.append(path, new Blob([new Uint8Array(file.bytes)]), file.name);
          }),
        );
        return;
      }
      if (Array.isArray(value)) value.forEach((item, index) => walk(item, node?.items, `${path}[${index}]`));
      else if (object(value))
        for (const [key, child] of Object.entries(value))
          walk(child, node?.properties?.[key], path ? `${path}.${key}` : key);
      else form.append(path, String(value));
    };
    walk(payload, schema, '');
    await Promise.all(files);
    return form;
  }
  /** Replaces file contents in a result (fields marked x-wecom-file-save) with text or a kept attachment. */
  private keepFiles(result: unknown, schema: Schema | undefined, hooks: WecomCallHooks) {
    const walk = (value: unknown, node: Schema | undefined): unknown => {
      if (!node || value === null || value === undefined) return value;
      const directive = node['x-wecom-file-save'];
      if (directive && (typeof value === 'string' || object(value))) {
        const spec = object(directive) ? directive : {},
          content = typeof value === 'string' ? value : value.content,
          encoding = (object(value) && value.content_encoding) || spec.contentEncoding,
          fileName = (object(value) && value.file_name) || spec.fileName || 'wecom_file';
        if (typeof content !== 'string') return value;
        if (encoding !== 'base64' && content.length <= INLINE_TEXT_CHARS) return { name: fileName, text: content };
        const bytes = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
        return { file: hooks.saveFile({ name: fileName, bytes }) };
      }
      if (Array.isArray(value)) return value.map((item) => walk(item, node.items));
      if (object(value) && object(node.properties))
        return Object.fromEntries(
          Object.entries(value).map(([key, child]) => [key, walk(child, node.properties[key])]),
        );
      return value;
    };
    return walk(result, schema);
  }
  private async method(botId: string, name: string, signal: AbortSignal) {
    const catalog = await this.catalog(botId, signal),
      key = name
        .trim()
        .replace(/^wecom-cli\s+/, '')
        .split(/[\s.]+/)
        .filter(Boolean);
    const service = catalog.services.find((item) => item.name === key[0] || item.aliases.includes(key[0]));
    const method = service && catalog.methods.get([service.name, ...key.slice(1)].join('.'));
    if (!method) throw new AppError('wecom.method_unknown', `企业微信没有方法 ${name}，用 wecom_list 查看可用的方法`);
    return method;
  }
  /** Services and methods as the server describes them for this bot, kept for a few minutes. */
  private catalog(botId: string, signal: AbortSignal) {
    const credentials = this.credentials(botId),
      cached = this.catalogs.get(credentials.botId);
    if (cached && Date.now() - cached.at < CATALOG_TTL_MS) return cached.catalog;
    const catalog = this.discover(credentials, signal);
    this.catalogs.set(credentials.botId, { at: Date.now(), catalog });
    catalog.catch(() => {
      if (this.catalogs.get(credentials.botId)?.catalog === catalog) this.catalogs.delete(credentials.botId);
    });
    return catalog;
  }
  private async discover(credentials: WecomCredentials, signal: AbortSignal): Promise<Catalog> {
    const discovery = (service?: string) =>
      this.authorized(credentials, signal, async (token) => {
        const reply = await this.send(`${this.base}/service/discovery`, token, signal, {
          json: { payload: JSON.stringify(service ? { service } : {}) },
        });
        if (reply.kind !== 'json') throw new AppError('wecom.bad_response', '企业微信服务目录无法解析');
        const value = this.result(reply.inner, `${this.base}/service/discovery`);
        if (!object(value)) throw new AppError('wecom.bad_response', '企业微信服务目录无法解析');
        return value;
      });
    const directory = await discovery(),
      items = (Array.isArray(directory.items) ? directory.items : []).filter(
        (item: unknown) => object(item) && typeof item.name === 'string',
      ) as Array<{ name: string; description?: string; alias?: string[] }>;
    const details = await Promise.all(items.map((item) => discovery(item.name)));
    const methods = new Map<string, MethodEntry>();
    details.forEach((detail, index) => {
      const service = items[index].name,
        schemas = object(detail.schemas) ? (detail.schemas as Record<string, Schema>) : {};
      const visit = (node: Schema, path: string[], baseUrl?: string) => {
        const base = (node.base_url || baseUrl || this.base).replace(/\/+$/, '');
        for (const [name, entry] of Object.entries(object(node.methods) ? node.methods : {})) {
          if (!object(entry) || typeof entry.path !== 'string') continue;
          const full = [service, ...path, name].join('.');
          methods.set(full, {
            name: full,
            service,
            url: `${(entry.base_url || base).replace(/\/+$/, '')}/${entry.path.replace(/^\/+/, '')}`,
            description: String(entry.description || ''),
            ...(entry.request ? { request: entry.request } : {}),
            ...(entry.response ? { response: entry.response } : {}),
            ...(typeof entry.range_size === 'number' && entry.range_size > 0 ? { rangeSize: entry.range_size } : {}),
            longTask: entry['x-wecom-long-task'] === true,
            confirm: entry['x-wecom-confirm'] === true,
            schemas,
          });
        }
        for (const [name, child] of Object.entries(object(node.resources) ? node.resources : {}))
          if (object(child)) visit(child, [...path, name], base);
      };
      visit(detail, [], detail.base_url);
    });
    return {
      services: items.map((item) => ({
        name: item.name,
        description: String(item.description || ''),
        aliases: Array.isArray(item.alias) ? item.alias.filter((alias) => typeof alias === 'string') : [],
      })),
      methods,
    };
  }
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
