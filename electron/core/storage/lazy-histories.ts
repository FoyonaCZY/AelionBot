import type { WireMessage } from '../../../shared/types/core';

/**
 * One model history: in memory (`list`), let go while someone may still hold it (`ref`), or only in the database.
 * `length` counts its messages while it is not in memory.
 */
export interface HistorySlot {
  list?: WireMessage[];
  ref?: WeakRef<WireMessage[]>;
  length: number;
  /** When it was last asked for. */
  usedAt: number;
  load?: () => WireMessage[];
  /** Read from the database before, in this process. */
  read?: boolean;
}

const slotsOf = new WeakMap<object, Map<string, HistorySlot>>();

/**
 * Model histories by scope, used like a plain object (`histories[scope]`, `||=`, `delete`). They are most of what the
 * app stores and only one or two are in use at a time, so each is read when it is first asked for and let go again by
 * the database once it has not been for a while (StateDatabase.rest). Listing the scopes reads nothing;
 * Object.values, Object.entries and a spread read every history, so copy with copyHistories instead.
 */
export const LazyHistories = {
  view(slots: Map<string, HistorySlot>): Record<string, WireMessage[]> {
    const names: Record<string, true> = {};
    for (const scope of slots.keys()) names[scope] = true;
    const read = (scope: string) => {
      const slot = slots.get(scope);
      if (!slot) return;
      slot.usedAt = Date.now();
      return LazyHistories.inMemory(slot) || (slot.list = slot.load!());
    };
    const view = new Proxy(names as unknown as Record<string, WireMessage[]>, {
      get: (target, scope) =>
        typeof scope === 'string' && slots.has(scope) ? read(scope) : Reflect.get(target, scope),
      set(_, scope, value) {
        const slot = slots.get(scope as string);
        if (!slot || LazyHistories.inMemory(slot) !== value)
          slots.set(scope as string, { list: value, length: value.length, usedAt: Date.now() });
        names[scope as string] = true;
        return true;
      },
      deleteProperty(_, scope) {
        slots.delete(scope as string);
        return delete names[scope as string];
      },
      getOwnPropertyDescriptor: (_, scope) =>
        typeof scope === 'string' && slots.has(scope)
          ? { get: () => read(scope), enumerable: true, configurable: true }
          : undefined,
    });
    slotsOf.set(view, slots);
    return view;
  },
  /** The history when it is in memory or someone still holds it; it is not read from the database. */
  inMemory(slot: HistorySlot) {
    const held = slot.list || slot.ref?.deref();
    if (held) slot.list = held;
    slot.ref = undefined;
    return held;
  },
  release(slot: HistorySlot) {
    if (!slot.list) return;
    slot.ref = new WeakRef(slot.list);
    slot.list = undefined;
  },
};

/** Each history of a view or a plain object, without reading the ones not in memory. */
export function historySlots(histories: Record<string, WireMessage[]>): Iterable<[string, HistorySlot]> {
  return (
    slotsOf.get(histories) ||
    Object.entries(histories).map(([scope, list]) => [scope, { list, length: list.length, usedAt: Infinity }])
  );
}
/** Plain histories as a view, so the database can let go of them too. */
export function lazyHistories(histories: Record<string, WireMessage[]>): Record<string, WireMessage[]> {
  if (slotsOf.has(histories)) return histories;
  return LazyHistories.view(
    new Map(
      Object.entries(histories).map(([scope, list]) => [scope, { list, length: list.length, usedAt: Date.now() }]),
    ),
  );
}
/** A copy with its own scopes and the same histories, reading none of them. */
export function copyHistories(histories: Record<string, WireMessage[]>): Record<string, WireMessage[]> {
  const slots = slotsOf.get(histories);
  return slots ? LazyHistories.view(new Map(slots)) : { ...histories };
}
/** How many messages a history has, without reading it. */
export function historyLength(histories: Record<string, WireMessage[]>, scope: string) {
  const slot = slotsOf.get(histories)?.get(scope);
  return slot ? (LazyHistories.inMemory(slot)?.length ?? slot.length) : (histories[scope]?.length ?? 0);
}
