import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Bot } from '../../shared/types/core';
import {
  VAULT_ACCESS_POLICIES,
  VAULT_CATEGORIES,
  type VaultAccessPolicy,
  type VaultAuditEntry,
  type VaultBinding,
  type VaultCategory,
  type VaultFieldKind,
  type VaultItemMeta,
  type VaultItemWriteInput,
  type VaultOverview,
  type VaultSshImportResult,
} from '../../shared/types/vault-types';
import { CATEGORY_DEFAULT_POLICY, isValidVaultFieldKey, normalizeSlug } from '../../shared/vault-refs';
import {
  VAULT_BINDING_LABELS,
  VAULT_CATEGORY_LABELS,
  VAULT_POLICY_LABELS,
  VAULT_SINK_LABELS,
} from '../../shared/chat/activity';
import { Avatar } from '../ui/Avatar';
import { Icon } from '../ui/Icon';
import { Presence } from '../ui/Presence';
import { Select } from '../ui/Select';
import { ipcErrorText } from '../ui/ipc-error';
import { useI18n } from '../i18n';
import { useListMotion } from '../ui/motion';
import { useCollapse } from '../ui/use-collapse';
import { SettingsEmpty, SettingsSearch } from './SettingsWindow';
import './vault-settings.css';

interface FieldPreset {
  key: string;
  label: string;
  kind: VaultFieldKind;
  placeholder?: string;
}

const CATEGORY_PRESETS: Record<VaultCategory, readonly FieldPreset[]> = {
  login: [
    { key: 'username', label: '用户名', kind: 'text', placeholder: 'alice' },
    { key: 'email', label: '邮箱', kind: 'email', placeholder: 'name@example.com' },
    { key: 'password', label: '密码', kind: 'password' },
    { key: 'totpSecret', label: '两步验证密钥 (TOTP)', kind: 'totp', placeholder: 'Base32' },
    { key: 'recoveryCodes', label: '备用恢复码', kind: 'password' },
  ],
  contact: [
    { key: 'fullName', label: '姓名', kind: 'text' },
    { key: 'email', label: '邮箱', kind: 'email' },
    { key: 'phone', label: '手机号', kind: 'phone' },
    { key: 'addressLine1', label: '详细地址 1', kind: 'text' },
    { key: 'addressLine2', label: '详细地址 2', kind: 'text' },
    { key: 'city', label: '城市', kind: 'text' },
    { key: 'state', label: '省 / 州', kind: 'text' },
    { key: 'postalCode', label: '邮政编码', kind: 'text' },
    { key: 'country', label: '国家 / 地区', kind: 'text' },
    { key: 'company', label: '公司 / 组织', kind: 'text' },
  ],
  card: [
    { key: 'cardholderName', label: '持卡人姓名', kind: 'text' },
    { key: 'cardNumber', label: '卡号', kind: 'card_number' },
    { key: 'expMonth', label: '到期月', kind: 'text', placeholder: 'MM' },
    { key: 'expYear', label: '到期年', kind: 'text', placeholder: 'YYYY' },
    { key: 'expiry', label: '有效期', kind: 'text', placeholder: 'MM/YY' },
    { key: 'cvv', label: '安全码 (CVV)', kind: 'cvv' },
    { key: 'billingAddress', label: '账单地址', kind: 'text' },
    { key: 'billingPostalCode', label: '账单邮编', kind: 'text' },
  ],
  ssh_key: [
    { key: 'privateKey', label: '私钥', kind: 'multiline_key' },
    { key: 'passphrase', label: '私钥口令', kind: 'password' },
    { key: 'publicKey', label: '公钥', kind: 'text' },
    { key: 'username', label: '用户名', kind: 'text', placeholder: 'git / root' },
    { key: 'host', label: '主机地址', kind: 'text', placeholder: 'github.com' },
    { key: 'port', label: '端口', kind: 'text', placeholder: '22' },
  ],
  api_key: [
    { key: 'apiKey', label: 'API Key', kind: 'password' },
    { key: 'apiSecret', label: 'API Secret', kind: 'password' },
    { key: 'baseUrl', label: '接口地址', kind: 'text', placeholder: 'https://api.example.com' },
    { key: 'orgId', label: '组织 ID', kind: 'text' },
    { key: 'headerName', label: '请求头名称', kind: 'text', placeholder: 'Authorization' },
  ],
  secret: [{ key: 'value', label: '机密值', kind: 'password' }],
};

const FIELD_LABEL_BY_KEY: Record<string, string> = Object.values(CATEGORY_PRESETS)
  .flat()
  .reduce<Record<string, string>>((acc, item) => {
    if (!acc[item.key]) acc[item.key] = item.label;
    return acc;
  }, {});

FIELD_LABEL_BY_KEY.totp = '动态验证码';

const FIELD_KIND_LABELS: Record<VaultFieldKind, string> = {
  text: '文本',
  email: '邮箱',
  phone: '电话',
  password: '密码 / 密钥',
  card_number: '银行卡号',
  cvv: '安全码',
  totp: 'TOTP 密钥',
  multiline_key: '多行私钥',
};

const AUDIT_ACTION_LABELS: Record<VaultAuditEntry['action'], string> = {
  save: '新增',
  update: '更新',
  delete: '删除',
  use: '使用',
  denied: '已拒绝',
  reveal: '查看明文',
};

const AUDIT_DECISION_LABELS: Record<NonNullable<VaultAuditEntry['decision']>, string> = {
  auto: '自动放行',
  'user-once': '本次允许',
  'user-run': '任务内允许',
  denied: '已拒绝',
};

const BINDING_EXAMPLES: Record<VaultBinding['kind'], string> = {
  domain: 'github.com',
  host: 'prod.example.com',
  app: 'Google Chrome',
  mcp: 'github',
};

const CATEGORY_ICONS: Record<VaultCategory, string> = {
  login: 'user',
  contact: 'contact',
  card: 'card',
  ssh_key: 'terminal',
  api_key: 'code',
  secret: 'key',
};

/** What kind of item it is, as a small coloured tile. */
function VaultGlyph({ category }: { category: VaultCategory }) {
  return (
    <span className={`vault-glyph is-${category}`} aria-hidden="true">
      <Icon name={CATEGORY_ICONS[category]} size={17} />
    </span>
  );
}

const REVEAL_TTL_SECONDS = 30;
const BINDING_KINDS: ReadonlyArray<VaultBinding['kind']> = ['domain', 'host', 'app', 'mcp'];
const FIELD_KINDS: ReadonlyArray<VaultFieldKind> = [
  'text',
  'password',
  'email',
  'phone',
  'card_number',
  'cvv',
  'totp',
  'multiline_key',
];

interface EditorFieldRow {
  key: string;
  label?: string;
  kind: VaultFieldKind;
  placeholder?: string;
  existingPreview?: string;
  isCustom?: boolean;
}

interface EditorState {
  existing?: VaultItemMeta;
  category: VaultCategory;
  title: string;
  slug: string;
  notes: string;
  tagsText: string;
  rows: EditorFieldRow[];
  values: Record<string, string>;
  deletedKeys: string[];
  importTokens: Record<string, string>;
  sshImport?: VaultSshImportResult;
  bindings: VaultBinding[];
  policy: VaultAccessPolicy;
  botIds?: string[];
  allowInAutomation: boolean;
}

function buildRowsForCategory(category: VaultCategory, existing?: VaultItemMeta): EditorFieldRow[] {
  const presets = CATEGORY_PRESETS[category];
  const presetMap = new Map(presets.map((p) => [p.key, p]));
  const existingMap = new Map((existing?.fields || []).filter((f) => !f.derived).map((f) => [f.key, f]));
  const rows: EditorFieldRow[] = [];

  for (const preset of presets) {
    const match = existingMap.get(preset.key);
    rows.push({
      key: preset.key,
      label: match?.label || preset.label,
      kind: match?.kind || preset.kind,
      placeholder: preset.placeholder,
      ...(match ? { existingPreview: match.preview } : {}),
    });
  }
  for (const field of existing?.fields || []) {
    if (field.derived || presetMap.has(field.key)) continue;
    rows.push({
      key: field.key,
      label: field.label || FIELD_LABEL_BY_KEY[field.key],
      kind: field.kind,
      existingPreview: field.preview,
      isCustom: true,
    });
  }
  return rows;
}

function createEditorState(item?: VaultItemMeta): EditorState {
  const category = item?.category || 'login';
  return {
    existing: item,
    category,
    title: item?.title || '',
    slug: item?.slug || '',
    notes: item?.notes || '',
    tagsText: item?.tags.join(', ') || '',
    rows: buildRowsForCategory(category, item),
    values: {},
    deletedKeys: [],
    importTokens: {},
    bindings: item?.bindings.map((b) => ({ ...b })) || [],
    policy: item?.policy || CATEGORY_DEFAULT_POLICY[category],
    botIds: item?.botIds?.length ? [...item.botIds] : undefined,
    allowInAutomation: category === 'card' ? false : Boolean(item?.allowInAutomation),
  };
}

function isSensitiveFieldKind(kind: VaultFieldKind) {
  return kind === 'password' || kind === 'card_number' || kind === 'cvv' || kind === 'totp' || kind === 'multiline_key';
}

function VaultItemDialog({
  editor,
  bots,
  available,
  onClose,
  onSaved,
  onNotify,
}: {
  editor: EditorState;
  bots: Bot[];
  available: boolean;
  onClose: () => void;
  onSaved: (saved: VaultItemMeta) => void;
  onNotify: (message: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<EditorState>(editor);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [showInputPlain, setShowInputPlain] = useState<Record<string, boolean>>({});
  const [revealed, setRevealed] = useState<Record<string, string> | null>(null);
  const [revealSeconds, setRevealSeconds] = useState(0);
  const [customKey, setCustomKey] = useState('');
  const [customKind, setCustomKind] = useState<VaultFieldKind>('text');
  const [customValue, setCustomValue] = useState('');
  const [addingCustom, setAddingCustom] = useState(false);
  const revealedTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const revealEpochRef = useRef(0);

  const clearRevealed = useCallback(() => {
    revealEpochRef.current += 1;
    clearInterval(revealedTimer.current);
    revealedTimer.current = undefined;
    setRevealed(null);
    setRevealSeconds(0);
  }, []);

  const clearSensitiveAndClose = useCallback(() => {
    clearRevealed();
    setShowInputPlain({});
    setDraft((prev) => ({ ...prev, values: {}, importTokens: {}, sshImport: undefined }));
    setAddingCustom(false);
    setCustomKey('');
    setCustomKind('text');
    setCustomValue('');
    onClose();
  }, [clearRevealed, onClose]);

  useEffect(() => {
    setDraft(editor);
    setBusy(false);
    setError('');
    setShowInputPlain({});
    clearRevealed();
    setAddingCustom(false);
    setCustomKey('');
    setCustomKind('text');
    setCustomValue('');
  }, [editor, clearRevealed]);

  // Clear any revealed plaintext and re-mask input eyes on unmount, window blur, tab hide, or Escape.
  useEffect(() => {
    const onBlur = () => {
      clearRevealed();
      setShowInputPlain({});
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        clearRevealed();
        setShowInputPlain({});
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        clearSensitiveAndClose();
      }
    };
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('keydown', onKeyDown, true);
      clearRevealed();
    };
  }, [clearRevealed, clearSensitiveAndClose]);

  useEffect(() => {
    if (!copiedKey) return;
    const timer = setTimeout(() => setCopiedKey(''), 1800);
    return () => clearTimeout(timer);
  }, [copiedKey]);

  const handleCategoryChange = (nextCategory: VaultCategory) => {
    const nextRows = buildRowsForCategory(nextCategory, draft.existing);
    const keepKeys = new Set(nextRows.map((row) => row.key));
    const nextValues: Record<string, string> = {};
    for (const [key, val] of Object.entries(draft.values)) {
      if (keepKeys.has(key) || draft.rows.some((r) => r.key === key && r.isCustom)) {
        nextValues[key] = val;
      }
    }
    const customRows = draft.rows.filter((r) => r.isCustom && !keepKeys.has(r.key));
    setDraft({
      ...draft,
      category: nextCategory,
      rows: [...nextRows, ...customRows],
      values: nextValues,
      policy: nextCategory === 'card' ? 'always-ask' : CATEGORY_DEFAULT_POLICY[nextCategory],
      allowInAutomation: nextCategory === 'card' ? false : draft.allowInAutomation,
    });
  };

  const revealPlaintext = async () => {
    if (!draft.existing || busy || !available) return;
    const epoch = revealEpochRef.current;
    setBusy(true);
    setError('');
    try {
      const fields = await window.aelion.vaultReveal(draft.existing.id);
      if (revealEpochRef.current !== epoch) return;
      clearInterval(revealedTimer.current);
      setRevealed(fields);
      setRevealSeconds(REVEAL_TTL_SECONDS);
      const deadline = Date.now() + REVEAL_TTL_SECONDS * 1000;
      revealedTimer.current = setInterval(() => {
        const remaining = Math.ceil((deadline - Date.now()) / 1000);
        if (remaining <= 0) {
          clearRevealed();
        } else {
          setRevealSeconds(remaining);
        }
      }, 1000);
    } catch (err) {
      if (revealEpochRef.current === epoch) setError(ipcErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const importSshKey = async () => {
    if (busy || !available) return;
    setBusy(true);
    setError('');
    try {
      const result = await window.aelion.vaultImportSshKey();
      if (!result) return;
      setDraft((prev) => {
        const nextValues = { ...prev.values };
        delete nextValues.privateKey;
        if (result.publicKey && !nextValues.publicKey) {
          nextValues.publicKey = result.publicKey;
        }
        return {
          ...prev,
          title: prev.title.trim() ? prev.title : result.fileName,
          values: nextValues,
          deletedKeys: prev.deletedKeys.filter((k) => k !== 'privateKey'),
          importTokens: { ...prev.importTokens, privateKey: result.token },
          sshImport: result,
        };
      });
    } catch (err) {
      setError(ipcErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const addCustomField = () => {
    const trimmedKey = customKey.trim();
    if (!trimmedKey || !isValidVaultFieldKey(trimmedKey) || trimmedKey === 'totp') {
      setError(t('字段名需以字母开头，仅含字母、数字、下划线或连字符（不能为 totp）'));
      return;
    }
    if (draft.rows.some((row) => row.key === trimmedKey)) {
      setError(t('已存在同名字段「{key}」', { key: trimmedKey }));
      return;
    }
    setError('');
    const kind = customKind;
    setDraft((prev) => ({
      ...prev,
      rows: [...prev.rows, { key: trimmedKey, kind, isCustom: true }],
      values: customValue ? { ...prev.values, [trimmedKey]: customValue } : prev.values,
      deletedKeys: prev.deletedKeys.filter((k) => k !== trimmedKey),
    }));
    setCustomKey('');
    setCustomKind('text');
    setCustomValue('');
    setAddingCustom(false);
  };

  const removeFieldRow = (key: string) => {
    setDraft((prev) => {
      const nextValues = { ...prev.values };
      delete nextValues[key];
      const nextTokens = { ...prev.importTokens };
      delete nextTokens[key];
      const hadExisting = prev.existing?.fields.some((f) => f.key === key);
      return {
        ...prev,
        rows: prev.rows.filter((row) => row.key !== key),
        values: nextValues,
        importTokens: nextTokens,
        sshImport: key === 'privateKey' ? undefined : prev.sshImport,
        deletedKeys: hadExisting && !prev.deletedKeys.includes(key) ? [...prev.deletedKeys, key] : prev.deletedKeys,
      };
    });
  };

  const submit = async () => {
    if (busy || !available) return;
    const title = draft.title.trim();
    if (!title) {
      setError(t('请填写条目标题'));
      return;
    }
    if (draft.botIds !== undefined && draft.botIds.length === 0) {
      setError(t('请至少选择一个 Bot，或开启“所有 Bot 都可以用”'));
      return;
    }
    const fields: Record<string, string | null> = {};
    const fieldKinds: Record<string, VaultFieldKind> = {};
    for (const row of draft.rows) {
      fieldKinds[row.key] = row.kind;
      const val = draft.values[row.key];
      if (typeof val === 'string' && val.length > 0 && !draft.importTokens[row.key]) {
        fields[row.key] = val;
      }
    }
    for (const key of draft.deletedKeys) {
      if (!Object.hasOwn(fields, key) && !draft.importTokens[key]) {
        fields[key] = null;
      }
    }
    const hasAnyInput =
      Object.values(fields).some((v) => typeof v === 'string' && v.length > 0) ||
      Object.keys(draft.importTokens).length > 0;
    if (!draft.existing && !hasAnyInput) {
      setError(t('请至少填写一个字段内容'));
      return;
    }

    const tags = draft.tagsText
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean);
    const bindings = draft.bindings
      .map((b) => ({ kind: b.kind, value: b.value.trim() }))
      .filter((b) => b.value.length > 0);
    const payload: VaultItemWriteInput = {
      ...(draft.existing ? { id: draft.existing.id } : {}),
      ...(draft.slug.trim() ? { slug: draft.slug.trim() } : {}),
      category: draft.category,
      title,
      notes: draft.notes.trim(),
      tags,
      bindings,
      fields,
      fieldKinds,
      ...(Object.keys(draft.importTokens).length ? { importTokens: draft.importTokens } : {}),
      policy: draft.category === 'card' ? 'always-ask' : draft.policy,
      botIds: draft.botIds ?? [],
      allowInAutomation: draft.category === 'card' ? false : draft.allowInAutomation,
    };

    setBusy(true);
    setError('');
    try {
      const saved = await window.aelion.vaultSave(payload);
      clearRevealed();
      setShowInputPlain({});
      setDraft((prev) => ({ ...prev, values: {}, importTokens: {}, sshImport: undefined }));
      setAddingCustom(false);
      setCustomKey('');
      setCustomKind('text');
      setCustomValue('');
      onNotify(draft.existing ? t('保险库条目已更新') : t('已保存到保险库'));
      onSaved(saved);
    } catch (err) {
      setError(ipcErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const slugHint = normalizeSlug(draft.slug || draft.title, draft.category);
  const isCard = draft.category === 'card';
  const hasExisting = Boolean(draft.existing);

  return (
    <div
      className="modal-backdrop vault-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) clearSensitiveAndClose();
      }}
    >
      <section
        className="modal vault-editor"
        role="dialog"
        aria-modal="true"
        aria-label={hasExisting ? t('编辑保险库条目') : t('新增保险库条目')}
      >
        <header>
          <h2>{hasExisting ? t('编辑保险库条目') : t('新增保险库条目')}</h2>
          <button
            type="button"
            className="icon-button"
            aria-label={t('关闭对话框')}
            disabled={busy}
            onClick={clearSensitiveAndClose}
          >
            <Icon name="close" size={18} />
          </button>
        </header>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="vault-editor-scroll">
            <div className="vault-kinds" role="radiogroup" aria-label={t('分类')}>
              {VAULT_CATEGORIES.map((category) => (
                <button
                  key={category}
                  type="button"
                  role="radio"
                  aria-checked={draft.category === category}
                  disabled={busy}
                  onClick={() => handleCategoryChange(category)}
                >
                  <VaultGlyph category={category} />
                  <span>{t(VAULT_CATEGORY_LABELS[category])}</span>
                </button>
              ))}
            </div>

            <div className="vault-group">
              <div className="vault-row">
                <label htmlFor="vault-title">{t('标题')}</label>
                <input
                  id="vault-title"
                  type="text"
                  autoFocus
                  maxLength={120}
                  disabled={busy}
                  placeholder={t('例如：GitHub 个人账号')}
                  value={draft.title}
                  onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                />
              </div>
              <div className="vault-row">
                <label htmlFor="vault-notes">{t('用途')}</label>
                <input
                  id="vault-notes"
                  type="text"
                  maxLength={300}
                  disabled={busy}
                  placeholder={t('例如：日常开发与代码托管账号')}
                  value={draft.notes}
                  onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                />
              </div>
              <div className="vault-row">
                <label htmlFor="vault-slug">{t('引用名')}</label>
                <input
                  id="vault-slug"
                  className="is-code"
                  type="text"
                  maxLength={64}
                  disabled={busy}
                  spellCheck={false}
                  placeholder={slugHint}
                  value={draft.slug}
                  onChange={(event) => setDraft({ ...draft, slug: event.target.value })}
                />
              </div>
              <div className="vault-row">
                <label htmlFor="vault-tags">{t('标签')}</label>
                <input
                  id="vault-tags"
                  type="text"
                  maxLength={120}
                  disabled={busy}
                  placeholder={t('可选，逗号分隔')}
                  value={draft.tagsText}
                  onChange={(event) => setDraft({ ...draft, tagsText: event.target.value })}
                />
              </div>
            </div>

            <div className="vault-group-head">
              <h3>{t('凭据与字段')}</h3>
              {draft.category === 'ssh_key' && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy || !available}
                  onClick={() => void importSshKey()}
                >
                  <Icon name="folder" size={14} />
                  {t('从本地文件导入私钥')}
                </button>
              )}
              {hasExisting && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy || !available}
                  onClick={() => (revealed ? clearRevealed() : void revealPlaintext())}
                >
                  <Icon name={revealed ? 'eyeOff' : 'eye'} size={14} />
                  {revealed ? t('隐藏明文 · {seconds} 秒', { seconds: revealSeconds }) : t('查看明文')}
                </button>
              )}
            </div>

            <div className="vault-group">
              {draft.rows.map((row) => {
                const sensitive = isSensitiveFieldKind(row.kind);
                const isPlainShown = Boolean(showInputPlain[row.key]);
                const revealedValue = revealed?.[row.key];
                const isPrivateKeyToken = row.key === 'privateKey' && Boolean(draft.importTokens.privateKey);
                const fieldLabel = row.label ? t(row.label) : row.key;
                const placeholder = row.existingPreview
                  ? t('{preview} · 留空不变', { preview: row.existingPreview })
                  : row.placeholder;

                return (
                  <div className={`vault-row ${row.kind === 'multiline_key' ? 'is-tall' : ''}`} key={row.key}>
                    <label htmlFor={`vault-field-${row.key}`} title={row.key}>
                      {fieldLabel}
                    </label>
                    <div className="vault-row-control">
                      <div className="vault-row-input">
                        {row.kind === 'multiline_key' ? (
                          <textarea
                            id={`vault-field-${row.key}`}
                            className="is-code"
                            rows={3}
                            spellCheck={false}
                            autoComplete="off"
                            disabled={busy || isPrivateKeyToken}
                            placeholder={
                              isPrivateKeyToken
                                ? t('已从本地文件导入，保存时直接加密写入')
                                : placeholder || ['-----BEGIN', 'OPENSSH', 'PRIVATE', 'KEY-----'].join(' ')
                            }
                            value={draft.values[row.key] || ''}
                            onChange={(event) => {
                              const nextVal = event.target.value;
                              setDraft((prev) => {
                                const nextTokens = { ...prev.importTokens };
                                delete nextTokens[row.key];
                                return {
                                  ...prev,
                                  values: { ...prev.values, [row.key]: nextVal },
                                  deletedKeys:
                                    nextVal.length > 0
                                      ? prev.deletedKeys.filter((k) => k !== row.key)
                                      : prev.deletedKeys,
                                  importTokens: nextTokens,
                                  sshImport: row.key === 'privateKey' ? undefined : prev.sshImport,
                                };
                              });
                            }}
                          />
                        ) : (
                          <input
                            id={`vault-field-${row.key}`}
                            type={sensitive && !isPlainShown ? 'password' : 'text'}
                            autoComplete="off"
                            spellCheck={false}
                            disabled={busy}
                            placeholder={placeholder}
                            value={draft.values[row.key] || ''}
                            onChange={(event) => {
                              const nextVal = event.target.value;
                              setDraft((prev) => ({
                                ...prev,
                                values: { ...prev.values, [row.key]: nextVal },
                                deletedKeys:
                                  nextVal.length > 0 ? prev.deletedKeys.filter((k) => k !== row.key) : prev.deletedKeys,
                              }));
                            }}
                          />
                        )}
                        {sensitive && row.kind !== 'multiline_key' && (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={isPlainShown ? t('隐藏输入') : t('显示输入')}
                            title={isPlainShown ? t('隐藏输入') : t('显示输入')}
                            onClick={() => setShowInputPlain((prev) => ({ ...prev, [row.key]: !prev[row.key] }))}
                          >
                            <Icon name={isPlainShown ? 'eyeOff' : 'eye'} size={15} />
                          </button>
                        )}
                        {(row.existingPreview || row.isCustom) && (
                          <button
                            type="button"
                            className="icon-button is-danger"
                            aria-label={t('移除字段 {name}', { name: fieldLabel })}
                            title={t('移除字段 {name}', { name: fieldLabel })}
                            disabled={busy}
                            onClick={() => removeFieldRow(row.key)}
                          >
                            <Icon name="trash" size={15} />
                          </button>
                        )}
                      </div>
                      {row.key === 'privateKey' && draft.sshImport && (
                        <div className="vault-row-note">
                          <span>
                            {draft.sshImport.fileName} · {draft.sshImport.preview}
                            {draft.sshImport.encrypted ? ` · ${t('受口令保护')}` : ''}
                          </span>
                          <button
                            type="button"
                            className="text-button"
                            disabled={busy}
                            onClick={() =>
                              setDraft((prev) => {
                                const nextTokens = { ...prev.importTokens };
                                delete nextTokens.privateKey;
                                return { ...prev, importTokens: nextTokens, sshImport: undefined };
                              })
                            }
                          >
                            {t('清除')}
                          </button>
                        </div>
                      )}
                      {revealedValue !== undefined && (
                        <div className="vault-row-note is-plain">
                          <code>{revealedValue}</code>
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => {
                              void navigator.clipboard.writeText(revealedValue).then(() => setCopiedKey(row.key));
                            }}
                          >
                            {copiedKey === row.key ? t('已复制') : t('复制')}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              {addingCustom ? (
                <div className="vault-custom">
                  <input
                    type="text"
                    className="is-code"
                    autoFocus
                    aria-label={t('字段键名（如 token）')}
                    placeholder={t('字段键名（如 token）')}
                    value={customKey}
                    spellCheck={false}
                    maxLength={48}
                    disabled={busy}
                    onChange={(event) => setCustomKey(event.target.value)}
                  />
                  <Select
                    aria-label={t('字段类型')}
                    value={customKind}
                    disabled={busy}
                    onChange={(event) => setCustomKind(event.target.value as VaultFieldKind)}
                  >
                    {FIELD_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(FIELD_KIND_LABELS[kind])}
                      </option>
                    ))}
                  </Select>
                  <input
                    type={isSensitiveFieldKind(customKind) ? 'password' : 'text'}
                    aria-label={t('字段值')}
                    placeholder={t('字段值')}
                    autoComplete="off"
                    value={customValue}
                    disabled={busy}
                    onChange={(event) => setCustomValue(event.target.value)}
                  />
                  <div className="vault-custom-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => {
                        setAddingCustom(false);
                        setCustomKey('');
                        setCustomKind('text');
                        setCustomValue('');
                      }}
                    >
                      {t('取消')}
                    </button>
                    <button type="button" className="primary-button" onClick={addCustomField}>
                      {t('添加')}
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className="vault-add-row" disabled={busy} onClick={() => setAddingCustom(true)}>
                  <Icon name="plus" size={15} />
                  {t('添加自定义字段')}
                </button>
              )}
            </div>

            <div className="vault-group-head">
              <h3>{t('访问授权与适用范围')}</h3>
            </div>

            <div className="vault-group">
              <div className="vault-row is-setting">
                <span>{t('使用授权策略')}</span>
                <Select
                  aria-label={t('使用授权策略')}
                  value={isCard ? 'always-ask' : draft.policy}
                  disabled={busy || isCard}
                  title={isCard ? t('支付卡强制每次使用前由人类确认') : undefined}
                  onChange={(event) => setDraft({ ...draft, policy: event.target.value as VaultAccessPolicy })}
                >
                  {VAULT_ACCESS_POLICIES.map((policy) => (
                    <option key={policy} value={policy}>
                      {t(VAULT_POLICY_LABELS[policy])}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="vault-row is-setting">
                <span>{t('允许在定时自动化中使用')}</span>
                <button
                  type="button"
                  role="switch"
                  aria-label={t('允许在定时自动化中使用')}
                  aria-checked={!isCard && draft.allowInAutomation}
                  className={!isCard && draft.allowInAutomation ? 'learning-switch enabled' : 'learning-switch'}
                  disabled={busy || isCard}
                  title={isCard ? t('支付卡禁止在无人值守的定时自动化中使用') : undefined}
                  onClick={() => !isCard && setDraft({ ...draft, allowInAutomation: !draft.allowInAutomation })}
                >
                  <i />
                </button>
              </div>
              <div className="vault-row is-setting">
                <span>{t('所有 Bot 都可以用')}</span>
                <button
                  type="button"
                  role="switch"
                  aria-label={t('所有 Bot 都可以用')}
                  aria-checked={!draft.botIds}
                  className={draft.botIds ? 'learning-switch' : 'learning-switch enabled'}
                  disabled={busy}
                  onClick={() => setDraft({ ...draft, botIds: draft.botIds ? undefined : bots.map((b) => b.id) })}
                >
                  <i />
                </button>
              </div>
              {draft.botIds && (
                <div className="vault-bots">
                  {bots.map((bot) => (
                    <label key={bot.id}>
                      <input
                        type="checkbox"
                        checked={draft.botIds!.includes(bot.id)}
                        disabled={busy}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            botIds: event.target.checked
                              ? [...draft.botIds!, bot.id]
                              : draft.botIds!.filter((id) => id !== bot.id),
                          })
                        }
                      />
                      <Avatar bot={bot} size={22} />
                      <span>{bot.name}</span>
                    </label>
                  ))}
                </div>
              )}
              {draft.bindings.map((binding, index) => (
                <div className="vault-binding" key={index}>
                  <Select
                    aria-label={t('绑定类型')}
                    value={binding.kind}
                    disabled={busy}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        bindings: draft.bindings.map((item, i) =>
                          i === index ? { ...item, kind: event.target.value as VaultBinding['kind'] } : item,
                        ),
                      })
                    }
                  >
                    {BINDING_KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(VAULT_BINDING_LABELS[kind])}
                      </option>
                    ))}
                  </Select>
                  <input
                    type="text"
                    aria-label={t(VAULT_BINDING_LABELS[binding.kind])}
                    maxLength={200}
                    disabled={busy}
                    placeholder={BINDING_EXAMPLES[binding.kind]}
                    value={binding.value}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        bindings: draft.bindings.map((item, i) =>
                          i === index ? { ...item, value: event.target.value } : item,
                        ),
                      })
                    }
                  />
                  <button
                    type="button"
                    className="icon-button is-danger"
                    aria-label={t('移除绑定')}
                    title={t('移除绑定')}
                    disabled={busy}
                    onClick={() => setDraft({ ...draft, bindings: draft.bindings.filter((_, i) => i !== index) })}
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="vault-add-row"
                disabled={busy}
                onClick={() => setDraft({ ...draft, bindings: [...draft.bindings, { kind: 'domain', value: '' }] })}
              >
                <Icon name="plus" size={15} />
                {t('绑定网站、主机、应用或 MCP')}
              </button>
            </div>
          </div>

          <footer>
            {error && (
              <p className="vault-error" role="alert">
                {error}
              </p>
            )}
            <button type="button" className="secondary-button" disabled={busy} onClick={clearSensitiveAndClose}>
              {t('取消')}
            </button>
            <button type="submit" className="primary-button" disabled={busy || !available || !draft.title.trim()}>
              {busy ? t('正在保存…') : t('加密保存')}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}

/** One item: a line that says what it is, and under it, when opened, its fields and where it may be used. */
function VaultItemRow({
  item,
  scope,
  busy,
  copiedRef,
  onCopy,
  onEdit,
  onDelete,
}: {
  item: VaultItemMeta;
  scope: string;
  busy: boolean;
  copiedRef: string;
  onCopy: (reference: string) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false),
    [confirming, setConfirming] = useState(false);
  const fold = useCollapse(open);
  const summary =
    item.notes || item.bindings.map((binding) => binding.value).join('、') || item.fields[0]?.preview || item.slug;
  return (
    <article className={`vault-item ${open ? 'is-open' : ''}`}>
      <button type="button" className="vault-item-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <VaultGlyph category={item.category} />
        <span className="vault-item-copy">
          <strong>{item.title}</strong>
          <small>{summary}</small>
        </span>
        {item.unreadable && <span className="settings-badge is-danger">{t('无法解密')}</span>}
        {item.allowInAutomation && (
          <span className="vault-item-flag" title={t('允许自动化')}>
            <Icon name="clock" size={14} />
          </span>
        )}
        <span className="settings-badge">{t(VAULT_POLICY_LABELS[item.policy])}</span>
        <Icon name="chevron" size={15} />
      </button>
      {fold.mounted && (
        <div className="ui-collapse" data-closing={fold.closing || undefined}>
          <div>
            <div className="vault-item-body">
              {item.fields.length > 0 && (
                <ul className="vault-fields">
                  {item.fields.map((field) => {
                    const reference = `{{vault:${item.slug}.${field.key}}}`,
                      label = field.label || FIELD_LABEL_BY_KEY[field.key];
                    return (
                      <li key={field.key}>
                        <span title={field.key}>{label ? t(label) : field.key}</span>
                        <code>{field.preview}</code>
                        <button
                          type="button"
                          className="icon-button"
                          title={t('复制引用 {ref}', { ref: reference })}
                          aria-label={t('复制引用 {ref}', { ref: reference })}
                          onClick={() => onCopy(reference)}
                        >
                          <Icon
                            key={String(copiedRef === reference)}
                            name={copiedRef === reference ? 'check' : 'copy'}
                            size={14}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <dl className="vault-facts">
                <div>
                  <dt>{t('引用名')}</dt>
                  <dd>
                    <code>{item.slug}</code>
                  </dd>
                </div>
                {item.bindings.length > 0 && (
                  <div>
                    <dt>{t('绑定')}</dt>
                    <dd>{item.bindings.map((binding) => binding.value).join('、')}</dd>
                  </div>
                )}
                <div>
                  <dt>{t('可用范围')}</dt>
                  <dd>{scope}</dd>
                </div>
                <div>
                  <dt>{t('上次使用')}</dt>
                  <dd>
                    {item.lastUsedAt
                      ? new Date(item.lastUsedAt).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })
                      : t('尚未使用')}
                  </dd>
                </div>
              </dl>
              <div className="vault-item-actions">
                <button
                  type="button"
                  className="secondary-button danger-text"
                  disabled={busy}
                  onBlur={() => setConfirming(false)}
                  onClick={() => (confirming ? onDelete() : setConfirming(true))}
                >
                  {confirming ? t('确认删除') : t('删除')}
                </button>
                <button type="button" className="secondary-button" disabled={busy} onClick={onEdit}>
                  {t('编辑')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

/** Settings → 保险库: manage credentials & personal info with zero-exposure blind injection. */
export function VaultSettings({ bots, onNotify }: { bots: Bot[]; onNotify: (message: string) => void }) {
  const { t, language } = useI18n();
  const [overview, setOverview] = useState<VaultOverview>();
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | VaultCategory>('all');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [copiedRef, setCopiedRef] = useState('');
  const [auditOpen, setAuditOpen] = useState(false);
  const [audit, setAudit] = useState<VaultAuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    try {
      const next = await window.aelion.vaultOverview();
      setOverview(next);
    } catch (err) {
      onNotify(ipcErrorText(err));
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  const loadAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const entries = await window.aelion.vaultAudit({ limit: 100 });
      setAudit(entries);
    } catch (err) {
      onNotify(ipcErrorText(err));
    } finally {
      setAuditLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!copiedRef) return;
    const timer = setTimeout(() => setCopiedRef(''), 1800);
    return () => clearTimeout(timer);
  }, [copiedRef]);

  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);

  const filteredItems = useMemo(() => {
    const items = overview?.items || [];
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!terms.length) return true;
      const haystack = [
        item.title,
        item.slug,
        item.notes || '',
        ...item.tags,
        ...item.bindings.map((b) => `${b.kind}:${b.value}`),
        ...item.fields.map((f) => `${f.key} ${f.label || ''}`),
      ]
        .join(' ')
        .toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [overview?.items, query, categoryFilter]);

  const copyReference = (ref: string) => {
    void navigator.clipboard.writeText(ref).then(
      () => {
        setCopiedRef(ref);
        onNotify(t('已复制引用占位符'));
      },
      () => onNotify(t('复制失败')),
    );
  };

  const deleteItem = async (id: string) => {
    setBusy(true);
    try {
      await window.aelion.vaultDelete(id);
      onNotify(t('已删除'));
      await loadOverview();
      if (auditOpen) await loadAudit();
    } catch (err) {
      onNotify(ipcErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const available = overview?.available ?? true;
  const items = overview?.items || [];
  const list = useRef<HTMLDivElement>(null);
  useListMotion(list, filteredItems.map((item) => item.id).join());

  return (
    <>
      {overview && !overview.available && (
        <div className="computer-notice vault-unavailable" role="alert">
          <Icon name="alert" size={16} />
          <span>{t('系统加密存储不可用，当前无法保存或解密保险库条目。请检查系统钥匙串或凭据服务设置。')}</span>
        </div>
      )}

      <div className="settings-section">
        <div className="settings-toolbar">
          <SettingsSearch label={t('搜索标题、别名、域名或字段')} value={query} onChange={setQuery} />
          <button
            type="button"
            className="primary-button"
            disabled={!available || busy}
            onClick={() => setEditor(createEditorState())}
          >
            <Icon name="plus" size={15} />
            {t('新增条目')}
          </button>
        </div>

        {items.length > 0 && (
          <div className="settings-filters" role="group" aria-label={t('按分类筛选')}>
            {(['all', ...VAULT_CATEGORIES] as const).map((category) => {
              const count =
                category === 'all' ? items.length : items.filter((item) => item.category === category).length;
              if (!count && category !== categoryFilter) return null;
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={categoryFilter === category}
                  onClick={() => setCategoryFilter(category)}
                >
                  {category === 'all' ? t('全部') : t(VAULT_CATEGORY_LABELS[category])}
                  <small>{count}</small>
                </button>
              );
            })}
          </div>
        )}

        {loading ? (
          <p className="settings-note" role="status">
            {t('加载中…')}
          </p>
        ) : filteredItems.length > 0 ? (
          <div className="settings-card vault-list" ref={list}>
            {filteredItems.map((item) => (
              <VaultItemRow
                key={item.id}
                item={item}
                scope={
                  item.botIds?.length ? item.botIds.map((id) => botsById.get(id)?.name || id).join('、') : t('所有 Bot')
                }
                busy={busy}
                copiedRef={copiedRef}
                onCopy={copyReference}
                onEdit={() => setEditor(createEditorState(item))}
                onDelete={() => void deleteItem(item.id)}
              />
            ))}
          </div>
        ) : (
          <SettingsEmpty
            icon="lock"
            title={query.trim() || categoryFilter !== 'all' ? t('没有匹配的保险库条目') : t('保险库还是空的')}
          />
        )}
      </div>

      <details
        className="settings-card vault-audit"
        onToggle={(event) => {
          const open = event.currentTarget.open;
          setAuditOpen(open);
          if (open) void loadAudit();
        }}
      >
        <summary>{t('使用记录')}</summary>
        {auditLoading && !audit.length ? (
          <p className="vault-audit-state" role="status">
            {t('加载中…')}
          </p>
        ) : audit.length > 0 ? (
          <ul>
            {audit.map((entry) => {
              const botName = entry.botId ? botsById.get(entry.botId)?.name || entry.botId : undefined;
              const facts = [
                botName,
                entry.sink && t(VAULT_SINK_LABELS[entry.sink]),
                entry.decision && t(AUDIT_DECISION_LABELS[entry.decision]),
                entry.target,
                entry.fields.join(', '),
              ].filter(Boolean);
              return (
                <li key={entry.id}>
                  <span
                    className={`settings-badge ${entry.action === 'denied' ? 'is-danger' : entry.action === 'reveal' ? 'is-accent' : ''}`}
                  >
                    {t(AUDIT_ACTION_LABELS[entry.action])}
                  </span>
                  <div>
                    <strong>{entry.itemTitle}</strong>
                    {facts.length > 0 && <small title={facts.join(' · ')}>{facts.join(' · ')}</small>}
                  </div>
                  <time>
                    {new Date(entry.time).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' })}
                  </time>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="vault-audit-state">{t('暂无使用记录')}</p>
        )}
      </details>

      {createPortal(
        <Presence>
          {editor && (
            <VaultItemDialog
              editor={editor}
              bots={bots}
              available={available}
              onClose={() => setEditor(null)}
              onSaved={() => {
                setEditor(null);
                void loadOverview();
                if (auditOpen) void loadAudit();
              }}
              onNotify={onNotify}
            />
          )}
        </Presence>,
        document.body,
      )}
    </>
  );
}
