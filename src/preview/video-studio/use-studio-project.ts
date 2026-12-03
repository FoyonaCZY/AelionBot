// The project the studio shows: loaded once, kept in step with a Bot's edits by polling the cheap revision, and
// changed only through one serial queue of edits so every request carries the revision it was made against.
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  VideoEditOperation,
  VideoEditResult,
  VideoExportJob,
  VideoProjectDetail,
} from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { previewErrorText } from '../preview-utils';

/** Applies edits as one undo step; resolves with the result, or nothing when it failed. Warnings show unless `quiet`. */
export type ApplyEdit = (
  operations: VideoEditOperation[],
  historyLabel?: string,
  options?: { quiet?: boolean; silentError?: boolean },
) => Promise<VideoEditResult | undefined>;

export type NoticeTone = 'hint' | 'ok' | 'error';

/** Revisions are counters; a different one that is not a number is taken as newer. */
export function isNewerRevision(candidate: string, current: string): boolean {
  if (candidate === current) return false;
  if (/^\d+$/.test(candidate) && /^\d+$/.test(current)) {
    try {
      return BigInt(candidate) > BigInt(current);
    } catch {
      return true;
    }
  }
  return true;
}

const POLL_MS = 1500;

export function useStudioProject(
  projectId: string,
  hooks: {
    /** A new revision is on screen: the player reloads it. */
    onRevision: (project: VideoProjectDetail) => void;
    onNotice: (text: string, tone: NoticeTone, stay?: boolean) => void;
    onError: (text: string) => void;
    /** True while a gesture is under way: the project is not swapped under it. */
    holdRef: React.RefObject<boolean>;
  },
) {
  const { t } = useI18n();
  const [project, setProject] = useState<VideoProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [runningExport, setRunningExport] = useState<VideoExportJob | null>(null);
  const projectRef = useRef<VideoProjectDetail | null>(null);
  projectRef.current = project;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);
  const epoch = useRef(0);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;

  const show = useCallback((next: VideoProjectDetail) => {
    projectRef.current = next;
    setProject(next);
    hooksRef.current.onRevision(next);
  }, []);

  const fetchProject = useCallback(async () => {
    if (!window.aelion?.videoProjectGet) {
      setLoadError(t('当前环境暂不支持视频工作室'));
      setLoading(false);
      return;
    }
    try {
      const detail = await window.aelion.videoProjectGet(projectId);
      projectRef.current = detail;
      setProject(detail);
      setLoadError('');
      const running = detail.recentExports?.find((job) => job.status === 'running' || job.status === 'queued');
      if (running) setRunningExport(running);
    } catch (error) {
      setLoadError(previewErrorText(error));
    } finally {
      setLoading(false);
    }
  }, [projectId, t]);

  useEffect(() => {
    setLoading(true);
    setProject(null);
    projectRef.current = null;
    void fetchProject();
  }, [fetchProject]);

  // A Bot (or another window) may change the project: its revision is polled, and the detail fetched only when it moved.
  useEffect(() => {
    if (!projectId || !window.aelion?.videoProjectGet) return;
    let active = true;
    const idle = () => active && inFlight.current === 0 && !hooksRef.current.holdRef.current;
    const poll = async () => {
      if (!idle() || document.hidden) return;
      const startEpoch = epoch.current;
      try {
        const current = projectRef.current;
        if (!current) return;
        let revision: string | undefined;
        try {
          revision = await window.aelion.videoProjectRevision?.(projectId);
        } catch {}
        if (revision !== undefined && !isNewerRevision(String(revision), current.revision)) return;
        const latest = await window.aelion.videoProjectGet(projectId);
        if (!idle() || epoch.current !== startEpoch) return;
        if (projectRef.current && isNewerRevision(latest.revision, projectRef.current.revision)) {
          show(latest);
          hooksRef.current.onNotice(t('已同步最新修改'), 'ok');
        }
      } catch {}
    };
    const interval = setInterval(() => void poll(), POLL_MS);
    const onFocus = () => void poll();
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
    };
  }, [projectId, show, t]);

  const applyEdit = useCallback<ApplyEdit>(
    (operations, historyLabel, options) => {
      const targetId = projectRef.current?.id;
      if (!targetId || !operations.length || !window.aelion?.videoProjectEdit) return Promise.resolve(undefined);
      epoch.current += 1;
      inFlight.current += 1;
      setEditBusy(true);
      const run = queue.current.then(async () => {
        try {
          const current = projectRef.current;
          if (!current || current.id !== targetId) return;
          const result = await window.aelion.videoProjectEdit({
            projectId: current.id,
            expectedRevision: current.revision,
            operations,
            ...(historyLabel ? { historyLabel } : {}),
          });
          if (projectRef.current?.id !== targetId) return;
          show(result.project);
          if (result.warnings?.length && !options?.quiet) hooksRef.current.onNotice(result.warnings[0]!, 'error', true);
          return result;
        } catch (error) {
          if (projectRef.current?.id !== targetId) return;
          // The edit may have met a project a Bot changed meanwhile: show what it holds now, so the next edit starts
          // from there instead of failing the same way.
          const latest = await window.aelion.videoProjectGet(targetId).catch(() => undefined);
          const current = projectRef.current;
          if (latest && current?.id === targetId && isNewerRevision(latest.revision, current.revision)) {
            show(latest);
            hooksRef.current.onError(t('项目刚被修改过，已更新到最新，请再操作一次'));
          } else if (!options?.silentError) hooksRef.current.onError(previewErrorText(error));
          else throw error;
        } finally {
          inFlight.current = Math.max(0, inFlight.current - 1);
          setEditBusy(inFlight.current > 0);
        }
      });
      queue.current = run.then(
        () => {},
        () => {},
      );
      return run;
    },
    [show, t],
  );

  /** Swaps in a project the main process returned some other way (an import). */
  const adopt = useCallback(
    (next: VideoProjectDetail) => {
      if (next.id !== projectRef.current?.id) return;
      if (!projectRef.current || isNewerRevision(next.revision, projectRef.current.revision)) show(next);
    },
    [show],
  );

  return {
    project,
    projectRef,
    loading,
    loadError,
    editBusy,
    applyEdit,
    adopt,
    reload: fetchProject,
    runningExport,
  };
}
