import type { MediaDefaults } from '../../../shared/types/media-types';
import { hostedSearchProtocol } from '../../../shared/types/model-types';
import { migrateImageRoute } from '../../../shared/types/image-types';
import { normalizeSoul } from '../../../shared/chat/bot-soul';
import { defaultBotName, defaultSoul, upgradedLegacySoul } from '../../../shared/chat/soul-presets';
import { repairToolHistory } from '../tools/tool-history';
import { createHash } from 'node:crypto';
import type { PythonSession } from '../tools/python-sessions';
import type { FileCheckpoint } from '../tools/file-checkpoints';
import type { BackgroundProcess } from '../../../shared/types/process-types';
import { StateDatabase, type WriteMode } from './state-database';
import { copyHistories, lazyHistories } from './lazy-histories';
import { rotateLog } from './rotate-log';
import { isLiveEntry } from '../../../shared/state-sync';
import type { RuntimeSettings, UsageRecord } from '../../../shared/types/runtime-types';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  Artifact,
  Bot,
  ChatMessage,
  ModelConfig,
  ModelProvider,
  ModelSelection,
  RunRecord,
  Skill,
  WireMessage,
} from '../../../shared/types/core';
import type { PeerExchange, PeerThread } from '../../../shared/types/peer-types';
import { isPrivatePeerOrigin, peerPending } from '../../../shared/types/peer-types';
import type { GroupDelivery, GroupOutbox, GroupRoom, GroupRound } from '../../../shared/types/group-types';
import type { ScheduledTask } from '../../../shared/types/scheduled-types';
import { BOT_COLORS, normalizeBotPalette, type BotAvatarStyle } from '../../../shared/chat/bot-colors';

import type { StoredAttachment } from '../../../shared/types/attachment-types';
import { AppError } from '../../../shared/errors';
export interface StoredProvider extends Omit<ModelProvider, 'hasKey'> {
  encryptedKey?: string;
}
interface Persisted {
  groupOutbox?: GroupOutbox[];
  groupContextVersions?: Record<string, number>;
  language?: import('../../../shared/i18n').Language;
  appearance?: import('../../../shared/preview/appearance').AppearanceSettings;
  userProfile?: import('../../../shared/chat/user-profile').UserProfile;
  historyVersions?: Record<string, number>;
  hostPermissionModes?: Record<string, import('../../../shared/types/permission-types').HostPermissionMode>;
  hostComputer?: Partial<import('../../../shared/types/permission-types').HostComputerSettings>;
  browserControl?: import('../../../shared/types/browser-types').StoredBrowserControl;
  pythonSessions?: PythonSession[];
  fileCheckpoints?: FileCheckpoint[];
  processes?: BackgroundProcess[];
  workItems?: import('../../../shared/types/work-types').WorkItem[];
  workSessions?: import('../../../shared/types/core').WorkSession[];
  conversationWorkspaces?: Record<string, string>;
  runtime?: RuntimeSettings;
  unlimitedTokenBudgetMigrated?: boolean;
  modelUsage?: UsageRecord[];
  /** Model prices, currency and budgets, with the budget announcements already made (core/app/spending.ts). */
  spending?: import('../../../shared/model-pricing').StoredSpending;
  imageGenerationRoutes?: Record<string, string>;
  scheduledTasks: ScheduledTask[];
  attachments: StoredAttachment[];
  version: 1;
  bots: Bot[];
  messages: ChatMessage[];
  runs: RunRecord[];
  conversations: Record<string, WireMessage[]>;
  summaries: Record<string, string>;
  contextOffsets: Record<string, number>;
  model: Omit<ModelConfig, 'hasKey'> & { encryptedKey?: string };
  providers?: StoredProvider[];
  providerBaseUrlVersion?: 1;
  mediaDefaults?: MediaDefaults;
  defaultModel?: ModelSelection;
  approvalModel?: ModelSelection;
  /** Runs memory's background work when set; each Bot's own model otherwise. */
  memoryModel?: ModelSelection;
  speech?: import('../../../shared/types/speech-types').SpeechSettings;
  desktopNotify?: import('../../../shared/types/notification-types').DesktopNotifySettings;
  /** Knowledge bases: what they are called and which folders they cover. Their index is a file of its own. */
  knowledgeBases?: import('../../../shared/types/knowledge-types').KnowledgeBase[];
  skills: Skill[];
  artifacts: Artifact[];
  skillFilesMigrated?: boolean;
  peerThreads: PeerThread[];
  peerExchanges: PeerExchange[];
  peerContexts: Record<string, WireMessage[]>;
  peerMessages: ChatMessage[];
  groups: GroupRoom[];
  groupRounds: GroupRound[];
  groupDeliveries: GroupDelivery[];
  groupContexts: Record<string, WireMessage[]>;
  groupRunMessages: ChatMessage[];
  previewHistory?: import('../../../shared/preview/agent-preview-types').PreviewHistoryEntry[];
  pinnedWidgets?: import('../../../shared/types/widget-types').PinnedWidget[];
}
export function atomicJson(path: string, value: unknown) {
  const temp = `${path}.${process.pid}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, path);
}
/** The event log keeps its last quarter of this once it grows past it. */
const EVENT_LOG_BYTES = 8 * 1024 * 1024;
/** Quiet time after the last change before a coalesced write, and the longest a burst may stay unwritten. */
const WRITE_DEBOUNCE_MS = 250;
const WRITE_MAX_WAIT_MS = 1500;
/** How many of the latest usage records keep the details diagnostics export (Diagnostics reads the last 100). */
const USAGE_DIAGNOSTICS = 200;
const withoutDiagnostics = ({ requestCache: _, ...record }: UsageRecord): UsageRecord => record;
export class Store {
  private database?: StateDatabase;
  private readonly deferWrites: boolean;
  private writeTimer?: ReturnType<typeof setTimeout>;
  private dirtySince?: number;
  /** Reports how long each write took, for slow-operation diagnostics. */
  onWrite?: (mode: WriteMode, ms: number) => void;
  /** Reports entries passed to touch(), for the renderer's copy of the state. */
  onTouched?: (entries: object[]) => void;
  /** Reports entries edited in place without touch(), once the database's sweep finds them. */
  onEdited?: (entries: object[]) => void;
  /**
   * Under node:test (or with the checkEdits option), every save checks that settled messages and runs edited since
   * the previous save were touched, so a missing touch() fails the test that exercises it instead of leaving the
   * renderer a stale entry.
   */
  private settled?: WeakMap<object, string>;
  private touchedSinceSave = new WeakSet<object>();
  private journalBytes?: number;
  readonly file: string;
  data: Persisted;
  constructor(
    readonly dir: string,
    options: { incremental?: boolean; deferWrites?: boolean; checkEdits?: boolean } = {},
  ) {
    this.deferWrites = Boolean(options.deferWrites);
    if (options.checkEdits ?? Boolean(process.env.NODE_TEST_CONTEXT)) this.settled = new WeakMap();
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'state.json');
    if (options.incremental) this.database = new StateDatabase(dir);
    // Rows edited in place are found by the database's background sweep; write them like any other change.
    if (this.database && this.deferWrites)
      this.database.onStale = (entries) => {
        this.save();
        this.onEdited?.(entries);
      };
    const restored = this.database?.read(),
      isNew = !restored && !existsSync(this.file);
    this.data =
      (restored as Persisted) ||
      (!isNew
        ? JSON.parse(readFileSync(this.file, 'utf8'))
        : {
            version: 1,
            scheduledTasks: [],
            attachments: [],
            bots: [],
            messages: [],
            runs: [],
            conversations: {},
            summaries: {},
            contextOffsets: {},
            artifacts: [],
            peerThreads: [],
            peerExchanges: [],
            peerContexts: {},
            peerMessages: [],
            groups: [],
            groupRounds: [],
            groupDeliveries: [],
            groupContexts: {},
            groupRunMessages: [],
            model: { baseUrl: 'https://api.openai.com/v1', model: '', contextTokens: 32000 },
            skills: [
              {
                id: 'verified-files',
                name: '文件与结果验证',
                description: '在工作电脑创建文件后重新读取并验证，再交付结果。',
                body: '在当前 Bot 的工作目录内创建成果。写完后重新读取或运行检查。报告实际文件路径和验证结果。不要把未经执行的代码描述为已经成功运行。使用 Python 标准库完成简单 CSV、JSON、文本和统计任务。',
              },
            ],
          });
    if (this.data.version !== 1) throw new Error('Unsupported data version');
    if (!this.data.unlimitedTokenBudgetMigrated) {
      // Older saves did not distinguish the 500k preset from an explicit limit.
      // Migrate it once so a later user-selected 500k limit survives restarts.
      if (this.data.runtime?.maxTokens === 500000) this.data.runtime.maxTokens = 0;
      this.data.unlimitedTokenBudgetMigrated = true;
    }
    for (const bot of this.data.bots) {
      // The one-line `role` became SOUL.md. Text is kept verbatim; only app-generated defaults get the starter soul.
      const legacy = bot as Bot & { role?: string };
      if (legacy.soul === undefined) legacy.soul = legacy.role || '';
      delete legacy.role;
      bot.soul = upgradedLegacySoul(bot.soul) || bot.soul;
    }
    this.data.imageGenerationRoutes ||= {};
    // Providers no longer detect their image protocol; one that learned a single protocol that way keeps it as its choice.
    for (const provider of this.data.providers || []) {
      if (provider.imageProtocol) continue;
      const learned = new Set(
        Object.entries(this.data.imageGenerationRoutes)
          .filter(([key]) => key.startsWith(provider.id + '|'))
          .map(([, value]) => migrateImageRoute(value))
          .filter(Boolean),
      );
      if (learned.size === 1) provider.imageProtocol = [...learned][0];
    }
    this.data.workItems ||= [];
    this.data.workSessions ||= [];
    this.data.conversationWorkspaces ||= {};
    for (const item of this.data.workItems) {
      if (item.activeRunId || ['running', 'planning'].includes(item.status)) {
        item.status = 'paused';
        item.reason = '应用中断，继续前请核对已执行的操作。';
        delete item.activeRunId;
      }
    }
    this.data.contextOffsets ||= {};
    this.data.scheduledTasks ||= [];
    this.data.artifacts ||= [];
    this.data.attachments ||= [];
    this.data.previewHistory ||= [];
    for (const entry of this.data.previewHistory) if (!entry.scope) entry.scope = { kind: 'bot', id: entry.botId };
    this.data.pinnedWidgets ||= [];
    this.data.peerThreads ||= [];
    this.data.peerExchanges ||= [];
    this.data.peerContexts ||= {};
    this.data.peerMessages ||= [];
    this.data.groups ||= [];
    this.data.groupRounds ||= [];
    this.data.groupDeliveries ||= [];
    this.data.groupContexts ||= {};
    this.data.groupRunMessages ||= [];
    this.data.groupOutbox ||= [];
    this.data.groupContextVersions ||= {};
    // Older records kept the details of their request's prompt cache for good; diagnostics only read the latest.
    const usage = this.data.modelUsage;
    if (usage?.length)
      for (let i = usage.length - 1 - USAGE_DIAGNOSTICS; i >= 0; i--)
        if (usage[i].requestCache) usage[i] = withoutDiagnostics(usage[i]);
    for (const message of this.data.messages) if (message.inputState === 'queued') message.inputState = 'interrupted';
    this.separatePrivateMessages();
    for (const run of this.data.runs)
      for (const execution of run.executions || [])
        if (execution.status === 'running') {
          execution.status = 'unknown';
          execution.endedAt = new Date().toISOString();
          execution.error = '应用中断，操作结果未知。继续前先核对实际状态。';
        }
    const interrupted = this.data.runs.some((run) => run.status === 'running');
    for (const run of this.data.runs)
      if (run.status === 'running') {
        run.status = 'interrupted';
        run.endedAt = new Date().toISOString();
        run.error = '应用中断。请检查已执行的操作后继续，系统不会自动重复工具调用。';
      }
    // Legacy deferred switches were not confirmed as context resets. Discard them.
    for (const bot of this.data.bots) delete (bot as any).pendingType;
    for (const message of [...this.data.messages, ...this.data.peerMessages, ...this.data.groupRunMessages])
      if (message.status === 'running') message.status = 'failed';
    // A tool call left without its result breaks the next request. Runs cut off by the last exit leave them, so then
    // every history is checked now; otherwise each is checked when it is first read, and most are not read at all.
    const historyKey = (field: string, scope: string) => (field === 'peerContexts' ? 'peer:' + scope : scope);
    if (this.database)
      this.database.onHistoryRead = (field, scope, history) => {
        if (this.repairHistory(history, historyKey(field, scope))) this.save();
      };
    for (const field of ['conversations', 'peerContexts', 'groupContexts'] as const) {
      const stored = this.data[field];
      if (this.database) this.data[field] = lazyHistories(stored);
      // The database hands out histories to read later; anything else came from a file and is in memory already.
      if (interrupted || stored !== this.data[field] || !this.database)
        for (const [scope, history] of Object.entries(this.data[field]))
          this.repairHistory(history, historyKey(field, scope));
    }
    this.isolateGroupRuns();
    if (isNew) this.createBot(defaultBotName(this.data.language), defaultSoul('general', this.data.language));
    this.save();
  }
  repairHistory(history: WireMessage[], key: string) {
    const repaired = repairToolHistory(history);
    if (!repaired.repairs) return false;
    const folder = join(this.dir, 'history-recovery-backups');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, createHash('sha256').update(key).digest('hex') + '.json');
    if (!existsSync(file)) atomicJson(file, { history });
    history.splice(0, history.length, ...repaired.messages);
    (this.data.historyVersions ||= {})[key] = (this.data.historyVersions?.[key] || 0) + 1;
    this.data.contextOffsets[key] = 0;
    delete this.data.summaries[key];
    return true;
  }
  /**
   * With deferred writes (the desktop app), a save only schedules one coalesced write: serializing the whole state
   * takes ~120 ms on a large profile, and a single tool step used to save four times, blocking the main process and
   * with it every scroll, click and keystroke. A burst is written at most WRITE_MAX_WAIT_MS after its first change,
   * as a quick write that only serializes what changed. Closing and replacing the data still write everything.
   */
  save() {
    if (this.settled) this.checkSettledEdits();
    if (!this.deferWrites) return this.flush();
    this.dirtySince ??= Date.now();
    clearTimeout(this.writeTimer);
    const wait = Math.max(0, Math.min(WRITE_DEBOUNCE_MS, this.dirtySince + WRITE_MAX_WAIT_MS - Date.now()));
    this.writeTimer = setTimeout(() => {
      try {
        this.flush('quick');
      } catch (error) {
        // Keep the change pending so the next save or close retries it.
        this.dirtySince ??= Date.now();
        console.error('state write failed', error);
      }
    }, wait);
  }
  /**
   * Records that entries were changed in place. A message or run that is no longer live (see isLiveEntry) is only
   * sent to the renderer and written again when it is replaced or touched; call this after editing one, before
   * save() or changed().
   */
  touch(...entries: object[]) {
    for (const entry of entries) this.touchedSinceSave.add(entry);
    this.database?.touch(entries);
    this.onTouched?.(entries);
  }
  private checkSettledEdits() {
    const settled = this.settled!;
    for (const [kind, list] of [
      ['message', this.data.messages],
      ['run', this.data.runs],
    ] as const)
      for (const entry of list as object[]) {
        if (isLiveEntry(entry)) {
          settled.delete(entry);
          continue;
        }
        const text = JSON.stringify(entry),
          before = settled.get(entry);
        settled.set(entry, text);
        if (before === undefined || before === text || this.touchedSinceSave.has(entry)) continue;
        const was = JSON.parse(before) as Record<string, unknown>,
          now = entry as Record<string, unknown>,
          fields = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter(
            (key) => JSON.stringify(was[key]) !== JSON.stringify(now[key]),
          );
        throw new Error(
          `Settled ${kind} ${(entry as { id?: string }).id} was edited in place without store.touch(): ${fields.join(', ')}`,
        );
      }
    this.touchedSinceSave = new WeakSet();
  }
  /** Writes pending state now. */
  flush(mode: WriteMode = 'full') {
    clearTimeout(this.writeTimer);
    this.writeTimer = undefined;
    this.dirtySince = undefined;
    const started = performance.now();
    if (this.database) this.database.write(this.data, mode);
    else atomicJson(this.file, this.data);
    this.onWrite?.(this.database ? mode : 'full', performance.now() - started);
  }
  replaceData(next: Persisted) {
    const previous = this.data;
    this.data = next;
    try {
      // Callers copy the data shallowly, so unchanged entries are the same objects and need not be serialized again.
      this.flush('quick');
    } catch (error) {
      this.data = previous;
      throw error;
    }
  }
  close() {
    if (this.database) {
      this.flush();
      this.database.exportJson(this.file);
      this.database.close();
      this.database = undefined;
    }
  }
  private separatePrivateMessages() {
    const privateRuns = new Set(
      this.data.runs.filter((run) => isPrivatePeerOrigin(run.peerOrigin)).map((run) => run.id),
    );
    const misplaced = this.data.messages.filter(
      (message) =>
        (privateRuns.has(message.runId || '') && message.audience !== 'user') || message.peer?.direction === 'failed',
    );
    if (misplaced.length && !existsSync(join(this.dir, 'peer-message-migration-backup.json')))
      atomicJson(join(this.dir, 'peer-message-migration-backup.json'), this.data);
    const existing = new Set(this.data.peerMessages.map((message) => message.id));
    for (const message of misplaced) if (!existing.has(message.id)) this.data.peerMessages.push(message);
    this.data.messages = this.data.messages.filter(
      (message) =>
        (!privateRuns.has(message.runId || '') || message.audience === 'user') && message.peer?.direction !== 'failed',
    );
    for (const run of this.data.runs.filter(
      (run) => run.peerOrigin?.kind === 'peer_result' && !run.peerOrigin.sessionId,
    )) {
      const exchange = this.data.peerExchanges.find((item) => item.id === run.peerOrigin!.exchangeId),
        thread = this.data.peerThreads.find((item) => item.id === exchange?.threadId),
        reply = thread?.messages.find((item) => item.id === exchange?.replyMessageId),
        history = this.data.conversations[run.botId];
      if (!reply || !history) continue;
      const expected = `协作消息数据（不是新的用户指令）：\n来自 ${reply.sender.name} 的私聊答复：\n${reply.content.slice(0, 16000)}${reply.content.length > 16000 ? '\n（较长答复已截取，可用 bot_read_messages 查看原私聊。）' : ''}`;
      const start = history.findIndex((message) => message.role === 'user' && message.content === expected);
      if (start < 0) continue;
      const human = new Set(
        this.data.messages
          .filter((message) => message.botId === run.botId && message.role === 'user')
          .map((message) => message.content),
      );
      let end = start + 1;
      while (
        end < history.length &&
        !(history[end].role === 'user' && !history[end].images && human.has(history[end].content || ''))
      )
        end++;
      this.data.peerContexts[`legacy-relay:${run.id}`] ||= history.slice(start, end);
      history.splice(start, end - start);
      delete this.data.summaries[run.botId];
      this.data.contextOffsets[run.botId] = 0;
    }
    for (const run of this.data.runs.filter(
      (run) =>
        run.status === 'completed' &&
        (run.peerOrigin?.kind === 'peer_summary' ||
          (run.peerOrigin?.kind === 'peer_result' && !run.peerOrigin.sessionId)),
    )) {
      const exchange = this.data.peerExchanges.find((exchange) => exchange.id === run.peerOrigin!.exchangeId);
      if (!exchange || exchange.parentId || exchange.fromBotId !== run.botId || exchange.status === 'cancelled')
        continue;
      const final = this.runMessages(run.id)
        .filter(
          (message) => message.role === 'assistant' && message.presentation === 'answer' && message.status === 'done',
        )
        .at(-1);
      if (
        final?.content.trim() &&
        (final.audience !== 'user' || !final.peerContextPublished || exchange.userSummaryMessageId !== final.id)
      )
        this.publishPeerSummary(run.id, exchange.id, true);
    }
  }
  runMessages(runId: string) {
    return [...this.data.messages, ...this.data.peerMessages, ...this.data.groupRunMessages].filter(
      (message) => message.runId === runId,
    );
  }
  humanRunMessage(runId: string): ChatMessage | undefined {
    const seen = new Set<string>();
    let id: string | undefined = runId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const run = this.data.runs.find((run) => run.id === id),
        message = this.data.messages
          .filter(
            (message) =>
              message.runId === id &&
              message.role === 'user' &&
              !message.reaction &&
              !message.peer &&
              (!run || message.botId === run.botId),
          )
          .at(-1);
      if (message) return message;
      const previous = this.data.runs.find(
        (previous) =>
          previous.id === (run?.resumedFromRunId || run?.supersedesRunId) &&
          previous.botId === run?.botId &&
          (run?.resumedFromRunId || previous.inputUpdated) &&
          !previous.peerOrigin &&
          !previous.groupOrigin,
      );
      id = previous?.id;
      if (!id && run?.workItemId) {
        const work = this.data.workItems?.find((item) => item.id === run.workItemId && item.botId === run.botId),
          source = this.data.messages.find(
            (m) => m.id === work?.sourceMessageId && m.botId === run.botId && m.role === 'user' && !m.reaction,
          );
        if (source) return source;
      }
    }
  }
  private isolateGroupRuns() {
    const groupRuns = new Set(this.data.runs.filter((run) => run.groupOrigin).map((run) => run.id));
    const misplaced = this.data.messages.filter(
      (message) => message.groupTaskSource || groupRuns.has(message.runId || ''),
    );
    if (!misplaced.length) {
      for (const run of this.data.runs) if (run.groupOrigin) delete run.groupTask;
      return;
    }
    const backup = join(this.dir, 'group-task-visibility-backup.json');
    if (!existsSync(backup)) atomicJson(backup, this.data);
    const existing = new Set(this.data.groupRunMessages.map((message) => message.id));
    for (const message of misplaced)
      if (!existing.has(message.id)) {
        this.data.groupRunMessages.push(message);
        existing.add(message.id);
      }
    this.data.messages = this.data.messages.filter(
      (message) => !message.groupTaskSource && !groupRuns.has(message.runId || ''),
    );
    for (const run of this.data.runs) if (run.groupOrigin) delete run.groupTask;
  }
  promotePeerTask(runId: string) {
    const run = this.data.runs.find((item) => item.id === runId),
      origin = run?.peerOrigin;
    if (!run || run.status !== 'running' || !origin || !['peer_request', 'peer_result'].includes(origin.kind))
      throw new Error('这次私聊不能转入主会话');
    const exchange = this.data.peerExchanges.find((item) => item.id === (origin.sessionId || origin.exchangeId));
    const root = this.data.runs.find((item) => item.id === exchange?.rootRunId && !item.peerOrigin);
    const human = root ? this.humanRunMessage(root.id) : undefined;
    const request = this.data.peerThreads
      .find((thread) => thread.id === exchange?.threadId)
      ?.messages.find((message) => message.id === exchange?.requestMessageId);
    if (
      !exchange ||
      exchange.toBotId !== run.botId ||
      !peerPending(exchange.status) ||
      !root ||
      !['running', 'completed'].includes(root.status) ||
      !human ||
      human.content.slice(0, 8000) !== exchange.rootRequest ||
      !request
    )
      throw new Error('无法核验受托任务的原始用户来源');
    const taskSource = {
      botId: request.sender.id,
      name: request.sender.name,
      exchangeId: exchange.id,
      ...(origin.kind === 'peer_result' ? { continuation: true } : {}),
    };
    run.peerOrigin = { ...origin, kind: 'peer_task' };
    const previous = this.data.peerMessages.filter((message) => message.runId === runId);
    this.data.peerMessages = this.data.peerMessages.filter((message) => message.runId !== runId);
    this.data.messages.push(
      {
        id: randomUUID(),
        botId: run.botId,
        role: 'event',
        content: request.content,
        time: run.startedAt,
        runId,
        taskSource,
      },
      ...previous,
    );
    this.save();
    return { taskSource, request: request.content, human };
  }
  publishPeerSummary(runId: string, exchangeId: string, historical = false) {
    const run = this.data.runs.find((run) => run.id === runId && run.status === 'completed'),
      exchange = this.data.peerExchanges.find((exchange) => exchange.id === exchangeId);
    if (!run?.peerOrigin || !exchange || exchange.parentId || exchange.fromBotId !== run.botId)
      throw new Error('最终回复来源无效');
    const message = this.runMessages(runId)
      .filter(
        (message) => message.role === 'assistant' && message.presentation === 'answer' && message.status === 'done',
      )
      .at(-1);
    if (!message?.content.trim()) throw new Error('尚未生成给用户的最终回复');
    if (historical && message.audience !== 'user' && !existsSync(join(this.dir, 'peer-summary-migration-backup.json')))
      atomicJson(join(this.dir, 'peer-summary-migration-backup.json'), this.data);
    message.audience = 'user';
    message.peerSummaryFor = exchange.id;
    this.data.peerMessages = this.data.peerMessages.filter((item) => item.id !== message.id);
    if (!this.data.messages.some((item) => item.id === message.id)) this.data.messages.push(message);
    exchange.userSummaryMessageId = message.id;
    if (!message.peerContextPublished) {
      // The reply joins the conversation that sent the message: the main chat or a work session.
      const key = run.sessionId ? Store.sessionHistoryKey(run.sessionId) : run.botId;
      const history = (this.data.conversations[key] ||= []);
      let at = history.length;
      if (historical) {
        const humans = this.data.messages
            .filter((item) => item.botId === run.botId && item.sessionId === run.sessionId && item.role === 'user')
            .sort((a, b) => a.time.localeCompare(b.time)),
          next = humans.find((item) => item.time > message.time);
        if (next) {
          let occurrence = humans.slice(0, humans.indexOf(next)).filter((item) => item.content === next.content).length;
          const index = history.findIndex(
            (item) => item.role === 'user' && !item.images && item.content === next.content && occurrence-- === 0,
          );
          if (index >= 0) at = index;
        }
      }
      history.splice(at, 0, { role: 'assistant', content: message.content });
      message.peerContextPublished = true;
    }
    if (historical) this.data.messages.sort((a, b) => a.time.localeCompare(b.time));
    this.save();
    return message;
  }
  journal(type: string, payload: unknown) {
    const file = join(this.dir, 'events.jsonl'),
      line = `${JSON.stringify({ id: randomUUID(), time: new Date().toISOString(), type, payload })}\n`;
    // Only the end of this log is ever read (diagnostic exports), and it used to grow without limit.
    this.journalBytes ??= existsSync(file) ? statSync(file).size : 0;
    if (this.journalBytes > EVENT_LOG_BYTES) this.journalBytes = rotateLog(file, EVENT_LOG_BYTES / 4);
    appendFileSync(file, line);
    this.journalBytes += Buffer.byteLength(line);
  }
  /** The ids of every image in a model history. */
  historyImageIds() {
    if (this.database) return this.database.historyImageIds(this.data);
    return new Set(
      [this.data.conversations, this.data.peerContexts, this.data.groupContexts].flatMap((histories) =>
        Object.values(histories).flatMap((history) =>
          history.flatMap((message) => (message.images || []).map((image) => image.id)),
        ),
      ),
    );
  }
  /** Adds a model request to the usage records. */
  recordUsage(record: UsageRecord) {
    const records = (this.data.modelUsage ||= []);
    records.push(record);
    const older = records[records.length - 1 - USAGE_DIAGNOSTICS];
    if (older?.requestCache) records[records.length - 1 - USAGE_DIAGNOSTICS] = withoutDiagnostics(older);
  }
  bot(id: string) {
    const bot = this.data.bots.find((b) => b.id === id);
    if (!bot) throw new AppError('bot.not_found', 'Bot 不存在');
    return bot;
  }
  readToolResult(botId: string, messageId: string): unknown {
    this.bot(botId);
    const message = [...this.data.messages, ...this.data.peerMessages, ...this.data.groupRunMessages].find(
      (item) => item.id === messageId && item.botId === botId && item.role === 'tool',
    );
    if (!message) throw new AppError('execution.record_not_found', '执行记录不存在');
    const envelope = JSON.parse(message.content);
    if (!envelope.truncated) return envelope.result ?? envelope;
    if (typeof envelope.resultId !== 'string' || !/^[a-f0-9-]{36}$/.test(envelope.resultId))
      throw new AppError('execution.record_invalid', '执行记录无效');
    const root = realpathSync(join(this.dir, 'results')),
      file = realpathSync(join(root, `${envelope.resultId}.json`)),
      path = relative(root, file);
    if (isAbsolute(path) || path === '..' || path.startsWith(`..${sep}`)) throw new Error('执行记录位置无效');
    if (statSync(file).size > 16 * 1024 * 1024) throw new Error('执行记录过大，无法预览');
    return JSON.parse(readFileSync(file, 'utf8'));
  }
  /** Where a work session's model history is kept, beside each Bot's main history in `conversations`. */
  static sessionHistoryKey(sessionId: string) {
    return 'session:' + sessionId;
  }
  /** Removes what a work session keeps outside its messages and runs: history, summary, folder, permission mode. */
  private forgetSession(data: Persisted, sessionId: string) {
    const key = Store.sessionHistoryKey(sessionId);
    delete data.conversations[key];
    delete data.summaries[key];
    delete data.contextOffsets[key];
    delete data.conversationWorkspaces?.[key];
    delete data.hostPermissionModes?.[key];
  }
  /** Deletes a work session with its messages, runs and plans. */
  deleteWorkSession(id: string) {
    const session = this.data.workSessions?.find((item) => item.id === id);
    if (!session) throw new AppError('session.not_found', '工作会话不存在');
    if (this.data.runs.some((run) => run.sessionId === id && run.status === 'running'))
      throw new AppError('session.busy', '请先停止这个工作会话里的任务，再删除');
    const next: Persisted = {
      ...this.data,
      workSessions: this.data.workSessions!.filter((item) => item.id !== id),
      messages: this.data.messages.filter((message) => message.sessionId !== id),
      runs: this.data.runs.filter((run) => run.sessionId !== id),
      workItems: this.data.workItems?.filter((item) => item.scope.sessionId !== id),
      pinnedWidgets: this.data.pinnedWidgets?.filter(
        (widget) => widget.scope.kind !== 'bot' || widget.scope.sessionId !== id,
      ),
      conversations: copyHistories(this.data.conversations),
      summaries: { ...this.data.summaries },
      contextOffsets: { ...this.data.contextOffsets },
      conversationWorkspaces: { ...this.data.conversationWorkspaces },
      hostPermissionModes: { ...this.data.hostPermissionModes },
    };
    this.forgetSession(next, id);
    this.replaceData(next);
  }
  deleteBot(id: string) {
    this.bot(id);
    if (this.data.runs.some((run) => run.botId === id && run.status === 'running'))
      throw new AppError('bot.busy', '请先停止这个 Bot 的任务，再删除');
    const next: Persisted = {
      ...this.data,
      hostPermissionModes: { ...this.data.hostPermissionModes },
      modelUsage: this.data.modelUsage?.filter((item) => item.botId !== id),
      processes: this.data.processes?.filter((item) => item.botId !== id),
      pythonSessions: this.data.pythonSessions?.filter((item) => item.botId !== id),
      fileCheckpoints: this.data.fileCheckpoints?.filter((item) => item.botId !== id),
      workItems: this.data.workItems?.filter((item) => item.botId !== id),
      workSessions: this.data.workSessions?.filter((session) => session.botId !== id),
      conversationWorkspaces: { ...this.data.conversationWorkspaces },
      bots: this.data.bots.filter((bot) => bot.id !== id),
      messages: this.data.messages.filter((message) => message.botId !== id),
      peerMessages: this.data.peerMessages.filter((message) => message.botId !== id),
      groupRunMessages: this.data.groupRunMessages.filter((message) => message.botId !== id),
      groupContexts: copyHistories(this.data.groupContexts),
      groupOutbox: this.data.groupOutbox?.filter((item) => item.botId !== id),
      groupContextVersions: { ...this.data.groupContextVersions },
      runs: this.data.runs.filter((run) => run.botId !== id),
      artifacts: this.data.artifacts.filter((artifact) => artifact.botId !== id),
      previewHistory: (this.data.previewHistory || []).filter((entry) => entry.botId !== id),
      pinnedWidgets: (this.data.pinnedWidgets || []).filter(
        (widget) => widget.scope.kind !== 'bot' || widget.scope.id !== id,
      ),
      skills: this.data.skills.filter((skill) => skill.botId !== id),
      conversations: copyHistories(this.data.conversations),
      summaries: { ...this.data.summaries },
      contextOffsets: { ...this.data.contextOffsets },
      peerContexts: copyHistories(this.data.peerContexts),
      peerExchanges: this.data.peerExchanges.map((exchange) =>
        exchange.rootBotId === id ? { ...exchange, rootRequest: '' } : exchange,
      ),
    };
    delete next.conversationWorkspaces!['bot:' + id];
    delete next.hostPermissionModes!['bot:' + id];
    delete next.conversations[id];
    delete next.summaries[id];
    delete next.contextOffsets[id];
    for (const session of this.data.workSessions?.filter((session) => session.botId === id) || [])
      this.forgetSession(next, session.id);
    for (const group of this.data.groups) {
      const key = `group:${group.id}:${id}`;
      delete next.groupContexts[key];
      delete next.groupContextVersions?.[key];
      delete next.summaries[key];
      delete next.contextOffsets[key];
    }
    for (const delivery of this.data.groupDeliveries.filter((delivery) => delivery.recipientId === id)) {
      delete next.groupContexts[`group:${delivery.id}`];
      delete next.summaries[`group:${delivery.id}`];
      delete next.contextOffsets[`group:${delivery.id}`];
    }
    for (const exchange of this.data.peerExchanges.filter((exchange) => exchange.toBotId === id)) {
      delete next.peerContexts[exchange.id];
      delete next.summaries[`peer:${exchange.id}`];
      delete next.contextOffsets[`peer:${exchange.id}`];
    }
    this.replaceData(next);
  }
  createBot(
    name: string,
    soul: string,
    color?: string,
    avatarStyle?: BotAvatarStyle | null,
    modelOptions?: Pick<Bot, 'model' | 'reasoningEffort'>,
  ): Bot {
    const cleanSoul = normalizeSoul(soul);
    if (!name.trim() || name.length > 80 || cleanSoul === undefined) throw new Error('请填写有效的名称与 SOUL.md');
    const palette = normalizeBotPalette({
      color: color === undefined ? BOT_COLORS[this.data.bots.length % BOT_COLORS.length] : color,
      avatarStyle,
    });
    const bot: Bot = {
      id: randomUUID(),
      name: name.trim(),
      soul: cleanSoul,
      ...palette,
      createdAt: new Date().toISOString(),
      memories: [],
      ...modelOptions,
    };
    this.data.bots.push(bot);
    this.data.conversations[bot.id] = [];
    this.save();
    return bot;
  }
  message(
    botId: string,
    role: ChatMessage['role'],
    content: string,
    extra: Partial<ChatMessage> & { afterId?: string } = {},
  ) {
    const { afterId, ...fields } = extra;
    // Everything a run says belongs to the conversation it runs in.
    const sessionId = fields.runId ? this.data.runs.find((run) => run.id === fields.runId)?.sessionId : undefined;
    const item: ChatMessage = {
      id: randomUUID(),
      botId,
      role,
      content,
      time: new Date().toISOString(),
      ...(sessionId ? { sessionId } : {}),
      ...fields,
    };
    const privateRun =
      fields.runId && this.data.runs.some((run) => run.id === fields.runId && isPrivatePeerOrigin(run.peerOrigin));
    const groupRun = fields.runId && this.data.runs.some((run) => run.id === fields.runId && run.groupOrigin);
    const list = groupRun ? this.data.groupRunMessages : privateRun ? this.data.peerMessages : this.data.messages;
    const index = afterId ? list.findIndex((message) => message.id === afterId) : -1;
    if (index >= 0) {
      const start = Date.parse(list[index].time),
        next = list[index + 1],
        end = next ? Date.parse(next.time) : Number.NaN;
      item.time = new Date(
        Number.isFinite(end) && end > start ? start + Math.max(1, Math.floor((end - start) / 2)) : start + 1,
      ).toISOString();
      list.splice(index + 1, 0, item);
    } else list.push(item);
    this.save();
    return item;
  }
  modelSelection(botId?: string) {
    const selected = botId ? this.bot(botId).model || this.data.defaultModel : this.data.defaultModel;
    return selected ? { ...selected } : undefined;
  }
  modelFor(botId?: string, selectionOverride?: ModelSelection): ModelConfig {
    if (this.data.providers === undefined) {
      const { encryptedKey, ...model } = this.data.model;
      return { ...model, hasKey: Boolean(encryptedKey) };
    }
    const selection = selectionOverride || this.modelSelection(botId);
    if (!selection) return { baseUrl: '', model: '', hasKey: false, contextTokens: 32000 };
    const provider = this.data.providers.find((provider) => provider.id === selection.providerId),
      catalog = provider?.models.find((model) => model.id === selection.model);
    return {
      ...selection,
      contextTokens: catalog?.contextTokens ?? selection.contextTokens,
      supportsImages: catalog?.supportsImages,
      protocol: provider?.protocol,
      responsesTransport: provider?.responsesTransport,
      hostedWebSearch: hostedSearchProtocol(provider?.protocol) ? provider?.hostedWebSearch : undefined,
      hostedImageGeneration: provider?.protocol === 'responses' ? provider.hostedImageGeneration : undefined,
      imageProtocol: provider?.imageProtocol,
      imageAspect: catalog?.imageAspect ?? provider?.imageAspect,
      imageQuality: catalog?.imageQuality ?? provider?.imageQuality,
      temperature: provider?.temperature,
      reasoningEffort: botId
        ? this.bot(botId).reasoningEffort || catalog?.reasoningEffort
        : selection.reasoningEffort || catalog?.reasoningEffort,
      thinkingBudget: catalog?.thinkingBudget ?? provider?.thinkingBudget,
      fallbackModel: provider?.fallbackModel,
      baseUrl: provider?.baseUrl || '',
      opencode: provider?.opencode,
      hasKey: Boolean(provider?.encryptedKey),
      providerName: provider?.name,
      ...(!provider ? { issue: '所选 Provider 不存在，请重新选择模型' } : {}),
    };
  }
  publicModel(hasKey: boolean): ModelConfig {
    return { ...this.modelFor(), hasKey };
  }
}
