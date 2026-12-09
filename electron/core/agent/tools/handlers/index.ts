import { unregisteredTool, type PrefixHandler, type ToolContext, type ToolHandler } from '../context';
import { TOOLS } from '../index';
import { ATTACHMENT_HANDLERS } from './attachments';
import { BROWSER_HANDLERS } from './browser';

import { CHAT_HANDLERS, GROUP_HANDLER } from './chat';
import { COMPUTER_HANDLERS } from './computer';
import { DELEGATION_HANDLERS } from './delegation';
import { DESIGN_HANDLER } from './design';
import { FILE_HANDLERS } from './files';
import { KNOWLEDGE_HANDLERS } from './knowledge';
import { MCP_HANDLER } from './mcp';
import { MEDIA_HANDLERS } from './media';
import { MEMORY_HANDLERS, SKILL_HANDLERS } from './memory';
import { MISC_HANDLERS } from './misc';
import { PLANNING_HANDLERS } from './planning';
import { EXEC_HANDLERS } from './processes';
import { SCHEDULED_HANDLER } from './scheduling';
import { VAULT_HANDLERS } from './vault';
import { VIDEO_STUDIO_HANDLERS } from './video-studio';
import { WEB_HANDLERS } from './web';
import { WIDGET_HANDLERS } from './widgets';
import { WECOM_HANDLERS } from './wecom';
import { AppError } from '../../../../../shared/errors';
import { MCP_NATIVE_PREFIX } from '../../../extensions/mcp-native';

/** Handlers for exact tool names. Names never overlap with a prefix handler (see tests/tool-registry.test.ts). */
export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  ...MEDIA_HANDLERS,
  ...EXEC_HANDLERS,
  ...FILE_HANDLERS,
  ...WEB_HANDLERS,
  ...MISC_HANDLERS,
  ...COMPUTER_HANDLERS,
  ...DELEGATION_HANDLERS,
  ...PLANNING_HANDLERS,
  ...ATTACHMENT_HANDLERS,

  ...CHAT_HANDLERS,
  ...MEMORY_HANDLERS,
  ...SKILL_HANDLERS,
  ...KNOWLEDGE_HANDLERS,
  ...WIDGET_HANDLERS,
  ...VAULT_HANDLERS,
  ...VIDEO_STUDIO_HANDLERS,
  ...BROWSER_HANDLERS,
  ...WECOM_HANDLERS,
};

/** Handlers for tool namespaces, tried in order. */
export const PREFIX_HANDLERS: PrefixHandler[] = [SCHEDULED_HANDLER, GROUP_HANDLER, MCP_HANDLER, DESIGN_HANDLER];

export function dispatchTool(context: ToolContext) {
  const { name } = context;
  if (Object.hasOwn(TOOL_HANDLERS, name)) return TOOL_HANDLERS[name](context);
  // Tools of connected MCP servers, offered under their own names; the MCP handler finds the server.
  if (name.startsWith(MCP_NATIVE_PREFIX)) return MCP_HANDLER.handler(context);
  const prefix = PREFIX_HANDLERS.find((entry) => entry.matches(name));
  if (prefix?.unregistered) return prefix.handler(context);
  if (!TOOLS.some((tool) => tool.function.name === name)) throw new AppError('tool.unknown', '未注册工具');
  if (prefix) return prefix.handler(context);
  throw unregisteredTool(name);
}
