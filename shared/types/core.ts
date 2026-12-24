import type { MediaDefaults } from './media-types';
import type { AppEvent, StateBase } from '../state-sync';
import type { MessageReply } from '../chat/message-replies';
import type { ModelParameters, NativeAssistant } from './model-types';
import type { HostPermissionMode, HostApprovalView, HostComputerView } from './permission-types';
import type {
  ConnectorCreateInput,
  ConnectorSetupInput,
  ConnectorUpdateInput,
  ConnectorsView,
  MessageConnectorSource,
  WorkSessionConnector,
} from './connector-types';
import type { WorkItem, WorkAction } from './work-types';
import type { RuntimeSettings, TaskPlan, UsageRecord } from './runtime-types';
import type {
  Attachment,
  AttachmentScope,
  AttachmentUpload,
  DroppedAttachment,
  PreparedAttachmentDrop,
} from './attachment-types';
import type { BotMention, PeerChatPage, PeerNotice, PeerRunOrigin, PeerView } from './peer-types';
import type { GroupLink, GroupPage, GroupRunOrigin, GroupSummary, GroupsView } from './group-types';
import type { MessagePin, PinEvent, PinInput } from '../chat/reactions';
import type { UpdateState } from './update-types';
import type { GameAPI } from './game-types';
import type { MentionFileSearch } from '../chat/file-mentions';
import type { DiagnosticPreview } from './diagnostic-types';
import type { ScheduledTask, ScheduledTaskInput, ScheduledTaskUpdate, ScheduledTrigger } from './scheduled-types';
import type { ToolExecution } from './execution-types';
import type { VaultInputInteraction, VaultUseInteraction } from './vault-types';
export type { BotMention } from './peer-types';
export interface ModelSelection {
  providerId: string;
  model: string;
  contextTokens: number;
  reasoningEffort?: string;
  supportsImages?: boolean;
}
export interface ProviderModel {
  id: string;
  /** Output modality declared by a native model catalog; absent for hand-entered IDs. */
  catalogOutput?: 'image' | 'video';
  contextTokens?: number;
  reasoningEffort?: string;
  thinkingBudget?: number;
  supportsImages?: boolean;
  imageOutput?: boolean;
  imageAspect?: import('./image-types').ImageAspect;
  imageQuality?: import('./image-types').ImageQuality;
}
export interface ModelProvider extends ModelParameters {
  id: string;
  name: string;
  baseUrl: string;
  /** Automatically detected from the Base URL. */
  opencode?: boolean;
  hasKey: boolean;
  models: ProviderModel[];
  modelsUpdatedAt?: string;
  modelsCheckedAt?: string;
  modelsError?: string;
}
export interface ProviderInput extends ModelParameters {
  id?: string;
  name: string;
  baseUrl: string;
  apiKey?: string | null;
}
/**
 * A work session: another chat with the same Bot for one piece of work or one project, with its own history,
 * context, working folder, plans and permission mode. Long-term memory stays the Bot's, shared by all its chats.
 */
export interface WorkSession {
  id: string;
  botId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** Hidden in the conversation list; its records are kept and it can be restored. */
  archivedAt?: string;
  /** The connector chat it serves; its permission mode follows the connector. */
  connector?: WorkSessionConnector;
}
export interface Bot {
  /** Retired; kept on disk from older versions and not read. Every Bot runs the same engine. */
  type?: import('./designer-types').BotType;
  contextResetAt?: string;
  id: string;
  name: string;
  /** SOUL.md: free-form Markdown defining the Bot's voice, values and boundaries. */
  soul: string;
  color: string;
  avatarStyle?: import('../chat/bot-colors').BotAvatarStyle;
  createdAt: string;
  memories: string[];
  model?: ModelSelection;
  /** Legacy on-disk fields, folded into workspace media settings when opening an older store. */
  imageModel?: ModelSelection;
  voice?: string;
  reasoningEffort?: string;
}
export interface BotUpdateInput {
  id: string;
  name: string;
  soul: string;
  model?: ModelSelection | null;
  reasoningEffort?: string | null;
  color?: string;
  avatarStyle?: import('../chat/bot-colors').BotAvatarStyle | null;
}
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface ScreenReference {
  id: string;
  width: number;
  height: number;
  attachmentId?: string;
}
export interface WireMessage {
  native?: NativeAssistant;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  images?: ScreenReference[];
  groupMessageId?: string;
}
export interface StreamingReply {
  id: string;
  botId: string;
  runId?: string;
  /** The work session it belongs to; absent in the Bot's main chat. */
  sessionId?: string;
  content: string;
  time: string;
  /** When the first non-empty content delta arrived, for the live TPS estimate. */
  firstTokenAt?: string;
  /** When the latest content delta arrived. */
  lastTokenAt?: string;
  main: boolean;
  groupId?: string;
  peerThreadId?: string;
  purpose?: 'reply' | 'progress' | 'greeting';
  mentions?: BotMention[];
  reasoning?: MessageReasoning;
}
/** Readable model reasoning shown beside a reply; it never re-enters model context. */
export interface MessageReasoning {
  text: string;
  startedAt?: string;
  durationMs?: number;
}
export interface Artifact {
  id: string;
  botId: string;
  runId: string;
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
  kind?: 'file' | 'web';
  url?: string;
  urlLocation?: 'host' | 'vm';
}
export interface ArtifactPreview {
  kind: 'text' | 'markdown' | 'html' | 'image' | 'video' | 'video-project' | 'audio' | 'pdf' | 'web' | 'unsupported';
  web?: import('../preview/web-preview').WebPreviewSource;
  content?: string;
  dataUrl?: string;
  truncated?: boolean;
  videoProjectId?: string;
  durationSec?: number;
  width?: number;
  height?: number;
  posterDataUrl?: string;
}
export interface ChatMessage {
  designSessionId?: string;
  /** The design task the canvas showed when this was sent; see HarnessRunOptions.openDesignSessionId. */
  openDesignSessionId?: string;
  /** The work session it belongs to; absent in the Bot's main chat. */
  sessionId?: string;
  /** Sent from a connector chat rather than from this app. */
  connector?: MessageConnectorSource;
  previewPrompt?: string;
  /** The pins a preview comment sent; the Bot's reply refers to them as #n. */
  previewMarks?: import('../preview/preview-annotations').PreviewMarkRef[];
  operationDenial?: import('../chat/operation-denial').OperationDenial;
  questionAnswer?: import('../chat/question-answers').QuestionAnswerData;
  reply?: MessageReply;
  workspaceDir?: string | null;
  executionId?: string;
  executionTarget?: string;
  executionResolved?: boolean;
  scheduled?: ScheduledTrigger;
  attachments?: Attachment[];
  inputState?: 'queued' | 'handled' | 'cancelled' | 'interrupted';
  pins?: MessagePin[];
  reaction?: PinEvent;
  /** The user marked it to find again on the conversation rail; the Bot is not told. */
  marked?: boolean;
  /** Sensitive user-provided values in this message were scrubbed into Vault. */
  vaultScrubbed?: boolean;
  id: string;
  botId: string;
  role: 'user' | 'assistant' | 'tool' | 'event';
  content: string;
  time: string;
  status?: 'running' | 'done' | 'failed' | 'cancelled';
  tool?: string;
  runId?: string;
  screenshotId?: string;
  activity?: { label: string; detail?: string };
  /** What a successful file edit changed; display only, never sent to the model. */
  diff?: import('../chat/tool-diff').ToolDiff;
  /**
   * Set on the interface's copy of a finished step: its result, changed lines and long reasoning stayed in the main
   * process (listedMessage in shared/state-sync.ts) until someone opens it (useFullMessages).
   */
  heldBack?: true;
  presentation?: 'progress' | 'answer' | 'error';
  mentions?: BotMention[];
  reasoning?: MessageReasoning;
  peer?: PeerNotice;
  groupLink?: GroupLink;
  groupTaskSource?: { groupId: string; name: string; messageId?: string; continuation?: boolean };
  audience?: 'user';
  peerSummaryFor?: string;
  peerContextPublished?: boolean;
  taskSource?: { botId: string; name: string; exchangeId: string; continuation?: boolean };
}
export interface RunRecord {
  engine?: import('./designer-types').BotType;
  engineVersion?: string;
  designSessionId?: string;
  /** The work session it ran in; absent in the Bot's main chat. */
  sessionId?: string;
  contextOverview?: import('../chat/context-overview').ContextOverview;
  /** Structured blocks the Bot put in this answer, in creation order. */
  blocks?: import('../chat/message-blocks').MessageBlock[];
  modelRequest?: import('./model-request-status').ModelRequestStatus;
  resumedFromRunId?: string;
  contextIssue?: import('../chat/context-issue').ContextIssue;
  lastProgressAt?: string;
  lastProgressDigest?: string;
  workItemId?: string;
  workspaceDir?: string;
  plan?: TaskPlan;
  executions?: ToolExecution[];
  attachments?: Attachment[];
  /** Audio among the attachments that text_to_speech made to be heard: IM chats get it as voice messages. */
  voiceAttachmentIds?: string[];
  inputUpdated?: boolean;
  /** The user took back the input this run worked on to edit it; its messages are gone from the chat. */
  retracted?: boolean;
  supersedesRunId?: string;
  progressSteps?: number;
  groupReplyMessageId?: string;
  id: string;
  botId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  startedAt: string;
  endedAt?: string;
  error?: string;
  modelCalls: number;
  toolCalls: number;
  peerOrigin?: PeerRunOrigin;
  groupOrigin?: GroupRunOrigin;
  groupTask?: boolean;
  groupUpdated?: boolean;
  /** Long-term memories this run was reminded of, and those learned from its conversation afterwards. */
  memory?: {
    recalled?: import('./memory-types').MemoryRef[];
    learned?: import('./memory-types').MemoryRef[];
  };
}
export interface ModelConfig extends ModelParameters {
  imageResolution?: string;
  supportsImages?: boolean;
  opencode?: boolean;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  contextTokens: number;
  providerId?: string;
  providerName?: string;
  issue?: string;
  hostedImageSize?: string;
  hostedImageQuality?: string;
}
export interface SkillSource {
  label: string;
  path: string;
  scope: 'user' | 'project' | 'private' | 'builtin';
  readonly: boolean;
}
export interface Skill {
  enabled?: boolean;
  hash?: string;
  archived?: boolean;
  pinned?: boolean;
  readCount?: number;
  lastReadAt?: string;
  id: string;
  name: string;
  description: string;
  body: string;
  botId?: string;
  source?: SkillSource;
  compatibility?: string;
  availableFiles?: string[];
  vmPath?: string;
}
export interface IntegrationSource {
  id: string;
  label: string;
  path: string;
  kind: 'skills' | 'mcp';
  scope: 'user' | 'project' | 'private' | 'builtin';
  exists: boolean;
  count: number;
  issue?: string;
}
export interface AppConnectorInput {
  /** An ID from APP_CONNECTORS. */
  app: string;
  /** For token apps. */
  token?: string;
  /** For Google: the person's own OAuth client, kept for every Google app. */
  clientId?: string;
  clientSecret?: string;
}
export interface McpServerView {
  id: string;
  name: string;
  source: SkillSource;
  transport: 'stdio' | 'http' | 'sse' | 'unsupported';
  endpoint: string;
  enabled: boolean;
  status: 'disabled' | 'available' | 'connecting' | 'connected' | 'error' | 'needs-config';
  issue?: string;
  toolCount?: number;
  /** For remote servers the person can sign in to. */
  login?: 'signed-in' | 'signed-out' | 'signing-in';
  /** The app connector at this address (see shared/app-connectors). */
  app?: string;
}
export interface IntegrationsView {
  sharedSkillDir: string;
  privateSkillDir: string;
  mcpFile: string;
  projectDir: string;
  sources: IntegrationSource[];
  servers: McpServerView[];
  scannedAt: string;
  /** Providers whose own OAuth client the person has saved, such as Google. */
  ownClients: string[];
}
export const WORKSTATION_VERSION = '6';
export interface InstallationProgress {
  stage: string;
  phase: string;
  percent?: number;
  source?: string;
  package?: string;
  updatedAt: number;
  error?: string;
}
export interface VmState {
  operationPending?: boolean;
  storage?: import('../preview/vm-storage').VmStorageState;
  status: 'unprepared' | 'preparing' | 'stopped' | 'starting' | 'ready' | 'stopping' | 'error';
  detail: string;
  progress?: number;
  installation?: InstallationProgress;
  pid?: number;
  sshPort?: number;
  imageVersion: string;
  desktopReady?: boolean;
  appsReady?: boolean;
  maintenance?: boolean;
  needsReboot?: boolean;
  lastError?: string;
  diskBytes?: number;
  vncUrl?: string;
}
export interface ComputerDesktopState {
  botId: string;
  status: 'idle' | 'starting' | 'ready' | 'error';
  ownerBotId?: string;
  manualControl: boolean;
  vncUrl?: string;
  error?: string;
}
export interface ComputerState {
  desktops: Record<string, ComputerDesktopState>;
}
export interface CommandPattern {
  kind: 'prefix' | 'exact';
  pattern: string;
}
export interface CommandPermissionRule extends CommandPattern {
  id: string;
  cwd: string;
  enabled: boolean;
  createdAt: string;
}
export interface HostWorkspaceSettings {
  workspaceDir: string;
  defaultWorkspaceDir: string;
}
export interface HostPermissionDetails {
  permissionScope?: 'host' | 'remote';
  /** computer_use: a task's first step on the user's own desktop; browser: a task's first step on a website. */
  operation: 'command' | 'read_file' | 'write_file' | 'delete_file' | 'mcp' | 'computer_use' | 'browser';
  reason: string;
  command?: string;
  cwd?: string;
  path?: string;
  content?: string;
  overwrite?: boolean;
  server?: string;
  tool?: string;
  /** The website a browser step is on, such as example.com, and the page it starts from. */
  site?: string;
  url?: string;
  arguments?: Record<string, unknown>;
  commandPattern?: CommandPattern;
  readOnly?: boolean;
  stdin?: string;
}
export interface UserQuestion {
  id: string;
  title: string;
  options?: string[];
}
export type InteractionRequest = { id: string; botId: string; runId: string; createdAt: string } & (
  | { kind: 'host_permission'; details: HostPermissionDetails; approval?: HostApprovalView }
  | { kind: 'vm_takeover'; reason: string; phase: 'waiting' | 'controlling' }
  | { kind: 'user_input'; questions: UserQuestion[]; phase: 'waiting' }
  | Omit<VaultInputInteraction, 'id' | 'botId' | 'runId' | 'createdAt'>
  | Omit<VaultUseInteraction, 'id' | 'botId' | 'runId' | 'createdAt'>
);
export type InteractionAction =
  'allow' | 'allow-always' | 'allow-run' | 'deny' | 'takeover' | 'resume' | 'cancel' | 'answer' | 'submit';
interface CognitionView {
  learning: { enabled: boolean; runningBotId?: string; working?: boolean; queued: number };
  bots: Array<{
    botId: string;
    memoryRevision: number;
    context?: {
      estimatedTokens: number;
      inputBudget: number;
      toolTokens: number;
      imageTokens: number;
      epoch: number;
      compactions: number;
      prunedOutputs: number;
      lastIssue?: string;
    };
    lastLearning?: { kind: string; action: string; time: string };
  }>;
}
export interface Snapshot {
  designer?: import('./designer-types').DesignerSnapshot;
  previewRequests?: import('../preview/agent-preview-types').AgentPreviewRequest[];
  previewHistory?: import('../preview/agent-preview-types').PreviewHistoryEntry[];
  pinnedWidgets?: import('./widget-types').PinnedWidget[];
  appearance?: import('../preview/appearance').AppearanceSettings;
  userProfile?: import('../chat/user-profile').UserProfile;
  hostPermissionModes?: Record<string, HostPermissionMode>;
  hostComputer?: HostComputerView;
  /** The user's own browser, through the extension. */
  browser?: import('./browser-types').BrowserControlView;
  platform?: string;
  workItems?: WorkItem[];
  conversationWorkspaces?: Record<string, string>;
  runtime?: RuntimeSettings;
  modelUsage?: UsageRecord[];
  /** Prices, the budgets and how much of them the month and the day have used. */
  spending?: import('../model-pricing').SpendingView;
  updates?: UpdateState;
  /** Release notes to show once after updating: those after `from` up to `version`, or only `version`'s. */
  whatsNew?: { from?: string; version: string };
  scheduledTasks?: ScheduledTask[];
  /** The local origin automation webhooks are called on, while the app listens. */
  automationWebhook?: string;
  workSessions?: WorkSession[];
  bots: Bot[];
  messages: ChatMessage[];
  runs: RunRecord[];
  model: ModelConfig;
  providers?: ModelProvider[];
  mediaDefaults?: MediaDefaults;
  defaultModel?: ModelSelection;
  approvalModel?: ModelSelection;
  speech?: import('./speech-types').SpeechSettings;
  botModels?: Record<string, ModelConfig>;
  vm: VmState;
  skills: Skill[];
  artifacts: Artifact[];
  computer: ComputerState;
  dataDir: string;
  integrations?: IntegrationsView;
  connectors?: ConnectorsView;
  remote?: import('./remote-types').RemoteView;
  knowledge?: import('./knowledge-types').KnowledgeView;
  /** Settings → 通知. */
  desktopNotify?: import('./notification-types').DesktopNotifySettings;
  interactions?: InteractionRequest[];
  cognition?: CognitionView;
  peers?: PeerView;
  groups?: GroupsView;
  layaFeature?: import('./laya-types').LayaFeatureState;
  greetingBotIds?: string[];
  commandPermissions?: CommandPermissionRule[];
  hostWorkspace?: HostWorkspaceSettings;
  liveWork?: import('../chat/live-work').LiveWorkItem[];
}
export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
}
export type TerminalEvent = { type: 'data'; id: string; data: string } | { type: 'exit'; id: string; exitCode: number };
export interface AelionAPI {
  games: GameAPI;
  toggleWindowZoom(): void;
  designSystem(id: string): Promise<import('./designer-types').DesignSystemDetail>;
  createDesignSession(
    input: import('./designer-types').DesignSessionInput,
  ): Promise<import('./designer-types').DesignSession>;
  updateDesignSession(
    input: import('./designer-types').DesignSessionUpdate,
  ): Promise<import('./designer-types').DesignSession>;
  sendDesignMessage(input: { id: string; message: string; attachmentIds?: string[] }): Promise<void>;
  acceptDesignSession(input: { id: string; revision: number }): Promise<void>;
  listDesignWorkspace(id: string): Promise<Array<{ name: string; path: string; size: number; modifiedAt?: string }>>;
  /** The first screen of a task's HTML page as an image, or null when it has none (a PPTX, a page that failed). */
  designThumbnail(input: { id: string; path: string }): Promise<import('./designer-types').DesignThumbnail | null>;
  importDesignSystem(): Promise<import('./designer-types').DesignSystemSummary | null>;
  listDesignFonts(input: { id: string }): Promise<import('./design-font-types').DesignFont[]>;
  /** Settings → Design → Fonts: the user's font library. */
  listLibraryFonts(): Promise<import('./design-font-types').DesignLibraryFont[]>;
  searchLibraryFonts(input: { query: string }): Promise<import('./design-font-types').DesignFontCatalogEntry[]>;
  downloadLibraryFont(
    input: import('./design-font-types').DesignFontAcquire,
  ): Promise<import('./design-font-types').DesignLibraryFont>;
  importLibraryFonts(): Promise<import('./design-font-types').DesignLibraryFont[] | null>;
  removeLibraryFont(id: string): Promise<void>;
  previewLibraryFont(input: { id: string; text: string }): Promise<import('./design-font-types').DesignFontPreview>;
  acquireDesignFont(
    input: { id: string } & import('./design-font-types').DesignFontAcquire,
  ): Promise<import('./design-font-types').DesignFont[]>;
  importDesignFonts(input: { id: string }): Promise<import('./design-font-types').DesignFont[] | null>;
  applyDesignFont(input: {
    id: string;
    fontId: string;
    role: 'body' | 'display' | 'mono';
    path?: string;
  }): Promise<{ path: string; family: string; role: string; cssPath: string }>;
  checkDesignFonts(input: {
    id: string;
    text?: string;
    path?: string;
    family?: string;
  }): Promise<import('./design-font-types').DesignFontCheck>;
  exportDesignFile(
    input: import('../preview/canvas-export').CanvasExportInput,
  ): Promise<import('../preview/canvas-export').CanvasExportResult | null>;
  exportDesignProject(input: { id: string; path?: string }): Promise<string | null>;

  // Video Studio
  videoProjectsList(input?: {
    botId?: string;
    sessionId?: string;
  }): Promise<import('./video-studio-types').VideoProjectSummary[]>;
  videoProjectGet(id: string): Promise<import('./video-studio-types').VideoProjectDetail>;
  videoProjectCreate(
    input: import('./video-studio-types').VideoProjectCreateInput,
  ): Promise<import('./video-studio-types').VideoProjectDetail>;
  videoProjectDelete(id: string): Promise<void>;
  videoAssetImport(input: import('./video-studio-types').VideoAssetImportInput): Promise<{
    asset: import('./video-studio-types').VideoAssetInfo;
    project: import('./video-studio-types').VideoProjectDetail;
  }>;
  videoProjectEdit(
    input: import('./video-studio-types').VideoEditRequest,
  ): Promise<import('./video-studio-types').VideoEditResult>;
  videoProjectExport(
    input: import('./video-studio-types').VideoExportRequest,
  ): Promise<import('./video-studio-types').VideoExportJob>;
  videoExportStatus(jobId: string): Promise<import('./video-studio-types').VideoExportJob | null>;
  videoExportCancel(jobId: string): Promise<void>;
  videoMediaAnalyze(
    input: import('./video-studio-types').VideoMediaAnalyzeInput,
  ): Promise<import('./video-studio-types').VideoMediaProbe>;
  videoQuickEdit(
    input: import('./video-studio-types').VideoQuickEditRequest,
  ): Promise<import('./video-studio-types').VideoQuickEditResult>;
  videoProjectFrame(
    input: import('./video-studio-types').VideoProjectFrameInput,
  ): Promise<import('./video-studio-types').VideoProjectFrameResult>;
  videoMediaPoster(
    input: import('./video-studio-types').VideoMediaPosterInput,
  ): Promise<import('./video-studio-types').VideoMediaPosterResult | null>;
  /** The project's current revision, for cheap change polling. */
  videoProjectRevision(id: string): Promise<string>;
  /** Codecs and export formats this device supports. */
  videoEngineState(): Promise<import('./video-studio-types').VideoEngineState>;
  videoAssetFilmstrip(
    input: import('./video-studio-types').VideoAssetFilmstripInput,
  ): Promise<import('./video-studio-types').VideoFilmstripFrame[]>;
  videoAssetWaveform(
    input: import('./video-studio-types').VideoAssetWaveformInput,
  ): Promise<import('./video-studio-types').VideoAssetWaveform>;
  /** Lets the person pick media files on this computer; resolves to their paths (empty when cancelled). */
  videoPickMedia(): Promise<string[]>;
  /** Asks where to save an export; resolves to the path, or null when cancelled. */
  videoChooseExportPath(input: {
    projectId: string;
    format: import('./video-studio-types').VideoExportFormat;
  }): Promise<string | null>;

  focusPreviewFeedback(): Promise<void>;
  captureWebPreviewMenu(input: { id: string }): Promise<import('../preview/web-preview').PreviewFreezeFrame | null>;
  freezeWebPreview(input: { id: string; frozen: boolean; revision?: number }): Promise<boolean>;
  previewEditorCommand(input: {
    id: string;
    command: import('./preview-editor-types').EditorCommand;
  }): Promise<import('./preview-editor-types').EditorResult>;
  onPreviewSave(callback: (id: string) => void): () => void;
  onPreviewEditor(
    callback: (event: { id: string; state: import('./preview-editor-types').PreviewEditorState }) => void,
  ): () => void;
  patchPreviewHtml(input: { content: string; edits: import('./preview-editor-types').DomEdit[] }): Promise<string>;
  updatePreviewFeedbackOverlay(
    input: import('../preview/preview-feedback-overlay').FeedbackOverlayLayout | null,
  ): Promise<boolean>;
  onPreviewFeedbackInput(
    callback: (input: import('../preview/preview-feedback-overlay').FeedbackOverlayInput) => void,
  ): () => void;
  openWebPreview(input: {
    id: string;
    source: import('../preview/web-preview').WebPreviewSource;
  }): Promise<import('../preview/web-preview').WebPreviewState>;
  layoutWebPreview(input: {
    id: string;
    rect: { x: number; y: number; width: number; height: number };
    visible: boolean;
  }): Promise<void>;
  webPreviewAction(input: {
    id: string;
    action: 'back' | 'forward' | 'reload' | 'navigate' | 'zoom' | 'find';
    url?: string;
    factor?: number;
    /** For `find`: what to look for (nothing stops looking), and 0 to start, 1 or -1 to go to the next or previous. */
    find?: { text: string; step: 0 | 1 | -1 };
  }): Promise<import('../preview/web-preview').WebPreviewState>;
  closeWebPreview(id: string): Promise<void>;
  /** prefers-color-scheme emulation for the page and the second device; undefined follows the page default. */
  webPreviewAppearance(input: { id: string; primary?: 'light' | 'dark'; mirror?: 'light' | 'dark' }): Promise<void>;
  /** Places the read-only second device, or removes it with rect null. */
  layoutWebPreviewMirror(input: {
    id: string;
    rect: { x: number; y: number; width: number; height: number } | null;
    visible: boolean;
  }): Promise<void>;
  onWebPreview(callback: (state: import('../preview/web-preview').WebPreviewState) => void): () => void;
  onWebPreviewEscape(callback: (id: string) => void): () => void;
  /** Ctrl+F or ⌘F pressed inside the page. */
  onWebPreviewFind(callback: (id: string) => void): () => void;
  onTerminalEvent(callback: (event: TerminalEvent) => void): () => void;
  sendPreviewFeedback(
    input: import('../preview/preview-feedback').PreviewFeedbackInput,
  ): Promise<{ sent: true; attachmentId: string }>;
  setSkillEnabled(input: { id: string; enabled: boolean }): Promise<void>;
  saveVmStorageSettings(value: import('../preview/vm-storage').VmStorageSettings): Promise<void>;
  reclaimVmStorage(): Promise<void>;
  acknowledgePreview(id: string): Promise<void>;
  pinWidget(input: import('./widget-types').PinWidgetInput): Promise<import('./widget-types').PinnedWidget>;
  updatePinnedWidget(
    input: import('./widget-types').UpdatePinnedWidgetInput,
  ): Promise<import('./widget-types').PinnedWidget>;
  unpinWidget(id: string): Promise<void>;
  readEditableFile(input: { botId: string; path: string }): Promise<import('../chat/editable-text').EditableText>;
  saveEditableFile(input: {
    botId: string;
    path: string;
    edit: import('../chat/editable-text').TextEdit;
  }): Promise<import('../chat/editable-text').EditableText>;
  readEditableAttachment(id: string): Promise<import('../chat/editable-text').EditableText>;
  exportEditedText(input: { name: string; content: string }): Promise<string | null>;
  setPreviewDirty(dirty: boolean): Promise<void>;
  saveAppearanceSettings(settings: import('../preview/appearance').AppearanceSettings): Promise<void>;
  saveUserProfile(profile: import('../chat/user-profile').UserProfile): Promise<void>;
  saveDesktopNotify(settings: import('./notification-types').DesktopNotifySettings): Promise<void>;
  /** Shows a sample notification; false where the system has none. */
  testDesktopNotify(): Promise<boolean>;
  prepareDiagnostics(): Promise<DiagnosticPreview>;
  exportDiagnostics(id: string): Promise<string | null>;
  openDiagnosticIssue(id: string): Promise<void>;
  setHostPermissionMode(input: { scope: AttachmentScope; mode: HostPermissionMode }): Promise<void>;
  pickConversationWorkspace(scope: AttachmentScope): Promise<string | null>;
  /** Asks for a folder without binding it to a conversation (for one being created). */
  chooseFolder(): Promise<string | null>;
  resetConversationWorkspace(scope: AttachmentScope): Promise<void>;
  workAction(input: WorkAction): Promise<void>;
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  cancelUpdateDownload(): Promise<void>;
  installUpdate(): Promise<void>;
  openUpdateRelease(): Promise<void>;
  dismissWhatsNew(): Promise<void>;
  resumeChat(input: { botId: string; runId: string }): Promise<void>;
  pickAttachments(scope: AttachmentScope): Promise<Attachment[]>;
  prepareAttachmentDrop(input: { scope: AttachmentScope; files: File[] }): Promise<PreparedAttachmentDrop>;
  /** Where dropped files live on this computer; files with no local path (e.g. dragged from a web page) are left out. */
  localPathsForFiles(files: File[]): string[];
  prepareAttachmentPaste(scope: AttachmentScope): Promise<{ entries: DroppedAttachment[]; attachments: Attachment[] }>;
  applyAttachmentDrop(input: {
    scope: AttachmentScope;
    ids: string[];
    action: 'attach' | 'workspace';
  }): Promise<{ attachments: Attachment[]; workspaceDir?: string | null }>;
  pasteAttachments(scope: AttachmentScope): Promise<Attachment[]>;
  importAttachments(input: { scope: AttachmentScope; files: AttachmentUpload[] }): Promise<Attachment[]>;
  previewAttachment(id: string): Promise<ArtifactPreview>;
  saveAttachment(id: string): Promise<string | null>;
  readState(): Promise<StateBase>;
  saveRuntimeSettings(settings: RuntimeSettings): Promise<void>;
  installLaya(): Promise<void>;
  selectLaya(variant: import('./laya-types').LayaVariant): Promise<void>;
  setLayaEnabled(enabled: boolean): Promise<void>;
  cancelLayaInstall(): Promise<void>;
  compactContext(input: {
    botId: string;
    sessionId?: string;
    focus?: string;
  }): Promise<{ compacted: boolean; freedTokens: number; queued?: boolean; issue?: string }>;
  createScheduledTask(input: ScheduledTaskInput): Promise<ScheduledTask>;
  updateScheduledTask(input: ScheduledTaskUpdate): Promise<ScheduledTask>;
  deleteScheduledTask(id: string): Promise<void>;
  runScheduledTask(id: string): Promise<void>;
  createBot(input: {
    name: string;
    soul: string;
    color?: string;
    avatarStyle?: import('../chat/bot-colors').BotAvatarStyle | null;
    model?: ModelSelection | null;
    reasoningEffort?: string | null;
  }): Promise<Bot>;
  deleteBot(id: string): Promise<void>;
  createWorkSession(input: { botId: string; name: string; workspaceDir?: string }): Promise<WorkSession>;
  updateWorkSession(input: { id: string; name?: string; archived?: boolean }): Promise<void>;
  deleteWorkSession(id: string): Promise<void>;
  /**
   * A new work session from the Bot's main chat (no `sessionId`) or one of its work sessions: the records up to its
   * last completed task, with its folder and permission mode.
   */
  forkWorkSession(input: { botId: string; sessionId?: string }): Promise<WorkSession>;
  updateBot(input: BotUpdateInput): Promise<void>;
  /** The Bot's personality profile (personality doc §14). */
  personaProfile(input: { botId: string; mbti?: string }): Promise<import('./persona-types').PersonaView>;
  updatePersona(input: import('./persona-types').PersonaUpdate): Promise<import('./persona-types').PersonaView>;
  send(input: {
    designSessionId?: string;
    openDesignSessionId?: string;
    botId: string;
    /** A work session of this Bot; absent for its main chat. */
    sessionId?: string;
    message: string;
    replyToMessageId?: string;
    mentions?: BotMention[];
    attachmentIds?: string[];
  }): Promise<void>;
  pinChat(input: PinInput & { botId: string }): Promise<void>;
  /** Marks one of a Bot's chat messages to find again, or takes the mark off. */
  markMessage(input: { botId: string; messageId: string; marked: boolean }): Promise<void>;
  pinGroup(
    input: PinInput & { groupId: string },
  ): Promise<{ pinned: boolean; messageId: string; alreadyApplied?: boolean; eventId?: string }>;
  readPrivateChat(input: { threadId: string; before?: string }): Promise<PeerChatPage>;
  cancelPeerExchange(id: string): Promise<void>;
  createGroup(input: { name: string; botIds: string[] }): Promise<GroupSummary>;
  updateGroup(input: {
    id: string;
    name: string;
    botIds: string[];
    pace?: import('./group-types').GroupPace;
  }): Promise<void>;
  deleteGroup(id: string): Promise<void>;
  /** The newest page; the one before `before`; or with `through`, everything from that message on. */
  readGroup(input: { id: string; before?: string; through?: string }): Promise<GroupPage>;
  sendGroup(input: {
    id: string;
    message: string;
    replyToMessageId?: string;
    mentions?: BotMention[];
    attachmentIds?: string[];
    /** The design task shown on this group's canvas; the message continues it. */
    designSessionId?: string;
  }): Promise<void>;
  markGroupRead(input: { id: string; seq: number }): Promise<void>;
  stopGroup(id: string): Promise<void>;
  continueGroup(id: string): Promise<void>;
  /** Stops a Bot's main chat (with its group and delegated work), or with `sessionId` one work session. */
  cancel(botId: string, sessionId?: string): Promise<void>;
  /**
   * Takes back a message that is waiting or whose task is still running, stopping that task, and returns what it
   * held for the composer (see shared/chat/retract.ts).
   */
  retractChat(input: { botId: string; sessionId?: string; messageId: string }): Promise<{
    text: string;
    mentions: BotMention[];
    attachments: Attachment[];
    reply?: MessageReply;
  }>;
  /**
   * Makes the last answer of a Bot's chat again: what the Bot wrote for that task goes, and the same input is answered
   * anew. What the task already did outside the chat stays done.
   */
  regenerateChat(input: { botId: string; sessionId?: string; runId: string }): Promise<void>;
  stopLiveWork(input: { botId: string; kind: 'terminal' | 'process'; id: string }): Promise<void>;
  saveModel(input: { baseUrl: string; model: string; apiKey?: string; contextTokens: number }): Promise<void>;
  testModel(): Promise<string>;
  queryUsage(input: import('./usage-types').UsageQuery): Promise<import('./usage-types').UsageReport>;
  /** Settings → 用量 → 预算: the currency, its rate, the budgets and what happens past them. */
  saveSpending(input: import('../model-pricing').SpendingInput): Promise<void>;
  /** The user's own price for a model of a provider, in the chosen currency; null goes back to the bundled one. */
  setModelPrice(input: {
    providerId: string;
    model: string;
    price: Omit<import('../model-pricing').ModelPrice, 'tiers'> | null;
  }): Promise<void>;
  listModelPrices(): Promise<import('../model-pricing').ModelPriceRow[]>;
  /** Fetches today's price table; resolves to how many models it prices. */
  refreshModelPrices(): Promise<{ models: number; generatedAt: string }>;
  saveProvider(input: ProviderInput): Promise<ModelProvider>;
  imageProtocols(): Promise<import('./image-types').ImageProtocolInfo[]>;
  testImageModel(input: {
    selection: ModelSelection;
  }): Promise<{ protocol: import('./image-types').ImageProtocol; mediaType: string; bytes: number }>;
  refreshProviderModels(id: string): Promise<ModelProvider>;
  updateProviderModel(input: { providerId: string; model: ProviderModel }): Promise<ModelProvider>;
  removeProvider(id: string): Promise<void>;
  setDefaultModel(selection: ModelSelection | null): Promise<void>;
  setApprovalModel(selection: ModelSelection | null): Promise<void>;
  testVideoModel(input: {
    id: string;
    prompt: string;
    source?: { mime: string; bytes: Uint8Array } | { kind: 'image' | 'video'; url: string };
  }): Promise<{ bytes: Uint8Array; mime: string }>;
  cancelVideoTest(id: string): Promise<void>;
  setMediaDefault(kind: 'image' | 'video', selection: import('./media-types').VideoSelection | null): Promise<void>;
  setSpeech(settings: import('./speech-types').SpeechSettings): Promise<void>;
  /** Text of a recording made in the app, with the chosen speech recognition. */
  transcribeSpeech(input: { audio: Uint8Array; name?: string }): Promise<{ text: string }>;
  /** Speech of a text with the workspace synthesis model and voice. */
  synthesizeSpeech(input: { text: string; botId?: string }): Promise<{ audio: Uint8Array; mime: string }>;
  setBotModel(input: { botId: string; selection: ModelSelection | null }): Promise<void>;
  vmAction(action: 'prepare' | 'start' | 'stop' | 'restart' | 'repair-tools'): Promise<void>;
  vmTerminal(command: string): Promise<CommandResult>;
  openTerminal(input: {
    scope: import('./attachment-types').AttachmentScope;
    cols: number;
    rows: number;
  }): Promise<{ id: string; cwd: string }>;
  writeTerminal(input: { id: string; text: string }): Promise<void>;
  resizeTerminal(input: { id: string; cols: number; rows: number }): Promise<void>;
  closeTerminal(id: string): Promise<void>;
  listFiles(botId: string): Promise<Array<{ name: string; path: string; size: number; modifiedAt: string }>>;
  searchMentionFiles(input: {
    designSessionId?: string;
    scope: import('./attachment-types').AttachmentScope;
    query: string;
  }): Promise<MentionFileSearch>;
  listWorkspaceDirectory(input: {
    botId: string;
    path?: string;
  }): Promise<import('../preview/workspace-files').WorkspaceDirectory>;
  exportFile(input: { botId: string; path: string }): Promise<string | null>;
  previewFile(input: { botId: string; path: string }): Promise<ArtifactPreview>;
  previewFileState(input: {
    botId: string;
    path: string;
  }): Promise<import('../preview/web-preview').PreviewFileState | null>;
  readToolResult(input: { botId: string; messageId: string }): Promise<unknown>;
  /** Messages in full, for the ones the state only lists (`heldBack`). Ids that no longer exist are left out. */
  readMessages(ids: string[]): Promise<ChatMessage[]>;
  /** What the user and the Bots said in every chat (main chats, work sessions, groups) that matches `query`. */
  searchConversations(input: {
    query: string;
    limit?: number;
  }): Promise<import('../chat/conversation-search').ConversationSearchResult>;
  /** Saves a chat as a Markdown file where the user chooses; resolves to its path, or null when cancelled. */
  exportConversation(input: { scope: AttachmentScope; steps?: boolean }): Promise<string | null>;
  setBackgroundLearning(enabled: boolean): Promise<void>;
  memoryOverview(): Promise<import('./memory-types').MemoryOverview>;
  memoryList(query: import('./memory-types').MemoryListQuery): Promise<import('./memory-types').MemoryItem[]>;
  memoryDetail(id: string): Promise<import('./memory-types').MemoryItemDetail>;
  memoryUpdate(input: import('./memory-types').MemoryUpdateInput): Promise<import('./memory-types').MemoryItem>;
  memoryForget(id: string): Promise<void>;
  memoryConfirm(id: string): Promise<void>;
  memoryReject(id: string): Promise<void>;
  memoryTimeline(query: {
    botId?: string;
    before?: string;
    limit?: number;
  }): Promise<import('./memory-types').MemoryEpisode[]>;
  memoryUndoJob(id: string): Promise<{ restored: number; skipped: number }>;
  memorySetBotOptions(input: { botId: string; shareUser?: boolean; mode?: 'on' | 'read' | 'off' }): Promise<void>;
  memoryBotOptions(botId: string): Promise<{ shareUser: boolean; mode: 'on' | 'read' | 'off' }>;

  setMemoryModel(selection: ModelSelection | null): Promise<void>;
  memorySetEmbedding(enabled: boolean): Promise<void>;
  memoryPastEstimate(): Promise<{ conversations: number; inputTokens: number }>;
  memoryReadPast(): Promise<void>;
  memoryExport(): Promise<string | null>;
  memoryImport(scope: string): Promise<{ added: number } | null>;
  /** Settings → 知识库. Creates a knowledge base or changes one; resolves to its ID. Indexing follows in the background. */
  saveKnowledgeBase(input: import('./knowledge-types').KnowledgeBaseInput): Promise<string>;
  removeKnowledgeBase(id: string): Promise<void>;
  /** Reads every file of the knowledge base again. */
  reindexKnowledgeBase(id: string): Promise<void>;
  /** Asks for folders or files to add; resolves to their paths, none when cancelled. */
  pickKnowledgeSources(kind: 'folder' | 'files'): Promise<string[]>;
  /** The files of a knowledge base that are not in its index, with the reason. */
  knowledgeIssues(id: string): Promise<import('./knowledge-types').KnowledgeIssue[]>;
  screenshot(id: string): Promise<string>;
  ensureComputerDesktop(botId: string): Promise<void>;
  setComputerControl(input: { botId: string; enabled: boolean }): Promise<void>;
  setComputerFullscreen(enabled: boolean): Promise<void>;
  setWindowDimmed(enabled: boolean, color?: string): Promise<void>;
  respondInteraction(input: {
    id: string;
    action: InteractionAction;
    answers?: Record<string, string>;
    vaultInput?: import('./vault-types').VaultItemWriteInput;
  }): Promise<void>;
  /** Settings → Vault: metadata overview, save/delete, reveal (desktop only), audit log and SSH key picker. */
  vaultOverview(): Promise<import('./vault-types').VaultOverview>;
  vaultSave(input: import('./vault-types').VaultItemWriteInput): Promise<import('./vault-types').VaultItemMeta>;
  vaultDelete(id: string): Promise<void>;
  vaultReveal(id: string): Promise<Record<string, string>>;
  vaultAudit(input?: { itemId?: string; limit?: number }): Promise<import('./vault-types').VaultAuditEntry[]>;
  vaultImportSshKey(): Promise<import('./vault-types').VaultSshImportResult | null>;
  /** Settings → 手机访问. */
  saveRemoteSettings(input: import('./remote-types').RemoteSettingsInput): Promise<void>;
  startRemotePairing(): Promise<void>;
  cancelRemotePairing(): Promise<void>;
  decideRemotePairing(input: { allow: boolean }): Promise<void>;
  removeRemoteDevice(id: string): Promise<void>;
  /** Settings → 数据: what a backup would hold, and the data earlier restores replaced. */
  backupOverview(): Promise<import('./backup-types').BackupOverview>;
  /** Asks where to save, then writes a backup. With a password, API keys and sign-ins go with it. */
  exportBackup(input: { password?: string }): Promise<{ path: string; bytes: number } | null>;
  /** The backup or restore that is running, for its progress bar. */
  backupProgress(): Promise<import('./backup-types').BackupProgress | null>;
  cancelBackup(): Promise<void>;
  /** Asks for a backup file and returns what it says about itself. */
  pickBackup(): Promise<import('./backup-types').BackupInfo | null>;
  /** Unpacks the picked backup, then restarts the app, which puts it in place of the current data. */
  restoreBackup(input: { id: string; password?: string; skipSecrets?: boolean }): Promise<void>;
  removeBackupCopy(id: string): Promise<void>;
  openBackupCopy(id: string): Promise<void>;
  /** Writes a Bot to a file the person chooses: its profile, own skills and personality; never chats or keys. */
  exportBot(input: { botId: string; memories?: boolean }): Promise<string | null>;
  /** Asks for a Bot file and returns what it holds. */
  pickBotFile(): Promise<import('./backup-types').BotFilePreview | null>;
  /** Creates a Bot from the picked file. */
  importBot(input: { id: string; memories?: boolean }): Promise<Bot>;
  setCommandPermissionEnabled(input: { id: string; enabled: boolean }): Promise<void>;
  removeCommandPermission(id: string): Promise<void>;
  setHostComputerEnabled(enabled: boolean): Promise<void>;
  /** macOS: reads the system's grants again; with `request`, first opens the system's prompt or settings for it. */
  checkHostComputerPermissions(request?: 'accessibility' | 'screen'): Promise<void>;
  setBrowserControlEnabled(enabled: boolean): Promise<void>;
  /** Allows or refuses the browser waiting to connect. */
  decideBrowserPairing(input: { allow: boolean }): Promise<void>;
  removeBrowser(id: string): Promise<void>;
  /** Teach by showing: host window list, recording session lifecycle, timeline review and sending to a Bot. */
  teachingListWindows(): Promise<import('./teaching-types').TeachingListWindowsResult>;
  teachingStart(
    input: import('./teaching-types').TeachingStartInput,
  ): Promise<import('./teaching-types').TeachingSessionInfo>;
  teachingStatus(sessionId: string): Promise<import('./teaching-types').TeachingSessionInfo | null>;
  teachingVmWindow(sessionId: string): Promise<{ title?: string }>;
  teachingFinish(
    input: import('./teaching-types').TeachingFinishInput,
  ): Promise<import('./teaching-types').TeachingDraft>;
  teachingCancel(id?: string): Promise<void>;
  teachingSend(
    input: import('./teaching-types').TeachingSendInput,
  ): Promise<{ message: string; attachmentCount: number }>;
  saveHostWorkspace(path: string): Promise<void>;
  pickHostWorkspace(): Promise<string | null>;
  openComputerApp(input: {
    botId: string;
    app: 'browser' | 'files' | 'editor' | 'writer' | 'calc' | 'impress' | 'terminal';
  }): Promise<void>;
  openPreviewFile(input: import('../preview/preview-open').PreviewOpenInput): Promise<boolean>;
  openFile(input: { botId: string; path: string }): Promise<void>;
  // Resolves to shell.openPath's error message, or an empty string on success.
  openData(): Promise<string>;
  openExternalUrl(url: string): Promise<void>;
  refreshIntegrations(): Promise<void>;
  manageSkill(input: { botId: string; id: string; action: string; revision?: number }): Promise<unknown>;
  readSkill(input: { id: string; botId?: string }): Promise<Skill>;
  addIntegrationSource(kind: 'skills' | 'mcp'): Promise<void>;
  importMcpSnippet(text: string): Promise<string[]>;
  openIntegrationPath(input: {
    kind: 'shared-skills' | 'private-skills' | 'mcp-config' | 'source';
    id?: string;
  }): Promise<void>;
  setMcpEnabled(input: { id: string; enabled: boolean }): Promise<void>;
  testMcp(id: string): Promise<{ tools: string[] }>;
  /** Adds an app from the catalog; returns its server ID. */
  addAppConnector(input: AppConnectorInput): Promise<string>;
  /** Opens the service's sign-in page and resolves once the person has signed in. */
  signInMcp(id: string): Promise<void>;
  cancelMcpSignIn(id: string): Promise<void>;
  signOutMcp(id: string): Promise<void>;
  /** Removes a server the app added to its own MCP config, with its sign-in. */
  removeMcpServer(id: string): Promise<void>;
  /** Resolves to the new connector's ID. */
  addConnector(input: ConnectorCreateInput): Promise<string>;
  /** Starts a QR flow; its progress appears in Snapshot.connectors.setups. Resolves to the setup ID. */
  startConnectorSetup(input: ConnectorSetupInput): Promise<string>;
  answerConnectorSetup(input: { id: string; verifyCode: string }): Promise<void>;
  cancelConnectorSetup(id: string): Promise<void>;
  updateConnector(input: ConnectorUpdateInput): Promise<void>;
  removeConnector(id: string): Promise<void>;
  reconnectConnector(id: string): Promise<void>;
  decideConnectorPairing(input: { id: string; code: string; allow: boolean }): Promise<void>;
  setConnectorsKeepRunning(enabled: boolean): Promise<void>;
  onEvent(callback: (event: AppEvent) => void): () => void;
  /** A notification was clicked: open the chat it is about. */
  onOpenChat(callback: (target: import('./notification-types').ChatTarget) => void): () => void;
}
declare global {
  interface Window {
    aelion: AelionAPI;
  }
}
