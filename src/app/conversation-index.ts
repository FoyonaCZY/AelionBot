import type { ChatMessage } from '../../shared/types/core';

let last: { messages: ChatMessage[]; count: number; index: Map<string, ChatMessage[]> } | undefined;
const keyOf = (message: ChatMessage) => message.sessionId || message.botId;

/**
 * The messages of every chat, by work session id, or Bot id for a Bot's main chat. The state's list holds all of
 * them and changes several times a second while a Bot works; the list of a chat that did not change stays the same
 * array here, so whatever is derived from it can be kept.
 */
export function messagesByConversation(messages: ChatMessage[]): ReadonlyMap<string, ChatMessage[]> {
  if (last?.messages === messages) {
    if (last.count === messages.length) return last.index;
    last = undefined;
  }
  const before = last?.messages || [],
    index = new Map(last?.index),
    changed = new Map<string, ChatMessage[]>();
  let same = 0;
  while (same < before.length && same < messages.length && before[same] === messages[same]) same++;
  for (const list of [before, messages])
    for (let i = same; i < list.length; i++)
      if (list[i] !== (list === before ? messages : before)[i]) changed.set(keyOf(list[i]), []);
  if (changed.size) for (const message of messages) changed.get(keyOf(message))?.push(message);
  for (const [key, list] of changed)
    if (list.length) index.set(key, list);
    else index.delete(key);
  last = { messages, count: messages.length, index };
  return index;
}
