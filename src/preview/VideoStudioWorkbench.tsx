// The built-in Video Studio: a resources panel, the viewer, an inspector and a multi-track timeline, for editing a
// project by hand next to the Bot that may be editing it too. The pieces live in ./video-studio/; this file holds
// the studio's state, wires them together and turns key presses into edits.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type {
  VideoAssetInfo,
  VideoClipSummary,
  VideoEditOperation,
  VideoExportJob,
  VideoExportRequest,
  VideoProjectDetail,
  VideoTrackKind,
  VideoTrackSummary,
} from '../../shared/types/video-studio-types';
import { pinNumber } from '../../shared/preview/preview-annotations';
import { previewTextInput } from '../../shared/preview/preview-shortcuts';
import { videoTransitionSpec } from '../../shared/video/video-effects-catalog';
import { useI18n } from '../i18n';
import { Icon } from '../ui/Icon';
import { useSwitchMotion } from '../ui/motion';
import { Presence } from '../ui/Presence';
import { usePreviewRuntime } from './preview-runtime';
import { previewErrorText } from './preview-utils';
import { VideoToast } from './video-controls';
import { retainCssImages } from './video-studio/css-image';
import { useClaimEscape } from './video-studio/Dialog';
import {
  adjacentEditPoint,
  copyEntries,
  deleteOperations,
  duplicateOperations,
  editPoints,
  pasteOperations,
  shiftOperations,
  splitOperations,
  trackCuts,
  type ClipboardEntry,
  type TrackCut,
} from './video-studio/edit-ops';
import { ExportDialog } from './video-studio/ExportDialog';
import { Glyph } from './video-studio/glyphs';
import { addEffectOperation } from './video-studio/inspector/EffectsTab';
import { Inspector, inspectorKind, type InspectorTab } from './video-studio/inspector/Inspector';
import { studioCommand, TIMELINE_COMMANDS, type StudioCommand } from './video-studio/keyboard';
import { addLayerOperation, addTextOperation, TEXT_PRESETS, type StudioDragPayload } from './video-studio/presets';
import { ProjectSettingsDialog, ShortcutsDialog } from './video-studio/ProjectSettingsDialog';
import {
  applyResourceOperations,
  ResourcesPanel,
  type ResourceActions,
  type ResourceTab,
} from './video-studio/ResourcesPanel';
import {
  EMPTY_SELECTION,
  linkedClips,
  oneClipPerGroup,
  pruneSelection,
  type ClipSelection,
} from './video-studio/selection';
import { loadSizes, saveSizes, Splitter, type PanelSizes } from './video-studio/Splitter';
import { useProjectView } from './video-studio/studio-context';
import {
  Timeline,
  type InOut,
  type LaneDrop,
  type SelectedCut,
  type TimelineHandle,
  type TimelinePin,
  type TimelineTool,
} from './video-studio/Timeline';
import { TimelineToolbar } from './video-studio/TimelineToolbar';
import type { TrackActions, TrackHeight } from './video-studio/TrackHeader';
import { frameUs, snapToFrame } from './video-studio/timecode';
import { MiniScrubber, Transport } from './video-studio/Transport';
import { PLAYER_BASE_URL, useStudioPlayer } from './video-studio/use-studio-player';
import { useStudioProject, type NoticeTone } from './video-studio/use-studio-project';
import { ViewerOverlay } from './video-studio/ViewerOverlay';
import './video-studio.css';
import './video-studio/studio-timeline.css';
import './video-studio/studio-panels.css';

type StudioMode = 'preview' | 'timeline' | 'annotate';

/** ⌘C keeps clips here, so a copy can be pasted after switching to another project's studio and back. */
const clipboard: { entries: ClipboardEntry[] } = { entries: [] };

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Whether the project's export ducks the music under speech and normalizes loudness. */
function masteringOf(project: VideoProjectDetail) {
  if (project.mastering)
    return {
      ducking: Boolean(project.mastering.ducking?.programTrackIds.length),
      loudness: project.mastering.loudness !== undefined,
    };
  const sequences = (project.projectJson as { sequences?: Record<string, { extensions?: Record<string, unknown> }> })
    ?.sequences;
  const value = sequences ? Object.values(sequences)[0]?.extensions?.['aelion.audio.mastering'] : undefined;
  const mastering = (value && typeof value === 'object' ? value : {}) as { ducking?: unknown; targetLufs?: unknown };
  return {
    ducking: Array.isArray(mastering.ducking) && mastering.ducking.length > 0,
    loudness: typeof mastering.targetLufs === 'number',
  };
}

const HEIGHTS_KEY = 'aelion.videoStudio.trackHeights';
function loadHeights(projectId: string): Record<string, TrackHeight> {
  try {
    return (
      (JSON.parse(localStorage.getItem(HEIGHTS_KEY) ?? '{}') as Record<string, Record<string, TrackHeight>>)[
        projectId
      ] ?? {}
    );
  } catch {
    return {};
  }
}
function saveHeights(projectId: string, heights: Record<string, TrackHeight>) {
  try {
    const all = JSON.parse(localStorage.getItem(HEIGHTS_KEY) ?? '{}') as Record<string, Record<string, TrackHeight>>;
    all[projectId] = heights;
    localStorage.setItem(HEIGHTS_KEY, JSON.stringify(all));
  } catch {}
}

export function VideoStudioWorkbench({ projectId, name }: { projectId: string; name: string }) {
  const { t } = useI18n();
  const holdRef = useRef(false);
  const [notice, setNotice] = useState<{ text: string; tone: NoticeTone } | null>(null);
  const [statusError, setStatusError] = useState('');
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showNotice = useCallback((text: string, tone: NoticeTone, stay = false) => {
    setNotice({ text, tone });
    clearTimeout(noticeTimer.current);
    noticeTimer.current = stay ? undefined : setTimeout(() => setNotice(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  // Posters go into the styles as blob: URLs, kept while the studio is open.
  useEffect(retainCssImages, []);
  // The player lives with the loaded project; a new revision is handed to it through here.
  const loadRevisionRef = useRef<(project: VideoProjectDetail) => void>(() => {});
  const studio = useStudioProject(projectId, {
    onRevision: (next) => loadRevisionRef.current(next),
    onNotice: showNotice,
    onError: setStatusError,
    holdRef,
  });
  const { project } = studio;

  if (studio.loading)
    return (
      <div className="vs-state" role="status">
        <i className="vc-spinner" aria-hidden="true" />
        <strong>{t('正在准备视频工作室')}</strong>
      </div>
    );
  if (studio.loadError || !project)
    return (
      <div className="vs-state" role="alert">
        <span className="vs-state-icon" aria-hidden="true">
          <Icon name="film" size={24} />
        </span>
        <strong>{t('暂时无法打开视频项目')}</strong>
        <p>{studio.loadError || name}</p>
        <button type="button" className="vc-btn" onClick={() => void studio.reload()}>
          {t('重试')}
        </button>
      </div>
    );
  return (
    <StudioBody
      key={project.id}
      project={project}
      name={name}
      studio={studio}
      holdRef={holdRef}
      loadRevisionRef={loadRevisionRef}
      notices={{ notice, setNotice, statusError, setStatusError, showNotice }}
    />
  );
}

interface Notices {
  notice: { text: string; tone: NoticeTone } | null;
  setNotice: (notice: { text: string; tone: NoticeTone } | null) => void;
  statusError: string;
  setStatusError: (text: string) => void;
  showNotice: (text: string, tone: NoticeTone, stay?: boolean) => void;
}

/** The studio once its project is loaded. */
function StudioBody({
  project,
  name,
  studio,
  holdRef,
  loadRevisionRef,
  notices,
}: {
  project: VideoProjectDetail;
  name: string;
  studio: ReturnType<typeof useStudioProject>;
  holdRef: React.RefObject<boolean>;
  loadRevisionRef: React.RefObject<(project: VideoProjectDetail) => void>;
  notices: Notices;
}) {
  const { t } = useI18n();
  const runtime = usePreviewRuntime();
  const { applyEdit, editBusy } = studio;
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<TimelineHandle>(null);
  const player = useStudioPlayer({ project, holdRef, onPlayerError: notices.setStatusError });
  loadRevisionRef.current = player.loadRevision;

  const [mode, setMode] = useState<StudioMode>('timeline');
  const [selection, setSelection] = useState<ClipSelection>(EMPTY_SELECTION);
  const [markerId, setMarkerId] = useState<string | undefined>(undefined);
  const [cut, setCut] = useState<SelectedCut | undefined>(undefined);
  const [tool, setTool] = useState<TimelineTool>('select');
  const [snapping, setSnapping] = useState(() => localStorage.getItem('aelion.videoStudio.snapping') !== 'off');
  const [inOut, setInOut] = useState<InOut>({});
  const [loopOn, setLoopOn] = useState(false);
  const [inspectorTabs, setInspectorTabs] = useState<Record<string, InspectorTab>>({});
  const setInspectorTab = useCallback(
    (kind: string, tab: InspectorTab) => setInspectorTabs((current) => ({ ...current, [kind]: tab })),
    [],
  );
  const [resourceTab, setResourceTab] = useState<ResourceTab>('media');
  const [heights, setHeights] = useState<Record<string, TrackHeight>>(() => loadHeights(project.id));
  const [sizes, setSizes] = useState<PanelSizes>(loadSizes);
  const [exportOpen, setExportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [exportJob, setExportJob] = useState<VideoExportJob | null>(studio.runningExport);
  const [importing, setImporting] = useState(0);
  const [silenceBusy, setSilenceBusy] = useState(false);
  const [captionsBusy, setCaptionsBusy] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; clipId: string } | null>(null);
  const [guides, setGuides] = useState({ safe: false, grid: false });
  const [width, setWidth] = useState(1200);
  const [drawer, setDrawer] = useState(false);
  const select = useCallback((next: ClipSelection) => setSelection(next), []);
  const { showNotice, setStatusError } = notices;

  // An undo or a Bot's edit may take selected clips away.
  useEffect(() => setSelection((current) => pruneSelection(project, current)), [project]);
  useEffect(() => {
    if (studio.runningExport) setExportJob(studio.runningExport);
  }, [studio.runningExport]);

  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = width < 980;
  const compact = width < 640;

  // ---------- The preview panel: annotate mode, comment pins, the video controls it drives ----------
  useEffect(() => {
    if (runtime?.mode === 'annotate') {
      player.pause();
      setMode('annotate');
    } else if (mode === 'annotate') setMode('preview');
  }, [runtime?.mode]);
  const chooseMode = (next: StudioMode) => {
    setMode(next);
    if (next === 'annotate') {
      player.pause();
      runtime?.setMode('annotate');
    } else if (runtime?.mode === 'annotate') runtime.setMode('browse');
  };
  const pins = useMemo<TimelinePin[]>(
    () =>
      (runtime?.annotations || []).flatMap((mark, index) =>
        mark.timestampSec === undefined ? [] : [{ id: mark.id, n: pinNumber(mark, index), sec: mark.timestampSec }],
      ),
    [runtime?.annotations],
  );
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const openPin = useCallback(
    (id: string, sec: number) => {
      player.pause();
      player.seek(sec * 1_000_000);
      runtimeRef.current?.selectAnnotation?.(id);
    },
    [player.pause, player.seek],
  );
  useEffect(() => {
    const setVideo = runtime?.setVideo;
    if (!setVideo) return;
    setVideo({
      getCurrentTimeSec: () => player.timeRef.current / 1_000_000,
      seekTo: (sec) => player.seek(sec * 1_000_000),
      pause: player.pause,
      captureFrame: player.captureFrame,
    });
    return () => setVideo(undefined);
  }, [runtime?.setVideo, player.seek, player.pause, player.captureFrame]);
  useSwitchMotion(stageRef, mode, undefined, 'fade');

  // ---------- Export jobs ----------
  useEffect(() => {
    if (!exportJob || (exportJob.status !== 'queued' && exportJob.status !== 'running')) return;
    if (!window.aelion?.videoExportStatus) return;
    let active = true;
    const timer = setInterval(() => {
      void window.aelion
        .videoExportStatus(exportJob.id)
        .then((next) => {
          if (active && next) setExportJob(next);
        })
        .catch(() => {});
    }, 500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [exportJob?.id, exportJob?.status]);
  useEffect(() => {
    if (exportJob?.status !== 'cancelled') return;
    const timer = setTimeout(() => setExportJob(null), 2600);
    return () => clearTimeout(timer);
  }, [exportJob?.status]);
  const startExport = async (request: VideoExportRequest) => {
    const job = await window.aelion.videoProjectExport(request);
    setExportJob(job);
  };
  const cancelExport = async () => {
    if (!exportJob) return;
    try {
      await window.aelion.videoExportCancel(exportJob.id);
      setExportJob((previous) => (previous ? { ...previous, status: 'cancelled' } : null));
    } catch (error) {
      setStatusError(previewErrorText(error));
    }
  };

  // In the preview panel the header joins the panel's own row.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setHeaderSlot(rootRef.current?.closest('.fp-panel')?.querySelector<HTMLElement>('.fp-file-controls-slot') ?? null);
  }, []);

  const view = useProjectView(project);
  const { fps } = view;
  const timeline = mode === 'timeline';
  const state = { selection, cut, markerId, mode, exportOpen, settingsOpen };
  const live = useRef(state);
  live.current = state;
  const viewRef = useRef(view);
  viewRef.current = view;
  const canvas = { width: project.width || 1920, height: project.height || 1080 };
  const marker = markerId ? project.markers?.find((item) => item.id === markerId) : undefined;
  const now = () => Math.round(player.timeRef.current);

  // ---------- Edits the timeline, the keyboard and the panels share ----------
  const split = useCallback(
    (all: boolean) => {
      const { selection: current } = live.current;
      const operations = splitOperations(viewRef.current.project, now(), all || !current.size ? 'all' : current);
      if (operations.length) void applyEdit(operations, t('分割片段'));
    },
    [applyEdit],
  );
  const removeSelected = useCallback(
    (ripple: boolean) => {
      const { selection: current, cut: currentCut, markerId } = live.current;
      if (currentCut) {
        const to = viewRef.current.clips.get(currentCut.toClipId)?.clip;
        if (to?.transitionIn)
          void applyEdit(
            [{ op: 'set_transition', fromClipId: currentCut.fromClipId, toClipId: currentCut.toClipId, preset: null }],
            t('移除转场'),
          );
        setCut(undefined);
        return;
      }
      if (!current.size && markerId) {
        setMarkerId(undefined);
        void applyEdit([{ op: 'remove_marker', markerId }], t('删除标记'));
        return;
      }
      // Deleting a linked clip takes its partner too; a side picked alone (Option-click) is unlinked first.
      const unlink = [...current].filter((id) =>
        (viewRef.current.clips.get(id)?.clip.linkedClipIds ?? []).some((partner) => !current.has(partner)),
      );
      const operations = deleteOperations(viewRef.current.project, current, ripple);
      if (!operations.length) return;
      select(EMPTY_SELECTION);
      void applyEdit(
        [...unlink.map((clipId) => ({ op: 'unlink_clip' as const, clipId })), ...operations],
        ripple ? t('波纹删除') : t('删除片段'),
      );
    },
    [applyEdit, select],
  );
  const addMarker = useCallback(() => {
    const at = snapToFrame(now(), fps);
    void applyEdit([{ op: 'add_marker', timeUs: at }], t('添加标记')).then((result) => {
      const added = result?.project.markers?.find((item) => Math.abs(item.timeUs - at) < 1000);
      if (added) {
        setMarkerId(added.id);
        select(EMPTY_SELECTION);
      }
    });
  }, [applyEdit, fps]);

  const linkState: 'link' | 'unlink' | undefined = useMemo(() => {
    if (!selection.size) return undefined;
    const ids = [...selection];
    if (ids.some((id) => view.clips.get(id)?.clip.linkedClipIds?.length)) return 'unlink';
    return oneClipPerGroup(project, ids).length > 1 ? 'link' : undefined;
  }, [selection, view, project]);
  const toggleLink = useCallback(() => {
    const ids = [...live.current.selection];
    if (!ids.length) return;
    if (ids.some((id) => viewRef.current.clips.get(id)?.clip.linkedClipIds?.length))
      void applyEdit(
        ids.map((clipId) => ({ op: 'unlink_clip' as const, clipId })),
        t('取消链接'),
      );
    else void applyEdit([{ op: 'link_clips', clipIds: ids }], t('链接片段'));
  }, [applyEdit]);

  // ---------- Resources ----------
  const importPaths = async (paths: string[], at?: LaneDrop) => {
    if (!paths.length) return;
    setImporting((count) => count + paths.length);
    const added: VideoAssetInfo[] = [];
    for (const path of paths) {
      try {
        const result = await window.aelion.videoAssetImport({ projectId: project.id, source: { kind: 'host', path } });
        studio.adopt(result.project);
        added.push(result.asset);
      } catch (error) {
        setStatusError(previewErrorText(error));
      } finally {
        setImporting((count) => Math.max(0, count - 1));
      }
    }
    if (at && added.length) {
      let startUs = at.startUs;
      const operations: VideoEditOperation[] = [];
      for (const asset of added) {
        if (asset.kind === 'font') continue;
        operations.push(addAssetOperation(asset, startUs, at));
        startUs += asset.durationUs || 5_000_000;
      }
      if (operations.length) void applyEdit(operations, t('添加片段'));
    } else if (added.length) showNotice(t('已导入 {count} 个文件', { count: added.length }), 'ok');
  };
  const addAssetOperation = (asset: VideoAssetInfo, startUs: number, at?: Partial<LaneDrop>): VideoEditOperation => {
    const kind = asset.kind === 'audio' ? 'audio' : asset.kind === 'image' ? 'image' : 'video';
    const trackKind: VideoTrackKind = kind === 'audio' ? 'audio' : 'visual';
    const fits = at?.trackKind === trackKind;
    return {
      op: 'add_clip',
      assetId: asset.id,
      kind,
      startUs: Math.max(0, Math.round(startUs)),
      ...(fits && at?.trackId ? { trackId: at.trackId } : { trackKind }),
      ...(kind === 'image' ? { durationUs: 5_000_000 } : {}),
      mode: at?.insert ? 'insert' : 'overwrite',
    };
  };
  const importFiles = async (files: File[], at?: LaneDrop) => {
    if (!files.length) return;
    const paths = window.aelion?.localPathsForFiles?.(files) ?? [];
    if (!paths.length) {
      showNotice(t('请用“导入素材”按钮选择文件'), 'hint');
      return;
    }
    await importPaths(paths, at);
  };
  const importMedia = async () => {
    try {
      const paths = await window.aelion.videoPickMedia();
      await importPaths(paths);
    } catch (error) {
      setStatusError(previewErrorText(error));
    }
  };

  /** Clips an effect or animation from the panel goes to: the selected ones with a picture. */
  const visualSelection = () =>
    oneClipPerGroup(viewRef.current.project, live.current.selection).filter(
      (id) => viewRef.current.clips.get(id)?.clip.kind !== 'audio',
    );

  const cutForSelection = (): TrackCut | undefined => {
    const current = live.current.cut;
    const { project: projectNow, fps: rate } = viewRef.current;
    const cuts = projectNow.tracks.flatMap((track) => trackCuts(track, rate));
    if (current) return cuts.find((item) => item.from.id === current.fromClipId && item.to.id === current.toClipId);
    const ids = visualSelection();
    if (ids.length === 1) {
      // The cut into the selected clip, or else the one out of it; the one nearer the playhead when both exist.
      const into = cuts.find((item) => item.to.id === ids[0]),
        out = cuts.find((item) => item.from.id === ids[0]);
      if (into && out) return Math.abs(into.atUs - now()) <= Math.abs(out.atUs - now()) ? into : out;
      return into ?? out;
    }
    return undefined;
  };

  const placeAt = (payload: StudioDragPayload, at: LaneDrop) => {
    if (payload.kind === 'asset') {
      const asset = viewRef.current.assets.get(payload.assetId);
      if (asset) void applyEdit([addAssetOperation(asset, at.startUs, at)], t('添加片段'));
    } else if (payload.kind === 'text') {
      const preset = TEXT_PRESETS.find((item) => item.id === payload.presetId);
      if (!preset) return;
      const trackId = at.trackKind === (preset.role === 'caption' ? 'caption' : 'visual') ? at.trackId : undefined;
      void applyEdit([addTextOperation(preset, t(preset.sample), canvas, at.startUs, trackId)], t('添加文字'));
    } else if (payload.kind === 'layer') {
      const trackId = at.trackKind === 'visual' && at.trackId ? at.trackId : undefined;
      void applyEdit([addLayerOperation(payload.layer, canvas, at.startUs, trackId)], t('添加图层'));
    }
  };

  const applyResource = (payload: StudioDragPayload, target?: LaneDrop | { clipId: string } | { cut: TrackCut }) => {
    if (payload.kind === 'asset' || payload.kind === 'text' || payload.kind === 'layer') {
      placeAt(
        payload,
        target && 'startUs' in target ? target : { startUs: now(), insert: payload.kind === 'asset' && !target },
      );
      return;
    }
    if (payload.kind === 'transition') {
      const targetCut = target && 'cut' in target ? target.cut : cutForSelection();
      if (!targetCut) {
        showNotice(t('把转场拖到两个相邻片段之间，或先选中一个片段'), 'hint');
        return;
      }
      const spec = videoTransitionSpec(payload.preset);
      const durationUs = Math.min(
        spec?.defaultDurationUs ?? 500_000,
        targetCut.from.durationUs,
        targetCut.to.durationUs,
      );
      void applyEdit(
        [
          {
            op: 'set_transition',
            fromClipId: targetCut.from.id,
            toClipId: targetCut.to.id,
            preset: payload.preset,
            durationUs,
          },
        ],
        t('添加转场'),
      ).then((result) => {
        if (result) setCut({ fromClipId: targetCut.from.id, toClipId: targetCut.to.id });
      });
      return;
    }
    const ids =
      target && 'clipId' in target ? oneClipPerGroup(viewRef.current.project, [target.clipId]) : visualSelection();
    if (!ids.length) {
      showNotice(t('先在时间轴上选中片段，或把它拖到片段上'), 'hint');
      return;
    }
    const operations =
      payload.kind === 'effect'
        ? ids
            .filter((id) => viewRef.current.clips.get(id)?.clip.kind !== 'audio')
            .map((id) => addEffectOperation(id, payload.preset))
        : applyResourceOperations(payload, ids, viewRef.current);
    if (!operations.length) return;
    void applyEdit(operations, payload.kind === 'effect' ? t('添加效果') : t('添加动画')).then((result) => {
      if (!result || !(target && 'clipId' in target)) return;
      select(new Set(linkedClips(result.project, ids[0]!)));
      const dropped = viewRef.current.clips.get(ids[0]!)?.clip;
      if (dropped) setInspectorTab(inspectorKind(dropped), payload.kind === 'effect' ? 'effects' : 'animation');
    });
  };

  const resourceActions = useMemo<ResourceActions>(
    () => ({
      apply: (payload) => applyResourceRef.current(payload),
      importMedia: () => void importMediaRef.current(),
      importFiles: (files) => void importFilesRef.current(files),
      renameAsset: (asset, nameNext) =>
        void applyEdit([{ op: 'rename_asset', assetId: asset.id, name: nameNext }], t('重命名素材')),
      removeAsset: (asset) => void applyEdit([{ op: 'remove_asset', assetId: asset.id }], t('移除素材')),
      autoCaptions: () => autoCaptionsRef.current(),
    }),
    [applyEdit],
  );
  const applyResourceRef = useRef(applyResource);
  applyResourceRef.current = applyResource;
  const importMediaRef = useRef(importMedia);
  importMediaRef.current = importMedia;
  const importFilesRef = useRef(importFiles);
  importFilesRef.current = importFiles;

  // ---------- Sound tools ----------
  const removeSilence = async (clip: VideoClipSummary) => {
    if ((clip.kind !== 'video' && clip.kind !== 'audio') || !clip.assetId) {
      showNotice(t('只有视频和音频片段可以去静音'), 'hint');
      return;
    }
    const trackOf = (detail: VideoProjectDetail) =>
      detail.tracks.find((track) => track.clips.some((item) => item.id === clip.id));
    const length = (detail: VideoProjectDetail, trackId: string) =>
      detail.tracks.find((item) => item.id === trackId)?.clips.reduce((sum, item) => sum + item.durationUs, 0) ?? 0;
    const track = trackOf(project);
    if (!track) return;
    const before = length(project, track.id);
    setSilenceBusy(true);
    const result = await applyEdit([{ op: 'remove_silence', clipId: clip.id }], t('一键去静音'), { quiet: true });
    setSilenceBusy(false);
    if (!result) return;
    const removedSec = (before - length(result.project, track.id)) / 1_000_000;
    if (removedSec >= 0.05) showNotice(t('已去掉 {sec} 秒静音', { sec: removedSec.toFixed(1) }), 'ok');
    else showNotice(t('这个片段里没有可以去掉的静音'), 'hint');
  };
  const autoCaptions = async (target?: { clipId: string } | { trackId: string }) => {
    const { project: projectNow } = viewRef.current;
    let chosen = target;
    if (!chosen) {
      // The selected clip's sound, or else the first sound track with speech on it.
      const picked = oneClipPerGroup(projectNow, live.current.selection)
        .map((id) => viewRef.current.clips.get(id)?.clip)
        .find((clip) => clip && (clip.kind === 'audio' || clip.kind === 'video'));
      const sound =
        picked &&
        (picked.kind === 'audio'
          ? picked
          : linkedClips(projectNow, picked.id)
              .map((id) => viewRef.current.clips.get(id)?.clip)
              .find((clip) => clip?.kind === 'audio'));
      if (sound) chosen = { clipId: sound.id };
      else {
        const track =
          projectNow.tracks.find(
            (item) => item.kind === 'audio' && item.clips.length && !/bgm|music|背景|配乐/i.test(item.name),
          ) ?? projectNow.tracks.find((item) => item.kind === 'audio' && item.clips.length);
        if (track) chosen = { trackId: track.id };
      }
    }
    if (!chosen) {
      showNotice(t('没有可以识别的声音：先添加有人声的视频或音频'), 'hint');
      return;
    }
    setCaptionsBusy(true);
    try {
      const before = projectNow.tracks
        .filter((track) => track.kind === 'caption')
        .reduce((sum, track) => sum + track.clips.length, 0);
      const result = await applyEdit([{ op: 'auto_captions', ...chosen }], t('自动字幕'), {
        quiet: true,
        silentError: true,
      });
      if (!result) return;
      const after = result.project.tracks
        .filter((track) => track.kind === 'caption')
        .reduce((sum, track) => sum + track.clips.length, 0);
      showNotice(
        after > before ? t('已生成 {count} 条字幕', { count: after - before }) : t('没有识别到语音'),
        after > before ? 'ok' : 'hint',
      );
    } catch (error) {
      const text = previewErrorText(error);
      // Speech recognition that is not set up says so in its own words; point to where it is set up.
      setStatusError(/语音|speech|识别/i.test(text) ? `${text} ${t('可以在 设置 → 模型分配 中设置语音识别。')}` : text);
    } finally {
      setCaptionsBusy(false);
    }
  };
  const autoCaptionsRef = useRef(() => void autoCaptions());
  autoCaptionsRef.current = () => void autoCaptions();
  const autoCaptionsForTrack = useRef((trackId: string) => void autoCaptions({ trackId }));
  autoCaptionsForTrack.current = (trackId: string) => void autoCaptions({ trackId });

  // ---------- Tracks ----------
  const trackActions = useMemo<TrackActions>(
    () => ({
      update: (trackId, change) => void applyEdit([{ op: 'update_track', trackId, ...change }], t('轨道')),
      add: (kind, nextTo) => {
        const index = viewRef.current.project.tracks.findIndex((track) => track.id === nextTo.id);
        void applyEdit([{ op: 'add_track', kind, ...(index >= 0 ? { index: index + 1 } : {}) }], t('添加轨道'));
      },
      remove: (track: VideoTrackSummary) => {
        void applyEdit([{ op: 'remove_track', trackId: track.id }], t('删除轨道')).then((result) => {
          if (result && track.clips.length) showNotice(t('已删除轨道，可以撤销'), 'ok');
        });
      },
      height: (trackId, height) =>
        setHeights((current) => {
          const next = { ...current, [trackId]: height };
          saveHeights(viewRef.current.project.id, next);
          return next;
        }),
      beginReorder: () => {},
      autoCaptions: (track) => autoCaptionsForTrack.current(track.id),
    }),
    [applyEdit],
  );

  // ---------- In, out and the loop ----------
  const markIn = () => {
    const at = snapToFrame(now(), fps);
    setInOut({ inUs: at, outUs: inOut.outUs !== undefined && inOut.outUs > at ? inOut.outUs : undefined });
  };
  const markOut = () => {
    const at = snapToFrame(now(), fps);
    setInOut({ inUs: inOut.inUs !== undefined && inOut.inUs < at ? inOut.inUs : undefined, outUs: at });
  };
  const loopRange = (range: InOut, on: boolean) =>
    on ? { startUs: range.inUs ?? 0, endUs: range.outUs ?? project.durationUs } : null;
  useEffect(() => {
    player.setLoop(loopOn ? loopRange(inOut, true) : null);
  }, [loopOn, inOut.inUs, inOut.outUs, project.durationUs]);

  // ---------- Keyboard ----------
  const command = (name: StudioCommand) => {
    const { project: projectNow } = viewRef.current;
    const step = frameUs(fps);
    switch (name) {
      case 'play-toggle':
        return player.togglePlay();
      case 'shuttle-back':
        return player.shuttle(-1);
      case 'shuttle-forward':
        return player.shuttle(1);
      case 'shuttle-stop':
        return player.stop();
      case 'frame-back':
        return player.stepFrames(-1);
      case 'frame-forward':
        return player.stepFrames(1);
      case 'frame-back-10':
        return player.stepFrames(-10);
      case 'frame-forward-10':
        return player.stepFrames(10);
      case 'go-start':
        player.pause();
        return player.seek(0);
      case 'go-end':
        player.pause();
        return player.seek(Math.max(0, projectNow.durationUs - step));
      case 'prev-edit':
      case 'next-edit': {
        const at = adjacentEditPoint(editPoints(projectNow), now(), name === 'next-edit' ? 1 : -1, fps);
        if (at === undefined) return;
        player.pause();
        player.seek(Math.min(at, Math.max(0, projectNow.durationUs - step)));
        timelineRef.current?.reveal(at);
        return;
      }
      case 'nudge-back':
      case 'nudge-forward':
      case 'nudge-back-10':
      case 'nudge-forward-10': {
        const frames = (name.includes('back') ? -1 : 1) * (name.endsWith('10') ? 10 : 1);
        const operations = shiftOperations(projectNow, withPartners(live.current.selection), Math.round(frames * step));
        if (operations.length) void applyEdit(operations, t('微移片段'));
        return;
      }
      case 'tool-select':
      case 'tool-blade':
      case 'tool-trim':
        return setTool(name === 'tool-select' ? 'select' : name === 'tool-blade' ? 'blade' : 'trim');
      case 'split':
      case 'split-all':
        return split(name === 'split-all');
      case 'delete':
      case 'ripple-delete':
        return removeSelected(name === 'ripple-delete');
      case 'copy': {
        const entries = copyEntries(projectNow, live.current.selection);
        if (entries.length) {
          clipboard.entries = entries;
          showNotice(t('已复制 {count} 个片段', { count: entries.length }), 'ok');
        }
        return;
      }
      case 'paste': {
        const operations = pasteOperations(projectNow, clipboard.entries, now());
        if (operations.length) void applyEdit(operations, t('粘贴片段'));
        return;
      }
      case 'duplicate': {
        const operations = duplicateOperations(projectNow, live.current.selection);
        if (operations.length) void applyEdit(operations, t('创建副本'));
        return;
      }
      case 'select-all':
        return select(
          new Set(
            projectNow.tracks.filter((track) => !track.locked).flatMap((track) => track.clips.map((clip) => clip.id)),
          ),
        );
      case 'deselect':
        select(EMPTY_SELECTION);
        setMarkerId(undefined);
        return setCut(undefined);
      case 'undo':
        if (projectNow.canUndo) void applyEdit([{ op: 'undo' }]);
        return;
      case 'redo':
        if (projectNow.canRedo) void applyEdit([{ op: 'redo' }]);
        return;
      case 'snap-toggle':
        return toggleSnapping();
      case 'marker-add':
        return addMarker();
      case 'mark-in':
        return markIn();
      case 'mark-out':
        return markOut();
      case 'clear-in-out':
        return setInOut({});
      case 'go-in':
        if (inOut.inUs !== undefined) player.seek(inOut.inUs);
        return;
      case 'go-out':
        if (inOut.outUs !== undefined) player.seek(inOut.outUs);
        return;
      case 'play-range': {
        player.pause();
        player.setLoop(loopRange(inOut, true));
        player.seek(inOut.inUs ?? 0);
        player.play();
        if (!loopOn) setLoopOn(true);
        return;
      }
      case 'loop-toggle':
        return setLoopOn((on) => !on);
      case 'zoom-in':
        return timelineRef.current?.zoom(1);
      case 'zoom-out':
        return timelineRef.current?.zoom(-1);
      case 'zoom-fit':
        return timelineRef.current?.zoomFit();
      case 'enable-toggle': {
        const ids = [...live.current.selection];
        if (!ids.length) return;
        const enabled = !ids.every((id) => viewRef.current.clips.get(id)?.clip.enabled);
        void applyEdit(
          ids.map((clipId) => ({ op: 'set_clip_style' as const, clipId, style: {}, enabled })),
          enabled ? t('启用片段') : t('停用片段'),
        );
        return;
      }
      case 'export':
        return setExportOpen(true);
      case 'help':
        return setHelpOpen((open) => !open);
    }
  };
  /** The selection with the clips linked to it, for moves sent clip by clip. */
  const withPartners = (ids: ClipSelection) =>
    new Set([...ids].flatMap((id) => linkedClips(viewRef.current.project, id)));
  const toggleSnapping = () =>
    setSnapping((on) => {
      localStorage.setItem('aelion.videoStudio.snapping', on ? 'off' : 'on');
      showNotice(on ? t('吸附已关闭') : t('吸附已打开'), 'hint');
      return !on;
    });
  const commandRef = useRef(command);
  commandRef.current = command;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const root = rootRef.current;
      if (!root) return;
      const panel = root.closest('.fp-panel');
      const active = document.activeElement as HTMLElement | null;
      if (panel && active && !panel.contains(active) && active !== document.body) return;
      if (previewTextInput(event)) return;
      const name = studioCommand(event, isMac);
      if (!name) return;
      const { mode: currentMode, exportOpen, settingsOpen } = live.current;
      if (exportOpen || settingsOpen) return;
      if (currentMode !== 'timeline' && TIMELINE_COMMANDS.has(name)) return;
      if (currentMode === 'annotate' && name !== 'play-toggle' && !name.startsWith('frame')) return;
      // Space on a focused button presses that button.
      if (name === 'play-toggle' && active?.closest('button,[role="button"],a,summary,[role="slider"]')) return;
      event.preventDefault();
      commandRef.current(name);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // The context menu closes on Escape before the preview shell sees it.
  useClaimEscape(menu ? () => setMenu(null) : undefined);
  useClaimEscape(drawer && narrow ? () => setDrawer(false) : undefined);

  // ---------- Layout ----------
  const commitSize = (side: keyof PanelSizes) => (value: number) =>
    setSizes((current) => {
      const next = { ...current, [side]: value };
      saveSizes(next);
      return next;
    });
  const mastering = masteringOf(project);
  const audioTracks = project.tracks.filter((track) => track.kind === 'audio');
  const musicTrack =
    audioTracks.find((track) => track.id === 'audio-bgm') ??
    audioTracks.find((track) => /bgm|music|背景|配乐/i.test(track.name)) ??
    audioTracks.at(-1);
  const voiceTracks = audioTracks.filter((track) => track !== musicTrack);
  const duckable = Boolean(musicTrack?.clips.length && voiceTracks.some((track) => track.clips.length));
  const exporting = exportJob?.status === 'queued' || exportJob?.status === 'running';
  const primaryClipId = oneClipPerGroup(project, selection)[0];
  const samplePoster = useMemo(() => {
    const clip = primaryClipId ? view.clips.get(primaryClipId)?.clip : undefined;
    const asset = clip?.assetId ? view.assets.get(clip.assetId) : undefined;
    return (
      asset?.posterDataUrl ?? project.assets.find((item) => item.posterDataUrl && item.kind !== 'audio')?.posterDataUrl
    );
  }, [primaryClipId, view, project.assets]);
  const overlayClipId = (() => {
    if (!primaryClipId) return undefined;
    const clip = view.clips.get(primaryClipId)?.clip;
    return clip && clip.kind !== 'audio' ? clip.id : undefined;
  })();
  const showResources = timeline && (!narrow || drawer);

  const head = (
    <div className="vs-head">
      <span className="vs-head-meta">
        {project.aspect === 'custom' ? '' : `${project.aspect} · `}
        {project.width}×{project.height} · {Number(fps.toFixed(3))}fps
      </span>
      <div className="fp-mode" role="radiogroup" aria-label={t('视频工作区模式')}>
        {(
          [
            { id: 'preview', label: t('预览') },
            { id: 'timeline', label: t('剪辑') },
            { id: 'annotate', label: t('批注') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={mode === item.id}
            onClick={() => chooseMode(item.id)}
          >
            {item.label}
            {item.id === 'annotate' && (runtime?.annotations?.length ?? 0) > 0 && (
              <span
                className="fp-mode-count"
                aria-label={t('{count} 条', { count: runtime?.annotations?.length ?? 0 })}
              >
                {runtime?.annotations?.length ?? 0}
              </span>
            )}
          </button>
        ))}
      </div>
      <div className="vs-top-actions">
        <button
          type="button"
          className="vc-icon-btn is-sm"
          disabled={!project.canUndo || editBusy}
          title={`${t('撤销')} (⌘Z)`}
          aria-label={t('撤销')}
          onClick={() => void applyEdit([{ op: 'undo' }])}
        >
          <Icon name="undo" size={16} />
        </button>
        <button
          type="button"
          className="vc-icon-btn is-sm"
          disabled={!project.canRedo || editBusy}
          title={`${t('重做')} (⇧⌘Z)`}
          aria-label={t('重做')}
          onClick={() => void applyEdit([{ op: 'redo' }])}
        >
          <Icon name="redo" size={16} />
        </button>
        <span className="vs-head-divider" aria-hidden="true" />
        <button
          type="button"
          className="vc-icon-btn is-sm vs-head-extra"
          title={`${t('快捷键')} (?)`}
          aria-label={t('快捷键')}
          onClick={() => setHelpOpen(true)}
        >
          <Glyph name="keyboard" size={16} />
        </button>
        <button
          type="button"
          className="vc-icon-btn is-sm vs-head-extra"
          title={t('项目设置')}
          aria-label={t('项目设置')}
          onClick={() => setSettingsOpen(true)}
        >
          <Glyph name="gear" size={16} />
        </button>
        <button
          type="button"
          className="vc-btn is-ink is-sm vs-export-btn"
          aria-haspopup="dialog"
          aria-label={t('导出')}
          title={`${t('导出')} (⌘E)`}
          onClick={() => setExportOpen(true)}
        >
          <Icon name="download" size={15} />
          <span className="vs-export-label">{t('导出')}</span>
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="vs-root"
      ref={rootRef}
      data-mode={mode}
      data-narrow={narrow || undefined}
      data-compact={compact || undefined}
      style={
        {
          '--vs-duration': Math.max(project.durationUs / 1_000_000, 0.001),
          '--vs-left': `${sizes.left}px`,
          '--vs-right': `${sizes.right}px`,
          '--vs-bottom': `${sizes.bottom}px`,
        } as CSSProperties
      }
    >
      {headerSlot ? (
        createPortal(head, headerSlot)
      ) : (
        <header className="vs-topbar">
          <strong className="vs-title" title={project.title}>
            {project.title || name}
          </strong>
          {head}
        </header>
      )}

      <div className="vs-workspace">
        {showResources && (
          <>
            <ResourcesPanel
              view={view}
              tab={resourceTab}
              onTab={setResourceTab}
              actions={resourceActions}
              importing={importing}
              busy={editBusy}
              captionsBusy={captionsBusy}
              samplePoster={samplePoster}
            />
            {!narrow && <Splitter side="left" rootRef={rootRef} value={sizes.left} onCommit={commitSize('left')} />}
          </>
        )}
        {narrow && drawer && timeline && (
          <button type="button" className="vs-drawer-scrim" aria-label={t('关闭')} onClick={() => setDrawer(false)} />
        )}

        <div className="vs-viewer-col">
          <div className="vs-stage" ref={stageRef}>
            <div className="vs-stage-frame">
              <div
                className="vs-canvas-surface"
                ref={player.surfaceRef}
                style={
                  {
                    '--vs-aspect': canvas.width / canvas.height,
                    '--vs-bg': project.backgroundColor ?? '#000',
                  } as CSSProperties
                }
              >
                {player.fallbackMode ? (
                  <div className="vs-fallback-stage">
                    {player.fallbackImage || project.posterDataUrl ? (
                      <img src={player.fallbackImage || project.posterDataUrl} alt={project.title} draggable={false} />
                    ) : (
                      <div className="vs-fallback-empty">
                        <Icon name="film" size={28} />
                        <span>{t('静态画面预览')}</span>
                      </div>
                    )}
                    <button
                      type="button"
                      className="vc-btn is-sm vc-glass vs-fallback-retry"
                      onClick={player.retryPlayer}
                    >
                      {t('重试实时画布')}
                    </button>
                  </div>
                ) : (
                  <iframe
                    key={player.iframeKey}
                    ref={player.iframeRef}
                    className={`vs-player-iframe ${runtime?.mode === 'annotate' ? 'is-inert' : ''}`}
                    src={`${PLAYER_BASE_URL}?projectId=${encodeURIComponent(project.id)}`}
                    title={project.title || name}
                    onLoad={player.greet}
                    onError={() => player.setFallbackMode(true)}
                  />
                )}
                {timeline && (
                  <ViewerOverlay
                    view={view}
                    selectedClipId={overlayClipId}
                    coarseTime={player.coarseTime}
                    timeRef={player.timeRef}
                    playing={player.playing}
                    applyEdit={applyEdit}
                    guides={guides}
                    previewDrag={player.previewDrag}
                    onSelect={(clipId, modifiers) => {
                      setMarkerId(undefined);
                      setCut(undefined);
                      if (!clipId) {
                        if (!modifiers.extend && !modifiers.toggle) select(EMPTY_SELECTION);
                        return;
                      }
                      const ids = modifiers.single ? [clipId] : linkedClips(project, clipId);
                      select(modifiers.extend || modifiers.toggle ? new Set([...selection, ...ids]) : new Set(ids));
                    }}
                  />
                )}
              </div>
            </div>
            {timeline && !compact && (
              <div className="vs-viewer-tools">
                <button
                  type="button"
                  className="vc-icon-btn is-sm vc-glass"
                  aria-pressed={guides.safe}
                  title={t('安全框')}
                  aria-label={t('安全框')}
                  onClick={() => setGuides((current) => ({ ...current, safe: !current.safe }))}
                >
                  <Glyph name="safe" size={14} />
                </button>
                <button
                  type="button"
                  className="vc-icon-btn is-sm vc-glass"
                  aria-pressed={guides.grid}
                  title={t('三分网格')}
                  aria-label={t('三分网格')}
                  onClick={() => setGuides((current) => ({ ...current, grid: !current.grid }))}
                >
                  <Glyph name="grid" size={14} />
                </button>
              </div>
            )}
            <div className="vs-toasts">
              <Presence>
                {exportJob && (
                  <VideoToast
                    tone={exporting ? 'info' : exportJob.status === 'failed' ? 'error' : 'ok'}
                    {...(exporting
                      ? {
                          progress: Math.max(0.04, exportJob.progress),
                          action: { label: t('取消导出'), onClick: () => void cancelExport() },
                        }
                      : {
                          detail:
                            exportJob.error ||
                            [exportJob.negotiatedCodec, exportJob.outputPath].filter(Boolean).join(' · ') ||
                            undefined,
                          onClose: () => setExportJob(null),
                        })}
                  >
                    {exportJob.status === 'completed'
                      ? t('{format} 导出完成', { format: exportJob.format.toUpperCase() })
                      : exportJob.status === 'failed'
                        ? t('导出失败')
                        : exportJob.status === 'cancelled'
                          ? t('已取消导出')
                          : t('正在导出 {format}… {pct}%', {
                              format: exportJob.format.toUpperCase(),
                              pct: Math.round(exportJob.progress * 100),
                            })}
                  </VideoToast>
                )}
              </Presence>
              <Presence>
                {notices.statusError && (
                  <VideoToast tone="error" onClose={() => setStatusError('')}>
                    {notices.statusError}
                  </VideoToast>
                )}
              </Presence>
              <Presence>
                {notices.notice && (
                  <VideoToast tone={notices.notice.tone} onClose={() => notices.setNotice(null)}>
                    {notices.notice.text}
                  </VideoToast>
                )}
              </Presence>
            </div>
          </div>
          <Transport
            player={player}
            fps={fps}
            durationUs={project.durationUs}
            inOut={inOut}
            onMarkIn={markIn}
            onMarkOut={markOut}
            onClearInOut={() => setInOut({})}
            loopOn={loopOn}
            onLoop={() => setLoopOn((on) => !on)}
            compact={compact || !timeline}
          />
          {!timeline && project.durationUs > 0 && (
            <MiniScrubber
              durationUs={project.durationUs}
              player={player}
              pins={pins}
              selectedPinId={runtime?.selectedAnnotationId}
              onPin={openPin}
            />
          )}
        </div>

        {timeline && (
          <>
            {!compact && <Splitter side="right" rootRef={rootRef} value={sizes.right} onCommit={commitSize('right')} />}
            <aside
              className={`vs-inspector${selection.size || markerId || cut ? '' : ' is-empty'}`}
              aria-label={t('属性')}
            >
              <Inspector
                view={view}
                selection={selection}
                onSelection={select}
                marker={marker}
                onMarker={setMarkerId}
                cut={cut}
                onCut={setCut}
                tab={inspectorTabs}
                onTab={setInspectorTab}
                applyEdit={applyEdit}
                busy={editBusy}
                coarseTime={player.coarseTime}
                seek={(timeUs) => {
                  player.pause();
                  player.seek(timeUs);
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                onRemoveSilence={(clip) => void removeSilence(clip)}
                silenceBusy={silenceBusy}
                onAutoCaptions={(target) => void autoCaptions(target)}
                captionsBusy={captionsBusy}
              />
            </aside>
          </>
        )}
      </div>

      {timeline && (
        <>
          <Splitter side="bottom" rootRef={rootRef} value={sizes.bottom} onCommit={commitSize('bottom')} />
          <section className="vs-timeline-panel" aria-label={t('多轨时间轴')}>
            <Timeline
              ref={timelineRef}
              view={view}
              selection={selection}
              onSelection={(next) => {
                select(next);
                if (next.size) {
                  setMarkerId(undefined);
                  setCut(undefined);
                }
              }}
              tool={tool}
              snapping={snapping}
              inOut={inOut}
              onInOut={setInOut}
              selectedMarkerId={markerId}
              onMarker={setMarkerId}
              selectedCut={cut}
              onCut={setCut}
              pins={pins}
              selectedPinId={runtime?.selectedAnnotationId}
              onPin={openPin}
              heights={heights}
              trackActions={trackActions}
              timeRef={player.timeRef}
              timeLabelRef={player.timeLabelRef}
              clockRef={player.clockRef}
              draggingRef={holdRef}
              followRef={player.followRef}
              seek={player.seek}
              applyEdit={applyEdit}
              editBusy={editBusy}
              captionsBusy={captionsBusy}
              previewDrag={player.previewDrag}
              onDropResource={applyResource}
              onDropFiles={(files, at) => void importFiles(files, at)}
              onContextMenu={(clipId, x, y) => setMenu({ clipId, x, y })}
              toolbar={
                <TimelineToolbar
                  view={view}
                  selection={selection}
                  tool={tool}
                  snapping={snapping}
                  busy={editBusy}
                  coarseTime={player.coarseTime}
                  linkState={linkState}
                  showResourcesButton={narrow}
                  actions={{
                    tool: setTool,
                    split: () => split(false),
                    remove: removeSelected,
                    snapping: toggleSnapping,
                    marker: addMarker,
                    link: toggleLink,
                    resources: () => setDrawer((open) => !open),
                  }}
                />
              }
            />
          </section>
        </>
      )}

      {menu && (
        <ClipMenu
          {...menu}
          onClose={() => setMenu(null)}
          onCommand={(name) => {
            setMenu(null);
            command(name);
          }}
          linkState={linkState}
          onLink={toggleLink}
          onFreeze={() => {
            const clip = view.clips.get(menu!.clipId)?.clip;
            setMenu(null);
            if (clip?.kind === 'video')
              void applyEdit([{ op: 'freeze_frame', clipId: clip.id, atUs: now(), durationUs: 2_000_000 }], t('定格'));
          }}
          onCaptions={() => {
            setMenu(null);
            void autoCaptions();
          }}
          canPaste={clipboard.entries.length > 0}
          clip={view.clips.get(menu.clipId)?.clip}
        />
      )}

      <Presence>
        {exportOpen && (
          <ExportDialog
            project={project}
            inOut={inOut}
            playheadUs={now()}
            busy={editBusy}
            audio={{
              ducking: mastering.ducking,
              loudness: mastering.loudness,
              duckable,
              onDucking: (on) => {
                if (on && !musicTrack) return;
                void applyEdit(
                  [
                    on
                      ? {
                          op: 'auto_duck',
                          programTrackIds: [musicTrack!.id],
                          sidechainTrackIds: voiceTracks.map((track) => track.id),
                          reductionDb: -10,
                        }
                      : { op: 'auto_duck', remove: true },
                  ],
                  t('有人声时压低背景音乐'),
                );
              },
              onLoudness: (on) =>
                void applyEdit(
                  [on ? { op: 'normalize_loudness', targetLufs: -14 } : { op: 'normalize_loudness', remove: true }],
                  t('统一响度'),
                ),
            }}
            onClose={() => setExportOpen(false)}
            onStart={startExport}
          />
        )}
      </Presence>
      <Presence>
        {settingsOpen && (
          <ProjectSettingsDialog
            project={project}
            busy={editBusy}
            onClose={() => setSettingsOpen(false)}
            onApply={async (operation) => Boolean(await applyEdit([operation], t('项目设置')))}
          />
        )}
      </Presence>
      <Presence>{helpOpen && <ShortcutsDialog onClose={() => setHelpOpen(false)} />}</Presence>
    </div>
  );
}

/** Right-click on a clip. */
function ClipMenu({
  x,
  y,
  clip,
  onClose,
  onCommand,
  linkState,
  onLink,
  onFreeze,
  onCaptions,
  canPaste,
}: {
  x: number;
  y: number;
  clipId: string;
  clip: VideoClipSummary | undefined;
  onClose: () => void;
  onCommand: (name: StudioCommand) => void;
  linkState: 'link' | 'unlink' | undefined;
  onLink: () => void;
  onFreeze: () => void;
  onCaptions: () => void;
  canPaste: boolean;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    setPlace({
      left: Math.min(x, window.innerWidth - box.width - 8),
      top: Math.min(y, window.innerHeight - box.height - 8),
    });
  }, [x, y]);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  const item = (label: string, keys: string, action: () => void, disabled = false) => (
    <button type="button" role="menuitem" disabled={disabled} onClick={action}>
      <span>{label}</span>
      {keys && <kbd>{keys}</kbd>}
    </button>
  );
  return createPortal(
    <div className="vs-menu vs-context-menu" role="menu" ref={ref} style={{ left: place.left, top: place.top }}>
      {item(t('在播放头分割'), 'S', () => onCommand('split'))}
      {item(t('复制'), '⌘C', () => onCommand('copy'))}
      {item(t('粘贴到播放头'), '⌘V', () => onCommand('paste'), !canPaste)}
      {item(t('创建副本'), '⌘D', () => onCommand('duplicate'))}
      <hr />
      {item(clip?.enabled === false ? t('启用片段') : t('停用片段'), '⇧E', () => onCommand('enable-toggle'))}
      {linkState &&
        item(linkState === 'unlink' ? t('取消链接') : t('链接片段'), '', () => {
          onClose();
          onLink();
        })}
      {clip?.kind === 'video' && item(t('在播放头定格'), '', onFreeze)}
      {(clip?.kind === 'video' || clip?.kind === 'audio') && item(t('自动字幕'), '', onCaptions)}
      <hr />
      {item(t('删除'), '⌫', () => onCommand('delete'))}
      <button type="button" role="menuitem" className="is-danger" onClick={() => onCommand('ripple-delete')}>
        <span>{t('波纹删除')}</span>
        <kbd>⇧⌫</kbd>
      </button>
    </div>,
    document.body,
  );
}
