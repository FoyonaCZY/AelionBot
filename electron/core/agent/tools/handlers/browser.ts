import { AppError } from '../../../../../shared/errors';
import type { ToolHandler } from '../context';

export const BROWSER_HANDLERS: Record<string, ToolHandler> = {
  browser: ({ bot, args, signal, runId, workspace, deps }) => {
    if (!deps.browser) throw new AppError('browser.unavailable', '浏览器控制不可用');
    return deps.browser.execute(bot.id, runId, args, signal, workspace);
  },
};
