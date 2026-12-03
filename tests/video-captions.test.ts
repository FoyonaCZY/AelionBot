import test from 'node:test';
import assert from 'node:assert/strict';
import { captionWidth, splitIntoCues } from '../electron/core/video/video-captions';

test('caption width counts CJK and full-width characters as two', () => {
  assert.equal(captionWidth('abc'), 3);
  assert.equal(captionWidth('你好'), 4);
  assert.equal(captionWidth('OK，好'), 6);
});

test('a short phrase is one caption over its own time', () => {
  assert.deepEqual(splitIntoCues([{ startUs: 1_000_000, endUs: 2_500_000, text: ' Hello there. ' }]), [
    { startUs: 1_000_000, endUs: 2_500_000, text: 'Hello there.' },
  ]);
});

test('sentences end their captions and CJK captions drop the punctuation at their ends', () => {
  const cues = splitIntoCues([{ startUs: 0, endUs: 4_000_000, text: '你好，世界。今天天气很好！' }]);
  assert.deepEqual(
    cues.map((cue) => cue.text),
    ['你好，世界', '今天天气很好！'],
  );
  // Time is shared by width: 5 + 6 characters (the full-width punctuation counts too).
  assert.equal(cues[0]!.startUs, 0);
  assert.equal(cues[1]!.endUs, 4_000_000);
  assert.equal(cues[0]!.endUs, cues[1]!.startUs);
  assert.ok(Math.abs(cues[0]!.endUs - 4_000_000 * (12 / 26)) < 2);
});

test('long phrases break after a comma once the line is half full, else where it is full', () => {
  const text = 'This is a fairly long sentence, which keeps going for quite a while without stopping at all';
  const cues = splitIntoCues([{ startUs: 0, endUs: 9_000_000, text }], { maxChars: 40, maxCueUs: 60_000_000 });
  assert.equal(cues[0]!.text, 'This is a fairly long sentence,');
  for (const cue of cues) assert.ok(captionWidth(cue.text) <= 40, cue.text);
  assert.equal(cues.map((cue) => cue.text).join(' '), text);
  assert.deepEqual([cues[0]!.startUs, cues.at(-1)!.endUs], [0, 9_000_000]);
});

test('captions stay within the longest time on screen, and words are never split', () => {
  const cues = splitIntoCues(
    [
      {
        startUs: 10_000_000,
        endUs: 22_000_000,
        text: 'one two three four five six seven eight nine ten eleven twelve',
      },
    ],
    { maxCueUs: 3_000_000, maxChars: 80 },
  );
  assert.ok(cues.length >= 4);
  for (const cue of cues) assert.ok(cue.endUs - cue.startUs <= 3_000_000 + 1, `${cue.text} is too long`);
  assert.equal(
    cues
      .map((cue) => cue.text)
      .join(' ')
      .split(' ').length,
    12,
  );
  for (let index = 1; index < cues.length; index += 1) assert.equal(cues[index]!.startUs, cues[index - 1]!.endUs);
});

test('mixed CJK and Latin keeps Latin words whole', () => {
  const cues = splitIntoCues([{ startUs: 0, endUs: 2_000_000, text: '我们用Python处理视频数据' }], { maxChars: 12 });
  assert.ok(cues.some((cue) => cue.text.includes('Python')));
  for (const cue of cues) assert.ok(captionWidth(cue.text) <= 12, cue.text);
});

test('phrases come out in time order and empty ones are skipped', () => {
  const cues = splitIntoCues([
    { startUs: 5_000_000, endUs: 6_000_000, text: 'second' },
    { startUs: 1_000_000, endUs: 2_000_000, text: 'first' },
    { startUs: 3_000_000, endUs: 3_000_000, text: 'empty time' },
    { startUs: 7_000_000, endUs: 8_000_000, text: '   ' },
  ]);
  assert.deepEqual(
    cues.map((cue) => cue.text),
    ['first', 'second'],
  );
});
