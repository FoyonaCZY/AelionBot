import type { Bot, ChatMessage, RunRecord, WorkSession } from '../../shared/types/core';
import type { GroupSummary } from '../../shared/types/group-types';
import { isPrivatePeerOrigin } from '../../shared/types/peer-types';
import { messagesByConversation } from './conversation-index';

const timestamp = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
};
const later = (a: string, b?: string) => (b && timestamp(b) > timestamp(a) ? b : a);

/** The message a chat's row shows, kept while the chat's messages stay the same. */
const latest = new WeakMap<ChatMessage[], { message?: ChatMessage }>();
function latestShown(list: ChatMessage[] | undefined, privateRuns: Set<string>) {
  if (!list) return;
  const known = latest.get(list);
  if (known) return known.message;
  let message: ChatMessage | undefined,
    at = 0;
  // From the end, where it nearly always is: an earlier message only counts when it is strictly newer.
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    if (
      item.role === 'tool' ||
      item.reaction ||
      (!item.content.trim() && !item.attachments?.length) ||
      (privateRuns.has(item.runId || '') && item.audience !== 'user')
    )
      continue;
    const time = timestamp(item.time);
    if (!message || time > at) {
      message = item;
      at = time;
    }
  }
  latest.set(list, { message });
  return message;
}

/** A work session in the list, under its Bot: the last message shown for it and when it was last active. */
export type SessionRow = { session: WorkSession; last?: ChatMessage; time: string };

/**
 * Bots in the list, the most recently active first. A Bot's row shows its main chat; its work sessions sit under it
 * and keep it up the list while they are active (archived ones do not).
 */
export function botConversationRows(
  bots: Bot[],
  messages: ChatMessage[],
  runs: RunRecord[] = [],
  sessions: WorkSession[] = [],
) {
  const privateRuns = new Set(runs.filter((run) => isPrivatePeerOrigin(run.peerOrigin)).map((run) => run.id));
  const chats = messagesByConversation(messages);
  return bots
    .map((bot, index) => {
      const last = latestShown(chats.get(bot.id), privateRuns);
      const own: SessionRow[] = sessions
        .filter((session) => session.botId === bot.id)
        .map((session) => {
          const sessionLast = latestShown(chats.get(session.id), privateRuns);
          return { session, last: sessionLast, time: later(session.updatedAt, sessionLast?.time) };
        })
        .sort((a, b) => timestamp(b.time) - timestamp(a.time));
      const time = own
        .filter((row) => !row.session.archivedAt)
        .reduce((value, row) => later(value, row.time), last?.time || bot.createdAt);
      return { bot, last, sessions: own, time, index };
    })
    .sort((a, b) => timestamp(b.time) - timestamp(a.time) || a.index - b.index);
}

type ConversationRow = (
  { kind: 'bot'; bot: Bot; last?: ChatMessage; sessions: SessionRow[] } | { kind: 'group'; group: GroupSummary }
) & {
  time: string;
};

export function conversationRows(
  bots: Bot[],
  messages: ChatMessage[],
  groups: GroupSummary[] = [],
  runs: RunRecord[] = [],
  sessions: WorkSession[] = [],
): ConversationRow[] {
  const rows: ConversationRow[] = [
    ...botConversationRows(bots, messages, runs, sessions).map(({ bot, last, sessions, time }) => ({
      kind: 'bot' as const,
      bot,
      last,
      sessions,
      time,
    })),
    ...groups.map((group) => ({ kind: 'group' as const, group, time: group.updatedAt })),
  ];
  return rows.sort((a, b) => timestamp(b.time) - timestamp(a.time));
}
