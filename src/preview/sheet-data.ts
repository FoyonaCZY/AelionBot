export type SheetRow = { cells: string[]; at: number };
export interface SheetFilter {
  text?: string;
  /** Only rows whose cell is one of these. */
  values?: string[];
}
export interface SheetSort {
  column: number;
  down: boolean;
}
/** The separator a file uses, judged by its first line: many European spreadsheets write semicolons. */
export function sheetSeparator(text: string) {
  const line = text
    .slice(0, 4000)
    .split('\n')[0]
    .replace(/"[^"]*"/g, '');
  return [',', ';', '\t', '|'].reduce((best, mark) =>
    line.split(mark).length > line.split(best).length ? mark : best,
  );
}
/** A cell as a number: thousands separators, currency signs, percentages and a decimal comma are understood. */
export function cellNumber(cell: string) {
  let text = cell.trim().replace(/^[$€£¥￥]\s?|\s?[$€£¥￥%]$/g, '');
  if (!text || !/^[-+(]?[\d.,\s']+\)?(e[-+]?\d+)?$/i.test(text)) return undefined;
  const negative = text.startsWith('(') && text.endsWith(')');
  text = text.replace(/[()\s']/g, '');
  if (/^[-+]?\d{1,3}(\.\d{3})+,\d+$/.test(text) || /^[-+]?\d+,\d{1,2}$/.test(text))
    text = text.replace(/\./g, '').replace(',', '.');
  else if (/^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replace(/,/g, '');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? (negative ? -value : value) : undefined;
}
/** Columns whose cells are nearly all numbers; they line up on the right. */
export function numericColumns(rows: SheetRow[], columns: number) {
  return Array.from({ length: columns }, (_, column) => {
    let filled = 0,
      numbers = 0;
    for (const row of rows.slice(0, 500)) {
      const cell = row.cells[column];
      if (!cell?.trim()) continue;
      filled++;
      if (cellNumber(cell) !== undefined) numbers++;
    }
    return filled > 0 && numbers / filled >= 0.9;
  });
}
/** The rows to show, in order. Empty cells go last whichever way a column is sorted. */
export function sheetView(rows: SheetRow[], filters: Map<number, SheetFilter>, sort: SheetSort | undefined) {
  const active = [...filters].filter(([, filter]) => filter.text?.trim() || filter.values);
  const kept = active.length
    ? rows.filter((row) =>
        active.every(([column, filter]) => {
          const cell = row.cells[column] || '';
          return (
            (!filter.text?.trim() || cell.toLowerCase().includes(filter.text.trim().toLowerCase())) &&
            (!filter.values || filter.values.includes(cell))
          );
        }),
      )
    : rows;
  if (!sort) return kept;
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }),
    direction = sort.down ? -1 : 1;
  return kept
    .map((row) => ({ row, cell: (row.cells[sort.column] || '').trim(), n: cellNumber(row.cells[sort.column] || '') }))
    .sort((a, b) => {
      if (!a.cell || !b.cell) return Number(!a.cell) - Number(!b.cell) || a.row.at - b.row.at;
      const by = a.n !== undefined && b.n !== undefined ? a.n - b.n : order.compare(a.cell, b.cell);
      return by * direction || a.row.at - b.row.at;
    })
    .map((entry) => entry.row);
}
/** What a selection of cells adds up to. */
export function sheetStats(cells: string[]) {
  const filled = cells.filter((cell) => cell.trim()),
    numbers = filled.map(cellNumber).filter((n): n is number => n !== undefined),
    sum = numbers.reduce((total, n) => total + n, 0);
  return { count: filled.length, numbers: numbers.length, sum, average: numbers.length ? sum / numbers.length : 0 };
}
/** A column as a spreadsheet names it: A, B, … Z, AA. */
export function columnName(column: number): string {
  return (column >= 26 ? columnName(Math.floor(column / 26) - 1) : '') + String.fromCharCode(65 + (column % 26));
}
