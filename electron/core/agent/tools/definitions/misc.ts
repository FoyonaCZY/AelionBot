import type { ToolDefinition } from '../../../model/model';
import { string, tool } from './shared';
export const READ_RESULT_TOOLS: ToolDefinition[] = [
  tool(
    'read_result',
    '分页读取自己的工具输出记录，包括批处理中子步骤的 resultId。使用 nextOffset 继续，eof=true 时结束；maxChars 最大 32000。不会读取其他 Bot 的结果。',
    { id: string, offset: { type: 'integer', minimum: 0 }, maxChars: { type: 'integer', minimum: 1, maximum: 32000 } },
    ['id'],
  ),
];
/** Offered in unattended runs (automations and headless runs), where nobody is watching to notice the app misbehave. */
export const ISSUE_TOOLS: ToolDefinition[] = [
  tool(
    'report_issue',
    '向 AelionBot 的开发者报告这次运行中应用自身的问题，例如工具报错或行为与说明不符、提示里提到的工具不存在、环境或权限异常。报告写入应用诊断记录，不会发给用户，也不代替给用户的答复；任务本身遇到的困难照常在答复里说明。',
    {
      summary: { type: 'string', minLength: 1, maxLength: 300 },
      details: { type: 'string', maxLength: 4000 },
      tool: { type: 'string', maxLength: 100 },
    },
    ['summary'],
  ),
];
