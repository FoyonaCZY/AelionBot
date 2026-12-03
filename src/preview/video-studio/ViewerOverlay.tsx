// Direct manipulation over the picture: the selected clip's box with handles to move, scale and turn it, a click
// to pick what is under the pointer, guides, and double-click to type into a text. A gesture previews on the box
// alone and is sent as one edit when it ends.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { VideoClipSummary, VideoEditOperation, VideoKeyframe } from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { upsertKeyframe } from './keyframes';
import { displayTracks } from './edit-ops';
import type { ApplyEdit } from './use-studio-project';
import type { CoarseTime } from './use-studio-player';
import {
  centredAnchor,
  clipTransform,
  frameContains,
  frameOf,
  framesInViewer,
  rotationFromDrag,
  scaleFromHandle,
  snapToCanvas,
  toStoredAnchor,
  toStoredPosition,
  type ClipFrame,
  type ClipTransform,
  type Handle,
  type Vec2,
} from './viewer-geometry';
import type { StudioProjectView } from './studio-context';
import type { VideoPlayerDragOverlay } from '../video-player-frame';

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CURSORS: Record<Handle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

interface GestureBase {
  clipId: string;
  start: Vec2;
  frame: ClipFrame;
  pointerId: number;
  moved: boolean;
}
type Gesture =
  | (GestureBase & { kind: 'move' })
  | (GestureBase & { kind: 'scale'; handle: Handle })
  | (GestureBase & { kind: 'rotate' });

/** What a gesture would leave, shown until its edit settles. */
interface Draft {
  clipId: string;
  position?: Vec2;
  anchor?: Vec2;
  scale?: Vec2;
  rotationDeg?: number;
  guides?: { x?: number; y?: number };
}

export function ViewerOverlay({
  view,
  selectedClipId,
  coarseTime,
  timeRef,
  playing,
  applyEdit,
  onSelect,
  guides,
  previewDrag,
}: {
  view: StudioProjectView;
  /** The clip whose box is shown: the selected one, when it is on screen at the playhead. */
  selectedClipId: string | undefined;
  coarseTime: CoarseTime;
  timeRef: React.RefObject<number>;
  playing: boolean;
  applyEdit: ApplyEdit;
  onSelect: (clipId: string | undefined, modifiers: { extend: boolean; toggle: boolean; single: boolean }) => void;
  guides: { safe: boolean; grid: boolean };
  /** Shows the picture moved, scaled or turned while a gesture is in progress, before the edit lands. */
  previewDrag?: (overlay: VideoPlayerDragOverlay | null) => void;
}) {
  const { t } = useI18n();
  const { project, assets } = view;
  const canvas = useMemo(
    () => ({ width: project.width || 1920, height: project.height || 1080 }),
    [project.width, project.height],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const [viewWidth, setViewWidth] = useState(0);
  const timeUs = useSyncExternalStore(coarseTime.subscribe, coarseTime.get);
  const [draft, setDraft] = useState<Draft | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const [editingText, setEditingText] = useState<string | null>(null);

  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewWidth(element.clientWidth));
    observer.observe(element);
    setViewWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);
  const k = viewWidth / canvas.width || 0;

  /** The clips on screen at the playhead, the top layer first. */
  const onScreen = useMemo(() => {
    const out: VideoClipSummary[] = [];
    for (const track of displayTracks(project.tracks)) {
      if (!track.enabled || track.kind === 'audio') continue;
      for (const clip of track.clips)
        if (clip.enabled && framesInViewer(clip) && timeUs >= clip.startUs && timeUs < clip.startUs + clip.durationUs)
          out.push(clip);
    }
    return out;
  }, [project.tracks, timeUs]);

  const frameFor = (clip: VideoClipSummary, override?: Draft | null): ClipFrame => {
    const base = clipTransform(
      clip,
      clip.assetId ? assets.get(clip.assetId) : undefined,
      canvas,
      timeUs - clip.startUs,
    );
    if (!override || override.clipId !== clip.id) return frameOf(base);
    const next: ClipTransform = {
      ...base,
      position: override.position ?? base.position,
      anchor: override.anchor ?? base.anchor,
      scale: override.scale ?? base.scale,
      rotationDeg: override.rotationDeg ?? base.rotationDeg,
    };
    return frameOf(next);
  };

  const selected = selectedClipId ? onScreen.find((clip) => clip.id === selectedClipId) : undefined;
  const frame = selected ? frameFor(selected, draft) : undefined;

  // A new revision (the edit landed) replaces the draft.
  useEffect(() => setDraft(null), [project.revision]);

  // While a gesture is under way the player draws the picture where the box is.
  useEffect(() => {
    if (!previewDrag || !draft || !gesture.current?.moved) return;
    const transform: NonNullable<VideoPlayerDragOverlay['transform']> = {
      ...(draft.position ? { positionPx: toStoredPosition(draft.position, canvas) } : {}),
      ...(draft.anchor ? { anchor: toStoredAnchor(draft.anchor) } : {}),
      ...(draft.scale ? { scale: draft.scale } : {}),
      ...(draft.rotationDeg !== undefined ? { rotationDeg: draft.rotationDeg } : {}),
    };
    previewDrag({ clipId: draft.clipId, timeUs: timeRef.current, transform });
  }, [draft, previewDrag, canvas, timeRef]);

  const toCanvas = (event: { clientX: number; clientY: number }): Vec2 => {
    const box = rootRef.current!.getBoundingClientRect();
    return { x: (event.clientX - box.left) / (k || 1), y: (event.clientY - box.top) / (k || 1) };
  };

  const itemUs = (clip: VideoClipSummary) => Math.max(0, Math.round(timeRef.current - clip.startUs));

  /** One edit for what a gesture did: keyframed properties get a keyframe at the playhead, others a new value. */
  const commit = (clip: VideoClipSummary, change: Omit<Draft, 'clipId' | 'guides'>, label: string) => {
    const keyframes = clip.keyframes ?? {};
    const operations: VideoEditOperation[] = [];
    const style: Record<string, unknown> = {};
    const at = itemUs(clip);
    const animate = (property: 'position' | 'scale' | 'rotation' | 'anchor', value: VideoKeyframe['value']) => {
      const list = keyframes[property];
      if (list?.length)
        operations.push({ op: 'set_keyframes', clipId: clip.id, property, keyframes: upsertKeyframe(list, at, value) });
      else style[property === 'position' ? 'positionPx' : property === 'rotation' ? 'rotationDeg' : property] = value;
    };
    const round = (vector: Vec2, digits = 1) => ({
      x: Number(vector.x.toFixed(digits)),
      y: Number(vector.y.toFixed(digits)),
    });
    // The draft is in y-down canvas pixels; the project stores the renderer's convention.
    if (change.anchor) animate('anchor', round(toStoredAnchor(change.anchor), 4));
    if (change.position) animate('position', round(toStoredPosition(change.position, canvas)));
    if (change.scale) animate('scale', round(change.scale, 4));
    if (change.rotationDeg !== undefined) animate('rotation', change.rotationDeg);
    if (Object.keys(style).length) operations.unshift({ op: 'set_clip_style', clipId: clip.id, style });
    if (!operations.length) return;
    // A failed edit leaves the project as it was: put the picture back.
    void applyEdit(operations, label).then((result) => {
      if (!result) previewDrag?.(null);
    });
  };

  const begin = (event: React.PointerEvent, next: Gesture) => {
    event.stopPropagation();
    event.preventDefault();
    gesture.current = next;
    rootRef.current?.setPointerCapture(event.pointerId);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !k || playing) return;
    const point = toCanvas(event);
    const target = event.target as HTMLElement;
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle as Handle | 'rotate' | undefined;
    if (selected && frame && handle) {
      startHandle(event, handle);
      return;
    }
    // A press inside the selected box moves it; elsewhere it picks the top clip under the pointer.
    const hit =
      selected && frame && frameContains(frame, point)
        ? selected
        : onScreen.find((clip) => frameContains(frameFor(clip), point));
    const modifiers = { extend: event.shiftKey, toggle: event.metaKey || event.ctrlKey, single: event.altKey };
    if (!hit) {
      onSelect(undefined, modifiers);
      return;
    }
    if (hit.id !== selectedClipId) onSelect(hit.id, modifiers);
    const hitFrame = frameFor(hit);
    begin(event, {
      kind: 'move',
      clipId: hit.id,
      start: point,
      frame: hitFrame,
      pointerId: event.pointerId,
      moved: false,
    });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    const point = toCanvas(event);
    const dx = point.x - g.start.x,
      dy = point.y - g.start.y;
    if (!g.moved && Math.hypot(dx, dy) * k < 3) return;
    g.moved = true;
    const clipId = g.clipId;
    const transform = g.frame.transform;
    if (g.kind === 'move') {
      let delta = { x: dx, y: dy };
      if (event.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) delta.y = 0;
        else delta.x = 0;
      }
      const snapped =
        event.metaKey || event.ctrlKey ? { delta, guides: {} } : snapToCanvas(g.frame, delta, canvas, 8 / (k || 1));
      delta = snapped.delta;
      setDraft({
        clipId,
        position: { x: transform.position.x + delta.x, y: transform.position.y + delta.y },
        guides: snapped.guides,
      });
    } else if (g.kind === 'scale') {
      const scale = scaleFromHandle(g.frame, g.handle, g.start, point, event.shiftKey);
      setDraft((current) => ({ ...(current?.clipId === clipId ? current : { clipId }), clipId, scale }));
    } else {
      setDraft((current) => ({
        ...(current?.clipId === clipId ? current : { clipId }),
        clipId,
        rotationDeg: rotationFromDrag(g.frame, g.start, point, event.shiftKey),
      }));
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    gesture.current = null;
    if (rootRef.current?.hasPointerCapture(event.pointerId)) rootRef.current.releasePointerCapture(event.pointerId);
    const clip = onScreen.find((item) => item.id === g.clipId);
    if (!g.moved || !clip || !draft || draft.clipId !== clip.id) {
      setDraft(null);
      return;
    }
    const { guides: _guides, clipId: _clipId, ...change } = draft;
    setDraft({ ...draft, guides: undefined });
    commit(clip, change, g.kind === 'move' ? t('移动画面') : g.kind === 'scale' ? t('缩放画面') : t('旋转画面'));
  };

  // Scaling and turning happen about the middle of what is visible: an anchor elsewhere (a text box away from the
  // centre of the frame) is moved there first, in the same edit, when nothing about it is animated.
  const prepareAnchor = (clip: VideoClipSummary, frameNow: ClipFrame) => {
    const keyframes = clip.keyframes ?? {};
    if (keyframes.anchor?.length || keyframes.position?.length) return;
    const { anchor } = frameNow.transform;
    const centre = centredAnchor(frameNow.transform);
    if (Math.abs(centre.anchor.x - anchor.x) < 1e-3 && Math.abs(centre.anchor.y - anchor.y) < 1e-3) return;
    setDraft({ clipId: clip.id, anchor: centre.anchor, position: centre.position });
    return frameOf({ ...frameNow.transform, ...centre });
  };

  const startHandle = (event: React.PointerEvent, handle: Handle | 'rotate') => {
    if (!selected || !frame || event.button !== 0) return;
    const prepared = prepareAnchor(selected, frame) ?? frame;
    const base = {
      clipId: selected.id,
      start: toCanvas(event),
      frame: prepared,
      pointerId: event.pointerId,
      moved: false,
    };
    if (handle === 'rotate') begin(event, { ...base, kind: 'rotate' });
    else begin(event, { ...base, kind: 'scale', handle });
  };

  const textClip = editingText ? onScreen.find((clip) => clip.id === editingText) : undefined;
  const textFrame = textClip ? frameFor(textClip) : undefined;

  const boxStyle = (target: ClipFrame): CSSProperties => ({
    width: target.width * k,
    height: target.height * k,
    translate: `${target.cx * k - (target.width * k) / 2}px ${target.cy * k - (target.height * k) / 2}px`,
    rotate: `${target.rotationDeg}deg`,
  });

  return (
    <div
      ref={rootRef}
      className="vs-overlay"
      data-busy={gesture.current ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        gesture.current = null;
        setDraft(null);
      }}
      onDoubleClick={(event) => {
        const point = toCanvas(event);
        const hit = onScreen.find(
          (clip) => (clip.kind === 'text' || clip.kind === 'caption') && frameContains(frameFor(clip), point),
        );
        if (hit) setEditingText(hit.id);
      }}
    >
      {guides.safe && (
        <div className="vs-guide-safe" aria-hidden="true">
          <span />
        </div>
      )}
      {guides.grid && <div className="vs-guide-grid" aria-hidden="true" />}
      {draft?.guides?.x !== undefined && (
        <span className="vs-guide-line is-v" style={{ left: draft.guides.x * k }} aria-hidden="true" />
      )}
      {draft?.guides?.y !== undefined && (
        <span className="vs-guide-line is-h" style={{ top: draft.guides.y * k }} aria-hidden="true" />
      )}
      {frame && !playing && !textClip && k > 0 && (
        <div className="vs-box" style={boxStyle(frame)} data-kind={selected?.kind}>
          {HANDLES.map((handle) => (
            <span
              key={handle}
              className={`vs-handle is-${handle}`}
              data-handle={handle}
              style={{ cursor: CURSORS[handle] }}
              onPointerDown={(event) => startHandle(event, handle)}
            />
          ))}
          <span
            className="vs-handle-rotate"
            data-handle="rotate"
            onPointerDown={(event) => startHandle(event, 'rotate')}
          >
            <span />
          </span>
        </div>
      )}
      {frame && draft && k > 0 && (
        <span
          className="vs-box-readout"
          style={{ translate: `${frame.cx * k}px ${(frame.cy - frame.height / 2) * k - 28}px` }}
          aria-hidden="true"
        >
          {draft.rotationDeg !== undefined
            ? `${draft.rotationDeg.toFixed(1)}°`
            : draft.scale
              ? `${Math.round(Math.abs(draft.scale.x) * 100)}% × ${Math.round(Math.abs(draft.scale.y) * 100)}%`
              : `${Math.round(frame.transform.position.x)}, ${Math.round(frame.transform.position.y)}`}
        </span>
      )}
      {textClip && textFrame && k > 0 && (
        <InlineText
          key={textClip.id}
          clip={textClip}
          style={{
            ...boxStyle(textFrame),
            fontSize: (textClip.textStyle?.fontSizePx ?? 56) * k * Math.abs(textFrame.transform.scale.y),
            fontWeight: textClip.textStyle?.fontWeight ?? 700,
            fontFamily: textClip.textStyle?.fontFamily,
            textAlign:
              textClip.textStyle?.align === 'start' ? 'left' : textClip.textStyle?.align === 'end' ? 'right' : 'center',
          }}
          onDone={(text) => {
            setEditingText(null);
            if (text !== undefined && text !== (textClip.text ?? ''))
              void applyEdit([{ op: 'update_text', clipId: textClip.id, text }], t('编辑文字'));
          }}
        />
      )}
    </div>
  );
}

function InlineText({
  clip,
  style,
  onDone,
}: {
  clip: VideoClipSummary;
  style: CSSProperties;
  onDone: (text: string | undefined) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (text: string | undefined) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <textarea
      ref={ref}
      className="vs-inline-text"
      style={style}
      defaultValue={clip.text ?? ''}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(undefined);
        } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          finish(event.currentTarget.value);
        }
      }}
    />
  );
}
