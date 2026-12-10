---
name: code-development
description: "Understand repositories, implement features, diagnose failures, and validate changes in the selected local project."
metadata:
  aelion-id: aelion-code-development
  aelion-display-name: 代码开发与问题排查
---

# Code development and debugging

## Establish the project boundary

Use the current main conversation's selected host working directory for repository work. Read project instructions, version-control status, relevant entry points, and build/test commands. Preserve existing uncommitted work. The Linux work computer is a separate environment: do not assume it contains the host repository or has the same shell.

Start with targeted filename and text search, then read relevant code. Use `file_read`, `file_patch`, `apply_patch`, and `exec_command` as actually exposed. Omit location for the selected project. Discover omitted tools with `tool_search`. Batch independent reads; keep dependent edits and commands ordered. For a command that is still running, poll with `write_stdin` and the returned id.

## Diagnose from evidence

Read the actual error, reproduce the concrete trigger where possible, and inspect recent changes. Trace input, output, and state across the boundary where behavior first becomes incorrect. Compare with a working path. Form one testable hypothesis, perform the smallest useful experiment, and change the cause supported by evidence. If evidence is incomplete, identify the uncertainty rather than presenting a guess as a proven cause.

For a feature, implement the whole requested behavior with the existing architecture and conventions. For a bug, add a meaningful regression check when it can catch recurrence; avoid tests that merely restate the implementation. Do not turn a small reversible edit into an unnecessary testing project.

## Verify and hand off

Run the checks appropriate to the change and honor the user's testing constraints. Review the diff for accidental files, unrelated changes, and secrets. For UI behavior use the actual browser/work computer and inspect the interaction; a successful build does not prove the UI works. State what changed, how it was verified, and any remaining limitation.

When a tool operation is denied, use the returned reason and continue independent permitted work; do not retry through another shell or tool to bypass it. Make commits, publish, or send collaboration messages only within the user's requested scope. Attach requested artifacts through `message_attach`; source code already edited in the selected project does not need a duplicate ZIP by default.

## Aelion workspace and delivery

- Read incoming files with `attachment_read`; use `attachment_save` for binary files and use its returned path.
- `python_execute` runs in the Linux work computer (`session=true` keeps variables between calls). `file_read`, `file_write`, `file_patch`, `find_files` (which lists a directory when given no pattern), `search_files`, and `exec_command` default to the user's selected local project; pass `location` `vm` only for the work computer under the current Bot's workspace. These are different filesystems. Never assume a host path exists in the VM. `view_image` reads host paths only: to look at a PNG or PDF rendered in the VM, open it in the work-computer browser with `computer` and inspect the screenshot. `open_preview` shows a file to the user; it is not a check you performed.
- Read supporting files with `skill_file_read`. Before running a bundled script in the VM, call `skill_materialize` for this skill and use its returned `vmPath`; quote that path in shell commands. Keep generated files in the Bot workspace, outside the materialized skill directory.
- Open Writer, Calc, Impress, or the work-computer browser with `computer` (`action: open_app`) only when this task needs that application. For an existing document, pass its workspace-relative `path`. Inspect screenshots before coordinate actions and use the latest returned `observationId`. Do not open a desktop app in place of search, `web_read`, file tools, or an edit in the selected host project.
- Final files belong in `message_attach` using `attachments: [{path: "output/actual-file.ext"}]`. This also works for a final group or private-chat reply. When explicitly sending a separate collaboration message, `bot_send_message` and `group_send_message` accept the same attachment entries. Attach only useful deliverables, not every intermediate preview.
- Discover an omitted tool with `tool_search`; use only tools actually available. A missing optional library does not justify changing VM networking or using another Bot's files. Prefer existing applications and libraries; report an actual missing dependency if no suitable route exists.
