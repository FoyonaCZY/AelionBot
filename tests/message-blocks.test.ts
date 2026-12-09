import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  blockTsv,
  calculate,
  choicesReply,
  createMessageBlock,
  formReply,
  evaluateFormula,
  inlineBlock,
  messageBlockSegments,
  stripBlockMarkers,
  stripBlockPlacements,
  visualsAsText,
  widgetText,
  type CalculatorSpec,
} from '../shared/chat/message-blocks';

const stamp = '2026-01-01T00:00:00.000Z';
const make = (input: Record<string, unknown>) => createMessageBlock(input, randomUUID(), stamp);

const chart = {
  type: 'chart',
  title: '季度营收',
  spec: {
    chartType: 'bar',
    categories: ['Q1', 'Q2'],
    series: [{ name: '营收', values: [1240, 1480] }],
    unit: '万元',
  },
  fallback: 'Q1 营收 1,240 万元，Q2 1,480 万元',
};

const tax: CalculatorSpec = {
  inputs: [
    { id: 'gross', label: '税前月薪', type: 'money', value: 30000, unit: '元' },
    { id: 'social', label: '社保公积金', type: 'percent', value: 22 },
    { id: 'special', label: '专项附加扣除', type: 'money', value: 2000, unit: '元' },
  ],
  taxableFormula: 'gross*(1-social/100)-special-5000',
  brackets: [
    { upTo: 3000, rate: 0.03 },
    { upTo: 12000, rate: 0.1, quickDeduction: 210 },
    { upTo: 25000, rate: 0.2, quickDeduction: 1410 },
    { upTo: null, rate: 0.3, quickDeduction: 4410 },
  ],
  outputs: [
    { label: '税后到手', formula: 'gross-gross*social/100-result', unit: '元' },
    { label: '应纳税所得额', formula: 'taxable', unit: '元' },
    { label: '个人所得税', formula: 'result', unit: '元' },
  ],
};

test('a chart block keeps its data and fallback', () => {
  const block = make(chart);
  assert.equal(block.type, 'chart');
  assert.equal(block.version, 1);
  assert.equal(block.fallback, chart.fallback);
  if (block.type === 'chart') assert.deepEqual(block.spec.series[0].values, [1240, 1480]);
});

test('chart series must match categories and stay within limits', () => {
  assert.throws(
    () =>
      make({
        ...chart,
        spec: { ...chart.spec, series: [{ name: '营收', values: [1240] }] },
      }),
    { code: 'block.invalid' },
  );
  assert.throws(
    () =>
      make({
        ...chart,
        spec: {
          ...chart.spec,
          categories: Array.from({ length: 121 }, (_, i) => `C${i}`),
          series: [{ name: 'x', values: Array(121).fill(1) }],
        },
      }),
    { code: 'block.invalid' },
  );
});

test('fallback is required and bounded', () => {
  assert.throws(() => make({ ...chart, fallback: '' }), { code: 'block.invalid' });
  assert.throws(() => make({ ...chart, fallback: 'x'.repeat(601) }), { code: 'block.invalid' });
});

test('tables enforce column and row limits', () => {
  const table = {
    type: 'table',
    spec: { columns: [{ label: '渠道' }, { label: '转化率', format: 'percent' }], rows: [['搜索', 0.12]] },
    fallback: '搜索渠道转化率 12%',
  };
  assert.equal(make(table).type, 'table');
  assert.throws(() => make({ ...table, spec: { columns: [], rows: [] } }), { code: 'block.invalid' });
  assert.throws(
    () => make({ ...table, spec: { ...table.spec, rows: Array.from({ length: 201 }, () => ['x', 0.1]) } }),
    { code: 'block.invalid' },
  );
});

test('a tax calculator computes the bracket, tax and net pay', () => {
  const block = make({
    type: 'calculator',
    title: '税后收入估算',
    spec: tax,
    fallback: '税前 30,000 元，税后 21,530 元',
  });
  assert.equal(block.type, 'calculator');
  const result = calculate(tax);
  assert.equal(result.values.gross, 30000);
  assert.equal(result.primary, 1870);
  assert.equal(result.outputs[0].value, 21530);
  assert.equal(result.outputs[1].value, 16400);
});

test('formulas reject unknown names and prototype keys', () => {
  assert.equal(evaluateFormula('min(2, 3) * 4', {}), 8);
  assert.throws(() => evaluateFormula('unknown + 1', {}), { code: 'block.invalid' });
  assert.throws(() => evaluateFormula('constructor', {}), { code: 'block.invalid' });
  assert.throws(() => evaluateFormula('__proto__', {}), { code: 'block.invalid' });
  assert.throws(() => evaluateFormula('1 / 0', {}), { code: 'block.invalid' });
});

test('a calculator with an invalid formula is rejected before display', () => {
  assert.throws(
    () =>
      make({
        type: 'calculator',
        spec: { ...tax, outputs: [{ label: '结果', formula: 'nope' }] },
        fallback: '测试',
      }),
    { code: 'block.invalid' },
  );
});

test('markers interleave blocks between paragraphs and unused blocks follow the text', () => {
  const first = make(chart),
    second = make({
      type: 'metrics',
      spec: { items: [{ label: '全年营收', value: '6,860 万' }] },
      fallback: '全年营收 6,860 万元',
    });
  const segments = messageBlockSegments(`第一段\n[[block:${first.id}]]\n第二段\n[[block:${second.id}]]`, [
    first,
    second,
  ]);
  assert.deepEqual(
    segments.map((segment) => segment.kind),
    ['text', 'block', 'text', 'block'],
  );
  const trailing = messageBlockSegments('只有文字', [first]);
  assert.deepEqual(
    trailing.map((segment) => segment.kind),
    ['text', 'block'],
  );
  const unknown = messageBlockSegments(`文字[[block:missing]]`, [first]);
  assert.deepEqual(
    unknown.map((segment) => segment.kind),
    ['text', 'block'],
  );
  assert.equal(stripBlockMarkers(`文字[[block:${first.id}]]`), '文字');
});

test('a marker the model named itself anchors the next stored block', () => {
  const block = make(chart),
    segments = messageBlockSegments('结论[[block:rates]]之后的段落', [block]);
  assert.deepEqual(
    segments.map((segment) => segment.kind),
    ['text', 'block', 'text'],
  );
  assert.equal(segments[0].kind === 'text' ? segments[0].text : '', '结论');
  assert.equal(segments[2].kind === 'text' ? segments[2].text : '', '之后的段落');
});

test('a placement marker without any stored block never reaches the reader', () => {
  const segments = messageBlockSegments('正文\n\n[[block:rates]]\n\n后面', []);
  assert.deepEqual(segments, [{ kind: 'text', text: '正文\n\n后面' }]);
  assert.equal(stripBlockPlacements('正文\n[[block:rates]]\n后面'), '正文\n\n后面');
  assert.equal(stripBlockPlacements('正文里的 [[block:rates]] 只是文字'), '正文里的 [[block:rates]] 只是文字');
});

test('blocks written as fences in a reply are checked like stored blocks and read as plain text', () => {
  const metrics = inlineBlock(
    'metrics',
    JSON.stringify({
      title: '全年关键指标',
      items: [{ label: '全年营收', value: '6,860 万', delta: '+18.2%', tone: 'up' }],
    }),
  );
  assert.equal(metrics.type, 'metrics');
  assert.equal(metrics.title, '全年关键指标');
  assert.equal(metrics.fallback, '全年关键指标：全年营收 6,860 万（+18.2%）');
  // A wrapped spec works too; a broken one names the problem.
  assert.equal(inlineBlock('callout', '{"spec":{"tone":"info","text":"注意"}}').type, 'callout');
  assert.throws(() => inlineBlock('chart', '{"chartType":"bar"'), /JSON/);
  assert.throws(() => inlineBlock('chart', '{"chartType":"radar","categories":[],"series":[]}'), /chartType/);
  const reply = [
    '结论在前。',
    '```table',
    '{"columns":[{"label":"等级"},{"label":"定位"}],"rows":[["Gold","基础权益"],["Infinite","高端"]]}',
    '```',
    '```widget',
    '<style>.card{color:red}</style><div class="card"><b>Visa</b> Infinite</div><script>alert(1)</script>',
    '```',
    '```js',
    'console.log(1)',
    '```',
  ].join('\n');
  assert.equal(
    visualsAsText(reply),
    [
      '结论在前。',
      '等级 | 定位\nGold | 基础权益\nInfinite | 高端',
      'Visa Infinite',
      '```js',
      'console.log(1)',
      '```',
    ].join('\n'),
  );
  assert.equal(widgetText('<svg><text>x</text></svg>'), '（这里有一个图示，请在 AelionBot 里查看）');
});

test('charts mix bars and lines on two axes, with reference lines, and copy as cells', () => {
  const block = inlineBlock(
    'chart',
    JSON.stringify({
      title: '营收与增速',
      chartType: 'bar',
      categories: ['Q1', 'Q2'],
      series: [
        { name: '营收', values: [12, 15] },
        { name: '增速', values: [8.5, null], type: 'line', axis: 'right' },
      ],
      unit: '亿元',
      rightUnit: '%',
      referenceLines: [{ value: 14, label: '目标' }],
    }),
  );
  assert.equal(block.type, 'chart');
  if (block.type !== 'chart') return;
  assert.deepEqual(block.spec.series[1], { name: '增速', values: [8.5, null], type: 'line', axis: 'right' });
  assert.deepEqual(block.spec.referenceLines, [{ value: 14, label: '目标' }]);
  assert.equal(blockTsv(block), '\t营收\t增速\nQ1\t12\t8.5\nQ2\t15\t');
  for (const bad of [{ type: 'pie' }, { axis: 'top' }])
    assert.throws(
      () => inlineBlock('chart', JSON.stringify({ ...block.spec, series: [{ name: 'x', values: [1, 2], ...bad }] })),
      { code: 'block.invalid' },
    );
  assert.throws(
    () => inlineBlock('chart', JSON.stringify({ ...block.spec, referenceLines: Array(5).fill({ value: 1 }) })),
    { code: 'block.invalid' },
  );
});

test('metrics take a hint and a trend, tables colour deltas and draw bars in a chosen currency', () => {
  const metrics = inlineBlock(
    'metrics',
    JSON.stringify({ items: [{ label: '订单', value: 1280, delta: '+12%', hint: '较上周', trend: [3, 5, 4, 8] }] }),
  );
  assert.equal(metrics.type === 'metrics' && metrics.spec.items[0].value, '1280');
  assert.throws(() => inlineBlock('metrics', JSON.stringify({ items: [{ label: 'x', value: '1', trend: [1] }] })), {
    code: 'block.invalid',
  });
  const table = inlineBlock(
    'table',
    JSON.stringify({
      columns: [{ label: '城市' }, { label: '变化', format: 'delta' }, { label: '销量', format: 'bar' }],
      rows: [['上海', 0.5, 120]],
      currency: 'usd',
    }),
  );
  assert.equal(table.type === 'table' && table.spec.currency, 'USD');
  assert.equal(blockTsv(table), '城市\t变化\t销量\n上海\t0.5\t120');
  assert.throws(() => inlineBlock('table', JSON.stringify({ columns: [{ label: 'a' }], rows: [], currency: '美元' })), {
    code: 'block.invalid',
  });
});

test('choices send what the user taps, and read as a numbered list elsewhere', () => {
  const block = inlineBlock(
    'choices',
    JSON.stringify({
      question: '下一步做什么？',
      options: ['先出初稿', { label: '再调研一下', description: '多看三家竞品', reply: '先多调研三家竞品' }],
    }),
  );
  if (block.type !== 'choices') throw new Error(block.type);
  assert.equal(choicesReply(block.spec, [0]), '先出初稿');
  assert.equal(choicesReply(block.spec, [1]), '先多调研三家竞品');
  assert.equal(choicesReply({ ...block.spec, multiple: true }, [0, 1]), '先出初稿、先多调研三家竞品');
  assert.equal(
    visualsAsText('```choices\n' + JSON.stringify(block.spec) + '\n```'),
    '下一步做什么？\n1. 先出初稿\n2. 再调研一下 — 多看三家竞品',
  );
  for (const options of [['只有一个'], Array.from({ length: 9 }, (_, i) => `选项${i}`)])
    assert.throws(() => inlineBlock('choices', JSON.stringify({ options })), { code: 'block.invalid' });
});

test('a form checks its fields and sends the filled answers as one message', () => {
  const block = inlineBlock(
    'form',
    JSON.stringify({
      title: '出差信息',
      fields: [
        { id: 'city', label: '目的地', required: true },
        { id: 'days', label: '天数', type: 'number', unit: '天', value: 2 },
        { id: 'hotel', label: '需要订酒店', type: 'toggle' },
        { id: 'class', label: '舱位', type: 'select', options: ['经济舱', '公务舱'] },
        { id: 'needs', label: '偏好', type: 'multiselect', options: ['靠窗', '安静'], value: ['安静', '不存在'] },
        { id: 'note', label: '备注', type: 'textarea' },
      ],
    }),
  );
  if (block.type !== 'form') throw new Error(block.type);
  assert.deepEqual(block.spec.fields[4].value, ['安静']);
  assert.equal(
    formReply(
      block.spec,
      { city: ' 深圳 ', days: 3, hotel: false, class: '经济舱', needs: ['靠窗'], note: '' },
      block.title,
    ),
    '出差信息\n目的地：深圳\n天数：3 天\n需要订酒店：否\n舱位：经济舱\n偏好：靠窗',
  );
  assert.match(visualsAsText('```form\n' + JSON.stringify(block.spec) + '\n```'), /- 目的地 \*\n- 天数/);
  for (const fields of [
    [{ id: 'a', label: '甲', type: 'select' }],
    [{ id: 'a', label: '甲', type: 'color' }],
    [
      { id: 'a', label: '甲' },
      { id: 'a', label: '乙' },
    ],
  ])
    assert.throws(() => inlineBlock('form', JSON.stringify({ fields })), { code: 'block.invalid' });
});
