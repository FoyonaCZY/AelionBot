import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { hash } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { isLiveEntry as live } from '../../../shared/state-sync';
import { historySlots, LazyHistories, type HistorySlot } from './lazy-histories';
const collections = new Set([
  'messages',
  'runs',
  'bots',
  'peerMessages',
  'groupRunMessages',
  'peerExchanges',
  'groupDeliveries',
  'groupOutbox',
  'modelUsage',
  'processes',
  'attachments',
  'artifacts',
  'scheduledTasks',
  'workItems',
  'previewHistory',
  'pinnedWidgets',
]);
const histories = new Set(['conversations', 'peerContexts', 'groupContexts']);
/** Collections this small are always serialized: it is cheap, and settings-like rows edited in place land at once. */
const SMALL_COLLECTION = 64;
/** The last rows of every collection and history are always serialized: that is where streaming edits happen. */
const HOT_TAIL = 4;
/**
 * A sweep starts at most every SWEEP_INTERVAL_MS and slices its work into SWEEP_SLICE_MS steps with SWEEP_PAUSE_MS
 * pauses, so it never holds up input and costs a few percent of one core while writes keep coming.
 */
const SWEEP_INTERVAL_MS = 2000,
  /** Between sweeps that only finish going around the older rows, with nothing written since. */
  SWEEP_REST_MS = 12_000,
  SWEEP_SLICE_MS = 4,
  SWEEP_PAUSE_MS = 8;
/**
 * What one sweep looks at in each part: its newest rows, where edits happen, and the next stretch of the older ones,
 * so a few sweeps get around all of them. Every row at each sweep cost a quarter of a second of work every two.
 */
const SWEEP_NEWEST = 64,
  SWEEP_OLDER = 256;
/** A model history nobody asked for in this long is checked against the database and let go. */
const HISTORY_REST_MS = 3 * 60_000;
/** Rows read and written at a time when the state is copied to a file. */
const EXPORT_CHUNK = 1 << 20;
// arrays[field] is either a legacy length (rows keyed by index) or the ordered row keys. Rows of entries with a
// string id are keyed by that id, so inserting, deleting or sorting one entry no longer rewrites every later row.
interface Layout {
  root: Record<string, unknown>;
  arrays: Record<string, number | string[]>;
  histories: Record<string, Record<string, number>>;
}
/**
 * `full` serializes every row. `quick` only visits what changed: the rows after the first position whose entry is
 * no longer the same object, the newest rows, running entries and rows a sweep found edited in place. On a large
 * profile that is a few milliseconds instead of ~100 ms on the thread that also delivers input.
 */
export type WriteMode = 'full' | 'quick';
/**
 * One collection field or one history scope as last written: its row keys and entries by position. A history that is
 * not in memory has its keys and no entries.
 */
interface Part {
  keys: string[];
  entries: unknown[];
  /** Collections only: position of each key. */
  index?: Map<string, number>;
  /** Collections only: JSON text of `keys` for the layout row. */
  keysJson?: string;
  /** Collections only: positions that were running when written; they are serialized once more after they finish. */
  live?: Set<number>;
}
// Same text as JSON.stringify([field, 'id', id]) / JSON.stringify([field, i]) / JSON.stringify([field, scope, i]);
// field names are plain identifiers.
const idKey = (field: string, entry: unknown) =>
  entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'
    ? `["${field}","id",${JSON.stringify((entry as { id: string }).id)}]`
    : undefined;
const indexKey = (field: string, i: number) => `["${field}",${i}]`;
const historyPrefix = (field: string, scope: string) => `["${field}",${JSON.stringify(scope)},`;
/**
 * What is kept of a stored row to tell whether its entry changed: the SHA-1 of its text, as 20 one-byte characters.
 * Keeping the text itself held the whole state in memory a second time.
 */
const fingerprint = (text: string) => hash('sha1', text, 'binary');
/** A row that is stored and was not written since the app started: it is compared with the database itself. */
const UNREAD = '';
export class StateDatabase {
  private db: DatabaseSync;
  /** The fingerprint of every stored row, by key. */
  private stored: Map<string, string>;
  private getRow: StatementSync;
  private rangeRows: StatementSync;
  private putRow: StatementSync;
  private removeRow: StatementSync;
  /** What the last write stored, by part id (`a:field` or `h:field:scope`); unset until the first write. */
  private parts?: Map<string, Part>;
  /** Positions a sweep found edited in place since they were written, by part id. */
  private stale = new Map<string, Set<number>>();
  /** Entries the owner reported edited in place since the last write (Store.touch). */
  private touched = new WeakSet<object>();
  private sweepTimer?: ReturnType<typeof setTimeout>;
  private sweepAgain = false;
  /** The waiting sweep is one of the slow ones; a write brings it forward. */
  private sweepResting = false;
  /** Where the next sweep goes on among the older rows, by part id. */
  private sweepFrom = new Map<string, number>();
  /** How many older rows were looked at since the last write, by part id. */
  private sweepSeen = new Map<string, number>();
  private lastSweep = 0;
  private restTimer?: ReturnType<typeof setTimeout>;
  /** The histories last read or written, for letting go of the ones not in use. */
  private histories: Array<{ id: string; slot: HistorySlot }> = [];
  /** Called with the entries a sweep found edited in place, so the owner writes (and shows) them again. */
  onStale?: (entries: object[]) => void;
  /** Called once per history, the first time it is read after starting. */
  onHistoryRead?: (field: string, scope: string, history: any[]) => void;
  constructor(
    dir: string,
    private readonly restMs = HISTORY_REST_MS,
  ) {
    this.db = new DatabaseSync(join(dir, 'state.sqlite'));
    this.db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS parts(key TEXT PRIMARY KEY,value TEXT NOT NULL);',
    );
    this.stored = new Map(
      (this.db.prepare('SELECT key FROM parts').all() as Array<{ key: string }>).map((row) => [row.key, UNREAD]),
    );
    this.getRow = this.db.prepare('SELECT value FROM parts WHERE key=?');
    this.rangeRows = this.db.prepare('SELECT key,value FROM parts WHERE key>=? AND key<?');
    this.putRow = this.db.prepare('INSERT INTO parts VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    this.removeRow = this.db.prepare('DELETE FROM parts WHERE key=?');
  }
  private text(key: string) {
    return (this.getRow.get(key) as { value: string } | undefined)?.value;
  }
  /** Whether a row is stored with exactly this text. */
  private isStored(key: string, text: string) {
    const print = this.stored.get(key);
    return print === UNREAD ? this.text(key) === text : print === fingerprint(text);
  }
  /** Every row whose key starts with `prefix`, which ends in a comma: the next character bounds the range. */
  private rows(prefix: string) {
    return this.rangeRows.iterate(prefix, prefix.slice(0, -1) + '-') as Iterable<{ key: string; value: string }>;
  }
  /**
   * Reads the stored state. What it returns is also what the next write compares with, so the first write after
   * starting only visits what changed, like every later one. Model histories are read when they are first used.
   */
  read(): Record<string, any> | undefined {
    const raw = this.text('layout');
    if (!raw) return;
    const layout = JSON.parse(raw) as Layout,
      data = layout.root,
      parts = new Map<string, Part>();
    const known = (key: string) => {
      if (!this.stored.has(key)) throw Error('状态数据库缺少记录，已保留原数据库');
      return key;
    };
    for (const [field, stored] of Object.entries(layout.arrays)) {
      const keys = (
          typeof stored === 'number' ? Array.from({ length: stored }, (_, i) => indexKey(field, i)) : stored
        ).map(known),
        index = new Map(keys.map((key, i) => [key, i])),
        entries = Array.from<unknown>({ length: keys.length });
      for (const { key, value } of this.rows(`["${field}",`)) {
        const at = index.get(key);
        if (at !== undefined) entries[at] = JSON.parse(value);
      }
      data[field] = entries;
      parts.set('a:' + field, {
        keys,
        entries: [...entries],
        index,
        keysJson: JSON.stringify(keys),
        live: new Set(entries.flatMap((entry, i) => (live(entry) ? [i] : []))),
      });
    }
    this.histories = [];
    for (const [field, scopes] of Object.entries(layout.histories)) {
      const slots = new Map<string, HistorySlot>();
      for (const [scope, length] of Object.entries(scopes)) {
        const id = 'h:' + field + ':' + scope,
          prefix = historyPrefix(field, scope);
        parts.set(id, { keys: Array.from({ length }, (_, i) => known(prefix + i + ']')), entries: [] });
        const slot: HistorySlot = { length, usedAt: 0, load: () => this.readHistory(field, scope, slot) };
        slots.set(scope, slot);
        this.histories.push({ id, slot });
      }
      data[field] = LazyHistories.view(slots);
    }
    this.parts = parts;
    return data;
  }
  private readHistory(field: string, scope: string, slot: HistorySlot) {
    const prefix = historyPrefix(field, scope),
      part = this.parts?.get('h:' + field + ':' + scope),
      history = Array.from<any>({ length: slot.length });
    let found = 0;
    for (const { key, value } of this.rows(prefix)) {
      const at = Number(key.slice(prefix.length, -1));
      if (!(at < slot.length)) continue;
      history[at] = JSON.parse(value);
      found++;
    }
    if (found !== slot.length) throw Error('状态数据库缺少记录，已保留原数据库');
    if (part) part.entries = history.slice();
    slot.list = history;
    this.scheduleRest();
    if (!slot.read) {
      slot.read = true;
      this.onHistoryRead?.(field, scope, history);
    }
    return history;
  }
  /** Entries edited in place: the next quick write serializes them again without waiting for a sweep. */
  touch(entries: object[]) {
    for (const entry of entries) this.touched.add(entry);
  }
  write(data: Record<string, any>, mode: WriteMode = 'full') {
    const changes = mode === 'quick' && this.parts ? this.writeChanged(data) : this.writeAll(data);
    this.stale.clear();
    this.touched = new WeakSet();
    this.sweepSeen.clear();
    if (mode === 'quick') this.scheduleSweep();
    return changes;
  }
  /** Serializes every row in memory and diffs it with what is stored. A history that was never read is as stored. */
  private writeAll(data: Record<string, any>) {
    const keys = new Set<string>(['layout']),
      parts = new Map<string, Part>(),
      layout: Layout = { root: {}, arrays: {}, histories: {} },
      puts = new Map<string, string>(),
      resident: typeof this.histories = [];
    const put = (key: string, text: string) => {
      keys.add(key);
      if (!this.isStored(key, text)) puts.set(key, text);
    };
    for (const [field, value] of Object.entries(data)) {
      if (collections.has(field) && Array.isArray(value)) {
        const part: Part = { keys: [], entries: [...value], index: new Map(), live: new Set() };
        value.forEach((entry, i) => {
          let key = idKey(field, entry) ?? indexKey(field, i);
          if (part.index!.has(key)) key = indexKey(field, i);
          if (live(entry)) part.live!.add(i);
          part.keys.push(key);
          part.index!.set(key, i);
          put(key, JSON.stringify(entry));
        });
        part.keysJson = JSON.stringify(part.keys);
        parts.set('a:' + field, part);
        layout.arrays[field] = part.keys;
      } else if (histories.has(field) && value) {
        layout.histories[field] = {};
        for (const [scope, slot] of historySlots(value)) {
          const id = 'h:' + field + ':' + scope,
            history = LazyHistories.inMemory(slot),
            old = this.parts?.get(id);
          resident.push({ id, slot });
          layout.histories[field][scope] = history?.length ?? slot.length;
          if (!history && old) {
            for (const key of old.keys) keys.add(key);
            parts.set(id, old);
            continue;
          }
          const part: Part = { keys: [], entries: [...history!] },
            prefix = historyPrefix(field, scope);
          history!.forEach((m, i) => {
            const key = prefix + i + ']';
            part.keys.push(key);
            put(key, JSON.stringify(m));
          });
          parts.set(id, part);
        }
      } else layout.root[field] = value;
    }
    put('layout', JSON.stringify(layout));
    const removes = [...this.stored.keys()].filter((key) => !keys.has(key));
    this.commit(puts, removes);
    this.parts = parts;
    this.histories = resident;
    this.scheduleRest();
    return puts.size + removes.length;
  }
  /**
   * Visits only what may have changed since the last write. Nothing is changed in memory until the transaction
   * commits, so a failed write leaves the next one to redo the same work.
   */
  private writeChanged(data: Record<string, any>) {
    const previous = this.parts!,
      parts = new Map<string, Part>(),
      puts = new Map<string, string>(),
      removes: string[] = [],
      layoutArrays: string[] = [],
      layoutHistories: Record<string, Record<string, number>> = {},
      root: Record<string, unknown> = {},
      resident: typeof this.histories = [];
    const put = (key: string, text: string) => {
      if (!this.isStored(key, text)) puts.set(key, text);
    };
    for (const [field, value] of Object.entries(data)) {
      if (collections.has(field) && Array.isArray(value)) {
        const id = 'a:' + field,
          old = previous.get(id),
          part = this.collection(field, value, old, this.stale.get(id), put, removes);
        parts.set(id, part);
        layoutArrays.push(JSON.stringify(field) + ':' + part.keysJson);
      } else if (histories.has(field) && value) {
        layoutHistories[field] = {};
        for (const [scope, slot] of historySlots(value)) {
          const id = 'h:' + field + ':' + scope,
            history = LazyHistories.inMemory(slot),
            old = previous.get(id);
          resident.push({ id, slot });
          layoutHistories[field][scope] = history?.length ?? slot.length;
          parts.set(
            id,
            !history && old
              ? old
              : this.history(historyPrefix(field, scope), history!, old, this.stale.get(id), put, removes),
          );
        }
      } else root[field] = value;
    }
    for (const [id, part] of previous) if (!parts.has(id)) removes.push(...part.keys);
    // The same text as JSON.stringify(layout), without re-serializing every row key of every collection.
    const layout = `{"root":${JSON.stringify(root)},"arrays":{${layoutArrays.join(',')}},"histories":${JSON.stringify(layoutHistories)}}`;
    put('layout', layout);
    this.commit(puts, removes);
    this.parts = parts;
    this.histories = resident;
    this.scheduleRest();
    return puts.size + removes.length;
  }
  private collection(
    field: string,
    value: unknown[],
    old: Part | undefined,
    stale: Set<number> | undefined,
    put: (key: string, text: string) => void,
    removes: string[],
  ): Part {
    const oldKeys = old?.keys || [],
      oldEntries = old?.entries || [];
    // Rows before `same` hold the same objects as last time, so their keys and positions are unchanged.
    let same = 0;
    const limit = Math.min(oldEntries.length, value.length);
    while (same < limit && oldEntries[same] === value[same]) same++;
    const hot = value.length <= SMALL_COLLECTION ? 0 : value.length - HOT_TAIL,
      wasLive = old?.live,
      liveNow = new Set<number>();
    // Unchanged positions are still serialized when they are hot, running or found edited in place.
    const refresh = (i: number) => put(oldKeys[i], JSON.stringify(value[i]));
    for (let i = Math.max(0, Math.min(hot, same)); i < same; i++) refresh(i);
    for (let i = 0; i < same; i++) {
      const running = live(value[i]);
      if (running) liveNow.add(i);
      if (i < hot && (running || stale?.has(i) || wasLive?.has(i) || this.touched.has(value[i] as object))) refresh(i);
    }
    if (same === value.length && same === oldKeys.length && old) {
      return { keys: oldKeys, entries: oldEntries, index: old.index, keysJson: old.keysJson, live: liveNow };
    }
    // Rows from `same` on were inserted, removed, replaced or moved: key them again. The row of an entry that only
    // moved is stored under the same key, so it stays as it is.
    const keys = oldKeys.slice(0, same),
      entries = value.slice(),
      index = new Map(old?.index),
      oldTail = new Map<string, number>();
    for (let i = same; i < oldKeys.length; i++) {
      oldTail.set(oldKeys[i], i);
      index.delete(oldKeys[i]);
    }
    const kept = new Set<string>();
    for (let i = same; i < value.length; i++) {
      const entry = value[i];
      let key = idKey(field, entry) ?? indexKey(field, i);
      if (index.has(key)) key = indexKey(field, i);
      index.set(key, i);
      keys.push(key);
      const from = oldTail.get(key),
        running = live(entry);
      if (from !== undefined) kept.add(key);
      if (running) liveNow.add(i);
      const onlyMoved =
        from !== undefined &&
        oldEntries[from] === entry &&
        !stale?.has(from) &&
        !this.touched.has(entry as object) &&
        !wasLive?.has(from) &&
        i < hot &&
        !running;
      if (!onlyMoved) put(key, JSON.stringify(entry));
    }
    for (const key of oldTail.keys()) if (!kept.has(key)) removes.push(key);
    return { keys, entries, index, keysJson: JSON.stringify(keys), live: liveNow };
  }
  private history(
    prefix: string,
    history: unknown[],
    old: Part | undefined,
    stale: Set<number> | undefined,
    put: (key: string, text: string) => void,
    removes: string[],
  ): Part {
    const oldEntries = old?.entries || [];
    let same = 0;
    const limit = Math.min(oldEntries.length, history.length);
    while (same < limit && oldEntries[same] === history[same]) same++;
    const hot = history.length - HOT_TAIL,
      keys = old ? old.keys.slice(0, Math.min(old.keys.length, history.length)) : [];
    for (let i = 0; i < history.length; i++) {
      if (i < same && i < hot && !stale?.has(i)) continue;
      const key = (keys[i] ??= prefix + i + ']');
      put(key, JSON.stringify(history[i]));
    }
    for (let i = history.length; i < (old?.keys.length || 0); i++) removes.push(old!.keys[i]);
    return { keys, entries: history.slice() };
  }
  private commit(puts: Map<string, string>, removes: string[]) {
    if (!puts.size && !removes.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key, value] of puts) this.putRow.run(key, value);
      for (const key of removes) if (!puts.has(key)) this.removeRow.run(key);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    for (const key of removes) if (!puts.has(key)) this.stored.delete(key);
    for (const [key, text] of puts) this.stored.set(key, fingerprint(text));
  }
  /**
   * Lets go of the histories nobody asked for in a while, after checking every row of each against the database a few
   * milliseconds at a time. Someone may still hold such a history; it is then found again through a weak reference,
   * so there is never a second copy to edit. With no history in memory there is no timer.
   */
  private scheduleRest() {
    if (this.restTimer || !this.histories.some(({ slot }) => slot.list)) return;
    this.restTimer = setTimeout(() => {
      this.restTimer = undefined;
      void this.rest().finally(() => this.db.isOpen && this.scheduleRest());
    }, this.restMs / 2);
    this.restTimer.unref?.();
  }
  private async rest() {
    for (const { id, slot } of this.histories) {
      const list = slot.list,
        usedAt = slot.usedAt;
      if (!list || Date.now() - usedAt < this.restMs) continue;
      let until = performance.now() + SWEEP_SLICE_MS;
      const asStored = () => {
        const part = this.parts?.get(id);
        return part && part.entries.length === list.length && part.keys.length === list.length ? part : undefined;
      };
      let checked = 0;
      for (; checked < list.length; checked++) {
        if (performance.now() > until) {
          await new Promise<void>((resolve) => setTimeout(resolve, SWEEP_PAUSE_MS).unref?.());
          until = performance.now() + SWEEP_SLICE_MS;
        }
        const part = this.db.isOpen && slot.list === list && slot.usedAt === usedAt ? asStored() : undefined;
        if (!part || part.entries[checked] !== list[checked]) break;
        if (!this.isStored(part.keys[checked], JSON.stringify(list[checked]))) {
          // Edited in place since it was written: write it first, and look again next time.
          this.onStale?.([list[checked] as object]);
          break;
        }
      }
      const part = this.db.isOpen && checked === list.length && slot.usedAt === usedAt ? asStored() : undefined;
      if (!part || slot.list !== list || this.stale.get(id)?.size) continue;
      part.entries = [];
      slot.length = list.length;
      slot.load ??= this.loader(id, slot);
      LazyHistories.release(slot);
    }
  }
  private loader(id: string, slot: HistorySlot) {
    const [, field] = id.split(':', 2),
      scope = id.slice(field.length + 3);
    slot.read = true;
    return () => this.readHistory(field, scope, slot);
  }
  /** The ids of the images in every stored history, without reading the histories into memory. */
  historyImageIds(data: Record<string, any>) {
    const ids = new Set<string>();
    const add = (message: { images?: Array<{ id: string }> }) => message.images?.forEach((image) => ids.add(image.id));
    for (const field of histories)
      for (const [scope, slot] of historySlots(data[field] || {})) {
        const list = LazyHistories.inMemory(slot);
        if (list) list.forEach(add);
        else
          for (const { value } of this.rows(historyPrefix(field, scope)))
            if (value.includes('"images":[')) add(JSON.parse(value));
      }
    return ids;
  }
  /** Writes the stored state to `path` as one JSON document, a piece at a time. */
  exportJson(path: string) {
    const layout = JSON.parse(this.text('layout')!) as Layout,
      temp = `${path}.${process.pid}.tmp`,
      fd = openSync(temp, 'w', 0o600);
    let pending = '';
    const write = (text: string) => {
      pending += text;
      if (pending.length < EXPORT_CHUNK) return;
      writeSync(fd, pending);
      pending = '';
    };
    const list = (keys: string[]) => {
      write('[');
      keys.forEach((key, i) => write((i ? ',\n' : '') + this.text(key)));
      write(']');
    };
    try {
      write('{');
      let first = true;
      const field = (name: string) => {
        write((first ? '' : ',\n') + JSON.stringify(name) + ':');
        first = false;
      };
      for (const [name, value] of Object.entries(layout.root)) {
        field(name);
        write(JSON.stringify(value));
      }
      for (const [name, stored] of Object.entries(layout.arrays)) {
        field(name);
        list(typeof stored === 'number' ? Array.from({ length: stored }, (_, i) => indexKey(name, i)) : stored);
      }
      for (const [name, scopes] of Object.entries(layout.histories)) {
        field(name);
        write('{');
        Object.entries(scopes).forEach(([scope, length], at) => {
          write((at ? ',\n' : '') + JSON.stringify(scope) + ':');
          list(Array.from({ length }, (_, i) => historyPrefix(name, scope) + i + ']'));
        });
        write('}');
      }
      write('}');
      writeSync(fd, pending);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  }
  private scheduleSweep(interval = SWEEP_INTERVAL_MS) {
    if (this.sweepTimer) {
      this.sweepAgain = true;
      if (!this.sweepResting) return;
      clearTimeout(this.sweepTimer);
    }
    this.sweepResting = interval > SWEEP_INTERVAL_MS;
    this.sweepTimer = setTimeout(() => this.sweep(), Math.max(0, this.lastSweep + interval - Date.now()));
    this.sweepTimer.unref?.();
  }
  /**
   * Compares reused rows with their entries, a few milliseconds at a time, and reports rows edited in place. Goes on
   * after the writes stop until it has been around all of them.
   */
  private sweep() {
    this.lastSweep = Date.now();
    this.sweepAgain = this.sweepResting = false;
    const parts = [...(this.parts || [])],
      edited: object[] = [];
    let p = 0,
      n = 0,
      left = false;
    const step = () => {
      this.sweepTimer = undefined;
      if (!this.db.isOpen) return;
      const until = performance.now() + SWEEP_SLICE_MS;
      while (p < parts.length && performance.now() < until) {
        const [id, part] = parts[p],
          newest = Math.max(0, part.entries.length - SWEEP_NEWEST),
          older = Math.min(newest, SWEEP_OLDER),
          from = this.sweepFrom.get(id) || 0,
          rows = older + part.entries.length - newest;
        for (const end = Math.min(rows, n + 32); n < end; n++) {
          const i = n < older ? (from + n) % newest : newest + n - older,
            entry = part.entries[i];
          if (
            entry !== null &&
            typeof entry === 'object' &&
            this.parts?.get(id) === part &&
            !this.isStored(part.keys[i], JSON.stringify(entry))
          ) {
            let marks = this.stale.get(id);
            if (!marks) this.stale.set(id, (marks = new Set()));
            marks.add(i);
            edited.push(entry);
          }
        }
        if (n >= rows) {
          const seen = (this.sweepSeen.get(id) || 0) + older;
          this.sweepSeen.set(id, seen);
          if (seen < newest) left = true;
          if (newest) this.sweepFrom.set(id, (from + older) % newest);
          p++;
          n = 0;
        }
      }
      if (p < parts.length) {
        this.sweepTimer = setTimeout(step, SWEEP_PAUSE_MS);
        this.sweepTimer.unref?.();
      } else if (this.stale.size) this.onStale?.(edited);
      else if (this.sweepAgain) this.scheduleSweep();
      else if (left) this.scheduleSweep(SWEEP_REST_MS);
    };
    step();
  }
  close() {
    clearTimeout(this.sweepTimer);
    this.sweepTimer = undefined;
    clearTimeout(this.restTimer);
    this.restTimer = undefined;
    if (this.db.isOpen) this.db.close();
  }
}
