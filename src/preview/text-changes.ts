/** Above this many comparisons the changed part counts as one change; line-by-line would take too long. */
const MAX_COMPARISONS = 4_000_000;

/** Where `after` differs from `before`: half-open ranges of positions in `after`. An empty range is a deletion. */
export function changedRanges(before: string[], after: string[]): Array<{ from: number; to: number }> {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endA = before.length,
    endB = after.length;
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--;
    endB--;
  }
  const n = endA - start,
    m = endB - start;
  if (!n && !m) return [];
  if (!n || !m || n * m > MAX_COMPARISONS) return [{ from: start, to: endB }];
  const width = m + 1,
    table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * width + j] =
        before[start + i] === after[start + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
  const ranges: Array<{ from: number; to: number }> = [];
  let i = 0,
    j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[start + i] === after[start + j]) {
      i++;
      j++;
      continue;
    }
    const from = start + j;
    while ((i < n || j < m) && !(i < n && j < m && before[start + i] === after[start + j])) {
      if (j < m && (i === n || table[i * width + j + 1] >= table[(i + 1) * width + j])) j++;
      else i++;
    }
    ranges.push({ from, to: start + j });
  }
  return ranges;
}
