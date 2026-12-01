// End-to-end check of the browser extension in a real Chromium: builds it, loads it into Playwright's Chromium, runs
// the app's bridge here, allows the pairing, and drives a test page through the same BrowserControl the `browser`
// tool uses. Needs Playwright's Chromium (`npx playwright install chromium`; branded Chrome no longer loads unpacked
// extensions from the command line). The copy it loads looks for the app on ports of its own, so a running AelionBot
// is left alone.
//   pnpm run browser-extension:verify
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { BrowserBridge } from '../electron/core/browser/browser-bridge';
import { BrowserControl } from '../electron/core/browser/browser-control';
import type { StoredBrowserControl } from '../shared/types/browser-types';

const root = resolve(import.meta.dirname, '..');
const built = join(root, 'browser-extension', 'dist');
/** Ports the test copy of the extension looks on, clear of the app's 47831–47835. */
const TEST_PORTS = [47931, 47932, 47933, 47934, 47935];

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Extension check</title>
<style>body{font:14px sans-serif;margin:20px}.spacer{height:2200px}</style></head><body>
<h1>Extension check</h1>
<form onsubmit="event.preventDefault();document.title='submitted:'+document.getElementById('q').value">
  <label for="q">Search</label> <input id="q"> <button type="submit">Go</button>
</form>
<button onclick="this.textContent='Clicked '+(++window.clicks)" id="count">Count</button>
<label><input type="checkbox" id="agree"> Agree</label>
<select id="city"><option value="a">Alpha</option><option value="b">Beta</option></select>
<a href="/second">Second page</a>
<div role="button" tabindex="0" onclick="document.getElementById('file').click()">Add photos</div>
<input type="file" id="file" multiple style="display:none"
  onchange="document.getElementById('files').textContent='Files: '+[...this.files].map(f=>f.name).join(',')">
<p id="files">Files: none</p>
<div class="spacer"></div><button id="bottom" onclick="this.textContent='Bottom clicked'">Bottom</button>
<script>window.clicks=0</script></body></html>`;

/** Width and height from a JPEG's start-of-frame marker. */
function jpegSize(bytes: Buffer) {
  for (let at = 2; at < bytes.length;) {
    const marker = bytes[at + 1],
      length = bytes.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xc3)
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    at += 2 + length;
  }
  throw Error('Not a JPEG');
}

const until = async (check: () => boolean, what: string, ms = 20_000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw Error('Timed out: ' + what);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};

async function main() {
  execFileSync(process.execPath, [join(root, 'scripts', 'build-browser-extension.mjs')], { stdio: 'inherit' });
  const extension = mkdtempSync(join(tmpdir(), 'aelion-extension-copy-'));
  cpSync(built, extension, { recursive: true });
  const backgroundFile = join(extension, 'background.js'),
    source = readFileSync(backgroundFile, 'utf8'),
    ports = '[47831, 47832, 47833, 47834, 47835]';
  assert.ok(source.includes(ports), 'The bundled extension no longer lists its ports as expected');
  writeFileSync(backgroundFile, source.replace(ports, JSON.stringify(TEST_PORTS).replaceAll(',', ', ')));
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(request.url === '/second' ? '<title>Second</title><h1>Second page</h1>' : PAGE);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  let stored: StoredBrowserControl | undefined;
  const stops: Array<number | undefined> = [];
  const bridge: BrowserBridge = new BrowserBridge({
    settings: { read: () => stored, write: (next) => void (stored = next) },
    version: 'verify',
    // Plays the user, who allows the browser as soon as it asks.
    changed: () => {
      if (bridge.view().pairing) bridge.decidePairing(true);
    },
    stopped: (tabId) => stops.push(tabId),
  });
  const port = await bridge.start(TEST_PORTS);
  assert.equal(port, TEST_PORTS[0], `Port ${TEST_PORTS[0]} is taken`);
  const asked: string[] = [];
  const control = new BrowserControl({
    bridge,
    permission: async (_bot, _run, details) => void asked.push(details.site || ''),
    saveImage: (bytes, id) => ({ id, ...jpegSize(bytes) }),
    botName: () => 'Verifier',
    translate: (source) => source,
  });
  const profile = mkdtempSync(join(tmpdir(), 'aelion-extension-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1200, height: 800 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const signal = new AbortController().signal;
  const run = (args: Record<string, unknown>, runId = 'run-1') => {
    if (process.env.VERBOSE) console.log('step', JSON.stringify(args));
    return control.execute('bot', runId, args, signal);
  };
  try {
    await until(() => bridge.view().paired.some((item) => item.connected), 'the extension to connect and pair');
    console.log('connected:', bridge.view().paired[0]);

    const opened = await run({ action: 'open', url: site });
    const tabId = opened.tabId as number;
    assert.equal(opened.title, 'Extension check');
    const elements = opened.elements as string[];
    const ref = (name: string) => Number(/^\[(\d+)\]/.exec(elements.find((line) => line.includes(name))!)![1]);
    assert.ok(
      elements.some((line) => line.includes('textbox "Search"')),
      elements.join('\n'),
    );
    assert.deepEqual(asked, ['127.0.0.1']);

    const tabs = await run({ action: 'list_tabs' });
    assert.ok(
      (tabs.tabs as Array<{ tabId: number; openedByBot?: boolean }>).some(
        (tab) => tab.tabId === tabId && tab.openedByBot,
      ),
    );

    const typed = await run({ action: 'type', tabId, ref: ref('textbox "Search"'), text: 'hello world', submit: true });
    assert.equal(typed.title, 'submitted:hello world');

    let page = await run({ action: 'click', tabId, ref: ref('button "Count"') });
    assert.ok(
      (page.elements as string[]).some((line) => line.includes('Clicked 1')),
      'the counter button was clicked',
    );
    page = await run({
      action: 'batch',
      tabId,
      actions: [
        { action: 'click', ref: ref('checkbox "Agree"') },
        { action: 'select', ref: ref('combobox'), option: 'Beta' },
      ],
    });
    assert.ok((page.elements as string[]).some((line) => line.includes('checkbox "Agree" checked')));
    assert.ok((page.elements as string[]).some((line) => line.includes('value="Beta"')));

    page = await run({ action: 'scroll', tabId, direction: 'down', amount: 3000 });
    assert.match(String(page.viewport), /滚动位置 [1-9]\d*/);
    const bottom = (page.elements as string[]).find((line) => line.includes('button "Bottom"'))!;
    page = await run({ action: 'click', tabId, ref: Number(/^\[(\d+)\]/.exec(bottom)![1]) });
    assert.ok((page.elements as string[]).some((line) => line.includes('Bottom clicked')));

    // An upload button opens the page's file picker, not the system's dialog; upload fills it.
    const photos = join(profile, 'photo-one.txt');
    writeFileSync(photos, 'one');
    const refIn = (elements: unknown, name: string) =>
      Number(/^\[(\d+)\]/.exec((elements as string[]).find((line) => line.includes(name))!)![1]);
    page = await run({ action: 'scroll', tabId, direction: 'up', amount: 5000 });
    page = await run({ action: 'click', tabId, ref: refIn(page.elements, 'button "Add photos"') });
    assert.match(String(page.fileChooser), /action=upload/, JSON.stringify(page));
    page = await run({ action: 'upload', paths: [photos] });
    assert.match(String(page.text), /Files: photo-one\.txt/);
    const second = join(profile, 'photo-two.txt');
    writeFileSync(second, 'two');
    page = await run({
      action: 'upload',
      tabId,
      ref: refIn(page.elements, 'button "Add photos"'),
      paths: [photos, second],
    });
    assert.match(String(page.text), /Files: photo-one\.txt,photo-two\.txt/);

    page = await run({ action: 'snapshot', tabId, screenshot: true });
    const image = (page.images as Array<{ width: number; height: number }>)[0];
    assert.ok(image.width >= 800 && image.height >= 500, JSON.stringify(image));

    // A click on a link returns the page it led to, once loaded, not the one it left.
    page = await run({ action: 'click', tabId, ref: refIn(page.elements, 'link "Second page"') });
    assert.equal(page.title, 'Second');
    assert.equal(page.navigated, true);
    page = await run({ action: 'navigate', tabId, history: 'back' });
    page = await run({ action: 'navigate', tabId, url: `${site}/second` });
    assert.equal(page.title, 'Second');
    page = await run({ action: 'navigate', tabId, history: 'back' });
    assert.notEqual(page.title, 'Second');

    const read = await run({ action: 'read_text', tabId });
    assert.match(String(read.content), /Extension check/);

    // The user presses "Stop all" in the toolbar popup while the Bot is at work: the app hears it.
    const worker = context.serviceWorkers().find((item) => item.url().includes('background.js'))!;
    const popup = await context.newPage();
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.locator('#stop').click();
    await until(() => stops.length === 1, 'the stop to reach the app');
    assert.deepEqual(stops, [undefined]);
    await popup.close();
    control.release('run-1');

    await run({ action: 'close_tab', tabId }, 'run-2');
    const after = await run({ action: 'list_tabs' }, 'run-2');
    assert.ok(!(after.tabs as Array<{ tabId: number }>).some((tab) => tab.tabId === tabId));
    console.log('Browser extension check passed');
  } finally {
    await context.close();
    await bridge.stop();
    server.close();
    rmSync(profile, { recursive: true, force: true });
    rmSync(extension, { recursive: true, force: true });
  }
}

await main();
