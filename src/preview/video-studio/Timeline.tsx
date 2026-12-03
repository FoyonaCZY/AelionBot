// The timeline: a toolbar, a ruler with markers and the in/out range, and a row per track with its header and its
// clips. Everything that follows the pointer or the clock is written to CSS custom properties on the DOM
// (--vs-time, --s, --d, --drag-x, --drag-y, --plan-s), so playing, scrubbing and dragging never re-render the
// rows; a drag sends one edit when it is let go. Clips outside the view are not rendered.
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import type {
  VideoClipSummary,
  VideoEditOperation,
  VideoMarker,
  VideoTrackSummary,
} from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { VideoRange } from '../video-controls';
import type { VideoPlayerDragOverlay } from '../video-player-frame';
import { planClipMove, planningProject, type ClipMovePlan } from '../video-timeline-plan';
import { displayTracks, reorderIndex, splitOperations, trackCuts, trackKindFor, type TrackCut } from './edit-ops';
import { Glyph } from './glyphs';
import { carriesFiles, dropTarget, resourceDragOf, type StudioDragPayload } from './presets';
import { clickSelection, marqueeSelection, withLinked, type ClipSelection } from './selection';
import { nearestSnap, snapPoints, snapSpan } from './snapping';
import { clipDisplayLabel, trackHue, type StudioProjectView } from './studio-context';
import { TimelineClip, type ClipOverride, type VisibleWindow } from './TimelineClip';
import { TrackHeader, type TrackActions, type TrackHeight } from './TrackHeader';
import { formatRulerLabel, formatTimecode, frameUs, snapToFrame, US_PER_SEC } from './timecode';
import type { ApplyEdit } from './use-studio-project';
import { writeText, type CoarseTime } from './use-studio-player';
import {
  anchoredScroll,
  fitZoom,
  rulerSteps,
  sliderToZoom,
  ticksBetween,
  wheelZoom,
  zoomMaxPps,
  zoomStep,
  zoomToSlider,
  ZOOM_MIN_PPS,
} from './zoom';

export type TimelineTool = 'select' | 'blade' | 'trim';

export interface InOut {
  readonly inUs?: number;
  readonly outUs?: number;
}

export interface SelectedCut {
  readonly fromClipId: string;
  readonly toClipId: string;
}

export interface TimelinePin {
  readonly id: string;
  readonly n: number;
  readonly sec: number;
}

export interface TimelineHandle {
  zoom: (direction: 1 | -1) => void;
  zoomFit: () => void;
  /** Scrolls so the time is in view. */
  reveal: (timeUs: number) => void;
}

/** Where a resource or a file was dropped on the timeline. */
export interface LaneDrop {
  readonly trackId?: string;
  readonly trackKind?: VideoTrackSummary['kind'];
  readonly startUs: number;
  /** Option held: push later clips aside instead of covering them. */
  readonly insert: boolean;
}

const HEIGHTS: Record<VideoTrackSummary['kind'] | 'storyline', Record<TrackHeight, number>> = {
  storyline: { compact: 40, normal: 56, tall: 88 },
  visual: { compact: 30, normal: 44, tall: 72 },
  caption: { compact: 24, normal: 30, tall: 44 },
  audio: { compact: 30, normal: 42, tall: 72 },
};

function rowHeight(track: VideoTrackSummary, height: TrackHeight): number {
  return HEIGHTS[track.kind === 'visual' && track.role === 'storyline' ? 'storyline' : track.kind][height];
}

const DRAG_THRESHOLD_PX = 3;
const SNAP_PX = 8;
const SETTLE_MS = 400;
const RULER_H = 30;

interface RowRect {
  readonly trackId: string;
  readonly kind: VideoTrackSummary['kind'];
  readonly locked: boolean;
  readonly top: number;
  readonly bottom: number;
}

interface MoveGesture {
  kind: 'move';
  clip: VideoClipSummary;
  track: VideoTrackSummary;
  /** Every clip that moves with it, by id, with where it started. */
  moving: Map<string, { startUs: number; durationUs: number; trackId: string; elements: HTMLElement[] }>;
  /** One clip and its linked partners: the planner places it (making way on the main track) and it may change track. */
  single: boolean;
  rows: RowRect[];
  originRow: RowRect | undefined;
  points: number[];
  deltaUs: number;
  targetTrackId: string;
  dy: number;
  plan: ClipMovePlan | undefined;
  shifted: Map<string, HTMLElement[]>;
  /** A press on a clip already selected keeps the selection for the drag; a click without one selects it alone. */
  clickSelect: ClipSelection | undefined;
}

interface TrimGesture {
  kind: 'trim';
  mode: 'trim' | 'ripple' | 'roll';
  edge: 'start' | 'end';
  clip: VideoClipSummary;
  element: HTMLElement;
  neighbour?: { clip: VideoClipSummary; element: HTMLElement | null };
  /** Clips after the edge on the track, shown pushed along by a ripple. */
  later: HTMLElement[];
  minDeltaUs: number;
  maxDeltaUs: number;
  points: number[];
  deltaUs: number;
}

interface SlipGesture {
  kind: 'slip' | 'slide';
  clip: VideoClipSummary;
  element: HTMLElement;
  previous?: { clip: VideoClipSummary; element: HTMLElement | null };
  next?: { clip: VideoClipSummary; element: HTMLElement | null };
  minDeltaUs: number;
  maxDeltaUs: number;
  deltaUs: number;
}

interface MarqueeGesture {
  kind: 'marquee';
  originX: number;
  originY: number;
  rows: RowRect[];
  base: ClipSelection;
  x: number;
  y: number;
}

interface MarkerGesture {
  kind: 'marker';
  marker: VideoMarker;
  element: HTMLElement;
  points: number[];
  deltaUs: number;
}

interface TransitionGesture {
  kind: 'transition';
  cut: TrackCut;
  side: 'left' | 'right';
  element: HTMLElement;
  originalUs: number;
  maxUs: number;
  durationUs: number;
}

interface ReorderGesture {
  kind: 'reorder';
  trackId: string;
  rows: RowRect[];
  target: number;
}

interface RangeGesture {
  kind: 'range';
  edge: 'in' | 'out';
  points: number[];
  timeUs: number;
}

type GestureBody =
  | MoveGesture
  | TrimGesture
  | SlipGesture
  | MarqueeGesture
  | MarkerGesture
  | TransitionGesture
  | ReorderGesture
  | RangeGesture;

interface GestureCommon {
  pointerId: number;
  startX: number;
  startY: number;
  scrollLeft: number;
  scrollTop: number;
  clientX: number;
  clientY: number;
  active: boolean;
  frame: number;
  capture: HTMLElement;
}

type Gesture = GestureBody & GestureCommon;

export interface TimelineProps {
  view: StudioProjectView;
  selection: ClipSelection;
  onSelection: (next: ClipSelection) => void;
  tool: TimelineTool;
  snapping: boolean;
  inOut: InOut;
  onInOut: (next: InOut) => void;
  selectedMarkerId: string | undefined;
  onMarker: (markerId: string | undefined) => void;
  selectedCut: SelectedCut | undefined;
  onCut: (cut: SelectedCut | undefined) => void;
  pins: readonly TimelinePin[];
  selectedPinId: string | undefined;
  onPin: (id: string, sec: number) => void;
  heights: Readonly<Record<string, TrackHeight>>;
  trackActions: TrackActions;
  timeRef: React.RefObject<number>;
  /** Shows the playhead's timecode, painted by the clock. */
  timeLabelRef: (element: HTMLElement | null) => void;
  /** The playhead's parts, placed by the clock's --vs-time. */
  clockRef: (element: HTMLElement | null) => void;
  /** True from a press in the timeline to its release: the project is not swapped under a drag. */
  draggingRef: React.RefObject<boolean>;
  followRef: React.RefObject<() => void>;
  seek: (timeUs: number) => void;
  applyEdit: ApplyEdit;
  editBusy: boolean;
  captionsBusy: boolean;
  previewDrag: (overlay: VideoPlayerDragOverlay | null) => void;
  onDropResource: (payload: StudioDragPayload, at: LaneDrop | { clipId: string } | { cut: TrackCut }) => void;
  onDropFiles: (files: File[], at: LaneDrop) => void;
  onContextMenu: (clipId: string, x: number, y: number) => void;
  toolbar: React.ReactNode;
}

export const Timeline = memo(
  forwardRef<TimelineHandle, TimelineProps>(function Timeline(props, handle) {
    const { view, selection, tool, inOut, heights, pins } = props;
    const { project, fps } = view;
    const { t } = useI18n();
    const scrollRef = useRef<HTMLDivElement>(null);
    const gridRef = useRef<HTMLDivElement>(null);
    const rulerRef = useRef<HTMLDivElement>(null);
    const rowsRef = useRef<HTMLDivElement>(null);
    const guideRef = useRef<HTMLSpanElement>(null);
    const tagRef = useRef<HTMLSpanElement>(null);
    const bladeRef = useRef<HTMLSpanElement>(null);
    const marqueeRef = useRef<HTMLSpanElement>(null);
    const insertRef = useRef<HTMLSpanElement>(null);
    const hoverRef = useRef<HTMLSpanElement>(null);
    const gesture = useRef<Gesture | null>(null);
    const settleTimer = useRef(0);
    const live = useRef(props);
    live.current = props;

    const [pps, setPps] = useState(60);
    const ppsRef = useRef(pps);
    const [win, setWin] = useState<VisibleWindow>({ fromUs: 0, toUs: 60 * US_PER_SEC });
    const [pending, setPending] = useState<ReadonlyMap<string, ClipOverride>>(new Map());
    const [dropHint, setDropHint] = useState<{
      clipId?: string;
      cut?: string;
      lane?: LaneDrop & { durationUs: number; top: number; height: number };
    } | null>(null);

    const tracks = useMemo(() => displayTracks(project.tracks), [project.tracks]);
    const planning = useMemo(() => planningProject(project), [project]);
    const planningRef = useRef(planning);
    planningRef.current = planning;
    const markers = project.markers ?? [];
    const totalUs = Math.max(project.durationUs, 10 * US_PER_SEC);
    const laneUs = totalUs + Math.max(30 * US_PER_SEC, totalUs * 0.25);
    const frame = frameUs(fps);
    const primaryId = selection.size === 1 ? [...selection][0] : undefined;

    // ---------- Zoom and the visible window ----------
    const anchor = useRef<{ timeUs: number; offset: number } | null>(null);
    const laneViewport = () => {
      const scroll = scrollRef.current,
        lane = rulerRef.current;
      if (!scroll || !lane) return { left: 0, width: 0 };
      return { left: lane.offsetLeft, width: Math.max(0, scroll.clientWidth - lane.offsetLeft) };
    };
    const zoomTo = useCallback(
      (next: number, at?: { clientX?: number }) => {
        const scroll = scrollRef.current;
        const clamped = Math.min(zoomMaxPps(fps), Math.max(ZOOM_MIN_PPS, next));
        if (scroll) {
          const { width } = laneViewport();
          let offset: number;
          if (at?.clientX !== undefined)
            offset = at.clientX - scroll.getBoundingClientRect().left - laneViewport().left;
          else {
            // The playhead stays put while it is in view; otherwise the middle of the view does.
            const head = (live.current.timeRef.current / US_PER_SEC) * ppsRef.current - scroll.scrollLeft;
            offset = head >= 0 && head <= width ? head : width / 2;
          }
          anchor.current = { timeUs: ((scroll.scrollLeft + offset) / ppsRef.current) * US_PER_SEC, offset };
        }
        setPps(clamped);
      },
      [fps],
    );
    useLayoutEffect(() => {
      ppsRef.current = pps;
      const scroll = scrollRef.current;
      if (anchor.current && scroll)
        scroll.scrollLeft = anchoredScroll(anchor.current.timeUs, anchor.current.offset, pps);
      anchor.current = null;
      updateWindow();
    }, [pps]);

    const updateWindow = () => {
      const scroll = scrollRef.current;
      if (!scroll) return;
      const scale = ppsRef.current;
      const { width } = laneViewport();
      const fromUs = (scroll.scrollLeft / scale) * US_PER_SEC,
        toUs = ((scroll.scrollLeft + width) / scale) * US_PER_SEC,
        margin = Math.max(width / scale, 2) * US_PER_SEC;
      setWin((current) => {
        const covered = current.fromUs <= Math.max(0, fromUs - margin / 3) && current.toUs >= toUs + margin / 3;
        if (covered && current.toUs - current.fromUs <= toUs - fromUs + margin * 3) return current;
        return { fromUs: Math.max(0, fromUs - margin), toUs: toUs + margin };
      });
    };
    const windowFrame = useRef(0);
    useEffect(() => {
      const scroll = scrollRef.current;
      if (!scroll) return;
      const onScroll = () => {
        if (windowFrame.current) return;
        windowFrame.current = requestAnimationFrame(() => {
          windowFrame.current = 0;
          updateWindow();
        });
      };
      const observer = new ResizeObserver(onScroll);
      observer.observe(scroll);
      scroll.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        observer.disconnect();
        scroll.removeEventListener('scroll', onScroll);
        cancelAnimationFrame(windowFrame.current);
      };
    }, []);

    // The first time a project is shown, the whole of it fits the view.
    const fitted = useRef('');
    useLayoutEffect(() => {
      const { width } = laneViewport();
      if (fitted.current === project.id || width <= 0) return;
      fitted.current = project.id;
      setPps(fitZoom(project.durationUs || 10 * US_PER_SEC, width, fps));
    });

    useImperativeHandle(
      handle,
      () => ({
        zoom: (direction) => zoomTo(zoomStep(ppsRef.current, direction, fps)),
        zoomFit: () => handleFit(),
        reveal: (timeUs) => {
          const scroll = scrollRef.current;
          if (!scroll) return;
          const x = (timeUs / US_PER_SEC) * ppsRef.current,
            { width } = laneViewport();
          if (x < scroll.scrollLeft + 24 || x > scroll.scrollLeft + width - 24)
            scroll.scrollLeft = Math.max(0, x - width / 3);
        },
      }),
      [fps, zoomTo],
    );

    // Playing, the view pages along with the playhead.
    useEffect(() => {
      props.followRef.current = () => {
        const scroll = scrollRef.current;
        if (!scroll || gesture.current) return;
        const x = (live.current.timeRef.current / US_PER_SEC) * ppsRef.current,
          { width } = laneViewport();
        if (x >= scroll.scrollLeft && x <= scroll.scrollLeft + width - 24) return;
        scroll.scrollTo({
          left: Math.max(0, x - 48),
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        });
      };
    }, [props.followRef]);

    // ⌘-wheel and pinch zoom about the pointer; a plain wheel over a timeline without rows to scroll goes sideways.
    useEffect(() => {
      const scroll = scrollRef.current;
      if (!scroll) return;
      const onWheel = (event: WheelEvent) => {
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          zoomTo(wheelZoom(ppsRef.current, event.deltaY, fps), { clientX: event.clientX });
          return;
        }
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && scroll.scrollHeight <= scroll.clientHeight + 1) {
          event.preventDefault();
          scroll.scrollLeft += event.deltaY;
        }
      };
      scroll.addEventListener('wheel', onWheel, { passive: false });
      return () => scroll.removeEventListener('wheel', onWheel);
    }, [fps, zoomTo]);

    // ---------- Helpers shared by the gestures ----------
    const timeAt = (clientX: number) => {
      const lane = rulerRef.current;
      if (!lane) return 0;
      return Math.max(0, ((clientX - lane.getBoundingClientRect().left) / ppsRef.current) * US_PER_SEC);
    };
    const rowRects = (): RowRect[] => {
      const grid = rowsRef.current;
      if (!grid) return [];
      const base = grid.getBoundingClientRect().top;
      const byId = new Map(live.current.view.project.tracks.map((track) => [track.id, track]));
      return [...grid.querySelectorAll<HTMLElement>(':scope > .vs-row')].flatMap((row) => {
        const track = byId.get(row.dataset.track ?? '');
        if (!track) return [];
        const box = row.getBoundingClientRect();
        return [
          { trackId: track.id, kind: track.kind, locked: track.locked, top: box.top - base, bottom: box.bottom - base },
        ];
      });
    };
    const elementsOf = (clipId: string) => [
      ...(gridRef.current?.querySelectorAll<HTMLElement>(`[data-clip="${CSS.escape(clipId)}"]`) ?? []),
    ];
    const reach = () => (SNAP_PX / ppsRef.current) * US_PER_SEC;
    const pointsExcept = (exclude: ReadonlySet<string>) =>
      live.current.snapping
        ? snapPoints({
            tracks: live.current.view.project.tracks,
            playheadUs: live.current.timeRef.current,
            markers: live.current.view.project.markers,
            inUs: live.current.inOut.inUs,
            outUs: live.current.inOut.outUs,
            excludeClipIds: exclude,
          })
        : [];
    const showGuide = (timeUs: number | undefined) => {
      const guide = guideRef.current;
      if (!guide) return;
      if (timeUs === undefined) delete guide.dataset.on;
      else {
        guide.style.setProperty('--snap', String(timeUs / US_PER_SEC));
        guide.dataset.on = '';
      }
    };
    const showTag = (text: string | null, element?: HTMLElement, side: 'left' | 'right' | 'center' = 'center') => {
      const tag = tagRef.current,
        grid = gridRef.current;
      if (!tag || !grid) return;
      if (text === null || !element) {
        delete tag.dataset.on;
        return;
      }
      const box = element.getBoundingClientRect(),
        base = grid.getBoundingClientRect();
      const x = side === 'left' ? box.left : side === 'right' ? box.right : box.left + box.width / 2;
      writeText(tag, text);
      tag.style.setProperty('--tag-x', `${x - base.left}px`);
      tag.style.setProperty('--tag-y', `${Math.max(RULER_H, box.top - base.top - 24)}px`);
      tag.dataset.on = '';
    };
    const signed = (us: number) => `${us < 0 ? '−' : '+'}${formatTimecode(Math.abs(us), fps)}`;

    const clipOf = (clipId: string) => live.current.view.clips.get(clipId);
    const neighbours = (clip: VideoClipSummary, track: VideoTrackSummary) => {
      const sorted = [...track.clips].sort((a, b) => a.startUs - b.startUs);
      const index = sorted.findIndex((item) => item.id === clip.id);
      const previous = index > 0 ? sorted[index - 1] : undefined,
        next = index >= 0 && index < sorted.length - 1 ? sorted[index + 1] : undefined;
      return { previous, next };
    };
    const media = (clip: VideoClipSummary) => clip.kind === 'video' || clip.kind === 'audio';
    const assetUs = (clip: VideoClipSummary) =>
      clip.assetId ? live.current.view.assets.get(clip.assetId)?.durationUs : undefined;
    const rateOf = (clip: VideoClipSummary) => Math.abs(clip.rate || 1);
    const sourceDuration = (clip: VideoClipSummary) => clip.sourceDurationUs ?? clip.durationUs * rateOf(clip);
    /** How far a clip's head can move left (negative) before its media runs out. */
    const headRoom = (clip: VideoClipSummary) =>
      media(clip) ? -((clip.sourceStartUs ?? 0) / rateOf(clip)) : -clip.startUs;
    /** How far its tail can move right before its media runs out. */
    const tailRoom = (clip: VideoClipSummary) => {
      const total = assetUs(clip);
      return media(clip) && total
        ? (total - (clip.sourceStartUs ?? 0) - sourceDuration(clip)) / rateOf(clip)
        : Infinity;
    };

    // ---------- Pointer gestures ----------
    const begin = (event: React.PointerEvent<HTMLElement>, body: GestureBody) => {
      const scroll = scrollRef.current;
      const capture = event.currentTarget;
      gesture.current = {
        ...body,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: scroll?.scrollLeft ?? 0,
        scrollTop: scroll?.scrollTop ?? 0,
        clientX: event.clientX,
        clientY: event.clientY,
        active: false,
        frame: 0,
        capture,
      };
      live.current.draggingRef.current = true;
      capture.setPointerCapture(event.pointerId);
    };

    const pressClip = (event: React.PointerEvent<HTMLElement>, clipElement: HTMLElement) => {
      const entry = clipOf(clipElement.dataset.clip ?? '');
      if (!entry) return;
      const { clip, track } = entry;
      const { selection: current, tool: currentTool, view: currentView } = live.current;
      const grip = (event.target as HTMLElement).closest<HTMLElement>('[data-grip]')?.dataset.grip as
        'start' | 'end' | undefined;
      const modifiers = {
        extend: event.shiftKey && !grip,
        toggle: event.metaKey || event.ctrlKey,
        single: event.altKey && !grip,
      };

      if (currentTool === 'blade') {
        const atUs = bladeTime(event.clientX);
        const operations = splitOperations(currentView.project, atUs, event.shiftKey ? 'all' : [clip.id]);
        if (operations.length) void live.current.applyEdit(operations, t('分割片段'));
        return;
      }

      // Selection: a press on an unselected clip selects it now; on a selected one it waits to see whether it is a
      // drag (of everything selected) or a click (which selects that clip alone).
      const keep = !modifiers.toggle && !modifiers.extend && current.has(clip.id);
      const nextSelection = keep ? current : clickSelection(currentView.project, current, clip.id, modifiers);
      if (!keep) live.current.onSelection(nextSelection);
      const alone = clickSelection(currentView.project, current, clip.id, modifiers);
      const clickSelect = keep && alone.size < current.size ? alone : undefined;
      live.current.onMarker(undefined);
      live.current.onCut(undefined);
      if (track.locked || live.current.editBusy || modifiers.toggle) return;

      const { previous, next } = neighbours(clip, track);
      const minimum = frame * 2;
      if (grip) {
        // Shift ripples, Option rolls; the trim tool ripples by default.
        const mode: TrimGesture['mode'] = event.altKey
          ? 'roll'
          : event.shiftKey || currentTool === 'trim'
            ? 'ripple'
            : 'trim';
        const end = clip.startUs + clip.durationUs;
        const touching = (other: VideoClipSummary | undefined, side: 'start' | 'end') =>
          other &&
          (side === 'end'
            ? Math.abs(other.startUs - end) <= frame
            : Math.abs(other.startUs + other.durationUs - clip.startUs) <= frame)
            ? other
            : undefined;
        const neighbour = mode === 'roll' ? touching(grip === 'end' ? next : previous, grip) : undefined;
        if (mode === 'roll' && !neighbour) return;
        let minDeltaUs: number, maxDeltaUs: number;
        if (grip === 'start') {
          // The head moves by delta: positive shortens the clip, negative reaches back into the media.
          minDeltaUs = headRoom(clip);
          maxDeltaUs = clip.durationUs - minimum;
          if (mode === 'trim' && previous)
            minDeltaUs = Math.max(minDeltaUs, previous.startUs + previous.durationUs - clip.startUs);
          if (mode === 'roll' && neighbour) {
            minDeltaUs = Math.max(minDeltaUs, -(neighbour.durationUs - minimum));
            maxDeltaUs = Math.min(maxDeltaUs, tailRoom(neighbour));
          }
        } else {
          minDeltaUs = -(clip.durationUs - minimum);
          maxDeltaUs = tailRoom(clip);
          if (mode === 'trim' && next) maxDeltaUs = Math.min(maxDeltaUs, next.startUs - end);
          if (mode === 'roll' && neighbour) {
            maxDeltaUs = Math.min(maxDeltaUs, neighbour.durationUs - minimum);
            minDeltaUs = Math.max(minDeltaUs, headRoom(neighbour));
          }
        }
        const later =
          mode === 'ripple'
            ? track.clips
                .filter((other) => other.startUs >= end - frame && other.id !== clip.id)
                .flatMap((other) => elementsOf(other.id))
            : [];
        begin(event, {
          kind: 'trim',
          mode,
          edge: grip,
          clip,
          element: clipElement,
          ...(neighbour ? { neighbour: { clip: neighbour, element: elementsOf(neighbour.id)[0] ?? null } } : {}),
          later,
          minDeltaUs: Math.min(0, minDeltaUs),
          maxDeltaUs: Math.max(0, maxDeltaUs),
          points: pointsExcept(new Set([clip.id, ...(neighbour ? [neighbour.id] : [])])),
          deltaUs: 0,
        });
        return;
      }

      if (currentTool === 'trim') {
        // The trim tool: the body slips the media inside the clip; with Option it slides the clip between its neighbours.
        if (event.altKey) {
          const before =
            previous && Math.abs(previous.startUs + previous.durationUs - clip.startUs) <= frame ? previous : undefined;
          const after = next && Math.abs(next.startUs - clip.startUs - clip.durationUs) <= frame ? next : undefined;
          // A slide trades time with the neighbours on both sides; without them there is nothing to slide between.
          if (!before || !after) return;
          const minDeltaUs = before
            ? Math.max(-(before.durationUs - minimum), after ? headRoom(after) : -Infinity)
            : previous
              ? previous.startUs + previous.durationUs - clip.startUs
              : -clip.startUs;
          const maxDeltaUs = after
            ? Math.min(after.durationUs - minimum, before ? tailRoom(before) : Infinity)
            : next
              ? next.startUs - clip.startUs - clip.durationUs
              : Infinity;
          begin(event, {
            kind: 'slide',
            clip,
            element: clipElement,
            ...(before ? { previous: { clip: before, element: elementsOf(before.id)[0] ?? null } } : {}),
            ...(after ? { next: { clip: after, element: elementsOf(after.id)[0] ?? null } } : {}),
            minDeltaUs: Math.min(0, minDeltaUs),
            maxDeltaUs: Math.max(0, maxDeltaUs),
            deltaUs: 0,
          });
          return;
        }
        if (!media(clip)) return;
        const total = assetUs(clip) ?? Infinity;
        const source = clip.sourceStartUs ?? 0;
        begin(event, {
          kind: 'slip',
          clip,
          element: clipElement,
          // Dragging right shows earlier media: the in-point moves back.
          minDeltaUs: Math.min(0, -(total - source - sourceDuration(clip)) / rateOf(clip)),
          maxDeltaUs: Math.max(0, source / rateOf(clip)),
          deltaUs: 0,
        });
        return;
      }

      // Clicks select a clip with its linked partners; Option picks one side, which then moves alone (unlinked).
      const movingIds = nextSelection;
      const moving: MoveGesture['moving'] = new Map();
      for (const id of movingIds) {
        const other = clipOf(id);
        if (!other || other.track.locked) continue;
        moving.set(id, {
          startUs: other.clip.startUs,
          durationUs: other.clip.durationUs,
          trackId: other.track.id,
          elements: elementsOf(id),
        });
      }
      // The planner (which makes way on the main track and may change track) places one clip with its whole group; a
      // side picked alone with Option moves by itself.
      const group = withLinked(currentView.project, [clip.id]);
      const single = [...moving.keys()].every((id) => group.has(id)) && [...group].every((id) => moving.has(id));
      const rows = rowRects();
      begin(event, {
        kind: 'move',
        clip,
        track,
        moving,
        single,
        rows,
        originRow: rows.find((row) => row.trackId === track.id),
        points: pointsExcept(new Set(moving.keys())),
        deltaUs: 0,
        targetTrackId: track.id,
        dy: 0,
        plan: undefined,
        shifted: new Map(),
        clickSelect,
      });
    };

    const bladeTime = (clientX: number) => {
      const raw = timeAt(clientX);
      const snapped = live.current.snapping
        ? nearestSnap(
            [live.current.timeRef.current, ...(live.current.view.project.markers ?? []).map((marker) => marker.timeUs)],
            raw,
            reach(),
          )
        : undefined;
      return snapToFrame(snapped ?? raw, fps);
    };

    const pressRows = (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || gesture.current) return;
      const target = event.target as HTMLElement;
      if (target.closest('.vs-track-head')) return;
      const cut = target.closest<HTMLElement>('[data-cut-from]');
      if (cut) {
        pressTransition(event, cut);
        return;
      }
      const clipElement = target.closest<HTMLElement>('[data-clip]');
      if (clipElement) {
        pressClip(event, clipElement);
        return;
      }
      if (!target.closest('.vs-lane')) return;
      // Empty lane: a marquee, or a click that clears the selection.
      const rows = rowsRef.current!.getBoundingClientRect();
      begin(event, {
        kind: 'marquee',
        originX: event.clientX - rows.left,
        originY: event.clientY - rows.top,
        rows: rowRects(),
        base: event.shiftKey || event.metaKey || event.ctrlKey ? live.current.selection : new Set(),
        x: event.clientX - rows.left,
        y: event.clientY - rows.top,
      });
    };

    const pressTransition = (event: React.PointerEvent<HTMLElement>, element: HTMLElement) => {
      const from = element.dataset.cutFrom!,
        to = element.dataset.cutTo!;
      live.current.onCut({ fromClipId: from, toClipId: to });
      live.current.onMarker(undefined);
      live.current.onSelection(new Set());
      const side = (event.target as HTMLElement).closest<HTMLElement>('[data-tgrip]')?.dataset.tgrip as
        'left' | 'right' | undefined;
      const fromClip = clipOf(from)?.clip,
        toClip = clipOf(to)?.clip;
      if (!side || !fromClip || !toClip || !toClip.transitionIn || live.current.editBusy) return;
      begin(event, {
        kind: 'transition',
        cut: { from: fromClip, to: toClip, atUs: toClip.startUs },
        side,
        element,
        originalUs: toClip.transitionIn.durationUs,
        maxUs: Math.min(fromClip.durationUs, toClip.durationUs),
        durationUs: toClip.transitionIn.durationUs,
      });
    };

    const pressRuler = (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || gesture.current) return;
      const target = event.target as HTMLElement;
      if (target.closest('.vs-pin-dot')) return;
      const markerElement = target.closest<HTMLElement>('[data-marker]');
      const markerItem =
        markerElement && live.current.view.project.markers?.find((item) => item.id === markerElement.dataset.marker);
      if (markerElement && markerItem) {
        live.current.onMarker(markerItem.id);
        live.current.onCut(undefined);
        begin(event, {
          kind: 'marker',
          marker: markerItem,
          element: markerElement,
          points: pointsExcept(new Set()).filter((point) => point !== markerItem.timeUs),
          deltaUs: 0,
        });
        return;
      }
      const rangeEdge = target.closest<HTMLElement>('[data-range-edge]')?.dataset.rangeEdge as 'in' | 'out' | undefined;
      if (rangeEdge) {
        begin(event, {
          kind: 'range',
          edge: rangeEdge,
          points: pointsExcept(new Set()),
          timeUs: (rangeEdge === 'in' ? live.current.inOut.inUs : live.current.inOut.outUs) ?? 0,
        });
        return;
      }
      // Scrub.
      const element = event.currentTarget;
      element.dataset.scrubbing = '';
      element.setPointerCapture(event.pointerId);
      live.current.draggingRef.current = true;
      const seekAt = (clientX: number) => live.current.seek(snapToFrame(timeAt(clientX), fps));
      seekAt(event.clientX);
      let frameId = 0,
        lastX = event.clientX;
      const move = (next: PointerEvent) => {
        lastX = next.clientX;
        if (!frameId)
          frameId = requestAnimationFrame(() => {
            frameId = 0;
            seekAt(lastX);
          });
      };
      const end = (next: PointerEvent) => {
        cancelAnimationFrame(frameId);
        if (next.type === 'pointerup') seekAt(next.clientX);
        delete element.dataset.scrubbing;
        live.current.draggingRef.current = false;
        element.removeEventListener('pointermove', move);
        element.removeEventListener('pointerup', end);
        element.removeEventListener('pointercancel', end);
      };
      element.addEventListener('pointermove', move);
      element.addEventListener('pointerup', end);
      element.addEventListener('pointercancel', end);
    };

    const beginReorder = useCallback((event: React.PointerEvent, trackId: string) => {
      if (event.button !== 0 || gesture.current) return;
      event.preventDefault();
      event.stopPropagation();
      begin(event as React.PointerEvent<HTMLElement>, { kind: 'reorder', trackId, rows: rowRects(), target: -1 });
    }, []);

    const draw = () => {
      const g = gesture.current;
      if (!g) return;
      g.frame = 0;
      const scroll = scrollRef.current;
      const dx = g.clientX - g.startX + ((scroll?.scrollLeft ?? g.scrollLeft) - g.scrollLeft),
        dy = g.clientY - g.startY + ((scroll?.scrollTop ?? g.scrollTop) - g.scrollTop);
      if (!g.active) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        g.active = true;
        if (g.kind === 'move' && gridRef.current) {
          window.clearTimeout(settleTimer.current);
          delete gridRef.current.dataset.settling;
          gridRef.current.dataset.moving = '';
          for (const { elements } of g.moving.values()) for (const element of elements) element.dataset.drag = 'move';
        }
        if (g.kind === 'trim') g.element.dataset.drag = `trim-${g.edge}`;
        if (g.kind === 'slip' || g.kind === 'slide') g.element.dataset.drag = g.kind;
      }
      const scale = ppsRef.current;
      const deltaUs = Math.round((dx / scale) * US_PER_SEC);
      const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
      const timeUs = live.current.timeRef.current;

      if (g.kind === 'move') {
        const origin = g.moving.get(g.clip.id)!;
        const earliest = Math.min(...[...g.moving.values()].map((item) => item.startUs));
        let delta = Math.max(-earliest, deltaUs);
        let snapped: number | undefined;
        if (g.single) {
          const span = snapSpan(g.points, origin.startUs + delta, origin.durationUs, reach());
          delta = span.startUs - origin.startUs;
          snapped = span.snappedUs;
        } else {
          const latest = Math.max(...[...g.moving.values()].map((item) => item.startUs + item.durationUs));
          const span = snapSpan(g.points, earliest + delta, latest - earliest, reach());
          delta = Math.max(-earliest, span.startUs - earliest);
          snapped = span.snappedUs;
        }
        g.deltaUs = delta;
        // Another track of the same kind under the pointer takes a single clip there.
        if (g.single && g.originRow) {
          const y =
            g.originRow.top +
            (g.clientY - g.startY) +
            ((scroll?.scrollTop ?? g.scrollTop) - g.scrollTop) +
            (g.originRow.bottom - g.originRow.top) / 2;
          const row = g.rows.find((item) => y >= item.top && y < item.bottom);
          if (row && !row.locked && row.kind === trackKindFor(g.clip)) {
            g.targetTrackId = row.trackId;
            g.dy = row.top - g.originRow.top;
          }
        }
        for (const [id, item] of g.moving)
          for (const element of item.elements) {
            element.style.setProperty('--drag-x', `${(delta / US_PER_SEC) * scale}px`);
            element.style.setProperty('--drag-y', `${id === g.clip.id ? g.dy : 0}px`);
          }
        if (g.single) makeWay(g, origin.startUs + delta);
        showGuide(snapped);
        showTag(formatTimecode(g.plan?.startUs ?? origin.startUs + delta, fps), origin.elements[0]);
        live.current.previewDrag({
          timeUs,
          placements:
            g.single && g.plan
              ? [
                  { itemId: g.clip.id, trackId: g.targetTrackId, startUs: g.plan.startUs },
                  ...g.plan.moves
                    .filter((move) => move.clipId !== g.clip.id)
                    .map((move) => ({ itemId: move.clipId, trackId: move.trackId, startUs: move.startUs })),
                ]
              : [...g.moving].map(([id, item]) => ({
                  itemId: id,
                  trackId: item.trackId,
                  startUs: item.startUs + delta,
                })),
        });
        return;
      }

      if (g.kind === 'trim') {
        const clip = g.clip;
        let delta = clamp(deltaUs, g.minDeltaUs, g.maxDeltaUs);
        const edgeUs = (g.edge === 'start' ? clip.startUs : clip.startUs + clip.durationUs) + delta;
        const snapped = nearestSnap(g.points, edgeUs, reach());
        if (snapped !== undefined) {
          const candidate = snapped - (g.edge === 'start' ? clip.startUs : clip.startUs + clip.durationUs);
          if (candidate >= g.minDeltaUs && candidate <= g.maxDeltaUs) delta = candidate;
        }
        delta = Math.round(delta / frame) * frame;
        delta = clamp(Math.round(delta), g.minDeltaUs, g.maxDeltaUs);
        g.deltaUs = delta;
        const place = (element: HTMLElement | null, startUs: number, durationUs: number) => {
          element?.style.setProperty('--s', String(startUs / US_PER_SEC));
          element?.style.setProperty('--d', String(durationUs / US_PER_SEC));
        };
        if (g.edge === 'start') {
          // A ripple keeps the clip's start and pulls what follows; a trim or roll moves the start.
          if (g.mode === 'ripple') place(g.element, clip.startUs, clip.durationUs - delta);
          else place(g.element, clip.startUs + delta, clip.durationUs - delta);
        } else place(g.element, clip.startUs, clip.durationUs + delta);
        if (g.mode === 'ripple') {
          const shift = g.edge === 'start' ? -delta : delta;
          for (const element of g.later) element.style.setProperty('--drag-x', `${(shift / US_PER_SEC) * scale}px`);
        }
        if (g.neighbour) {
          const other = g.neighbour.clip;
          if (g.edge === 'end') place(g.neighbour.element, other.startUs + delta, other.durationUs - delta);
          else place(g.neighbour.element, other.startUs, other.durationUs + delta);
        }
        showGuide(snapped !== undefined && Math.abs(snapped - edgeUs) < 1 ? snapped : undefined);
        const length = g.edge === 'start' ? clip.durationUs - delta : clip.durationUs + delta;
        showTag(
          g.mode === 'roll' ? signed(delta) : t('{sec} 秒', { sec: (length / US_PER_SEC).toFixed(2) }),
          g.element,
          g.edge === 'start' ? 'left' : 'right',
        );
        const sourceStartUs =
          g.edge === 'start' && media(clip)
            ? Math.max(0, (clip.sourceStartUs ?? 0) + delta * rateOf(clip))
            : (clip.sourceStartUs ?? 0);
        live.current.previewDrag({
          timeUs,
          clipId: clip.id,
          trackId: clip.trackId,
          startUs: g.edge === 'start' && g.mode !== 'ripple' ? clip.startUs + delta : clip.startUs,
          durationUs: length,
          sourceStartUs,
        });
        return;
      }

      if (g.kind === 'slip' || g.kind === 'slide') {
        const delta = Math.round(clamp(deltaUs, g.minDeltaUs, g.maxDeltaUs) / frame) * frame;
        g.deltaUs = clamp(delta, g.minDeltaUs, g.maxDeltaUs);
        if (g.kind === 'slip') {
          g.element.style.setProperty('--slip', `${(g.deltaUs / US_PER_SEC) * scale}px`);
          showTag(signed(-g.deltaUs * rateOf(g.clip)), g.element);
          live.current.previewDrag({
            timeUs,
            clipId: g.clip.id,
            trackId: g.clip.trackId,
            startUs: g.clip.startUs,
            durationUs: g.clip.durationUs,
            sourceStartUs: Math.max(0, (g.clip.sourceStartUs ?? 0) - g.deltaUs * rateOf(g.clip)),
          });
        } else {
          g.element.style.setProperty('--drag-x', `${(g.deltaUs / US_PER_SEC) * scale}px`);
          if (g.previous?.element)
            g.previous.element.style.setProperty('--d', String((g.previous.clip.durationUs + g.deltaUs) / US_PER_SEC));
          if (g.next?.element) {
            g.next.element.style.setProperty('--s', String((g.next.clip.startUs + g.deltaUs) / US_PER_SEC));
            g.next.element.style.setProperty('--d', String((g.next.clip.durationUs - g.deltaUs) / US_PER_SEC));
          }
          showTag(signed(g.deltaUs), g.element);
        }
        return;
      }

      if (g.kind === 'marquee') {
        const rows = rowsRef.current!.getBoundingClientRect();
        g.x = g.clientX - rows.left;
        g.y = g.clientY - rows.top;
        const box = marqueeRef.current;
        const left = Math.min(g.originX, g.x),
          top = Math.min(g.originY, g.y);
        if (box) {
          box.style.translate = `${left}px ${top}px`;
          box.style.width = `${Math.abs(g.x - g.originX)}px`;
          box.style.height = `${Math.abs(g.y - g.originY)}px`;
          box.dataset.on = '';
        }
        const lane = rulerRef.current!.getBoundingClientRect();
        const toTime = (x: number) => Math.max(0, ((x + rows.left - lane.left) / scale) * US_PER_SEC);
        const trackIds = g.rows
          .filter((row) => row.bottom > top && row.top < top + Math.abs(g.y - g.originY))
          .map((row) => row.trackId);
        live.current.onSelection(
          withLinked(
            live.current.view.project,
            marqueeSelection(
              live.current.view.project,
              { startUs: toTime(g.originX), endUs: toTime(g.x), trackIds },
              g.base,
            ),
          ),
        );
        return;
      }

      if (g.kind === 'marker') {
        let next = Math.max(0, g.marker.timeUs + deltaUs);
        const snapped = nearestSnap(g.points, next, reach());
        if (snapped !== undefined) next = snapped;
        next = snapToFrame(next, fps);
        g.deltaUs = next - g.marker.timeUs;
        g.element.style.setProperty('--at', String(next / US_PER_SEC));
        showGuide(snapped);
        return;
      }

      if (g.kind === 'range') {
        let next = Math.max(0, timeAt(g.clientX));
        const snapped = nearestSnap(g.points, next, reach());
        if (snapped !== undefined) next = snapped;
        g.timeUs = snapToFrame(next, fps);
        const { inUs, outUs } = live.current.inOut;
        live.current.onInOut(
          g.edge === 'in'
            ? { inUs: Math.min(g.timeUs, (outUs ?? Infinity) - frame), outUs }
            : { inUs, outUs: Math.max(g.timeUs, (inUs ?? 0) + frame) },
        );
        showGuide(snapped);
        return;
      }

      if (g.kind === 'transition') {
        // Both sides of a transition sit on the cut: an edge dragged out by x makes it 2x longer.
        const change = (g.side === 'right' ? 1 : -1) * deltaUs * 2;
        g.durationUs = snapToFrame(clamp(g.originalUs + change, frame * 2, g.maxUs), fps);
        g.element.style.setProperty('--td', String(g.durationUs / US_PER_SEC));
        showTag(t('{sec} 秒', { sec: (g.durationUs / US_PER_SEC).toFixed(2) }), g.element);
        return;
      }

      if (g.kind === 'reorder') {
        const rows = rowsRef.current!.getBoundingClientRect();
        const y = g.clientY - rows.top;
        let target = g.rows.findIndex((row) => y < (row.top + row.bottom) / 2);
        if (target < 0) target = g.rows.length;
        g.target = target;
        const line = insertRef.current;
        if (line) {
          const at = target < g.rows.length ? g.rows[target]!.top - 2 : (g.rows.at(-1)?.bottom ?? 0) + 1;
          line.style.translate = `0 ${at}px`;
          line.dataset.on = '';
        }
      }
    };

    /** A moved clip makes way for itself: the clips the plan moves slide to where a drop would leave them. */
    const makeWay = (g: MoveGesture, startUs: number) => {
      const plan = (g.plan = planClipMove(planningRef.current, g.clip.id, g.targetTrackId, startUs));
      const next = new Map<string, number>();
      for (const move of plan?.moves ?? []) if (!g.moving.has(move.clipId)) next.set(move.clipId, move.startUs);
      for (const [id, elements] of g.shifted) {
        if (next.has(id)) continue;
        for (const element of elements) element.style.removeProperty('--plan-s');
        g.shifted.delete(id);
      }
      for (const [id, at] of next) {
        let elements = g.shifted.get(id);
        if (!elements) {
          elements = elementsOf(id);
          g.shifted.set(id, elements);
        }
        for (const element of elements) element.style.setProperty('--plan-s', String(at / US_PER_SEC));
      }
      const slot = gridRef.current?.querySelector<HTMLElement>(
        `.vs-row[data-track="${CSS.escape(g.targetTrackId)}"] .vs-drop-slot`,
      );
      for (const other of gridRef.current?.querySelectorAll<HTMLElement>('.vs-drop-slot[data-on]') ?? [])
        if (other !== slot) delete other.dataset.on;
      if (!slot) return;
      if (!plan) {
        delete slot.dataset.on;
        return;
      }
      if (slot.dataset.on === undefined) delete slot.dataset.glide;
      else slot.dataset.glide = '';
      slot.style.setProperty('--s', String(plan.startUs / US_PER_SEC));
      slot.style.setProperty('--d', String(g.clip.durationUs / US_PER_SEC));
      slot.dataset.on = '';
    };

    const onPointerMove = (event: React.PointerEvent) => {
      const g = gesture.current;
      if (g && event.pointerId === g.pointerId) {
        g.clientX = event.clientX;
        g.clientY = event.clientY;
        if (!g.frame) g.frame = requestAnimationFrame(draw);
        return;
      }
      if (live.current.tool === 'blade' && !g) {
        const blade = bladeRef.current;
        const row = (event.target as HTMLElement).closest<HTMLElement>('.vs-row');
        const lane = rulerRef.current;
        if (!blade || !row || !lane || (event.target as HTMLElement).closest('.vs-track-head')) {
          if (blade) delete blade.dataset.on;
          return;
        }
        const rows = rowsRef.current!.getBoundingClientRect(),
          box = row.getBoundingClientRect();
        const at = bladeTime(event.clientX);
        blade.style.translate = `${(at / US_PER_SEC) * ppsRef.current}px ${box.top - rows.top}px`;
        blade.style.height = `${box.height}px`;
        blade.dataset.on = '';
        blade.dataset.time = formatTimecode(at, fps);
      }
    };

    const finish = (event: React.PointerEvent, commit: boolean) => {
      const g = gesture.current;
      if (!g || event.pointerId !== g.pointerId) return;
      if (g.frame) cancelAnimationFrame(g.frame);
      if (commit) {
        g.clientX = event.clientX;
        g.clientY = event.clientY;
        if (g.active) draw();
      }
      gesture.current = null;
      live.current.draggingRef.current = false;
      if (g.capture.hasPointerCapture(g.pointerId)) g.capture.releasePointerCapture(g.pointerId);
      showGuide(undefined);
      showTag(null);
      const grid = gridRef.current;
      const { applyEdit, view: currentView } = live.current;
      const projectNow = currentView.project;

      if (g.kind === 'move') {
        for (const { elements } of g.moving.values())
          for (const element of elements) {
            delete element.dataset.drag;
            element.style.removeProperty('--drag-x');
            element.style.removeProperty('--drag-y');
          }
        for (const elements of g.shifted.values())
          for (const element of elements) element.style.removeProperty('--plan-s');
        for (const slot of grid?.querySelectorAll<HTMLElement>('.vs-drop-slot[data-on]') ?? []) delete slot.dataset.on;
        if (grid) {
          delete grid.dataset.moving;
          grid.dataset.settling = '';
          window.clearTimeout(settleTimer.current);
          settleTimer.current = window.setTimeout(() => delete grid.dataset.settling, SETTLE_MS);
        }
        if (!g.active) {
          if (g.clickSelect) live.current.onSelection(g.clickSelect);
          return;
        }
        live.current.previewDrag(null);
        if (!commit) return;
        let operations: VideoEditOperation[] = [];
        const overrides = new Map<string, ClipOverride>();
        if (g.single && g.plan) {
          operations = g.plan.moves.map((move) => ({ op: 'move_clip' as const, ...move }));
          for (const move of g.plan.moves)
            if (move.trackId === clipOf(move.clipId)?.track.id) overrides.set(move.clipId, { startUs: move.startUs });
        } else if (!g.single && g.deltaUs) {
          const delta = g.deltaUs;
          operations = [...g.moving]
            .sort((a, b) => (delta > 0 ? b[1].startUs - a[1].startUs : a[1].startUs - b[1].startUs))
            .map(([clipId, item]) => ({
              op: 'move_clip' as const,
              clipId,
              trackId: item.trackId,
              startUs: item.startUs + delta,
            }));
          for (const [clipId, item] of g.moving) overrides.set(clipId, { startUs: item.startUs + delta });
        }
        // A side of a linked clip moved without its partner leaves the group first (a J or L cut).
        const unlink = [...g.moving.keys()].filter((id) =>
          (clipOf(id)?.clip.linkedClipIds ?? []).some((partner) => !g.moving.has(partner)),
        );
        if (operations.length)
          commitWith(
            [...unlink.map((clipId) => ({ op: 'unlink_clip' as const, clipId })), ...operations],
            overrides,
            t('移动片段'),
          );
        return;
      }

      if (g.kind === 'trim') {
        delete g.element.dataset.drag;
        for (const element of g.later) element.style.removeProperty('--drag-x');
        const restore = () => {
          g.element.style.setProperty('--s', String(g.clip.startUs / US_PER_SEC));
          g.element.style.setProperty('--d', String(g.clip.durationUs / US_PER_SEC));
          if (g.neighbour?.element) {
            g.neighbour.element.style.setProperty('--s', String(g.neighbour.clip.startUs / US_PER_SEC));
            g.neighbour.element.style.setProperty('--d', String(g.neighbour.clip.durationUs / US_PER_SEC));
          }
        };
        if (!g.active) return;
        live.current.previewDrag(null);
        if (!commit || !g.deltaUs) return restore();
        const clip = g.clip,
          delta = g.deltaUs;
        const overrides = new Map<string, ClipOverride>();
        let operation: VideoEditOperation;
        if (g.mode === 'roll') {
          operation = { op: 'roll_edit', clipId: clip.id, edge: g.edge, deltaUs: delta };
          overrides.set(
            clip.id,
            g.edge === 'start'
              ? { startUs: clip.startUs + delta, durationUs: clip.durationUs - delta }
              : { durationUs: clip.durationUs + delta },
          );
          if (g.neighbour) {
            const other = g.neighbour.clip;
            overrides.set(
              other.id,
              g.edge === 'end'
                ? { startUs: other.startUs + delta, durationUs: other.durationUs - delta }
                : { durationUs: other.durationUs + delta },
            );
          }
        } else if (g.edge === 'start') {
          const sourceStartUs = media(clip)
            ? Math.max(0, Math.round((clip.sourceStartUs ?? 0) + delta * rateOf(clip)))
            : clip.sourceStartUs;
          const startUs = g.mode === 'ripple' ? clip.startUs : clip.startUs + delta;
          operation = {
            op: 'trim_clip',
            clipId: clip.id,
            startUs,
            durationUs: clip.durationUs - delta,
            ...(sourceStartUs !== undefined ? { sourceStartUs } : {}),
            ...(g.mode === 'ripple' ? { ripple: true } : {}),
          };
          overrides.set(clip.id, {
            startUs,
            durationUs: clip.durationUs - delta,
            ...(sourceStartUs !== undefined ? { sourceStartUs } : {}),
          });
        } else {
          operation = {
            op: 'trim_clip',
            clipId: clip.id,
            durationUs: clip.durationUs + delta,
            ...(g.mode === 'ripple' ? { ripple: true } : {}),
          };
          overrides.set(clip.id, { durationUs: clip.durationUs + delta });
        }
        commitWith(
          [operation],
          overrides,
          g.mode === 'roll' ? t('卷动编辑') : g.mode === 'ripple' ? t('波纹修剪') : t('修剪片段'),
          restore,
        );
        return;
      }

      if (g.kind === 'slip' || g.kind === 'slide') {
        delete g.element.dataset.drag;
        g.element.style.removeProperty('--slip');
        g.element.style.removeProperty('--drag-x');
        const restore = () => {
          for (const item of [g.previous, g.next])
            if (item?.element) {
              item.element.style.setProperty('--s', String(item.clip.startUs / US_PER_SEC));
              item.element.style.setProperty('--d', String(item.clip.durationUs / US_PER_SEC));
            }
        };
        if (!g.active) return;
        live.current.previewDrag(null);
        if (!commit || !g.deltaUs) return restore();
        const overrides = new Map<string, ClipOverride>();
        if (g.kind === 'slip') {
          const deltaUs = Math.round(-g.deltaUs * rateOf(g.clip));
          overrides.set(g.clip.id, { sourceStartUs: Math.max(0, (g.clip.sourceStartUs ?? 0) + deltaUs) });
          commitWith([{ op: 'slip_clip', clipId: g.clip.id, deltaUs }], overrides, t('滑移片段'), restore);
        } else {
          overrides.set(g.clip.id, { startUs: g.clip.startUs + g.deltaUs });
          if (g.previous) overrides.set(g.previous.clip.id, { durationUs: g.previous.clip.durationUs + g.deltaUs });
          if (g.next)
            overrides.set(g.next.clip.id, {
              startUs: g.next.clip.startUs + g.deltaUs,
              durationUs: g.next.clip.durationUs - g.deltaUs,
            });
          commitWith([{ op: 'slide_clip', clipId: g.clip.id, deltaUs: g.deltaUs }], overrides, t('滑动片段'), restore);
        }
        return;
      }

      if (g.kind === 'marquee') {
        if (marqueeRef.current) delete marqueeRef.current.dataset.on;
        if (!g.active) {
          live.current.onSelection(g.base.size ? g.base : new Set());
          live.current.onMarker(undefined);
          live.current.onCut(undefined);
        }
        return;
      }

      if (g.kind === 'marker') {
        if (!g.active || !commit || !g.deltaUs) {
          g.element.style.setProperty('--at', String(g.marker.timeUs / US_PER_SEC));
          if (!g.active) live.current.seek(g.marker.timeUs);
          return;
        }
        void applyEdit(
          [{ op: 'update_marker', markerId: g.marker.id, timeUs: g.marker.timeUs + g.deltaUs }],
          t('移动标记'),
        );
        return;
      }

      if (g.kind === 'transition') {
        if (!g.active || !commit || g.durationUs === g.originalUs) {
          g.element.style.setProperty('--td', String(g.originalUs / US_PER_SEC));
          return;
        }
        const preset = g.cut.to.transitionIn?.preset;
        if (preset)
          void applyEdit(
            [
              {
                op: 'set_transition',
                fromClipId: g.cut.from.id,
                toClipId: g.cut.to.id,
                preset,
                durationUs: g.durationUs,
              },
            ],
            t('转场时长'),
          );
        return;
      }

      if (g.kind === 'reorder') {
        if (insertRef.current) delete insertRef.current.dataset.on;
        if (!g.active || !commit || g.target < 0) return;
        const from = g.rows.findIndex((row) => row.trackId === g.trackId);
        const display = g.target > from ? g.target - 1 : g.target;
        const index = reorderIndex(projectNow.tracks, g.trackId, display);
        if (index !== undefined) void applyEdit([{ op: 'update_track', trackId: g.trackId, index }], t('调整轨道顺序'));
      }
    };

    /** Sends a drag's edit, showing where it put the clips until the project has them there. */
    const commitWith = (
      operations: VideoEditOperation[],
      overrides: Map<string, ClipOverride>,
      label: string,
      restore?: () => void,
    ) => {
      setPending((current) => new Map([...current, ...overrides]));
      void live.current.applyEdit(operations, label).then((result) => {
        if (!result) restore?.();
        setPending((current) => {
          const next = new Map(current);
          for (const id of overrides.keys()) if (next.get(id) === overrides.get(id)) next.delete(id);
          return next;
        });
      });
    };

    useEffect(
      () => () => {
        window.clearTimeout(settleTimer.current);
        if (gesture.current?.frame) cancelAnimationFrame(gesture.current.frame);
        live.current.draggingRef.current = false;
      },
      [],
    );

    // ---------- Drops from the resources panel and the Finder ----------
    const laneDropAt = (event: React.DragEvent): (LaneDrop & { top: number; height: number }) | undefined => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('.vs-row');
      const track = row && live.current.view.project.tracks.find((item) => item.id === row.dataset.track);
      const raw = timeAt(event.clientX);
      const points = pointsExcept(new Set());
      const startUs = snapToFrame(nearestSnap(points, raw, reach()) ?? raw, fps);
      const base = rowsRef.current?.getBoundingClientRect().top ?? 0;
      if (!row || !track || track.locked) return { startUs, insert: event.altKey, top: -1, height: 0 };
      const box = row.getBoundingClientRect();
      return {
        trackId: track.id,
        trackKind: track.kind,
        startUs,
        insert: event.altKey,
        top: box.top - base,
        height: box.height,
      };
    };
    const nearestCut = (event: React.DragEvent): TrackCut | undefined => {
      const row = (event.target as HTMLElement).closest<HTMLElement>('.vs-row');
      const track = row && live.current.view.project.tracks.find((item) => item.id === row.dataset.track);
      if (!track || track.locked) return undefined;
      const at = timeAt(event.clientX);
      let best: TrackCut | undefined;
      for (const cut of trackCuts(track, fps))
        if (
          Math.abs(cut.atUs - at) <= (40 / ppsRef.current) * US_PER_SEC &&
          (!best || Math.abs(cut.atUs - at) < Math.abs(best.atUs - at))
        )
          best = cut;
      return best;
    };
    const onDragOver = (event: React.DragEvent) => {
      const payload = resourceDragOf(event);
      if (!payload && !carriesFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      if (!payload) {
        const at = laneDropAt(event);
        setDropHint(at ? { lane: { ...at, durationUs: 5 * US_PER_SEC } } : null);
        return;
      }
      const target = dropTarget(payload);
      if (target === 'clip') {
        const clipId = (event.target as HTMLElement).closest<HTMLElement>('[data-clip]')?.dataset.clip;
        setDropHint((current) => (current?.clipId === clipId ? current : clipId ? { clipId } : null));
      } else if (target === 'cut') {
        const cut = nearestCut(event);
        const key = cut ? `${cut.from.id}>${cut.to.id}` : undefined;
        setDropHint((current) => (current?.cut === key ? current : key ? { cut: key } : null));
      } else {
        const at = laneDropAt(event);
        const asset = payload.kind === 'asset' ? live.current.view.assets.get(payload.assetId) : undefined;
        const durationUs = asset?.durationUs || (payload.kind === 'text' ? 3 : 5) * US_PER_SEC;
        setDropHint(at ? { lane: { ...at, durationUs } } : null);
      }
    };
    const onDrop = (event: React.DragEvent) => {
      const payload = resourceDragOf(event);
      setDropHint(null);
      if (!payload) {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        const at = laneDropAt(event);
        if (at) live.current.onDropFiles([...event.dataTransfer.files], laneOnly(at));
        return;
      }
      event.preventDefault();
      const target = dropTarget(payload);
      if (target === 'clip') {
        const clipId = (event.target as HTMLElement).closest<HTMLElement>('[data-clip]')?.dataset.clip;
        if (clipId) live.current.onDropResource(payload, { clipId });
      } else if (target === 'cut') {
        const cut = nearestCut(event);
        if (cut) live.current.onDropResource(payload, { cut });
      } else {
        const at = laneDropAt(event);
        if (at) live.current.onDropResource(payload, laneOnly(at));
      }
    };
    const laneOnly = ({ top: _top, height: _height, ...at }: LaneDrop & { top: number; height: number }): LaneDrop =>
      at;

    // ---------- Render ----------
    const steps = rulerSteps(pps, fps);
    const majorTicks = ticksBetween(win.fromUs, Math.min(win.toUs, laneUs), steps.majorUs);
    const minorTicks =
      (steps.minorUs * pps) / US_PER_SEC >= 6
        ? ticksBetween(win.fromUs, Math.min(win.toUs, laneUs), steps.minorUs)
        : [];
    const laneWidth = (laneUs / US_PER_SEC) * pps;
    const rangeShown = inOut.inUs !== undefined || inOut.outUs !== undefined;
    const rangeIn = inOut.inUs ?? 0,
      rangeOut = inOut.outUs ?? project.durationUs;
    const selectedCutKey = props.selectedCut ? `${props.selectedCut.fromClipId}>${props.selectedCut.toClipId}` : '';
    const trackLabelHeights = useMemo(
      () => new Map(tracks.map((track) => [track.id, rowHeight(track, heights[track.id] ?? 'normal')])),
      [tracks, heights],
    );

    return (
      <div className="vs-timeline" data-tool={tool}>
        <div className="vs-tl-bar">
          {props.toolbar}
          <ZoomBar pps={pps} fps={fps} onZoom={zoomTo} onFit={handleFit} />
        </div>
        <div
          className="vs-tl-scroll"
          ref={scrollRef}
          onDragOver={onDragOver}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropHint(null);
          }}
          onDrop={onDrop}
        >
          <div
            className="vs-tl-grid"
            ref={gridRef}
            style={{ '--vs-pps': pps, width: `calc(var(--vs-head-w) + ${laneWidth}px)` } as CSSProperties}
          >
            <div className="vs-tl-ruler-row">
              <div className="vs-tl-corner">
                <span className="vs-tl-time" ref={props.timeLabelRef} />
              </div>
              <div
                className="vs-ruler"
                ref={rulerRef}
                style={{ width: laneWidth }}
                onPointerDown={pressRuler}
                onPointerMove={(event) => {
                  onPointerMove(event);
                  const hover = hoverRef.current;
                  if (!hover || gesture.current || (event.target as HTMLElement).closest('.vs-pin-dot,[data-marker]')) {
                    if (hover) delete hover.dataset.on;
                    return;
                  }
                  writeText(hover, formatTimecode(snapToFrame(timeAt(event.clientX), fps), fps));
                  hover.style.setProperty(
                    '--hx',
                    `${event.clientX - event.currentTarget.getBoundingClientRect().left}px`,
                  );
                  hover.dataset.on = '';
                }}
                onPointerLeave={() => {
                  if (hoverRef.current) delete hoverRef.current.dataset.on;
                }}
                onPointerUp={(event) => finish(event, true)}
                onPointerCancel={(event) => finish(event, false)}
                onDoubleClick={(event) => {
                  if ((event.target as HTMLElement).closest('[data-marker],.vs-pin-dot')) return;
                  void props.applyEdit(
                    [{ op: 'add_marker', timeUs: snapToFrame(timeAt(event.clientX), fps) }],
                    t('添加标记'),
                  );
                }}
              >
                {minorTicks.map((at) => (
                  <span
                    key={`m${at}`}
                    className="vs-tick is-minor"
                    style={{ '--at': at / US_PER_SEC } as CSSProperties}
                  />
                ))}
                {majorTicks.map((at) => (
                  <span key={at} className="vs-tick" style={{ '--at': at / US_PER_SEC } as CSSProperties}>
                    <span>{formatRulerLabel(at, steps.majorUs, fps)}</span>
                  </span>
                ))}
                {rangeShown && (
                  <span
                    className="vs-range"
                    style={
                      {
                        '--in': rangeIn / US_PER_SEC,
                        '--out': Math.max(rangeIn, rangeOut) / US_PER_SEC,
                      } as CSSProperties
                    }
                  >
                    <i data-range-edge="in" title={t('入点')} />
                    <i data-range-edge="out" title={t('出点')} />
                  </span>
                )}
                {markers.map((marker) => (
                  <span
                    key={marker.id}
                    className={`vs-marker${props.selectedMarkerId === marker.id ? ' is-selected' : ''}${marker.durationUs > 0 ? ' is-range' : ''}`}
                    data-marker={marker.id}
                    title={[marker.label, formatTimecode(marker.timeUs, fps), marker.note].filter(Boolean).join(' · ')}
                    style={
                      {
                        '--at': marker.timeUs / US_PER_SEC,
                        '--md': marker.durationUs / US_PER_SEC,
                        '--mc': marker.color || 'var(--vs-marker)',
                      } as CSSProperties
                    }
                  >
                    <i />
                    {marker.label && pps * 2 > 40 ? <b>{marker.label}</b> : null}
                  </span>
                ))}
                <span className="vs-ruler-hover" ref={hoverRef} aria-hidden="true" />
                <span className="vs-ruler-stem" ref={props.clockRef} aria-hidden="true" />
                <span className="vs-playhead-head" ref={props.clockRef} aria-hidden="true" />
                {pins.map((pin) => (
                  <button
                    key={pin.id}
                    type="button"
                    className={`vs-pin-dot is-ruler ${props.selectedPinId === pin.id ? 'is-active' : ''}`}
                    style={{ '--at': pin.sec } as CSSProperties}
                    title={`#${pin.n} · ${formatTimecode(pin.sec * US_PER_SEC, fps)}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onPin(pin.id, pin.sec);
                    }}
                  >
                    {pin.n}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="vs-tl-rows"
              ref={rowsRef}
              onPointerDown={pressRows}
              onPointerMove={onPointerMove}
              onPointerUp={(event) => finish(event, true)}
              onPointerCancel={(event) => finish(event, false)}
              onPointerLeave={() => {
                if (bladeRef.current) delete bladeRef.current.dataset.on;
              }}
              onContextMenu={(event) => {
                const clipId = (event.target as HTMLElement).closest<HTMLElement>('[data-clip]')?.dataset.clip;
                if (!clipId) return;
                event.preventDefault();
                if (!live.current.selection.has(clipId))
                  live.current.onSelection(clickSelection(live.current.view.project, new Set(), clipId));
                props.onContextMenu(clipId, event.clientX, event.clientY);
              }}
            >
              {tracks.map((track) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  view={view}
                  height={heights[track.id] ?? 'normal'}
                  rowPx={trackLabelHeights.get(track.id)!}
                  pps={pps}
                  win={win}
                  selection={selection}
                  primaryId={primaryId}
                  pending={pending}
                  selectedCutKey={selectedCutKey}
                  dropClipId={dropHint?.clipId}
                  dropCutKey={dropHint?.cut}
                  removable={!(track.role === 'storyline')}
                  actions={props.trackActions}
                  beginReorder={beginReorder}
                  busy={props.editBusy}
                  captionsBusy={props.captionsBusy}
                />
              ))}
              <div className="vs-lane-overlay" aria-hidden="true">
                {rangeShown && (
                  <span
                    className="vs-range-shade"
                    style={
                      {
                        '--in': rangeIn / US_PER_SEC,
                        '--out': Math.max(rangeIn, rangeOut) / US_PER_SEC,
                      } as CSSProperties
                    }
                  />
                )}
                <span className="vs-playhead-line" ref={props.clockRef} />
                <span className="vs-snap-guide" ref={guideRef} />
                <span className="vs-blade-line" ref={bladeRef} />
                {dropHint?.lane && dropHint.lane.top >= 0 && (
                  <span
                    className="vs-drop-ghost"
                    style={
                      {
                        '--s': dropHint.lane.startUs / US_PER_SEC,
                        '--d': dropHint.lane.durationUs / US_PER_SEC,
                        top: dropHint.lane.top,
                        height: dropHint.lane.height,
                      } as CSSProperties
                    }
                  />
                )}
              </div>
              <span className="vs-marquee" ref={marqueeRef} aria-hidden="true" />
              <span className="vs-insert-line" ref={insertRef} aria-hidden="true" />
              {tracks.length === 0 && <div className="vs-tl-empty">{t('把素材拖到这里开始剪辑')}</div>}
            </div>
            <span className="vs-drag-tag" ref={tagRef} aria-hidden="true" />
          </div>
        </div>
      </div>
    );

    function handleFit() {
      anchor.current = { timeUs: 0, offset: 0 };
      setPps(fitZoom(live.current.view.project.durationUs || 10 * US_PER_SEC, laneViewport().width, fps));
    }
  }),
);

/** One track: its header and its lane, with the clips and transitions in view. */
const TrackRow = memo(function TrackRow({
  track,
  view,
  height,
  rowPx,
  pps,
  win,
  selection,
  primaryId,
  pending,
  selectedCutKey,
  dropClipId,
  dropCutKey,
  removable,
  actions,
  beginReorder,
  busy,
  captionsBusy,
}: {
  track: VideoTrackSummary;
  view: StudioProjectView;
  height: TrackHeight;
  rowPx: number;
  pps: number;
  win: VisibleWindow;
  selection: ClipSelection;
  primaryId: string | undefined;
  pending: ReadonlyMap<string, ClipOverride>;
  selectedCutKey: string;
  dropClipId: string | undefined;
  dropCutKey: string | undefined;
  removable: boolean;
  actions: TrackActions;
  beginReorder: (event: React.PointerEvent, trackId: string) => void;
  busy: boolean;
  captionsBusy: boolean;
}) {
  const { t } = useI18n();
  const cuts = useMemo(() => trackCuts(track, view.fps), [track, view.fps]);
  const headerActions = useMemo(() => ({ ...actions, beginReorder }), [actions, beginReorder]);
  return (
    <div
      className={`vs-row${track.enabled ? '' : ' is-hidden'}${track.locked ? ' is-locked' : ''}${track.muted ? ' is-muted' : ''}`}
      data-track={track.id}
      data-kind={trackHue(track)}
      data-height={height}
      style={{ height: rowPx }}
    >
      <TrackHeader
        track={track}
        height={height}
        removable={removable}
        actions={headerActions}
        busy={busy}
        captionsBusy={captionsBusy}
      />
      <div className="vs-lane">
        <span className="vs-drop-slot" aria-hidden="true" />
        {track.clips.map((clip) => {
          const override = pending.get(clip.id);
          const startUs = override?.startUs ?? clip.startUs,
            durationUs = override?.durationUs ?? clip.durationUs;
          const selected = selection.has(clip.id);
          if (!selected && (startUs > win.toUs || startUs + durationUs < win.fromUs)) return null;
          return (
            <div
              key={clip.id}
              role="button"
              tabIndex={-1}
              aria-pressed={selected}
              data-clip={clip.id}
              data-kind={clip.layer ? (clip.layer.layer === 'adjustment' ? 'adjustment' : 'shape') : clip.kind}
              className={`vs-clip${selected ? ' is-selected' : ''}${clip.enabled ? '' : ' is-off'}${track.locked ? ' is-locked' : ''}`}
              style={{ '--s': startUs / US_PER_SEC, '--d': durationUs / US_PER_SEC } as CSSProperties}
            >
              <TimelineClip
                clip={clip}
                label={clipDisplayLabel(clip, view.assets, t)}
                asset={clip.assetId ? view.assets.get(clip.assetId) : undefined}
                projectId={view.project.id}
                pps={pps}
                rowHeight={rowPx}
                selected={selected}
                locked={track.locked}
                showKeyframes={clip.id === primaryId}
                window={win}
                override={override}
                dropTarget={dropClipId === clip.id}
              />
            </div>
          );
        })}
        {cuts.map((cut) => {
          const key = `${cut.from.id}>${cut.to.id}`;
          const transition = cut.to.transitionIn;
          if (!transition && dropCutKey !== key) return null;
          return (
            <span
              key={key}
              className={`vs-transition${selectedCutKey === key ? ' is-selected' : ''}${!transition ? ' is-drop' : ''}`}
              data-cut-from={cut.from.id}
              data-cut-to={cut.to.id}
              title={transition ? t('转场') : undefined}
              style={
                {
                  '--cut': cut.atUs / US_PER_SEC,
                  '--td': (transition?.durationUs ?? 500_000) / US_PER_SEC,
                } as CSSProperties
              }
            >
              <i data-tgrip="left" />
              <Glyph name="blend" size={12} />
              <i data-tgrip="right" />
            </span>
          );
        })}
      </div>
    </div>
  );
});

/** Zoom: −, a log-scale slider, +, and fit. */
function ZoomBar({
  pps,
  fps,
  onZoom,
  onFit,
}: {
  pps: number;
  fps: number;
  onZoom: (pps: number) => void;
  onFit: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="vs-zoom">
      <button
        type="button"
        className="vc-icon-btn is-sm"
        title={`${t('缩放到适合')} (⇧Z)`}
        aria-label={t('缩放到适合')}
        onClick={onFit}
      >
        <Glyph name="fit" size={15} />
      </button>
      <button
        type="button"
        className="vc-icon-btn is-sm"
        title={`${t('缩小')} (⌘−)`}
        aria-label={t('缩小')}
        onClick={() => onZoom(zoomStep(pps, -1, fps))}
      >
        <Icon name="minus" size={14} />
      </button>
      <VideoRange
        value={zoomToSlider(pps, fps)}
        min={0}
        max={1}
        step={0.001}
        aria-label={t('时间轴缩放')}
        onChange={(next) => onZoom(sliderToZoom(next, fps))}
      />
      <button
        type="button"
        className="vc-icon-btn is-sm"
        title={`${t('放大')} (⌘+)`}
        aria-label={t('放大')}
        onClick={() => onZoom(zoomStep(pps, 1, fps))}
      >
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}

/** Enabled while the playhead is over a clip it can split: follows the coarse clock, not the frame clock. */
export function useSplittable(coarseTime: CoarseTime, view: StudioProjectView, selection: ClipSelection): boolean {
  const timeUs = useSyncExternalStore(coarseTime.subscribe, coarseTime.get);
  const candidates = selection.size ? selection : undefined;
  return splitOperations(view.project, timeUs, candidates ?? 'all').length > 0;
}
