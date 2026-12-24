// The IPC contract between the preload bridge and the main process. Every channel string lives here so the
// renderer-facing API (AelionAPI) and the main-process handlers are checked against the same table.
import type { AelionAPI } from './types/core';
import type { AttachmentScope, DroppedAttachment } from './types/attachment-types';
import type { GameAPI } from './types/game-types';

export const INVOKE_CHANNELS = {
  // Design
  designSystem: 'design:system',
  createDesignSession: 'design:create',
  updateDesignSession: 'design:update',
  sendDesignMessage: 'design:send',
  acceptDesignSession: 'design:accept',
  listDesignWorkspace: 'design:workspace',
  designThumbnail: 'design:thumbnail',
  importDesignSystem: 'design:import-system',
  listDesignFonts: 'design:fonts-list',
  listLibraryFonts: 'design:library-fonts',
  searchLibraryFonts: 'design:library-fonts-search',
  downloadLibraryFont: 'design:library-fonts-download',
  importLibraryFonts: 'design:library-fonts-import',
  removeLibraryFont: 'design:library-fonts-remove',
  previewLibraryFont: 'design:library-fonts-preview',
  acquireDesignFont: 'design:fonts-acquire',
  importDesignFonts: 'design:fonts-import',
  applyDesignFont: 'design:fonts-apply',
  checkDesignFonts: 'design:fonts-check',
  exportDesignFile: 'design:export-file',
  exportDesignProject: 'design:export-project',
  // Video Studio
  videoProjectsList: 'video:projects-list',
  videoProjectGet: 'video:project-get',
  videoProjectCreate: 'video:project-create',
  videoProjectDelete: 'video:project-delete',
  videoAssetImport: 'video:asset-import',
  videoProjectEdit: 'video:project-edit',
  videoProjectExport: 'video:project-export',
  videoExportStatus: 'video:export-status',
  videoExportCancel: 'video:export-cancel',
  videoMediaAnalyze: 'video:media-analyze',
  videoQuickEdit: 'video:quick-edit',
  videoProjectFrame: 'video:project-frame',
  videoMediaPoster: 'video:media-poster',
  videoProjectRevision: 'video:project-revision',
  videoEngineState: 'video:engine-state',
  videoAssetFilmstrip: 'video:asset-filmstrip',
  videoAssetWaveform: 'video:asset-waveform',
  videoPickMedia: 'video:pick-media',
  videoChooseExportPath: 'video:choose-export-path',
  // Preview
  focusPreviewFeedback: 'preview:focus-feedback',
  patchPreviewHtml: 'preview:html-edits',
  updatePreviewFeedbackOverlay: 'preview-feedback:overlay',
  sendPreviewFeedback: 'preview:feedback',
  acknowledgePreview: 'preview:acknowledge',
  // Pinned widgets
  pinWidget: 'widgets:pin',
  updatePinnedWidget: 'widgets:update',
  unpinWidget: 'widgets:unpin',
  // Web preview
  captureWebPreviewMenu: 'web-preview:menu-capture',
  freezeWebPreview: 'web-preview:freeze',
  previewEditorCommand: 'web-preview:editor',
  openWebPreview: 'web-preview:open',
  layoutWebPreview: 'web-preview:layout',
  webPreviewAction: 'web-preview:action',
  closeWebPreview: 'web-preview:close',
  webPreviewAppearance: 'web-preview:appearance',
  layoutWebPreviewMirror: 'web-preview:mirror',
  // Chat
  send: 'chat:send',
  resumeChat: 'chat:resume',
  pinChat: 'chat:pin',
  markMessage: 'chat:mark',
  cancel: 'chat:cancel',
  retractChat: 'chat:retract',
  regenerateChat: 'chat:regenerate',
  readToolResult: 'chat:tool-result',
  readMessages: 'chat:messages',
  // Across conversations
  searchConversations: 'conversations:search',
  exportConversation: 'conversations:export',
  compactContext: 'context:compact',
  setBackgroundLearning: 'cognition:learning',
  // Long-term memory
  memoryOverview: 'memory:overview',
  memoryList: 'memory:list',
  memoryDetail: 'memory:detail',
  memoryUpdate: 'memory:update',
  memoryForget: 'memory:forget',
  memoryConfirm: 'memory:confirm',
  memoryReject: 'memory:reject',
  memoryTimeline: 'memory:timeline',
  memoryUndoJob: 'memory:undo-job',
  memorySetBotOptions: 'memory:bot-options-set',
  memoryBotOptions: 'memory:bot-options',

  setMemoryModel: 'memory:model',
  memorySetEmbedding: 'memory:embedding',
  memoryPastEstimate: 'memory:past-estimate',
  memoryReadPast: 'memory:read-past',
  memoryExport: 'memory:export',
  memoryImport: 'memory:import',
  // Knowledge bases
  saveKnowledgeBase: 'knowledge:save',
  removeKnowledgeBase: 'knowledge:remove',
  reindexKnowledgeBase: 'knowledge:reindex',
  pickKnowledgeSources: 'knowledge:pick',
  knowledgeIssues: 'knowledge:issues',
  // Vault
  vaultOverview: 'vault:overview',
  vaultSave: 'vault:save',
  vaultDelete: 'vault:delete',
  vaultReveal: 'vault:reveal',
  vaultAudit: 'vault:audit',
  vaultImportSshKey: 'vault:import-ssh-key',
  // Groups
  pinGroup: 'groups:pin',
  createGroup: 'groups:create',
  updateGroup: 'groups:update',
  deleteGroup: 'groups:delete',
  readGroup: 'groups:read',
  sendGroup: 'groups:send',
  markGroupRead: 'groups:read-mark',
  stopGroup: 'groups:stop',
  continueGroup: 'groups:continue',
  // Peers
  readPrivateChat: 'peers:read',
  cancelPeerExchange: 'peers:cancel',
  // Bots
  createBot: 'bot:create',
  deleteBot: 'bot:delete',
  createWorkSession: 'sessions:create',
  updateWorkSession: 'sessions:update',
  deleteWorkSession: 'sessions:delete',
  forkWorkSession: 'sessions:fork',
  updateBot: 'bot:update',
  personaProfile: 'persona:profile',
  updatePersona: 'persona:update',
  // Models and providers
  saveModel: 'model:save',
  testModel: 'model:test',
  saveProvider: 'providers:save',
  refreshProviderModels: 'providers:models',
  updateProviderModel: 'providers:model',
  removeProvider: 'providers:remove',
  setApprovalModel: 'models:approval',
  setDefaultModel: 'models:default',
  setBotModel: 'models:bot',
  imageProtocols: 'image:protocols',
  testImageModel: 'image:test',
  testVideoModel: 'model:test-video',
  cancelVideoTest: 'model:cancel-video-test',
  setMediaDefault: 'model:media-default',
  setSpeech: 'speech:settings',
  transcribeSpeech: 'speech:transcribe',
  synthesizeSpeech: 'speech:synthesize',
  queryUsage: 'usage:query',
  // Spending and budgets
  saveSpending: 'spending:save',
  setModelPrice: 'spending:price',
  listModelPrices: 'spending:prices',
  refreshModelPrices: 'spending:refresh-prices',
  // Attachments
  pickAttachments: 'attachments:pick',
  prepareAttachmentPaste: 'attachments:paste-prepare',
  applyAttachmentDrop: 'attachments:drop-apply',
  pasteAttachments: 'attachments:paste',
  importAttachments: 'attachments:import',
  previewAttachment: 'attachments:preview',
  saveAttachment: 'attachments:save',
  readEditableAttachment: 'attachments:edit-read',
  // Files
  listFiles: 'files:list',
  previewFile: 'files:preview',
  previewFileState: 'files:preview-state',
  setPreviewDirty: 'files:edit-dirty',
  readEditableFile: 'files:edit-read',
  saveEditableFile: 'files:edit-save',
  exportEditedText: 'files:edit-export',
  listWorkspaceDirectory: 'files:directory',
  openPreviewFile: 'files:open-with',
  openFile: 'files:open',
  exportFile: 'files:export',
  // Work computer
  vmAction: 'vm:action',
  saveVmStorageSettings: 'vm:storage-save',
  reclaimVmStorage: 'vm:storage-reclaim',
  vmTerminal: 'vm:terminal',
  // Floating terminal
  openTerminal: 'terminal:open',
  writeTerminal: 'terminal:write',
  resizeTerminal: 'terminal:resize',
  closeTerminal: 'terminal:close',
  screenshot: 'computer:screenshot',
  ensureComputerDesktop: 'computer:ensure',
  setComputerControl: 'computer:control',
  setComputerFullscreen: 'computer:fullscreen',
  openComputerApp: 'computer:open-app',
  // App, settings and updates
  readState: 'app:state',
  openData: 'app:open-data',
  openExternalUrl: 'app:open-external-url',
  saveAppearanceSettings: 'appearance:save',
  saveUserProfile: 'profile:save',
  saveDesktopNotify: 'notifications:save',
  testDesktopNotify: 'notifications:test',
  saveRuntimeSettings: 'runtime:save',
  setWindowDimmed: 'window:dimmed',
  prepareDiagnostics: 'diagnostics:prepare',
  exportDiagnostics: 'diagnostics:export',
  openDiagnosticIssue: 'diagnostics:issue',
  updateState: 'updates:state',
  checkForUpdates: 'updates:check',
  downloadUpdate: 'updates:download',
  cancelUpdateDownload: 'updates:cancel',
  installUpdate: 'updates:install',
  openUpdateRelease: 'updates:open-release',
  dismissWhatsNew: 'updates:dismiss-whats-new',
  // Integrations, skills and MCP
  refreshIntegrations: 'integrations:refresh',
  addIntegrationSource: 'integrations:add-source',
  importMcpSnippet: 'integrations:import-mcp',
  openIntegrationPath: 'integrations:open-path',
  manageSkill: 'skills:manage',
  setSkillEnabled: 'skills:enabled',
  readSkill: 'skills:read',
  setMcpEnabled: 'mcp:enabled',
  testMcp: 'mcp:test',
  addAppConnector: 'mcp:add-app',
  signInMcp: 'mcp:sign-in',
  cancelMcpSignIn: 'mcp:sign-in-cancel',
  signOutMcp: 'mcp:sign-out',
  removeMcpServer: 'mcp:remove',
  // Connectors
  addConnector: 'connectors:add',
  startConnectorSetup: 'connectors:setup-start',
  answerConnectorSetup: 'connectors:setup-answer',
  cancelConnectorSetup: 'connectors:setup-cancel',
  updateConnector: 'connectors:update',
  removeConnector: 'connectors:remove',
  reconnectConnector: 'connectors:reconnect',
  decideConnectorPairing: 'connectors:pairing',
  setConnectorsKeepRunning: 'connectors:keep-running',
  // Phone access
  saveRemoteSettings: 'remote:settings',
  startRemotePairing: 'remote:pairing-start',
  cancelRemotePairing: 'remote:pairing-cancel',
  decideRemotePairing: 'remote:pairing-decide',
  removeRemoteDevice: 'remote:device-remove',
  // Data backup and Bot files
  backupOverview: 'backup:overview',
  exportBackup: 'backup:export',
  backupProgress: 'backup:progress',
  cancelBackup: 'backup:cancel',
  pickBackup: 'backup:pick',
  restoreBackup: 'backup:restore',
  removeBackupCopy: 'backup:copy-remove',
  openBackupCopy: 'backup:copy-open',
  exportBot: 'bot:export',
  pickBotFile: 'bot:file-pick',
  importBot: 'bot:import',
  // Experimental local decision model
  installLaya: 'laya:install',
  selectLaya: 'laya:select',
  setLayaEnabled: 'laya:enabled',
  cancelLayaInstall: 'laya:cancel',
  // Scheduled tasks and work items
  createScheduledTask: 'tasks:create',
  updateScheduledTask: 'tasks:update',
  deleteScheduledTask: 'tasks:delete',
  runScheduledTask: 'tasks:run',
  workAction: 'work:action',
  stopLiveWork: 'work:stop-live',
  // Permissions and workspaces
  setHostPermissionMode: 'permissions:mode',
  setCommandPermissionEnabled: 'permissions:command-enabled',
  removeCommandPermission: 'permissions:command-remove',
  setHostComputerEnabled: 'host-computer:enabled',
  checkHostComputerPermissions: 'host-computer:permissions',
  // The user's own browser, through the extension
  setBrowserControlEnabled: 'browser:enabled',
  decideBrowserPairing: 'browser:pairing-decide',
  removeBrowser: 'browser:remove',
  // Teach by showing
  teachingListWindows: 'teaching:windows',
  teachingStart: 'teaching:start',
  teachingStatus: 'teaching:status',
  teachingVmWindow: 'teaching:vm-window',
  teachingFinish: 'teaching:finish',
  teachingCancel: 'teaching:cancel',
  teachingSend: 'teaching:send',
  respondInteraction: 'interaction:respond',
  searchMentionFiles: 'workspace:mention-files',
  pickConversationWorkspace: 'workspace:pick',
  chooseFolder: 'workspace:choose',
  resetConversationWorkspace: 'workspace:reset',
  saveHostWorkspace: 'host:workspace-save',
  pickHostWorkspace: 'host:workspace-pick',
} as const satisfies Partial<Record<keyof AelionAPI, string>>;

export const GAME_CHANNELS = {
  inspect: 'games:inspect',
  create: 'games:create',
  read: 'games:read',
  act: 'games:act',
  control: 'games:control',
} as const satisfies Record<keyof GameAPI, string>;

export const EVENT_CHANNELS = {
  onEvent: 'app:event',
  onOpenChat: 'app:open-chat',
  onTerminalEvent: 'terminal:event',
  onPreviewSave: 'web-preview:save',
  onPreviewEditor: 'web-preview:editor-event',
  onPreviewFeedbackInput: 'preview-feedback:input',
  onWebPreview: 'web-preview:event',
  onWebPreviewEscape: 'web-preview:escape',
  onWebPreviewFind: 'web-preview:find',
} as const satisfies Partial<Record<keyof AelionAPI, string>>;

// Calls the preload makes on the renderer's behalf; they are not part of AelionAPI.
interface InternalAPI {
  // prepareAttachmentDrop resolves File objects to host paths in the preload, then sends only the paths.
  prepareAttachmentDropPaths(input: { scope: AttachmentScope; paths: string[] }): Promise<DroppedAttachment[]>;
}

export const INTERNAL_CHANNELS = {
  prepareAttachmentDropPaths: 'attachments:drop-prepare',
} as const satisfies Record<keyof InternalAPI, string>;

type InvokeMethod = keyof typeof INVOKE_CHANNELS;
type GameMethod = keyof typeof GAME_CHANNELS;

// Everything the main process answers with ipcMain.handle, keyed by API method name. Game methods are
// namespaced as `games.<method>` because they live on AelionAPI['games'].
type IpcContract = { [M in InvokeMethod]: AelionAPI[M] } & { [M in GameMethod as `games.${M}`]: GameAPI[M] } & {
  [M in keyof InternalAPI]: InternalAPI[M];
};
export type IpcMethod = keyof IpcContract;
export type IpcHandler<M extends IpcMethod> = (
  ...args: Parameters<IpcContract[M]>
) => ReturnType<IpcContract[M]> | Awaited<ReturnType<IpcContract[M]>>;

export const IPC_CHANNELS: Readonly<Record<IpcMethod, string>> = {
  ...INVOKE_CHANNELS,
  ...(Object.fromEntries(Object.entries(GAME_CHANNELS).map(([method, channel]) => ['games.' + method, channel])) as {
    [M in GameMethod as `games.${M}`]: (typeof GAME_CHANNELS)[M];
  }),
  ...INTERNAL_CHANNELS,
};
