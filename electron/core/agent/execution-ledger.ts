import { createHash, randomUUID } from 'node:crypto';
import { posix, win32 } from 'node:path';
import type { ToolCall } from '../../../shared/types/core';
import type { ToolExecution } from '../../../shared/types/execution-types';
import type { Store } from '../storage/store';
import { redactHost } from '../host/host';
import { hostPathKey } from '../host/host-platform';
import { READ_TOOLS } from '../tools/tool-pipeline';

// Failed reads remain in the ledger and model history, but do not represent
// unfinished side effects that must be repaired before a task can finish.
const planTools = new Set(['task_update', 'plan_update']);
const controlTools = new Set([
  ...planTools,
  'goal_set',
  'goal_update',
  'memory',
  'skill_save',
  'chat_pin',
  'group_react',
  'group_pass',
]);
const COMMAND_RESULT_TOOLS = new Set([
  'exec_command',
  'write_stdin',
  'exec_stop',
  'host_execute',
  'computer_execute',
  'python_execute',
  'python_session',
  'process_start',
  'process_wait',
  'process_stop',
  'terminal_start',
  'terminal_input',
  'terminal_read',
  'terminal_stop',
]);
const nonBlockingFailures = new Set([...READ_TOOLS, 'group_outbox', ...controlTools, ...COMMAND_RESULT_TOOLS]);
export const executionBlocksCompletion = (entry: ToolExecution) =>
  !entry.resolution &&
  (entry.status === 'unknown' || (entry.status === 'failed' && !nonBlockingFailures.has(entry.tool)));
const blocksCompletion = executionBlocksCompletion;
export function commandResultFailed(output: unknown) {
  const result =
    output && typeof output === 'object' ? (output as { isError?: boolean; exitCode?: number }) : undefined;
  return result?.isError === true || (Number.isInteger(result?.exitCode) && result!.exitCode !== 0);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ':' + stable(item))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
const WRITE_TOOLS = new Set(['file_write', 'file_patch', 'host_file_write', 'host_file_patch', 'apply_patch']);
function hostTarget(value: string, hostWorkspace: string) {
  const path = value || hostWorkspace,
    windows = /^[a-z]:[\\/]|^\\\\/i.test(path) || /^[a-z]:[\\/]|^\\\\/i.test(hostWorkspace),
    api = windows ? win32 : posix;
  return hostPathKey(
    hostWorkspace && !api.isAbsolute(path) ? api.resolve(hostWorkspace, path) : path,
    windows ? 'win32' : process.platform,
  );
}
function patchPaths(args: Record<string, unknown>, botId: string, hostWorkspace: string) {
  if (typeof args.patch !== 'string') return [];
  const vm = args.location === 'vm',
    paths = new Set<string>();
  for (const line of args.patch.split(/\r?\n/)) {
    const match = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/.exec(line);
    if (match)
      paths.add(
        vm
          ? 'vm:' + posix.resolve('/work/' + botId, match[1].trim())
          : 'host:' + hostTarget(match[1].trim(), hostWorkspace),
      );
  }
  return [...paths].sort();
}
export function executionTarget(tool: string, args: Record<string, unknown>, botId: string, hostWorkspace = '') {
  let target: string,
    operation = tool,
    paths: string[] | undefined;
  if (['file_write', 'file_read', 'file_patch', 'list_directory'].includes(tool)) {
    const vm = args.location === 'vm';
    operation =
      tool === 'list_directory'
        ? vm
          ? 'vm-list'
          : 'host-list'
        : tool === 'file_read'
          ? vm
            ? 'vm-read'
            : 'host-read'
          : vm
            ? 'vm-write'
            : 'host-write';
    target = vm
      ? posix.resolve('/work/' + botId, String(args.path || ''))
      : hostTarget(String(args.path || ''), hostWorkspace);
    if (WRITE_TOOLS.has(tool)) paths = [(vm ? 'vm:' : 'host:') + target];
  } else if (['host_file_write', 'host_file_read', 'host_file_patch', 'host_list_directory'].includes(tool)) {
    operation = tool === 'host_file_read' ? 'host-read' : tool === 'host_list_directory' ? 'host-list' : 'host-write';
    target = hostTarget(String(args.path || ''), hostWorkspace);
    if (WRITE_TOOLS.has(tool)) paths = ['host:' + target];
  } else if (tool === 'apply_patch') {
    paths = patchPaths(args, botId, hostWorkspace);
    target = paths.length ? paths.join(' ') : createHash('sha256').update(stable(args)).digest('hex').slice(0, 20);
  } else if (tool.startsWith('mcp__')) {
    // A tool of an MCP server offered under its own name: the name says which server and tool.
    target = tool + ':' + createHash('sha256').update(stable(args)).digest('hex').slice(0, 16);
  } else if (tool === 'mcp_call') {
    target =
      String(args.server) +
      ':' +
      String(args.name) +
      ':' +
      createHash('sha256').update(stable(args.arguments)).digest('hex').slice(0, 16);
  } else if (tool === 'host_execute' || (tool === 'exec_command' && args.location !== 'vm')) {
    target =
      hostPathKey(String(args.cwd || hostWorkspace)) +
      ':' +
      createHash('sha256')
        .update(String(args.command) + (typeof args.stdin === 'string' ? '\0' + args.stdin : ''))
        .digest('hex')
        .slice(0, 16);
  } else target = createHash('sha256').update(stable(args)).digest('hex').slice(0, 20);
  return {
    target: redactHost(target).slice(0, 600),
    targetKey: createHash('sha256').update(`${botId}:${operation}:${target}`).digest('hex'),
    ...(paths?.length ? { paths } : {}),
  };
}
export class ExecutionLedger {
  constructor(private store: Store) {}
  list(botId: string, runId?: string) {
    this.store.bot(botId);
    return runId
      ? this.forTask(botId, runId)
      : this.store.data.runs.filter((run) => run.botId === botId).flatMap((run) => run.executions || []);
  }
  forTask(botId: string, runId: string) {
    const run = this.store.data.runs.find((r) => r.id === runId && r.botId === botId);
    if (!run) return [];
    const work = this.store.data.workItems?.find((item) => item.id === run.workItemId && item.botId === botId),
      ids = new Set(
        work?.runIds ||
          (run.designSessionId
            ? this.store.data.runs
                .filter((r) => r.botId === botId && r.designSessionId === run.designSessionId)
                .map((r) => r.id)
            : [runId]),
      );
    for (const id of ids) {
      const current = this.store.data.runs.find((r) => r.id === id && r.botId === botId),
        previous = this.store.data.runs.find(
          (r) => r.id === current?.resumedFromRunId && r.botId === botId && r.workspaceDir === current.workspaceDir,
        );
      if (previous) ids.add(previous.id);
    }
    return this.store.data.runs.filter((r) => r.botId === botId && ids.has(r.id)).flatMap((r) => r.executions || []);
  }
  begin(botId: string, runId: string, call: ToolCall, args: Record<string, unknown>, hostWorkspace?: string) {
    const run = this.store.data.runs.find((run) => run.id === runId && run.botId === botId);
    if (!run) throw Error('执行任务不存在');
    const entry: ToolExecution = {
      id: randomUUID(),
      callId: call.id,
      botId,
      runId,
      tool: call.function.name,
      ...executionTarget(call.function.name, args, botId, hostWorkspace),
      status: 'running',
      startedAt: new Date().toISOString(),
    };
    (run.executions ||= []).push(entry);
    this.store.save();
    this.store.journal('execution.started', entry);
    return entry;
  }
  finish(entry: ToolExecution, status: ToolExecution['status'], output: unknown, resultId: string) {
    entry.status = status;
    entry.resultId = resultId;
    entry.endedAt = new Date().toISOString();
    if (status === 'failed' || status === 'unknown') entry.error = redactHost(JSON.stringify(output)).slice(0, 1400);
    this.touchRun(entry);
    if (status === 'succeeded') {
      const task = this.forTask(entry.botId, entry.runId);
      // A failed edit is settled once every file it targeted was later written successfully,
      // whichever write tool did it; retries rarely repeat the exact same patch text.
      const writtenSince = (prior: ToolExecution) =>
        new Set(
          task
            .filter((item) => item.status === 'succeeded' && item.startedAt >= prior.startedAt && item.id !== prior.id)
            .flatMap((item) => item.paths || []),
        );
      for (const prior of task)
        if (prior.id !== entry.id && prior.status === 'failed' && !prior.resolution) {
          if (planTools.has(entry.tool) && planTools.has(prior.tool))
            this.resolveEntry(prior, 'unnecessary', '当前计划已成功更新，旧的失败提交已被替代', [entry.id]);
          else if (prior.targetKey === entry.targetKey)
            this.resolveEntry(prior, 'resolved', '同一操作目标的后续执行成功', [entry.id]);
          else if (prior.paths?.length && entry.paths?.some((path) => prior.paths!.includes(path))) {
            const written = writtenSince(prior);
            if (prior.paths.every((path) => written.has(path)))
              this.resolveEntry(prior, 'resolved', '失败修改涉及的文件随后都已成功写入', [entry.id]);
          }
        }
    }
    this.store.save();
    this.store.journal('execution.finished', { id: entry.id, runId: entry.runId, status, resultId });
  }
  pending(botId: string, runId: string) {
    return this.forTask(botId, runId).filter(
      (entry) => ['failed', 'unknown'].includes(entry.status) && !entry.resolution,
    );
  }
  blocking(botId: string, runId: string) {
    return this.forTask(botId, runId).filter(blocksCompletion);
  }
  failureMap(botId: string, runId: string) {
    return new Map(
      this.blocking(botId, runId).map((entry) => [
        entry.id,
        JSON.stringify({
          executionId: entry.id,
          tool: entry.tool,
          target: entry.target,
          status: entry.status,
          error: entry.error,
        }),
      ]),
    );
  }
  private resolveEntry(entry: ToolExecution, kind: 'resolved' | 'unnecessary', reason: string, evidenceIds: string[]) {
    entry.resolution = { kind, reason, evidenceIds, at: new Date().toISOString() };
    this.touchRun(entry);
    for (const message of [
      ...this.store.data.messages,
      ...this.store.data.peerMessages,
      ...this.store.data.groupRunMessages,
    ])
      if (message.botId === entry.botId && message.executionId === entry.id) {
        message.executionResolved = true;
        this.store.touch(message);
      }
  }
  /** Executions live in their run, which may have finished (a task can span runs): it changed in place. */
  private touchRun(entry: ToolExecution) {
    const run = this.store.data.runs.find((item) => item.executions?.includes(entry));
    if (run) this.store.touch(run);
  }
}
