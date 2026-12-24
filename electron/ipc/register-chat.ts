import { resumableRun } from '../core/agent/resume-run';
import { regenerateAnswer, retractInput } from '../core/agent/retract-input';
import { markMessage } from '../core/agent/message-marks';
import type { IpcContext } from './context';
import { AppError } from '../../shared/errors';

export function registerChat(ctx: IpcContext) {
  const { handle } = ctx;
  handle('compactContext', (input) => {
    const botId = String(input?.botId || ''),
      focus = typeof input?.focus === 'string' ? input.focus.slice(0, 1000) : '',
      sessionId = typeof input?.sessionId === 'string' ? input.sessionId : undefined;
    ctx.store.bot(botId);
    if (sessionId && !ctx.store.data.workSessions?.some((s) => s.id === sessionId && s.botId === botId))
      throw new AppError('session.not_found', '工作会话不存在');
    return ctx.generalHarness.compactContext(botId, focus, sessionId);
  });
  handle('send', (input) => {
    if (!input || typeof input.botId !== 'string' || typeof input.message !== 'string') throw new Error('无效消息');
    for (const id of [input.designSessionId, input.openDesignSessionId])
      if (id) ctx.designStore.get(String(id), input.botId, { kind: 'bot', id: input.botId });
    return ctx.chatPins!.send(input);
  });
  handle('resumeChat', (input) => {
    if (typeof input?.botId !== 'string' || typeof input.runId !== 'string') throw Error('恢复任务参数无效');
    const run = resumableRun(ctx.store, input.botId, input.runId),
      lane = run.sessionId ?? null;
    if (ctx.harness.isRunning(input.botId, lane) || ctx.chatPins?.hasPending(input.botId, lane))
      throw Error('Bot 正在处理消息，请稍后继续');
    ctx.greetings?.cancel(input.botId);
    if (run.groupOrigin) ctx.groupChats!.retryRun(run);
    else if (run.peerOrigin) ctx.peerChats!.retryRun(run);
    else
      void ctx.harness.resume(input.botId, input.runId).catch((error) => {
        ctx.store.message(input.botId, 'event', (error as Error).message);
        ctx.changed();
      });
    ctx.changed();
  });
  handle('pinChat', (input) => ctx.chatPins!.pin(input));
  handle('markMessage', (input) => {
    if (markMessage(ctx.store, input)) ctx.changed();
  });
  // Stops the work of the chat it is pressed in: the Bot's main chat (with its group and delegated work), or one
  // work session. The Bot's other chats keep working.
  /** Stops the run in one chat, with the group and delegated work of the main chat's. */
  const stop = (botId: string, lane: string | null) => {
    const run = ctx.store.data.runs.find(
      (run) => run.botId === botId && run.status === 'running' && (run.sessionId ?? null) === lane,
    );
    if (run && !lane) {
      ctx.peerChats?.cancelRun(run);
      ctx.groupChats?.cancelRun(run);
    }
    ctx.harness.cancel(botId, lane);
  };
  handle('cancel', (id, session) => {
    const botId = String(id),
      lane = typeof session === 'string' ? session : null;
    ctx.chatPins?.cancel(botId, lane);
    stop(botId, lane);
  });
  handle('retractChat', (input) => {
    const queue = ctx.chatPins!;
    return retractInput(
      {
        store: ctx.store,
        stop,
        isRunning: (botId, lane) => ctx.harness.isRunning(botId, lane),
        hold: (botId, sessionId, work) => queue.hold(botId, sessionId, work),
        forgetSuperseded: (botId, sessionId, runId) => queue.forgetSuperseded(botId, sessionId, runId),
        summarizedThrough: (botId, scopeKey) => ctx.cognition.context.summarizedThrough(botId, scopeKey),
        changed: ctx.changed,
      },
      input,
    );
  });
  handle('regenerateChat', (input) => {
    const queue = ctx.chatPins!;
    ctx.greetings?.cancel(String(input?.botId));
    return regenerateAnswer(
      {
        store: ctx.store,
        isRunning: (botId, lane) => ctx.harness.isRunning(botId, lane),
        hasPending: (botId, lane) => queue.hasPending(botId, lane),
        hold: (botId, sessionId, work) => queue.hold(botId, sessionId, work),
        forgetSuperseded: (botId, sessionId, runId) => queue.forgetSuperseded(botId, sessionId, runId),
        summarizedThrough: (botId, scopeKey) => ctx.cognition.context.summarizedThrough(botId, scopeKey),
        changed: ctx.changed,
      },
      input,
    );
  });
  handle('readToolResult', (input) => ctx.store.readToolResult(String(input?.botId), String(input?.messageId)));
  handle('readMessages', (ids) => {
    const wanted = new Set(Array.isArray(ids) ? ids.slice(0, 2000) : []);
    return ctx.store.data.messages.filter((message) => wanted.has(message.id));
  });
  handle('setBackgroundLearning', (enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('无效设置');
    ctx.cognition.learning.setEnabled(enabled);
  });
}
