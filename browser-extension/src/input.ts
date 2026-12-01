// Real input through the Chrome DevTools Protocol: the page sees trusted mouse and keyboard events, the same as from
// the user's hands, so sites that ignore scripted clicks still respond.

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

const MODIFIERS: Record<string, number> = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED: Record<string, KeyDefinition> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  insert: { key: 'Insert', code: 'Insert', keyCode: 45 },
};
for (let n = 1; n <= 12; n++) NAMED['f' + n] = { key: 'F' + n, code: 'F' + n, keyCode: 111 + n };

const PUNCTUATION: Record<string, [string, number]> = {
  '-': ['Minus', 189],
  '=': ['Equal', 187],
  '[': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  ';': ['Semicolon', 186],
  "'": ['Quote', 222],
  ',': ['Comma', 188],
  '.': ['Period', 190],
  '/': ['Slash', 191],
  '`': ['Backquote', 192],
};

function keyDefinition(name: string): KeyDefinition | undefined {
  const named = NAMED[name.toLowerCase()];
  if (named) return named;
  if ([...name].length !== 1) return undefined;
  if (/^[a-z]$/i.test(name))
    return { key: name, code: 'Key' + name.toUpperCase(), keyCode: name.toUpperCase().charCodeAt(0), text: name };
  if (/^\d$/.test(name)) return { key: name, code: 'Digit' + name, keyCode: name.charCodeAt(0), text: name };
  const punctuation = PUNCTUATION[name];
  if (punctuation) return { key: name, code: punctuation[0], keyCode: punctuation[1], text: name };
  return { key: name, code: '', keyCode: 0, text: name };
}

/** Editing shortcuts a Mac handles outside the page; the protocol needs them named to perform them. */
const MAC_COMMANDS: Record<string, string> = {
  a: 'selectAll',
  c: 'copy',
  x: 'cut',
  v: 'paste',
  z: 'undo',
  'shift+z': 'redo',
};

/** Parses "Control+Shift+K" or "Enter". Mod is Meta on a Mac and Control elsewhere. */
export function parseKeys(keys: string, mac: boolean): { modifiers: number; key: KeyDefinition } | undefined {
  const parts = keys
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return undefined;
  if (keys.trim().endsWith('++')) parts.push('+');
  const keyName = parts.pop()!;
  let modifiers = 0;
  for (const part of parts) {
    const lower = part.toLowerCase();
    const bit = lower === 'mod' ? (mac ? 4 : 2) : MODIFIERS[lower];
    if (!bit) return undefined;
    modifiers |= bit;
  }
  const key = keyDefinition(keyName);
  return key ? { modifiers, key } : undefined;
}

export async function pressKeys(send: Send, keys: string, mac: boolean) {
  const parsed = parseKeys(keys, mac);
  if (!parsed) throw Object.assign(new Error(`无法识别的按键：${keys}`), { code: 'browser.invalid' });
  const { modifiers, key } = parsed;
  const shifted = Boolean(modifiers & 8);
  // Text goes in only when no shortcut modifier is held; Shift turns a letter into its capital.
  const text =
    modifiers & 7 ? undefined : key.text && shifted && /^[a-z]$/.test(key.text) ? key.text.toUpperCase() : key.text;
  const commandName =
    mac && modifiers & 4 ? MAC_COMMANDS[(shifted ? 'shift+' : '') + key.key.toLowerCase()] : undefined;
  await send('Input.dispatchKeyEvent', {
    type: text ? 'keyDown' : 'rawKeyDown',
    modifiers,
    key: text && shifted ? text : key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    nativeVirtualKeyCode: key.keyCode,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(commandName ? { commands: [commandName] } : {}),
  });
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key: text && shifted ? text : key.key,
    code: key.code,
    windowsVirtualKeyCode: key.keyCode,
    nativeVirtualKeyCode: key.keyCode,
  });
}

const BUTTONS = { left: 1, right: 2, middle: 4 } as const;

export async function click(send: Send, x: number, y: number, button: 'left' | 'right' | 'middle' = 'left', count = 1) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      buttons: BUTTONS[button],
      clickCount,
    });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, buttons: 0, clickCount });
  }
}

export async function hover(send: Send, x: number, y: number) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
}

export async function wheel(send: Send, x: number, y: number, deltaX: number, deltaY: number) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
}

export async function insertText(send: Send, text: string) {
  await send('Input.insertText', { text });
}
