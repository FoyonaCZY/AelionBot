import { useEffect, useState } from 'react';
import { Icon } from '../ui/Icon';
import { FileKindIcon, fileSize } from './FileAppearance';
import { previewErrorText } from '../preview/preview-utils';
import { useI18n } from '../i18n';
import type { WorkspaceDirectory, WorkspaceFileEntry } from '../../shared/preview/workspace-files';
import './workspace-file-tree.css';

function Branch({
  botId,
  path,
  activePath,
  onOpen,
  revision,
  depth = 0,
}: {
  botId: string;
  path: string;
  activePath?: string;
  onOpen: (file: WorkspaceFileEntry) => void;
  revision: number;
  depth?: number;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<WorkspaceDirectory>(),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setData(undefined);
    setError('');
    Promise.resolve()
      .then(() => window.aelion.listWorkspaceDirectory({ botId, path }))
      .then((value) => {
        if (active) setData(value);
      })
      .catch((reason) => {
        if (active) setError(previewErrorText(reason));
      });
    return () => {
      active = false;
    };
  }, [botId, path, revision, retry]);
  if (error)
    return (
      <div className="wft-state" role="alert">
        {error}
        <button onClick={() => setRetry((v) => v + 1)}>{t('重试')}</button>
      </div>
    );
  if (!data)
    return (
      <div className="wft-state" role="status">
        {t('正在读取…')}
      </div>
    );
  return (
    <ul className="wft-list">
      {data.entries.map((entry) => (
        <Entry
          key={entry.path}
          entry={entry}
          botId={botId}
          activePath={activePath}
          onOpen={onOpen}
          revision={revision}
          depth={depth}
        />
      ))}
      {!data.entries.length && <li className="wft-state">{t('空文件夹')}</li>}
      {data.truncated && <li className="wft-state">{t('此目录仅显示前 500 项')}</li>}
    </ul>
  );
}
function Entry({
  entry,
  botId,
  activePath,
  onOpen,
  revision,
  depth,
}: {
  entry: WorkspaceFileEntry;
  botId: string;
  activePath?: string;
  onOpen: (file: WorkspaceFileEntry) => void;
  revision: number;
  depth: number;
}) {
  const directory = entry.kind === 'directory',
    contains = Boolean(activePath?.startsWith(entry.path + '/'));
  const [open, setOpen] = useState(contains);
  useEffect(() => {
    if (contains) setOpen(true);
  }, [contains]);
  return (
    <li>
      <button
        type="button"
        className={`wft-entry ${activePath === entry.path ? 'is-current' : ''}`}
        style={{ paddingLeft: 10 + Math.min(depth, 12) * 14 }}
        aria-expanded={directory ? open : undefined}
        aria-current={!directory && activePath === entry.path ? 'page' : undefined}
        title={entry.path}
        onClick={() => (directory ? setOpen((v) => !v) : onOpen(entry))}
      >
        <span className={`wft-chevron ${open ? 'is-open' : ''}`}>{directory && <Icon name="arrow" size={11} />}</span>
        {directory ? <Icon name="folder" size={15} /> : <FileKindIcon name={entry.name} size={15} />}
        <span className="wft-name">{entry.name}</span>
      </button>
      {directory && open && (
        <Branch
          botId={botId}
          path={entry.path}
          activePath={activePath}
          onOpen={onOpen}
          revision={revision}
          depth={depth + 1}
        />
      )}
    </li>
  );
}
export function WorkspaceFileTree({
  botId,
  root = '',
  list,
  activePath,
  onOpen,
}: {
  botId: string;
  /** Shows one folder instead of the whole workspace: a design task's files live on this computer. */
  root?: string;
  /** Every file under `root`, for the search. */
  list?: () => Promise<Array<{ name: string; path: string; size: number }>>;
  activePath?: string;
  onOpen: (file: WorkspaceFileEntry) => void;
}) {
  const { t } = useI18n();
  const [revision, setRevision] = useState(0),
    [query, setQuery] = useState(''),
    [files, setFiles] = useState<Array<{ name: string; path: string; size: number }>>(),
    [error, setError] = useState('');
  const word = query.trim().toLowerCase(),
    searching = Boolean(word);
  // The tree only holds the folders that were opened; a search asks for every file once.
  useEffect(() => {
    if (!searching) return;
    let live = true;
    setError('');
    (list ? list() : window.aelion.listFiles(botId)).then(
      (value) => live && setFiles(value),
      (reason) => live && setError(previewErrorText(reason)),
    );
    return () => {
      live = false;
    };
  }, [botId, revision, searching]);
  const matches = files?.filter((file) => file.path.toLowerCase().includes(word)).slice(0, 100);
  return (
    <div className="workspace-file-tree">
      <header>
        <span>{t('工作目录')}</span>
        <button
          type="button"
          aria-label={t('刷新目录')}
          title={t('刷新目录')}
          onClick={() => setRevision((v) => v + 1)}
        >
          <Icon name="restart" size={15} />
        </button>
      </header>
      <label className="wft-search">
        <Icon name="search" size={14} />
        <input
          type="text"
          value={query}
          placeholder={t('查找文件')}
          aria-label={t('查找文件')}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !query) return;
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
          }}
        />
      </label>
      {searching && (
        <ul className="wft-list">
          {error ? (
            <li className="wft-state" role="alert">
              {error}
            </li>
          ) : !matches ? (
            <li className="wft-state" role="status">
              {t('正在读取…')}
            </li>
          ) : matches.length ? (
            matches.map((file) => (
              <li key={file.path}>
                <button
                  type="button"
                  className={`wft-entry ${activePath === file.path ? 'is-current' : ''}`}
                  aria-current={activePath === file.path ? 'page' : undefined}
                  title={file.path + ' · ' + fileSize(file.size)}
                  onClick={() => onOpen({ ...file, kind: 'file' } as WorkspaceFileEntry)}
                >
                  <FileKindIcon name={file.name} size={15} />
                  <span className="wft-name">
                    {file.name}
                    {file.path.includes('/') && <small>{file.path.slice(0, file.path.lastIndexOf('/'))}</small>}
                  </span>
                </button>
              </li>
            ))
          ) : (
            <li className="wft-state">{t('没有找到文件')}</li>
          )}
        </ul>
      )}
      <nav aria-label={t('工作目录文件结构')} hidden={searching}>
        <Branch
          key={botId + root}
          botId={botId}
          path={root}
          activePath={activePath}
          onOpen={onOpen}
          revision={revision}
        />
      </nav>
    </div>
  );
}
