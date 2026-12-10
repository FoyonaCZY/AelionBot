// Instructions the run loop adds when the model tries to finish before its work is actually done.

export const prematureAnswer = (count: number, instruction: string) =>
  `本次答复尚未交付（连续第 ${count} 次）。${instruction}`;
export const runningTerminals = (terminals: unknown[]) =>
  '以下命令仍在运行：用 write_stdin 读取新输出，等它结束或用 exec_stop 停止；需要在任务结束后继续运行的，用 exec_command purpose=service 启动。' +
  JSON.stringify(terminals);
export const unfinishedPython = (sessions: unknown[]) =>
  'Python 会话里还有代码没取回结果：用 python_execute 传入它的 requestId 取回，不要重新执行代码。' +
  JSON.stringify(sessions);
export const GROUP_PLAN_INCOMPLETE =
  '群任务计划仍有未完成步骤。继续实际执行并用 plan_update 保存真实证据，或明确记录阻碍；不要只回复稍后处理。';
export const PLAN_INCOMPLETE =
  '任务清单仍有未完成步骤，请继续执行并更新 task_update 或 plan_update。不要提前宣称完成；无法继续时用 goal_update(status=blocked) 说明阻碍。';
export const PLAN_NOT_SAVED = '请先调用 plan_update 保存具体计划，再结束规划。';
export const GOAL_INCOMPLETE =
  '目标尚未完成。请继续执行；实际验收后用 goal_update 标记完成，无法继续则报告 blocked 及阻碍。';
export const MEMORY_NEEDS_MAIN_TASK =
  '用户明确要求记住这项偏好。请先调用 start_main_task 进入自己的主会话，再实际保存记忆，不能仅口头承诺。';
export const MEMORY_NOT_SAVED =
  '原始用户明确要求你记住这项偏好，但还没有成功的 memory 操作。请调用 memory 保存到自己的记忆，确认 saved 或 duplicate 后再回复。';
export const unresolvedFailures = (failures: Array<[string, string]>) =>
  `这些操作失败后还没有成功重做：${JSON.stringify(failures)}。如果它们影响结果，先修复再答复；不影响就在答复里用一句话说明，不需要为此调用工具。刚才的答复已显示为过程记录，最终答复要完整写给用户。`;
export const deliveryFailed = (failures: Array<[string, string]>) =>
  `这些交付没有成功：${JSON.stringify(failures)}。按失败原因修正后重新交付，成功后再答复；不要在答复里说已经交付。刚才的答复已显示为过程记录。`;
export const runLimitsNearing = (spent: string) =>
  `本次运行已用 ${spent}，快到上限了。把已经完成的部分整理好交付，并说明还剩哪些没做。`;
export const mentionCheckFailed = (message: string) =>
  '应用的 @ 身份检查未通过：' +
  message +
  '。请修正最终回复里的成员提及，使用群上下文中的准确 ID；不要重复已执行的工作。';
export const REACTION_NEEDS_REPLY =
  '用户新增的 emoji 是一次对你的发言，需要得到回应。请用 chat_pin 在原消息下回应，或根据表情给出简短自然的文字。不要返回静默标记。';
export const DUPLICATE_REACTION = '这个表态已经存在，尚未回应本次新发言。请用简短文字回应用户。';
export const PASS_NOT_COMPLETION =
  'group_pass 没有生效：本轮还有未完成的工作或已生成待发布的文件。先完成工作，再用文字给出结果；文件会随最终答复一起发布。';
export const PIN_NOT_COMPLETION =
  '表情已经添加，当前工作尚未因此完成。继续处理用户的任务，核对已有工具结果后给出最终答复，不要重复已经执行的操作。';
