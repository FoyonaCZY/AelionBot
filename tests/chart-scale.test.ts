import test from 'node:test';
import assert from 'node:assert/strict';
import { axisDomain, formatValue, labelStep, monotonePath, niceScale, runs } from '../shared/chat/chart-scale';

test('axes round outward to steps of 1, 2, 2.5 or 5', () => {
  assert.deepEqual(niceScale(0, 87), { min: 0, max: 100, step: 20, ticks: [0, 20, 40, 60, 80, 100] });
  assert.deepEqual(niceScale(-13, 42).ticks, [-20, 0, 20, 40, 60]);
  assert.deepEqual(niceScale(0.01, 0.083).ticks, [0, 0.02, 0.04, 0.06, 0.08, 0.1]);
  // One value still gets an axis, from zero.
  assert.deepEqual(niceScale(5, 5).ticks.at(0), 0);
  assert.ok(niceScale(5, 5).max >= 7.5);
  assert.deepEqual(niceScale(Number.NaN, 3).ticks, [0, 0.2, 0.4, 0.6, 0.8, 1]);
});

test('bars start at zero, lines only when their values sit near it', () => {
  assert.equal(axisDomain([120, 130], { zero: true }).min, 0);
  assert.ok(axisDomain([120, 130], { zero: false }).min > 100);
  assert.equal(axisDomain([20, 100], { zero: false }).min, 0);
  const fixed = axisDomain([1, 2], { zero: false, min: -5, max: 5 });
  assert.deepEqual([fixed.min, fixed.max], [-5, 5]);
  assert.ok(fixed.ticks.every((value) => value >= -5 && value <= 5));
});

test('smoothed lines never overshoot the data, and gaps split a line', () => {
  const points = [
    { x: 0, y: 10 },
    { x: 10, y: 10 },
    { x: 20, y: 50 },
    { x: 30, y: 52 },
    { x: 40, y: 0 },
  ];
  const path = monotonePath(points),
    numbers = [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0])),
    ys = numbers.filter((_, index) => index % 2 === 1);
  assert.ok(path.startsWith('M0,10C'));
  assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= 52, path);
  assert.equal(monotonePath(points.slice(0, 2)), 'M0,10L10,10');
  assert.equal(monotonePath([]), '');
  assert.deepEqual(
    runs([1, null, 2, 3, null]).map((run) => run.map((point) => point.index)),
    [[0], [2, 3]],
  );
});

test('values carry their unit where a reader expects it', () => {
  assert.equal(formatValue(12.5, 'zh-CN', '%'), '12.5%');
  assert.equal(formatValue(1240, 'zh-CN', '万元'), '1,240万元');
  assert.equal(formatValue(1240, 'en', 'kg'), '1,240 kg');
  assert.equal(formatValue(-30, 'en', '$'), '-$30');
  assert.equal(formatValue(1234567, 'en', '', true), '1.2M');
  assert.equal(formatValue(0.1234, 'en'), '0.1234');
  // Labels that do not fit side by side are thinned out.
  assert.equal(labelStep(['一月', '二月', '三月', '四月'], 400), 1);
  assert.ok(
    labelStep(
      Array.from({ length: 60 }, (_, index) => `2026-${index}`),
      300,
    ) > 4,
  );
});
