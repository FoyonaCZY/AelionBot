import { useState } from 'react';
import type { ArtifactPreview } from '../../shared/types/core';
import { CodePreview } from './CodePreview';
import { MarkdownPreview } from './MarkdownPreview';
import { PreviewIcon } from './PreviewIcon';
import { PreviewToolbar } from './PreviewToolbar';
import { SheetPreview } from './SheetPreview';
import { previewFormat, previewHtml } from './preview-utils';
import { useI18n } from '../i18n';

/** Text files: a reader for Markdown, a sheet for CSV, and lines of source for the rest. */
export function DocumentPreview({
  id,
  value,
  before,
  name,
  onRendered,
  onSeen,
}: {
  id: string;
  value: ArtifactPreview;
  /** What it showed when it was last on screen, if that was different. */
  before?: ArtifactPreview;
  name: string;
  /** For the source of a page that cannot be edited: goes back to the page. */
  onRendered?: () => void;
  onSeen?: () => void;
}) {
  const { t } = useI18n(),
    [source, setSource] = useState(Boolean(onRendered)),
    content = value.content || '';
  if (value.kind === 'markdown')
    return <MarkdownPreview id={id} content={content} before={before?.content} onSeen={onSeen} />;
  if (['csv', 'tsv'].includes(previewFormat(name)))
    return <SheetPreview id={id} content={content} before={before?.content} onSeen={onSeen} />;
  const html = value.kind === 'html';
  return (
    <>
      {html && (
        <PreviewToolbar>
          <div className="fp-tools">
            <button type="button" onClick={() => (onRendered ? onRendered() : setSource(!source))}>
              <PreviewIcon name={source ? 'eye' : 'code'} />
              {source ? t('预览') : t('源码')}
            </button>
          </div>
        </PreviewToolbar>
      )}
      {html && !source ? (
        <iframe className="fp-web-frame" title={name} sandbox="" srcDoc={previewHtml(content)} />
      ) : (
        <CodePreview id={id} content={content} before={before?.content} name={name} onSeen={onSeen} />
      )}
    </>
  );
}
