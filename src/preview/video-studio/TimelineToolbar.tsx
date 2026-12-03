// The timeline's toolbar: tools (select, blade, trim), the edits for the selection, snapping, markers, linking.
import { memo } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/Icon';
import { Glyph } from './glyphs';
import { useSplittable, type TimelineTool } from './Timeline';
import type { ClipSelection } from './selection';
import type { StudioProjectView } from './studio-context';
import type { CoarseTime } from './use-studio-player';

export interface ToolbarActions {
  tool: (tool: TimelineTool) => void;
  split: () => void;
  remove: (ripple: boolean) => void;
  snapping: () => void;
  marker: () => void;
  link: () => void;
  resources: () => void;
}

export const TimelineToolbar = memo(function TimelineToolbar({
  view,
  selection,
  tool,
  snapping,
  busy,
  coarseTime,
  linkState,
  actions,
  showResourcesButton,
}: {
  view: StudioProjectView;
  selection: ClipSelection;
  tool: TimelineTool;
  snapping: boolean;
  busy: boolean;
  coarseTime: CoarseTime;
  /** 'link' when several unlinked clips are selected, 'unlink' when linked ones are. */
  linkState: 'link' | 'unlink' | undefined;
  actions: ToolbarActions;
  showResourcesButton: boolean;
}) {
  const { t } = useI18n();
  const splittable = useSplittable(coarseTime, view, selection);
  const tools: ReadonlyArray<{ id: TimelineTool; glyph: 'pointer' | 'blade' | 'trim'; label: string; key: string }> = [
    { id: 'select', glyph: 'pointer', label: '选择工具', key: 'V' },
    { id: 'blade', glyph: 'blade', label: '切割工具', key: 'B' },
    { id: 'trim', glyph: 'trim', label: '修剪工具', key: 'T' },
  ];
  return (
    <div className="vs-tl-tools" role="toolbar" aria-label={t('时间轴工具')}>
      {showResourcesButton && (
        <>
          <button
            type="button"
            className="vc-icon-btn is-sm"
            title={t('素材与效果')}
            aria-label={t('素材与效果')}
            onClick={actions.resources}
          >
            <Glyph name="panelLeft" size={15} />
          </button>
          <span className="vs-divider" aria-hidden="true" />
        </>
      )}
      <div className="vc-seg is-sm vs-tool-seg" role="radiogroup" aria-label={t('工具')}>
        {tools.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={tool === item.id}
            title={`${t(item.label)} (${item.key})`}
            aria-label={t(item.label)}
            onClick={() => actions.tool(item.id)}
          >
            <Glyph name={item.glyph} size={14} />
          </button>
        ))}
      </div>
      <span className="vs-divider" aria-hidden="true" />
      <button
        type="button"
        className="vc-icon-btn is-sm"
        disabled={!splittable || busy}
        title={`${t('在播放头分割')} (S)`}
        aria-label={t('在播放头分割')}
        onClick={actions.split}
      >
        <Icon name="scissors" size={15} />
      </button>
      <button
        type="button"
        className="vc-icon-btn is-sm"
        disabled={!selection.size || busy}
        title={`${t('删除')} (Delete)`}
        aria-label={t('删除')}
        onClick={() => actions.remove(false)}
      >
        <Icon name="trash" size={15} />
      </button>
      <button
        type="button"
        className="vc-icon-btn is-sm"
        disabled={!selection.size || busy}
        title={`${t('波纹删除')} (⇧Delete)`}
        aria-label={t('波纹删除')}
        onClick={() => actions.remove(true)}
      >
        <Glyph name="ripple" size={15} />
      </button>
      <span className="vs-divider" aria-hidden="true" />
      <button
        type="button"
        className="vc-icon-btn is-sm"
        aria-pressed={snapping}
        title={`${t('吸附')} (N)`}
        aria-label={t('吸附')}
        onClick={actions.snapping}
      >
        <Glyph name="magnet" size={15} />
      </button>
      <button
        type="button"
        className="vc-icon-btn is-sm"
        disabled={!linkState || busy}
        aria-pressed={linkState === 'unlink'}
        title={linkState === 'unlink' ? t('取消链接') : t('链接片段')}
        aria-label={linkState === 'unlink' ? t('取消链接') : t('链接片段')}
        onClick={actions.link}
      >
        <Glyph name={linkState === 'unlink' ? 'link' : 'unlink'} size={15} />
      </button>
      <button
        type="button"
        className="vc-icon-btn is-sm"
        disabled={busy}
        title={`${t('添加标记')} (M)`}
        aria-label={t('添加标记')}
        onClick={actions.marker}
      >
        <Glyph name="marker" size={15} />
      </button>
    </div>
  );
});
