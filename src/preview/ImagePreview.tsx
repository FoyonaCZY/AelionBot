import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import { PreviewToolbar } from './PreviewToolbar';
import { usePreviewViewport } from './use-preview-viewport';
import { useWheelZoom } from './use-wheel-zoom';
import { ZoomControl } from './ZoomControl';

const MIN = 0.1,
  MAX = 8;
export function ImagePreview({
  src,
  before,
  name,
}: {
  src: string;
  /** The picture this file held when it was last on screen, to compare with. */
  before?: string;
  name: string;
}) {
  const { t } = useI18n(),
    [sizing, setSizing] = useState<'width' | 'fit'>('fit'),
    [zoom, setZoom] = useState<number | null>(null),
    [size, setSize] = useState({ width: 0, height: 0 }),
    [error, setError] = useState(false),
    [comparing, setComparing] = useState(false),
    [split, setSplit] = useState(50);
  const viewport = useRef<HTMLDivElement>(null),
    frame = useRef<HTMLDivElement>(null),
    drag = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined),
    room = usePreviewViewport(viewport, true, 0);
  useEffect(() => setError(false), [src]);
  useEffect(() => {
    if (!before) setComparing(false);
  }, [before]);
  const fit = size.width
      ? sizing === 'width'
        ? room.width / size.width
        : Math.min(1, (room.width - 48) / size.width, (room.height - 48) / size.height)
      : 1,
    scale = Math.max(0.01, zoom ?? fit),
    box = size.width ? { width: size.width * scale, height: size.height * scale } : undefined;
  useWheelZoom(viewport, scale, setZoom, { min: MIN, max: MAX, plain: true });
  const slide = (clientX: number) => {
    const rect = frame.current?.getBoundingClientRect();
    if (rect) setSplit(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
  };
  return (
    <>
      <PreviewToolbar>
        <ZoomControl
          scale={scale}
          min={MIN}
          max={MAX}
          fits={[
            { value: 'fit', label: t('适应窗口') },
            { value: 'width', label: t('适应宽度') },
          ]}
          fit={zoom === null ? sizing : undefined}
          onZoom={setZoom}
          onFit={(value) => {
            setSizing(value as 'width' | 'fit');
            setZoom(null);
          }}
        />
        {before && (
          <div className="fp-tools">
            <button type="button" aria-pressed={comparing} onClick={() => setComparing(!comparing)}>
              <PreviewIcon name="compare" />
              {t('对比上一版')}
            </button>
          </div>
        )}
        {size.width > 0 && (
          <span className="fp-image-size">
            {size.width} × {size.height}
          </span>
        )}
      </PreviewToolbar>
      <div
        className="fp-image-stage"
        ref={viewport}
        tabIndex={0}
        aria-label={t('图片画布，可滚动或拖动查看')}
        onDoubleClick={() => setZoom(zoom === null ? 1 : null)}
        onPointerDown={(event) => {
          if (event.button !== 0 || !viewport.current) return;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: viewport.current.scrollLeft,
            top: viewport.current.scrollTop,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = drag.current,
            el = viewport.current;
          if (start && el) {
            el.scrollLeft = start.left - (event.clientX - start.x);
            el.scrollTop = start.top - (event.clientY - start.y);
          }
        }}
        onPointerUp={() => (drag.current = undefined)}
        onPointerCancel={() => (drag.current = undefined)}
      >
        {error ? (
          <div className="fp-state">{t('这张图片暂时无法显示，可以保存原文件后查看。')}</div>
        ) : (
          <div className="fp-image-space" style={{ minWidth: box?.width, minHeight: box?.height }}>
            <div ref={frame} className="fp-image-frame" style={box}>
              <img
                src={src}
                alt={name}
                draggable={false}
                onError={() => setError(true)}
                onLoad={(event) =>
                  setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
                }
              />
              {comparing && before && (
                <>
                  <img
                    className="fp-image-before"
                    src={before}
                    alt={t('上一版')}
                    draggable={false}
                    style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                  />
                  <span className="fp-image-tag is-before">{t('上一版')}</span>
                  <span className="fp-image-tag is-now">{t('现在')}</span>
                  <div
                    className="fp-image-split"
                    role="slider"
                    tabIndex={0}
                    aria-label={t('对比上一版')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(split)}
                    style={{ left: split + '%' }}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                      if (event.currentTarget.hasPointerCapture(event.pointerId)) slide(event.clientX);
                    }}
                    onKeyDown={(event) => {
                      const by = { ArrowLeft: -2, ArrowRight: 2 }[event.key];
                      if (!by) return;
                      event.preventDefault();
                      event.stopPropagation();
                      setSplit((value) => Math.max(0, Math.min(100, value + by)));
                    }}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
