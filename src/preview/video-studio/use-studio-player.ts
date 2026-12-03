// The picture: the player frame (src/preview/video-player-frame.ts, aelion-video://player) and the studio's clock.
// The player reports its time about thirty times a second; between reports the clock runs on by itself once a
// frame and paints the time straight into the DOM (--vs-time and the timecode labels), so playing never re-renders
// the timeline. React gets a coarse copy a few times a second through a small store.
//
// The clock touches as little as it can. --vs-time goes only on the elements that follow it (clockRef): on the
// studio root it restyled all of a big project's thousands of elements every frame. Labels change their text node in
// place (writeText): a new text node makes the app's body:has(...) rules look over the whole page and lay it out.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { VideoProjectDetail } from '../../../shared/types/video-studio-types';
import type { VideoPlayerDragOverlay, VideoPlayerFrameEvent, VideoPlayerHostCommand } from '../video-player-frame';
import { formatTimecode, frameUs, snapToFrame } from './timecode';

const PLAYER_ORIGIN = 'aelion-video://player';
export const PLAYER_BASE_URL = `${PLAYER_ORIGIN}/index.html`;

type LoopRange = { startUs: number; endUs: number } | null;
type HostCommand = VideoPlayerHostCommand;

/** A value React components can follow without the clock re-rendering their parents. */
export interface CoarseTime {
  get(): number;
  subscribe(listener: () => void): () => void;
}

const SHUTTLE_RATES = [1, 2, 4, 8];

export function useStudioPlayer(options: {
  project: VideoProjectDetail | null;
  /** While true (a drag in the timeline) the playhead is not scrolled into view. */
  holdRef: React.RefObject<boolean>;
  onPlayerError: (message: string) => void;
}) {
  const { project, holdRef } = options;
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const followRef = useRef<() => void>(() => {});
  const labels = useRef(new Set<HTMLElement>());
  const clocks = useRef(new Set<HTMLElement>());
  const [playing, setPlaying] = useState(false);
  const [rate, setRateState] = useState(1);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playerReady, setPlayerReady] = useState(false);
  const [fallbackMode, setFallbackMode] = useState(false);
  const [fallbackImage, setFallbackImage] = useState('');
  const [iframeKey, setIframeKey] = useState(0);
  const [loop, setLoopState] = useState<LoopRange>(null);
  /** Whether the timeline's sound plays at the current speed (it is muted at 8× or when decoding falls behind). */
  const [sound, setSound] = useState(true);
  const loopRef = useRef<LoopRange>(null);
  loopRef.current = loop;
  const timeRef = useRef(0);
  const pendingCaptures = useRef(new Map<string, (dataUrl: string | undefined) => void>());
  const onErrorRef = useRef(options.onPlayerError);
  onErrorRef.current = options.onPlayerError;

  const durationUs = project?.durationUs || 0;
  const fps = project?.fps && project.fps > 0 ? project.fps : 30;
  const fpsRef = useRef(fps);
  fpsRef.current = fps;

  const clock = useRef({
    playing: false,
    baseUs: 0,
    baseAt: 0,
    heardAt: 0,
    soughtAt: 0,
    rate: 1,
    durationUs: 0,
    frame: 0,
    sync: 0,
  });
  clock.current.rate = rate;
  clock.current.durationUs = durationUs;

  // The coarse store.
  const coarse = useMemo(() => {
    let value = 0;
    const listeners = new Set<() => void>();
    return {
      store: {
        get: () => value,
        subscribe(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      } satisfies CoarseTime,
      set(next: number) {
        if (next === value) return;
        value = next;
        for (const listener of listeners) listener();
      },
    };
  }, []);

  const postToPlayer = useCallback((command: HostCommand) => {
    iframeRef.current?.contentWindow?.postMessage(command, PLAYER_ORIGIN);
  }, []);

  /** Writes a time to everything that shows it, without a render. */
  const paintTime = useCallback((timeUs: number) => {
    timeRef.current = timeUs;
    const code = formatTimecode(timeUs, fpsRef.current);
    const seconds = (timeUs / 1_000_000).toFixed(5);
    for (const element of clocks.current) element.style.setProperty('--vs-time', seconds);
    for (const label of labels.current) writeText(label, code);
    // The annotation layer reads the picture's time from here.
    const surface = surfaceRef.current;
    const sec = timeUs / 1_000_000;
    if (surface && !(clock.current.playing && Math.abs(sec - Number(surface.dataset.videoTime)) < 0.03))
      surface.dataset.videoTime = sec.toFixed(3);
  }, []);

  /** An element placed by the playhead's time (var(--vs-time) in its own style). */
  const clockRef = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    clocks.current.add(element);
    element.style.setProperty('--vs-time', (timeRef.current / 1_000_000).toFixed(5));
    return () => {
      clocks.current.delete(element);
    };
  }, []);

  /** A label element that shows the playhead's timecode. */
  const timeLabelRef = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    labels.current.add(element);
    writeText(element, formatTimecode(timeRef.current, fpsRef.current));
    return () => {
      labels.current.delete(element);
    };
  }, []);

  const syncTime = useCallback(() => {
    const c = clock.current;
    if (c.sync) return;
    c.sync = window.setTimeout(() => {
      c.sync = 0;
      coarse.set(Math.round(timeRef.current));
      if (c.playing && !holdRef.current) followRef.current();
    }, 110);
  }, [coarse, holdRef]);

  const predictUs = () => {
    const c = clock.current;
    // A player that has gone quiet is stalled: hold a quarter of a second after its last report.
    const at = Math.min(performance.now(), c.heardAt + 250);
    return Math.max(0, Math.min(c.durationUs || Number.MAX_SAFE_INTEGER, c.baseUs + (at - c.baseAt) * 1000 * c.rate));
  };

  const runClock = useCallback(() => {
    const c = clock.current;
    c.frame = 0;
    if (!c.playing) return;
    const now = predictUs();
    // The player loops by itself; between its reports the prediction wraps the same way.
    const range = loopRef.current;
    if (range && c.rate > 0 && now >= range.endUs) {
      c.baseUs = range.startUs;
      c.baseAt = performance.now();
      paintTime(range.startUs);
    } else if (range && c.rate < 0 && now <= range.startUs) {
      c.baseUs = range.endUs;
      c.baseAt = performance.now();
      paintTime(range.endUs);
    } else paintTime(now);
    syncTime();
    c.frame = requestAnimationFrame(runClock);
  }, [paintTime, syncTime]);

  const setClock = useCallback(
    (timeUs: number, isPlaying: boolean) => {
      const c = clock.current,
        now = performance.now();
      if (isPlaying && c.playing) {
        const predicted = predictUs(),
          error = timeUs - predicted;
        c.baseUs = Math.abs(error) > 120_000 ? timeUs : predicted + error * 0.15;
      } else c.baseUs = timeUs;
      c.baseAt = c.heardAt = now;
      c.playing = isPlaying;
      if (isPlaying) {
        if (!c.frame) c.frame = requestAnimationFrame(runClock);
        return;
      }
      if (c.frame) cancelAnimationFrame(c.frame);
      c.frame = 0;
      paintTime(timeUs);
      syncTime();
    },
    [paintTime, runClock, syncTime],
  );

  useEffect(
    () => () => {
      const c = clock.current;
      if (c.frame) cancelAnimationFrame(c.frame);
      if (c.sync) clearTimeout(c.sync);
      c.frame = c.sync = 0;
      c.playing = false;
    },
    [],
  );

  // A new project: everything about the old picture goes.
  useEffect(() => {
    setPlayerReady(false);
    setFallbackMode(false);
    setFallbackImage('');
  }, [project?.id]);

  // One static frame is rendered at a time; while one is, only the latest time asked for is kept.
  const fallbackFrames = useRef<{ busy: boolean; next: number | undefined }>({ busy: false, next: undefined });
  const projectId = project?.id;
  const fetchFallbackFrame = useCallback(
    async (timeUs: number) => {
      if (!projectId || !window.aelion?.videoProjectFrame) return;
      const pending = fallbackFrames.current;
      if (pending.busy) {
        pending.next = timeUs;
        return;
      }
      pending.busy = true;
      try {
        const result = await window.aelion.videoProjectFrame({
          projectId,
          timestampsUs: [Math.max(0, Math.round(timeUs))],
          maxWidth: 1280,
        });
        const frame = result.frames[0];
        if (frame?.dataUrl) setFallbackImage(frame.dataUrl);
      } catch {}
      pending.busy = false;
      if (pending.next !== undefined) {
        const next = pending.next;
        pending.next = undefined;
        void fetchFallbackFrame(next);
      }
    },
    [projectId],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow || event.origin !== PLAYER_ORIGIN) return;
      const data = event.data as VideoPlayerFrameEvent | null | undefined;
      if (!data || typeof data !== 'object' || data.source !== 'aelion-video-player') return;
      if (data.type === 'ready') {
        setPlayerReady(true);
        setFallbackMode(false);
      } else if (data.type === 'timeupdate' || data.type === 'statechange') {
        // A report already on its way when we sought still carries the time from before the seek.
        const c = clock.current,
          stale = performance.now() - c.soughtAt < 200;
        if (typeof data.rate === 'number' && data.rate !== 0 && data.rate !== c.rate) {
          c.rate = data.rate;
          setRateState(data.rate);
        }
        setClock(!stale ? data.timeUs : c.playing ? predictUs() : timeRef.current, data.playing);
        setPlaying(data.playing);
        if (data.type === 'statechange') setSound(data.sound);
      } else if (data.type === 'frameCaptured') {
        const resolve = pendingCaptures.current.get(data.requestId);
        if (resolve) {
          pendingCaptures.current.delete(data.requestId);
          resolve(data.dataUrl);
        }
      } else if (data.type === 'error') {
        postToPlayer({ source: 'aelion-video-host', type: 'pause' });
        setClock(timeRef.current, false);
        setPlaying(false);
        setFallbackMode(true);
        onErrorRef.current(data.message);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [setClock, postToPlayer]);

  // Static server frames take over when the live player does not come up.
  useEffect(() => {
    if (playerReady || fallbackMode || !project) return;
    const timer = setTimeout(() => setFallbackMode(true), 6000);
    return () => clearTimeout(timer);
  }, [playerReady, fallbackMode, project?.id, iframeKey]);

  useEffect(() => {
    if (fallbackMode && project) void fetchFallbackFrame(timeRef.current);
  }, [fallbackMode, project?.revision, fetchFallbackFrame]);

  const pause = useCallback(() => {
    setClock(timeRef.current, false);
    setPlaying(false);
    postToPlayer({ source: 'aelion-video-host', type: 'pause' });
  }, [postToPlayer, setClock]);

  const seek = useCallback(
    (timeUs: number) => {
      const clamped = Math.max(0, durationUs > 0 ? Math.min(Math.round(timeUs), durationUs - 1) : 0);
      const c = clock.current;
      c.baseUs = clamped;
      c.baseAt = c.heardAt = c.soughtAt = performance.now();
      paintTime(clamped);
      syncTime();
      if (fallbackMode) void fetchFallbackFrame(clamped);
      else postToPlayer({ source: 'aelion-video-host', type: 'seek', timeUs: clamped });
    },
    [durationUs, fallbackMode, fetchFallbackFrame, paintTime, postToPlayer, syncTime],
  );

  const applyRate = useCallback(
    (next: number) => {
      setRateState(next);
      clock.current.rate = next;
      postToPlayer({ source: 'aelion-video-host', type: 'setRate', rate: next });
    },
    [postToPlayer],
  );

  const play = useCallback(() => {
    if (fallbackMode) return;
    // At the end, play starts over; the player itself starts a loop from its in point.
    if (!loopRef.current && durationUs > 0 && timeRef.current >= durationUs - 50_000 && clock.current.rate > 0) seek(0);
    setPlaying(true);
    postToPlayer({ source: 'aelion-video-host', type: 'play' });
  }, [durationUs, fallbackMode, postToPlayer, seek]);

  const togglePlay = useCallback(() => {
    if (playing) pause();
    else {
      if (clock.current.rate !== 1 && Math.abs(clock.current.rate) > 1) applyRate(1);
      play();
    }
  }, [applyRate, pause, play, playing]);

  /** J and L: each press runs faster in that direction (1, 2, 4, 8×); the other direction starts again at 1×. */
  const shuttle = useCallback(
    (direction: 1 | -1) => {
      const current = clock.current.playing ? clock.current.rate : 0;
      const speed = Math.abs(current);
      const next =
        Math.sign(current) === direction
          ? direction * (SHUTTLE_RATES.find((value) => value > speed) ?? SHUTTLE_RATES.at(-1)!)
          : direction;
      if (fallbackMode) return;
      setRateState(next);
      clock.current.rate = next;
      setPlaying(true);
      postToPlayer({ source: 'aelion-video-host', type: 'setRate', rate: next, play: true });
    },
    [fallbackMode, postToPlayer],
  );

  const stop = useCallback(() => {
    pause();
    if (clock.current.rate !== 1) applyRate(1);
  }, [applyRate, pause]);

  const stepFrames = useCallback(
    (frames: number) => {
      pause();
      seek(snapToFrame(timeRef.current + frames * frameUs(fps), fps));
    },
    [fps, pause, seek],
  );

  const setLoop = useCallback(
    (range: LoopRange) => {
      setLoopState(range);
      loopRef.current = range;
      postToPlayer({ source: 'aelion-video-host', type: 'setLoop', loop: range });
    },
    [postToPlayer],
  );

  const captureFrame = useCallback(async (): Promise<string | undefined> => {
    if (!fallbackMode && playerReady && iframeRef.current?.contentWindow) {
      const requestId = crypto.randomUUID();
      const dataUrl = await new Promise<string | undefined>((resolve) => {
        const timer = setTimeout(() => {
          pendingCaptures.current.delete(requestId);
          resolve(undefined);
        }, 2500);
        pendingCaptures.current.set(requestId, (url) => {
          clearTimeout(timer);
          resolve(url);
        });
        postToPlayer({ source: 'aelion-video-host', type: 'captureFrame', requestId });
      });
      if (dataUrl) return dataUrl;
    }
    if (projectId && window.aelion?.videoProjectFrame) {
      try {
        const result = await window.aelion.videoProjectFrame({
          projectId,
          timestampsUs: [Math.max(0, Math.round(timeRef.current))],
          maxWidth: 1280,
        });
        return result.frames[0]?.dataUrl;
      } catch {
        return undefined;
      }
    }
    return fallbackImage || undefined;
  }, [fallbackMode, playerReady, postToPlayer, projectId, fallbackImage]);

  // Rate, volume and the loop follow the player when it (re)loads.
  useEffect(() => {
    if (!playerReady) return;
    postToPlayer({ source: 'aelion-video-host', type: 'setRate', rate: clock.current.rate });
    postToPlayer({ source: 'aelion-video-host', type: 'setLoop', loop: loopRef.current });
  }, [playerReady, postToPlayer]);
  useEffect(() => {
    if (playerReady) postToPlayer({ source: 'aelion-video-host', type: 'setVolume', volume, muted });
  }, [playerReady, volume, muted, postToPlayer]);

  /** Tells the player to load the project's new revision. */
  const loadRevision = useCallback(
    (next: VideoProjectDetail) =>
      postToPlayer({ source: 'aelion-video-host', type: 'load', projectId: next.id, revision: next.revision }),
    [postToPlayer],
  );

  const dragEmitAt = useRef(0);
  const previewDrag = useCallback(
    (overlay: VideoPlayerDragOverlay | null) => {
      const now = performance.now();
      if (overlay && now - dragEmitAt.current < 48) return;
      dragEmitAt.current = now;
      postToPlayer({ source: 'aelion-video-host', type: 'previewDrag', overlay });
    },
    [postToPlayer],
  );

  /** The frame has loaded: introduce the studio, so the player knows where to answer. */
  const greet = useCallback(() => postToPlayer({ source: 'aelion-video-host', type: 'hello' }), [postToPlayer]);

  const retryPlayer = useCallback(() => {
    setFallbackMode(false);
    setPlayerReady(false);
    setIframeKey((key) => key + 1);
  }, []);

  // Whatever shows the time is filled by the clock, also right after it renders.
  useEffect(() => {
    paintTime(timeRef.current);
  });

  return {
    iframeRef,
    surfaceRef,
    iframeKey,
    playing,
    rate,
    volume,
    muted,
    setVolume,
    setMuted,
    setRate: applyRate,
    playerReady,
    fallbackMode,
    fallbackImage,
    setFallbackMode,
    retryPlayer,
    greet,
    sound,
    timeRef,
    coarseTime: coarse.store,
    timeLabelRef,
    clockRef,
    followRef,
    seek,
    pause,
    play,
    stop,
    togglePlay,
    shuttle,
    stepFrames,
    loop,
    setLoop,
    captureFrame,
    loadRevision,
    previewDrag,
  };
}

export type StudioPlayer = ReturnType<typeof useStudioPlayer>;

/** Sets a label's text by changing its text node in place, without adding a node to the page. */
export function writeText(element: HTMLElement, text: string): void {
  const node = element.firstChild;
  if (node && node.nodeType === Node.TEXT_NODE && !node.nextSibling) {
    if (node.nodeValue !== text) node.nodeValue = text;
  } else if (element.textContent !== text) element.textContent = text;
}
