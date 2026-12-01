import test from 'node:test';
import assert from 'node:assert/strict';
import { click, parseKeys, pressKeys } from '../browser-extension/src/input';

const recorder = () => {
  const sent: Array<[string, Record<string, unknown> | undefined]> = [];
  return { sent, send: async (method: string, params?: Record<string, unknown>) => void sent.push([method, params]) };
};

test('key combinations are read the way people write them', () => {
  assert.deepEqual(parseKeys('Enter', false), {
    modifiers: 0,
    key: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  });
  assert.equal(parseKeys('Control+Shift+K', false)!.modifiers, 2 | 8);
  // Mod is Cmd on a Mac and Ctrl elsewhere.
  assert.equal(parseKeys('Mod+A', true)!.modifiers, 4);
  assert.equal(parseKeys('mod+a', false)!.modifiers, 2);
  assert.equal(parseKeys('Alt+ArrowDown', false)!.key.keyCode, 40);
  assert.equal(parseKeys('Control++', false)!.key.key, '+');
  assert.equal(parseKeys('Hyper+A', false), undefined);
  assert.equal(parseKeys('NoSuchKey', false), undefined);
});

test('a shortcut sends no text, typing a capital sends one, and a Mac editing shortcut names its command', async () => {
  const shortcut = recorder();
  await pressKeys(shortcut.send, 'Control+C', false);
  assert.deepEqual(
    shortcut.sent.map(([method, params]) => [method, params?.type, params?.text, params?.modifiers]),
    [
      ['Input.dispatchKeyEvent', 'rawKeyDown', undefined, 2],
      ['Input.dispatchKeyEvent', 'keyUp', undefined, 2],
    ],
  );
  const capital = recorder();
  await pressKeys(capital.send, 'Shift+a', false);
  assert.equal(capital.sent[0][1]?.text, 'A');
  assert.equal(capital.sent[0][1]?.type, 'keyDown');
  const mac = recorder();
  await pressKeys(mac.send, 'Mod+A', true);
  assert.deepEqual(mac.sent[0][1]?.commands, ['selectAll']);
  await assert.rejects(pressKeys(mac.send, 'Hyper+Q', true), { code: 'browser.invalid' });
});

test('a double click presses twice at the same point, counting the clicks', async () => {
  const { sent, send } = recorder();
  await click(send, 10, 20, 'left', 2);
  assert.deepEqual(
    sent.map(([, params]) => [params?.type, params?.clickCount]),
    [
      ['mouseMoved', undefined],
      ['mousePressed', 1],
      ['mouseReleased', 1],
      ['mousePressed', 2],
      ['mouseReleased', 2],
    ],
  );
});
