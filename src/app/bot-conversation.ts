import type { Bot, ChatMessage, RunRecord, Snapshot } from '../../shared/types/core';
import { conversationTimeline } from '../../shared/chat/activity';
import { requestMetrics } from '../../shared/chat/request-metrics';
import { firstDeliveries } from '../../shared/types/attachment-types';
import { isPrivatePeerOrigin } from '../../shared/types/peer-types';
import { messagesByConversation } from './conversation-index';

const NO_MESSAGES: ChatMessage[] = [];
/** What follows from a chat's messages alone, kept while they stay the same: other chats change at the same time. */
const views = new WeakMap<ChatMessage[], ReturnType<typeof conversationView>>();
function conversationView(own: ChatMessage[], runsById: Map<string, RunRecord>) {
  const messages = own.filter(
      (message) =>
        message.audience === 'user' || !message.runId || !isPrivatePeerOrigin(runsById.get(message.runId)?.peerOrigin),
    ),
    runMessages = new Map<string, ChatMessage[]>();
  for (const message of messages)
    if (message.runId) {
      const list = runMessages.get(message.runId) || [];
      list.push(message);
      runMessages.set(message.runId, list);
    }
  return {
    messages,
    runMessages,
    /** Messages shown with fewer attachments than they hold (see firstDeliveries). */
    shown: firstDeliveries(messages),
    timeline: conversationTimeline(messages),
  };
}

/**
 * What one of the selected bot's chats shows, derived from the state: its main chat, or the work session
 * `sessionId`. Live replies are not part of it: they change many times a second and are read where they are shown
 * (useStreamingReplies).
 */
export function botConversation(state: Snapshot | undefined, bot: Bot | undefined, sessionId?: string) {
  const currentModel = bot ? state?.botModels?.[bot.id] || state?.model : state?.model;
  const runsById = new Map<string, RunRecord>((state?.runs || []).map((run) => [run.id, run]));
  const own = (state && bot && messagesByConversation(state.messages).get(sessionId || bot.id)) || NO_MESSAGES;
  let view = views.get(own);
  if (!view) views.set(own, (view = conversationView(own, runsById)));
  const botRuns = (state?.runs || []).filter(
    (run) =>
      run.botId === bot?.id &&
      run.sessionId === sessionId &&
      !isPrivatePeerOrigin(run.peerOrigin) &&
      !run.groupOrigin &&
      !run.retracted,
  );
  const lastContext = botRuns.filter((run) => run.contextOverview).at(-1)?.contextOverview;
  const runIds = new Set(botRuns.map((run) => run.id)),
    latestRequest = (state?.modelUsage || [])
      .filter((record) => record.runId && runIds.has(record.runId) && (record.purpose || 'foreground') === 'foreground')
      .at(-1),
    latestRequestMetrics = latestRequest && !latestRequest.error ? requestMetrics(latestRequest) : undefined;
  const latestRun = botRuns.at(-1);
  // Busy in this chat: running here, or input waiting here (also while the Bot finishes work in another chat).
  const running = Boolean(
    state?.runs.some(
      (run) => run.botId === bot?.id && run.status === 'running' && !run.groupOrigin && run.sessionId === sessionId,
    ) ||
    (currentModel?.model && own.some((message) => message.inputState === 'queued')),
  );
  const greeting = (!sessionId && state?.greetingBotIds?.includes(bot?.id || '')) || false;
  const requests = state?.interactions || [];
  // A request waiting on the user in this chat (not in the Bot's other chats or groups).
  const ownRequests = requests.filter((request) => {
    const run = runsById.get(request.runId);
    return request.botId === bot?.id && !run?.groupOrigin && run?.sessionId === sessionId;
  });
  const waiting = ownRequests[0];
  return {
    currentModel,
    ...view,
    runsById,
    lastContext,
    requestMetrics: latestRequestMetrics,
    latestRun,
    running,
    greeting,
    requests,
    ownRequests,
    waiting,
  };
}

export type BotConversationData = ReturnType<typeof botConversation>;
