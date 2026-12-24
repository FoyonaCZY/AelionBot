// How the main process keeps the renderer's copy of the app state current. The renderer reads the whole state once
// (a StateBase); after that every push is a StateDelta against the previous one. Messages and runs, nearly all of
// the state, travel entry by entry; every other field travels whole when it changed.
//
// Applying a delta keeps every object that did not change, so the renderer can compare by reference: an IPC message
// is a fresh structured clone, and without this every memoized component would have to compare by value.
import type { ChatMessage, RunRecord, Snapshot, StreamingReply } from './types/core';
import { QUESTION_TOOLS } from './chat/question-answers';

/** Changes to an id-keyed collection. Without `order`, kept entries stay in place and new ones are appended. */
export interface EntityDelta<T extends { id: string }> {
  upsert: T[];
  remove: string[];
  /** The full id order, sent only when the order changed in a way upserts and removals do not describe. */
  order?: string[];
  /** The whole collection, sent when it cannot be described by ids (an id appears twice). */
  replace?: T[];
}

export interface StateBase {
  seq: number;
  snapshot: Snapshot;
  streams: StreamingReply[];
}

export interface StateDelta {
  /** The seq of the state this delta applies to; the renderer reads a new base when it holds another one. */
  from: number;
  seq: number;
  /** Fields that changed, other than messages and runs. */
  fields: Partial<Snapshot>;
  /** Fields that no longer have a value. */
  cleared: (keyof Snapshot)[];
  messages?: EntityDelta<ChatMessage>;
  runs?: EntityDelta<RunRecord>;
  streams?: StreamingReply[];
}

export type AppEvent = { type: 'state'; delta: StateDelta } | { type: 'streams'; streamingReplies: StreamingReply[] };

/**
 * Entries still being worked on (a running run, a streaming answer, a queued input) are edited in place by their
 * owner, so they are sent again on every push while they last and once more after they finish. Every other entry is
 * replaced, never edited, when it changes.
 */
export function isLiveEntry(entry: unknown) {
  if (!entry || typeof entry !== 'object') return false;
  const value = entry as { status?: unknown; activeRunId?: unknown; inputState?: unknown };
  return (
    value.status === 'running' ||
    value.status === 'planning' ||
    Boolean(value.activeRunId) ||
    value.inputState === 'queued'
  );
}

/** Above this many characters a finished step's result or reasoning is not part of the interface's state. */
const LISTED_CHARS = 400;
/**
 * A message as the interface keeps it. Every message goes through here before the window can show anything, whatever
 * version wrote it, so nothing it may lack is taken for granted. The results of finished steps are most of what a long history holds, and they
 * show only when someone opens the step, so those are read then (`readMessages`). What the closed step shows stays:
 * its label and detail, how many lines it changed, and the start of its reasoning.
 */
export function listedMessage(message: ChatMessage): ChatMessage {
  if (isLiveEntry(message)) return message;
  // An answer finds its place in the chat by the result of the question it answers.
  const result =
      message.role === 'tool' &&
      message.activity &&
      (message.content?.length || 0) > LISTED_CHARS &&
      !QUESTION_TOOLS.includes(message.tool || ''),
    lines = message.diff?.files?.some((file) => file.lines?.length),
    reasoning = (message.reasoning?.text?.length || 0) > LISTED_CHARS;
  if (!result && !lines && !reasoning) return message;
  return {
    ...message,
    ...(result ? { content: '' } : {}),
    ...(lines
      ? { diff: { ...message.diff!, files: message.diff!.files.map((file) => ({ ...file, lines: [] })) } }
      : {}),
    ...(reasoning
      ? { reasoning: { ...message.reasoning!, text: message.reasoning!.text.trimStart().slice(0, LISTED_CHARS) } }
      : {}),
    heldBack: true,
  };
}
/** A run as the interface keeps it: what each tool call of a finished run did is only used by the main process. */
export function listedRun(run: RunRecord): RunRecord {
  if (isLiveEntry(run) || !run.executions?.length) return run;
  const { executions: _, ...listed } = run;
  return listed;
}

/** What was last sent for one collection. */
export interface EntityBaseline {
  /** The entries themselves, by position. */
  list: object[];
  ids: string[];
  refs: Map<string, object>;
  live: Set<string>;
}

export const emptyBaseline = (): EntityBaseline => ({ list: [], ids: [], refs: new Map(), live: new Set() });

/**
 * Compares a collection with what was last sent, by reference: entries are replaced when they change, so an entry
 * that is the same object is unchanged unless it is live or was found edited in place (`edited`).
 */
export function diffEntities<T extends { id: string }>(
  baseline: EntityBaseline,
  list: readonly T[],
  edited?: ReadonlySet<object>,
): { delta?: EntityDelta<T>; baseline: EntityBaseline } {
  const appended = diffAppended(baseline, list, edited);
  if (appended) return appended;
  const ids: string[] = [],
    refs = new Map<string, object>(),
    live = new Set<string>(),
    upsert: T[] = [];
  for (const entry of list) {
    if (refs.has(entry.id)) {
      // Ids are not unique: positions cannot be described by ids, so send the collection as it is.
      const next = emptyBaseline();
      return { delta: { upsert: [], remove: [], replace: [...list] }, baseline: next };
    }
    ids.push(entry.id);
    refs.set(entry.id, entry);
    const running = isLiveEntry(entry);
    if (running) live.add(entry.id);
    if (baseline.refs.get(entry.id) !== entry || running || baseline.live.has(entry.id) || edited?.has(entry))
      upsert.push(entry);
  }
  const remove = baseline.ids.filter((id) => !refs.has(id));
  // The order the renderer arrives at without `order`: kept entries where they were, then new ones as listed.
  let expected = 0,
    ordered = true;
  const kept = baseline.ids.filter((id) => refs.has(id));
  for (const id of ids) {
    const want = expected < kept.length ? kept[expected] : undefined;
    if (want === id) expected++;
    else if (baseline.refs.has(id) || want !== undefined) {
      ordered = false;
      break;
    }
  }
  const next = { list: list.slice(), ids, refs, live };
  if (!upsert.length && !remove.length && ordered) return { baseline: next };
  return { delta: { upsert, remove, ...(ordered ? {} : { order: ids }) }, baseline: next };
}

/** How many of the newest known entries are looked at for one that started running again. */
const RECENT_ENTRIES = 400;
/**
 * The usual change: the entries last sent are still there, in place, with new ones after them. Only the new, recent,
 * running and edited entries are looked at, and the baseline is brought up to date rather than built again.
 */
function diffAppended<T extends { id: string }>(
  baseline: EntityBaseline,
  list: readonly T[],
  edited?: ReadonlySet<object>,
): { delta?: EntityDelta<T>; baseline: EntityBaseline } | undefined {
  const known = baseline.list.length;
  if (!known || list.length < known) return;
  for (let i = 0; i < known; i++) if (list[i] !== baseline.list[i]) return;
  const added = new Set<string>();
  for (let i = known; i < list.length; i++) {
    if (baseline.refs.has(list[i].id) || added.has(list[i].id)) return;
    added.add(list[i].id);
  }
  const look = new Set<T>();
  for (const id of baseline.live) look.add(baseline.refs.get(id) as T);
  for (const entry of edited || []) {
    const id = (entry as { id?: unknown }).id;
    if (typeof id === 'string' && baseline.refs.get(id) === entry) look.add(entry as T);
  }
  for (let i = Math.max(0, known - RECENT_ENTRIES); i < known; i++)
    if (isLiveEntry(list[i]) !== baseline.live.has(list[i].id)) look.add(list[i]);
  const upsert: T[] = [];
  for (const entry of look) {
    if (isLiveEntry(entry)) baseline.live.add(entry.id);
    else baseline.live.delete(entry.id);
    upsert.push(entry);
  }
  for (let i = known; i < list.length; i++) {
    const entry = list[i];
    baseline.list.push(entry);
    baseline.ids.push(entry.id);
    baseline.refs.set(entry.id, entry);
    if (isLiveEntry(entry)) baseline.live.add(entry.id);
    upsert.push(entry);
  }
  return { ...(upsert.length ? { delta: { upsert, remove: [] } } : {}), baseline };
}

/**
 * Returns `next`, reusing every part of `previous` that is deep-equal to it, so unchanged objects keep their
 * identity. Arrays of id-keyed objects are matched by id, so an insertion does not shift every later entry.
 */
export function share<T>(previous: unknown, next: T): T {
  if (previous === next) return next;
  if (typeof previous !== 'object' || typeof next !== 'object' || previous === null || next === null) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(previous)) return next;
    const byId = keyedById(previous) && keyedById(next) ? new Map(previous.map((item) => [item.id, item])) : undefined;
    let same = previous.length === next.length;
    const result = next.map((item, index) => {
      const old = byId ? byId.get((item as { id: string }).id) : previous[index];
      const value = old === undefined ? item : share(old, item);
      if (value !== previous[index]) same = false;
      return value;
    });
    return (same ? previous : result) as T;
  }
  if (Array.isArray(previous)) return next;
  const before = previous as Record<string, unknown>,
    after = next as Record<string, unknown>,
    keys = Object.keys(after);
  let same = keys.length === Object.keys(before).length;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const value = share(before[key], after[key]);
    result[key] = value;
    if (value !== before[key] || !(key in before)) same = false;
  }
  return (same ? previous : result) as T;
}
const keyedById = (list: unknown[]): list is { id: string }[] =>
  list.length > 0 &&
  list.every((item) => item !== null && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string');

/** Applies a collection delta, keeping every entry that did not change, and `list` itself when nothing did. */
export function applyEntityDelta<T extends { id: string }>(list: T[], delta: EntityDelta<T>): T[] {
  if (delta.replace) return share(list, delta.replace);
  if (!delta.order && !delta.remove.length) return upsertEntities(list, delta.upsert);
  const previous = new Map(list.map((entry) => [entry.id, entry])),
    upserts = new Map(delta.upsert.map((entry) => [entry.id, entry])),
    removed = new Set(delta.remove);
  const take = (id: string) => {
    const old = previous.get(id),
      update = upserts.get(id);
    return update ? (old ? share(old, update) : update) : old;
  };
  let result: T[];
  if (delta.order) result = delta.order.map(take).filter((entry): entry is T => entry !== undefined);
  else {
    result = [];
    for (const entry of list) if (!removed.has(entry.id)) result.push(take(entry.id)!);
    for (const entry of delta.upsert) if (!previous.has(entry.id)) result.push(entry);
  }
  return result.length === list.length && result.every((entry, index) => entry === list[index]) ? list : result;
}
/** Replaces the entries a delta updates and appends the new ones, from the end, where nearly all of them are. */
function upsertEntities<T extends { id: string }>(list: T[], upsert: T[]): T[] {
  const updates = new Map(upsert.map((entry) => [entry.id, entry]));
  let result: T[] | undefined;
  for (let i = list.length - 1; i >= 0 && updates.size; i--) {
    const update = updates.get(list[i].id);
    if (!update) continue;
    updates.delete(update.id);
    const entry = share(list[i], update);
    if (entry !== list[i]) (result ||= list.slice())[i] = entry;
  }
  return updates.size ? [...(result || list), ...updates.values()] : result || list;
}

/** The renderer's state after a delta; fields that did not change keep their identity. */
export function applyStateDelta(state: Snapshot, delta: StateDelta): Snapshot {
  const next = { ...state } as Record<string, unknown>;
  for (const [key, value] of Object.entries(delta.fields)) next[key] = share(state[key as keyof Snapshot], value);
  for (const key of delta.cleared) delete next[key];
  if (delta.messages) next.messages = applyEntityDelta(state.messages, delta.messages);
  if (delta.runs) next.runs = applyEntityDelta(state.runs, delta.runs);
  return next as unknown as Snapshot;
}
