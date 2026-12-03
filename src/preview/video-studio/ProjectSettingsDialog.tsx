// 项目设置: title, frame shape and size, frame rate and the background colour.
import { useState } from 'react';
import {
  VIDEO_ASPECT_DIMENSIONS,
  type VideoAspectPreset,
  type VideoEditOperation,
  type VideoProjectDetail,
} from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { Select } from '../../ui/Select';
import { StudioDialog } from './Dialog';
import { ColorInput, NumberInput } from './fields';
import { SHORTCUT_GROUPS } from './keyboard';

const ASPECTS: ReadonlyArray<{ id: VideoAspectPreset; label: string; hint: string }> = [
  { id: '16:9', label: '16:9', hint: '横屏' },
  { id: '9:16', label: '9:16', hint: '竖屏' },
  { id: '1:1', label: '1:1', hint: '方形' },
  { id: '4:5', label: '4:5', hint: '竖版贴文' },
  { id: '4:3', label: '4:3', hint: '经典' },
  { id: 'custom', label: '自定义', hint: '任意尺寸' },
];

const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;

export function ProjectSettingsDialog({
  project,
  busy,
  onClose,
  onApply,
}: {
  project: VideoProjectDetail;
  busy: boolean;
  onClose: () => void;
  onApply: (operation: VideoEditOperation) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState(project.title);
  const [aspect, setAspect] = useState<VideoAspectPreset>(project.aspect);
  const [size, setSize] = useState({ width: project.width, height: project.height });
  const [fps, setFps] = useState(project.fps);
  const [background, setBackground] = useState(project.backgroundColor ?? '#000000');
  const [saving, setSaving] = useState(false);
  const pickAspect = (next: VideoAspectPreset) => {
    setAspect(next);
    if (next !== 'custom') setSize({ ...VIDEO_ASPECT_DIMENSIONS[next] });
  };
  const save = async () => {
    setSaving(true);
    const operation: VideoEditOperation = {
      op: 'set_project',
      ...(title.trim() && title.trim() !== project.title ? { title: title.trim() } : {}),
      ...(aspect !== 'custom' && aspect !== project.aspect ? { aspect } : {}),
      ...(size.width !== project.width || size.height !== project.height
        ? { width: size.width, height: size.height }
        : {}),
      ...(fps !== project.fps ? { fps } : {}),
      ...(background !== (project.backgroundColor ?? '#000000') ? { backgroundColor: background } : {}),
    };
    const changed = Object.keys(operation).length > 1;
    const ok = !changed || (await onApply(operation));
    setSaving(false);
    if (ok) onClose();
  };
  return (
    <StudioDialog
      title={t('项目设置')}
      onClose={onClose}
      width={500}
      footer={
        <>
          <button type="button" className="vc-btn" onClick={onClose}>
            {t('取消')}
          </button>
          <button type="button" className="vc-btn is-ink" disabled={saving || busy} onClick={() => void save()}>
            {t('保存')}
          </button>
        </>
      }
    >
      <div className="vs-form">
        <div className="vs-form-row">
          <span className="vs-form-label">{t('名称')}</span>
          <div className="vs-form-field">
            <input
              className="vs-input"
              value={title}
              aria-label={t('名称')}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
        </div>
        <div className="vs-form-row">
          <span className="vs-form-label">{t('画幅')}</span>
          <div className="vs-aspect-grid" role="radiogroup" aria-label={t('画幅')}>
            {ASPECTS.map((item) => {
              const dims = item.id === 'custom' ? size : VIDEO_ASPECT_DIMENSIONS[item.id];
              const ratio = dims.width / dims.height;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={aspect === item.id}
                  onClick={() => pickAspect(item.id)}
                >
                  <span
                    className="vs-aspect-shape"
                    style={{ aspectRatio: String(ratio), [ratio >= 1 ? 'width' : 'height']: 26 }}
                  />
                  <b>{t(item.label)}</b>
                  <small>{t(item.hint)}</small>
                </button>
              );
            })}
          </div>
        </div>
        <div className="vs-form-row">
          <span className="vs-form-label">{t('尺寸')}</span>
          <div className="vs-form-field">
            <span className="vs-pair">
              <NumberInput
                label={t('宽')}
                unit="W"
                min={16}
                max={8192}
                value={size.width}
                onCommit={(width) => {
                  setAspect('custom');
                  setSize((current) => ({ ...current, width: Math.round(width / 2) * 2 }));
                }}
              />
              <NumberInput
                label={t('高')}
                unit="H"
                min={16}
                max={8192}
                value={size.height}
                onCommit={(height) => {
                  setAspect('custom');
                  setSize((current) => ({ ...current, height: Math.round(height / 2) * 2 }));
                }}
              />
            </span>
          </div>
        </div>
        <div className="vs-form-row">
          <span className="vs-form-label">{t('帧率')}</span>
          <div className="vs-form-field">
            <Select value={String(fps)} aria-label={t('帧率')} onChange={(event) => setFps(Number(event.target.value))}>
              {!FRAME_RATES.some((rate) => rate === fps) && <option value={fps}>{fps} fps</option>}
              {FRAME_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate} fps
                </option>
              ))}
            </Select>
          </div>
        </div>
        <div className="vs-form-row">
          <span className="vs-form-label">{t('背景色')}</span>
          <div className="vs-form-field">
            <ColorInput label={t('背景色')} value={background} onCommit={setBackground} />
            <small className="vs-form-hint">{t('画面没有覆盖到的地方显示这个颜色')}</small>
          </div>
        </div>
      </div>
    </StudioDialog>
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <StudioDialog title={t('快捷键')} onClose={onClose} width={720} className="is-shortcuts">
      <div className="vs-shortcuts">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title}>
            <h3>{t(group.title)}</h3>
            <dl>
              {group.items.map((item) => (
                <div key={item.label}>
                  <dt>{t(item.label)}</dt>
                  <dd>
                    {item.keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </StudioDialog>
  );
}
