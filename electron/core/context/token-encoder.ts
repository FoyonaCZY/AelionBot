import ranks from 'js-tiktoken/ranks/o200k_base';

/** A tokenizer not used for this long is let go; building it again takes a few tens of milliseconds. */
const REST_MS = 2 * 60_000;
const NO_RANK = 0x7fffffff;

/** The rank of every token, by its bytes as a string of one character per byte. */
function readRanks() {
  const table = new Map<string, number>();
  for (const line of ranks.bpe_ranks.split('\n')) {
    if (!line) continue;
    const [, offset, ...tokens] = line.split(' '),
      first = Number.parseInt(offset, 10);
    for (let i = 0; i < tokens.length; i++) table.set(atob(tokens[i]), first + i);
  }
  return table;
}

let table: Map<string, number> | undefined,
  restTimer: ReturnType<typeof setTimeout> | undefined,
  usedAt = 0;
const pattern = new RegExp(ranks.pat_str, 'ug'),
  wide = /[^\x00-\x7f]/;

function rest() {
  const left = usedAt + REST_MS - Date.now();
  if (left <= 0) {
    table = undefined;
    restTimer = undefined;
    return;
  }
  restTimer = setTimeout(rest, left);
  restTimer.unref?.();
}

/** How many tokens the merges leave of one piece: always the pair with the lowest rank first, the leftmost of equals. */
function mergedLength(piece: string, table: Map<string, number>) {
  // starts[i] is where part i begins; rank[i] is the rank of part i joined with the next one.
  const starts = Array.from({ length: piece.length + 1 }, (_, i) => i),
    pair = (i: number) =>
      i + 2 < starts.length ? (table.get(piece.slice(starts[i], starts[i + 2])) ?? NO_RANK) : NO_RANK,
    rank = starts.map((_, i) => pair(i));
  for (;;) {
    let lowest = NO_RANK,
      at = -1;
    for (let i = 0; i < rank.length; i++)
      if (rank[i] < lowest) {
        lowest = rank[i];
        at = i;
      }
    if (at < 0) return starts.length - 1;
    starts.splice(at + 1, 1);
    rank.splice(at + 1, 1);
    rank[at] = pair(at);
    if (at > 0) rank[at - 1] = pair(at - 1);
  }
}

/**
 * The number of o200k_base tokens in a text, special tokens read as plain text. The same count as js-tiktoken's
 * encoder, which kept 66 MB of tables and took a third of a second to build them on the thread that also delivers input.
 */
export function countTokens(text: string) {
  usedAt = Date.now();
  if (!table) {
    table = readRanks();
    rest();
  }
  let count = 0;
  for (const [match] of text.matchAll(pattern)) {
    const piece = wide.test(match) ? Buffer.from(match, 'utf8').toString('latin1') : match;
    count += table.has(piece) ? 1 : mergedLength(piece, table);
  }
  return count;
}
