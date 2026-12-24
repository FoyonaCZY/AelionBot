import type { PreviewItem } from './FilePreviewContext';

/** More than this and the one opened longest ago is closed; a strip nobody can read helps nobody. */
const LIMIT = 12;
export interface PreviewTabs {
  items: PreviewItem[];
  index: number;
}
/**
 * Opens `item` in a strip of tabs: on its own tab when it has one, otherwise on a new tab beside the one in front.
 * `held` names tabs that must stay (they hold unsaved changes) when the strip is full.
 */
export function openTab(tabs: PreviewTabs | undefined, item: PreviewItem, held: string[] = []): PreviewTabs {
  const items = [...(tabs?.items || [])],
    known = items.findIndex((entry) => entry.id === item.id);
  if (known >= 0) {
    items[known] = { ...item, siblings: item.siblings || items[known].siblings };
    return { items, index: known };
  }
  const at = items.length ? Math.min(items.length, (tabs?.index ?? -1) + 1) : 0;
  items.splice(at, 0, item);
  while (items.length > LIMIT) {
    const old = items.findIndex((entry) => entry.id !== item.id && !held.includes(entry.id));
    if (old < 0) break;
    items.splice(old, 1);
  }
  return { items, index: items.findIndex((entry) => entry.id === item.id) };
}
/** Closes a tab. The one in front gives way to its right-hand neighbour, or the left one at the end of the strip. */
export function closeTab(tabs: PreviewTabs, at: number): PreviewTabs {
  const items = tabs.items.filter((_, i) => i !== at),
    index = at < tabs.index ? tabs.index - 1 : tabs.index;
  return { items, index: Math.max(0, Math.min(index, items.length - 1)) };
}
/** Moves to another of the files opened together, in the same tab (or on that file's own tab, if it has one). */
export function turnTab(tabs: PreviewTabs, item: PreviewItem): PreviewTabs {
  const known = tabs.items.findIndex((entry) => entry.id === item.id);
  if (known >= 0) return { items: tabs.items, index: known };
  const current = tabs.items[tabs.index];
  return {
    items: tabs.items.map((entry, i) => (i === tabs.index ? { ...item, siblings: current.siblings } : entry)),
    index: tabs.index,
  };
}
