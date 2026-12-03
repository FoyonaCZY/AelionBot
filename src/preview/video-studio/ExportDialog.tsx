// 导出: format and codec (only what this device can encode), resolution, frame rate, quality or bitrate, the range,
// sound processing, and where it goes.
import { useEffect, useMemo, useState } from 'react';
import type {
  VideoEngineState,
  VideoExportCodec,
  VideoExportFormat,
  VideoExportQuality,
  VideoExportRequest,
  VideoProjectDetail,
} from '../../../shared/types/video-studio-types';
import { useI18n } from '../../i18n';
import { Select } from '../../ui/Select';
import { StudioDialog } from './Dialog';
import { NumberInput, Segmented, Switch } from './fields';
import type { InOut } from './Timeline';
import { formatTimecode } from './timecode';
import { previewErrorText } from '../preview-utils';

type FormatGroup = 'video' | 'gif' | 'audio' | 'still' | 'subtitles';

const FORMATS: ReadonlyArray<{ id: VideoExportFormat; label: string; group: FormatGroup }> = [
  { id: 'mp4', label: 'MP4', group: 'video' },
  { id: 'webm', label: 'WebM', group: 'video' },
  { id: 'gif', label: 'GIF', group: 'gif' },
  { id: 'wav', label: 'WAV', group: 'audio' },
  { id: 'png', label: 'PNG', group: 'still' },
  { id: 'jpeg', label: 'JPEG', group: 'still' },
  { id: 'webp', label: 'WebP', group: 'still' },
  { id: 'srt', label: 'SRT', group: 'subtitles' },
  { id: 'vtt', label: 'VTT', group: 'subtitles' },
];

const CODECS: ReadonlyArray<{ id: VideoExportCodec; label: string; format: VideoExportFormat; hint: string }> = [
  { id: 'h264', label: 'H.264', format: 'mp4', hint: '兼容性最好' },
  { id: 'hevc', label: 'HEVC (H.265)', format: 'mp4', hint: '同画质文件更小' },
  { id: 'av1', label: 'AV1', format: 'mp4', hint: '压缩率最高，较新的设备才能播放' },
  { id: 'vp9', label: 'VP9', format: 'webm', hint: '网页常用' },
];

const RESOLUTIONS: ReadonlyArray<{ id: string; label: string; short?: number }> = [
  { id: 'project', label: '与项目相同' },
  { id: '2160', label: '4K (2160p)', short: 2160 },
  { id: '1440', label: '2K (1440p)', short: 1440 },
  { id: '1080', label: '1080p', short: 1080 },
  { id: '720', label: '720p', short: 720 },
  { id: '480', label: '480p', short: 480 },
  { id: 'custom', label: '自定义' },
];

const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const;

const QUALITIES: ReadonlyArray<{ id: VideoExportQuality | 'custom'; label: string }> = [
  { id: 'draft', label: '草稿' },
  { id: 'standard', label: '标准' },
  { id: 'high', label: '高清' },
  { id: 'custom', label: '自定义码率' },
];

export interface ExportAudioOptions {
  ducking: boolean;
  loudness: boolean;
  duckable: boolean;
  onDucking: (on: boolean) => void;
  onLoudness: (on: boolean) => void;
}

/** Roughly what the encoder aims for: 1080p30 at standard quality is about 6.2 Mbps (D's bits-per-pixel defaults). */
function estimateKbps(size: { width: number; height: number }, fps: number, quality: VideoExportQuality) {
  let { width, height } = size;
  if (quality === 'draft' && Math.min(width, height) > 720) {
    const scale = 720 / Math.min(width, height);
    width *= scale;
    height *= scale;
  }
  const factor = quality === 'draft' ? 0.8 : quality === 'high' ? 2 : 1;
  return Math.round(((width * height * fps * 6200) / (1920 * 1080 * 30)) * factor);
}

/** A size of the project's shape whose short side is `short`, in even pixels. */
function sizeFor(project: { width: number; height: number }, short: number) {
  const scale = short / Math.min(project.width, project.height);
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(project.width), height: even(project.height) };
}

export function ExportDialog({
  project,
  inOut,
  playheadUs,
  audio,
  busy,
  onClose,
  onStart,
}: {
  project: VideoProjectDetail;
  inOut: InOut;
  playheadUs: number;
  audio: ExportAudioOptions;
  busy: boolean;
  onClose: () => void;
  onStart: (request: VideoExportRequest) => Promise<void>;
}) {
  const { t } = useI18n();
  const [engine, setEngine] = useState<VideoEngineState | null>(null);
  const [format, setFormat] = useState<VideoExportFormat>('mp4');
  const [codec, setCodec] = useState<VideoExportCodec>('h264');
  const [resolution, setResolution] = useState('project');
  const [custom, setCustom] = useState({ width: project.width, height: project.height });
  const [fps, setFps] = useState<number | 'project'>('project');
  const [quality, setQuality] = useState<VideoExportQuality | 'custom'>('standard');
  const [bitrate, setBitrate] = useState(12_000);
  const hasRange = inOut.inUs !== undefined || inOut.outUs !== undefined;
  const [range, setRange] = useState<'all' | 'inout'>(hasRange ? 'inout' : 'all');
  const [path, setPath] = useState<string | null>(null);
  const [attach, setAttach] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void window.aelion
      ?.videoEngineState?.()
      .then((state) => live && setEngine(state))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const group = FORMATS.find((item) => item.id === format)!.group;
  const supported = (id: VideoExportCodec) => (engine ? engine.codecs[id] !== false : id === 'h264' || id === 'vp9');
  const codecs = CODECS.filter((item) => item.format === format);
  const hasCaptions = project.tracks.some(
    (track) =>
      track.clips.some((clip) => clip.kind === 'caption') || (track.kind === 'caption' && track.clips.length > 0),
  );
  const formatAvailable = (id: VideoExportFormat) =>
    (id !== 'srt' && id !== 'vtt') || hasCaptions
      ? !engine?.supportedExportFormats?.length || engine.supportedExportFormats.includes(id)
      : false;
  useEffect(() => {
    const options = CODECS.filter((item) => item.format === format && supported(item.id));
    if (options.length && !options.some((item) => item.id === codec)) setCodec(options[0]!.id);
    setPath(null);
  }, [format, engine]);

  const size = useMemo(() => {
    if (resolution === 'project') return { width: project.width, height: project.height };
    if (resolution === 'custom') return custom;
    return sizeFor(project, Number(resolution));
  }, [resolution, custom, project]);
  const rangeUs =
    range === 'inout' && hasRange
      ? { startUs: inOut.inUs ?? 0, endUs: inOut.outUs ?? project.durationUs }
      : { startUs: 0, endUs: project.durationUs };
  const moving = group === 'video' || group === 'gif';

  const chooseFolder = async () => {
    try {
      const chosen = await window.aelion.videoChooseExportPath({ projectId: project.id, format });
      if (chosen) setPath(chosen);
    } catch (err) {
      setError(previewErrorText(err));
    }
  };

  const start = async () => {
    setStarting(true);
    setError('');
    const request: VideoExportRequest = {
      projectId: project.id,
      format,
      attachToChat: attach,
      ...(path ? { outputPath: path } : {}),
      ...(group === 'still' ? { timeUs: Math.round(playheadUs) } : {}),
      ...(group === 'video' ? { codec } : {}),
      ...(moving && quality !== 'custom' ? { quality } : {}),
      ...(group === 'video' && quality === 'custom' ? { videoBitrateKbps: Math.round(bitrate) } : {}),
      ...((moving || group === 'still') && resolution !== 'project' ? size : {}),
      ...(moving && fps !== 'project' ? { fps } : {}),
      ...(group !== 'still' && range === 'inout' && hasRange
        ? { rangeStartUs: rangeUs.startUs, rangeEndUs: rangeUs.endUs }
        : {}),
    };
    try {
      await onStart(request);
      onClose();
    } catch (err) {
      setError(previewErrorText(err));
    } finally {
      setStarting(false);
    }
  };

  const frameRateShown = fps === 'project' ? project.fps : fps;
  const kbps = group === 'video' ? (quality === 'custom' ? bitrate : estimateKbps(size, frameRateShown, quality)) : 0;
  const summary = [
    moving || group === 'still' ? `${size.width}×${size.height}` : '',
    kbps ? t('约 {mbps} Mbps', { mbps: (kbps / 1000).toFixed(1) }) : '',
    moving ? `${fps === 'project' ? Number(project.fps.toFixed(3)) : fps} fps` : '',
    group === 'video' ? CODECS.find((item) => item.id === codec)?.label : '',
    group !== 'still'
      ? formatTimecode(rangeUs.endUs - rangeUs.startUs, project.fps)
      : formatTimecode(playheadUs, project.fps),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <StudioDialog
      title={t('导出')}
      onClose={onClose}
      width={560}
      footer={
        <>
          <span className="vs-dialog-summary">{summary}</span>
          <button type="button" className="vc-btn" onClick={onClose}>
            {t('取消')}
          </button>
          <button type="button" className="vc-btn is-ink" disabled={starting || busy} onClick={() => void start()}>
            {starting ? <i className="vc-spinner" aria-hidden="true" /> : null}
            {t('开始导出')}
          </button>
        </>
      }
    >
      <div className="vs-form">
        <div className="vs-form-row">
          <span className="vs-form-label">{t('格式')}</span>
          <div className="vs-format-grid" role="radiogroup" aria-label={t('格式')}>
            {FORMATS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={format === item.id}
                disabled={!formatAvailable(item.id)}
                onClick={() => setFormat(item.id)}
              >
                <b>{item.label}</b>
                <small>
                  {t(
                    item.group === 'video'
                      ? '视频'
                      : item.group === 'gif'
                        ? '动图'
                        : item.group === 'audio'
                          ? '音频'
                          : item.group === 'still'
                            ? '静帧'
                            : '字幕',
                  )}
                </small>
              </button>
            ))}
          </div>
          {group === 'gif' && (
            <small className="vs-form-hint">{t('GIF 最大 480 像素宽、每秒 12 帧，适合短循环')}</small>
          )}
          {!hasCaptions && <small className="vs-form-hint">{t('项目里有字幕时才能导出 SRT 或 VTT')}</small>}
        </div>

        {group === 'video' && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('编码')}</span>
            <div className="vs-form-field">
              <Select
                value={codec}
                aria-label={t('编码')}
                onChange={(event) => setCodec(event.target.value as VideoExportCodec)}
              >
                {codecs.map((item) => (
                  <option key={item.id} value={item.id} disabled={!supported(item.id)}>
                    {item.label}
                    {supported(item.id) ? '' : ` · ${t('此设备不支持')}`}
                  </option>
                ))}
              </Select>
              <small className="vs-form-hint">{t(CODECS.find((item) => item.id === codec)?.hint ?? '')}</small>
            </div>
          </div>
        )}

        {(moving || group === 'still') && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('分辨率')}</span>
            <div className="vs-form-field">
              <Select
                value={resolution}
                aria-label={t('分辨率')}
                onChange={(event) => setResolution(event.target.value)}
              >
                {RESOLUTIONS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.id === 'project'
                      ? `${t(item.label)} (${project.width}×${project.height})`
                      : item.short
                        ? `${t(item.label)} · ${sizeFor(project, item.short).width}×${sizeFor(project, item.short).height}`
                        : t(item.label)}
                  </option>
                ))}
              </Select>
              {resolution === 'custom' && (
                <span className="vs-pair">
                  <NumberInput
                    label={t('宽')}
                    unit="W"
                    min={16}
                    max={8192}
                    value={custom.width}
                    onCommit={(width) => {
                      const even = Math.round(width / 2) * 2;
                      setCustom({ width: even, height: Math.round((even * project.height) / project.width / 2) * 2 });
                    }}
                  />
                  <NumberInput
                    label={t('高')}
                    unit="H"
                    min={16}
                    max={8192}
                    value={custom.height}
                    onCommit={(height) => {
                      const even = Math.round(height / 2) * 2;
                      setCustom({ height: even, width: Math.round((even * project.width) / project.height / 2) * 2 });
                    }}
                  />
                </span>
              )}
            </div>
          </div>
        )}

        {moving && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('帧率')}</span>
            <div className="vs-form-field">
              <Select
                value={String(fps)}
                aria-label={t('帧率')}
                onChange={(event) => setFps(event.target.value === 'project' ? 'project' : Number(event.target.value))}
              >
                <option value="project">{`${t('与项目相同')} (${Number(project.fps.toFixed(3))} fps)`}</option>
                {FRAME_RATES.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate} fps
                  </option>
                ))}
              </Select>
            </div>
          </div>
        )}

        {moving && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('画质')}</span>
            <div className="vs-form-field">
              <Segmented
                label={t('画质')}
                value={quality}
                options={QUALITIES.filter((item) => item.id !== 'custom' || group === 'video').map((item) => ({
                  id: item.id,
                  label: t(item.label),
                }))}
                onChange={setQuality}
              />
              {quality === 'custom' && group === 'video' && (
                <NumberInput
                  label={t('视频码率')}
                  unit="kbps"
                  min={200}
                  max={200_000}
                  step={500}
                  value={bitrate}
                  onCommit={setBitrate}
                  width={120}
                />
              )}
            </div>
          </div>
        )}

        {group !== 'still' && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('范围')}</span>
            <div className="vs-form-field">
              <Segmented
                label={t('范围')}
                value={range}
                options={[
                  { id: 'all', label: t('全部') },
                  { id: 'inout', label: t('入点到出点') },
                ]}
                disabled={!hasRange}
                onChange={setRange}
              />
              <small className="vs-form-hint">
                {hasRange
                  ? `${formatTimecode(rangeUs.startUs, project.fps)} – ${formatTimecode(rangeUs.endUs, project.fps)}`
                  : t('在时间轴上按 I 和 O 设置入点和出点，就可以只导出一段')}
              </small>
            </div>
          </div>
        )}
        {group === 'still' && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('画面')}</span>
            <div className="vs-form-field">
              <span className="vs-prop-value">
                {t('播放头所在的帧 · {time}', { time: formatTimecode(playheadUs, project.fps) })}
              </span>
            </div>
          </div>
        )}

        {(group === 'video' || group === 'audio') && (
          <div className="vs-form-row">
            <span className="vs-form-label">{t('声音')}</span>
            <div className="vs-form-field">
              <label className="vs-check">
                <Switch
                  checked={audio.ducking}
                  label={t('有人声时压低背景音乐')}
                  disabled={busy || (!audio.ducking && !audio.duckable)}
                  onChange={audio.onDucking}
                />
                <span>{t('有人声时压低背景音乐')}</span>
              </label>
              <label className="vs-check">
                <Switch
                  checked={audio.loudness}
                  label={t('统一响度（-14 LUFS）')}
                  disabled={busy}
                  onChange={audio.onLoudness}
                />
                <span>{t('统一响度（-14 LUFS）')}</span>
              </label>
              <small className="vs-form-hint">
                {audio.duckable || audio.ducking
                  ? t('导出时处理，预览播放时听不出差别。')
                  : t('导出时处理。背景音乐轨道和人声轨道上都有片段时，才能压低背景音乐。')}
              </small>
            </div>
          </div>
        )}

        <div className="vs-form-row">
          <span className="vs-form-label">{t('保存到')}</span>
          <div className="vs-form-field">
            <span className="vs-path">
              <span title={path ?? undefined}>{path ?? t('默认位置（项目的导出文件夹）')}</span>
              <button type="button" className="vc-btn is-sm" onClick={() => void chooseFolder()}>
                {t('选择…')}
              </button>
            </span>
            <label className="vs-check">
              <Switch checked={attach} label={t('导出完成后作为附件发送')} onChange={setAttach} />
              <span>{t('导出完成后作为附件发送')}</span>
            </label>
          </div>
        </div>
        {error && <p className="vs-form-error">{error}</p>}
      </div>
    </StudioDialog>
  );
}
