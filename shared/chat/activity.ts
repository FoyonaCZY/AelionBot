import type { ChatMessage, InteractionRequest, RunRecord } from '../types/core';
import type { VaultAccessPolicy, VaultBinding, VaultCategory, VaultSink } from '../types/vault-types';
import { placeQuestionAnswers, readableQuestionAnswer } from './question-answers';
import { isContextCapacityFailure } from './context-issue';
import { currentLanguage, translate } from '../i18n';

export const VAULT_CATEGORY_LABELS: Record<VaultCategory, string> = {
  login: '登录',
  contact: '联系与地址',
  card: '支付卡',
  ssh_key: 'SSH 密钥',
  api_key: 'API 密钥',
  secret: '机密',
};
export const VAULT_POLICY_LABELS: Record<VaultAccessPolicy, string> = {
  auto: '自动使用',
  'auto-when-bound': '绑定匹配时自动',
  'ask-once-per-run': '每次任务询问一次',
  'always-ask': '每次使用询问',
};
export const VAULT_SINK_LABELS: Record<VaultSink, string> = {
  vm_desktop: '工作电脑桌面',
  host_desktop: '本机桌面',
  exec_env: '命令行环境变量',
  exec_file: '临时只读密钥文件',
  exec_inline: '命令行输入',
  python_env: 'Python 环境变量',
  mcp: '外部工具（MCP）',
};
export const VAULT_BINDING_LABELS: Record<VaultBinding['kind'], string> = {
  domain: '域名',
  host: '主机',
  app: '应用',
  mcp: 'MCP 服务',
};

const operations: Record<string, { label: string; active: string; icon: string }> = {
  open_preview: { label: '预览', active: '正在打开预览', icon: 'file' },
  widgets_list: { label: '查看固定小工具', active: '正在查看固定小工具', icon: 'pin' },
  widget_save: { label: '更新固定小工具', active: '正在更新固定小工具', icon: 'pin' },
  execution_list: { label: '核对执行记录', active: '正在核对执行记录', icon: 'check' },
  execution_resolve: { label: '核对问题处理结果', active: '正在核对问题处理结果', icon: 'check' },
  tools_batch: { label: '批量读取资料', active: '正在批量读取资料', icon: 'file' },
  report_issue: { label: '报告应用问题', active: '正在报告应用问题', icon: 'alert' },
  process_start: { label: '启动后台任务', active: '正在启动后台任务', icon: 'terminal' },
  process_list: { label: '查看后台任务', active: '正在查看后台任务', icon: 'clock' },
  process_status: { label: '检查后台任务', active: '正在检查后台任务', icon: 'clock' },
  process_wait: { label: '等待后台任务', active: '正在等待后台任务', icon: 'clock' },
  process_stop: { label: '停止后台任务', active: '正在停止后台任务', icon: 'terminal' },
  terminal_start: { label: '启动终端', active: '正在启动终端', icon: 'terminal' },
  terminal_input: { label: '输入终端内容', active: '正在操作终端', icon: 'terminal' },
  terminal_read: { label: '读取终端输出', active: '正在读取终端输出', icon: 'terminal' },
  terminal_stop: { label: '停止终端', active: '正在停止终端', icon: 'terminal' },
  apply_patch: { label: '修改文件', active: '正在修改文件', icon: 'file' },
  code_exec: { label: '运行工具编排', active: '正在运行工具', icon: 'terminal' },
  request_user_input: { label: '向你提问', active: '等待你的回答', icon: 'message' },
  user_input_wait: { label: '等待回答', active: '等待你的回答', icon: 'message' },
  video_frames: { label: '查看视频画面', active: '正在抽取视频画面', icon: 'file' },
  video_project_create: { label: '创建视频项目', active: '正在创建视频项目', icon: 'film' },
  video_project_inspect: { label: '查看视频项目', active: '正在查看视频项目', icon: 'film' },
  video_asset_import: { label: '导入视频素材', active: '正在导入视频素材', icon: 'video' },
  video_edit: { label: '剪辑视频时间轴', active: '正在剪辑视频时间轴', icon: 'scissors' },
  video_preview_frame: { label: '预览视频画面', active: '正在渲染视频画面', icon: 'camera' },
  video_export: { label: '导出视频', active: '正在导出视频', icon: 'download' },
  video_export_status: { label: '查看导出进度', active: '正在查看导出进度', icon: 'clock' },
  view_image: { label: '查看图片', active: '正在查看图片', icon: 'file' },
  generate_video: { label: '生成视频', active: '正在生成视频', icon: 'file' },
  generate_image: { label: '生成图片', active: '正在生成图片', icon: 'file' },
  tool_search: { label: '查找工具', active: '正在查找工具', icon: 'search' },
  web_read: { label: '阅读网页', active: '正在阅读网页', icon: 'globe' },
  mcp_list_resource_templates: { label: '查找资源模板', active: '正在查找资源模板', icon: 'search' },
  python_session: { label: '处理 Python 数据', active: '正在处理 Python 数据', icon: 'terminal' },
  checkpoint_list: { label: '查看文件版本', active: '正在查看文件版本', icon: 'file' },
  checkpoint_restore: { label: '恢复文件版本', active: '正在恢复文件版本', icon: 'file' },
  skill_patch: { label: '修改技能', active: '正在修改技能', icon: 'book' },
  skill_file_write: { label: '保存技能资料', active: '正在保存技能资料', icon: 'book' },
  skill_manage: { label: '整理技能', active: '正在整理技能', icon: 'book' },
  bot_delegate_task: { label: '委托协作任务', active: '正在委托协作任务', icon: 'message' },
  delegation_status: { label: '查看协作进展', active: '正在查看协作进展', icon: 'message' },
  delegation_receipt: { label: '核对协作成果', active: '正在核对协作成果', icon: 'check' },
  plan_update: { label: '更新计划', active: '正在更新计划', icon: 'file' },
  task_read: { label: '查看计划', active: '正在查看计划', icon: 'file' },
  task_update: { label: '更新计划', active: '正在更新计划', icon: 'file' },
  goal_set: { label: '设置目标', active: '正在设置目标', icon: 'check' },
  goal_read: { label: '查看目标', active: '正在查看目标', icon: 'check' },
  goal_update: { label: '更新目标进度', active: '正在更新目标进度', icon: 'check' },
  host_list_directory: { label: '查看本机目录', active: '正在查看本机目录', icon: 'folder' },
  host_find_files: { label: '查找本机文件', active: '正在查找本机文件', icon: 'search' },
  host_search_files: { label: '搜索本机文件', active: '正在搜索本机文件', icon: 'search' },
  attachment_read: { label: '读取附件', active: '正在读取附件', icon: 'file' },
  attachment_save: { label: '接收附件', active: '正在接收附件', icon: 'file' },
  message_attach: { label: '添加附件', active: '正在添加附件', icon: 'file' },
  automations_list: { label: '查看自动化', active: '正在查看自动化', icon: 'clock' },
  automation_create: { label: '创建自动化', active: '正在创建自动化', icon: 'clock' },
  automation_update: { label: '修改自动化', active: '正在修改自动化', icon: 'clock' },
  automation_delete: { label: '删除自动化', active: '正在删除自动化', icon: 'clock' },
  transcribe_audio: { label: '识别语音', active: '正在识别语音', icon: 'file' },
  text_to_speech: { label: '生成语音', active: '正在生成语音', icon: 'file' },
  chat_pin: { label: '添加 emoji 回应', active: '正在回应', icon: 'message' },
  group_react: { label: '添加群聊 emoji 回应', active: '正在回应', icon: 'message' },
  // Stored runs from before the rename.
  group_pin: { label: '添加群聊 emoji 回应', active: '正在回应', icon: 'message' },
  bots_list: { label: '查找协作伙伴', active: '正在查找协作伙伴', icon: 'bot' },
  bot_send_message: { label: '发送私聊消息', active: '正在发送私聊消息', icon: 'message' },
  bot_read_messages: { label: '查看私聊记录', active: '正在查看私聊记录', icon: 'message' },
  host_execute: { label: '执行本机命令', active: '正在执行本机命令', icon: 'terminal' },
  host_file_read: { label: '读取本机文件', active: '正在读取本机文件', icon: 'file' },
  host_file_write: { label: '写入本机文件', active: '正在写入本机文件', icon: 'file' },
  host_file_patch: { label: '修改本机文件', active: '正在修改本机文件', icon: 'file' },
  request_user_control: { label: '请求人工接管', active: '等待你处理工作电脑', icon: 'computer' },
  computer: { label: '操作电脑', active: '正在操作电脑', icon: 'computer' },
  host_computer: { label: '操作本机应用', active: '正在操作本机应用', icon: 'computer' },
  browser: { label: '操作浏览器', active: '正在操作浏览器', icon: 'globe' },
  computer_execute: { label: '执行命令', active: '正在执行命令', icon: 'terminal' },
  python_execute: { label: '运行代码', active: '正在运行代码', icon: 'terminal' },
  exec_command: { label: '执行命令', active: '正在执行命令', icon: 'terminal' },
  write_stdin: { label: '输入终端内容', active: '正在操作终端', icon: 'terminal' },
  exec_stop: { label: '停止终端', active: '正在停止终端', icon: 'terminal' },
  exec_list: { label: '查看后台任务', active: '正在查看后台任务', icon: 'clock' },
  list_directory: { label: '查看本机目录', active: '正在查看本机目录', icon: 'folder' },
  find_files: { label: '查找本机文件', active: '正在查找本机文件', icon: 'search' },
  search_files: { label: '搜索本机文件', active: '正在搜索本机文件', icon: 'search' },
  file_read: { label: '读取文件', active: '正在读取文件', icon: 'file' },
  file_patch: { label: '修改文件', active: '正在修改文件', icon: 'file' },
  file_write: { label: '保存文件', active: '正在保存文件', icon: 'file' },
  memory: { label: '更新记忆', active: '正在更新记忆', icon: 'book' },
  history_search: { label: '查找历史记录', active: '正在查找历史记录', icon: 'search' },
  history_read: { label: '回查历史内容', active: '正在回查历史内容', icon: 'book' },
  knowledge_search: { label: '检索知识库', active: '正在检索知识库', icon: 'search' },
  skills_list: { label: '查找技能', active: '正在查找合适的技能', icon: 'search' },
  skill_read: { label: '阅读技能', active: '正在阅读技能', icon: 'book' },
  skill_file_read: { label: '读取技能资料', active: '正在读取技能资料', icon: 'book' },
  skill_materialize: { label: '准备技能文件', active: '正在准备技能文件', icon: 'folder' },
  skill_save: { label: '保存技能', active: '正在保存技能', icon: 'book' },
  mcp_list_servers: { label: '查找可用服务', active: '正在查找可用服务', icon: 'globe' },
  mcp_list_tools: { label: '准备外部工具', active: '正在准备外部工具', icon: 'globe' },
  mcp_call: { label: '使用外部工具', active: '正在使用外部工具', icon: 'globe' },
  mcp_list_resources: { label: '查找服务资源', active: '正在查找服务资源', icon: 'search' },
  mcp_read_resource: { label: '读取服务资源', active: '正在读取服务资源', icon: 'file' },
  mcp_list_prompts: { label: '查找提示模板', active: '正在查找提示模板', icon: 'book' },
  mcp_get_prompt: { label: '读取提示模板', active: '正在读取提示模板', icon: 'book' },
  read_result: { label: '核对执行结果', active: '正在核对执行结果', icon: 'check' },
  vault_list: { label: '查看保险库目录', active: '正在查看保险库目录', icon: 'lock' },
  vault_save: { label: '保存到保险库', active: '正在保存到保险库', icon: 'lock' },
  vault_request: { label: '请求安全录入', active: '等待你安全录入', icon: 'lock' },
};
export const toolOperation = (name?: string) => {
  const operation = operations[name || ''] || { label: '执行操作', active: '正在处理', icon: 'terminal' };
  return { ...operation, label: translate(operation.label), active: translate(operation.active) };
};

// Store short display metadata. Command previews are truncated; never keep full code, credentials or raw arguments.
export function describeTool(
  name: string,
  input: Record<string, unknown> = {},
  output?: unknown,
): NonNullable<ChatMessage['activity']> {
  let label = toolOperation(name).label,
    detail = '';
  const result = output && typeof output === 'object' ? (output as Record<string, unknown>) : {};
  const text = (value: unknown) =>
    typeof value === 'string'
      ? value
          .replace(/[\r\n\t]/g, ' ')
          .trim()
          .slice(0, 100)
      : '';
  if (
    [
      'file_read',
      'file_write',
      'file_patch',
      'skill_file_read',
      'host_file_read',
      'host_file_write',
      'host_file_patch',
    ].includes(name)
  )
    detail =
      text(typeof input.path === 'string' ? input.path.replace(/\\/g, '/').split('/').at(-1) : '') +
      (Number.isInteger(input.startLine) ? ` · 第 ${input.startLine} 行起` : '');
  if (['exec_command', 'host_execute', 'computer_execute', 'process_start', 'terminal_start'].includes(name))
    detail = text(input.command);
  if (name === 'apply_patch') {
    const files = [...String(input.patch || '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)]
      .map((match) => text(match[1].replace(/\\/g, '/').split('/').at(-1)))
      .filter(Boolean);
    detail = files.slice(0, 3).join(' · ') + (files.length > 3 ? ` · ${files.length}` : '');
  }
  if (['skill_read', 'skill_save', 'skill_materialize'].includes(name)) detail = text(result.name || input.name);
  if (name === 'mcp_call') detail = text(result.tool || input.name);
  if (name === 'knowledge_search') detail = text(input.query);
  if (name === 'widget_save') detail = text(result.title || input.title);
  if (name === 'bot_send_message') detail = text((result.recipient as Record<string, unknown> | undefined)?.name);
  if (name === 'vault_list') {
    const category = typeof input.category === 'string' ? VAULT_CATEGORY_LABELS[input.category as VaultCategory] : '';
    detail = text(input.query) || text(input.domain) || (category ? translate(category) : '');
  }
  if (name === 'vault_save' || name === 'vault_request') {
    const item = result.item && typeof result.item === 'object' ? (result.item as Record<string, unknown>) : {};
    detail = text(item.title || input.title);
  }
  if (name === 'video_project_create' || name === 'video_project_inspect') {
    const proj =
      result.project && typeof result.project === 'object' ? (result.project as Record<string, unknown>) : {};
    detail = text(result.title || proj.title || input.title || input.projectId);
  }
  if (name === 'video_asset_import') {
    const asset = result.asset && typeof result.asset === 'object' ? (result.asset as Record<string, unknown>) : {};
    const rawPath = typeof input.path === 'string' ? input.path.replace(/\\/g, '/').split('/').at(-1) : '';
    detail = text(asset.name || input.name || rawPath);
  }
  if (name === 'video_edit') {
    const proj =
      result.project && typeof result.project === 'object' ? (result.project as Record<string, unknown>) : {};
    detail = text(proj.title || result.title || input.historyLabel);
  }
  if (name === 'video_preview_frame') {
    detail = text(result.title || input.projectId);
  }
  if (name === 'video_export') {
    const fmt = text(result.format || input.format).toUpperCase();
    detail = [text(result.title), fmt].filter(Boolean).join(' · ');
  }
  if (name === 'video_export_status') {
    const fmt = text(result.format).toUpperCase();
    const pct = typeof result.progress === 'number' ? `${Math.round(result.progress * 100)}%` : '';
    detail = [fmt, pct].filter(Boolean).join(' · ');
  }
  if (name === 'computer') {
    const actions: Record<string, string> = {
      screenshot: '查看电脑画面',
      click: '点击界面',
      double_click: '打开项目',
      move: '移动指针',
      drag: '拖动界面',
      scroll: '滚动页面',
      key: '按下快捷键',
      type: '输入文字',
      open_app: '打开应用',
      batch: '连续操作界面',
    };
    const action = actions[text(input.action || result.action)];
    label = action ? translate(action) : label;
    const apps: Record<string, string> = {
      browser: '浏览器',
      files: '文件管理器',
      editor: '文本编辑器',
      writer: '文档',
      calc: '表格',
      impress: '演示',
      terminal: '终端',
    };
    const app = apps[text(input.app)];
    detail = app ? translate(app) : '';
  }
  if (name === 'host_computer') {
    const actions: Record<string, string> = {
      list_apps: '查看本机应用',
      list_windows: '查看本机窗口',
      launch_app: '打开本机应用',
      get_window_state: '查看应用窗口',
      click: '点击界面',
      drag: '拖动界面',
      scroll: '滚动页面',
      type_text: '输入文字',
      press_key: '按下快捷键',
      set_value: '填写内容',
      select_menu: '选择菜单命令',
      batch: '连续操作界面',
    };
    const action = actions[text(input.action || result.action)];
    label = action ? translate(action) : label;
    detail = text((result.window as Record<string, unknown> | undefined)?.app || input.app);
  }
  if (name === 'browser') {
    const actions: Record<string, string> = {
      list_tabs: '查看浏览器标签页',
      open: '打开网页',
      navigate: '跳转网页',
      snapshot: '查看网页',
      read_text: '阅读网页',
      click: '点击网页',
      hover: '指向网页元素',
      type: '在网页中输入',
      press_key: '按下按键',
      scroll: '滚动网页',
      select: '选择选项',
      wait: '等待网页',
      batch: '连续操作网页',
      close_tab: '关闭标签页',
    };
    const action = actions[text(input.action || result.action)];
    label = action ? translate(action) : label;
    detail = text(result.title || input.url);
  }
  return { label, ...(detail ? { detail } : {}) };
}

export function toolResult(message: ChatMessage): unknown {
  try {
    const parsed = JSON.parse(message.content);
    return parsed.truncated
      ? {
          preview: typeof parsed.preview === 'string' ? parsed.preview : JSON.stringify(parsed.result, null, 2),
          truncated: true,
        }
      : Object.hasOwn(parsed, 'result')
        ? parsed.result
        : parsed;
  } catch {
    return undefined;
  }
}
const activityDetail = (value: string) => {
  const line = value.match(/^(.*) · 第 (\d+) 行起$/);
  return line ? `${line[1]} · ${translate('第 {line} 行起', { line: line[2] })}` : translate(value);
};
export function toolDisplay(message: ChatMessage) {
  return message.activity
    ? {
        ...message.activity,
        // Stored runs from before the rename keep their old label in history.
        label: translate(message.tool === 'apply_patch' ? '修改文件' : message.activity.label),
        ...(message.activity.detail ? { detail: activityDetail(message.activity.detail) } : {}),
      }
    : describeTool(message.tool || '', {}, toolResult(message));
}

export interface LiveBotStep {
  phase: 'thinking' | 'working' | 'waiting';
  label: string;
  detail?: string;
}
export function liveBotStep(
  messages: ChatMessage[],
  run?: RunRecord,
  waiting?: InteractionRequest['kind'],
  reviewing = false,
): LiveBotStep | undefined {
  if (!run || run.status !== 'running') return;
  if (reviewing) return { phase: 'thinking', label: translate('正在确认操作权限') };
  if (waiting)
    return {
      phase: 'waiting',
      label: translate(
        waiting === 'host_permission'
          ? '等待你的操作许可'
          : waiting === 'user_input'
            ? '等待你的回答'
            : waiting === 'vault_input'
              ? '等待你安全录入'
              : waiting === 'vault_use'
                ? '等待你授权使用凭据'
                : '等待你处理工作电脑',
      ),
    };
  const current = [...messages]
    .reverse()
    .find((message) => message.runId === run.id && message.role === 'tool' && message.status === 'running');
  const execution = [...(run.executions || [])].reverse().find((item) => item.status === 'running');
  if (['tools_batch', 'code_exec'].includes(current?.tool || '') && execution && execution.tool !== 'tools_batch')
    return { phase: 'working', label: toolOperation(execution.tool).active };
  if (current) {
    const display = toolDisplay(current),
      label =
        currentLanguage() === 'en'
          ? display.label
          : /^(正在|等待)/.test(display.label)
            ? display.label
            : `正在${display.label}`;
    return { phase: 'working', label, detail: display.detail };
  }
  if (execution) return { phase: 'working', label: toolOperation(execution.tool).active };
  return { phase: 'thinking', label: translate('正在思考') };
}

export function readableContent(content: string) {
  const answer = readableQuestionAnswer(content);
  if (answer !== content) return answer;
  // Some compatible model providers put tagged reasoning in the content stream. DeepSeek's tool-call markup is hidden
  // while it streams; the finished reply has it turned into calls (text-tool-calls).
  return content
    .replace(/<(think|thinking|analysis)>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(think|thinking|analysis)>[\s\S]*$/gi, '')
    .replace(/<\/(think|thinking|analysis)>/gi, '')
    .replace(/<\s*\/?\s*(?:[｜|]\s*)+DSML[\s\S]*$/, '')
    .trim();
}

// Reasoning a compatible provider wrapped in tags inside the content stream; an unclosed block is still streaming.
const TAGGED_REASONING = /\x3c(think|thinking|analysis)>([\s\S]*?)(?:\x3c\/\1>|$)/gi;
export function taggedReasoning(content: string) {
  return [...content.matchAll(TAGGED_REASONING)]
    .map((match) => match[2].trim())
    .filter(Boolean)
    .join('\n\n');
}

export interface Notice {
  title: string;
  description: string;
  settings?: 'model' | 'computer' | 'mcp';
  context?: boolean;
}
const localizedNotice = (title: string, description: string, extra: Partial<Notice> = {}) => ({
  title: translate(title),
  description: translate(description),
  ...extra,
});
export function friendlyError(raw: string): Notice {
  if (
    /不支持图片输入|no endpoints found that support image input|(?:image|vision).{0,40}(?:not supported|unsupported)|does not support.{0,20}image/i.test(
      raw,
    )
  )
    return localizedNotice(
      '当前模型无法读取图片',
      '请为这个 Bot 选择支持图片的模型。附件和原始对话已保留；新的纯文字消息可以继续处理。',
      { settings: 'model' },
    );
  if (/tool_calls.*must be followed|insufficient tool messages|tool_call_id|工具历史/i.test(raw))
    return localizedNotice(
      '工具调用记录需要恢复',
      '此前的工具调用与结果未正确配对。工作记录已保留，继续时会修复消息顺序并核对实际结果。',
    );
  if (/HTTP\s*(401|403)\b|unauthorized|invalid.api.key|身份验证|凭据无效/i.test(raw))
    return localizedNotice('模型连接需要检查', '请确认 API Key 和模型访问权限，再继续这项工作。', {
      settings: 'model',
    });
  if (/Content Exists Risk|content[_ ]filter|prohibited_content|内容审核|拒绝了这次输入/i.test(raw))
    return localizedNotice(
      '当前模型拒绝了这段内容',
      '可能触发审核的工具输出已从会话中移除。请再发一条消息；若仍失败，请更换模型。',
      { settings: 'model' },
    );
  if (/HTTP\s*429\b|rate.limit|too.many.requests|额度|限流/i.test(raw))
    return localizedNotice('模型暂时达到使用限制', '可以稍后继续，或在设置中更换可用模型。', { settings: 'model' });
  if (/HTTP\s*5\d\d\b|service.temporarily.unavailable/i.test(raw))
    return localizedNotice('模型服务暂时不可用', '已有工作记录保留，可以稍后继续。');
  if (isContextCapacityFailure(raw))
    return localizedNotice('上下文空间不足', '工作记录已保留。请调整模型上下文容量或缩小任务输入后继续。', {
      settings: 'model',
      context: true,
    });
  if (/执行上限|执行.*预算|30 轮/i.test(raw))
    return localizedNotice('已达到本轮执行预算', '已有结果已保留，可以继续处理剩余部分。');
  if (/工作电脑.*(就绪|启动|准备)|VM.*(ready|running)|SSH|ECONNREFUSED.*127\.0\.0\.1/i.test(raw))
    return localizedNotice('工作电脑连接中断', '请检查工作电脑状态，恢复连接后继续。', { settings: 'computer' });
  if (/MCP.*未启用|MCP.*授权/i.test(raw))
    return localizedNotice('外部工具需要设置', '请在设置的 MCP 页面检查服务状态，再继续工作。', { settings: 'mcp' });
  if (/timeout|timed.out|超时/i.test(raw))
    return localizedNotice('等待响应超时', '当前工作已暂停，继续前会先核对已有结果。');

  if (/fetch failed|network|ECONN|ENOTFOUND|网络/i.test(raw))
    return localizedNotice('连接暂时中断', '请检查网络或服务状态，恢复后可以继续。');
  if (/KeyError|AssertionError|SyntaxError|Traceback|exitCode|执行.*错误|工具.*失败|操作.*失败/i.test(raw))
    return localizedNotice('执行遇到问题', '这项工作尚未完成，可以继续检查并修正。');
  return localizedNotice('这次工作未能完成', '工作记录已保留，可以查看详情后继续。');
}

export type TimelineItem =
  | { kind: 'message'; id: string; message: ChatMessage }
  | { kind: 'run'; id: string; segmentId: string; isLast: boolean; messages: ChatMessage[] };
const internalVerificationNotice = (message: ChatMessage) =>
  message.role === 'assistant' &&
  message.status === 'failed' &&
  message.presentation === 'progress' &&
  message.content === '发现校验问题，正在检查并修正。';
// Progress text, reasoning and tool steps stay inside their run segment so the segment can show them in the
// order they happened, folded behind the final answer. Only user-facing items (user input, peer notices,
// delegated tasks) split a run into segments.
export function conversationTimeline(messages: ChatMessage[]): TimelineItem[] {
  messages = placeQuestionAnswers(messages.filter((message) => !internalVerificationNotice(message)));
  const timeline: TimelineItem[] = [];
  const lastSegments = new Map<string, Extract<TimelineItem, { kind: 'run' }>>();
  let current: Extract<TimelineItem, { kind: 'run' }> | undefined;
  for (const message of messages) {
    if (
      message.role === 'user' ||
      message.audience === 'user' ||
      message.peer ||
      message.taskSource ||
      message.groupTaskSource ||
      !message.runId
    ) {
      timeline.push({ kind: 'message', id: message.id, message });
      current = undefined;
      continue;
    }
    if (current?.id === message.runId) current.messages.push(message);
    else {
      const previous = lastSegments.get(message.runId);
      if (previous) previous.isLast = false;
      current = { kind: 'run', id: message.runId, segmentId: message.id, isLast: true, messages: [message] };
      lastSegments.set(message.runId, current);
      timeline.push(current);
    }
  }
  return timeline;
}
export function runPresentation(messages: ChatMessage[], run?: RunRecord) {
  messages = messages.filter((message) => !internalVerificationNotice(message));
  const tools = messages.filter((message) => message.role === 'tool');
  const assistants = messages.filter((message) => message.role === 'assistant');
  const last = assistants.at(-1);
  const status =
    run?.status ||
    (last?.status === 'running'
      ? 'running'
      : last?.status === 'failed'
        ? 'failed'
        : last?.status === 'cancelled'
          ? 'cancelled'
          : 'completed');
  const candidate = [...assistants].reverse().find((message) => message.presentation === 'answer') || last;
  const final =
    status === 'completed' &&
    candidate &&
    candidate.status !== 'failed' &&
    (readableContent(candidate.content) || candidate.attachments?.length)
      ? candidate
      : undefined;
  const error = run?.error || (status === 'failed' || status === 'interrupted' ? last?.content : '') || '';
  const notes = messages.filter(
    (message) =>
      message.role === 'event' ||
      (message.role === 'assistant' &&
        message.id !== final?.id &&
        message.presentation !== 'error' &&
        message.status !== 'running' &&
        readableContent(message.content) &&
        !(error && message.content.includes(error))),
  );
  const current = [...tools].reverse().find((message) => message.status === 'running');
  return { status, tools, final, error, notes, current };
}
export type RunStep =
  | { kind: 'reasoning'; id: string; message: ChatMessage }
  | { kind: 'note'; id: string; message: ChatMessage }
  | { kind: 'tool'; id: string; message: ChatMessage };
/**
 * The work that led to a run's answer, in the order it happened: reasoning, progress text and tool steps
 * interleave exactly as the model produced them. The final answer text, in-flight drafts, cancelled drafts and
 * the failure text shown by the run notice are excluded; the final answer's reasoning is kept as the last step.
 */
export function runSteps(messages: ChatMessage[], options: { finalId?: string; error?: string } = {}): RunStep[] {
  const steps: RunStep[] = [];
  for (const message of messages) {
    if (message.reaction || internalVerificationNotice(message)) continue;
    if (message.id === options.finalId) {
      if (message.reasoning?.text.trim()) steps.push({ kind: 'reasoning', id: message.id, message });
      continue;
    }
    if (message.role === 'tool') {
      if (message.tool) steps.push({ kind: 'tool', id: message.id, message });
      continue;
    }
    if (message.role === 'event') {
      if (message.content) steps.push({ kind: 'note', id: message.id, message });
      continue;
    }
    if (message.role !== 'assistant' || message.presentation === 'error') continue;
    if (['running', 'cancelled'].includes(message.status || 'done')) continue;
    if (options.error && message.content.includes(options.error)) continue;
    const text = Boolean(readableContent(message.content) || message.attachments?.length);
    if (text) steps.push({ kind: 'note', id: message.id, message });
    else if (message.reasoning?.text.trim()) steps.push({ kind: 'reasoning', id: message.id, message });
  }
  return steps;
}
/**
 * What the run transcript shows. While the run works every text output stays visible; only the newest three other
 * steps (tools and reasoning) stay, so a long run cannot push the composer away. Once the run ends the transcript
 * is closed unless the reader opened it.
 */
export function visibleRunSteps(
  steps: RunStep[],
  options: { running: boolean; expanded: boolean; stepLimit?: number },
): { steps: RunStep[]; hiddenSteps: number } {
  if (!options.running && !options.expanded) return { steps: [], hiddenSteps: 0 };
  if (options.expanded) return { steps, hiddenSteps: 0 };
  const limit = Math.max(0, options.stepLimit ?? 3),
    other = steps.filter((step) => step.kind !== 'note'),
    hiddenSteps = Math.max(0, other.length - limit);
  if (!hiddenSteps) return { steps, hiddenSteps: 0 };
  // slice(-0) would keep everything, so a limit of 0 keeps nothing explicitly.
  const kept = new Set((limit ? other.slice(-limit) : []).map((step) => step.id));
  return {
    steps: steps.filter((step) => step.kind === 'note' || kept.has(step.id)),
    hiddenSteps,
  };
}
/** What a folded run line says it did, by kind of work. Each kind has a phrase for one and for several. */
const RUN_KINDS = [
  {
    kind: 'read',
    test: /^(file_read|host_file_read|attachment_read|skill_file_read|mcp_read_resource|tools_batch|read_result)$/,
    one: '读取了 1 个文件',
    many: '读取了 {count} 个文件',
    distinct: true,
  },
  {
    kind: 'image',
    test: /^(view_image|video_frames)$/,
    one: '查看了 1 张图片',
    many: '查看了 {count} 张图片',
    distinct: true,
  },
  {
    kind: 'edit',
    test: /^(file_patch|apply_patch|host_file_patch|checkpoint_restore)$/,
    one: '修改了 1 个文件',
    many: '修改了 {count} 个文件',
    distinct: true,
  },
  {
    kind: 'write',
    test: /^(file_write|host_file_write|skill_file_write)$/,
    one: '写入了 1 个文件',
    many: '写入了 {count} 个文件',
    distinct: true,
  },
  {
    kind: 'command',
    test: /execute|exec_command|terminal|process_|python|code_exec|write_stdin/,
    one: '运行了 1 条命令',
    many: '运行了 {count} 条命令',
  },
  { kind: 'browser', test: /^browser$/, one: '操作了 1 次浏览器', many: '操作了 {count} 次浏览器' },
  { kind: 'web', test: /^web_|browser/, one: '浏览了 1 个网页', many: '浏览了 {count} 个网页' },
  {
    kind: 'search',
    test: /search|find_files|list_directory|tool_search|skills_list/,
    one: '搜索了 1 次',
    many: '搜索了 {count} 次',
  },
  {
    kind: 'computer',
    test: /^(computer|host_computer|request_user_control)$/,
    one: '操作了 1 次电脑',
    many: '操作了 {count} 次电脑',
  },
  { kind: 'generate', test: /^generate_image$/, one: '生成了 1 张图片', many: '生成了 {count} 张图片' },
  {
    kind: 'video',
    test: /^(generate_video|video_project_|video_asset_|video_edit|video_preview_frame|video_export)/,
    one: '剪辑了 1 次视频',
    many: '剪辑了 {count} 次视频',
  },
  { kind: 'message', test: /^(bot_|group_|delegation)/, one: '协作了 1 次', many: '协作了 {count} 次' },
  { kind: 'mcp', test: /^mcp_/, one: '调用了 1 次外部工具', many: '调用了 {count} 次外部工具' },
  { kind: 'plan', test: /^(plan_|task_|goal_)/, one: '更新了 1 次计划', many: '更新了 {count} 次计划' },
  { kind: 'skill', test: /^skill_/, one: '用了 1 个技能', many: '用了 {count} 个技能', distinct: true },
  { kind: 'memory', test: /^(memory|history_read)$/, one: '整理了 1 次记忆', many: '整理了 {count} 次记忆' },
] as const;
const OTHER_KIND = { kind: 'other', one: '执行了 1 项其他操作', many: '执行了 {count} 项其他操作' } as const;
/** Steps that produced a picture the run looked at; screens from operating a computer are left out. */
const SCREEN_TOOLS = new Set(['computer', 'host_computer', 'request_user_control', 'browser']);

export interface RunOverview {
  /** One entry per kind of work, in the order the run first did it; text reads e.g. "读取了 2 个文件". */
  parts: Array<{ kind: string; count: number; text: string }>;
  added: number;
  removed: number;
  /** The images the run read or made, oldest first: screenshot id and a name to show in the viewer. */
  images: Array<{ id: string; name: string }>;
}
/** The facts a folded run line shows: kinds of work done, lines changed and the images it read. */
export function runOverview(steps: RunStep[]): RunOverview {
  const counts = new Map<string, { kind: (typeof RUN_KINDS)[number] | typeof OTHER_KIND; keys: Set<string> }>();
  let added = 0,
    removed = 0;
  const images: RunOverview['images'] = [];
  for (const step of steps) {
    if (step.kind !== 'tool') continue;
    const message = step.message,
      tool = message.tool || '';
    const kind = RUN_KINDS.find((item) => item.test.test(tool)) || OTHER_KIND;
    const entry = counts.get(kind.kind) || { kind, keys: new Set<string>() };
    const detail = message.activity?.detail?.replace(/ · 第 \d+ 行起$/, '');
    entry.keys.add('distinct' in kind && kind.distinct && detail ? detail : message.id);
    counts.set(kind.kind, entry);
    for (const file of message.diff?.files || []) {
      added += file.added;
      removed += file.removed;
    }
    if (message.screenshotId && !SCREEN_TOOLS.has(tool))
      images.push({
        id: message.screenshotId,
        name: detail || translate('图片 {index}', { index: images.length + 1 }),
      });
  }
  const parts = [...counts.values()].map(({ kind, keys }) => ({
    kind: kind.kind,
    count: keys.size,
    text: keys.size === 1 ? translate(kind.one) : translate(kind.many, { count: keys.size }),
  }));
  return { parts, added, removed, images };
}
/** Wall-clock time of a finished run, or undefined while it runs or when timestamps are missing. */
export function runDurationMs(run?: RunRecord) {
  if (!run?.endedAt) return;
  const ms = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}
/** Messages whose text contains every whitespace-separated term of the query, oldest first. */
export function searchMessages(messages: ChatMessage[], query: string) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return messages.filter((message) => {
    if (message.reaction || (message.role !== 'user' && message.role !== 'assistant')) return false;
    if (message.status === 'running' || message.status === 'cancelled') return false;
    const text = (message.role === 'assistant' ? readableContent(message.content) : message.content).toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
export function technicalOutput(message: ChatMessage) {
  const result = toolResult(message);
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const value = result as Record<string, unknown>;
    if ('stdout' in value || 'stderr' in value)
      return [
        value.stdout,
        value.stderr,
        typeof value.exitCode === 'number' ? translate('退出码 {code}', { code: value.exitCode }) : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    if (value.truncated) return `${translate('以下为部分输出：')}\n${value.preview || ''}`;
  }
  return result === undefined ? message.content : JSON.stringify(result, null, 2);
}
