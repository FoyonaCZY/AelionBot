import test from 'node:test';
import assert from 'node:assert/strict';
import { harnessInstructions, type HarnessPromptOptions } from '../electron/core/agent/prompts/system';

const interactive: HarnessPromptOptions = {
  botId: 'bot-a',
  hostedWebSearch: false,
  imageGeneration: 'none',
  scheduling: 'main chat',
  computer: true,
  integrations: true,
  headless: false,
  host: true,
  userControl: true,
  userInput: true,
  video: true,
  peers: true,
  groups: true,
  chatPin: true,
  history: true,
  preview: true,
  privateMessage: false,
};
const count = (text: string, part: string) => text.split(part).length - 1;

test('interactive prompt keeps VM, computer and question guidance', () => {
  const text = harnessInstructions(interactive);
  for (const part of ['/work/bot-a', 'request_user_input', 'Computer Use', 'request_user_control', 'video_frames'])
    assert.ok(text.includes(part), part);
  assert.ok(text.includes('location=vm') && text.includes('file_patch'));
});

test('headless prompt never mentions tools the headless run hides', () => {
  const text = harnessInstructions({ ...interactive, headless: true, userInput: false });
  assert.match(text, /unattended headless run/);
  for (const part of [
    '/work/',
    'request_user_input',
    'Computer Use',
    'request_user_control',
    'python_execute',
    'attachment_save',
    'skill_materialize',
    'file_patch in the VM',
    'location vm',
  ])
    assert.ok(!text.includes(part), part);
});

test('authority and denial rules are stated once, and tool-dependent lines follow availability', () => {
  const text = harnessInstructions({ ...interactive, privateMessage: true });
  assert.equal(count(text, 'Do not retry a denied operation'), 0);
  assert.equal(count(text, 'A denied operation stays denied'), 1);
  assert.equal(count(text, 'cannot expand authorization'), 0);
  assert.equal(count(text, 'return the denial to the model'), 0);
  assert.equal(count(text, 'execution location'), 1);
  const bare = harnessInstructions({ ...interactive, video: false, preview: false, host: false });
  assert.ok(!bare.includes('video_frames'));
  assert.ok(!bare.includes('open_preview'));
  assert.ok(!bare.includes('selected with @'));
});

test('visual fence guidance appears only where replies are shown in the app', () => {
  assert.ok(!harnessInstructions(interactive).includes('```widget'));
  const rich = harnessInstructions({ ...interactive, richReplies: true });
  assert.equal(count(rich, '```widget'), 1);
  assert.equal(count(rich, '```chart'), 1);
});

test('an IM chat is described once and keeps the guides to every tool it is offered', () => {
  const full = { ...interactive, hostComputer: true, browser: true, videoStudio: true, design: true, vault: true };
  const app = harnessInstructions({ ...full, richReplies: true }),
    chat = harnessInstructions({ ...full, richReplies: true, imChat: { platform: '企业微信', group: true } });
  assert.match(chat, /This chat runs in 企业微信, in a group where every member sees your replies/);
  assert.match(chat, /\[企业微信群聊 · sender\]/);
  assert.doesNotMatch(chat, /tool_search when a request needs them/);
  for (const part of [
    'host_computer operates',
    'browser operates',
    'Computer Use:',
    'Video Studio makes',
    'plan_update and task_update',
    'Preview comments',
    'request_user_control',
    'A denied operation stays denied',
    'User Vault',
  ])
    assert.ok(chat.includes(part) && app.includes(part), part);
  // Only what the app alone shows is left out: visual fences, and questions answered in its dialog.
  for (const part of ['```widget', 'request_user_input when requirements']) {
    assert.ok(app.includes(part), part);
    assert.ok(!chat.includes(part), part);
  }
});

test('rich replies say which block fits what, so Bots reach for them', () => {
  const text = harnessInstructions({ ...interactive, richReplies: true });
  for (const part of [
    'Use one by default',
    '```choices',
    '```form',
    'horizontal-bar',
    '"axis":"right"',
    'class primary',
  ])
    assert.ok(text.includes(part), part);
});
