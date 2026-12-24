import { useMemo, useRef, useState } from 'react';
import type { Bot, Snapshot, WorkSession } from '../../shared/types/core';
import type { GroupSummary } from '../../shared/types/group-types';
import type { ConversationSearchHit } from '../../shared/chat/conversation-search';
import type { BotPalette } from '../../shared/chat/bot-colors';
import { previewFeedbackDisplay } from '../../shared/preview/preview-feedback';
import { attachmentSummary } from '../../shared/types/attachment-types';
import { friendlyError, readableContent } from '../../shared/chat/activity';
import type { BotActivities } from '../bots/bot-activity';
import type { BotMenuAnchor } from '../bots/BotContextMenu';
import { GroupAvatar } from '../group/GroupAvatar';
import { ProfileAvatar, type SettingsTab } from '../settings/SettingsWindow';
import { Avatar } from '../ui/Avatar';
import { time } from '../ui/format';
import { Icon } from '../ui/Icon';
import { useListMotion } from '../ui/motion';
import { Presence } from '../ui/Presence';
import { conversationRows, type SessionRow } from './conversation-list';
import { SidebarSearchResults } from './SidebarSearchResults';
import { SidebarUpdate } from './SidebarUpdate';
import { SidebarBudget } from './SidebarBudget';
import { useI18n } from '../i18n';
import './work-sessions.css';

const COLLAPSED_KEY = 'aelion-folded-sessions';
const readCollapsed = () => {
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
    return new Set<string>(Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set<string>();
  }
};

export function Sidebar({
  state,
  page,
  group,
  bot,
  session,
  query,
  onQuery,
  avatarActivities,
  botMenu,
  newMenu,
  newBotPalette,
  onToggleNewMenu,
  onNewBot,
  onNewGroup,
  onNewSession,
  onOpenGroup,
  onSelectBot,
  onSelectSession,
  onSessionMenu,
  onBotMenu,
  onGroupMenu,
  groupMenuId,
  onOpenHit,
  onPlugins,
  onSettings,
}: {
  state: Snapshot;
  page: 'chat' | 'plugins';
  group?: GroupSummary;
  bot?: Bot;
  /** The open work session of `bot`; absent while its main chat is open. */
  session?: WorkSession;
  query: string;
  onQuery: (value: string) => void;
  avatarActivities: BotActivities;
  botMenu?: BotMenuAnchor;
  newMenu: boolean;
  newBotPalette: BotPalette;
  onToggleNewMenu: () => void;
  onNewBot: () => void;
  onNewGroup: () => void;
  /** Absent while no Bot can have work sessions. */
  onNewSession?: () => void;
  onOpenGroup: (id: string) => void;
  onSelectBot: (id: string) => void;
  onSelectSession: (session: WorkSession) => void;
  /** Opens a work session's menu: at the pointer, or below the row when `x` is absent. */
  onSessionMenu: (session: WorkSession, trigger: HTMLButtonElement, x?: number, y?: number) => void;
  onBotMenu: (target: Bot, trigger: HTMLButtonElement, x?: number, y?: number) => void;
  onGroupMenu: (target: GroupSummary, trigger: HTMLButtonElement, x?: number, y?: number) => void;
  /** The group whose menu is open. */
  groupMenuId?: string;
  /** Opens the chat a found message is in, at that message. */
  onOpenHit: (hit: ConversationSearchHit) => void;
  onPlugins: () => void;
  onSettings: (tab?: SettingsTab) => void;
}) {
  const { t } = useI18n();
  const requests = state.interactions || [];
  // Scans every message: recomputed only when the bots, messages, runs, groups or sessions changed.
  const rows = useMemo(
    () => conversationRows(state.bots, state.messages, state.groups?.rooms || [], state.runs, state.workSessions || []),
    [state.bots, state.messages, state.groups?.rooms, state.runs, state.workSessions],
  );
  // A conversation that gets a message glides up to its new place.
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list, rows.map((row) => (row.kind === 'group' ? row.group.id : row.bot.id)).join());
  const runSession = (runId: string) => state.runs.find((run) => run.id === runId)?.sessionId;
  // Bots whose sessions are folded away; remembered on this computer only.
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggleSessions = (botId: string) =>
    setCollapsed((value) => {
      const next = new Set(value);
      if (!next.delete(botId)) next.add(botId);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  const search = query.trim().toLowerCase();
  // The search field stays away until asked for; it also stays while it holds a query.
  const [searching, setSearching] = useState(false),
    searchShown = searching || Boolean(query);
  // What a chat's row says under its name: what waits on the user, what it is doing, or its last message.
  const preview = (botId: string, sessionId: string | undefined, last: SessionRow['last']) => {
    const pending = requests.find((request) => request.botId === botId && runSession(request.runId) === sessionId);
    const active = state.runs.some(
      (run) => run.botId === botId && run.status === 'running' && run.sessionId === sessionId,
    );
    const introducing = (!sessionId && state.greetingBotIds?.includes(botId)) || false;
    const lastRun = last?.runId ? state.runs.find((run) => run.id === last.runId) : undefined;
    const text = pending
      ? pending.kind === 'host_permission'
        ? pending.approval?.phase === 'reviewing'
          ? t('审核模型正在审核操作')
          : t('等待你的本机操作许可')
        : pending.kind === 'vault_input'
          ? t('等待你安全录入')
          : pending.kind === 'vault_use'
            ? t('等待你授权使用凭据')
            : pending.kind === 'user_input'
              ? t('等待你的回答')
              : t('等待人工接管')
      : active
        ? t('正在工作…')
        : introducing
          ? t('正在打招呼…')
          : lastRun?.status === 'failed' || lastRun?.status === 'interrupted'
            ? friendlyError(lastRun.error || '').title
            : lastRun?.groupUpdated
              ? t('已接收新的群消息')
              : lastRun?.status === 'cancelled'
                ? t('已停止，工作记录已保留')
                : readableContent(
                    (last ? previewFeedbackDisplay(last).content : '') || attachmentSummary(last?.attachments),
                  ).replace(/[#*`]/g, '');
    return { text, pending: Boolean(pending), active: active || introducing };
  };
  return (
    <aside className="sidebar">
      <div className="sidebar-top drag">
        <button
          className="icon-button"
          aria-label={t('搜索')}
          aria-expanded={searchShown}
          onClick={() => {
            if (searchShown) onQuery('');
            setSearching(!searchShown);
          }}
        >
          <Icon name="search" size={17} />
        </button>
        <div className="new-menu-anchor no-drag">
          <button
            className="icon-button"
            aria-label={t('新建')}
            aria-haspopup="menu"
            aria-expanded={newMenu}
            onClick={onToggleNewMenu}
          >
            <Icon name="plus" size={17} />
          </button>
          <Presence>
            {newMenu && (
              <div className="new-conversation-menu" role="menu">
                <button role="menuitem" onClick={onNewBot}>
                  <span className="new-bot-icon" aria-hidden="true">
                    <Avatar bot={{ name: t('新 Bot'), ...newBotPalette }} size={20} />
                  </span>
                  {t('新建 Bot')}
                </button>
                <button role="menuitem" onClick={onNewGroup}>
                  <Icon name="message" size={20} />
                  {t('创建群聊')}
                </button>
                {onNewSession && (
                  <button role="menuitem" onClick={onNewSession}>
                    <Icon name="folder" size={20} />
                    {t('新建工作会话')}
                  </button>
                )}
              </div>
            )}
          </Presence>
        </div>
      </div>
      {searchShown && (
        <label className="search">
          <Icon name="search" size={16} />
          <input
            autoFocus
            placeholder={t('搜索')}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                onQuery('');
                setSearching(false);
              }
            }}
          />
        </label>
      )}
      <div ref={list} className="bot-list conversation-list" role="region" aria-label={t('会话列表')}>
        {rows
          .filter(
            (row) =>
              (row.kind === 'bot' ? row.bot.name : row.group.name).toLowerCase().includes(search) ||
              (row.kind === 'bot' && row.sessions.some((item) => item.session.name.toLowerCase().includes(search))),
          )
          .map((row) => {
            if (row.kind === 'group') {
              const room = row.group;
              return (
                <button
                  key={`group:${room.id}`}
                  className={`bot-item group-item ${group?.id === room.id ? 'selected' : ''}`}
                  data-group-id={room.id}
                  aria-haspopup="menu"
                  aria-expanded={groupMenuId === room.id}
                  onClick={() => onOpenGroup(room.id)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onGroupMenu(room, event.currentTarget, event.clientX || undefined, event.clientY || undefined);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                      event.preventDefault();
                      onGroupMenu(room, event.currentTarget);
                    }
                  }}
                >
                  <GroupAvatar group={room} activities={avatarActivities} />
                  <span className="bot-copy">
                    <span className="bot-line">
                      <strong>{room.name}</strong>
                      <small>{time(row.time)}</small>
                    </span>
                    <span className="bot-preview">
                      {room.activities?.length
                        ? t('{count} 位成员正在处理…', { count: room.activities.length })
                        : room.preview}
                    </span>
                  </span>
                  {room.unread > 0 && <span className="group-unread">{room.unread > 99 ? '99+' : room.unread}</span>}
                </button>
              );
            }
            const { bot: item, last } = row;
            const main = preview(item.id, undefined, last);
            // The avatar shows the Bot busy wherever it works; the row's text is about its main chat.
            const busy = main.active || state.runs.some((run) => run.botId === item.id && run.status === 'running'),
              needsUser = requests.some((request) => request.botId === item.id);
            // Archived sessions stay out of the list until searched for, or while one is open.
            const sessions = row.sessions.filter((entry) =>
              search
                ? entry.session.name.toLowerCase().includes(search)
                : !entry.session.archivedAt || session?.id === entry.session.id,
            );
            // A folded Bot still shows the session that is open, so the selection never hides.
            const folded = !search && collapsed.has(item.id),
              shown = folded ? sessions.filter((entry) => session?.id === entry.session.id) : sessions,
              states = new Map(
                sessions.map((entry) => [entry.session.id, preview(item.id, entry.session.id, entry.last)]),
              ),
              hiddenStates = sessions
                .filter((entry) => !shown.includes(entry))
                .map((entry) => states.get(entry.session.id)!),
              hiddenBusy = hiddenStates.some((value) => value.active),
              hiddenNeedsUser = hiddenStates.some((value) => value.pending);
            return (
              <div className={`bot-entry ${sessions.length ? 'has-sessions' : ''}`} key={`bot:${item.id}`}>
                <div className="bot-head">
                  <button
                    className={`bot-item ${!group && !session && bot?.id === item.id ? 'selected' : ''}`}
                    data-bot-id={item.id}
                    aria-haspopup="menu"
                    aria-expanded={botMenu?.id === item.id && !botMenu.sessionId}
                    onClick={() => onSelectBot(item.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      onBotMenu(item, event.currentTarget, event.clientX || undefined, event.clientY || undefined);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        onBotMenu(item, event.currentTarget);
                      }
                    }}
                  >
                    <Avatar bot={item} size={36} activity={avatarActivities[item.id]} />
                    <span className="bot-copy">
                      <span className="bot-line">
                        <strong>{item.name}</strong>
                        <small>{last ? time(last.time) : ''}</small>
                      </span>
                      <span className="bot-preview">{main.text}</span>
                    </span>
                    {busy && <span className={`bot-working ${needsUser ? 'needs-user' : ''}`} />}
                  </button>
                  {sessions.length > 0 && (
                    <button
                      className={`session-toggle ${folded ? '' : 'is-open'}`}
                      aria-expanded={!folded}
                      aria-label={t('{name} 的工作会话', { name: item.name })}
                      title={t('{name} 的工作会话', { name: item.name })}
                      disabled={Boolean(search)}
                      onClick={() => {
                        // Folding away the open session goes to the Bot's main chat.
                        if (!folded && page === 'chat' && !group && session?.botId === item.id) onSelectBot(item.id);
                        toggleSessions(item.id);
                      }}
                    >
                      <Icon name="folder" size={13} />
                      <span>{sessions.length}</span>
                      {(hiddenBusy || hiddenNeedsUser) && (
                        <span className={`session-working ${hiddenNeedsUser ? 'needs-user' : ''}`} />
                      )}
                      <Icon name="chevron" size={12} />
                    </button>
                  )}
                </div>
                {shown.length > 0 && (
                  <div className="session-list" role="group" aria-label={t('{name} 的工作会话', { name: item.name })}>
                    {shown.map(({ session: entry, time: entryTime }) => {
                      const status = states.get(entry.id)!;
                      return (
                        <button
                          key={entry.id}
                          className={`session-item ${!group && session?.id === entry.id ? 'selected' : ''} ${entry.archivedAt ? 'is-archived' : ''}`}
                          data-session-id={entry.id}
                          title={entry.name}
                          aria-haspopup="menu"
                          aria-expanded={botMenu?.sessionId === entry.id}
                          onClick={() => onSelectSession(entry)}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            onSessionMenu(
                              entry,
                              event.currentTarget,
                              event.clientX || undefined,
                              event.clientY || undefined,
                            );
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                              event.preventDefault();
                              onSessionMenu(entry, event.currentTarget);
                            }
                          }}
                        >
                          <Icon name={entry.connector ? 'message' : 'folder'} size={14} />
                          <span className="session-name">{entry.name}</span>
                          {status.active || status.pending ? (
                            <span
                              className={`session-working ${status.pending ? 'needs-user' : ''}`}
                              role="img"
                              aria-label={status.text}
                              title={status.text}
                            />
                          ) : (
                            <small>{time(entryTime)}</small>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        <SidebarSearchResults query={query} state={state} onOpen={onOpenHit} />
      </div>
      <div className="sidebar-bottom">
        <button className="sidebar-link sidebar-user" aria-label={t('设置')} onClick={() => onSettings()}>
          <ProfileAvatar name={state.userProfile?.displayName} size={32} />
          <span>{state.userProfile?.displayName.trim() || t('设置')}</span>
        </button>
        <SidebarBudget spending={state.spending} onOpen={() => onSettings('usage')} />
        <SidebarUpdate update={state.updates} onOpen={() => onSettings('about')} />
        <button
          className="icon-button"
          aria-label={t('插件')}
          title={t('插件')}
          aria-current={page === 'plugins' ? 'page' : undefined}
          onClick={onPlugins}
        >
          <Icon name="plugin" size={17} />
        </button>
      </div>
    </aside>
  );
}
