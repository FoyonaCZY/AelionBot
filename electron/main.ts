import { installAelionUserAgent } from './core/net/user-agent';
import { LayaDecisionLog } from './core/model/laya-decision-log';
import { LayaGroupDecisions } from './core/group/laya-decision';
import { gameProviders } from './core/games/providers';
import { GameRuntime } from './core/games/runtime';
import { PersonaService } from './core/persona/persona-service';
import { userDisplayName } from '../shared/chat/user-profile';
import { appraiser, groupSocialHooks, judger } from './core/persona/group-relations';
import { personaCallOptions } from './core/persona/persona-call';
import { settleFinishedGame } from './core/games/settlement';
import { contextBudget } from './core/context/context-budget';
import { parseGameAction } from './core/games/model-player';
import { gameMode } from './core/games/modes';
import { BotRuntime } from './core/agent/bot-runtime';
import { DesignWork } from './core/designer/design-work';
import { DesignerFiles } from './core/designer/designer-files';
import { DesignStore } from './core/designer/design-store';
import { DesignSystems } from './core/designer/design-systems';
import { DesignCraft } from './core/designer/design-craft';
import { DesignFonts } from './core/designer/design-fonts';
import { renderCanvasExport } from './windows/canvas-export-renderer';
import { WebPreviewBrowser } from './windows/web-preview';
import { MEDIA_STREAM_SCHEME, MediaStreamRegistry } from './core/attachments/media-stream';
import { VIDEO_ENGINE_SCHEME, VideoProjects } from './core/video/video-projects';
import {
  registerVideoEngineProtocol,
  VIDEO_ENGINE_ORIGIN,
  VideoMediaTokenRegistry,
} from './core/video/video-engine-protocol';
import { VideoStudioService } from './core/video/video-studio-service';
import { VIDEO_ENGINE_PARTITION, VideoEngineWindow } from './windows/video-engine-window';
import { protocol, session } from 'electron';
import { VideoInspector } from './windows/video-inspector';
import { AudioCodecWindow } from './windows/audio-codecs';
import { allowSystemAudio } from './windows/system-audio';
import { SpeechService } from './core/speech/speech-service';
import { VideoFrames } from './core/preview/video-frames';
import { AgentPreviews } from './core/preview/agent-previews';
import { PinnedWidgets } from './core/preview/pinned-widgets';
import { normalizeAppearance, type AppearanceSettings } from '../shared/preview/appearance';
import { createMacUpdater, macAutomaticUpdates } from './core/app/mac-updater';
import { hostEnvironment } from './core/host/host-platform';
import { spawnPty } from './core/host/host-pty';
import { UserTerminals } from './core/host/user-terminals';
import { RunPolicy } from './core/agent/runtime-policy';
import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  dialog,
  shell,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  powerSaveBlocker,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { join, resolve, dirname, basename } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Store } from './core/storage/store';
import { VmController } from './core/vm/vm';
import { ModelClient } from './core/model/model';
import { ModelProviders } from './core/model/model-providers';
import { Harness } from './core/agent/harness';
import { ComputerController } from './core/vm/computer';
import { translateFor } from '../shared/i18n';
import { HostDesktop } from './core/host/desktop/host-desktop';
import { BrowserBridge } from './core/browser/browser-bridge';
import { BrowserControl } from './core/browser/browser-control';
import { MacDesktopHelper, WindowsDesktopHelper } from './core/host/desktop/desktop-helper';
import { TeachingService } from './core/teaching/teaching-service';
import { ComputerUseOverlay } from './windows/computer-use-overlay';
import { installComputerView } from './core/vm/computer-view';
import { Attachments } from './core/attachments/attachments';
import { ArtifactService } from './core/attachments/artifacts';
import { Integrations } from './core/extensions/integrations';
import { Interactions } from './core/agent/interactions';
import { HostComputer, redactHost } from './core/host/host';
import { HostApprovals, defaultPermissionReviewer, defaultApprovalModel } from './core/host/host-approvals';
import { CommandPermissions } from './core/host/command-permissions';
import { Cognition } from './core/memory/cognition';
import { MemoryAdmin } from './core/memory/memory-admin';
import { LocalEmbedder } from './core/memory/memory-embedder';
import { compactOnce } from './core/memory/memory-maintenance';
import { releaseMemoryWhenIdle } from './core/app/idle-memory';
import { KnowledgeService, WorkerIndexRunner } from './core/knowledge/knowledge-service';
import { VaultStore } from './core/vault/vault-store';
import { VaultService } from './core/vault/vault-service';
import { VaultResolver } from './core/vault/vault-resolver';
import { PeerChats } from './core/peer/peer-chats';
import { GroupChats } from './core/group/group-chats';
import { LayaRuntime } from './core/model/laya-runtime';
import { LayaFeature } from './core/model/laya-feature';
import { ChatPinQueue } from './core/agent/chat-pins';
import { Connectors } from './core/connectors/connector-hub';
import { WecomOffice } from './core/connectors/wecom-office';
import { loadLarkSdk } from './core/connectors/adapters/feishu';
import { BackgroundTray } from './windows/background-tray';
import { DataBackup } from './core/backup/backup-service';
import { applyPendingRestore, type RestoreOutcome } from './core/backup/data-backup';
import { DesktopNotices } from './core/app/desktop-notices';
import { DesktopNotifier } from './windows/desktop-notifier';
import { RemoteHub } from './core/remote/remote-hub';
import { DirectWindow } from './windows/remote-direct';
import { TaskScheduler } from './core/scheduler/task-scheduler';
import { CodeOrchestrator } from './core/tools/code-orchestrator';
import { checkAutomationScript } from './core/automation/automation-scripts';
import { AutomationWebhooks } from './core/automation/automation-webhooks';
import { AutomationWatchers } from './core/automation/automation-watchers';
import { groupPending } from '../shared/types/group-types';
import { peerPending } from '../shared/types/peer-types';
import { BotGreetings } from './core/agent/bot-greetings';
import { AppUpdates } from './core/app/app-updates';
import { markReleaseNotesSeen, pendingWhatsNew, type WhatsNew } from './core/app/whats-new';
import { Diagnostics } from './core/app/diagnostics';
import { slowOperations, watchEventLoop } from './core/app/slow-operations';
import { StartupTimer } from './core/app/startup-timer';
import { Spending } from './core/app/spending';
import { PowerShellParser } from './core/host/powershell-parser';
import { availableParallelism, release as osRelease, totalmem } from 'node:os';
import { createWindowsUpdater, UPDATE_REPOSITORY } from './core/app/windows-updater';
import {
  assertUpdateDataOutsideApp,
  loadUpdateLaunchContext,
  saveUpdateLaunchContext,
  type UpdateLaunchContext,
} from './core/app/update-launch-context';
import type { Snapshot, StreamingReply } from '../shared/types/core';
import { StateSync } from './core/app/state-sync';
import { enableTokenWorker } from './core/context/token-counter';
import { Shutdown } from './core/app/shutdown';
import { EVENT_CHANNELS, IPC_CHANNELS, type IpcHandler, type IpcMethod } from '../shared/ipc';
import { registerIpc } from './ipc';

installAelionUserAgent();
let window: BrowserWindow | undefined;
let previewDirty = false,
  previewWrites = 0;
let vm: VmController;
let store: Store;
let harness: BotRuntime;
let designSystems: DesignSystems;
let designStore: DesignStore;
let model: ModelClient;
let providers: ModelProviders;
let spending: Spending;
let computer: ComputerController;
let artifacts: ArtifactService;
let videoInspector: VideoInspector;
let videoStudio: VideoStudioService | undefined;
let unregisterVideoProtocol: (() => void) | undefined;
let audioCodecs: AudioCodecWindow | undefined;
let speech: SpeechService;
let attachments: Attachments;
let integrations: Integrations;
let interactions: Interactions;
let host: HostComputer;
let commandPermissions: CommandPermissions;
let hostApprovals: HostApprovals;
let hostDesktop: HostDesktop | undefined;
let browserBridge: BrowserBridge | undefined;
let browserControl: BrowserControl | undefined;
let teaching: TeachingService | undefined;
let userTerminals: UserTerminals;
// Parses host commands for the permission policy only; never executes them.
const powershellParser = new PowerShellParser();
let cognition: Cognition;
let memoryAdmin: MemoryAdmin;
let embedder: LocalEmbedder | undefined;
let knowledge: KnowledgeService | undefined;
let vault: VaultService | undefined;
let vaultResolver: VaultResolver | undefined;
let peerChats: PeerChats | undefined;
let groupChats: GroupChats | undefined;
let games: GameRuntime | undefined;
let persona: PersonaService | undefined;
let laya: LayaRuntime | undefined;
let layaFeature: LayaFeature | undefined;
let chatPins: ChatPinQueue | undefined;
let scheduler: TaskScheduler | undefined;
let automationWebhooks: AutomationWebhooks | undefined;
let automationWatchers: AutomationWatchers | undefined;
let automationCode: CodeOrchestrator | undefined;
let greetings: BotGreetings | undefined;
let connectors: Connectors | undefined;
let tray: BackgroundTray | undefined;
let desktopNotices: DesktopNotices | undefined;
let desktopNotifier: DesktopNotifier | undefined;
let remote: RemoteHub | undefined;
let dataBackup: DataBackup | undefined;
let directWindow: DirectWindow | undefined;
/** Keeps the computer awake while phones may connect (a powerSaveBlocker id). */
let awakeBlocker: number | undefined;
/** API keys and connector credentials, encrypted with the system key store. */
const secretCodec = {
  encrypt: (value: string) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密存储不可用，尚未保存 API Key');
    return safeStorage.encryptString(value).toString('base64');
  },
  decrypt: (value: string) => safeStorage.decryptString(Buffer.from(value, 'base64')),
};
protocol.registerSchemesAsPrivileged([
  { scheme: 'aelion-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  {
    scheme: MEDIA_STREAM_SCHEME,
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: VIDEO_ENGINE_SCHEME,
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
  },
]);
let webPreview: WebPreviewBrowser | undefined;
let appUpdates: AppUpdates | undefined;
let whatsNew: WhatsNew | undefined;
let diagnostics: Diagnostics | undefined;
let agentPreviews: AgentPreviews | undefined;
let pinnedWidgets: PinnedWidgets | undefined;
process.on('uncaughtExceptionMonitor', (error, origin) => diagnostics?.record('process.' + origin, error));
let updatePreparing = false;
let timer: NodeJS.Timeout | undefined;
let polling = false;
/** The longest a launch waits for the page's first frame before showing the window anyway. */
const REVEAL_MS = 3000;
const startup = new StartupTimer();
let exiting = false;
ipcMain.on('window:toggle-maximize', (event) => {
  const target = BrowserWindow.fromWebContents(event.sender) || window;
  if (!target) return;
  if (target.isMaximized()) target.unmaximize();
  else target.maximize();
});
// A packaged build in /Applications owns the single-instance lock. Dev builds (source, a local
// app bundle or a DMG) may run beside it so UI work does not require quitting the installed app.
const developmentBuild =
  !app.isPackaged ||
  process.env.AELION_DEV === '1' ||
  process.argv.includes('--dev') ||
  (process.platform === 'darwin' && !process.execPath.startsWith('/Applications/'));
if (!developmentBuild && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Another launch while this one runs: bring its window forward, even while the page is still loading.
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app
    .whenReady()
    .then(initialize)
    .catch((error) => {
      diagnostics?.record('app.startup-error', error);
      console.error(error);
      dialog.showErrorBox('AelionBot 启动失败', String(error.message));
      app.exit(1);
    });
}
function snapshot(): Snapshot {
  return {
    designer: designStore?.snapshot(),
    previewRequests: agentPreviews?.snapshot(),
    previewHistory: agentPreviews?.history(),
    pinnedWidgets: pinnedWidgets?.list(),
    appearance: normalizeAppearance(store?.data.appearance),
    userProfile: store.data.userProfile,
    platform: process.platform,
    workItems: store.data.workItems,
    conversationWorkspaces: store.data.conversationWorkspaces,
    updates: appUpdates?.snapshot(),
    whatsNew,
    scheduledTasks: store.data.scheduledTasks,
    automationWebhook: automationWebhooks?.origin(),
    workSessions: store.data.workSessions,
    bots: store.data.bots,
    messages: store.data.messages,
    runs: store.data.runs,
    model: providers.config(),
    providers: providers.list(),
    mediaDefaults: store.data.mediaDefaults,
    defaultModel: store.data.defaultModel,
    approvalModel: store.data.approvalModel,
    speech: store.data.speech,
    botModels: Object.fromEntries(store.data.bots.map((bot) => [bot.id, providers.config(bot.id)])),
    vm: vm.state,
    skills: integrations ? integrations.skills.all() : store.data.skills,
    artifacts: store.data.artifacts,
    computer: computer.state,
    dataDir: store.dir,
    integrations: integrations?.snapshot(),
    connectors: connectors?.snapshot(),
    remote: remote?.view(),
    knowledge: knowledge?.view(),
    desktopNotify: desktopNotices?.settings(),
    interactions: interactions?.snapshot() || [],
    cognition: cognition?.view(),
    peers: peerChats?.snapshot(),
    groups: groupChats?.snapshot(),
    layaFeature: layaFeature?.snapshot(),
    greetingBotIds: greetings?.botIds || [],
    runtime: store ? new RunPolicy(store).settings() : undefined,
    modelUsage: store?.data.modelUsage?.slice(-100),
    spending: spending?.view(),
    commandPermissions: commandPermissions?.list() || [],
    hostPermissionModes: hostApprovals?.modes(),
    hostComputer: hostDesktop?.view(),
    browser: browserBridge?.view(),
    hostWorkspace: host?.workspaceSettings(),
    liveWork: harness?.liveWork() || [],
  };
}
function liveStreams(): StreamingReply[] {
  return [...(harness?.streams.snapshot() || []), ...(greetings?.streams.snapshot() || [])];
}
// The renderer reads the whole state once; every push after that carries only what changed since the last one.
const stateSync = new StateSync(snapshot, liveStreams);
// Changes arrive in bursts (a message, its run, a journal entry…). Coalesce each burst into one push, and send at
// most one every STATE_INTERVAL_MS.
const STATE_INTERVAL_MS = 150;
let stateTimer: ReturnType<typeof setTimeout> | undefined,
  lastStateAt = 0,
  slow: ReturnType<typeof slowOperations> | undefined;
function sendState() {
  stateTimer = undefined;
  if (exiting) return;
  lastStateAt = Date.now();
  const started = performance.now();
  if (window && !window.isDestroyed()) {
    const delta = stateSync.delta();
    if (delta) window.webContents.send('app:event', { type: 'state', delta });
  }
  slow?.('state-push', performance.now() - started);
}
function changed() {
  if (exiting) return;
  stateTimer ??= setTimeout(sendState, Math.max(0, lastStateAt + STATE_INTERVAL_MS - Date.now()));
  remote?.changed();
  desktopNotices?.changed();
  chatPins?.wake();
  peerChats?.wake();
  groupChats?.wake();
}
// Streaming text changes only the live replies. A pending push already carries them, together with the messages a
// finished reply became, so the renderer swaps one for the other in a single render.
function streamsChanged() {
  if (exiting) return;
  remote?.streamsChanged();
  if (stateTimer) return;
  if (window && !window.isDestroyed()) {
    const streamingReplies = liveStreams();
    stateSync.sentStreams(streamingReplies);
    window.webContents.send('app:event', { type: 'streams', streamingReplies });
  }
}
/** The IPC handlers by method. Phones reach an allowlisted few of them through RemoteHub (see remoteCall). */
const handlers = new Map<IpcMethod, (...args: unknown[]) => unknown>();
// Renderer arguments are untrusted at runtime; the contract types only describe what the preload sends.
function handle<M extends IpcMethod>(method: M, callback: IpcHandler<M>) {
  const channel = IPC_CHANNELS[method];
  handlers.set(method, callback as (...args: unknown[]) => unknown);
  ipcMain.handle(channel, async (event, ...args: Parameters<IpcHandler<M>>) => {
    if (!window || event.sender.id !== window.webContents.id || event.senderFrame !== window.webContents.mainFrame)
      throw new Error('不受信任的调用来源');
    if (updatePreparing && !['app:state', 'updates:state', 'updates:open-release', 'window:dimmed'].includes(channel))
      throw new Error('正在准备安装更新，请稍候');
    try {
      return await callback(...args);
    } catch (error) {
      diagnostics?.record('ipc.' + channel, error);
      throw error;
    }
  });
}
/** A handler called on a phone's behalf; its arguments are as untrusted as the renderer's. */
async function remoteCall(method: IpcMethod, ...args: unknown[]) {
  const callback = handlers.get(method);
  if (!callback) throw new Error('不支持的操作');
  if (updatePreparing) throw new Error('正在准备安装更新，请稍候');
  try {
    return await callback(...args);
  } catch (error) {
    diagnostics?.record('remote.' + method, error);
    throw error;
  }
}
function keepAwake(on: boolean) {
  if (on && awakeBlocker === undefined) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && awakeBlocker !== undefined) {
    powerSaveBlocker.stop(awakeBlocker);
    awakeBlocker = undefined;
  }
}
function beforeModelChange(botIds: string[]) {
  const busy = botIds.find((id) => updatePreparing || harness.isRunning(id));
  if (busy) throw new Error(`请等待 ${store.bot(busy).name} 的当前任务结束后修改模型`);
  cognition.beforeRun();
  for (const id of botIds) {
    greetings?.cancel(id);
    persona?.cancelGrowthReview(id);
  }
}
function afterModelChange() {
  changed();
  chatPins?.wake();
  cognition.learning.schedule();
  void greetings?.greetEmpty();
}
async function initialize() {
  app.setAppUserModelId('com.aelion.bot');
  enableTokenWorker(__dirname);
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([
          { role: 'appMenu' },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ])
      : null,
  );
  if (process.platform === 'darwin') process.env.PATH = hostEnvironment().PATH;
  const profileDir = app.getPath('userData');
  let launchContext: UpdateLaunchContext | undefined;
  try {
    launchContext = loadUpdateLaunchContext(profileDir, process.execPath);
  } catch (error) {
    if (!process.env.AELION_DATA_DIR) throw error;
  }
  const savedLaunch = process.env.AELION_DATA_DIR ? undefined : launchContext;
  if (app.isPackaged)
    try {
      whatsNew = pendingWhatsNew(profileDir, app.getVersion(), launchContext?.targetVersion);
    } catch (error) {
      console.warn('无法读取已看过的更新说明：', (error as Error).message);
    }
  const dataDir = process.env.AELION_DATA_DIR
    ? resolve(process.env.AELION_DATA_DIR)
    : savedLaunch?.dataDir || (app.isPackaged ? profileDir : resolve('.local/app'));
  const projectDir = resolve(process.env.AELION_PROJECT_DIR || savedLaunch?.projectDir || process.cwd());
  mkdirSync(dataDir, { recursive: true });
  // A restore prepared before the app was restarted goes in now, while nothing has the data open.
  const restored: RestoreOutcome | undefined = applyPendingRestore(dataDir);
  store = new Store(dataDir, { incremental: true, deferWrites: true });
  startup.mark('state');
  providers = new ModelProviders(store, secretCodec, changed);
  spending = new Spending({
    store,
    provider: (id) =>
      store.data.providers?.find((provider) => provider.id === id) ||
      (id === 'legacy' ? { baseUrl: store.data.model?.baseUrl } : undefined),
    changed,
    dataDir,
    fetch: (url, options) => net.fetch(url, options),
    // The window says it itself while someone looks at it (SidebarBudget.tsx); otherwise the system does.
    onAlert: (alert) => {
      if (window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused()) return;
      desktopNotices?.announce({
        title: 'AelionBot',
        body: spending.alertText(alert),
        tag: `budget-${alert.period}-${alert.level}`,
      });
    },
  });
  commandPermissions = new CommandPermissions(
    join(dataDir, 'command-permissions.json'),
    (value) => host?.redact(value) ?? redactHost(value),
  );
  interactions = new Interactions(
    () => {
      changed();
      connectors?.interactionsChanged();
      if (
        window &&
        !window.isDestroyed() &&
        !window.isFocused() &&
        interactions
          .snapshot()
          .some((request) =>
            request.kind === 'host_permission' ? request.approval?.phase !== 'reviewing' : request.phase === 'waiting',
          )
      )
        window.flashFrame(true);
    },
    (request, decision, ruleId) =>
      store.journal('interaction.decision', {
        id: request.id,
        botId: request.botId,
        runId: request.runId,
        kind: request.kind,
        decision,
        ...(request.kind === 'host_permission' && request.approval ? { approval: request.approval } : {}),
        ...(ruleId ? { ruleId } : {}),
        time: new Date().toISOString(),
      }),
    commandPermissions,
  );
  const vaultStore = new VaultStore(dataDir, {
    ...secretCodec,
    isAvailable: () => safeStorage.isEncryptionAvailable(),
  });
  vault = new VaultService(vaultStore);
  vaultResolver = new VaultResolver(vault, (request, signal) => interactions.requestVaultUse(request, signal));
  interactions.setVaultSave((input, actor) => vault!.save(input, actor));
  vm = new VmController({
    dataDir,
    appVersion: app.getVersion(),
    wallpaperPath: join(app.getAppPath(), 'assets', 'wallpaper-light.png'),
    runtimeDir: app.isPackaged ? join(process.resourcesPath, 'qemu') : resolve('runtime/qemu'),
    cacheDir: app.isPackaged ? join(dataDir, 'downloads') : resolve('runtime/downloads'),
    downloadFetch: (url, options) => net.fetch(url, options),
  });
  computer = new ComputerController(vm, dataDir, changed, vaultResolver);
  const mediaStreams = new MediaStreamRegistry();
  protocol.handle(MEDIA_STREAM_SCHEME, (request) => mediaStreams.handle(request));
  artifacts = new ArtifactService(store, vm);
  artifacts.mediaStreams = mediaStreams;
  // Model requests inline every picture as base64, and a long vision session can exceed the provider's body limit.
  // Stored screenshots stay lossless for the interface; what goes to the model is a smaller JPEG of the same frame.
  const MODEL_IMAGE_SIDE = 2048,
    MODEL_IMAGE_QUALITY = 86,
    MODEL_IMAGE_KEEP_BYTES = 512 * 1024,
    MODEL_IMAGE_CACHE_ENTRIES = 32,
    modelImageCache = new Map<string, string>();
  function opaqueModelImage(image: ReturnType<typeof nativeImage.createFromBuffer>) {
    const size = image.getSize(),
      bitmap = image.toBitmap();
    let transparent = false;
    for (let at = 3; at < bitmap.length; at += 4)
      if (bitmap[at] !== 255) {
        transparent = true;
        break;
      }
    if (!transparent) return image;
    // JPEG has no alpha: blend transparent pixels onto white instead of letting the encoder paint them black.
    for (let at = 0; at < bitmap.length; at += 4) {
      const alpha = bitmap[at + 3] / 255;
      if (alpha === 1) continue;
      bitmap[at] = Math.round(bitmap[at] * alpha + 255 * (1 - alpha));
      bitmap[at + 1] = Math.round(bitmap[at + 1] * alpha + 255 * (1 - alpha));
      bitmap[at + 2] = Math.round(bitmap[at + 2] * alpha + 255 * (1 - alpha));
      bitmap[at + 3] = 255;
    }
    return nativeImage.createFromBitmap(bitmap, size);
  }
  function modelImage(id: string) {
    const cached = modelImageCache.get(id);
    if (cached) {
      modelImageCache.delete(id);
      modelImageCache.set(id, cached);
      return cached;
    }
    const png = computer.readImage(id);
    let value = `data:image/png;base64,${png.toString('base64')}`;
    try {
      const image = nativeImage.createFromBuffer(png);
      if (!image.isEmpty()) {
        const { width, height } = image.getSize(),
          scale = Math.min(1, MODEL_IMAGE_SIDE / Math.max(width, height));
        if (scale < 1 || png.length > MODEL_IMAGE_KEEP_BYTES) {
          const resized =
              scale < 1
                ? image.resize({
                    width: Math.max(1, Math.round(width * scale)),
                    height: Math.max(1, Math.round(height * scale)),
                    quality: 'best',
                  })
                : image,
            jpeg = opaqueModelImage(resized).toJPEG(MODEL_IMAGE_QUALITY);
          if (jpeg.length && jpeg.length < png.length) value = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
        }
      }
    } catch {
      // Keep the original bytes when Electron cannot decode or re-encode this picture.
    }
    if (modelImageCache.size >= MODEL_IMAGE_CACHE_ENTRIES) {
      const oldest = modelImageCache.keys().next().value;
      if (oldest) modelImageCache.delete(oldest);
    }
    modelImageCache.set(id, value);
    return value;
  }
  const imagePreview = (bytes: Buffer, id: string) => {
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) return;
    const { width, height } = image.getSize();
    if (width * height > 64 * 1024 * 1024) return;
    const scale = Math.min(1, 2048 / width, 2048 / height),
      preview =
        scale < 1
          ? image.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: 'best',
            })
          : image;
    writeFileSync(join(computer.imageDir, id + '.png'), preview.toPNG());
    return { id, ...preview.getSize() };
  };
  attachments = new Attachments(store, vm, artifacts, imagePreview, mediaStreams);
  const homeDir = app.getPath('home');
  const configDir = resolve(process.env.AELION_CONFIG_HOME || savedLaunch?.configDir || join(homeDir, '.aelion'));
  dataBackup = new DataBackup({
    dataDir,
    configDir,
    appVersion: app.getVersion(),
    codec: secretCodec,
    flush: () => store.flush(),
    restart: () => {
      app.relaunch();
      app.quit();
    },
  });
  diagnostics = new Diagnostics({
    dataDir,
    snapshot,
    paths: () => [
      dataDir,
      profileDir,
      homeDir,
      projectDir,
      configDir,
      app.getAppPath(),
      ...Object.values(store.data.conversationWorkspaces || {}),
    ],
    secrets: () => {
      let keys: string[] = [];
      try {
        keys = providers.secrets();
      } catch {}
      let vaultSecrets: string[] = [];
      try {
        vaultSecrets = vault?.allSecretsForRedaction() || [];
      } catch {}
      return [
        ...keys,
        ...vaultSecrets,
        ...Object.entries(process.env)
          .filter(([name]) => /TOKEN|SECRET|PASSWORD|PASSWD|KEY|CREDENTIAL|AUTH/i.test(name))
          .map(([, value]) => value || ''),
      ];
    },
    environment: {
      appVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      osRelease: osRelease(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      packaged: app.isPackaged,
      cpuCount: availableParallelism(),
      memoryGiB: Math.round(totalmem() / 1024 ** 3),
    },
  });
  diagnostics.record('app.started', `AelionBot ${app.getVersion()} (${process.platform} ${process.arch})`);
  slow = slowOperations((source, message) => diagnostics?.record(source, message));
  store.onWrite = (mode, ms) => slow?.('state-write', ms, mode);
  store.onTouched = (entries) => {
    stateSync.markEdited(entries);
    remote?.markEdited(entries);
  };
  // A settled message or run edited in place must be touched (tests enforce it). One edited without it reaches the
  // renderer once the store's sweep finds it; note it so the edit can be found and fixed.
  let editedReportedAt = 0;
  store.onEdited = (entries) => {
    const missed = stateSync.markEdited(entries);
    remote?.markEdited(entries);
    changed();
    if (missed && Date.now() - editedReportedAt > 600_000) {
      editedReportedAt = Date.now();
      diagnostics?.record('state.edited-in-place', `${missed} settled messages or runs were edited in place`);
    }
  };
  watchEventLoop((source, ms) => slow?.(source, ms));
  releaseMemoryWhenIdle({
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    hidden: () => !window || window.isDestroyed() || !window.isVisible() || window.isMinimized(),
    busy: () => store.data.runs.some((run) => run.status === 'running'),
  });
  host = new HostComputer(
    {
      imagePreview,
      dataDir,
      homeDir,
      projectDir,
      runtimeDir: __dirname,
      env: { ...process.env },
      secrets: () => [...providers.secrets(), ...(vault?.activeSecrets() || [])],
    },
    interactions,
  );
  userTerminals = new UserTerminals({
    spawn: (options) => spawnPty(__dirname, options),
    env: { ...process.env },
    emit: (event) => {
      if (window && !window.isDestroyed()) window.webContents.send(EVENT_CHANNELS.onTerminalEvent, event);
    },
  });
  const bundledSkillDir = join(
    app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked') : app.getAppPath(),
    'assets',
    'skills',
  );
  integrations = new Integrations(
    store,
    { homeDir, projectDir, dataDir, configDir, bundledSkillDir, env: { ...process.env } },
    changed,
    (data, mime) => {
      if (
        !['image/png', 'image/jpeg', 'image/webp'].includes(mime) ||
        typeof data !== 'string' ||
        data.length > 12 * 1024 * 1024
      )
        throw new Error('MCP 图像类型或大小不受支持');
      const img = nativeImage.createFromDataURL(`data:${mime};base64,${data}`);
      const size = img.getSize();
      if (img.isEmpty() || size.width * size.height > 16 * 1024 * 1024) throw new Error('MCP 图像不可读或过大');
      const id = randomUUID();
      writeFileSync(join(computer.imageDir, `${id}.png`), img.toPNG());
      return { id, width: size.width, height: size.height };
    },
    secretCodec,
  );
  await integrations.refresh();
  // Enabled MCP servers connect in the background, as in other MCP clients, so Bots see their tools.
  void integrations.mcp.warm();
  model = new ModelClient(
    (botId) => providers.config(botId),
    (botId) => providers.key(botId),
    modelImage,
    () => new RunPolicy(store).settings(),
    (record) => {
      record.runId ||= store.data.runs.find((run) => run.botId === record.botId && run.status === 'running')?.id;
      store.recordUsage(record);
      spending.record(record);
      store.journal('model.usage', record);
      store.save();
      changed();
    },
  );
  const approvalModel = defaultApprovalModel(
    { config: () => providers.approvalConfig(), key: () => providers.approvalKey() },
    () => new RunPolicy(store).settings(),
    (record) => {
      store.recordUsage(record);
      spending.record(record);
      store.journal('model.usage', record);
      store.save();
      changed();
    },
  );
  hostApprovals = new HostApprovals(
    store,
    commandPermissions,
    defaultPermissionReviewer(
      approvalModel,
      () => providers.approvalConfig(),
      (text) => {
        const redacted = host.redact(text);
        return vault ? vault.redactor.redactString(redacted) : redacted;
      },
    ),
    {
      homeDir,
      defaultModel: () => providers.approvalConfig(),
      parsePowerShell: (command) => powershellParser.parse(command),
    },
  );
  interactions.setHostPolicy(hostApprovals);
  laya = new LayaRuntime(
    join(
      app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked') : app.getAppPath(),
      'assets',
      'laya',
      'sidecar.py',
    ),
    () => groupChats?.layaChanged(),
    { runtime: undefined },
  );
  const layaLog = new LayaDecisionLog(store.dir, () => groupChats?.layaChanged());
  layaFeature = new LayaFeature(store.dir, laya, changed);
  persona = new PersonaService(store.dir);
  /** One short call to a Bot's own model for persona bookkeeping. */
  const askPersonaModel = (purpose: string) => async (botId: string, system: string, user: string) => {
    const config = providers.config(botId);
    if (config.issue || !config.model) throw Error('Bot 尚未配置有效模型');
    const result = await model.complete(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      [],
      new AbortController().signal,
      undefined,
      personaCallOptions(botId, purpose),
    );
    return result.content || '';
  };
  persona.configureGrowthReviewer({
    available: (botId) => store.data.bots.some((b) => b.id === botId),
    inputTokenBudget: (botId) => {
      const capacity = providers.config(botId).contextTokens;
      return capacity - Math.min(4000, Math.floor(capacity / 4)) - contextBudget(capacity).safety;
    },
    ask: async (botId, system, user, signal) => {
      const config = providers.config(botId),
        key = providers.key(botId);
      if (config.issue || !config.model) throw Error('Bot 尚未配置有效模型');
      const result = await model.complete(
        [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        [],
        signal,
        undefined,
        {
          botId,
          purpose: 'persona_growth',
          config: { ...config, hostedWebSearch: false, hostedImageGeneration: false },
          key,
          maxOutputTokens: 4000,
          timeoutMs: 30000,
          retries: 0,
          cacheScope: 'persona-growth:' + botId,
        },
      );
      // Catalog refresh can change resolved settings even without a user model-switch operation.
      if (JSON.stringify(providers.config(botId)) !== JSON.stringify(config) || providers.key(botId) !== key)
        throw Error('模型配置已改变，成长评估未应用');
      return {
        text: result.content || '',
        model: { model: config.model, protocol: config.protocol, reasoningEffort: config.reasoningEffort },
      };
    },
  });
  games = new GameRuntime(
    join(store.dir, 'games'),
    async (player, context, request, signal, options) => {
      const config = providers.config(undefined, player.model);
      const key = providers.key(undefined, player.model);
      const maxOutputTokens = new RunPolicy(store).settings().maxOutputTokens;
      if (!config.protocol || ['chat', 'responses'].includes(config.protocol)) {
        const entry = {
          id: 'desktop-game',
          name: '游戏模型',
          model: config.model,
          baseUrl: config.baseUrl,
          apiKey: key,
          backend: config.protocol === 'responses' ? ('responses' as const) : ('chat-completions' as const),
          reasoningEffort: config.reasoningEffort,
          contextTokens: config.contextTokens,
          maxOutputTokens,
        };
        const registry = gameProviders({ ...entry, additionalProviders: [entry] });
        return registry.decide(
          { ...player, model: { providerId: entry.id, model: entry.model, contextTokens: entry.contextTokens } },
          context,
          request,
          signal,
          options,
        );
      }
      const mode = gameMode(context.mode);
      const instruction =
        mode.instructions(context, request) +
        (options?.retryFeedback ? '\n上次校验失败：' + options.retryFeedback : '');
      const input = mode.prompt(context, request);
      options?.onRequest?.({
        instruction,
        input,
        config: {
          model: config.model,
          protocol: config.protocol,
          reasoningEffort: config.reasoningEffort,
          contextTokens: config.contextTokens,
          maxOutputTokens,
        },
      });
      const result = await model.complete(
        [
          {
            role: 'system',
            content: instruction,
          },
          { role: 'user', content: input },
        ],
        [],
        signal,
        () => {},
        {
          config: { ...config, hostedWebSearch: false, hostedImageGeneration: false },
          key,
          maxOutputTokens,
          timeoutMs: 60000,
          retries: 0,
          cacheScope: context.id + ':' + player.id,
        },
      );
      return parseGameAction(result.content || '', request.kind, request, context.seats);
    },
    (players) => {
      for (const p of players.filter((p) => !p.human)) {
        const config = providers.config(undefined, p.model);
        if (config.issue || !config.model) throw Error('请为所有 AI 配置有效模型');
        if (
          !providers.key(undefined, p.model) &&
          !['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.baseUrl).hostname)
        )
          throw Error('模型缺少 API Key');
      }
    },
    { aiTimeoutMs: 180000 },
    {
      finished: (match) => settleFinishedGame(match, persona, groupChats),
      settlementFailed: (matchId, error) =>
        diagnostics?.record(
          'persona.settlement',
          `对局 ${matchId}：${error instanceof Error ? error.stack || error.message : String(error)}`,
        ),
      personas: (bots, members) => persona?.seeds(bots, members) || {},
    },
  );
  startup.mark('services');
  await compactOnce(join(store.dir, 'cognition.sqlite')).then((result) => {
    if (result && !result.skipped) store.journal('memory.compact', result);
  });
  cognition = new Cognition(
    store,
    model,
    integrations.skills,
    changed,
    () => Boolean(updatePreparing || harness?.busy || groupChats?.busy),
    () => [...providers.secrets(), ...(vault?.allSecretsForRedaction() || [])],
    undefined,
    { memoryModel: () => providers.memoryAccess() },
  );
  embedder = new LocalEmbedder(
    store.dir,
    join(__dirname, 'embedding', 'embedding-worker.mjs').replace('app.asar', 'app.asar.unpacked'),
    (url, options) => net.fetch(url, options),
    changed,
    {
      get: () => cognition.storage.get('memory-embedding') !== 'off',
      set: (enabled) => cognition.storage.set('memory-embedding', enabled ? 'on' : 'off'),
    },
  );
  cognition.useEmbedder(embedder);
  memoryAdmin = new MemoryAdmin(cognition, () => [...providers.secrets(), ...(vault?.allSecretsForRedaction() || [])]);
  memoryAdmin.embedder = embedder;
  cognition.memory.onChanged = changed;
  cognition.onSlow = cognition.learning.onSlow = (source, ms) => slow?.(source, ms);
  agentPreviews = new AgentPreviews(store, artifacts, attachments, changed, host);
  pinnedWidgets = new PinnedWidgets(store, changed);
  const imageModelAccess = providers.imageAccess.bind(providers);
  const generalHarness = new Harness(
    store,
    vm,
    model,
    changed,
    computer,
    (botId, runId) => artifacts.collect(botId, runId),
    integrations,
    host,
    interactions,
    cognition,
    attachments,
  );
  generalHarness.setMediaProviders(providers);
  generalHarness.setImageModel(imageModelAccess);
  generalHarness.setPinnedWidgets(pinnedWidgets);
  generalHarness.setAutomaticRunsPaused(() => spending.pausedReason());
  audioCodecs = new AudioCodecWindow(join(app.getAppPath(), 'assets', 'audio-codecs.html'));
  speech = new SpeechService(providers, audioCodecs);
  generalHarness.setSpeech(speech);
  // Knowledge bases: indexed on a thread of their own, searched by words and, with the local model on, by meaning.
  knowledge = new KnowledgeService({
    store,
    dbPath: join(store.dir, 'knowledge.sqlite'),
    runner: new WorkerIndexRunner(join(__dirname, 'knowledge-worker.cjs'), join(store.dir, 'knowledge.sqlite'), [
      join(__dirname, '..', 'dist', 'pdf-assets'),
      resolve('node_modules/pdfjs-dist'),
    ]),
    embedder,
    busy: () => Boolean(updatePreparing || harness?.busy || groupChats?.busy),
    changed,
  });
  generalHarness.setKnowledge(knowledge);
  knowledge.start();
  if (vault && vaultResolver) {
    generalHarness.setVault(vault, vaultResolver);
  }
  // The macOS helper is built from Swift and shipped beside the app; without it the feature is not offered there.
  const macHelper = join(
    app.isPackaged ? process.resourcesPath : resolve('runtime'),
    'desktop-helper',
    'aelion-desktop-helper',
  );
  const hostDriver =
    process.platform === 'win32'
      ? new WindowsDesktopHelper()
      : process.platform === 'darwin' && existsSync(macHelper)
        ? new MacDesktopHelper(macHelper)
        : undefined;
  /** Stops the chat a run belongs to, the same way its stop button does. */
  const cancelRun = (botId: string, runId: string) => {
    const run = store.data.runs.find((item) => item.id === runId),
      lane = run?.sessionId ?? null;
    chatPins?.cancel(botId, lane);
    if (run && !lane) {
      peerChats?.cancelRun(run);
      groupChats?.cancelRun(run);
    }
    harness.cancel(botId, lane);
  };
  hostDesktop = new HostDesktop({
    driver: hostDriver,
    imageDir: computer.imageDir,
    settings: {
      read: () => store.data.hostComputer,
      write: (next) => {
        store.data.hostComputer = next;
        store.save();
      },
    },
    // Asked like any host operation, so the session's permission mode applies: ask, review or allow.
    requestAccess: (botId, runId, signal, first) =>
      interactions.permission(
        botId,
        runId,
        {
          operation: 'computer_use',
          reason: translateFor(store.data.language || 'zh-CN', '操作这台电脑上的应用来完成当前任务'),
          tool: 'host_computer',
          arguments: { ...first },
        },
        signal,
      ),
    running: (runId) => store.data.runs.some((run) => run.id === runId && run.status === 'running'),
    changed,
    presence: new ComputerUseOverlay({
      text: ({ botId }) => ({
        label: translateFor(store.data.language || 'zh-CN', '{name} 正在使用这台电脑', {
          name: store.data.bots.find((bot) => bot.id === botId)?.name || 'Bot',
        }),
        hint: translateFor(store.data.language || 'zh-CN', '取消'),
      }),
      // Esc stops the chat that is driving the computer, the same way its stop button does.
      cancel: ({ botId, runId }) => {
        cancelRun(botId, runId);
        hostDesktop?.release(runId);
      },
    }),
    ...(vaultResolver && vault
      ? {
          vaultResolver,
          redactText: (text, runId) => vault!.redactor.redactString(text, { runId }),
        }
      : {}),
  });
  generalHarness.setHostDesktop(hostDesktop);
  browserBridge = new BrowserBridge({
    settings: {
      read: () => store.data.browserControl,
      write: (next) => {
        store.data.browserControl = next;
        store.save();
      },
    },
    version: app.getVersion(),
    changed,
    // The stop button on the page or in the extension stops the task using the browser.
    stopped: (tabId) => {
      for (const { botId, runId } of browserControl?.stoppedRuns(tabId) || []) cancelRun(botId, runId);
    },
  });
  browserControl = new BrowserControl({
    bridge: browserBridge,
    permission: (botId, runId, details, signal) => interactions.permission(botId, runId, details, signal),
    saveImage: imagePreview,
    botName: (botId) => store.data.bots.find((bot) => bot.id === botId)?.name || 'Bot',
    translate: (source, values) => translateFor(store.data.language || 'zh-CN', source, values),
  });
  generalHarness.setBrowser(browserControl, () => Boolean(browserBridge?.offered));
  void browserBridge.start();
  designSystems = new DesignSystems(
    join(app.getAppPath(), 'assets', 'design-systems'),
    join(store.dir, 'design-system-cache'),
    join(store.dir, 'custom-design-systems'),
  );
  const designCraft = new DesignCraft(join(app.getAppPath(), 'assets', 'design-craft'));
  designStore = new DesignStore(store, designSystems, changed, () => host.workspaceSettings().workspaceDir);
  const designerFiles = new DesignerFiles(store, designStore);
  artifacts.designerFiles = designerFiles;
  artifacts.openLocal = (path) => shell.openPath(path);
  const designFonts = new DesignFonts({
    cacheDir: join(store.dir, 'font-cache'),
    files: designerFiles,
    fetch: (url, options) => net.fetch(url instanceof URL ? url.href : url, options),
  });
  const renderDesignPdf = async (html: string) => (await renderCanvasExport(html, 'pdf')).bytes;
  generalHarness.setDesignWork(
    new DesignWork(store, designStore, designSystems, designerFiles, artifacts, attachments, interactions, model, {
      pdf: { render: renderDesignPdf },
      fonts: designFonts,
      craft: designCraft,
      imageModel: imageModelAccess,
      resolvePath: (path, workspace) => host.resolveFilePath(path, workspace),
    }),
  );
  harness = new BotRuntime(store, generalHarness, changed);
  generalHarness.streams.onEmit = streamsChanged;
  harness.setPreviewGateway(agentPreviews);
  videoInspector = new VideoInspector(join(app.getAppPath(), 'assets', 'video-inspector.html'));
  const videoMediaTokens = new VideoMediaTokenRegistry();
  const videoEngine = new VideoEngineWindow(join(__dirname, 'video-engine-preload.cjs'));
  // Work-computer files come back base64 on the command's stdout, one JS string; 256 MiB (≈358 M base64 chars) stays
  // well under V8's ~512 M-character string limit, which caps this path far below the importer's 4 GiB.
  const videoWorkspaceReadBytes = 256 * 1024 * 1024;
  const readWorkspaceFileForVideo = async (botId: string, path: string) => {
    const bytes = await artifacts.read(botId, path, videoWorkspaceReadBytes);
    const resolvedPath = artifacts.isLocal(botId, path) ? designerFiles.hostPath(botId, path) : undefined;
    return { bytes, name: basename(path), resolvedPath };
  };
  const readAttachmentForVideo = (attachmentId: string) => {
    const record = store.data.attachments.find((item) => item.id === attachmentId);
    if (!record) throw new Error(`未找到附件：${attachmentId}`);
    return { bytes: attachments.bytes(attachmentId), name: record.name, mime: record.mime };
  };
  const videoProjects = new VideoProjects({
    workspaceRoot: () => host.workspaceSettings().workspaceDir,
    readWorkspaceFile: readWorkspaceFileForVideo,
    readAttachment: readAttachmentForVideo,
    resolveHostPath: (rawPath) => host.resolveFilePath(rawPath),
    renderDesignPageToPng: async ({ botId, path, width, height, allowHostFile }) => {
      let html: string;
      if (botId && artifacts.isLocal(botId, path)) {
        html = (await artifacts.read(botId, path, 4 * 1024 * 1024)).toString('utf8');
      } else if (allowHostFile && existsSync(path)) {
        html = readFileSync(path, 'utf8');
      } else if (botId) {
        html = (await artifacts.read(botId, path, 4 * 1024 * 1024)).toString('utf8');
      } else {
        throw new Error(`找不到设计稿页面：${path}`);
      }
      const rendered = await renderCanvasExport(html, 'png', { width, height });
      return { bytes: rendered.bytes, name: `${basename(path).replace(/\.html?$/i, '')}.png` };
    },
    listExports: (projectId) => videoStudio?.listExportsForProject(projectId) ?? [],
  });
  videoStudio = new VideoStudioService({
    dataDir,
    projects: videoProjects,
    engine: videoEngine,
    mediaTokens: videoMediaTokens,
    imageDir: computer.imageDir,
    readWorkspaceFile: readWorkspaceFileForVideo,
    readAttachment: readAttachmentForVideo,
    importAttachmentForBot: (botId, name, bytes, sourcePath) =>
      attachments.importForBot(botId, name, bytes, sourcePath),
    resolveHostPath: (rawPath) => host.resolveFilePath(rawPath),
    changed,
    speech,
    ...(audioCodecs ? { decodeAudio: audioCodecs.decode.bind(audioCodecs) } : {}),
  });
  const videoProtocolDeps = {
    runtimeDir: join(__dirname, '..', 'dist', 'video-runtime'),
    projects: videoProjects,
    mediaTokens: videoMediaTokens,
  };
  const unregisterDefaultVideoProtocol = registerVideoEngineProtocol(protocol, videoProtocolDeps);
  const videoEngineSessionProtocol = session.fromPartition(VIDEO_ENGINE_PARTITION).protocol;
  const unregisterEngineVideoProtocol = registerVideoEngineProtocol(videoEngineSessionProtocol, videoProtocolDeps, {
    readerOrigin: VIDEO_ENGINE_ORIGIN,
  });
  videoEngineSessionProtocol.handle(MEDIA_STREAM_SCHEME, (request) => mediaStreams.handle(request));
  unregisterVideoProtocol = () => {
    unregisterDefaultVideoProtocol();
    unregisterEngineVideoProtocol();
    try {
      videoEngineSessionProtocol.unhandle(MEDIA_STREAM_SCHEME);
    } catch {}
  };
  generalHarness.setVideoStudio(videoStudio);
  agentPreviews.setVideoProjectResolver((projectId) => {
    try {
      const detail = videoStudio!.getProject(projectId);
      return { id: detail.id, title: detail.title, botId: detail.botId };
    } catch {
      return undefined;
    }
  });
  artifacts.videoMediaMeta = (hostPath) => videoStudio?.getCachedMediaMetaForFile(hostPath);
  harness.setVideoFrames(
    new VideoFrames(
      host,
      attachments,
      join(computer.imageDir, 'video-frames'),
      (path, request, signal) => videoInspector.render(path, request, signal),
      () => {
        const ids = new Set<string>();
        for (const message of [...store.data.messages, ...store.data.peerMessages, ...store.data.groupRunMessages])
          if (message.screenshotId) ids.add(message.screenshotId);
        for (const id of store.historyImageIds()) ids.add(id);
        return ids;
      },
    ),
  );
  greetings = new BotGreetings(store, model, changed, (id) => updatePreparing || harness.isRunning(id));
  greetings.streams.onEmit = streamsChanged;
  // Group and delegated work run in a Bot's main lane, beside its work sessions; a final reply to a private
  // message runs in the session that sent it.
  peerChats = new PeerChats(
    store,
    {
      isRunning: (id, sessionId = null) =>
        updatePreparing || harness.isRunning(id, sessionId) || Boolean(chatPins?.hasPending(id, sessionId)),
      run: (id, input, options) => {
        // Main-lane work goes first; a work session's lane is its own.
        if (!options.sessionId) groupChats?.preempt(id);
        greetings?.cancel(id);
        // A final reply in a connector session goes back to that chat too.
        return connectors
          ? connectors.wrapRun(id, options, (wrapped) => harness.run(id, input, wrapped))
          : harness.run(id, input, options);
      },
      cancel: (id, sessionId = null) => harness.cancel(id, sessionId),
    },
    changed,
    attachments,
  );
  harness.setPeerGateway(peerChats);
  peerChats.start();
  groupChats = new GroupChats(
    store,
    {
      isRunning: (id) => updatePreparing || harness.isRunning(id, null) || Boolean(chatPins?.hasPending(id, null)),
      run: (id, input, options) => {
        greetings?.cancel(id);
        return harness.run(id, input, options);
      },
      cancel: (id) => harness.cancel(id, null),
      refresh: (id) => harness.refreshGroup(id),
    },
    changed,
    attachments,
    host,
    new LayaGroupDecisions(laya, layaLog),
    (botId, people, members, groupId) =>
      persona
        ? {
            style: persona.groupStyle(
              botId,
              (id) =>
                id === 'user'
                  ? userDisplayName(store.data.userProfile)
                  : store.data.bots.find((b) => b.id === id)?.name,
              members,
            ),
            people: persona.groupFragment(botId, people, groupId),
          }
        : { style: '', people: '' },
    persona
      ? groupSocialHooks(
          persona,
          (ids) =>
            store.data.bots.filter((b) => ids.includes(b.id)).map((b) => ({ id: b.id, name: b.name, soul: b.soul })),
          appraiser(laya, askPersonaModel('persona_appraisal')),
          askPersonaModel('persona_birth'),
          (error) =>
            diagnostics?.record(
              'persona.social',
              error instanceof Error ? error.stack || error.message : String(error),
            ),
          judger(laya, askPersonaModel('persona_check')),
        )
      : undefined,
  );
  chatPins = new ChatPinQueue(
    store,
    {
      isRunning: (id, sessionId) => updatePreparing || harness.isRunning(id, sessionId),
      run: (id, input, options) => {
        greetings?.cancel(id);
        // Runs that answer a connector chat send their replies back to it.
        return connectors
          ? connectors.wrapRun(id, options, (wrapped) => harness.run(id, input, wrapped))
          : harness.run(id, input, options);
      },
      // New input interrupts the Bot's work in that chat only; its other chats keep working.
      refresh: (id, sessionId) => {
        greetings?.cancel(id);
        if (sessionId) return harness.refreshInput(id, sessionId);
        const active = store.data.runs.find((run) => run.botId === id && run.status === 'running' && !run.sessionId);
        groupChats?.yieldToUser(id);
        if (active) peerChats?.cancelRun(active);
        return harness.refreshInput(id, null);
      },
    },
    changed,
    attachments,
    host,
  );
  chatPins.wake();
  teaching = new TeachingService({
    dataDir,
    driver: hostDriver,
    ownExe: process.execPath,
    speech,
    attachments,
    send: (input) => chatPins!.send(input),
    hasBot: (botId) => store.data.bots.some((bot) => bot.id === botId),
    hasSession: (botId, sessionId) =>
      Boolean(store.data.workSessions?.some((session) => session.id === sessionId && session.botId === botId)),
    vm: {
      isReady: () => vm.state.status === 'ready' && Boolean(vm.state.desktopReady) && !vm.state.maintenance,
      activeWindowTitle: async (botId, signal) => {
        const result = await vm.executeDesktop(
          'xdotool getactivewindow getwindowname 2>/dev/null || true',
          botId,
          signal,
        );
        return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
      },
      screenshot: (botId, signal) => vm.desktopScreenshot(botId, signal),
    },
  });
  connectors = new Connectors({
    store,
    dataDir,
    codec: secretCodec,
    version: app.getVersion(),
    attachments,
    speech,
    automations: { connectorMessage: (input) => scheduler?.connectorMessage(input) },
    send: ({ connector, ...input }) => chatPins!.send(input, connector),
    cancel: (botId, sessionId) => {
      chatPins?.cancel(botId, sessionId);
      harness.cancel(botId, sessionId);
    },
    isRunning: (botId, sessionId) =>
      harness.isRunning(botId, sessionId) || Boolean(chatPins?.hasPending(botId, sessionId)),
    setPermission: (botId, sessionId, mode) => {
      if (hostApprovals.set({ kind: 'bot', id: botId, sessionId }, mode)) interactions.refreshHostPolicy();
    },
    hasPermission: (sessionId) => hostApprovals.hasSessionMode(sessionId),
    interactions,
    changed: () => {
      changed();
      tray?.refresh();
    },
    lark: () => loadLarkSdk(__dirname),
  });
  connectors.start();
  // The office capabilities of the WeCom account behind a Bot's WeCom connector, through the same smart bot.
  generalHarness.setWecomOffice(new WecomOffice({ credentials: (botId) => connectors?.wecomOffice(botId) }));
  if (diagnostics) generalHarness.setDiagnostics(diagnostics);
  tray = new BackgroundTray({
    icon: join(app.getAppPath(), 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    window: () => window,
    connectors: () => connectors?.snapshot().connectors || [],
    translate: (source, values) => translateFor(store.data.language || 'zh-CN', source, values),
    quit: () => app.quit(),
  });
  tray.refresh();
  // A click on a notification brings the window forward and opens the chat it is about.
  desktopNotifier = new DesktopNotifier((notice) => {
    tray?.open();
    if (notice.target && window && !window.isDestroyed())
      window.webContents.send(EVENT_CHANNELS.onOpenChat, notice.target);
  });
  desktopNotices = new DesktopNotices({
    store,
    interactions: () => interactions.snapshot(),
    attentive: () =>
      Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused()),
    groupName: (id) => store.data.groups.find((group) => group.id === id)?.name,
    show: (notice) => desktopNotifier?.show(notice),
  });
  directWindow = new DirectWindow(join(__dirname, 'remote-direct-preload.cjs'));
  remote = new RemoteHub({
    store,
    dataDir,
    codec: secretCodec,
    version: app.getVersion(),
    call: remoteCall,
    streams: liveStreams,
    interactions: () => interactions.snapshot(),
    computer,
    vmStatus: () => vm.state.status,
    groups: () => groupChats?.snapshot(),
    speech: () => ({ input: speech.available('input'), output: speech.available('output') }),
    attachments,
    permissionMode: (scope) => hostApprovals.modeForScope(scope),
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    keepAwake,
    direct: directWindow,
    changed: () => {
      changed();
      tray?.refresh();
    },
  });
  remote.start();
  powerMonitor.on('resume', () => remote?.wake());
  harness.setGroupGateway(groupChats);
  groupChats.start();
  scheduler = new TaskScheduler(
    store,
    {
      ready: (target) => {
        if (updatePreparing) return false;
        // A work session's task waits for that session only; others wait for the Bots' main lanes.
        const lane = target.kind === 'bot' ? (target.sessionId ?? null) : null;
        const ids =
          target.kind === 'bot'
            ? [target.id]
            : store.data.groups
                .find((room) => room.id === target.id)
                ?.members.filter((member) => !member.leftAt)
                .map((member) => member.id) || [];
        return (
          ids.length > 0 &&
          ids.every(
            (id) =>
              store.data.bots.some((bot) => bot.id === id) &&
              store.modelFor(id).model &&
              !store.modelFor(id).issue &&
              !harness.isRunning(id, lane) &&
              !chatPins?.hasPending(id, lane),
          ) &&
          !(
            target.kind === 'group' &&
            store.data.groupDeliveries.some(
              (delivery) => delivery.groupId === target.id && groupPending(delivery.status),
            )
          )
        );
      },
      send: (target, prompt, trigger) => {
        if (target.kind === 'bot') chatPins!.schedule(target.id, prompt, trigger, target.sessionId);
        else groupChats!.schedule(target.id, prompt, trigger);
      },
    },
    () => {
      changed();
      // Folders follow the automations: added, removed, paused or pointed elsewhere.
      if (scheduler) automationWatchers?.sync(scheduler.watchedFolders());
    },
    Date.now,
    {
      checkScript: (code, state, signal) => checkAutomationScript(automationCode!, code, state, signal),
      approveFolder: (botId, runId, path, signal) =>
        interactions.permission(
          botId,
          runId,
          { operation: 'read_file', path, reason: '监视这个文件夹，有文件变化时触发自动化' },
          signal,
        ),
      webhookOrigin: () => automationWebhooks?.origin(),
      held: () => spending.pausedReason(),
    },
  );
  const automations = scheduler;
  automationCode = new CodeOrchestrator(__dirname);
  automationWatchers = new AutomationWatchers(
    (id, paths) => automations.folderChanged(id, paths),
    (id, error) => automations.triggerFailed(id, error),
  );
  automationWatchers.sync(automations.watchedFolders());
  automationWebhooks = new AutomationWebhooks({
    find: (id, token) => automations.webhook(id, token),
    fire: (id, signal) => automations.fire(id, signal),
  });
  void automationWebhooks.start().then(changed);
  harness.setTaskScheduler(scheduler);
  let pendingLaunch: UpdateLaunchContext | undefined;
  const updateBlocked = () => {
    if (previewDirty || previewWrites) return '请先保存预览中的修改，再更新应用。';
    if (updatePreparing) return '正在准备安装更新。';
    if (
      harness.busy ||
      groupChats?.busy ||
      store.data.peerExchanges.some((exchange) => peerPending(exchange.status)) ||
      greetings?.botIds.length ||
      chatPins?.anyPending(store.data.bots.map((bot) => bot.id)) ||
      store.data.groupDeliveries.some((delivery) => groupPending(delivery.status))
    )
      return '请先结束当前 Bot 任务，再重启更新。';
    if (
      interactions.snapshot().length ||
      Object.values(computer.state.desktops).some((desktop) => desktop.manualControl)
    )
      return '请先交还工作电脑并结束待处理操作。';
    if (vm.state.maintenance || ['preparing', 'starting', 'stopping'].includes(vm.state.status))
      return '工作电脑正在准备或维护，请稍后更新。';
  };
  appUpdates = new AppUpdates(
    process.platform === 'darwin'
      ? createMacUpdater(macAutomaticUpdates(process.resourcesPath))
      : createWindowsUpdater(process.execPath),
    app.getVersion(),
    UPDATE_REPOSITORY,
    ['win32', 'darwin'].includes(process.platform) && app.isPackaged,
    {
      blockedReason: updateBlocked,
      prepareInstall: async (version) => {
        const blocked = updateBlocked();
        if (blocked) throw new Error(blocked);
        assertUpdateDataOutsideApp(dataDir, dirname(process.execPath));
        assertUpdateDataOutsideApp(profileDir, dirname(process.execPath));
        updatePreparing = true;
        changed();
        cognition.beforeRun();
        const resumeComputer = Boolean(vm.state.pid);
        try {
          if (vm.storage.snapshot().settings.reclaimAfterUpdate) {
            try {
              await vm.reclaimStorage(version);
            } catch (error) {
              await vm.stop();
              console.warn('更新空间回收已延后：', (error as Error).message);
            }
          } else await vm.stop();
          pendingLaunch = {
            version: 1,
            executable: process.execPath,
            dataDir,
            projectDir,
            configDir,
            resumeComputer,
            targetVersion: version,
          };
          saveUpdateLaunchContext(profileDir, pendingLaunch);
          store.save();
        } catch {
          updatePreparing = false;
          changed();
          cognition.learning.schedule();
          throw new Error('无法安全关闭工作电脑，请先在电脑设置中关闭后再更新。');
        }
      },
      recoverInstall: async () => {
        updatePreparing = false;
        if (pendingLaunch) {
          const resume = pendingLaunch.resumeComputer;
          saveUpdateLaunchContext(profileDir, { ...pendingLaunch, resumeComputer: false });
          pendingLaunch = undefined;
          if (resume) await vm.start().catch(() => {});
        }
        changed();
        cognition.learning.schedule();
      },
    },
    changed,
  );
  cognition.start();
  // The model files are small and only ever downloaded; a slow start of the app is not worth them.
  setTimeout(() => void embedder?.start(), 30000).unref();
  startup.mark('memory');
  nativeTheme.themeSource = normalizeAppearance(store.data.appearance).theme;
  window = new BrowserWindow({
    width: 1420,
    height: 920,
    minWidth: 980,
    minHeight: 650,
    title: 'AelionBot',
    icon: join(app.getAppPath(), 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#ffffff',
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 18, y: 24 } }
      : // Transparent so the shell's background (and any modal backdrop) runs under the caption buttons.
        { titleBarOverlay: { color: '#00000000', symbolColor: '#555555', height: 38 } }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  const canDiscardPreview = () => {
    if (previewWrites) {
      dialog.showMessageBoxSync(window!, {
        type: 'info',
        message: '文件正在保存，请稍后再关闭',
        buttons: ['继续等待'],
      });
      return false;
    }
    if (!previewDirty) return true;
    const choice = dialog.showMessageBoxSync(window!, {
      type: 'question',
      message: '预览中有未保存的修改',
      detail: '放弃后将丢失未保存的内容。',
      buttons: ['继续编辑', '放弃修改并关闭'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice !== 1) return false;
    previewDirty = false;
    return true;
  };
  window.on('close', (event) => {
    // With connectors running, closing the window hides it; the tray brings it back or quits.
    if (!exiting && (connectors?.keepRunning || remote?.enabled)) {
      event.preventDefault();
      window?.hide();
      tray?.refresh();
      return;
    }
    if (!canDiscardPreview()) event.preventDefault();
  });
  // The cue windows of host Computer Use would otherwise keep the app open after its own window is gone.
  window.on('closed', () => hostDesktop?.release());
  window.webContents.on('will-prevent-unload', (event) => {
    if (canDiscardPreview()) event.preventDefault();
  });
  installComputerView(window);
  allowSystemAudio(window);
  webPreview = new WebPreviewBrowser(
    window,
    vm,
    artifacts,
    attachments,
    join(__dirname, 'preview-feedback-preload.cjs'),
    join(__dirname, 'web-preview-preload.cjs'),
  );
  window.on('unresponsive', () => diagnostics?.record('renderer.unresponsive', '页面未响应'));
  window.webContents.on('render-process-gone', (_event, details) =>
    diagnostics?.record('renderer.gone', `${details.reason}; exitCode=${details.exitCode}`),
  );
  window.webContents.on('did-fail-load', (_event, code, description) =>
    diagnostics?.record('renderer.load', `${code}: ${description}`),
  );
  window.webContents.on('console-message', (details) => {
    if (['warning', 'error'].includes(details.level) && details.frame === window?.webContents.mainFrame)
      diagnostics?.record('renderer.' + details.level, `${details.message}\nLine ${details.lineNumber}`);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window?.webContents.getURL()) event.preventDefault();
  });
  // Keep display zoom available even with the application menu disabled.
  const contents = window.webContents;
  let appearanceDimmed = false;
  const appearanceChrome = () => {
    if (!window || window.isDestroyed()) return;
    const dark = nativeTheme.shouldUseDarkColors;
    window.setBackgroundColor(dark ? '#202024' : '#ffffff');
    if (process.platform !== 'darwin' && !appearanceDimmed)
      window.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: dark ? '#eeeaf2' : '#555555',
        height: 38,
      });
  };
  const applyNativeAppearance = (value: AppearanceSettings) => {
    nativeTheme.themeSource = value.theme;
    contents.setZoomFactor(value.zoom / 100);
    appearanceChrome();
  };
  const saveAppearance = (value: unknown) => {
    const previous = store.data.appearance,
      next = normalizeAppearance(value);
    store.data.appearance = next;
    try {
      store.save();
    } catch (error) {
      store.data.appearance = previous;
      throw error;
    }
    applyNativeAppearance(next);
    changed();
  };
  contents.on('did-finish-load', () => applyNativeAppearance(normalizeAppearance(store.data.appearance)));
  nativeTheme.on('updated', appearanceChrome);
  window.once('closed', () => nativeTheme.removeListener('updated', appearanceChrome));
  applyNativeAppearance(normalizeAppearance(store.data.appearance));
  contents.on('before-input-event', (event, input) => {
    if (
      input.type !== 'keyDown' ||
      !(process.platform === 'darwin' ? input.meta : input.control) ||
      input.alt ||
      input.isComposing
    )
      return;
    const zoomIn = input.key === '+' || input.key === '=' || input.code === 'NumpadAdd';
    const zoomOut = input.key === '-' || input.key === '_' || input.code === 'NumpadSubtract';
    const reset = !input.shift && (input.key === '0' || input.code === 'Numpad0');
    if (!zoomIn && !zoomOut && !reset) return;
    event.preventDefault();
    const percent = reset ? 100 : Math.round(contents.getZoomFactor() * 100) + (zoomIn ? 10 : -10);
    saveAppearance({ ...normalizeAppearance(store.data.appearance), zoom: Math.max(50, Math.min(200, percent)) });
  });
  registerIpc({
    get layaFeature() {
      return layaFeature;
    },
    handle,
    get window() {
      return window;
    },
    dataDir,
    get store() {
      return store;
    },
    get vm() {
      return vm;
    },
    get computer() {
      return computer;
    },
    get harness() {
      return harness;
    },
    generalHarness,
    get model() {
      return model;
    },
    get providers() {
      return providers;
    },
    get spending() {
      return spending;
    },
    get speech() {
      return speech;
    },
    get artifacts() {
      return artifacts;
    },
    get attachments() {
      return attachments;
    },
    get integrations() {
      return integrations;
    },
    get interactions() {
      return interactions;
    },
    get host() {
      return host;
    },
    get commandPermissions() {
      return commandPermissions;
    },
    get hostApprovals() {
      return hostApprovals;
    },
    get hostDesktop() {
      return hostDesktop;
    },
    get browserBridge() {
      return browserBridge;
    },
    get teaching() {
      return teaching;
    },
    get userTerminals() {
      return userTerminals;
    },
    get cognition() {
      return cognition;
    },
    get memoryAdmin() {
      return memoryAdmin;
    },
    get knowledge() {
      return knowledge;
    },
    get vault() {
      return vault;
    },
    get designSystems() {
      return designSystems;
    },
    get designStore() {
      return designStore;
    },
    designerFiles,
    designFonts,
    get peerChats() {
      return peerChats;
    },
    get groupChats() {
      return groupChats;
    },
    get games() {
      return games;
    },
    get persona() {
      return persona;
    },
    get chatPins() {
      return chatPins;
    },
    get connectors() {
      return connectors;
    },
    get remote() {
      return remote;
    },
    get dataBackup() {
      return dataBackup;
    },
    get desktopNotices() {
      return desktopNotices;
    },
    get desktopNotifier() {
      return desktopNotifier;
    },
    get scheduler() {
      return scheduler;
    },
    get greetings() {
      return greetings;
    },
    get webPreview() {
      return webPreview;
    },
    get appUpdates() {
      return appUpdates;
    },
    get diagnostics() {
      return diagnostics;
    },
    get agentPreviews() {
      return agentPreviews;
    },
    get pinnedWidgets() {
      return pinnedWidgets;
    },
    get videoStudio() {
      return videoStudio;
    },
    get updatePreparing() {
      return updatePreparing;
    },
    get previewDirty() {
      return previewDirty;
    },
    set previewDirty(value) {
      previewDirty = value;
    },
    get previewWrites() {
      return previewWrites;
    },
    set previewWrites(value) {
      previewWrites = value;
    },
    get appearanceDimmed() {
      return appearanceDimmed;
    },
    set appearanceDimmed(value) {
      appearanceDimmed = value;
    },
    readState: () => stateSync.base(),
    changed,
    beforeModelChange,
    afterModelChange,
    saveAppearance,
    dismissWhatsNew: () => {
      if (!whatsNew) return;
      markReleaseNotesSeen(profileDir, whatsNew.version);
      whatsNew = undefined;
      changed();
    },
  });
  const shutdown = new Shutdown({
    stop: () => {
      vm.beginShutdown();
      if (timer) clearInterval(timer);
      for (const close of [
        () => appUpdates?.dispose(),
        () => scheduler?.dispose(),
        () => automationWatchers?.dispose(),
        () => automationWebhooks?.stop(),
        () => browserBridge?.stop(),
        () => automationCode?.dispose(),
        () => greetings?.dispose(),
        () => {
          for (const bot of store.data.bots) harness.cancel(bot.id);
        },
        () => providers.dispose(),
        () => games?.dispose(),
        () => persona?.close(),
        () => layaFeature?.dispose(),
        () => laya?.dispose(),
        () => model?.dispose(),
        () => harness.disposeTools(),
        () => videoInspector?.dispose(),
        () => unregisterVideoProtocol?.(),
        () => videoStudio?.dispose(),
        () => audioCodecs?.dispose(),
        () => webPreview?.close(),
        () => chatPins?.dispose(),
        () => remote?.stop(),
        () => directWindow?.dispose(),
        () => tray?.dispose(),
        () => desktopNotices?.dispose(),
        () => desktopNotifier?.dispose(),
        () => void knowledge?.close(),
        () => peerChats?.dispose(),
        () => groupChats?.dispose(),
        () => interactions.dispose(),
        () => teaching?.dispose(),
        () => hostDesktop?.dispose(),
        () => userTerminals.dispose(),
        () => host.dispose(),
      ])
        try {
          close();
        } catch (error) {
          diagnostics?.record('app.shutdown-error', error);
        }
    },
    closeWork: () => [
      harness.closeProcesses(),
      cognition.close(),
      Promise.resolve(embedder?.close()),
      integrations.close(),
      connectors?.dispose() ?? Promise.resolve(),
    ],
    closeVm: () => vm.shutdownForExit(),
    closeState: () => {
      powershellParser.dispose();
      vm.dispose();
      store.close();
    },
    report: (error) => diagnostics?.record('app.shutdown-error', error),
    exit: () => {
      diagnostics?.dispose();
      app.exit(0);
    },
  });
  app.on('before-quit', (event) => {
    event.preventDefault();
    if (exiting || !canDiscardPreview()) return;
    exiting = true;
    // Installing an update: the installer is already waiting for this process and ends it if it lingers.
    void shutdown.run(updatePreparing ? 2000 : undefined);
  });
  app.on('window-all-closed', () => app.quit());
  // macOS: the Dock icon brings back a window hidden while connectors keep running.
  app.on('activate', () => tray?.open());
  vm.on('state', changed);
  const dev = process.env.AELION_DEV_URL;
  if (dev && new URL(dev).hostname !== '127.0.0.1') throw new Error('开发服务器必须在本机');
  // The window shows with its first frame, or after REVEAL_MS whatever the page is doing: waiting for the page to
  // finish loading left a busy launch with no window for minutes. A failed load is retried, not fatal.
  const page = window;
  let revealed = false;
  const reveal = () => {
    if (revealed || page.isDestroyed()) return;
    revealed = true;
    page.show();
    startup.mark('shown');
  };
  page.once('ready-to-show', reveal);
  const revealTimer = setTimeout(reveal, REVEAL_MS);
  const load = () => (dev ? page.loadURL(dev) : page.loadFile(join(__dirname, '../dist/index.html')));
  for (let attempt = 1; attempt <= 2 && !page.isDestroyed(); attempt++)
    try {
      await load();
      startup.mark('loaded');
      break;
    } catch (error) {
      diagnostics?.record('app.load-error', error);
    }
  clearTimeout(revealTimer);
  reveal();
  if (restored && !page.isDestroyed()) {
    const say = (source: string, values?: Record<string, string | number>) =>
      translateFor(store.data.language || 'zh-CN', source, values);
    if (!restored.ok) diagnostics?.record('app.restore-error', restored.error || '');
    void dialog.showMessageBox(page, {
      type: restored.ok ? 'info' : 'error',
      message: restored.ok ? say('已从备份恢复') : say('恢复没有完成，原来的数据还在'),
      detail: restored.ok ? say('恢复前的数据保留了一份，在「设置 → 数据」里可以查看或删除。') : restored.error || '',
      buttons: [say('好')],
    });
  }
  diagnostics?.record('app.startup', startup.report());
  appUpdates.startAutomaticChecks();
  void greetings.greetEmpty();
  for (const provider of providers.list()) void providers.prewarm(provider.id);
  await vm.refresh();
  if (exiting) return;
  if (launchContext?.resumeComputer && resolve(launchContext.dataDir).toLowerCase() === dataDir.toLowerCase()) {
    saveUpdateLaunchContext(profileDir, { ...launchContext, resumeComputer: false });
    await vm.start().catch(() => {});
  }
  if (exiting) return;
  scheduler.start();
  timer = setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      await vm.refresh();
    } finally {
      polling = false;
    }
  }, 6000);
}
