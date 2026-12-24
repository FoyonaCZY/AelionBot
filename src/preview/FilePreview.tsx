import { CanvasExportStatus, type CanvasExportState } from './CanvasExportStatus';
import { PreviewMoreMenu, type PreviewMenuItem } from './PreviewMoreMenu';
import { PreviewTabs } from './PreviewTabs';
import { closeTab, openTab, turnTab, type PreviewTabs as Tabs } from './preview-tabs';
import { FindBar } from './FindBar';
import { SelectionBar, useTextPick } from './SelectionBar';
import { usePreviewWatch } from './use-preview-watch';
import { previewOpenTarget, type PreviewOpenAction } from '../../shared/preview/preview-open';
import { previewHistoryShortcut, previewTextInput } from '../../shared/preview/preview-shortcuts';
import { FileAnnotationLayer, type FilePins } from './FileAnnotationLayer';
import {
  PreviewRuntimeContext,
  type PreviewFind,
  type PreviewFound,
  type PreviewPick,
  type VideoPreviewControls,
  type WebPreviewControls,
} from './preview-runtime';
import type { VideoProjectDetail } from '../../shared/types/video-studio-types';
import type { AnnotationTool, PreviewAnnotation, PreviewMode } from '../../shared/types/preview-editor-types';
import { PreviewPicker } from './PreviewPicker';
import { PREVIEW_DEVICE_PRESETS, previewDevicePreset } from '../../shared/preview/preview-devices';
import { CanvasExportMenu } from './CanvasExportMenu';
import { canvasDesignSource, type CanvasExportFormat } from '../../shared/preview/canvas-export';
import type { PreviewChatInput } from './PreviewWorkbench';
import { usePreviewWorkbench } from './PreviewWorkbench';
import { PreviewContent } from './PreviewContent';
import { PreviewFeedback } from './PreviewFeedback';
import type { AttachmentScope } from '../../shared/types/attachment-types';
import { draftChanged, editedPreview, usePreviewEdits } from './use-preview-edits';
import { WorkspaceFileTree } from '../files/WorkspaceFileTree';
import { workspacePreviewItem } from './workspace-preview';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PreviewItem, RegisterPreviewGuard } from './FilePreviewContext';
import { FileKindIcon } from '../files/FileAppearance';
import { previewErrorText, previewKind } from './preview-utils';
import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import { UnsavedDialog } from './UnsavedDialog';
import { PinBubble, useWebPinBubble, type PinBubbleActions } from './PinBubble';
import { useSwitchMotion } from '../ui/motion';
import { Presence } from '../ui/Presence';
import { nextPinNumber, PIN, pinNumber } from '../../shared/preview/preview-annotations';
import { usePageState } from '../ui/page-state';
import './preview-shell.css';
import './file-preview.css';
import './preview-workbench.css';

const SourceEditor = lazy(() => import('./SourceEditor'));
/** The page as it looked when its comments were sent, by item, kept for this app session to compare against. */
const sentSnapshots = new Map<string, { image: string; pins: string[] }>();
/** A workspace file can be edited wherever it was opened from. */
const editable = (item: PreviewItem): PreviewItem =>
  item.editor || !item.workspace
    ? item
    : {
        ...item,
        editor: workspacePreviewItem(item.workspace.botId, {
          name: item.name,
          path: item.workspace.path,
          size: item.size,
        }).editor,
      };
const shortcut = (key: string) => (/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+') + key;

export function FilePreview({
  items: opened,
  index,
  onTabs,
  initialExpanded = false,
  expandSeq,
  feedbackScope,
  onClose,
  registerGuard,
  onSessionChange,
  initialAnnotations,
}: {
  initialAnnotations?: Record<string, PreviewAnnotation[]>;
  items: PreviewItem[];
  index: number;
  /** Opens, closes or switches tabs; the panel stays as it is. */
  onTabs: (tabs: Tabs) => void;
  feedbackScope?: AttachmentScope;
  initialExpanded?: boolean;
  /** Rises when a Bot asks for the open panel to fill the window. */
  expandSeq?: number;
  /** `forget` once the last tab is closed: there is nothing to come back to. */
  onClose: (forget?: boolean) => void;
  registerGuard?: RegisterPreviewGuard;
  onSessionChange?: (value: {
    annotationCache?: Record<string, PreviewAnnotation[]>;
    expanded: boolean;
    held: string[];
  }) => void;
}) {
  const { t, language } = useI18n(),
    l = (cn: string, en: string) => (language === 'en' ? en : t(cn)),
    workbench = usePreviewWorkbench();
  const items = useMemo(() => opened.map(editable), [opened]),
    item = items[index],
    itemRef = useRef(item),
    [directoryOpen, setDirectoryOpen] = useState(false);
  itemRef.current = item;
  const [expanded, setExpanded] = useState(initialExpanded),
    [wide, setWide] = useState(() => matchMedia('(min-width:1000px)').matches),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [retry, setRetry] = useState(0),
    // Rises when the file changed on disk; the tab whose unsaved changes stand in the way of showing that.
    [refresh, setRefresh] = useState(0),
    [stale, setStale] = useState<string>(),
    [contentSeq, setContentSeq] = useState(0);
  useEffect(() => {
    if (expandSeq) setExpanded(true);
  }, [expandSeq]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const content = useRef<HTMLDivElement>(null);
  useSwitchMotion(content, item.id, ':scope > :not(.fp-gallery,.fp-foot)', 'fade');
  const [exportState, setExportState] = useState<CanvasExportState>(),
    exportInFlight = useRef(false);
  const [chatWidth, setChatWidth] = useState(() => {
    try {
      return Math.max(260, Math.min(420, Number(localStorage.getItem('aelion-preview-chat-width')) || 340));
    } catch {
      return 340;
    }
  });
  const [deviceId, setDeviceId] = useState(() => {
    try {
      return localStorage.getItem('aelion-preview-device') || 'pixel';
    } catch {
      return 'pixel';
    }
  });
  const devicePreset = previewDevicePreset(deviceId);
  const chooseDevice = (id: string) => {
    setDeviceId(id);
    try {
      localStorage.setItem('aelion-preview-device', id);
    } catch {}
  };
  const [mode, setMode] = useState<PreviewMode>('browse'),
    [tool, setTool] = useState<AnnotationTool>('rect'),
    // With the tab it belongs to: for a moment after a switch the last page's controls are still here.
    [webOf, setWebOf] = useState<{ id: string; controls: WebPreviewControls }>(),
    [video, setVideo] = useState<VideoPreviewControls>(),
    webItems = useRef(new Set<string>()),
    [fileAnnotations, setFileAnnotations] = useState<PreviewAnnotation[]>([]),
    [domPending, setDomPending] = useState<(() => void) | undefined>(undefined),
    [domGuardError, setDomGuardError] = useState(''),
    [domSaving, setDomSaving] = useState(false);
  const annotationCache = useRef(initialAnnotations || {}),
    web = webOf?.id === item.id ? webOf.controls : undefined,
    setWeb = useCallback(
      (controls: WebPreviewControls | undefined) => setWebOf(controls && { id: itemRef.current.id, controls }),
      [],
    );
  const webRef = useRef(web);
  webRef.current = web;
  const videoRef = useRef(video);
  videoRef.current = video;
  const filePins = useRef<FilePins | undefined>(undefined),
    feedbackSubmit = useRef<((input: PreviewChatInput) => Promise<unknown>) | undefined>(undefined);
  const registerFileAnnotations = useCallback((pins: FilePins) => {
    filePins.current = pins;
    return () => {
      if (filePins.current === pins) filePins.current = undefined;
    };
  }, []);
  const registerFeedbackSend = useCallback((fn: (input: PreviewChatInput) => Promise<unknown>) => {
    feedbackSubmit.current = fn;
    return () => {
      if (feedbackSubmit.current === fn) feedbackSubmit.current = undefined;
    };
  }, []);
  const edits = usePreviewEdits(Boolean(web?.state.dirty));
  const request = (proceed: () => void, ids?: string[]) => {
    if (webRef.current?.busy || domSaving) {
      setNotice(t('正在保存，请稍候'));
      return;
    }
    if (webRef.current?.state.dirty) {
      setDomGuardError('');
      setDomPending(() => () => edits.request(proceed, ids));
    } else edits.request(proceed, ids);
  };
  const annotations = web ? (mode === 'edit' ? [] : web.state.annotations) : fileAnnotations;
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string>(),
    // The pin whose comment bubble is open, and whether finishing it sends it at once.
    [bubble, setBubble] = useState<string>(),
    [direct, setDirect] = useState<string>();
  const bubbleRef = useRef(bubble);
  bubbleRef.current = bubble;
  const seenAnnotations = useRef(new Set<string>());
  const setAnnotations = async (value: PreviewAnnotation[]) => {
    if (webRef.current) await webRef.current.command({ type: 'annotations', annotations: value });
    else filePins.current?.update(value);
  };
  const selectAnnotation = (id: string) => {
    setSelectedAnnotationId(id);
    setBubble(id);
    const mark = annotationsRef.current.find((entry) => entry.id === id);
    if (mark?.timestampSec !== undefined && videoRef.current) {
      videoRef.current.pause();
      videoRef.current.seekTo(mark.timestampSec);
    }
    if (webRef.current)
      void webRef.current
        .command({ type: 'reveal', id })
        .then(() => webRef.current?.command({ type: 'annotation-select', id }))
        .catch((error) => setNotice(error.message));
  };
  const selectRef = useRef(selectAnnotation);
  selectRef.current = selectAnnotation;
  useEffect(() => {
    const selected = web?.state.selectedAnnotationId;
    if (selected) setSelectedAnnotationId(selected);
  }, [web?.state.selectedAnnotationId]);
  // A pin clicked or made in the page opens its bubble.
  const pinSeq = useRef(web?.state.pinSeq || 0);
  useEffect(() => {
    const seq = web?.state.pinSeq || 0;
    if (seq > pinSeq.current && web?.state.selectedAnnotationId) setBubble(web.state.selectedAnnotationId);
    pinSeq.current = seq;
  }, [web?.state.pinSeq]);
  useEffect(() => {
    const added = annotations.filter((mark) => !seenAnnotations.current.has(mark.id));
    seenAnnotations.current = new Set(annotations.map((mark) => mark.id));
    // A new pin stays where it is, with its bubble open to say what should change there.
    if (added.length && mode === 'annotate') {
      const mark = added.at(-1)!;
      setSelectedAnnotationId(mark.id);
      setBubble(mark.id);
    } else if (selectedAnnotationId && !annotations.some((mark) => mark.id === selectedAnnotationId))
      setSelectedAnnotationId(annotations.at(-1)?.id);
    if (bubble && !annotations.some((mark) => mark.id === bubble) && !(web && mode === 'edit')) setBubble(undefined);
  }, [annotations, mode, tool]);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const pinActions: PinBubbleActions = {
    // Saving the same text twice (the bubble saves on 好了 and again as it closes) leaves the pins as they are.
    commit: (id, value) => {
      const mark = annotationsRef.current.find((item) => item.id === id),
        text = value.trim() ? value : '';
      if (!mark || (mark.text || '') === text) return;
      // A sent pin with new words goes out again with the next message.
      const next = annotationsRef.current.map((item) =>
        item.id === id
          ? { ...item, text: text || undefined, ...(text && item.status ? { status: undefined } : {}) }
          : item,
      );
      void setAnnotations(next).catch((error) => setNotice(previewErrorText(error)));
    },
    close: () => {
      setBubble(undefined);
      setDirect(undefined);
    },
    submit: (id, value) => {
      pinActions.commit(id, value);
      pinActions.close();
      void feedbackSubmit.current?.({ text: value, pins: [id] }).catch((error) => setNotice(previewErrorText(error)));
    },
    remove: (id) => {
      setBubble(undefined);
      void setAnnotations(annotationsRef.current.filter((mark) => mark.id !== id)).catch((error) =>
        setNotice(previewErrorText(error)),
      );
    },
    ...(web
      ? {
          tune: (id: string) => {
            setBubble(undefined);
            pendingTune.current = id;
            setMode('edit');
          },
        }
      : {}),
  };
  const pendingTune = useRef<string | undefined>(undefined);
  useEffect(() => {
    const id = pendingTune.current;
    if (!id || web?.state.mode !== 'edit') return;
    pendingTune.current = undefined;
    void web.command({ type: 'select-pin', id }).catch((error) => setNotice(error.message));
  }, [web?.state.mode]);
  useEffect(
    () =>
      workbench?.registerAnnotations({
        remove: (id) => void setAnnotations(annotationsRef.current.filter((mark) => mark.id !== id)),
        select: (id) => selectRef.current(id),
        status: (updates) => {
          let changed = false;
          const next = annotationsRef.current.map((mark) => {
            const update = updates[mark.id];
            // Only pins that went out take the reply's word; one being written again stays as it is.
            if (!update || !mark.status || (mark.status === update.status && mark.reply === update.reply)) return mark;
            changed = true;
            return { ...mark, status: update.status, ...(update.reply ? { reply: update.reply } : {}) };
          });
          if (changed) void setAnnotations(next).catch(() => {});
        },
      }),
    [workbench?.registerAnnotations, web],
  );
  const captureAnnotations = async () => {
    const view = webRef.current;
    if (!view) return { annotations: annotationsRef.current };
    const result = await view.command({ type: 'feedback-state' });
    return { annotations: result.state.annotations, view: result.state.viewport };
  };
  useEffect(() => {
    setMode('browse');
    setFileAnnotations([]);
    setSelectedAnnotationId(undefined);
    setBubble(undefined);
    setDirect(undefined);
    setCellPick(undefined);
    setStale(undefined);
    seenAnnotations.current = new Set();
  }, [item.id]);
  // ---------- Ctrl+F ----------
  const finder = useRef<PreviewFind | undefined>(undefined),
    [findSeq, setFindSeq] = useState(0),
    [findOpen, setFindOpen] = useState(false),
    [findTarget, setFindTarget] = useState(0),
    [found, setFound] = useState<PreviewFound>();
  const registerFind = useCallback((find: PreviewFind) => {
    finder.current = find;
    setFindTarget((n) => n + 1);
    return () => {
      if (finder.current === find) {
        finder.current = undefined;
        setFound(undefined);
      }
    };
  }, []);
  const openFind = useCallback(() => {
    if (!finder.current) return;
    setFindOpen(true);
    setFindSeq((n) => n + 1);
  }, []);
  useEffect(() => window.aelion.onWebPreviewFind?.(openFind), [openFind]);
  // ---------- What is selected ----------
  const [cellPick, setCellPick] = useState<PreviewPick>();
  const [feedbackSending, setFeedbackSending] = useState(false),
    feedbackLock = useRef(false),
    afterFeedback = useRef<(() => void) | undefined>(undefined);
  const panel = useRef<HTMLElement>(null),
    previous = useRef<HTMLElement | null>(null),
    // A design canvas is an ordinary docked preview: half the window beside the chat, or expanded over it.
    modal = expanded || !wide;
  usePageState('preview', modal ? 'expanded' : 'docked');
  useLayoutEffect(() => {
    for (const element of [
      panel.current?.closest<HTMLElement>('.fp-layer'),
      document.querySelector<HTMLElement>('.app-shell'),
    ])
      element?.style.setProperty('--preview-chat-width', chatWidth + 'px');
    try {
      localStorage.setItem('aelion-preview-chat-width', String(chatWidth));
    } catch {}
  }, [chatWidth]);
  const unsaved = Object.entries(edits.drafts)
    .filter(([, value]) => draftChanged(value))
    .map(([id]) => id);
  const sessionState = useRef({ expanded: modal, held: unsaved });
  sessionState.current = { expanded: modal, held: unsaved };
  useEffect(() => {
    onSessionChange?.(sessionState.current);
    workbench?.update({
      scope: feedbackScope,
      itemId: item.id,
      name: item.name,
      docked: !modal,
      annotations,
    });
  }, [
    item.id,
    unsaved.join('|'),
    modal,
    feedbackScope?.kind,
    feedbackScope?.id,
    onSessionChange,
    workbench?.update,
    annotations,
  ]);
  const draft = edits.drafts[item.id],
    dirty = Boolean(draft && draftChanged(draft));
  useEffect(() => {
    if (draft && !draft.editing) setContentSeq((n) => n + 1);
  }, [draft?.editing]);
  const rememberAnnotations = useCallback(
    (value: Record<string, PreviewAnnotation[]>) => {
      annotationCache.current = { ...annotationCache.current, ...value };
      onSessionChange?.({ ...sessionState.current, annotationCache: annotationCache.current });
    },
    [onSessionChange],
  );
  // One segmented control replaces the old preview/edit/source buttons spread over two rows.
  // The page view unmounts while its source is open, which clears `web`. The item is still a page, so remember it:
  // otherwise the segments fall back to the plain-file set, which drops 源码 and relabels it 编辑.
  if (web) webItems.current.add(item.id);
  const page = Boolean(web) || webItems.current.has(item.id);
  const segments = [
    { key: 'preview', label: t('预览') },
    ...(page && item.editor ? [{ key: 'source', label: t('源码') }] : []),
    ...(page ? [{ key: 'edit', label: t('编辑') }] : item.editor ? [{ key: 'source', label: t('编辑') }] : []),
    { key: 'annotate', label: t('评论') },
  ];
  const kind = previewKind(item.name),
    askAbove =
      !draft?.editing &&
      (page || item.id.startsWith('web:') || kind === '网页' || kind === '视频' || Boolean(item.videoProjectId));
  const pinCount = web ? web.state.annotations.length : fileAnnotations.length,
    // 选取 picks an element on a page, or a spot or region on a file; 画笔 draws.
    selectTool: AnnotationTool = page ? 'element' : 'rect';
  const segment = draft?.editing ? 'source' : mode === 'edit' ? 'edit' : mode === 'annotate' ? 'annotate' : 'preview';
  const toolsOpen = !draft?.editing && (mode === 'annotate' || (Boolean(web) && mode === 'edit')),
    reading = !page && mode === 'browse' && !draft?.editing && !bubble && !feedbackSending,
    textPick = useTextPick(content, reading),
    pick = reading ? textPick || cellPick : undefined;
  /** A comment on what is selected. 让 Bot 改 opens the same bubble and sends it on its own. */
  const quote = (value: PreviewPick, send: boolean) => {
    const rect = value.rect(),
      place = rect && filePins.current?.place(rect);
    if (!place || annotationsRef.current.length >= 100) return;
    const mark: PreviewAnnotation = {
      id: crypto.randomUUID(),
      type: 'rect',
      ...place,
      color: PIN.mine,
      quote: true,
      elementText: value.text.slice(0, 1000),
      ...(value.lines ? { lines: value.lines } : {}),
      ...(value.cells ? { cells: value.cells } : {}),
      n: nextPinNumber(annotationsRef.current),
    };
    void setAnnotations([...annotationsRef.current, mark]);
    annotationsRef.current = [...annotationsRef.current, mark];
    getSelection()?.removeAllRanges();
    value.clear?.();
    setCellPick(undefined);
    setSelectedAnnotationId(mark.id);
    setBubble(mark.id);
    setDirect(send ? mark.id : undefined);
  };
  // ---------- A newer version on disk ----------
  const waiting = useRef<'file' | 'around' | undefined>(undefined);
  const update = async (what: 'file' | 'around') => {
    const { id, editor } = item;
    if (what === 'around' && !page) return;
    // Not from under a comment being written or a message being sent.
    if (bubbleRef.current || feedbackLock.current) {
      waiting.current = waiting.current === 'file' ? 'file' : what;
      return;
    }
    const mine = edits.latest(id);
    if (mine && !mine.loading && what === 'file' && editor) {
      const disk = await editor.read().catch(() => undefined),
        now = edits.latest(id);
      if (itemRef.current.id !== id || !disk || !now) return;
      // The version on disk is the one just saved from here.
      if (disk.content === now.baseline) return;
      if (draftChanged(now)) {
        setStale(id);
        return;
      }
      edits.drop(id);
      if (now.editing) void edits.edit(item);
      // A page shown from its saved draft goes back to the file by itself.
      if (webRef.current) return;
    }
    if (webRef.current?.state.dirty) {
      setStale(id);
      return;
    }
    if (webRef.current) void webRef.current.reload().catch((error) => setNotice(previewErrorText(error)));
    else setRefresh((n) => n + 1);
  };
  usePreviewWatch(item, (what) => void update(what));
  useEffect(() => {
    if (bubble || feedbackSending || !waiting.current) return;
    const what = waiting.current;
    waiting.current = undefined;
    void update(what);
  }, [bubble, feedbackSending]);
  const takeNewer = async () => {
    setStale(undefined);
    edits.drop(item.id);
    if (!webRef.current) {
      setRefresh((n) => n + 1);
      return;
    }
    await webRef.current.discard();
    await webRef.current?.reload();
  };
  const chooseSegment = (key: string) => {
    if (key === segment) return;
    setBubble(undefined);
    if (key === 'source') {
      setMode('browse');
      request(() => void edits.edit(item));
      return;
    }
    if (draft?.editing) void edits.edit(item);
    if (key === 'annotate') videoRef.current?.pause();
    setMode(key === 'edit' ? 'edit' : key === 'annotate' ? 'annotate' : 'browse');
    if (key === 'annotate') setTool(tool === 'pen' ? 'pen' : selectTool);
  };
  const comment = (next: AnnotationTool) => {
    setBubble(undefined);
    if (draft?.editing) void edits.edit(item);
    videoRef.current?.pause();
    setMode('annotate');
    setTool(next);
  };
  const commentRef = useRef(comment);
  commentRef.current = comment;
  const bubbleIndex = bubble ? annotations.findIndex((mark) => mark.id === bubble) : -1,
    bubbleMark = bubbleIndex >= 0 ? annotations[bubbleIndex] : undefined;
  useWebPinBubble({
    web,
    mark: web ? bubbleMark : undefined,
    index: bubbleIndex,
    slot: () => panel.current?.querySelector<HTMLElement>('.web-preview-slot'),
    zoom: web?.zoom || 1,
    hidden:
      feedbackSending ||
      Boolean(edits.pending) ||
      Boolean(domPending) ||
      Boolean(draft?.editing) ||
      mode === 'edit' ||
      (directoryOpen && !wide),
    actions: pinActions,
  });
  const snapshotKey = (feedbackScope ? feedbackScope.kind + ':' + feedbackScope.id + ':' : '') + item.id,
    snapshot = web ? sentSnapshots.get(snapshotKey) : undefined,
    // Worth comparing once the Bot has answered at least one of the pins sent with that version.
    answered = Boolean(
      snapshot &&
      annotations.some((mark) => snapshot.pins.includes(mark.id) && (mark.status === 'done' || mark.status === 'kept')),
    ),
    [compare, setCompare] = useState(false),
    comparing = compare && answered && !draft?.editing && mode !== 'edit';
  const directoryBotId = item.workspace?.botId || item.directoryBotId,
    designRoot = item.workspace?.path.match(/^designers\/[^/]+\/[^/]+(?=\/)/)?.[0],
    designId = item.designSessionId;
  useEffect(
    () =>
      registerGuard?.((proceed, sameSession) => {
        // Drafts stay with the panel; only changes made inside a page are lost when another tab comes to the front.
        const go = () => request(proceed, sameSession ? [] : undefined);
        if (feedbackLock.current) afterFeedback.current = go;
        else go();
      }),
    [registerGuard, edits.request],
  );
  useEffect(() => {
    const media = matchMedia('(min-width:1000px)'),
      update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useLayoutEffect(() => {
    previous.current = document.activeElement as HTMLElement | null;
    return () => {
      queueMicrotask(() => {
        if (!document.querySelector('.fp-panel') && previous.current?.isConnected)
          previous.current.focus({ preventScroll: true });
      });
    };
  }, []);
  // A file that was just opened takes the keyboard, so Ctrl+F and the arrows are about it — but not away from someone
  // who is typing while a Bot opens it.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (panel.current?.contains(active) || (!modal && active?.closest('input,textarea,[contenteditable="true"]')))
      return;
    panel.current?.focus({ preventScroll: true });
  }, [item.id]);
  useLayoutEffect(() => {
    if (modal && !panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
  }, [modal]);
  useLayoutEffect(() => {
    if (!modal && !edits.pending && !domPending) return;
    const root = document.getElementById('root'),
      current = panel.current;
    if (!root || !current) return;
    const changed = new Map<HTMLElement, boolean>(),
      disable = (node: HTMLElement) => {
        if (changed.has(node)) return;
        changed.set(node, node.inert);
        node.inert = true;
      };
    if (root.contains(current)) {
      let branch: HTMLElement | null = current;
      while (branch && branch !== root) {
        const parent: HTMLElement | null = branch.parentElement;
        if (!parent) break;
        for (const sibling of parent.children)
          if (sibling !== branch && sibling instanceof HTMLElement) disable(sibling);
        branch = parent;
      }
    } else disable(root);
    return () => {
      for (const [node, inert] of changed) node.inert = inert;
    };
  }, [modal, Boolean(edits.pending), Boolean(domPending)]);
  useEffect(() => {
    let live = true;
    const key = (event: KeyboardEvent) => {
      if (!(modal || panel.current?.contains(document.activeElement))) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopImmediatePropagation();
        openFind();
        return;
      }
      if (event.ctrlKey && event.key === 'Tab' && items.length > 1) {
        event.preventDefault();
        event.stopImmediatePropagation();
        selectRefTab.current((index + (event.shiftKey ? items.length - 1 : 1)) % items.length);
        return;
      }
      const historyAction = previewHistoryShortcut(event),
        editor = webRef.current;
      if (historyAction && editor?.state.mode === 'edit' && !previewTextInput(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!feedbackLock.current && !editor.busy && !domSaving && !domPending && !edits.pending)
          void editor.command({ type: historyAction }).catch((error) => setNotice(error.message));
        return;
      }
      if (
        feedbackLock.current &&
        (event.key === 'Escape' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's'))
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.isComposing &&
        event.key.toLowerCase() === 's' &&
        editor?.state.mode === 'edit'
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.repeat || domPending || edits.pending || domSaving || feedbackLock.current) return;
        if (previewTextInput(event)) (document.activeElement as HTMLElement)?.blur();
        void (async () => {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          for (let i = 0; i < 160 && live && webRef.current?.busy; i++)
            await new Promise((resolve) => setTimeout(resolve, 50));
          const latest = webRef.current;
          if (!live || latest === undefined || latest.state.mode !== 'edit' || latest.busy || feedbackLock.current)
            return;
          await latest.save();
        })();
        return;
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.isComposing &&
        event.key.toLowerCase() === 's' &&
        draft
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!edits.pending) void edits.save(item.id);
        return;
      }
      // C and P pick the comment tools; a number opens that comment.
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.isComposing &&
        !previewTextInput(event) &&
        !(event.target as HTMLElement | null)?.closest?.('.cm-editor') &&
        mode !== 'edit' &&
        !draft?.editing &&
        !feedbackLock.current &&
        !domPending &&
        !edits.pending
      ) {
        const letter = event.key.toLowerCase();
        if (letter === 'c' || letter === 'p') {
          event.preventDefault();
          commentRef.current(letter === 'p' ? 'pen' : page ? 'element' : 'rect');
          return;
        }
        if (/^[1-9]$/.test(event.key)) {
          const mark = annotationsRef.current.find((value, i) => pinNumber(value, i) === Number(event.key));
          if (mark) {
            event.preventDefault();
            selectRef.current(mark.id);
          }
          return;
        }
      }
      if (event.key === 'Escape') {
        if (
          document.querySelector(
            '.fp-export-menu:popover-open,.fp-menu:popover-open,.preview-picker-popover:popover-open',
          )
        )
          return;
        if (bubbleRef.current) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setBubble(undefined);
          return;
        }
        if (findOpen && !domPending && !edits.pending) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setFindOpen(false);
          return;
        }
        if (domPending) {
          event.preventDefault();
          if (!domSaving && !webRef.current?.busy) setDomPending(undefined);
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (edits.pending) {
          if (!edits.saving) edits.cancel();
        } else if (mode === 'annotate') setMode('browse');
        else if (expanded && wide) setExpanded(false);
        else request(() => onClose());
      }
    };
    window.addEventListener('keydown', key, true);
    return () => {
      live = false;
      window.removeEventListener('keydown', key, true);
    };
  }, [
    modal,
    expanded,
    wide,
    mode,
    onClose,
    edits.pending,
    edits.saving,
    draft,
    domPending,
    domSaving,
    item.id,
    page,
    findOpen,
    index,
    items.length,
  ]);
  const act = async (task: () => Promise<unknown>, success = '') => {
    setBusy(true);
    setNotice('');
    try {
      const result = await task();
      if (result !== null) setNotice(success);
    } catch (error) {
      setNotice(previewErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  const exportCanvas = async (format: CanvasExportFormat | 'original') => {
    if (exportInFlight.current) return;
    exportInFlight.current = true;
    const job = { format, name: item.name, itemId: item.id };
    setBusy(true);
    setNotice('');
    setExportState({ ...job, phase: 'running' });
    try {
      if (format === 'original') {
        if (!item.save) throw Error(l('当前文件无法导出', 'This file cannot be exported'));
        const result = await item.save();
        setExportState({
          ...job,
          phase: result === null ? 'cancelled' : 'success',
          detail: typeof result === 'string' ? result : undefined,
        });
        return;
      }
      const source = canvasDesignSource(item);
      if (!source) throw Error(l('此格式需要 HTML 设计作品', 'This format requires an HTML design'));
      const bounds =
        panel.current?.querySelector('.web-preview-slot')?.getBoundingClientRect() ||
        panel.current?.querySelector('.fp-content')?.getBoundingClientRect();
      const viewport = web?.state.viewport
        ? { width: web.state.viewport.width, height: web.state.viewport.height }
        : bounds
          ? { width: bounds.width, height: bounds.height }
          : undefined;
      const result = await window.aelion.exportDesignFile({ ...source, format, viewport });
      setExportState(
        result
          ? {
              ...job,
              phase: 'success',
              detail: result.path + (result.warnings.length ? ' · ' + result.warnings.join('；') : ''),
            }
          : { ...job, phase: 'cancelled' },
      );
    } catch (error) {
      setExportState({ ...job, phase: 'error', detail: previewErrorText(error) });
    } finally {
      exportInFlight.current = false;
      setBusy(false);
    }
  };
  const openPreviewFile = async (action: PreviewOpenAction | 'save') => {
    if (action === 'save') {
      await act(() => item.save!(), t('已保存'));
      return;
    }
    const target = previewOpenTarget(item);
    if (target) await act(() => window.aelion.openPreviewFile({ target, action }));
  };
  const tabsChanged = (tabs: Tabs) => {
    setNotice('');
    if (!exportInFlight.current) setExportState(undefined);
    onTabs(tabs);
  };
  const strip: Tabs = { items: opened, index };
  const select = (next: number) => {
    if (next !== index) request(() => tabsChanged({ items: opened, index: next }), []);
  };
  const selectRefTab = useRef(select);
  selectRefTab.current = select;
  const openInTab = (next: PreviewItem) => request(() => tabsChanged(openTab(strip, next, unsaved)), []);
  const closeAt = (at: number) => {
    const { id } = items[at],
      proceed = () => {
        edits.drop(id);
        if (items.length === 1) onClose(true);
        else tabsChanged(closeTab(strip, at));
      };
    if (at === index) request(proceed, [id]);
    else edits.request(proceed, [id]);
  };
  const openVideoProject = (project: VideoProjectDetail) => {
    const projectItem: PreviewItem = {
      id: 'video-project:' + project.id,
      videoProjectId: project.id,
      directoryBotId: project.botId,
      name: project.title,
      size: 0,
      load: async () => ({
        kind: 'video-project',
        videoProjectId: project.id,
        durationSec: project.durationUs / 1_000_000,
        width: project.width,
        height: project.height,
        posterDataUrl: project.posterDataUrl,
      }),
    };
    openInTab(projectItem);
  };
  // Previous / next among the pictures opened together, shown over the picture, in the same tab.
  const siblings = item.siblings || [],
    at = siblings.findIndex((entry) => entry.id === item.id),
    browsing = siblings.length > 1 && at >= 0 && previewKind(item.name) === '图片' && !draft?.editing,
    step = (delta: number) => {
      const next = siblings[at + delta];
      if (next) request(() => tabsChanged(turnTab(strip, next)), []);
    };
  const reload = () =>
    request(() => {
      edits.drop(item.id);
      setStale(undefined);
      setRetry((value) => value + 1);
    }, [item.id]);
  const canvas = Boolean(item.designSessionId && canvasDesignSource(item)),
    blocked = busy || edits.saving || Boolean(web?.busy) || domSaving,
    target = previewOpenTarget(item),
    openWith = (action: PreviewOpenAction | 'save') => request(() => void openPreviewFile(action));
  const menu: PreviewMenuItem[][] = [
    [
      {
        key: 'find',
        label: t('查找'),
        icon: 'search',
        shortcut: shortcut('F'),
        disabled: !finder.current,
        onSelect: openFind,
      },
      {
        key: 'reload',
        label: t('重新加载'),
        icon: 'refresh',
        disabled: busy || edits.saving,
        onSelect: reload,
      },
    ],
    target && !canvas
      ? [
          {
            key: 'default',
            label: t('用默认应用打开'),
            icon: 'external',
            disabled: blocked,
            onSelect: () => openWith('default'),
          },
          { key: 'choose', label: t('选择其他应用…'), disabled: blocked, onSelect: () => openWith('choose') },
          { key: 'folder', label: t('打开所在文件夹'), disabled: blocked, onSelect: () => openWith('folder') },
        ]
      : [],
    item.save && !canvas
      ? [{ key: 'save', label: t('另存为…'), icon: 'save', disabled: blocked, onSelect: () => openWith('save') }]
      : [],
  ];
  const held = Boolean(edits.pending) || Boolean(domPending) || feedbackSending;
  const findBar = findOpen && (
    <FindBar
      find={(query, step) => finder.current?.(query, step)}
      target={findTarget}
      found={found}
      focusSeq={findSeq}
      onClose={() => {
        setFindOpen(false);
        panel.current?.focus({ preventScroll: true });
      }}
    />
  );
  const commentTools = mode === 'annotate' && toolsOpen && (
    <>
      <div className="fp-tools" role="group" aria-label={t('评论工具')}>
        <button
          type="button"
          aria-pressed={tool !== 'pen'}
          title={(page ? t('点一个元素钉评论，拖动圈出一块区域') : t('点一下钉评论，拖动圈出一块区域')) + ' (C)'}
          onClick={() => comment(selectTool)}
        >
          <PreviewIcon name="comment" />
          {t('选取')}
        </button>
        <button
          type="button"
          aria-pressed={tool === 'pen'}
          title={t('随手画出来，画直线会变成箭头') + ' (P)'}
          onClick={() => comment('pen')}
        >
          <PreviewIcon name="edit" />
          {t('画笔')}
        </button>
      </div>
      <div className="fp-tools">
        <button
          type="button"
          disabled={web ? !web.state.annotationCanUndo : !annotations.length}
          title={t('撤销')}
          aria-label={t('撤销')}
          onClick={() => {
            setBubble(undefined);
            if (web) void web.command({ type: 'annotation-undo' }).catch((error) => setNotice(error.message));
            else void setAnnotations(annotations.slice(0, -1));
          }}
        >
          <PreviewIcon name="undo" />
        </button>
        {web && (
          <button
            type="button"
            disabled={!web.state.annotationCanRedo}
            title={t('重做')}
            aria-label={t('重做')}
            onClick={() => {
              setBubble(undefined);
              void web.command({ type: 'annotation-redo' }).catch((error) => setNotice(error.message));
            }}
          >
            <PreviewIcon name="redo" />
          </button>
        )}
      </div>
    </>
  );
  const pageTools = web && mode === 'edit' && toolsOpen && (
    <div className="fp-tools">
      <button type="button" onClick={() => web.inspect()}>
        <PreviewIcon name="outline" />
        {t('结构')}
      </button>
      <button
        type="button"
        disabled={web.busy || !web.state.canUndo}
        title={t('撤销') + ' (' + shortcut('Z') + ')'}
        aria-label={t('撤销')}
        onClick={() => void web.command({ type: 'undo' }).catch((e) => setNotice(e.message))}
      >
        <PreviewIcon name="undo" />
      </button>
      <button
        type="button"
        disabled={web.busy || !web.state.canRedo}
        title={t('重做') + ' (' + shortcut('Shift+Z') + ')'}
        aria-label={t('重做')}
        onClick={() => void web.command({ type: 'redo' }).catch((e) => setNotice(e.message))}
      >
        <PreviewIcon name="redo" />
      </button>
      <button
        type="button"
        className="fp-primary"
        title={web.primaryLabel + ' (' + shortcut('S') + ')'}
        disabled={!web.state.dirty || web.busy}
        onClick={() => void web.save()}
      >
        {web.primaryLabel}
      </button>
    </div>
  );
  return createPortal(
    <PreviewRuntimeContext.Provider
      value={{
        device: item.deviceFrame === 'phone' ? devicePreset : undefined,
        request,
        registerFind,
        found: setFound,
        pick: setCellPick,
        contentChanged: () => setContentSeq((n) => n + 1),
        initialAnnotations: annotationCache.current['web:' + item.id],
        rememberAnnotations: (value) => rememberAnnotations({ ['web:' + item.id]: value }),
        mode,
        tool,
        setMode,
        setTool,
        web,
        setWeb,
        video,
        setVideo,
        openVideoProject,
        selectAnnotation,
        selectedAnnotationId,
        annotations,
        setFileAnnotations,
        sendEdits: async (changes) => {
          if (!feedbackSubmit.current) throw Error(t('请从会话中打开预览后发送修改'));
          await feedbackSubmit.current({
            text: t('请将预览中的修改应用到项目源码，保留原有功能并验证结果。'),
            edits: changes,
          });
          return true;
        },
        saved: (value) => edits.saved(item, value),
      }}
    >
      <div
        className={`fp-layer is-immersive ${modal ? 'is-expanded' : 'is-docked'} ${feedbackScope ? 'has-feedback' : ''}`}
        data-device={item.deviceFrame || undefined}
        data-pair={item.deviceFrame === 'phone' && devicePreset.mirror ? 'on' : undefined}
      >
        <section
          ref={panel}
          className="fp-panel"
          data-layout={modal ? 'expanded' : 'docked'}
          role={modal ? 'dialog' : 'region'}
          aria-modal={modal || undefined}
          aria-label={t('预览 {name}', { name: item.name })}
          tabIndex={-1}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement;
            if (
              browsing &&
              (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
              !event.defaultPrevented &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !target.closest('input,textarea,select,[contenteditable],.cm-editor,[role="listbox"],[role="radiogroup"]')
            ) {
              // A zoomed image that still scrolls sideways keeps the arrows for panning.
              const stage = target.closest<HTMLElement>('.fp-image-stage');
              const pans =
                stage &&
                (event.key === 'ArrowLeft'
                  ? stage.scrollLeft > 0
                  : stage.scrollLeft + stage.clientWidth < stage.scrollWidth - 1);
              if (!pans) {
                event.preventDefault();
                step(event.key === 'ArrowLeft' ? -1 : 1);
                return;
              }
            }
            if (event.key !== 'Tab' || !modal || event.defaultPrevented || target.closest('.cm-editor')) return;
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),iframe,select:not(:disabled),[tabindex="0"],a[href]',
              ),
            ).filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
            const at = controls.indexOf(document.activeElement as HTMLElement);
            if (event.shiftKey && at <= 0) {
              event.preventDefault();
              controls.at(-1)?.focus();
            } else if (!event.shiftKey && (at < 0 || at === controls.length - 1)) {
              event.preventDefault();
              controls[0]?.focus();
            }
          }}
        >
          {!modal && (
            <button
              className="fp-resize-handle"
              aria-label={t('调整对话宽度')}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  setChatWidth(Math.max(260, Math.min(innerWidth - 440, event.clientX)));
              }}
              onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  setChatWidth((width) =>
                    Math.max(260, Math.min(innerWidth - 440, width + (event.key === 'ArrowRight' ? 12 : -12))),
                  );
                }
              }}
            />
          )}
          <header className="fp-header" inert={held}>
            <button
              type="button"
              className="fp-directory-toggle"
              aria-label={directoryOpen ? t('收起文件目录') : t('显示文件目录')}
              title={t('文件目录')}
              aria-pressed={directoryOpen}
              onClick={() => setDirectoryOpen((v) => !v)}
            >
              <PreviewIcon name="folder" />
            </button>
            <PreviewTabs
              items={items}
              index={index}
              unsaved={(entry) => unsaved.includes(entry.id) || (entry.id === item.id && Boolean(web?.state.dirty))}
              onSelect={select}
              onClose={closeAt}
            />
            <div className="fp-ask" data-place="header" />
            {/* A video project puts its own 预览 · 时间轴 · 批注 here. */}
            <div className="fp-file-controls-slot" />
            {!item.videoProjectId && (
              <div className="fp-mode" role="radiogroup" aria-label={t('预览方式')}>
                {segments.map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    role="radio"
                    aria-checked={segment === option.key}
                    disabled={option.key === 'source' && (draft?.loading || edits.saving)}
                    onClick={() => chooseSegment(option.key)}
                  >
                    {option.label}
                    {option.key === 'annotate' && pinCount > 0 && (
                      <span className="fp-mode-count" aria-label={t('{count} 条', { count: pinCount })}>
                        {pinCount}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
            <div className="fp-actions">
              {answered && (
                <button
                  type="button"
                  aria-pressed={comparing}
                  aria-label={t('对比上一版')}
                  title={t('对比上一版')}
                  onClick={() => {
                    setBubble(undefined);
                    setCompare((value) => !value);
                  }}
                >
                  <PreviewIcon name="compare" />
                </button>
              )}
              <PreviewMoreMenu groups={menu} />
              {wide && (
                <button
                  type="button"
                  aria-label={expanded ? t('收回侧栏') : t('展开画布')}
                  title={expanded ? t('收回侧栏') : t('展开画布')}
                  onClick={() => setExpanded(!expanded)}
                >
                  <PreviewIcon name={expanded ? 'dock' : 'expand'} />
                </button>
              )}
              <button
                type="button"
                aria-label={t('收起预览')}
                title={t('收起预览')}
                onClick={() => request(() => onClose())}
              >
                <PreviewIcon name="collapse" />
              </button>
            </div>
          </header>
          {/* Nothing can float over a web page, so what belongs to it has a row of its own; empty, the row is gone. */}
          <div className="fp-bar" inert={held}>
            <div className="fp-web-navigation-slot" />
            {page && commentTools}
            {pageTools}
            {page && !draft?.editing && findBar}
            {item.deviceFrame === 'phone' && (
              <PreviewPicker
                className="fp-device-select"
                label={t('预览设备')}
                value={devicePreset.id}
                onChange={chooseDevice}
                options={PREVIEW_DEVICE_PRESETS.map((preset) => ({ value: preset.id, label: t(preset.label) }))}
              />
            )}
            <div className="fp-bar-slot" />
            {canvas && (
              <CanvasExportMenu
                name={item.name}
                rich
                exporting={exportState?.phase === 'running'}
                disabled={blocked}
                onExport={(format) => request(() => void exportCanvas(format))}
              />
            )}
          </div>
          {exportState && (
            <CanvasExportStatus
              state={exportState}
              onDismiss={() => setExportState(undefined)}
              onRetry={
                exportState.itemId === item.id ? () => request(() => void exportCanvas(exportState.format)) : undefined
              }
            />
          )}
          {stale === item.id && (
            <div className="fp-stale" role="status">
              <span>{t('文件已被改动，你还有未保存的修改')}</span>
              <button type="button" onClick={() => setStale(undefined)}>
                {t('继续编辑')}
              </button>
              <button
                type="button"
                onClick={() => void takeNewer().catch((error) => setNotice(previewErrorText(error)))}
              >
                {t('放弃修改并载入')}
              </button>
            </div>
          )}
          <div className="fp-workspace" inert={held}>
            {directoryOpen && (
              <aside className="fp-directory" aria-label={t('文件目录')}>
                {directoryBotId ? (
                  <WorkspaceFileTree
                    botId={directoryBotId}
                    root={designRoot}
                    list={designRoot && designId ? () => window.aelion.listDesignWorkspace(designId) : undefined}
                    activePath={item.workspace?.path || ''}
                    onOpen={(file) => {
                      openInTab({
                        ...workspacePreviewItem(directoryBotId, file),
                        ...(designRoot && file.path.startsWith(designRoot + '/') ? { designSessionId: designId } : {}),
                      });
                      if (!matchMedia('(min-width:700px)').matches) setDirectoryOpen(false);
                    }}
                  />
                ) : (
                  <div className="workspace-file-tree">
                    <header>
                      <span>{t('本次文件')}</span>
                    </header>
                    <ul className="wft-list">
                      {(siblings.length ? siblings : [item]).map((file) => (
                        <li key={file.id}>
                          <button
                            type="button"
                            className={`wft-entry ${file.id === item.id ? 'is-current' : ''}`}
                            aria-current={file.id === item.id ? 'page' : undefined}
                            title={file.name}
                            onClick={() => openInTab({ ...file, siblings: item.siblings })}
                          >
                            <FileKindIcon name={file.name} size={15} />
                            <span className="wft-name">{file.name}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </aside>
            )}
            <div ref={content} className="fp-content" data-compare={comparing ? 'on' : undefined}>
              {comparing && snapshot && (
                <div className="fp-compare-before" aria-label={t('上一版')}>
                  <span className="fp-compare-label">{t('上一版 · 发送评论时')}</span>
                  <img src={snapshot.image} alt={t('上一版')} />
                </div>
              )}
              {draft?.editing ? (
                draft.loading ? (
                  <div className="fp-state" role="status">
                    {t('正在读取完整文件…')}
                  </div>
                ) : draft.revision ? (
                  <Suspense fallback={<div className="fp-state">{t('正在打开编辑器…')}</div>}>
                    <SourceEditor
                      key={item.id}
                      name={item.name}
                      content={draft.content}
                      lineSeparator={draft.lineSeparator}
                      readOnly={draft.saving}
                      onChange={(text) => edits.change(item.id, text)}
                      onSave={() => void edits.save(item.id)}
                    />
                  </Suspense>
                ) : (
                  <div className="fp-state" role="alert">
                    {draft.error}
                  </div>
                )
              ) : (
                <PreviewContent
                  key={item.id}
                  item={item}
                  retry={retry}
                  refresh={refresh}
                  override={draft ? editedPreview(item.name, draft) : undefined}
                />
              )}
              {browsing && (
                <div className="fp-gallery" inert={Boolean(edits.pending) || feedbackSending}>
                  <button
                    type="button"
                    className="fp-gallery-step is-previous"
                    aria-label={t('上一张')}
                    title={t('上一张') + ' (←)'}
                    disabled={at === 0}
                    onClick={() => step(-1)}
                  >
                    <PreviewIcon name="left" />
                  </button>
                  <button
                    type="button"
                    className="fp-gallery-step is-next"
                    aria-label={t('下一张')}
                    title={t('下一张') + ' (→)'}
                    disabled={at === siblings.length - 1}
                    onClick={() => step(1)}
                  >
                    <PreviewIcon name="right" />
                  </button>
                  <span className="fp-gallery-count" aria-live="polite">
                    {at + 1} / {siblings.length}
                  </span>
                </div>
              )}
              <FileAnnotationLayer
                initialCache={annotationCache.current}
                onCacheChange={rememberAnnotations}
                itemId={item.id}
                contentSeq={contentSeq}
                mode={mode}
                tool={tool}
                onChange={setFileAnnotations}
                register={registerFileAnnotations}
                selectedAnnotationId={selectedAnnotationId}
                onSelectAnnotation={selectAnnotation}
              />
              {pick && (
                <SelectionBar
                  pick={pick}
                  onComment={feedbackScope ? () => quote(pick, false) : undefined}
                  onAsk={feedbackScope ? () => quote(pick, true) : undefined}
                  onCopied={() => setNotice(t('已复制'))}
                />
              )}
              {!web && bubbleMark && !feedbackSending && (
                <PinBubble
                  key={bubbleMark.id}
                  mark={bubbleMark}
                  index={bubbleIndex}
                  actions={pinActions}
                  direct={direct === bubbleMark.id}
                />
              )}
              {(!page || draft?.editing) && findBar}
              {draft?.error && draft.revision && (
                <div className="fp-edit-banner" role="alert">
                  {draft.error}
                </div>
              )}
              {/* Everything about the file on screen: its viewer's controls, the comment tools, saving. */}
              <div className="fp-foot">
                <div className="fp-ask" data-place="float" />
                <div className="fp-dock">
                  <div className="fp-dock-slot" />
                  {!page && commentTools}
                  {/* A page saved from 编辑 also leaves a clean draft behind; it needs no second save button, so this
                    shows only with the source open or unsaved. */}
                  {draft && !draft.loading && draft.revision && (draft.editing || dirty) && (
                    <div className="fp-tools fp-saving">
                      <span className="fp-edit-indicator" data-unsaved={dirty || undefined}>
                        {draft.saving ? t('保存中…') : dirty ? t('未保存修改') : t('已保存')}
                      </span>
                      <button type="button" disabled={draft.saving} onClick={() => void edits.save(item.id, true)}>
                        {t('另存为')}
                      </button>
                      {item.editor?.write && (
                        <button
                          type="button"
                          className="fp-primary"
                          disabled={!dirty || draft.saving}
                          onClick={() => void edits.save(item.id)}
                        >
                          {t('保存修改')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {(notice || edits.notice) && (
                <div className="fp-notice" role="status">
                  {notice || edits.notice}
                </div>
              )}
            </div>
          </div>
          {feedbackScope && (
            <div inert={Boolean(edits.pending)}>
              <PreviewFeedback
                scope={feedbackScope}
                item={item}
                panel={panel}
                unsaved={dirty || Boolean(web?.state.dirty)}
                annotations={annotations}
                selectedAnnotationId={selectedAnnotationId}
                onSelectAnnotation={selectAnnotation}
                onAnnotationsChange={setAnnotations}
                captureState={captureAnnotations}
                registerSend={registerFeedbackSend}
                place={!modal ? undefined : askAbove ? 'header' : 'float'}
                onSent={(pins) => {
                  if (!web || !pins.length) return;
                  // Kept to compare with once the Bot has answered.
                  void web.capture().then((image) => {
                    if (!image) return;
                    sentSnapshots.delete(snapshotKey);
                    sentSnapshots.set(snapshotKey, { image, pins });
                    while (sentSnapshots.size > 12) sentSnapshots.delete(sentSnapshots.keys().next().value!);
                  });
                }}
                onBusy={(value) => {
                  // Closing the bubble saves what was typed in it before the comments are read.
                  if (value) setBubble(undefined);
                  feedbackLock.current = value;
                  setFeedbackSending(value);
                  if (!value && afterFeedback.current) {
                    const next = afterFeedback.current;
                    afterFeedback.current = undefined;
                    request(next);
                  }
                }}
              />
            </div>
          )}
          <Presence>
            {domPending && (
              <UnsavedDialog
                saveLabel={web?.saveLabel}
                count={1}
                saving={domSaving || Boolean(web?.busy)}
                error={domGuardError}
                onCancel={() => setDomPending(undefined)}
                onDiscard={() => {
                  void webRef.current
                    ?.discard()
                    .then(() => {
                      const proceed = domPending;
                      setDomPending(undefined);
                      proceed();
                    })
                    .catch((e) => setDomGuardError(e.message));
                }}
                onSave={() => {
                  setDomSaving(true);
                  void webRef.current
                    ?.save()
                    .then((saved) => {
                      if (saved) {
                        const proceed = domPending;
                        setDomPending(undefined);
                        proceed();
                      } else setDomGuardError(t('修改尚未保存，可以继续编辑或发送给 Bot。'));
                    })
                    .catch((e) => setDomGuardError(e.message))
                    .finally(() => setDomSaving(false));
                }}
              />
            )}
          </Presence>
          <Presence>
            {edits.pending && (
              <UnsavedDialog
                count={edits.pending.ids.length}
                saving={edits.saving}
                error={edits.guardError}
                onCancel={edits.cancel}
                onDiscard={edits.discardAndContinue}
                onSave={() => void edits.saveAndContinue()}
              />
            )}
          </Presence>
        </section>
      </div>
    </PreviewRuntimeContext.Provider>,
    document.body,
  );
}
