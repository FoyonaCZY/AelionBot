import { dialog, shell } from 'electron';
import { respondToInteraction } from '../core/agent/interactions';
import { assertWorkspaceScope, conversationWorkspace, setConversationWorkspace } from '../core/storage/workspaces';
import type { IpcContext } from './context';
import { AppError } from '../../shared/errors';

export function registerWorkspace(ctx: IpcContext) {
  const { handle } = ctx;
  const browser = () => {
    if (!ctx.browserBridge) throw new AppError('browser.unavailable', '浏览器控制尚未就绪');
    return ctx.browserBridge;
  };
  handle('respondInteraction', async (input) => {
    if (input?.action === 'takeover') {
      const request = ctx.interactions.get(String(input.id));
      if (request.kind === 'vm_takeover') await ctx.computer.ensure(request.botId);
    }
    return respondToInteraction(ctx.interactions, ctx.computer, input);
  });
  handle('setHostPermissionMode', (input) => {
    if (ctx.hostApprovals.set(input?.scope, input?.mode)) ctx.interactions.refreshHostPolicy();
    ctx.changed();
  });
  handle('setCommandPermissionEnabled', (input) => {
    if (typeof input?.id !== 'string' || typeof input.enabled !== 'boolean') throw new Error('无效命令权限参数');
    ctx.commandPermissions.setEnabled(input.id, input.enabled);
    ctx.interactions.applyCommandRules();
    ctx.changed();
  });
  handle('removeCommandPermission', (id) => {
    if (typeof id !== 'string') throw new Error('无效命令模式');
    ctx.commandPermissions.remove(id);
    ctx.changed();
  });
  handle('setHostComputerEnabled', (enabled) => {
    if (typeof enabled !== 'boolean' || !ctx.hostDesktop?.available) throw new Error('这台电脑不支持本机电脑控制');
    ctx.hostDesktop.setEnabled(enabled);
  });
  handle('setBrowserControlEnabled', (enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('无效浏览器控制设置');
    browser().setEnabled(enabled);
  });
  handle('decideBrowserPairing', (input) => {
    if (typeof input?.allow !== 'boolean') throw new Error('无效浏览器连接决定');
    browser().decidePairing(input.allow);
  });
  handle('removeBrowser', (id) => {
    if (typeof id !== 'string') throw new Error('无效浏览器');
    browser().remove(id);
  });
  handle('checkHostComputerPermissions', async (request) => {
    if (request !== undefined && request !== 'accessibility' && request !== 'screen') throw new Error('无效权限类型');
    await ctx.hostDesktop?.checkPermissions(request);
    // The system prompts once at most; its settings page is where the switch can always be found.
    if (request && process.platform === 'darwin')
      await shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?' +
          (request === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'),
      );
  });
  const mentionSearches = new Map<string, AbortController>();
  handle('searchMentionFiles', async (input) => {
    const scope = assertWorkspaceScope(ctx.store, input?.scope),
      key = scope.kind + ':' + scope.id;
    mentionSearches.get(key)?.abort();
    const controller = new AbortController();
    mentionSearches.set(key, controller);
    try {
      let directory = conversationWorkspace(ctx.store, scope) || ctx.host.workspaceSettings().workspaceDir;
      if (input?.designSessionId) {
        const task = ctx.designStore.get(input.designSessionId);
        if (task.origin.kind !== scope.kind || task.origin.id !== scope.id) throw Error('设计任务不属于当前会话');
        directory = ctx.designerFiles.absolute(task, '.', true);
      }
      return await ctx.host.mentionFiles(input?.query, directory, controller.signal);
    } finally {
      if (mentionSearches.get(key) === controller) mentionSearches.delete(key);
    }
  });
  handle('pickConversationWorkspace', async (scope) => {
    assertWorkspaceScope(ctx.store, scope);
    const selected = await dialog.showOpenDialog(ctx.window!, {
      title: '选择会话工作目录',
      defaultPath: conversationWorkspace(ctx.store, scope) || ctx.host.workspaceSettings().workspaceDir,
      properties: ['openDirectory'],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const path = setConversationWorkspace(ctx.store, ctx.host, scope, selected.filePaths[0]);
    ctx.changed();
    return path;
  });
  handle('chooseFolder', async () => {
    const selected = await dialog.showOpenDialog(ctx.window!, {
      title: '选择工作目录',
      defaultPath: ctx.host.workspaceSettings().workspaceDir,
      properties: ['openDirectory'],
    });
    return selected.canceled || !selected.filePaths[0] ? null : selected.filePaths[0];
  });
  handle('resetConversationWorkspace', (scope) => {
    setConversationWorkspace(ctx.store, ctx.host, scope, null);
    ctx.changed();
  });
  handle('saveHostWorkspace', (path) => {
    if (ctx.harness.busy) throw new Error('请等待当前任务结束后修改默认工作目录');
    if (typeof path !== 'string') throw new Error('无效工作目录');
    ctx.host.setWorkspaceDir(path);
    ctx.changed();
  });
  handle('pickHostWorkspace', async () => {
    const selected = await dialog.showOpenDialog(ctx.window!, {
      title: '选择本机默认工作目录',
      defaultPath: ctx.host.workspaceSettings().workspaceDir,
      properties: ['openDirectory'],
    });
    return selected.canceled ? null : selected.filePaths[0] || null;
  });
}
