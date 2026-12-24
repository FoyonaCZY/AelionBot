import { PreviewToolbar } from './PreviewToolbar';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { PreviewIcon } from './PreviewIcon';
import { previewErrorText } from './preview-utils';
import './pdf-text-layer.css';
import { usePreviewFind, usePreviewRuntime } from './preview-runtime';
import { rememberPage, rememberedPage } from './preview-memory';
import { textIndex, textMatches } from './text-index';
import { paintMatches } from './use-text-find';
import { useWheelZoom } from './use-wheel-zoom';
import { ZoomControl } from './ZoomControl';
import { usePreviewViewport } from './use-preview-viewport';
import { useI18n } from '../i18n';

GlobalWorkerOptions.workerSrc = workerUrl;
function PdfPage({
  pdf,
  page,
  width,
  aspectRatio,
  thumbnail = false,
  onText,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  width: number;
  aspectRatio?: number;
  thumbnail?: boolean;
  /** The words of the page are in place and can be searched. */
  onText?: (layer: HTMLElement) => void;
}) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null),
    text = useRef<HTMLDivElement>(null),
    [error, setError] = useState(''),
    [ratio, setRatio] = useState(16 / 9);
  useEffect(() => {
    let active = true,
      render: RenderTask | undefined,
      layer: TextLayer | undefined;
    setError('');
    void pdf
      .getPage(page)
      .then(async (value) => {
        if (!active || !canvas.current) return;
        const original = value.getViewport({ scale: 1 }),
          viewport = value.getViewport({ scale: width / original.width });
        setRatio(original.width / original.height);
        // Keep the last complete bitmap visible while the next one renders. The
        // canvas never determines layout: its wrapper owns the page dimensions.
        const output = Math.min(devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height))),
          buffer = document.createElement('canvas');
        buffer.width = Math.max(1, Math.ceil(viewport.width * output));
        buffer.height = Math.max(1, Math.ceil(viewport.height * output));
        render = value.render({ canvas: buffer, viewport, transform: [output, 0, 0, output, 0, 0] });
        await render.promise;
        if (!active || !canvas.current) return;
        const el = canvas.current;
        el.width = buffer.width;
        el.height = buffer.height;
        el.getContext('2d')!.drawImage(buffer, 0, 0);
        if (!thumbnail) {
          const content = await value.getTextContent();
          if (!active || !text.current) return;
          text.current.replaceChildren();
          text.current.style.setProperty('--total-scale-factor', String(viewport.scale));
          layer = new TextLayer({ textContentSource: content, container: text.current, viewport });
          await layer.render();
          if (active && text.current) onText?.(text.current);
        }
      })
      .catch((error) => {
        if (active && error?.name !== 'RenderingCancelledException') setError(previewErrorText(error));
      });
    return () => {
      active = false;
      render?.cancel();
      layer?.cancel();
    };
  }, [pdf, page, width, thumbnail]);
  return (
    <div className="fp-pdf-page" style={{ width, aspectRatio: aspectRatio ?? ratio }}>
      {error ? (
        <p role="alert">
          {t('此页显示失败：')}
          {error}
        </p>
      ) : (
        <>
          <canvas ref={canvas} aria-label={t('第 {page} 页', { page })} />
          {!thumbnail && <div ref={text} className="textLayer" />}
        </>
      )}
    </div>
  );
}
function Thumbnail({
  pdf,
  page,
  current,
  onSelect,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  current: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLButtonElement>(null),
    [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '150px' },
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (current) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  return (
    <button
      ref={ref}
      className="fp-thumbnail"
      aria-label={t('跳转到第 {page} 页', { page })}
      aria-current={current ? 'page' : undefined}
      onClick={onSelect}
    >
      {visible ? <PdfPage pdf={pdf} page={page} width={112} thumbnail /> : <span className="fp-thumb-placeholder" />}
      <span>{page}</span>
    </button>
  );
}
export default function PdfPreview({
  id,
  src,
  name,
  slides,
}: {
  id: string;
  src: string;
  name: string;
  slides: boolean;
}) {
  const { t } = useI18n(),
    runtime = usePreviewRuntime(),
    [sizing, setSizing] = useState<'width' | 'fit'>(slides ? 'fit' : 'width');
  const padding = 24;
  const [pdf, setPdf] = useState<PDFDocumentProxy>(),
    [error, setError] = useState(''),
    [page, setPage] = useState(1),
    [input, setInput] = useState('1'),
    [outline, setOutline] = useState(false),
    [zoom, setZoom] = useState<number | null>(null),
    [pageSize, setPageSize] = useState({ width: 960, height: 540 });
  const stage = useRef<HTMLDivElement>(null),
    room = usePreviewViewport(stage, Boolean(pdf), padding);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | undefined>(undefined);
  useEffect(() => {
    let active = true;
    setError('');
    const data = Uint8Array.from(atob(src.slice(src.indexOf(',') + 1)), (c) => c.charCodeAt(0));
    const assets = import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : new URL('./pdf-assets/', document.baseURI).href;
    const task = getDocument({
      data,
      cMapUrl: assets + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: assets + 'standard_fonts/',
      wasmUrl: assets + 'wasm/',
    });
    task.onPassword = () => {
      if (active) setError(t('此文档需要密码，请保存原文件后打开。'));
    };
    task.promise
      .then((value) => {
        if (!active) return;
        // The page it was left on, also when a new version of the file is loaded.
        const at = Math.min(value.numPages, rememberedPage(id) || 1);
        setPage(at);
        setInput(String(at));
        setPdf(value);
      })
      .catch((error) => {
        if (active) setError(previewErrorText(error));
      });
    return () => {
      active = false;
      void task.destroy();
    };
  }, [src]);
  useEffect(() => {
    let active = true;
    if (pdf)
      void pdf
        .getPage(page)
        .then((value) => {
          if (active) {
            const view = value.getViewport({ scale: 1 });
            setPageSize({ width: view.width, height: view.height });
          }
        })
        .catch((error) => {
          if (active) setError(previewErrorText(error));
        });
    return () => {
      active = false;
    };
  }, [pdf, page]);
  // Scrolling on past the end of a page turns it.
  const fromBelow = useRef(false),
    turned = useRef(0);
  const turn = (event: React.WheelEvent<HTMLElement>) => {
    const el = event.currentTarget,
      down = event.deltaY > 0;
    if (!pdf || event.ctrlKey || event.metaKey || Math.abs(event.deltaY) < 4) return;
    if (down ? el.scrollTop + el.clientHeight < el.scrollHeight - 2 : el.scrollTop > 1) {
      turned.current = event.timeStamp;
      return;
    }
    if (event.timeStamp - turned.current < 350 || (down ? page === pdf.numPages : page === 1)) return;
    turned.current = event.timeStamp;
    fromBelow.current = !down;
    go(page + (down ? 1 : -1));
  };
  const go = (value: number) => {
    if (!pdf) return;
    const next = Math.max(1, Math.min(pdf.numPages, Math.trunc(value) || 1));
    setPage(next);
    rememberPage(id, next);
    setInput(String(next));
    stage.current?.scrollTo(0, 0);
  };
  const ratioX = room.width / pageSize.width,
    ratioY = room.height / pageSize.height;
  const fit = sizing === 'width' ? ratioX : Math.min(ratioX, ratioY),
    scale = zoom ?? fit,
    width = Math.max(1, pageSize.width * scale),
    canPan = slides && (width > room.width + 1 || pageSize.height * scale > room.height + 1);
  useWheelZoom(stage, scale, setZoom, { min: 0.25, max: 4, ready: Boolean(pdf) });
  // Ctrl+F reads every page once, then goes from match to match across them.
  const texts = useRef<Promise<string[]>>(undefined),
    hits = useRef<{ query: string; list: Array<{ page: number; nth: number }>; at: number }>({
      query: '',
      list: [],
      at: -1,
    }),
    layer = useRef<HTMLElement>(undefined);
  useEffect(() => {
    texts.current = undefined;
  }, [pdf]);
  const pageTexts = () =>
    (texts.current ??= Promise.all(
      Array.from({ length: pdf!.numPages }, async (_, i) => {
        const content = await (await pdf!.getPage(i + 1)).getTextContent();
        return content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
      }),
    ));
  const paintPage = () => {
    const { query, list, at } = hits.current;
    if (!query || !layer.current?.isConnected) {
      paintMatches([]);
      return;
    }
    const index = textIndex(layer.current),
      ranges = textMatches(index.text, query).map(({ from, to }) => index.range(from, to));
    paintMatches(ranges, list[at]?.page === page ? Math.min(list[at].nth, ranges.length - 1) : -1);
  };
  const paintRef = useRef(paintPage);
  paintRef.current = paintPage;
  useEffect(() => () => paintMatches([]), []);
  usePreviewFind(async (query, step) => {
    if (!pdf) return;
    if (!query.trim()) {
      hits.current = { query: '', list: [], at: -1 };
      runtime?.found(undefined);
    } else if (!step || query !== hits.current.query) {
      hits.current = { query, list: [], at: -1 };
      const pages = await pageTexts();
      if (hits.current.query !== query) return;
      const list = pages.flatMap((text, i) => textMatches(text, query).map((_, nth) => ({ page: i + 1, nth })));
      hits.current = {
        query,
        list,
        at: Math.max(
          0,
          list.findIndex((hit) => hit.page >= page),
        ),
      };
    } else if (hits.current.list.length)
      hits.current.at = (hits.current.at + step + hits.current.list.length) % hits.current.list.length;
    const { list, at } = hits.current;
    if (query.trim()) runtime?.found({ active: list.length ? at + 1 : 0, total: list.length });
    if (list[at] && list[at].page !== page) go(list[at].page);
    else paintRef.current();
  });
  useLayoutEffect(() => {
    const el = stage.current;
    if (el && zoom === null) {
      el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2;
      el.scrollTop = fromBelow.current ? el.scrollHeight : 0;
    }
    fromBelow.current = false;
  }, [sizing, zoom, width, page, room.width, room.height]);
  if (error)
    return (
      <div className="fp-state" role="alert">
        <strong>{t('文档暂时无法显示')}</strong>
        <p>{error}</p>
      </div>
    );
  if (!pdf)
    return (
      <div className="fp-state" role="status">
        <span className="fp-loading" />
        <p>{t('正在读取页面…')}</p>
      </div>
    );
  return (
    <>
      <PreviewToolbar>
        <div className="fp-tools">
          <button
            aria-label={t('页面缩略图')}
            title={t('页面缩略图')}
            aria-pressed={outline}
            onClick={() => setOutline(!outline)}
          >
            <PreviewIcon name="pages" />
          </button>
          <button aria-label={t('上一页')} title={t('上一页')} disabled={page === 1} onClick={() => go(page - 1)}>
            <PreviewIcon name="left" />
          </button>
          <input
            className="fp-page-input"
            aria-label={t('页码')}
            inputMode="numeric"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onBlur={() => go(Number(input))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') go(Number(input));
            }}
          />
          <span className="fp-page-total">/ {pdf.numPages}</span>
          <button
            aria-label={t('下一页')}
            title={t('下一页')}
            disabled={page === pdf.numPages}
            onClick={() => go(page + 1)}
          >
            <PreviewIcon name="right" />
          </button>
        </div>
        <ZoomControl
          scale={scale}
          min={0.25}
          max={4}
          fits={[
            { value: 'width', label: t('适应宽度') },
            { value: 'fit', label: t('整页') },
          ]}
          fit={zoom === null ? sizing : undefined}
          onZoom={setZoom}
          onFit={(value) => {
            setSizing(value as 'width' | 'fit');
            setZoom(null);
          }}
        />
      </PreviewToolbar>
      <div className="fp-pdf-layout">
        {outline && (
          <nav className="fp-thumbnails" aria-label={t('页面缩略图')}>
            {Array.from({ length: pdf.numPages }, (_, i) => (
              <Thumbnail key={i + 1} pdf={pdf} page={i + 1} current={page === i + 1} onSelect={() => go(i + 1)} />
            ))}
          </nav>
        )}
        <div className="fp-pdf-viewport" data-preview-page={page}>
          <div
            ref={stage}
            className={`fp-pdf-stage ${canPan ? 'can-pan' : ''}`}
            tabIndex={0}
            onWheel={turn}
            onPointerDown={(event) => {
              if (!canPan || event.button !== 0) return;
              event.preventDefault();
              drag.current = {
                x: event.clientX,
                y: event.clientY,
                left: event.currentTarget.scrollLeft,
                top: event.currentTarget.scrollTop,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (start) {
                event.currentTarget.scrollLeft = start.left - (event.clientX - start.x);
                event.currentTarget.scrollTop = start.top - (event.clientY - start.y);
              }
            }}
            onPointerUp={() => {
              drag.current = undefined;
            }}
            onPointerCancel={() => {
              drag.current = undefined;
            }}
            aria-label={t('{name}，使用左右方向键翻页', { name })}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight' || event.key === 'PageDown') {
                event.preventDefault();
                go(page + 1);
              }
              if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
                event.preventDefault();
                go(page - 1);
              }
            }}
          >
            <div
              className="fp-pdf-space"
              style={{
                minWidth: width + padding * 2,
                minHeight: Math.max(room.height, pageSize.height * scale) + padding * 2,
              }}
            >
              <PdfPage
                pdf={pdf}
                page={page}
                width={width}
                aspectRatio={pageSize.width / pageSize.height}
                onText={(value) => {
                  layer.current = value;
                  paintRef.current();
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
