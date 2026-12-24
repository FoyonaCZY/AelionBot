import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers';
import { highlightedLines, jsonFolds } from '../src/preview/code-lines';
import { closeTab, openTab, turnTab } from '../src/preview/preview-tabs';
import { csvRows } from '../src/preview/preview-utils';
import {
  cellNumber,
  columnName,
  numericColumns,
  sheetSeparator,
  sheetStats,
  sheetView,
  type SheetRow,
} from '../src/preview/sheet-data';
import { changedRanges } from '../src/preview/text-changes';
import { textMatches } from '../src/preview/text-index';
import type { PreviewItem } from '../src/preview/FilePreviewContext';
import { annotationContext, PIN, pinTitle, validateAnnotations } from '../shared/preview/preview-annotations';
import type { PreviewAnnotation } from '../shared/types/preview-editor-types';
import type { DesignSystems } from '../electron/core/designer/design-systems';
import { DesignStore } from '../electron/core/designer/design-store';
import { DesignerFiles } from '../electron/core/designer/designer-files';
import { ArtifactService } from '../electron/core/attachments/artifacts';
import { Store } from '../electron/core/storage/store';
import type { VmController } from '../electron/core/vm/vm';

const item = (id: string, siblings?: PreviewItem[]): PreviewItem => ({
  id,
  name: id,
  size: 0,
  load: async () => ({ kind: 'text' }),
  ...(siblings ? { siblings } : {}),
});
const names = (tabs: { items: PreviewItem[]; index: number }) =>
  tabs.items.map((entry, i) => (i === tabs.index ? `[${entry.id}]` : entry.id)).join(' ');

test('opening a file adds a tab beside the current one, and a file already open keeps its tab', () => {
  let tabs = openTab(undefined, item('a'));
  tabs = openTab(tabs, item('b'));
  tabs = openTab(tabs, item('c'));
  assert.equal(names(tabs), 'a b [c]');
  tabs = openTab(tabs, item('a'));
  assert.equal(names(tabs), '[a] b c');
  assert.equal(names(openTab(tabs, item('d'))), 'a [d] b c');
});
test('closing a tab brings its neighbour forward and leaves other tabs where they are', () => {
  const tabs = { items: ['a', 'b', 'c'].map((id) => item(id)), index: 1 };
  assert.equal(names(closeTab(tabs, 1)), 'a [c]');
  assert.equal(names(closeTab(tabs, 0)), '[b] c');
  assert.equal(names(closeTab({ ...tabs, index: 2 }, 2)), 'a [b]');
  assert.deepEqual(closeTab({ items: [item('a')], index: 0 }, 0), { items: [], index: 0 });
});
test('a full strip closes the tab opened longest ago, but never one with unsaved changes', () => {
  let tabs = openTab(undefined, item('0'));
  for (let i = 1; i < 12; i++) tabs = openTab(tabs, item(String(i)));
  tabs = openTab(tabs, item('new'), ['0']);
  assert.equal(tabs.items.length, 12);
  assert.ok(tabs.items.some((entry) => entry.id === '0'));
  assert.ok(!tabs.items.some((entry) => entry.id === '1'));
  assert.equal(tabs.items[tabs.index].id, 'new');
});
test('paging through pictures stays in one tab', () => {
  const pictures = ['p1', 'p2', 'p3'].map((id) => item(id)),
    tabs = openTab(openTab(undefined, item('a')), item('p1', pictures)),
    next = turnTab(tabs, pictures[1]);
  assert.equal(names(next), 'a [p2]');
  assert.deepEqual(next.items[1].siblings, pictures);
});

test('changes are reported as ranges in the new text, with an empty range for a deletion', () => {
  assert.deepEqual(changedRanges(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(changedRanges(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e']), [
    { from: 1, to: 2 },
    { from: 4, to: 5 },
  ]);
  assert.deepEqual(changedRanges(['a', 'b', 'c'], ['a', 'c']), [{ from: 1, to: 1 }]);
  assert.deepEqual(changedRanges([], ['a']), [{ from: 0, to: 1 }]);
});
test('a highlight that spans lines is closed and reopened on each of them', () => {
  assert.deepEqual(highlightedLines('a <span class="c">/* one\ntwo */</span> b\n'), [
    'a <span class="c">/* one</span>',
    '<span class="c">two */</span> b',
    '',
  ]);
});
test('JSON folds pair brackets by line and ignore brackets inside strings', () => {
  const code = ['{', '  "a": "}{",', '  "b": [', '    1', '  ],', '  "c": { "d": 1 }', '}'].join('\n');
  assert.deepEqual([...jsonFolds(code)].sort(), [
    [0, 6],
    [2, 4],
  ]);
});
test('search ignores case, treats the query as plain text and lets spaces match line breaks', () => {
  assert.deepEqual(textMatches('One one', 'ONE'), [
    { from: 0, to: 3 },
    { from: 4, to: 7 },
  ]);
  assert.deepEqual(textMatches('a.b axb', 'a.b'), [{ from: 0, to: 3 }]);
  assert.deepEqual(textMatches('first\n  second', 'first second'), [{ from: 0, to: 14 }]);
  assert.deepEqual(textMatches('anything', '  '), []);
});

const rows = (cells: string[][]): SheetRow[] => cells.map((row, at) => ({ cells: row, at }));
test('sheet cells read as numbers with separators, currencies, percentages and decimal commas', () => {
  for (const [cell, value] of [
    ['1,234.5', 1234.5],
    ['1.234,56', 1234.56],
    ['12,50', 12.5],
    ['€ 9.90', 9.9],
    ['6.7%', 6.7],
    ['(300)', -300],
    ['-4', -4],
  ] as const)
    assert.equal(cellNumber(cell), value, cell);
  for (const cell of ['', 'abc', '2026-01-01', '1.2.3', '12:30']) assert.equal(cellNumber(cell), undefined, cell);
});
test('a sheet recognises its separator and its columns of numbers', () => {
  assert.equal(sheetSeparator('a;b;c\n1,5;2;3'), ';');
  assert.equal(sheetSeparator('"a;b",c\n'), ',');
  assert.equal(sheetSeparator('a\tb\n'), '\t');
  assert.deepEqual(csvRows('a;b\n"x;y";2', ';'), [
    ['a', 'b'],
    ['x;y', '2'],
  ]);
  assert.deepEqual(
    numericColumns(
      rows([
        ['a', '1'],
        ['b', ''],
        ['3', '2.5'],
      ]),
      2,
    ),
    [false, true],
  );
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
});
test('a sheet sorts numbers by value with empty cells last, and filters by text and by value', () => {
  const data = rows([
    ['b', '10'],
    ['a', ''],
    ['c', '9'],
    ['B2', '1,000'],
  ]);
  const order = (view: SheetRow[]) => view.map((row) => row.at);
  assert.deepEqual(order(sheetView(data, new Map(), { column: 1, down: false })), [2, 0, 3, 1]);
  assert.deepEqual(order(sheetView(data, new Map(), { column: 1, down: true })), [3, 0, 2, 1]);
  assert.deepEqual(order(sheetView(data, new Map([[0, { text: 'B' }]]), undefined)), [0, 3]);
  assert.deepEqual(order(sheetView(data, new Map([[0, { values: ['a', 'c'] }]]), undefined)), [1, 2]);
  assert.deepEqual(sheetView(data, new Map([[0, { values: [] }]]), undefined), []);
  assert.deepEqual(sheetStats(['1', '2.5', 'x', '']), { count: 3, numbers: 2, sum: 3.5, average: 1.75 });
});

test('a comment on a selection carries its words and where they are', () => {
  const mark: PreviewAnnotation = {
    id: 'q',
    type: 'rect',
    x: 0.1,
    y: 0.2,
    w: 0.3,
    h: 0.05,
    color: PIN.mine,
    n: 2,
    text: '写短一点',
    quote: true,
    elementText: '很长的一句'.repeat(60),
    lines: { from: 12, to: 18 },
  };
  assert.deepEqual(validateAnnotations([mark]), [mark]);
  assert.equal(pinTitle(mark), '选中文字');
  assert.equal(pinTitle({ ...mark, cells: 'B3:D5' }), '单元格');
  // A region dragged on a page also holds words, but it is still a region.
  assert.equal(pinTitle({ ...mark, quote: undefined }), '区域');
  const context = annotationContext([mark]);
  assert.match(context, /^#2 选中文字/);
  assert.ok(context.includes('原文：' + mark.elementText));
  assert.match(context, /第 12–18 行/);
  assert.match(annotationContext([{ ...mark, lines: undefined, cells: 'B3:D5' }], { en: true }), /cells B3:D5/);
  for (const bad of [{ lines: { from: 3, to: 2 } }, { lines: { from: 0, to: 2 } }, { cells: 'B3; rm' }])
    assert.throws(() => validateAnnotations([{ ...mark, ...bad }]), { code: 'preview.annotation_invalid' });
});

test('the state of a design page changes with the page and with what is around it', async (t) => {
  const dir = tempDir(t, 'aelion-preview-state-'),
    store = new Store(dir),
    designs = new DesignStore(store, {} as DesignSystems),
    files = new DesignerFiles(store, designs),
    artifacts = new ArtifactService(store, { state: { status: 'stopped' } } as unknown as VmController);
  artifacts.designerFiles = files;
  const bot = store.data.bots[0],
    folder = join(dir, 'work');
  mkdirSync(join(folder, 'css'), { recursive: true });
  const session = {
    id: 's',
    botId: bot.id,
    location: 'host',
    workspaceDir: folder,
    workspacePath: `designers/${bot.id}/s`,
  };
  designs.data.sessions.push(session as never);
  const path = session.workspacePath + '/index.html',
    write = (name: string, text: string, at: number) => {
      writeFileSync(join(folder, name), text);
      utimesSync(join(folder, name), at, at);
    };
  write('index.html', '<h1>1</h1>', 1000);
  write('css/site.css', 'a{}', 1000);
  const first = await artifacts.fileState(bot.id, path);
  assert.deepEqual(await artifacts.fileState(bot.id, path), first);
  write('css/site.css', 'b{}', 2000);
  const styled = await artifacts.fileState(bot.id, path);
  assert.equal(styled?.file, first?.file);
  assert.notEqual(styled?.around, first?.around);
  write('index.html', '<h1>2</h1>', 3000);
  assert.notEqual((await artifacts.fileState(bot.id, path))?.file, first?.file);
  // Notes beside a page are not part of it, and a plain file watches only itself.
  write('notes.txt', 'x', 4000);
  assert.equal((await artifacts.fileState(bot.id, path))?.around, styled?.around);
  assert.equal((await artifacts.fileState(bot.id, session.workspacePath + '/notes.txt'))?.around, '');
});
test('the work computer is asked about a file only while its Bot is working there', async (t) => {
  let calls = 0;
  const store = new Store(tempDir(t, 'aelion-preview-vm-state-')),
    vm = {
      state: { status: 'ready' },
      executePython: async () => {
        calls++;
        return { exitCode: 0, stdout: '{"file":"3:1","around":""}', stderr: '' };
      },
    },
    artifacts = new ArtifactService(store, vm as unknown as VmController),
    bot = store.data.bots[0];
  assert.equal(await artifacts.fileState(bot.id, 'notes.md'), null);
  assert.equal(calls, 0);
  store.data.runs.push({ id: 'r', botId: bot.id, status: 'running' } as never);
  assert.deepEqual(await artifacts.fileState(bot.id, 'notes.md'), { file: '3:1', around: '' });
  vm.state.status = 'stopped';
  assert.equal(await artifacts.fileState(bot.id, 'notes.md'), null);
  assert.equal(calls, 1);
});
