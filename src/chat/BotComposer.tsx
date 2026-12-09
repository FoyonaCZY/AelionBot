import { fileMentionText, type MentionFile } from '../../shared/chat/file-mentions';
import type { MessageReply } from '../../shared/chat/message-replies';
import { MessageQuote } from './MessageQuote';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Bot, BotMention } from '../../shared/types/core';
import { soulSummary } from '../../shared/chat/bot-soul';
import { ContextUsageIndicator } from '../app/ContextUsageIndicator';
import type { ContextOverview } from '../../shared/chat/context-overview';
import type { RequestMetrics } from '../../shared/chat/request-metrics';
import type { ModelRequestStatus } from '../../shared/types/model-request-status';
import { LiveTps } from './LiveTps';
import { PermissionModePicker } from '../settings/PermissionModePicker';
import type { HostPermissionMode } from '../../shared/types/permission-types';
import { ComposerTools } from './ComposerTools';
import { WORK_COMMANDS, workCommand, type WorkMode } from '../../shared/types/work-types';
import { AttachmentList } from '../files/Attachments';
import {
  ATTACHMENT_LIMITS,
  type Attachment,
  type AttachmentScope,
  type DroppedAttachment,
} from '../../shared/types/attachment-types';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { Presence } from '../ui/Presence';
import { CompanionGlyph } from '../bots/CompanionCard';
import { botIdentity, normalizeBotAvatarStyle, type BotPalette } from '../../shared/chat/bot-colors';
import { botAvatarDataUrl } from '../bots/bot-avatar';
import { useI18n } from '../i18n';
import { PreviewAnnotationChips } from '../preview/PreviewAnnotationChips';
import { useVoiceInput } from '../speech/use-voice-input';
import { useSpeechAvailable } from '../speech/speech-availability';
import { WIDGET_PROMPT_EVENT } from './MessageVisual';
import '../speech/speech.css';

export interface ComposerDraft {
  reply?: MessageReply;
  /** The message this draft was taken back from to edit; setting it puts the caret at the end of the text. */
  restoredFrom?: string;
  text: string;
  mentions: BotMention[];
  attachments?: Attachment[];
}
const empty: ComposerDraft = { text: '', mentions: [] };
function chipStyle(value?: string) {
  try {
    return value && value.length <= 256 ? normalizeBotAvatarStyle(JSON.parse(value)) : undefined;
  } catch {
    return undefined;
  }
}
function paintChip(node: HTMLElement, palette: BotPalette) {
  node.dataset.botColor = palette.color;
  if (palette.avatarStyle) node.dataset.botAvatarStyle = JSON.stringify(palette.avatarStyle);
  else delete node.dataset.botAvatarStyle;
  const face = node.querySelector<HTMLElement>('.mention-avatar');
  if (face) {
    face.style.backgroundColor = '';
    face.style.backgroundImage = `url("${botAvatarDataUrl(palette)}")`;
  }
}
function read(root: Node): ComposerDraft {
  let text = '';
  const mentions: BotMention[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent || '';
      return;
    }
    if (node instanceof HTMLElement && node.dataset.botId) {
      const name = node.dataset.botName || '',
        start = text.length,
        avatarStyle = chipStyle(node.dataset.botAvatarStyle);
      text += `@${name}`;
      mentions.push({
        id: node.dataset.botId,
        name,
        color: node.dataset.botColor || '#858b95',
        ...(avatarStyle ? { avatarStyle } : {}),
        start,
        end: text.length,
      });
      return;
    }
    if (node instanceof HTMLBRElement) {
      if (!node.dataset.caretPlaceholder) text += '\n';
      return;
    }
    if (
      node instanceof HTMLElement &&
      ['DIV', 'P'].includes(node.tagName) &&
      node !== root &&
      text &&
      !text.endsWith('\n')
    )
      text += '\n';
    node.childNodes.forEach(visit);
  };
  visit(root);
  return { text, mentions };
}
function selectionOffset(root: HTMLElement) {
  const selection = getSelection();
  if (!selection?.rangeCount || !root.contains(selection.focusNode)) return undefined;
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(selection.focusNode!, selection.focusOffset);
  return read(range.cloneContents()).text.length;
}
function position(root: HTMLElement, offset: number): [Node, number] {
  let left = offset,
    found: [Node, number] | undefined;
  const visit = (node: Node) => {
    if (found) return;
    if (node instanceof HTMLElement && node.dataset.botId) {
      const length = (node.dataset.botName || '').length + 1;
      if (left <= length) {
        const index = Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode);
        found = [node.parentNode!, index + (left ? 1 : 0)];
      } else left -= length;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      if (left <= (node.textContent?.length || 0)) found = [node, left];
      else left -= node.textContent?.length || 0;
      return;
    }
    if (node instanceof HTMLBRElement) {
      if (node.dataset.caretPlaceholder) return;
      if (left <= 1) {
        const index = Array.from(node.parentNode!.childNodes).indexOf(node);
        found = [node.parentNode!, index + (left ? 1 : 0)];
      } else left--;
      return;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return found || [root, root.childNodes.length];
}
function chip(mention: BotMention) {
  const node = document.createElement('span');
  node.className = 'bot-mention';
  node.contentEditable = 'false';
  node.dataset.botId = mention.id;
  node.dataset.botName = mention.name;
  node.dataset.botColor = mention.color;
  const face = document.createElement('span');
  face.className = 'mention-avatar';
  face.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.textContent = `@${mention.name}`;
  node.append(face, name);
  paintChip(node, mention);
  return node;
}
export function BotComposer({
  bot,
  bots,
  draft = empty,
  running,
  onChange,
  onSend,
  onStop,
  attachmentScope,
  workspaceDir,
  permissionMode,
  contextOverview,
  contextCapacity,
  requestMetrics,
  liveRequest,
  contextControl,
  designSessionId,
  placeholder,
  onTeach,
}: {
  placeholder?: string;
  designSessionId?: string;
  contextControl?: ReactNode;
  onTeach?: () => void;
  contextOverview?: ContextOverview;
  contextCapacity?: number;
  requestMetrics?: RequestMetrics;
  /** The model request now streaming, for the live speed beside the context ring. */
  liveRequest?: ModelRequestStatus;
  bot: Pick<Bot, 'id' | 'name'>;
  bots: Bot[];
  draft?: ComposerDraft;
  running: boolean;
  attachmentScope?: AttachmentScope;
  workspaceDir?: string;
  permissionMode?: HostPermissionMode;
  onChange: (draft: ComposerDraft) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null),
    editor = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    last = useRef(''),
    composing = useRef(false),
    sendRef = useRef(onSend);
  sendRef.current = onSend;
  const draftRef = useRef(draft),
    changeRef = useRef(onChange),
    uploadCount = useRef(0),
    uploadChain = useRef(Promise.resolve());
  draftRef.current = draft;
  changeRef.current = onChange;
  const [focused, setFocused] = useState(false),
    [commandHidden, setCommandHidden] = useState(false),
    [commandActive, setCommandActive] = useState(0);
  const commands =
    focused && !commandHidden && /^\/[a-z]*$/i.test(draft.text)
      ? WORK_COMMANDS.filter((command) => command.name.startsWith(draft.text.slice(1).toLowerCase()))
      : [];
  const [uploading, setUploading] = useState(0),
    [uploadError, setUploadError] = useState(''),
    [dragging, setDragging] = useState(false),
    [directories, setDirectories] = useState<DroppedAttachment[]>([]);
  const importRevision = useRef(0);
  const scope: AttachmentScope = attachmentScope || { kind: 'bot', id: bot.id },
    hasContent = Boolean(draft.text.trim() || draft.attachments?.length);
  useEffect(() => {
    importRevision.current++;
    uploadCount.current = 0;
    uploadChain.current = Promise.resolve();
    setUploading(0);
    setUploadError('');
    setDirectories([]);
    return () => {
      importRevision.current++;
    };
  }, [scope.kind, scope.id, scope.sessionId]);

  sendRef.current = () => {
    setUploadError('');
    onSend();
  };
  const update = (next: ComposerDraft) => {
    draftRef.current = next;
    changeRef.current(next);
  };
  const ingest = (operation: (isCurrent: () => boolean) => Promise<Attachment[]>) => {
    const revision = importRevision.current,
      isCurrent = () => revision === importRevision.current;
    uploadCount.current++;
    setUploading(uploadCount.current);
    setUploadError('');
    uploadChain.current = uploadChain.current
      .then(async () => {
        if (!isCurrent()) return;
        const added = await operation(isCurrent);
        if (!isCurrent()) return;
        const latest = draftRef.current,
          files = [...new Map([...(latest.attachments || []), ...added].map((file) => [file.id, file])).values()];
        if (files.length > ATTACHMENT_LIMITS.count) throw Error(t('每条消息最多附加 10 个文件'));
        if (files.reduce((total, file) => total + file.size, 0) > ATTACHMENT_LIMITS.totalBytes)
          throw Error(t('附件总大小不能超过 250 MB'));
        update({ ...latest, attachments: files });
      })
      .catch((error) => {
        if (isCurrent()) {
          const text = (error as Error).message.replace(/^Error invoking remote method '[^']+': Error: /, '');
          setUploadError(
            /could not be found|not readable|ENOENT|EISDIR|NotFoundError/.test(text)
              ? t('无法读取选中的文件，请确认文件仍在原位置后重新选择。')
              : text,
          );
        }
      })
      .finally(() => {
        if (isCurrent()) {
          uploadCount.current--;
          setUploading(uploadCount.current);
        }
      });
  };
  const receiveEntries = async (entries: DroppedAttachment[], isCurrent: () => boolean) => {
    if (!isCurrent()) return [];
    const folders = entries.filter((entry) => entry.kind === 'directory');
    if (folders.length)
      setDirectories((current) => [...new Map([...current, ...folders].map((entry) => [entry.id, entry])).values()]);
    const ids = entries.filter((entry) => entry.kind === 'file').map((entry) => entry.id);
    return ids.length ? (await window.aelion.applyAttachmentDrop({ scope, ids, action: 'attach' })).attachments : [];
  };
  const importFiles = (files: File[]) => {
    if (files.length > 10) {
      setUploadError(t('一次最多拖入 10 个文件或文件夹'));
      return;
    }
    ingest(async (isCurrent) => {
      const prepared = await window.aelion.prepareAttachmentDrop({ scope, files });
      if (!isCurrent()) return [];
      const virtual = prepared.virtualIndexes.map((index) => files[index]);
      if (virtual.some((file) => file.size > ATTACHMENT_LIMITS.fileBytes)) throw Error(t('单个附件不能超过 100 MB'));
      if (virtual.reduce((sum, file) => sum + file.size, 0) > ATTACHMENT_LIMITS.totalBytes)
        throw Error(t('附件总大小不能超过 250 MB'));
      const uploaded = virtual.length
        ? await window.aelion.importAttachments({
            scope,
            files: await Promise.all(
              virtual.map(async (file) => ({
                name: file.name || t('粘贴图片.png'),
                bytes: new Uint8Array(await file.arrayBuffer()),
              })),
            ),
          })
        : [];
      return [...uploaded, ...(await receiveEntries(prepared.entries, isCurrent))];
    });
  };
  const attachDirectory = (entry: DroppedAttachment) =>
    ingest(async (isCurrent) => {
      const result = await window.aelion.applyAttachmentDrop({ scope, ids: [entry.id], action: 'attach' });
      if (isCurrent()) setDirectories((current) => current.filter((item) => item.id !== entry.id));
      return result.attachments;
    });
  const [query, setQuery] = useState<{ start: number; end: number; text: string }>(),
    [active, setActive] = useState(0);
  const id = useId();
  const botOptions = query
    ? bots
        .filter(
          (item) =>
            item.id !== bot.id &&
            `${item.name} ${soulSummary(item.soul)}`.toLowerCase().includes(query.text.toLowerCase()),
        )
        .slice(0, 10)
    : [];
  const [fileOptions, setFileOptions] = useState<MentionFile[]>([]),
    [fileSearchError, setFileSearchError] = useState(''),
    [filesLoading, setFilesLoading] = useState(false);
  useEffect(() => {
    setFileOptions([]);
    setFileSearchError('');
    if (!query) {
      setFilesLoading(false);
      return;
    }
    let current = true;
    setFilesLoading(true);
    const timer = setTimeout(() => {
      window.aelion
        .searchMentionFiles({ scope, query: query.text, designSessionId })
        .then((result) => {
          if (current) setFileOptions(result.files);
        })
        .catch(() => {
          if (current) setFileSearchError(t('无法搜索文件，请确认工作目录可用。'));
        })
        .finally(() => {
          if (current) setFilesLoading(false);
        });
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query?.text, query?.start, scope.kind, scope.id, workspaceDir, designSessionId]);
  const options: Array<{ kind: 'bot'; bot: Bot } | { kind: 'file'; file: MentionFile }> = [
    ...botOptions.map((bot) => ({ kind: 'bot' as const, bot })),
    ...fileOptions.map((file) => ({ kind: 'file' as const, file })),
  ];
  const refresh = () => {
    const root = editor.current;
    if (!root) return;
    const value = read(root);
    setCommandHidden(false);
    setCommandActive(0);
    last.current = JSON.stringify(value);
    update({ ...draftRef.current, ...value });
    const caret = selectionOffset(root);
    if (caret === undefined || composing.current) {
      setQuery(undefined);
      return;
    }
    const start = Math.max(value.text.lastIndexOf('@', caret - 1), value.text.lastIndexOf('＠', caret - 1)),
      word = value.text.slice(start + 1, caret);
    if (
      start < 0 ||
      /[\s@＠]/.test(word) ||
      word.length > 80 ||
      (value.text[start] === '@' && start > 0 && /[a-zA-Z0-9_.+-]/.test(value.text[start - 1])) ||
      value.mentions.some((mention) => start >= mention.start && start < mention.end)
    ) {
      setQuery(undefined);
      return;
    }
    setActive(0);
    setQuery({ start, end: caret, text: word });
  };
  /** Text from outside the keyboard lands where the caret was, or at the end when the editor had no focus. */
  const place = (text: string) => {
    const root = editor.current;
    if (!root) return;
    if (!root.contains(getSelection()?.anchorNode || null)) {
      root.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    }
    const before = read(root).text;
    insert(before && !/\s$/.test(before) ? ' ' + text : text);
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  /**
   * An answer the person gave in a reply's choices or form: sent at once when nothing is being written here,
   * otherwise placed after the draft, which is not sent behind their back.
   */
  const answerRef = useRef<(text: string) => void>(() => {});
  answerRef.current = (text: string) => {
    const current = draftRef.current;
    if (current.text.trim() || current.attachments?.length) return place(text);
    update({ ...current, text, mentions: [] });
    sendRef.current();
  };
  // A widget in a reply suggests a follow-up; the person reads it here and decides whether to send it.
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail === 'string' && detail) placeRef.current(detail);
      else if (detail && typeof detail === 'object') {
        const { text, send } = detail as { text?: unknown; send?: unknown };
        if (typeof text !== 'string' || !text.trim()) return;
        if (send === true) answerRef.current(text.slice(0, 4000));
        else placeRef.current(text.slice(0, 2000));
      }
    };
    window.addEventListener(WIDGET_PROMPT_EVENT, receive);
    return () => window.removeEventListener(WIDGET_PROMPT_EVENT, receive);
  }, []);
  const voiceInput = useSpeechAvailable('input');
  const voice = useVoiceInput({ onText: place, onError: setUploadError });
  const insert = (text: string) => {
    const root = editor.current,
      selection = getSelection();
    if (!root || !selection?.rangeCount || !root.contains(selection.anchorNode)) return;
    const range = selection.getRangeAt(0),
      atEnd = selectionOffset(root) === read(root).text.length;
    root.querySelectorAll('br[data-caret-placeholder]').forEach((node) => node.remove());
    range.deleteContents();
    const fragment = document.createDocumentFragment(),
      parts = text.split('\n');
    let tail: Text | undefined;
    parts.forEach((part, index) => {
      tail = document.createTextNode(part);
      fragment.append(tail);
      if (index < parts.length - 1) fragment.append(document.createElement('br'));
    });
    range.insertNode(fragment);
    if (atEnd && text.endsWith('\n')) {
      const placeholder = document.createElement('br');
      placeholder.dataset.caretPlaceholder = 'true';
      tail!.after(placeholder);
      range.setStartBefore(placeholder);
    } else range.setStart(tail!, tail!.length);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    refresh();
  };
  const choose = (target: Bot) => {
    const root = editor.current;
    if (!root || !query) return;
    root.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(...position(root, query.start));
    range.setEnd(...position(root, query.end));
    range.deleteContents();
    const space = document.createTextNode(' ');
    range.insertNode(space);
    range.insertNode(chip({ ...botIdentity(target), start: 0, end: 0 }));
    range.setStart(space, 1);
    range.collapse(true);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    refresh();
    setQuery(undefined);
  };
  const chooseOption = (option: (typeof options)[number]) => {
    if (option.kind === 'bot') {
      choose(option.bot);
      return;
    }
    const root = editor.current;
    if (!root || !query) return;
    root.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(...position(root, query.start));
    range.setEnd(...position(root, query.end));
    range.deleteContents();
    const node = document.createTextNode(fileMentionText(option.file) + ' ');
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    refresh();
    setQuery(undefined);
  };
  const chooseCommand = (mode: WorkMode) => {
    const current = draftRef.current,
      old =
        /^\/(?:plan|goal)(?:\s+|$)/i.exec(current.text)?.[0] || (/^\/[a-z]*$/i.test(current.text) ? current.text : ''),
      prefix = '/' + mode + ' ';
    update({
      ...current,
      text: prefix + current.text.slice(old.length),
      mentions: current.mentions
        .filter((m) => m.start >= old.length)
        .map((m) => ({ ...m, start: m.start - old.length + prefix.length, end: m.end - old.length + prefix.length })),
    });
    setCommandHidden(true);
    setQuery(undefined);
    editor.current?.focus({ preventScroll: true });
  };
  const composerPlaceholder = placeholder || t('给 {name} 发消息', { name: bot.name });
  useLayoutEffect(() => {
    const root = editor.current,
      key = JSON.stringify({ text: draft.text, mentions: draft.mentions });
    if (!root || last.current === key) return;
    const focused = document.activeElement === root,
      fragment = document.createDocumentFragment();
    let at = 0;
    for (const mention of draft.mentions) {
      if (mention.start < at || draft.text.slice(mention.start, mention.end) !== `@${mention.name}`) continue;
      fragment.append(document.createTextNode(draft.text.slice(at, mention.start)), chip(mention));
      at = mention.end;
    }
    fragment.append(document.createTextNode(draft.text.slice(at)));
    if (draft.text.endsWith('\n')) {
      const placeholder = document.createElement('br');
      placeholder.dataset.caretPlaceholder = 'true';
      fragment.append(placeholder);
    }
    root.replaceChildren(fragment);
    last.current = key;
    setQuery(undefined);
    if (focused) {
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }, [draft]);
  useEffect(() => {
    if (draft.reply || draft.restoredFrom) {
      const root = editor.current;
      if (!root) return;
      root.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }, [draft.reply?.messageId, draft.restoredFrom]);
  useLayoutEffect(() => {
    for (const node of editor.current?.querySelectorAll<HTMLElement>('[data-bot-id]') || []) {
      const live = bots.find((item) => item.id === node.dataset.botId);
      if (live) paintChip(node, live);
    }
  }, [bots, draft]);
  useEffect(() => {
    const item = list.current?.children[active] as HTMLElement | undefined;
    if (item && list.current) {
      if (item.offsetTop < list.current.scrollTop) list.current.scrollTop = item.offsetTop;
      else if (item.offsetTop + item.offsetHeight > list.current.scrollTop + list.current.clientHeight)
        list.current.scrollTop = item.offsetTop + item.offsetHeight - list.current.clientHeight;
    }
  }, [active]);
  return (
    <div
      ref={root}
      className={`composer mention-composer ${dragging ? 'is-dragging' : ''}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const files = Array.from(event.dataTransfer.files);
        if (files.length) importFiles(files);
      }}
    >
      {draft.reply && (
        <MessageQuote
          reply={draft.reply}
          onCancel={() => {
            update({ ...draftRef.current, reply: undefined });
            editor.current?.focus({ preventScroll: true });
          }}
        />
      )}
      <PreviewAnnotationChips scope={scope} />
      <AttachmentList
        files={draft.attachments}
        compact
        onRemove={(id) =>
          update({ ...draftRef.current, attachments: draftRef.current.attachments?.filter((file) => file.id !== id) })
        }
      />
      {directories.length > 0 && (
        <div className="composer-directory-choices">
          {directories.map((entry) => (
            <div className="composer-directory-choice" key={entry.id}>
              <Icon name="folder" size={17} />
              <strong title={entry.name}>{entry.name}</strong>
              <button type="button" disabled={uploading > 0} onClick={() => attachDirectory(entry)}>
                {t('打包为附件')}
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t('移除文件夹 {name}', { name: entry.name })}
                onClick={() => setDirectories((current) => current.filter((item) => item.id !== entry.id))}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {uploading > 0 && (
        <div className="composer-uploading" role="status">
          {t('正在添加附件…')}
        </div>
      )}
      {uploadError && (
        <div className="composer-attachment-error" role="alert">
          <span>{uploadError}</span>
          <button type="button" aria-label={t('关闭附件错误')} onClick={() => setUploadError('')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      <Presence>
        {commands.length > 0 && (
          <div className="command-picker" role="listbox" id={id + '-commands'} aria-label={t('选择计划或目标')}>
            {commands.map((command, index) => (
              <button
                type="button"
                key={command.name}
                id={id + '-command-' + index}
                role="option"
                aria-selected={index === commandActive}
                className={index === commandActive ? 'active' : ''}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseCommand(command.name)}
              >
                <span className={`composer-menu-icon composer-menu-${command.name}`}>
                  <CompanionGlyph kind={command.name} />
                </span>
                <span className="command-copy">
                  <strong>{t(command.label)}</strong>
                  <small>{t(command.description)}</small>
                </span>
                <code>/{command.name}</code>
              </button>
            ))}
          </div>
        )}
      </Presence>
      <Presence>
        {query && (
          <div ref={list} className="mention-picker" role="listbox" id={id} aria-label={t('选择 Bot 或文件')}>
            {options.map((option, index) => (
              <button
                key={option.kind === 'bot' ? 'bot:' + option.bot.id : 'file:' + option.file.path}
                title={option.kind === 'file' ? option.file.path : undefined}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                className={index === active ? 'active' : ''}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseOption(option)}
              >
                {option.kind === 'bot' ? <Avatar bot={option.bot} size={30} /> : <Icon name="file" size={24} />}
                <span>
                  <strong>{option.kind === 'bot' ? option.bot.name : option.file.relativePath}</strong>
                  <small>
                    {option.kind === 'bot' ? soulSummary(option.bot.soul) || 'Bot' : t('文件引用 · 不复制原文件')}
                  </small>
                </span>
              </button>
            ))}
            {filesLoading && (
              <div className="mention-empty" role="status">
                {t('正在搜索文件…')}
              </div>
            )}
            {fileSearchError && <div className="mention-empty">{fileSearchError}</div>}
            {!options.length && !filesLoading && !fileSearchError && (
              <div className="mention-empty">{t('没有匹配的 Bot 或文件')}</div>
            )}
          </div>
        )}
      </Presence>
      <div
        ref={editor}
        className="composer-editor"
        role="textbox"
        aria-label={composerPlaceholder}
        aria-multiline="true"
        aria-autocomplete="list"
        aria-controls={commands.length ? id + '-commands' : query ? id : undefined}
        aria-expanded={Boolean(query || commands.length)}
        aria-activedescendant={
          commands.length
            ? id + '-command-' + commandActive
            : query && options.length
              ? `${id}-${Math.min(active, options.length - 1)}`
              : undefined
        }
        contentEditable
        suppressContentEditableWarning
        data-placeholder={composerPlaceholder}
        data-empty={!draft.text}
        spellCheck={false}
        onInput={refresh}
        onClick={refresh}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setQuery(undefined);
        }}
        onCompositionStart={() => {
          composing.current = true;
          setQuery(undefined);
        }}
        onCompositionEnd={() => {
          composing.current = false;
          requestAnimationFrame(refresh);
        }}
        onPaste={(event) => {
          event.preventDefault();
          const files = Array.from(event.clipboardData.files),
            text = event.clipboardData.getData('text/plain').slice(0, 32000);
          if (files.length) {
            importFiles(files);
            return;
          }
          if (text && !/^(?:[a-z]:[\\/]|\\\\|file:)/i.test(text)) {
            insert(text);
            return;
          }
          const selection = getSelection(),
            range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
          ingest(async (isCurrent) => {
            const prepared = await window.aelion.prepareAttachmentPaste(scope);
            if (!isCurrent()) return [];
            const files = [...prepared.attachments, ...(await receiveEntries(prepared.entries, isCurrent))];
            if (
              !files.length &&
              !prepared.entries.length &&
              text &&
              range &&
              editor.current?.contains(range.commonAncestorContainer)
            ) {
              const selection = getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
              insert(text);
            }
            return files;
          });
        }}
        onDrop={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (composing.current || event.nativeEvent.isComposing) return;
          if (commands.length) {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setCommandHidden(true);
              return;
            }
            if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
              event.preventDefault();
              setCommandActive((i) => (i + (event.key === 'ArrowDown' ? 1 : -1) + commands.length) % commands.length);
              return;
            }
            if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
              event.preventDefault();
              chooseCommand(commands[commandActive]?.name || commands[0].name);
              return;
            }
          }
          if (query) {
            if (filesLoading && !options.length && (event.key === 'Enter' || event.key === 'Tab')) {
              event.preventDefault();
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setQuery(undefined);
              return;
            }
            if (options.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              setActive((value) => (value + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
              return;
            }
            if (options.length && (event.key === 'Enter' || event.key === 'Tab')) {
              event.preventDefault();
              chooseOption(options[Math.min(active, options.length - 1)]);
              return;
            }
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            if (event.shiftKey) insert('\n');
            else if (
              hasContent &&
              !uploadCount.current &&
              !(workCommand(draft.text) && !workCommand(draft.text)!.objective)
            )
              sendRef.current();
          }
        }}
        onKeyUp={(event) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End', '@', '＠'].includes(event.key)) refresh();
        }}
      />
      <div className="composer-bottom">
        <ComposerTools
          contextControl={contextControl}
          onAttach={() =>
            ingest(async () => {
              const files = await window.aelion.pickAttachments(scope);
              editor.current?.focus({ preventScroll: true });
              return files;
            })
          }
          onCommand={chooseCommand}
          onTeach={onTeach}
        />
        {scope.kind === 'bot' && (
          <>
            <span className="context-usage-slot">
              <LiveTps request={liveRequest} running={running} />
              <ContextUsageIndicator
                overview={contextOverview}
                capacity={contextCapacity}
                metrics={requestMetrics}
                onCompact={
                  designSessionId
                    ? undefined
                    : (focus) =>
                        window.aelion.compactContext({
                          botId: bot.id,
                          focus,
                          ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
                        })
                }
              />
            </span>
            <PermissionModePicker scope={scope} mode={permissionMode} />
          </>
        )}
        {voiceInput && (
          <span className={`composer-voice is-${voice.phase}`}>
            {voice.phase === 'recording' && (
              <>
                <button
                  type="button"
                  className="icon-button composer-voice-cancel"
                  aria-label={t('取消录音')}
                  title={t('取消录音')}
                  onClick={voice.cancel}
                >
                  <Icon name="close" size={14} />
                </button>
                <span className="composer-voice-time" role="timer">
                  {Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, '0')}
                </span>
              </>
            )}
            <button
              type="button"
              className="icon-button composer-voice-button"
              aria-label={
                voice.phase === 'recording'
                  ? t('说完了，转成文字')
                  : voice.phase === 'transcribing'
                    ? t('正在识别…')
                    : t('语音输入')
              }
              title={
                voice.phase === 'recording'
                  ? t('说完了，转成文字')
                  : voice.phase === 'transcribing'
                    ? t('正在识别…')
                    : t('语音输入')
              }
              aria-pressed={voice.phase === 'recording'}
              disabled={voice.phase === 'transcribing'}
              onClick={() => (voice.phase === 'recording' ? voice.finish() : void voice.start())}
            >
              {voice.phase === 'transcribing' ? (
                <span className="composer-voice-spinner" />
              ) : (
                <Icon name="mic" size={18} />
              )}
            </button>
          </span>
        )}
        {running && hasContent && (
          <button className="icon-button" aria-label={t('停止任务')} onClick={onStop}>
            <span className="stop-square" />
          </button>
        )}
        {running && !hasContent ? (
          <button className="send-button" aria-label={t('停止任务')} onClick={onStop}>
            <span className="stop-square" />
          </button>
        ) : (
          <button
            className="send-button"
            aria-label={t('发送消息')}
            disabled={
              !hasContent || uploading > 0 || Boolean(workCommand(draft.text) && !workCommand(draft.text)!.objective)
            }
            onClick={() => sendRef.current()}
          >
            <Icon name="send" />
          </button>
        )}
      </div>
    </div>
  );
}
