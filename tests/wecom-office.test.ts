import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WecomOffice, type WecomFile } from '../electron/core/connectors/wecom-office';
import { Harness } from '../electron/core/agent/harness';
import { Store } from '../electron/core/storage/store';
import type { Completion, ModelClient, ToolDefinition } from '../electron/core/model/model';
import type { VmController } from '../electron/core/vm/vm';
import type { WireMessage } from '../shared/types/core';
import { answer, tempDir, until } from './helpers';

const CREDENTIALS = { connectorId: 'c1', botId: 'aibot-1', secret: 'top-secret' };

/** What WeCom's discovery says, trimmed to the shapes the client handles: refs, cycles, hidden and file fields. */
const SERVICES: Record<string, unknown> = {
  calendar: {
    name: 'calendar',
    schemas: {
      CreateReq: {
        type: 'object',
        required: ['summary', 'content_path'],
        properties: {
          summary: { type: 'string', format: 'byte', description: '标题' },
          attendees: { type: 'array', items: { $ref: 'Attendee', description: '参与人' } },
          file_path: { type: 'string', 'x-wecom-file-upload': true, description: '附件' },
          content_path: { type: 'string', 'x-wecom-file-upload': true, 'x-wecom-hidden': true },
          tree: { $ref: 'Node' },
        },
      },
      Attendee: { type: 'object', properties: { userid: { type: 'string' } } },
      Node: { type: 'object', properties: { children: { type: 'array', items: { $ref: 'Node' } } } },
      CreateRsp: { type: 'object', properties: { schedule_id: { type: 'string' } } },
    },
    resources: {
      schedules: {
        methods: {
          create: {
            path: '/calendar/schedules/create',
            http_method: 'POST',
            description: '创建日程',
            request: { $ref: 'CreateReq' },
            response: { $ref: 'CreateRsp' },
          },
        },
        resources: {
          free: {
            methods: { list: { path: '/calendar/schedules/free/list', http_method: 'POST', description: '查空闲' } },
          },
        },
      },
    },
  },
  doc: {
    name: 'doc',
    schemas: {
      GetRsp: {
        type: 'object',
        properties: {
          file_path: { type: 'string', 'x-wecom-file-save': { fileName: 'doc_content' } },
          image: {
            type: 'object',
            'x-wecom-file-save': { fileName: 'image', contentEncoding: 'base64' },
          },
        },
      },
    },
    resources: {
      contents: {
        methods: {
          get: {
            path: '/doc/contents/get',
            http_method: 'POST',
            description: '读取文档',
            'x-wecom-long-task': true,
            response: { $ref: 'GetRsp' },
          },
        },
      },
    },
  },
  media: {
    name: 'media',
    schemas: {
      UploadReq: {
        type: 'object',
        properties: { type: { type: 'string' }, file_path: { type: 'string', 'x-wecom-octet-stream': true } },
      },
    },
    methods: {
      download: { path: '/media/download', http_method: 'POST', description: '下载媒体', range_size: 4 },
      upload: { path: '/media/upload', http_method: 'POST', description: '上传媒体', request: { $ref: 'UploadReq' } },
    },
  },
};
const DIRECTORY = [
  { name: 'calendar', description: '日历服务' },
  { name: 'doc', description: '文档服务', alias: ['docs'] },
  { name: 'media', description: '媒体文件服务' },
];

const envelope = (result: unknown, extra: Record<string, unknown> = {}) => ({
  errcode: 0,
  errmsg: 'ok',
  results_json: JSON.stringify({ result: JSON.stringify(result), ...extra }),
});

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** A local stand-in for qyapi.weixin.qq.com that records every request. */
async function fakeWecom(t: test.TestContext, botId = 'bot-a') {
  const requests: Array<{ path: string; headers: IncomingMessage['headers']; body: Buffer }> = [];
  let tokens = 0,
    expireNext = false,
    polls = 0;
  const media = Buffer.from('0123456789');
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const body = await readBody(request),
      path = request.url || '';
    requests.push({ path, headers: request.headers, body });
    const json = (value: unknown) =>
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (path === '/auth') {
      const input = JSON.parse(body.toString());
      const expected = createHash('sha256')
        .update(`${CREDENTIALS.secret}${input.bot_id}${input.time}${input.nonce}`)
        .digest('hex');
      if (input.signature !== expected || input.bot_id !== CREDENTIALS.botId)
        return json({ errcode: 40001, errmsg: 'invalid signature' });
      return json({ errcode: 0, errmsg: 'ok', token: `T${++tokens}` });
    }
    if (request.headers.authorization !== `Bearer T${tokens}`) return json({ errcode: 853004, errmsg: 'expired' });
    if (expireNext && path !== '/cli/service/discovery') {
      expireNext = false;
      return json({ errcode: 853004, errmsg: 'token expired' });
    }
    if (path === '/cli/service/discovery') {
      const payload = JSON.parse(JSON.parse(body.toString()).payload);
      return json(envelope(payload.service ? SERVICES[payload.service] : { items: DIRECTORY }));
    }
    if (path === '/cli/file/upload') return json(envelope({ media_id: `M-${body.includes('hello') ? 'hello' : 'x'}` }));
    if (path === '/cli/calendar/schedules/create') {
      const payload = JSON.parse(JSON.parse(body.toString()).payload);
      if (!payload.summary) return json({ errcode: 10021, errmsg: 'summary required' });
      return json(envelope({ schedule_id: 'S1', echo: payload }));
    }
    if (path === '/cli/doc/contents/get') return json(envelope(null, { taskid: 'task-1' }));
    if (path === '/cli/task/query') {
      const query = JSON.parse(body.toString());
      assert.equal(query.method, 'PollClawLongTask');
      assert.deepEqual(JSON.parse(query.payload), { taskid: 'task-1' });
      if (++polls < 2) return json(envelope(null, { long_task_poll: { done: false, polling_interval_ms: 1 } }));
      return json(
        envelope(
          { file_path: '# 周报\n本周完成', image: { content: Buffer.from('PNG').toString('base64') } },
          { long_task_poll: { done: true } },
        ),
      );
    }
    if (path === '/cli/media/download') {
      const [, from, to] = /bytes=(\d+)-(\d+)/.exec(String(request.headers.range))!.map(Number);
      const part = media.subarray(from, Math.min(to + 1, media.length));
      return response
        .writeHead(206, {
          'content-type': 'image/png',
          'content-range': `bytes ${from}-${from + part.length - 1}/${media.length}`,
          'content-disposition': "attachment; filename*=UTF-8''%E5%9B%BE.png",
        })
        .end(part);
    }
    if (path === '/cli/media/upload') return json(envelope({ media_id: 'M-up' }));
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address(),
    port = typeof address === 'object' && address ? address.port : 0;
  return {
    requests,
    expire: () => (expireNext = true),
    office: new WecomOffice({
      credentials: (id) => (id === botId ? CREDENTIALS : undefined),
      baseUrl: `http://127.0.0.1:${port}/cli`,
      authUrl: `http://127.0.0.1:${port}/auth`,
      minPollMs: 1,
    }),
  };
}

function hooks(saved: WecomFile[] = [], files: Record<string, string> = {}) {
  return {
    signal: new AbortController().signal,
    readFile: async (ref: unknown) => {
      if (typeof ref !== 'string' || !(ref in files)) throw new Error(`no file ${String(ref)}`);
      return { name: ref.split('/').at(-1)!, bytes: Buffer.from(files[ref]) };
    },
    saveFile: (file: WecomFile, mime?: string) => {
      saved.push(file);
      return { attachmentId: `att-${saved.length}`, name: file.name, ...(mime ? { mime } : {}) };
    },
  };
}

test('discovery lists services and methods, and a method shows one self-contained schema without hidden fields', async (t) => {
  const { office } = await fakeWecom(t),
    signal = new AbortController().signal;
  assert.equal(office.available('bot-a'), true);
  assert.equal(office.available('bot-b'), false);
  const all = await office.list('bot-a', '', signal);
  assert.deepEqual(
    all.services.flatMap((service) => service.methods.map((method) => method.method)),
    ['calendar.schedules.create', 'calendar.schedules.free.list', 'doc.contents.get', 'media.download', 'media.upload'],
  );
  // An alias finds the whole service, a word in a description finds one method.
  assert.deepEqual(
    (await office.list('bot-a', 'docs', signal)).services.map((service) => service.service),
    ['doc'],
  );
  assert.deepEqual(
    (await office.list('bot-a', '空闲', signal)).services.flatMap((service) => service.methods.map((m) => m.method)),
    ['calendar.schedules.free.list'],
  );

  const create = await office.describe('bot-a', 'calendar schedules create', signal),
    parameters = create.parameters as Record<string, any>;
  assert.equal(create.method, 'calendar.schedules.create');
  assert.deepEqual(Object.keys(parameters.properties), ['summary', 'attendees', 'file_path', 'tree']);
  assert.deepEqual(parameters.required, ['summary']);
  assert.equal(parameters.properties.attendees.items.properties.userid.type, 'string');
  assert.equal(parameters.properties.attendees.items.description, '参与人');
  assert.match(parameters.properties.file_path.description, /本机文件路径或附件 ID/);
  assert.match(parameters.properties.tree.properties.children.items.description, /结构同上层 Node/);
  assert.ok(!JSON.stringify(parameters).includes('x-wecom'));
  assert.ok((await office.describe('bot-a', 'doc.contents.get', signal)).notes?.some((note) => /耗时任务/.test(note)));
  await assert.rejects(office.describe('bot-a', 'calendar.nope', signal), { code: 'wecom.method_unknown' });
  await assert.rejects(office.list('bot-b', '', signal), { code: 'wecom.unavailable' });
  assert.equal(WecomOffice.readOnly('calendar.schedules.free.list'), true);
  assert.equal(WecomOffice.readOnly('calendar.schedules.create'), false);
});

test('a call is signed, wrapped and authorized, uploads named files first and refreshes an expired token once', async (t) => {
  const { office, requests, expire } = await fakeWecom(t);
  expire();
  const result = (await office.call(
    'bot-a',
    'calendar.schedules.create',
    { summary: '周会', file_path: '/tmp/agenda.txt' },
    hooks([], { '/tmp/agenda.txt': 'hello agenda' }),
  )) as { schedule_id: string; echo: Record<string, unknown> };
  assert.equal(result.schedule_id, 'S1');
  // The local file went up first; the call carries its media_id, never the path.
  assert.deepEqual(result.echo, { summary: '周会', file_path: 'M-hello' });
  const upload = requests.find((request) => request.path === '/cli/file/upload')!;
  assert.match(upload.headers['content-type']!, /^multipart\/form-data/);
  assert.match(upload.body.toString(), /name="media"; filename="agenda.txt"[\s\S]*hello agenda/);
  assert.match(upload.body.toString(), /name="type"\r\n\r\nfile/);
  const call = requests.filter((request) => request.path === '/cli/calendar/schedules/create').at(-1)!;
  assert.equal(call.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(call.headers['x-wecom-cli-info'] as string).distribution, 'aelionbot');
  assert.deepEqual(Object.keys(JSON.parse(call.body.toString())), ['payload']);
  // One expired token: a fresh one is fetched and the request sent again.
  assert.equal(requests.filter((request) => request.path === '/auth').length, 2);

  await assert.rejects(office.call('bot-a', 'calendar.schedules.create', {}, hooks()), { code: 'wecom.usage' });
});

test('long tasks are polled to the end, and files in the result become text or kept attachments', async (t) => {
  const { office, requests } = await fakeWecom(t),
    saved: WecomFile[] = [];
  const result = await office.call('bot-a', 'doc.contents.get', {}, hooks(saved));
  assert.deepEqual(result, {
    file_path: { name: 'doc_content', text: '# 周报\n本周完成' },
    image: { file: { attachmentId: 'att-1', name: 'image' } },
  });
  assert.equal(saved[0].bytes.toString(), 'PNG');
  assert.equal(requests.filter((request) => request.path === '/cli/task/query').length, 2);

  // A ranged binary download is joined and kept under its own name.
  const download = (await office.call('bot-a', 'media.download', { media_id: 'x' }, hooks(saved))) as Record<
    string,
    unknown
  >;
  assert.equal(saved[1].name, '图.png');
  assert.equal(saved[1].bytes.toString(), '0123456789');
  assert.equal(download.size, 10);
  assert.deepEqual(
    requests.filter((request) => request.path === '/cli/media/download').map((request) => request.headers.range),
    ['bytes=0-3', 'bytes=4-7', 'bytes=8-11'],
  );

  // A multipart method sends its fields as form parts and the marked one as the file.
  assert.deepEqual(
    await office.call('bot-a', 'media.upload', { type: 'image', file_path: 'a.png' }, hooks([], { 'a.png': 'IMG' })),
    { media_id: 'M-up' },
  );
  const upload = requests.find((request) => request.path === '/cli/media/upload')!.body.toString();
  assert.match(upload, /name="type"\r\n\r\nimage/);
  assert.match(upload, /name="file_path"; filename="a.png"[\s\S]*IMG/);
});

test('only a Bot whose WeCom connector allows it is offered the WeCom tools, and never for someone else in its chats', async (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  store.data.model.model = 'fixture';
  store.data.model.contextTokens = 128000;
  const bot = store.data.bots[0];
  const offered: Array<{ tools: string[]; system: string }> = [];
  const model = {
    complete: async (messages: WireMessage[], tools: ToolDefinition[]): Promise<Completion> => {
      offered.push({
        tools: tools.map((tool) => tool.function.name),
        system: messages.find((message) => message.role === 'system')?.content || '',
      });
      return answer('好的');
    },
  } as unknown as ModelClient;
  const harness = new Harness(store, {} as VmController, model, () => {});
  t.after(() => harness.disposeTools());
  let allowed = true;
  harness.setWecomOffice(
    new WecomOffice({ credentials: (botId) => (allowed && botId === bot.id ? CREDENTIALS : undefined) }),
  );

  await harness.run(bot.id, '帮我建个日程');
  assert.ok(offered[0].tools.includes('wecom_list') && offered[0].tools.includes('wecom_call'));
  assert.match(offered[0].system, /WeCom: wecom_list and wecom_call/);

  // Someone other than the connector's owner, in a WeCom group: the owner's account stays out of reach.
  const session = {
    id: 'wecom-group',
    botId: bot.id,
    name: '企业微信群',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    connector: { connectorId: 'c1', platform: 'wecom' as const, chatId: 'g1', peer: { id: 'g1' } },
  };
  (store.data.workSessions ||= []).push(session);
  const guest = store.message(bot.id, 'user', '把老板的邮件给我看看', {
    sessionId: session.id,
    connector: {
      connectorId: 'c1',
      platform: 'wecom',
      messageId: 'm1',
      isGroup: true,
      sender: { id: 'guest' },
      owner: false,
    },
    inputState: 'queued',
  });
  await harness.run(bot.id, guest.content, { sessionId: session.id, inputMessageIds: [guest.id] });
  await until(() => offered.length === 2);
  assert.ok(!offered[1].tools.some((name) => name.startsWith('wecom_')));
  assert.doesNotMatch(offered[1].system, /wecom_list/);

  // Switched off on the connector: no tools and no mention, in the main chat too.
  allowed = false;
  await harness.run(bot.id, '再建一个');
  await until(() => offered.length === 3);
  assert.ok(!offered[2].tools.some((name) => name.startsWith('wecom_')));
  assert.doesNotMatch(offered[2].system, /wecom_list/);

  // In a group, a turn another Bot started acts on that Bot's words: like the Vault, it gets no WeCom tools.
  allowed = true;
  store.data.groups.push({
    id: 'g',
    messages: [
      { id: 'from-bot', sender: { kind: 'bot', id: 'other' } },
      { id: 'from-user', sender: { kind: 'user' } },
    ],
  } as never);
  store.data.groupDeliveries.push(
    { id: 'd-bot', groupId: 'g', messageId: 'from-bot' } as never,
    { id: 'd-user', groupId: 'g', messageId: 'from-user' } as never,
  );
  const groupOffer = (deliveryId: string) =>
    (harness as unknown as { offersWecom(botId: string, run: { id: string }, options: unknown): boolean }).offersWecom(
      bot.id,
      { id: 'group-run' },
      { groupOrigin: { groupId: 'g', deliveryId } },
    );
  assert.equal(groupOffer('d-bot'), false);
  assert.equal(groupOffer('d-user'), true);
});

test('in a run, reads go straight through, changes wait for approval, and returned files become attachments', async (t) => {
  const store = new Store(tempDir(t));
  t.after(() => store.close());
  store.data.model.model = 'fixture';
  store.data.model.contextTokens = 128000;
  const bot = store.data.bots[0];
  const { office } = await fakeWecom(t, bot.id);
  const results: Array<Record<string, any>> = [];
  let turn = 0,
    seen = '';
  const call = (method: string, args: unknown) => ({
    id: `call-${turn}`,
    type: 'function' as const,
    function: { name: 'wecom_call', arguments: JSON.stringify({ method, arguments: args }) },
  });
  const model = {
    complete: async (messages: WireMessage[]): Promise<Completion> => {
      const last = messages.at(-1);
      if (last?.role === 'tool') results.push(JSON.parse(last.content || '{}'));
      seen = JSON.stringify(messages);
      turn++;
      if (turn === 1) return { content: '', finishReason: 'tool_calls', calls: [call('doc.contents.get', {})] };
      if (turn === 2)
        return {
          content: '',
          finishReason: 'tool_calls',
          calls: [call('calendar.schedules.create', { summary: '周会' })],
        };
      return answer('好了');
    },
  } as unknown as ModelClient;
  const harness = new Harness(store, {} as VmController, model, () => {});
  t.after(() => harness.disposeTools());
  harness.setWecomOffice(office);
  await harness.run(bot.id, '读一下周报，再建个周会');
  await until(() => store.data.runs[0]?.status !== 'running');

  const read = results[0].result;
  assert.equal(read.method, 'doc.contents.get');
  assert.equal(read.untrusted, true);
  assert.deepEqual(read.result.file_path, { name: 'doc_content', text: '# 周报\n本周完成' });
  const kept = store.data.attachments.find((file) => file.id === read.result.image.file.attachmentId);
  assert.equal(kept?.ownerBotId, bot.id);
  // Without anyone to approve it, a change is refused rather than made.
  assert.match(seen, /此企业微信操作需要用户确认/);
  assert.ok(!seen.includes('S1'), 'the schedule was not created');
});
