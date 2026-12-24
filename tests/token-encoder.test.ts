import assert from 'node:assert/strict';
import test from 'node:test';
import { getEncoding } from 'js-tiktoken';
import { countTokens } from '../electron/core/context/token-encoder';

test('token counts are those of the reference tokenizer', () => {
  const reference = getEncoding('o200k_base'),
    samples = [
      '',
      ' ',
      "Hello, world! It's 2026 — naïve café façade.",
      '工作电脑里的文件只在 Bot 运行时自动更新，其他时候用“更多 → 重新加载”。',
      '한국어와 日本語とРусский العربية हिन्दी',
      '👩‍👩‍👧‍👦🏳️‍🌈 emoji \ud83d lone surrogate',
      'function f(a: number) {\r\n\tif (a >= 10_000) return `${a}`;\n\n\n    }\n',
      '<|endoftext|> <|fim_prefix|>',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      '\u0000\u0001\u007f\u0080ÿ',
      'supercalifragilisticexpialidocious_AntidisestablishmentarianismXYZ',
      JSON.stringify({ path: 'D:\\work\\a b.txt', data: 'iVBORw0KGgoAAAANSUhEUgAAAAUA+/9k==', n: [1.5e-7, null] }),
    ];
  let seed = 5;
  const random = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n,
    alphabet = [...'etaoin ETAOIN 0123456789 \n\t.,;:_-(){}[]"\'的一是不了在有和人這é한🙂ß'];
  for (let i = 0; i < 300; i++)
    samples.push(Array.from({ length: 1 + random(120) }, () => alphabet[random(alphabet.length)]).join(''));
  for (const text of samples)
    assert.equal(countTokens(text), reference.encode(text, [], []).length, JSON.stringify(text));
});
