import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import test from 'node:test';
import { cssImage, retainCssImages } from '../src/preview/video-studio/css-image';

const bytes = Buffer.alloc(9000, 7);
const poster = () => ['data:image/png;base64,', bytes.toString('base64')].join('');
const urlOf = (css: string) => /^url\("(.*)"\)$/.exec(css)?.[1] ?? '';

test('a big data URL goes into CSS as one short blob: URL holding the same picture', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = retainCssImages();
  try {
    const css = cssImage(poster());
    assert.match(css, /^url\("blob:/);
    assert.ok(css.length < 100);
    // Another copy of the same picture (a new revision of the project) gets the same URL.
    assert.equal(cssImage(poster()), css);
    const blob = resolveObjectURL(urlOf(css));
    assert.equal(blob?.type, 'image/png');
    assert.deepEqual(Buffer.from(await blob!.arrayBuffer()), bytes);
  } finally {
    release();
    t.mock.timers.tick(30_000);
  }
});

test('small data URLs and other URLs stay as they are, quoted for CSS', () => {
  assert.equal(cssImage('data:image/png;base64,AAAA'), 'url("data:image/png;base64,AAAA")');
  assert.equal(cssImage('https://example.test/a"b.png'), 'url("https://example.test/a%22b.png")');
  const notBase64 = `data:image/svg+xml,${'<svg/>'.repeat(1000)}`;
  assert.equal(urlOf(cssImage(notBase64)), notBase64);
});

test('the blob URLs are released a while after the last studio closes, unless another opens', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = retainCssImages();
  const url = urlOf(cssImage(poster()));
  first();
  // A studio opening straight after keeps them.
  const second = retainCssImages();
  t.mock.timers.tick(60_000);
  assert.ok(resolveObjectURL(url));
  second();
  t.mock.timers.tick(10_000);
  assert.ok(resolveObjectURL(url), 'still there just after closing');
  t.mock.timers.tick(30_000);
  assert.equal(resolveObjectURL(url), undefined);
  // A later studio makes them again.
  const third = retainCssImages();
  assert.match(cssImage(poster()), /^url\("blob:/);
  assert.notEqual(urlOf(cssImage(poster())), url);
  third();
});
