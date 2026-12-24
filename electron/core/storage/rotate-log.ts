import { closeSync, openSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';

/** Keeps the last `keep` bytes of a line-based log, from the start of a line. Returns the size it is left with. */
export function rotateLog(file: string, keep: number) {
  const size = statSync(file).size,
    from = Math.max(0, size - keep),
    tail = Buffer.alloc(size - from),
    fd = openSync(file, 'r');
  try {
    readSync(fd, tail, 0, tail.length, from);
  } finally {
    closeSync(fd);
  }
  const kept = from ? tail.subarray(tail.indexOf(10) + 1) : tail,
    temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, kept, { mode: 0o600 });
  renameSync(temp, file);
  return kept.length;
}
