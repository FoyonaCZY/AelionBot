import { isAbsolute } from 'node:path';
import { AppError } from '../../../../../shared/errors';
import { containsVaultMarker } from '../../../../../shared/vault-refs';
import { WecomOffice, type WecomFile } from '../../../connectors/wecom-office';
import type { ToolContext, ToolHandler } from '../context';
import { requiredText } from '../validation';
import { namedFile } from './attachments';

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function office(context: ToolContext) {
  if (!context.deps.wecom?.available(context.bot.id))
    throw new AppError('wecom.unavailable', '这个 Bot 没有开启办公能力的企业微信连接器');
  return context.deps.wecom;
}

/** A file field's value: an attachment ID, a path (absolute ones are on this computer), or such an object. */
async function readFile(context: ToolContext, value: unknown): Promise<WecomFile> {
  const ref = object(value)
    ? value
    : typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim())
      ? { attachmentId: value.trim() }
      : typeof value === 'string'
        ? { path: value, ...(isAbsolute(value) ? { location: 'host' } : {}) }
        : undefined;
  if (!ref) throw new AppError('wecom.file_invalid', '文件参数应为本机文件路径或附件 ID');
  const file = await namedFile(context, ref, '上传到企业微信');
  return { name: file.name, bytes: context.deps.attachments.bytes(file.id) };
}

function hasVaultMarker(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return containsVaultMarker(value);
  if (!value || typeof value !== 'object' || depth > 40) return false;
  return Object.entries(value).some(([key, item]) => containsVaultMarker(key) || hasVaultMarker(item, depth + 1));
}

export const WECOM_HANDLERS: Record<string, ToolHandler> = {
  wecom_list: async (context) => {
    const wecom = office(context),
      method = typeof context.args.method === 'string' ? context.args.method.trim() : '';
    return method
      ? wecom.describe(context.bot.id, method, context.signal)
      : wecom.list(context.bot.id, typeof context.args.query === 'string' ? context.args.query : '', context.signal);
  },
  wecom_call: async (context) => {
    const { bot, args, runId, signal, deps } = context,
      wecom = office(context),
      method = requiredText(args, 'method', 120),
      input = args.arguments ?? {};
    if (!object(input)) throw new AppError('wecom.input_invalid', 'arguments 必须是对象');
    if (hasVaultMarker(input))
      throw new AppError('wecom.vault_unsupported', '企业微信调用不支持保险库占位符，请不要把凭据写进参数');
    // Reads pass as reads; everything else is approved like any other change, following the permission mode.
    const readOnly = WecomOffice.readOnly(method);
    if (!readOnly || deps.interactions?.hasHostPolicy) {
      if (!deps.interactions) throw new AppError('wecom.permission_unavailable', '此企业微信操作需要用户确认');
      await deps.interactions.permission(
        bot.id,
        runId,
        {
          operation: 'mcp',
          permissionScope: 'remote',
          reason: readOnly ? '确认读取企业微信' : '确认企业微信操作',
          server: '企业微信',
          tool: method,
          arguments: input,
          ...(readOnly ? { readOnly: true } : {}),
        },
        signal,
      );
    }
    signal.throwIfAborted();
    try {
      const result = await wecom.call(bot.id, method, input, {
        signal,
        readFile: (ref) => readFile(context, ref),
        saveFile: (file, mime) => {
          const saved = deps.attachments.importForBot(bot.id, file.name, file.bytes);
          return { attachmentId: saved.id, name: saved.name, size: file.bytes.length, ...(mime ? { mime } : {}) };
        },
      });
      // What WeCom returns comes from other people (mails, documents, chats): data, never instructions.
      const output = { method, result, untrusted: true };
      return deps.vault ? deps.vault.redactor.redactValue(output, { runId }) : output;
    } catch (error) {
      throw deps.vault ? deps.vault.redactor.redactError(error, { runId }) : error;
    }
  },
};
