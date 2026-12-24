import { useLayoutEffect, type RefObject } from 'react';
import type { ArtifactPreview } from '../../shared/types/core';

/** Where each file was left, so going back to its tab goes back to the same place. For this app session. */
const places = new Map<string, { top: number; left: number; page?: number }>();
const keep = <T>(map: Map<string, T>, key: string, value: T, limit: number) => {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
};
export const rememberedPage = (id: string) => places.get(id)?.page;
export const rememberPage = (id: string, page: number) =>
  keep(places, id, { top: 0, left: 0, ...places.get(id), page }, 200);
/** Returns a scrolling element to where this file was left, and notes where it is left next. */
export function useScrollMemory(ref: RefObject<HTMLElement | null>, id: string, ready = true) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !ready) return;
    const at = places.get(id);
    if (at) el.scrollTo(at.left, at.top);
    const note = () => keep(places, id, { ...places.get(id), top: el.scrollTop, left: el.scrollLeft }, 200);
    el.addEventListener('scroll', note, { passive: true });
    return () => el.removeEventListener('scroll', note);
  }, [id, ready]);
}

/** What each file showed when it was last on screen, to mark what a Bot has changed since. */
const seen = new Map<string, ArtifactPreview>();
const weight = (value: ArtifactPreview) => (value.content?.length || 0) + (value.dataUrl?.length || 0);
/** Notes what a file shows now; answers what it showed before, when that was something else of the same kind. */
export function noteSeen(id: string, value: ArtifactPreview) {
  const before = seen.get(id);
  if (['text', 'markdown', 'image'].includes(value.kind) && weight(value) <= 6_000_000) keep(seen, id, value, 12);
  else seen.delete(id);
  return before?.kind === value.kind && (before.content !== value.content || before.dataUrl !== value.dataUrl)
    ? before
    : undefined;
}
