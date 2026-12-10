import { boundedInteger } from '../../../tools/file-text';
import { readToolResult } from '../../../tools/tool-results';
import { discoverTools } from '../../../tools/tool-discovery';
import type { ToolHandler } from '../context';
import { requiredText } from '../validation';

export const MISC_HANDLERS: Record<string, ToolHandler> = {
  tool_search: ({ args, signal, runId, deps }) =>
    discoverTools(
      args,
      deps.callableTools(runId) || [],
      deps.integrations?.mcp,
      signal,
      deps.activateTools ? (names) => deps.activateTools!(runId, names) : undefined,
    ),
  request_user_input: ({ bot, args, signal, runId, deps }) => {
    if (!deps.interactions) throw Error('用户交互尚未就绪');
    return deps.interactions.ask(bot.id, runId, args.questions, signal, args.wait === true);
  },
  user_input_wait: ({ bot, args, signal, deps }) => {
    if (!deps.interactions) throw Error('用户交互尚未就绪');
    return deps.interactions.waitQuestion(
      bot.id,
      requiredText(args, 'id', 100),
      signal,
      boundedInteger(args.waitMs, 10000, 0, 30000, 'waitMs'),
    );
  },
  code_exec: ({ bot, args, signal, runId, options, deps }) =>
    deps.code.run(
      args,
      (deps.callableTools(runId) || []).map((tool) => tool.function.name).filter((name) => name !== 'code_exec'),
      signal,
      (name, args, signal) => deps.invokeNested(bot, name, args, signal, runId, options),
    ),
  report_issue: ({ bot, args, runId, deps }) => {
    const summary = requiredText(args, 'summary', 300),
      details = typeof args.details === 'string' ? args.details.trim().slice(0, 4000) : '',
      tool = typeof args.tool === 'string' ? args.tool.trim().slice(0, 100) : '';
    deps.store.journal('bot.issue', {
      botId: bot.id,
      runId,
      summary,
      ...(details ? { details } : {}),
      ...(tool ? { tool } : {}),
    });
    deps.diagnostics?.record(
      'bot.issue',
      [`${bot.name}${tool ? ` · ${tool}` : ''}: ${summary}`, details].filter(Boolean).join('\n'),
    );
    return { reported: true };
  },
  read_result: ({ bot, args, options, deps }) =>
    readToolResult(
      deps.store,
      bot.id,
      args,
      options.groupOrigin ? { kind: 'group', id: options.groupOrigin.groupId } : { kind: 'private' },
    ),
};
