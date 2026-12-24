import './conversation-chrome.css';
import { usePageState } from '../ui/page-state';
import './shell.css';
// Import order below decides the order of the bundled stylesheets (the cascade), so keep it when editing.
import { usePreviewWorkbench } from '../preview/PreviewWorkbench';
import { useAgentPreview } from '../preview/use-agent-preview';
import { useAppearance } from './use-appearance';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { displayBotPalette } from '../../shared/chat/bot-colors';
import { workspaceKey } from '../../shared/types/work-types';
import { FilePreviewProvider, PreviewScopeProvider } from '../preview/FilePreviewContext';
import type { Bot, InteractionRequest, WorkSession } from '../../shared/types/core';
import { ipcErrorText } from '../ui/ipc-error';
import { PluginsPage, type PluginFilter } from '../settings/PluginsPage';
import type { SettingsTab } from '../settings/SettingsWindow';
import { AppModals, type Modal } from './AppModals';
import { ComputerDetails } from './ComputerDetails';
import { groupDesktopBotId } from '../computer/group-desktop';
import { BotProfileForm } from './BotProfileForm';
import { ConversationPane } from './ConversationPane';
import { Sidebar } from './Sidebar';
import { computerSetupDismissalKey } from '../computer/computer-setup-state';
import { BotContextMenu, GroupContextMenu, SessionContextMenu, type BotMenuAnchor } from '../bots/BotContextMenu';
import type { AttachmentScope } from '../../shared/types/attachment-types';
import type { ConversationSearchHit } from '../../shared/chat/conversation-search';
import { jumpToMessage } from '../chat/message-jump';
import { InteractionNotifications } from '../chat/InteractionPrompts';
import { PeerNotifications, PrivateChatWindow, type PeerPanel } from '../group/PeerChats';
import { GroupEditor } from '../group/GroupEditor';
import { GroupNotifications } from '../group/GroupNotifications';
import { BotAvatarProvider } from '../bots/BotAvatarContext';
import { botActivities } from '../bots/bot-activity';
import { useWindowDimming } from './window-dimming';
import { I18nProvider, useI18n } from '../i18n';
import { botConversation } from './bot-conversation';
import { useAppSnapshot } from './use-app-snapshot';
import { useSpeechAvailable, useSpeechSettingsSync } from '../speech/speech-availability';
import { useTeaching } from '../teaching/use-teaching';
import { TeachingDialog } from '../teaching/TeachingDialog';
import { TeachingBar } from '../teaching/TeachingBar';
import { TeachingReviewDialog } from '../teaching/TeachingReviewDialog';
import { useBotChat } from './use-bot-chat';
import { useBotProfile } from './use-bot-profile';
import { useComputerControl, type TakeoverRequest } from './use-computer-control';
import { useComputerSetupOffer } from './use-computer-setup-offer';
import { useDismissableMenu } from './use-dismissable-menu';
import { useDrafts } from './use-drafts';
import { useFileActions } from './use-file-actions';
import { useMessageFollow } from './use-message-follow';
import { useModalEffects } from './use-modal-effects';
import { useOpenChat } from './use-open-chat';
import { useToast } from './use-toast';
import { useSpendingAlert } from './SidebarBudget';
import { StreamsProvider, useStreamOwners } from './streams';
import { useShared } from '../ui/use-shared';
import { WorkSessionEditor } from './WorkSessionEditor';
import { BotTransfer, type BotTransferRequest } from '../bots/BotTransfer';
import { ArchivedSessions } from './ArchivedSessions';
import { Presence } from '../ui/Presence';
import { WhatsNew } from './WhatsNew';
import { BrowserPairingDialog } from './BrowserPairingDialog';

export default function App() {
  return (
    <I18nProvider>
      <FilePreviewProvider>
        <StreamsProvider>
          <AppContent />
        </StreamsProvider>
      </FilePreviewProvider>
    </I18nProvider>
  );
}
function AppContent() {
  const previewWorkbench = usePreviewWorkbench();
  const [page, setPage] = useState<'chat' | 'plugins'>('chat'),
    [pluginFilter, setPluginFilter] = useState<PluginFilter>('all');
  const { t } = useI18n();
  useWindowDimming();
  const profile = useBotProfile();
  const [toast, setToast] = useToast();
  const { state, selected, setSelected } = useAppSnapshot(setToast);
  usePageState('platform', state?.platform);
  useSpeechSettingsSync(state?.speech);
  useSpendingAlert(state?.spending, setToast);
  const [query, setQuery] = useState('');
  const drafts = useDrafts(),
    groupDrafts = useDrafts();
  const appearance = useAppearance(state?.appearance);
  const streamOwners = useStreamOwners();
  const avatarActivities = useShared(
    useMemo(() => (state ? botActivities(state, streamOwners) : {}), [state, streamOwners]),
  );
  const [peerPanel, setPeerPanel] = useState<PeerPanel>();
  const [selectedGroup, setSelectedGroup] = useState(''),
    [groupEditor, setGroupEditor] = useState<string>(),
    [newMenu, setNewMenu] = useState(false);
  // The open work session of the selected Bot ('' for its main chat), and the session dialog when open.
  const [selectedSession, setSelectedSession] = useState(''),
    [sessionEditor, setSessionEditor] = useState<{
      botId: string;
      sessionId?: string;
      choose?: boolean;
      /** Opened from the menu's delete: only the confirmation. */
      deleting?: boolean;
    }>();
  const group = state?.groups?.rooms.find((room) => room.id === selectedGroup);
  const [modal, setModal] = useState<Modal>(null),
    [settingsTab, setSettingsTab] = useState<SettingsTab>('model'),
    [scope, setScope] = useState('');
  /** The Bot whose archived work sessions are listed. */
  const [archivedOf, setArchivedOf] = useState('');
  /** The Bot file dialog: exporting a Bot, or importing the file that was picked. */
  const [botTransfer, setBotTransfer] = useState<BotTransferRequest>();
  const [botMenu, setBotMenu] = useState<BotMenuAnchor>(),
    // A group's menu; its `id` is the group's.
    [groupMenu, setGroupMenu] = useState<BotMenuAnchor>(),
    [deletingId, setDeletingId] = useState('');
  const [busy, setBusy] = useState(false);
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [viewingRequest, setViewingRequest] = useState('');
  const [command, setCommand] = useState('uname -s; id -u; pwd'),
    [output, setOutput] = useState('');
  const [screen, setScreen] = useState('');
  const bot = state?.bots.find((item) => item.id === selected) || state?.bots[0];
  const session = state?.workSessions?.find((item) => item.id === selectedSession && item.botId === bot?.id);
  useEffect(() => {
    previewWorkbench?.activate(
      page === 'chat'
        ? group
          ? { kind: 'group', id: group.id }
          : bot
            ? { kind: 'bot', id: bot.id }
            : undefined
        : undefined,
    );
  }, [page, bot?.id, group?.id, previewWorkbench?.activate]);
  const sessionBots = state?.bots || [];
  const menuBot = state?.bots.find((item) => item.id === botMenu?.id),
    menuSession = botMenu?.sessionId
      ? state?.workSessions?.find((item) => item.id === botMenu.sessionId && item.botId === botMenu.id)
      : undefined,
    deletingBot = state?.bots.find((item) => item.id === deletingId);
  // Derived from the parts of the state it reads, so a change elsewhere (the work computer, a setting) keeps it.
  const conversation = useMemo(
    () => botConversation(state, bot, session?.id),
    [
      state?.messages,
      state?.runs,
      state?.interactions,
      state?.greetingBotIds,
      state?.botModels,
      state?.model,
      bot,
      session?.id,
    ],
  );
  const { messages, requests } = conversation;
  const anyRunning = state?.runs.some((run) => run.status === 'running') || false;
  useAgentPreview(
    state?.previewRequests,
    group ? { kind: 'group', id: group.id } : { kind: 'bot', id: bot?.id || '' },
    Boolean(page !== 'chat' || modal || peerPanel || groupEditor || taskModalOpen),
    (error) => setToast(ipcErrorText(error)),
  );
  // In a group the card follows the member working on its desktop; full screen keeps the desktop it opened with,
  // so a takeover is not switched away under the user.
  const groupDesktop = useMemo(
    () => (group && state ? groupDesktopBotId(group, state.runs, state.messages, state.bots) : undefined),
    [group?.id, group?.members, state?.runs, state?.messages, state?.bots],
  );
  const computer = useComputerControl(state, bot, setToast, groupDesktop, modal === 'computer');
  const { vmReady, desktopAvailable, desktopBot, controlled, computerAction } = computer;
  const speechInputAvailable = useSpeechAvailable('input');
  const releaseComputerModal = async () => {
    if (controlled && desktopBot) await window.aelion.setComputerControl({ botId: desktopBot.id, enabled: false });
    setModal((current) => (current === 'computer' ? null : current));
  };
  const teaching = useTeaching({
    vmReady,
    desktopAvailable,
    onOpenComputer: (botId) => {
      computer.setComputerBotId(botId);
      setModal('computer');
    },
    onCloseComputer: releaseComputerModal,
    onError: setToast,
    onNotify: setToast,
  });
  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      setToast(ipcErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  const closeModal = async () => {
    if (modal === 'computer' && teaching.phase === 'recording' && teaching.session?.target === 'vm') {
      await teaching.finish();
      return;
    }
    if (modal === 'computer' && controlled && desktopBot)
      await window.aelion.setComputerControl({ botId: desktopBot.id, enabled: false });
    if (modal === 'computer-setup' && state)
      try {
        localStorage.setItem(computerSetupDismissalKey(state.dataDir, state.vm), 'dismissed');
      } catch {}
    setModal(null);
  };
  const startTakeover = (request: TakeoverRequest) =>
    computerAction(async () => {
      await closeModal();
      setPage('chat');
      await window.aelion.respondInteraction({ id: request.id, action: 'takeover' });
      setPeerPanel(undefined);
      setSelected(request.botId);
      setSelectedSession(state?.runs.find((run) => run.id === request.runId)?.sessionId || '');
      computer.setComputerBotId(request.botId);
      setModal('computer');
    });
  const viewInteraction = (request: InteractionRequest) =>
    void computerAction(async () => {
      await closeModal();
      setPage('chat');
      setPeerPanel(undefined);
      setQuery('');
      setSelected(request.botId);
      setSelectedGroup(state?.runs.find((run) => run.id === request.runId)?.groupOrigin?.groupId || '');
      setSelectedSession(state?.runs.find((run) => run.id === request.runId)?.sessionId || '');
      setBotMenu(undefined);
      setViewingRequest(request.id);
    });
  const openGroup = (id: string) =>
    void computerAction(async () => {
      await closeModal();
      setPage('chat');
      setPeerPanel(undefined);
      setGroupEditor(undefined);
      setNewMenu(false);
      setBotMenu(undefined);
      setSelectedGroup(id);
    });
  const openPrivateChat = (panel: PeerPanel) =>
    void computerAction(async () => {
      await closeModal();
      setPage('chat');
      setBotMenu(undefined);
      setPeerPanel(panel);
    });
  // A clicked system notification opens the chat it is about, at the request when it names one.
  useOpenChat((target) => {
    const request = target.requestId ? state?.interactions?.find((item) => item.id === target.requestId) : undefined;
    if (request) return viewInteraction(request);
    void computerAction(async () => {
      await closeModal();
      setPage('chat');
      setPeerPanel(undefined);
      setQuery('');
      setBotMenu(undefined);
      setSelected(target.botId);
      setSelectedGroup(target.groupId || '');
      setSelectedSession(target.sessionId || '');
    });
  });
  useComputerSetupOffer({
    state,
    bot,
    page,
    modal,
    peerPanel,
    groupEditor,
    taskModalOpen,
    onOffer: () => setModal('computer-setup'),
  });
  useEffect(() => {
    setBotMenu(undefined);
    setNewMenu(false);
  }, [modal]);
  useDismissableMenu(newMenu, '.new-menu-anchor', () => setNewMenu(false));
  useEffect(() => {
    if (!viewingRequest || modal) return;
    const panel = document.getElementById(`interaction-${viewingRequest}`);
    if (panel) {
      panel.focus({ preventScroll: true });
      setViewingRequest('');
    }
  }, [viewingRequest, bot?.id, modal]);
  const { messagesPane, follow, onMessagesScroll, followLive } = useMessageFollow({
    botId: session ? 'session:' + session.id : bot?.id,
    group,
    messages,
    artifactCount: state?.artifacts.length,
  });
  useEffect(() => {
    // Listing a workspace lets the main process adopt files the bot wrote outside a tracked run.
    if (!bot || !vmReady) return;
    window.aelion.listFiles(bot.id).catch(() => {});
  }, [bot?.id, vmReady]);
  useModalEffects({
    modal,
    controlled,
    onEscape: () => void (modal === 'computer' ? computerAction(closeModal) : act(closeModal)),
    onError: setToast,
  });
  const openPlugins = (filter: PluginFilter = 'all') => {
    setPluginFilter(filter);
    setModal(null);
    setPeerPanel(undefined);
    setGroupEditor(undefined);
    setNewMenu(false);
    setBotMenu(undefined);
    setPage('plugins');
  };
  const openSettings = (tab: SettingsTab | 'mcp' = 'model') => {
    if (tab === 'mcp') {
      openPlugins('mcp');
      return;
    }
    setScope(bot?.id || '');
    setSettingsTab(tab);
    setModal('settings');
  };
  const chat = useBotChat({
    state,
    bot,
    sessionId: session?.id,
    conversation,
    drafts,
    follow,
    onNeedModel: () => openSettings(),
    onError: setToast,
  });
  const files = useFileActions({
    state,
    group,
    clearModal: () => setModal(null),
    openComputer: (botId) => {
      computer.setComputerBotId(botId);
      setModal('computer');
    },
    act,
    onNotify: setToast,
  });
  const openNewBot = () => {
    setPage('chat');
    if (!newMenu) profile.shuffleNewPalette();
    profile.startNew(state?.defaultModel?.reasoningEffort || '');
    setModal('new');
  };
  const openSession = (target: WorkSession) => {
    setPage('chat');
    setSelectedGroup('');
    setSelected(target.botId);
    setSelectedSession(target.id);
  };
  const editBot = (target: Bot) => {
    setBotMenu(undefined);
    profile.startEdit(target);
    setModal('profile');
  };
  const showBotMenu = (target: Bot, trigger: HTMLButtonElement, x?: number, y?: number) => {
    const box = trigger.getBoundingClientRect();
    setBotMenu({ id: target.id, trigger, x: x ?? box.left + 24, y: y ?? box.bottom });
  };
  const showSessionMenu = (target: WorkSession, trigger: HTMLButtonElement, x?: number, y?: number) => {
    const box = trigger.getBoundingClientRect();
    setBotMenu({ id: target.botId, sessionId: target.id, trigger, x: x ?? box.left + 24, y: y ?? box.bottom });
  };
  /** A new work session from the main chat or a work session, opened once it exists. */
  /** Opens the chat a search result is in, at the message found. */
  const openSearchHit = (hit: ConversationSearchHit) =>
    void computerAction(async () => {
      await closeModal();
      setPage('chat');
      setPeerPanel(undefined);
      setGroupEditor(undefined);
      setBotMenu(undefined);
      if (hit.scope.kind === 'group') setSelectedGroup(hit.scope.id);
      else {
        setSelectedGroup('');
        setSelected(hit.scope.id);
        setSelectedSession(hit.scope.sessionId || '');
      }
      jumpToMessage(hit.scope, hit.messageId);
    });
  /** Saves a chat as a Markdown file where the user chooses. */
  const exportChat = (scope: AttachmentScope) => {
    setBotMenu(undefined);
    setGroupMenu(undefined);
    void act(async () => {
      if (await window.aelion.exportConversation({ scope })) setToast(t('对话已导出'));
    });
  };
  const forkChat = (botId: string, sessionId?: string) => {
    setBotMenu(undefined);
    void act(async () =>
      openSession(await window.aelion.forkWorkSession({ botId, ...(sessionId ? { sessionId } : {}) })),
    );
  };
  const saveProfile = async () => {
    await profile.save({ creating: modal === 'new', onCreated: setSelected });
    setModal(null);
  };
  const removeBot = () =>
    act(async () => {
      if (!deletingBot) return;
      const id = deletingBot.id;
      await window.aelion.deleteBot(id);
      drafts.remove(id);
      for (const item of state?.workSessions || []) if (item.botId === id) drafts.remove('session:' + item.id);
      setScope((value) => (value === id ? '' : value));
      setDeletingId('');
      setModal(null);
      setToast(t('Bot 已删除'));
    });
  if (!window.aelion)
    return (
      <div className="launch-note">
        <h1>AelionBot</h1>
        <p>{t('请通过桌面客户端启动。')}</p>
      </div>
    );
  if (!state) return <div className="launch-note">{t('正在打开工作台…')}</div>;
  return (
    <PreviewScopeProvider
      scope={group ? { kind: 'group', id: group.id } : bot ? { kind: 'bot', id: bot.id } : undefined}
    >
      <BotAvatarProvider bots={state.bots}>
        <div
          className="app-shell"
          data-platform={state.platform}
          data-page={page}
          style={bot && !group ? ({ '--frame-accent': displayBotPalette(bot).color } as CSSProperties) : undefined}
        >
          <div
            className="window-drag-strip"
            aria-hidden="true"
            onDoubleClick={() => window.aelion.toggleWindowZoom()}
          />
          <Sidebar
            state={state}
            page={page}
            group={group}
            bot={bot}
            session={session}
            query={query}
            onQuery={setQuery}
            avatarActivities={avatarActivities}
            botMenu={botMenu}
            newMenu={newMenu}
            newBotPalette={profile.newBotPalette}
            onToggleNewMenu={() => {
              if (!newMenu) profile.shuffleNewPalette();
              setNewMenu((value) => !value);
            }}
            onNewBot={() => {
              setNewMenu(false);
              openNewBot();
            }}
            onNewGroup={() => {
              setNewMenu(false);
              setGroupEditor('new');
            }}
            onNewSession={
              sessionBots.length
                ? () => {
                    setNewMenu(false);
                    // The open Bot is chosen first; the dialog lets the user pick another.
                    setSessionEditor({
                      botId: sessionBots.some((item) => item.id === bot?.id) ? bot!.id : sessionBots[0].id,
                      choose: true,
                    });
                  }
                : undefined
            }
            onOpenGroup={openGroup}
            onSelectBot={(id) => {
              setPage('chat');
              setSelectedGroup('');
              setSelectedSession('');
              setSelected(id);
            }}
            onSelectSession={openSession}
            onSessionMenu={showSessionMenu}
            onBotMenu={showBotMenu}
            onGroupMenu={(target, trigger, x, y) => {
              const box = trigger.getBoundingClientRect();
              setGroupMenu({ id: target.id, trigger, x: x ?? box.left + 24, y: y ?? box.bottom });
            }}
            groupMenuId={groupMenu?.id}
            onOpenHit={openSearchHit}
            onPlugins={() => openPlugins()}
            onSettings={openSettings}
          />
          <ConversationPane
            state={state}
            group={group}
            bot={bot}
            session={session}
            visible={page === 'chat' && !modal && !peerPanel && !groupEditor && !taskModalOpen && !sessionEditor}
            busy={busy}
            vmReady={vmReady}
            avatarActivities={avatarActivities}
            conversation={conversation}
            chat={chat}
            drafts={drafts}
            groupDrafts={groupDrafts}
            files={files}
            messagesPane={messagesPane}
            follow={follow}
            onMessagesScroll={onMessagesScroll}
            followLive={followLive}
            onSwitch={(kind, id) => {
              setPage('chat');
              setSelectedGroup(kind === 'group' ? id : '');
              setSelectedSession('');
              if (kind === 'bot') setSelected(id);
            }}
            onManageGroup={setGroupEditor}
            onProfile={editBot}
            onSettings={openSettings}
            onPlugins={() => openPlugins()}
            onNewBot={openNewBot}
            onScreen={(url) => {
              setScreen(url);
              setModal('screen');
            }}
            onReview={viewInteraction}
            onTakeover={startTakeover}
            onOpenGroup={openGroup}
            onOpenPrivateChat={openPrivateChat}
            onSessionSettings={(item) => setSessionEditor({ botId: item.botId, sessionId: item.id })}
            onNewSession={(target) => setSessionEditor({ botId: target.id })}
            onTeach={
              bot && !group && teaching.phase === 'idle'
                ? () => teaching.openSetup(bot.id, bot.name, session?.id)
                : undefined
            }
          />
          <ComputerDetails
            state={state}
            bot={bot}
            session={session}
            group={group}
            computer={computer}
            expanded={modal === 'computer'}
            act={act}
            onOpen={() => setModal('computer')}
            onSetup={() => setModal('computer-setup')}
            onSettings={() => openSettings('computer')}
            onError={setToast}
            onTaskModalChange={setTaskModalOpen}
          />
          <Presence>
            {page === 'plugins' && (
              <PluginsPage
                key={pluginFilter}
                initialFilter={pluginFilter}
                state={state}
                busy={busy || anyRunning}
                act={act}
                onClose={() => setPage('chat')}
                onOpenSession={openSession}
              />
            )}
          </Presence>
          <Presence>
            {toast && (
              <div className="toast" role="status">
                {toast}
              </div>
            )}
          </Presence>
          <InteractionNotifications requests={requests} bots={state.bots} onView={viewInteraction} />
          <GroupNotifications
            view={state.groups}
            selected={page === 'chat' && !modal && !peerPanel && !taskModalOpen ? group?.id : undefined}
            onView={openGroup}
          />
          <Presence>
            {groupEditor && (
              <GroupEditor
                laya={state.layaFeature}
                key={groupEditor}
                bots={state.bots}
                group={state.groups?.rooms.find((room) => room.id === groupEditor)}
                workspace={
                  groupEditor
                    ? {
                        dir:
                          state.conversationWorkspaces?.[workspaceKey({ kind: 'group', id: groupEditor })] ||
                          state.hostWorkspace?.workspaceDir,
                        inherited: !state.conversationWorkspaces?.[workspaceKey({ kind: 'group', id: groupEditor })],
                      }
                    : undefined
                }
                onClose={() => setGroupEditor(undefined)}
                onSaved={(id) => {
                  setGroupEditor(undefined);
                  setSelectedGroup(id);
                }}
                onDeleted={(id) => {
                  setGroupEditor(undefined);
                  if (selectedGroup === id) setSelectedGroup('');
                  groupDrafts.remove(id);
                }}
              />
            )}
          </Presence>
          <Presence>
            {sessionEditor && state.bots.some((item) => item.id === sessionEditor.botId) && (
              <WorkSessionEditor
                key={
                  (sessionEditor.sessionId || 'new:' + sessionEditor.botId) + (sessionEditor.deleting ? ':delete' : '')
                }
                bot={state.bots.find((item) => item.id === sessionEditor.botId)!}
                bots={sessionEditor.choose ? sessionBots : undefined}
                session={state.workSessions?.find((item) => item.id === sessionEditor.sessionId)}
                deleting={sessionEditor.deleting}
                workspaceDir={
                  sessionEditor.sessionId
                    ? state.conversationWorkspaces?.['session:' + sessionEditor.sessionId]
                    : undefined
                }
                onClose={() => setSessionEditor(undefined)}
                onCreated={(item) => {
                  setSessionEditor(undefined);
                  openSession(item);
                }}
                onDeleted={(item) => {
                  setSessionEditor(undefined);
                  drafts.remove('session:' + item.id);
                  if (selectedSession === item.id) setSelectedSession('');
                }}
              />
            )}
          </Presence>
          <Presence>
            {archivedOf && state.bots.some((item) => item.id === archivedOf) && (
              <ArchivedSessions
                bot={state.bots.find((item) => item.id === archivedOf)!}
                sessions={(state.workSessions || []).filter((item) => item.botId === archivedOf && item.archivedAt)}
                busy={busy}
                onOpen={(item) => {
                  setArchivedOf('');
                  openSession(item);
                }}
                onRestore={(item) => void act(() => window.aelion.updateWorkSession({ id: item.id, archived: false }))}
                onClose={() => setArchivedOf('')}
              />
            )}
          </Presence>
          <PeerNotifications view={state.peers} bots={state.bots} onView={openPrivateChat} />
          <Presence>
            {peerPanel && (
              <PrivateChatWindow
                designer={state.designer}
                panel={peerPanel}
                view={state.peers}
                bots={state.bots}
                avatarActivities={avatarActivities}
                runs={state.runs}
                messages={state.messages}
                onNavigate={setPeerPanel}
                onClose={() => setPeerPanel(undefined)}
              />
            )}
          </Presence>
          <Presence>
            {groupMenu && state.groups?.rooms.some((room) => room.id === groupMenu.id) && (
              <GroupContextMenu
                anchor={groupMenu}
                name={state.groups.rooms.find((room) => room.id === groupMenu.id)!.name}
                onSettings={() => {
                  setGroupMenu(undefined);
                  setGroupEditor(groupMenu.id);
                }}
                onExport={() => exportChat({ kind: 'group', id: groupMenu.id })}
                onClose={() => setGroupMenu(undefined)}
              />
            )}
          </Presence>
          <Presence>
            {botMenu && menuBot && menuSession && (
              <SessionContextMenu
                anchor={botMenu}
                name={menuSession.name}
                archived={Boolean(menuSession.archivedAt)}
                onEdit={() => {
                  setBotMenu(undefined);
                  setSessionEditor({ botId: menuSession.botId, sessionId: menuSession.id });
                }}
                onFork={() => forkChat(menuSession.botId, menuSession.id)}
                onExport={() => exportChat({ kind: 'bot', id: menuSession.botId, sessionId: menuSession.id })}
                onArchive={() => {
                  setBotMenu(undefined);
                  void act(() =>
                    window.aelion.updateWorkSession({ id: menuSession.id, archived: !menuSession.archivedAt }),
                  );
                }}
                onDelete={() => {
                  setBotMenu(undefined);
                  setSessionEditor({ botId: menuSession.botId, sessionId: menuSession.id, deleting: true });
                }}
                onClose={() => setBotMenu(undefined)}
              />
            )}
          </Presence>
          <Presence>
            {botMenu && menuBot && !botMenu.sessionId && (
              <BotContextMenu
                anchor={botMenu}
                name={menuBot.name}
                canDelete={!state.runs.some((run) => run.botId === menuBot.id && run.status === 'running')}
                onEdit={() => editBot(menuBot)}
                onDelete={() => {
                  setDeletingId(menuBot.id);
                  setBotMenu(undefined);
                  setModal('delete-bot');
                }}
                onPrivateChats={() => openPrivateChat({ ownerId: menuBot.id })}
                onNewSession={() => {
                  setBotMenu(undefined);
                  setSessionEditor({ botId: menuBot.id });
                }}
                onFork={() => forkChat(menuBot.id)}
                onExport={() => exportChat({ kind: 'bot', id: menuBot.id })}
                onExportBot={() => {
                  setBotMenu(undefined);
                  setBotTransfer({ kind: 'export', bot: menuBot });
                }}
                onArchived={
                  state.workSessions?.some((item) => item.botId === menuBot.id && item.archivedAt)
                    ? () => {
                        setBotMenu(undefined);
                        setArchivedOf(menuBot.id);
                      }
                    : undefined
                }
                onClose={() => setBotMenu(undefined)}
              />
            )}
          </Presence>
          <Presence>
            {modal && (
              <AppModals
                modal={modal}
                setModal={setModal}
                closeModal={closeModal}
                act={act}
                busy={busy}
                state={state}
                bot={bot}
                computer={computer}
                profileForm={
                  (modal === 'new' || modal === 'profile') && (
                    <BotProfileForm
                      modal={modal}
                      state={state}
                      profile={profile}
                      busy={busy}
                      onSave={() => void act(() => saveProfile())}
                      onCancel={() => setModal(null)}
                      onImportBot={() =>
                        void act(async () => {
                          const preview = await window.aelion.pickBotFile();
                          if (!preview) return;
                          setModal(null);
                          setBotTransfer({ kind: 'import', preview });
                        })
                      }
                    />
                  )
                }
                deletingBot={deletingBot}
                removeBot={removeBot}
                settingsTab={settingsTab}
                setSettingsTab={setSettingsTab}
                scope={scope}
                setScope={setScope}
                appearance={appearance}
                command={command}
                setCommand={setCommand}
                output={output}
                setOutput={setOutput}
                screen={screen}
                openPreview={files.openPreview}
                setToast={setToast}
                vncTeaching={teaching.vncBridge}
              />
            )}
          </Presence>
          <Presence>
            {teaching.phase === 'setup' && teaching.context && (
              <TeachingDialog
                botName={teaching.context.botName}
                hostWindows={teaching.hostWindows}
                loadingWindows={teaching.loadingWindows}
                vmReady={vmReady}
                desktopAvailable={desktopAvailable}
                speechAvailable={speechInputAvailable}
                onRefreshWindows={() => void teaching.refreshHostWindows()}
                onOpenSettings={(tab) => openSettings(tab)}
                onOpenComputerSetup={() => setModal('computer-setup')}
                onStart={(options) => void teaching.start(options)}
                onClose={teaching.closeSetup}
              />
            )}
          </Presence>
          <Presence>
            {(teaching.phase === 'recording' || teaching.phase === 'finishing') && (
              <TeachingBar
                finishing={teaching.phase === 'finishing'}
                target={teaching.session?.target || 'host'}
                seconds={teaching.seconds}
                stepCount={teaching.stepCount}
                micActive={teaching.micActive}
                micMuted={teaching.micMuted}
                onToggleMute={teaching.toggleMute}
                onFinish={() => void teaching.finish()}
                onCancel={() => void teaching.cancel()}
              />
            )}
          </Presence>
          <Presence>
            {(teaching.phase === 'review' || teaching.phase === 'sending') && teaching.draft && (
              <TeachingReviewDialog
                draft={teaching.draft}
                sending={teaching.phase === 'sending'}
                onSend={(input) => void teaching.sendDraft(input)}
                onDiscard={() => void teaching.cancel()}
              />
            )}
          </Presence>
          <Presence>
            {botTransfer && (
              <BotTransfer
                request={botTransfer}
                onClose={() => setBotTransfer(undefined)}
                onImported={(created) => {
                  setBotTransfer(undefined);
                  setPage('chat');
                  setSelectedGroup('');
                  setSelectedSession('');
                  setSelected(created.id);
                }}
                onNotify={setToast}
              />
            )}
          </Presence>
          <Presence>
            {state.browser?.pairing && !(modal === 'settings' && settingsTab === 'browser') && (
              <BrowserPairingDialog pairing={state.browser.pairing} onNotify={setToast} />
            )}
          </Presence>
          <Presence>
            {!modal && state.whatsNew && (
              <WhatsNew
                from={state.whatsNew.from}
                version={state.whatsNew.version}
                onClose={() => void window.aelion.dismissWhatsNew().catch(() => {})}
              />
            )}
          </Presence>
        </div>
      </BotAvatarProvider>
    </PreviewScopeProvider>
  );
}
