import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { ChangeNav } from './ChangeNav';
import { PreviewIcon } from './PreviewIcon';
import { PreviewToolbar } from './PreviewToolbar';
import { usePreviewFind, usePreviewRuntime } from './preview-runtime';
import { useScrollMemory } from './preview-memory';
import { csvRows } from './preview-utils';
import {
  columnName,
  numericColumns,
  sheetSeparator,
  sheetStats,
  sheetView,
  type SheetFilter,
  type SheetRow,
  type SheetSort,
} from './sheet-data';
import { changedRanges } from './text-changes';
import './sheet-preview.css';

const ROW = 32,
  HEAD = 36,
  /** Rows drawn beyond what is in view, so a fast scroll does not outrun them. */
  SPARE = 12,
  MAX_CHOICES = 200;
interface Cell {
  row: number;
  column: number;
}
const ruler = () => document.createElement('canvas').getContext('2d');

/** A CSV file as a sheet: sorted and filtered by its headers, with its first column and header row in place. */
export function SheetPreview({
  id,
  content,
  before,
  onSeen,
}: {
  id: string;
  content: string;
  /** What the file said when it was last on screen, to mark what changed since. */
  before?: string;
  onSeen?: () => void;
}) {
  const { t, language } = useI18n(),
    runtime = usePreviewRuntime(),
    view = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLDivElement>(null);
  const { header, rows, columns } = useMemo(() => {
    const table = csvRows(content.replace(/^\uFEFF/, ''), sheetSeparator(content));
    return {
      header: table[0] || [],
      rows: table.slice(1).map((cells, at): SheetRow => ({ cells, at })),
      columns: table.slice(0, 2000).reduce((most, row) => Math.max(most, row.length), 0),
    };
  }, [content]);
  const [sort, setSort] = useState<SheetSort>(),
    [filters, setFilters] = useState<Map<number, SheetFilter>>(new Map()),
    [menu, setMenu] = useState<{ column: number; left: number; top: number }>(),
    [widths, setWidths] = useState<number[]>([]),
    [range, setRange] = useState<{ from: Cell; to: Cell }>(),
    [scroll, setScroll] = useState({ top: 0, height: 600 }),
    [found, setFound] = useState<{ cells: Cell[]; at: number; query: string }>();
  const numeric = useMemo(() => numericColumns(rows, columns), [rows, columns]),
    shown = useMemo(() => sheetView(rows, filters, sort), [rows, filters, sort]);
  // Another file, or the same one with other columns, starts over; a new version keeps the sorting and filters.
  const shape = id + '|' + header.join('|');
  useEffect(() => {
    setSort(undefined);
    setFilters(new Map());
    setRange(undefined);
  }, [shape]);
  useLayoutEffect(() => {
    const pen = ruler(),
      style = view.current && getComputedStyle(view.current);
    if (!pen || !style) return;
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    setWidths(
      Array.from({ length: columns }, (_, column) => {
        // Figures line up in columns here, which sets them a little wider than the ruler does.
        let width = pen.measureText(header[column] || '').width + 60;
        for (const row of rows.slice(0, 200))
          width = Math.max(width, pen.measureText((row.cells[column] || '').slice(0, 80)).width * 1.12 + 26);
        return Math.round(Math.max(64, Math.min(320, width)));
      }),
    );
  }, [shape]);
  useScrollMemory(view, id, widths.length > 0);
  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    const read = () => setScroll({ top: el.scrollTop, height: el.clientHeight });
    const observer = new ResizeObserver(read);
    observer.observe(el);
    el.addEventListener('scroll', read, { passive: true });
    read();
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', read);
    };
  }, []);

  // ---------- What changed since it was last seen ----------
  const changes = useMemo(() => {
    const marks = new Map<number, Set<number> | true>(),
      places: number[] = [];
    if (before === undefined) return { marks, places };
    const old = csvRows(before.replace(/^\uFEFF/, ''), sheetSeparator(before)).slice(1),
      line = (cells: string[]) => cells.join('\u001f');
    for (const { from, to } of changedRanges(
      old.map(line),
      rows.map((row) => line(row.cells)),
    )) {
      places.push(Math.min(from, rows.length - 1));
      for (let at = from; at < to; at++) {
        // A row that kept most of its cells was edited: mark the cells. Otherwise the whole row is new.
        const same = old[at],
          differs = rows[at].cells.flatMap((cell, column) => (same?.[column] === cell ? [] : [column]));
        marks.set(at, same && differs.length <= rows[at].cells.length / 2 ? new Set(differs) : true);
      }
    }
    return { marks, places };
  }, [before, rows]);

  // ---------- Going to a cell ----------
  const lefts = useMemo(() => widths.reduce<number[]>((all, width) => [...all, all.at(-1)! + width], [0]), [widths]),
    gutter = 20 + String(rows.length + 1).length * 8,
    total = gutter + (lefts.at(-1) || 0);
  const showCell = (cell: Cell, centre = false) => {
    const el = view.current;
    if (!el) return;
    const top = cell.row * ROW,
      room = el.clientHeight - HEAD - 60,
      left = lefts[cell.column] || 0,
      pinned = gutter + (widths[0] || 0),
      width = widths[cell.column] || 0;
    if (top < el.scrollTop || top + ROW > el.scrollTop + room)
      el.scrollTop = centre ? top - room / 2 : top < el.scrollTop ? top : top + ROW - room;
    if (cell.column > 0) {
      if (left + gutter < el.scrollLeft + pinned) el.scrollLeft = left + gutter - pinned;
      else if (left + gutter + width > el.scrollLeft + el.clientWidth)
        el.scrollLeft = left + gutter + width - el.clientWidth;
    }
  };

  // ---------- Ctrl+F ----------
  const search = (query: string) => {
    const word = query.trim().toLowerCase(),
      cells: Cell[] = [];
    for (let row = 0; row < shown.length && cells.length < 5000; row++)
      shown[row].cells.forEach((cell, column) => {
        if (cell.toLowerCase().includes(word)) cells.push({ row, column });
      });
    return cells;
  };
  const showFound = (cells: Cell[], at: number, query: string) => {
    setFound({ cells, at, query });
    if (cells[at]) showCell(cells[at], true);
    runtime?.found({ active: cells.length ? at + 1 : 0, total: cells.length });
  };
  usePreviewFind((query, step) => {
    if (!query.trim()) {
      setFound(undefined);
      runtime?.found(undefined);
    } else if (!step || !found || found.query !== query) {
      const cells = search(query),
        top = Math.floor((view.current?.scrollTop || 0) / ROW);
      showFound(
        cells,
        Math.max(
          0,
          cells.findIndex((cell) => cell.row >= top),
        ),
        query,
      );
    } else if (found.cells.length)
      showFound(found.cells, (found.at + step + found.cells.length) % found.cells.length, query);
  });
  useEffect(() => {
    if (found) showFound(search(found.query), 0, found.query);
  }, [shown]);
  const hits = useMemo(() => new Set(found?.cells.map((cell) => cell.row + ':' + cell.column)), [found?.cells]),
    hit = found?.cells[found.at];

  // ---------- Selecting cells ----------
  useEffect(() => setRange(undefined), [shown]);
  const box = range && {
    top: Math.min(range.from.row, range.to.row),
    bottom: Math.min(shown.length - 1, Math.max(range.from.row, range.to.row)),
    left: Math.min(range.from.column, range.to.column),
    right: Math.max(range.from.column, range.to.column),
  };
  const picked = useMemo(
    () => (box ? shown.slice(box.top, box.bottom + 1).map((row) => row.cells.slice(box.left, box.right + 1)) : []),
    [shown, box?.top, box?.bottom, box?.left, box?.right],
  );
  const stats = useMemo(() => sheetStats(picked.flat()), [picked]),
    dragging = useRef(false);
  const offer = () => {
    if (!box || !shown.length) {
      runtime?.pick(undefined);
      return;
    }
    const name = (column: number, row: number) => columnName(column) + (shown[row].at + 2),
      from = name(box.left, box.top),
      to = name(box.right, box.bottom),
      // Sorted or filtered rows are not next to each other in the file, so a range would name the wrong ones.
      inOrder = shown[box.bottom].at - shown[box.top].at === box.bottom - box.top;
    runtime?.pick({
      text: picked.map((cells) => cells.join('\t')).join('\n'),
      clear: () => setRange(undefined),
      cells: from === to || !inOrder ? from : from + ':' + to,
      rect: () => {
        const rect = canvas.current?.getBoundingClientRect(),
          area = view.current?.getBoundingClientRect();
        if (!rect || !area) return undefined;
        const left = Math.max(area.left, rect.left + gutter + lefts[box.left]),
          right = Math.min(area.right, rect.left + gutter + lefts[box.right + 1]),
          top = rect.top + HEAD + box.top * ROW,
          bottom = rect.top + HEAD + (box.bottom + 1) * ROW;
        return new DOMRect(
          left,
          Math.max(top, Math.min(bottom, area.top + HEAD)),
          Math.max(1, right - left),
          Math.max(1, Math.min(bottom, area.bottom) - Math.max(top, area.top + HEAD)),
        );
      },
    });
  };
  const offerRef = useRef(offer);
  offerRef.current = offer;
  useEffect(() => {
    if (!dragging.current) offerRef.current();
  }, [picked]);
  useEffect(() => () => runtime?.pick(undefined), []);
  const cellAt = (event: React.PointerEvent): Cell | undefined => {
    const target = (event.target as Element).closest<HTMLElement>('[data-cell]');
    if (target) return { row: Number(target.dataset.row), column: Number(target.dataset.cell) };
  };
  const copy = () =>
    void navigator.clipboard.writeText(picked.map((cells) => cells.join('\t')).join('\n')).catch(() => {});

  const first = Math.max(0, Math.floor(scroll.top / ROW) - SPARE),
    last = Math.min(shown.length, Math.ceil((scroll.top + scroll.height) / ROW) + SPARE),
    grid = `${gutter}px ${widths.map((width) => width + 'px').join(' ')}`,
    number = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }),
    filtered = [...filters.values()].some((filter) => filter.text?.trim() || filter.values);
  const setFilter = (column: number, filter: SheetFilter | undefined) =>
    setFilters((old) => {
      const next = new Map(old);
      if (filter?.text?.trim() || filter?.values) next.set(column, filter);
      else next.delete(column);
      return next;
    });
  return (
    <>
      <PreviewToolbar>
        <ChangeNav
          count={changes.places.length}
          onShow={(index) => {
            const row = shown.findIndex((entry) => entry.at >= changes.places[index]);
            showCell({ row: row < 0 ? shown.length - 1 : row, column: 0 }, true);
          }}
          onDismiss={() => onSeen?.()}
        />
        <div className="fp-tools fp-sheet-status">
          {stats.count > 1 ? (
            <>
              <span>{t('计数 {count}', { count: number.format(stats.count) })}</span>
              {stats.numbers > 1 && (
                <>
                  <span>{t('求和 {sum}', { sum: number.format(stats.sum) })}</span>
                  <span>{t('平均 {average}', { average: number.format(stats.average) })}</span>
                </>
              )}
            </>
          ) : (
            <span>
              {filtered
                ? t('{shown} / {count} 行', { shown: number.format(shown.length), count: number.format(rows.length) })
                : t('共 {count} 行', { count: number.format(rows.length) })}
            </span>
          )}
          {filtered && (
            <button type="button" onClick={() => setFilters(new Map())}>
              {t('清除筛选')}
            </button>
          )}
        </div>
      </PreviewToolbar>
      <div
        ref={view}
        className="fp-sheet"
        tabIndex={0}
        role="grid"
        aria-label={t('表格')}
        aria-rowcount={shown.length + 1}
        aria-colcount={columns}
        onPointerDown={(event) => {
          const cell = event.button === 0 ? cellAt(event) : undefined;
          if (!cell) return;
          dragging.current = true;
          runtime?.pick(undefined);
          setRange((old) => (event.shiftKey && old ? { from: old.from, to: cell } : { from: cell, to: cell }));
        }}
        onPointerMove={(event) => {
          if (!dragging.current) return;
          const cell = cellAt(event);
          if (cell) setRange((old) => old && { from: old.from, to: cell });
        }}
        onPointerUp={() => {
          if (!dragging.current) return;
          dragging.current = false;
          offerRef.current();
        }}
        onPointerCancel={() => (dragging.current = false)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && range) {
            event.preventDefault();
            copy();
            return;
          }
          if (event.key === 'Escape' && range) {
            event.preventDefault();
            event.stopPropagation();
            setRange(undefined);
            return;
          }
          const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
          if (!step || !range || !shown.length) return;
          event.preventDefault();
          const to = {
            row: Math.max(0, Math.min(shown.length - 1, range.to.row + step[0])),
            column: Math.max(0, Math.min(columns - 1, range.to.column + step[1])),
          };
          setRange({ from: event.shiftKey ? range.from : to, to });
          showCell(to);
        }}
      >
        <div ref={canvas} className="fp-sheet-canvas" style={{ width: total, height: HEAD + shown.length * ROW }}>
          <div className="fp-sheet-head" role="row" style={{ gridTemplateColumns: grid }}>
            <span className="fp-sheet-n" />
            {Array.from({ length: columns }, (_, column) => {
              const sorted = sort?.column === column;
              return (
                <div
                  key={column}
                  role="columnheader"
                  aria-sort={sorted ? (sort.down ? 'descending' : 'ascending') : undefined}
                  className={`fp-sheet-th ${column === 0 ? 'is-first' : ''} ${numeric[column] ? 'is-number' : ''}`}
                  style={column === 0 ? { left: gutter } : undefined}
                >
                  <button
                    type="button"
                    className="fp-sheet-sort"
                    title={header[column]}
                    onClick={() =>
                      setSort(!sorted ? { column, down: false } : sort.down ? undefined : { column, down: true })
                    }
                  >
                    <span>{header[column]}</span>
                    {sorted && <PreviewIcon name={sort.down ? 'down' : 'up'} />}
                  </button>
                  <button
                    type="button"
                    className="fp-sheet-filter"
                    aria-label={t('筛选 {name}', { name: header[column] || columnName(column) })}
                    aria-pressed={filters.has(column)}
                    onClick={(event) => {
                      const r = event.currentTarget.getBoundingClientRect();
                      setMenu({
                        column,
                        left: Math.max(8, Math.min(r.right - 240, innerWidth - 248)),
                        top: r.bottom + 6,
                      });
                    }}
                  >
                    <PreviewIcon name="filter" />
                  </button>
                  <span
                    className="fp-sheet-resize"
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                      const left = event.currentTarget.parentElement!.getBoundingClientRect().left;
                      setWidths((old) =>
                        old.map((width, i) => (i === column ? Math.round(Math.max(48, event.clientX - left)) : width)),
                      );
                    }}
                  />
                </div>
              );
            })}
          </div>
          {shown.slice(first, last).map((row, i) => {
            const at = first + i,
              mark = changes.marks.get(row.at);
            return (
              <div
                key={row.at}
                role="row"
                className="fp-sheet-row"
                data-changed={mark === true ? '' : undefined}
                style={{ top: HEAD + at * ROW, gridTemplateColumns: grid }}
              >
                <span className="fp-sheet-n">{row.at + 2}</span>
                {Array.from({ length: columns }, (_, column) => {
                  const chosen = box && at >= box.top && at <= box.bottom && column >= box.left && column <= box.right;
                  return (
                    <span
                      key={column}
                      role="gridcell"
                      data-cell={column}
                      data-row={at}
                      aria-selected={chosen || undefined}
                      data-changed={mark && mark !== true && mark.has(column) ? '' : undefined}
                      data-hit={
                        hits.has(at + ':' + column)
                          ? hit?.row === at && hit.column === column
                            ? 'now'
                            : ''
                          : undefined
                      }
                      className={`${column === 0 ? 'is-first' : ''} ${numeric[column] ? 'is-number' : ''}`}
                      style={column === 0 ? { left: gutter } : undefined}
                      title={(row.cells[column]?.length || 0) > 30 ? row.cells[column] : undefined}
                    >
                      {column === 0 ? <span>{row.cells[0]}</span> : row.cells[column]}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
        {!shown.length && <div className="fp-sheet-none">{t('没有符合条件的行')}</div>}
      </div>
      {menu && (
        <FilterMenu
          key={menu.column}
          at={menu}
          rows={rows}
          filter={filters.get(menu.column)}
          onChange={(filter) => setFilter(menu.column, filter)}
          onClose={() => setMenu(undefined)}
        />
      )}
    </>
  );
}

function FilterMenu({
  at,
  rows,
  filter,
  onChange,
  onClose,
}: {
  at: { column: number; left: number; top: number };
  rows: SheetRow[];
  filter?: SheetFilter;
  onChange: (filter: SheetFilter | undefined) => void;
  onClose: () => void;
}) {
  const { t } = useI18n(),
    menu = useRef<HTMLDivElement>(null);
  const choices = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const cell = row.cells[at.column] || '';
      counts.set(cell, (counts.get(cell) || 0) + 1);
      if (counts.size > MAX_CHOICES) return undefined;
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [rows, at.column]);
  useLayoutEffect(() => {
    menu.current?.showPopover();
    menu.current?.querySelector('input')?.focus();
  }, []);
  const word = filter?.text?.trim().toLowerCase() || '',
    listed = choices?.filter(([value]) => value.toLowerCase().includes(word));
  const toggle = (value: string) => {
    const now = filter?.values || choices!.map(([entry]) => entry),
      next = now.includes(value) ? now.filter((entry) => entry !== value) : [...now, value];
    onChange({ ...filter, values: next.length === choices!.length ? undefined : next });
  };
  return createPortal(
    <div
      ref={menu}
      popover="auto"
      className="fp-menu fp-filter-menu"
      role="dialog"
      aria-label={t('筛选')}
      style={{ left: at.left, top: Math.min(at.top, innerHeight - 340) }}
      onToggle={(event) => {
        if ((event.nativeEvent as ToggleEvent).newState === 'closed') onClose();
      }}
    >
      <input
        type="text"
        value={filter?.text || ''}
        placeholder={t('包含')}
        aria-label={t('包含')}
        spellCheck={false}
        onChange={(event) => onChange({ ...filter, text: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) menu.current?.hidePopover();
        }}
      />
      {listed && listed.length > 0 && (
        <div className="fp-filter-values">
          {listed.map(([value, count]) => (
            <label key={value}>
              <input
                type="checkbox"
                checked={!filter?.values || filter.values.includes(value)}
                onChange={() => toggle(value)}
              />
              <span>{value || t('空白')}</span>
              <small>{count}</small>
            </label>
          ))}
        </div>
      )}
      {choices && (
        <footer>
          <button type="button" onClick={() => onChange({ ...filter, values: undefined })}>
            {t('全选')}
          </button>
          <button type="button" onClick={() => onChange({ ...filter, values: [] })}>
            {t('全不选')}
          </button>
        </footer>
      )}
    </div>,
    document.body,
  );
}
