import { useState } from 'react';
import { BROWSER_EXTENSION_PAGE } from '../../shared/browser/protocol';
import type { BrowserControlView } from '../../shared/types/browser-types';
import type { Language } from '../../shared/i18n';
import { SettingsEmpty, SettingsSection } from './SettingsWindow';
import { Icon } from '../ui/Icon';
import { useI18n } from '../i18n';
import { ipcErrorText } from '../ui/ipc-error';
import './browser-settings.css';

const PLATFORMS: Record<string, string> = { mac: 'Mac', win: 'Windows', linux: 'Linux', cros: 'ChromeOS' };

/** "Chrome（Mac）": how the app names a browser the extension connected from. */
function browserLabel(browser: { browser: string; platform: string }) {
  const platform = PLATFORMS[browser.platform] || browser.platform;
  return platform ? `${browser.browser} · ${platform}` : browser.browser;
}

/** The install guide on the website, in the app's language. */
function extensionGuideUrl(language: Language) {
  return `${BROWSER_EXTENSION_PAGE}?lang=${language}`;
}

/** Allow or refuse the browser waiting to connect: shown here and, wherever the user is, as a dialog. */
export function BrowserPairingRequest({
  pairing,
  busy,
  onDecide,
}: {
  pairing: NonNullable<BrowserControlView['pairing']>;
  busy: boolean;
  onDecide: (allow: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="browser-request" role="alertdialog" aria-label={t('浏览器请求连接')}>
      <Icon name="shield" size={22} />
      <p>{t('“{name}”的 AelionBot 插件请求连接。确认是你刚刚安装的插件再允许。', { name: browserLabel(pairing) })}</p>
      <div className="browser-request-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => onDecide(false)}>
          {t('拒绝')}
        </button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => onDecide(true)}>
          {t('允许')}
        </button>
      </div>
    </div>
  );
}

/** Settings → 浏览器: the extension that lets Bots use the user's own browser, the browsers it connected from. */
export function BrowserSettings({
  view,
  onNotify,
}: {
  view?: BrowserControlView;
  onNotify: (message: string) => void;
}) {
  const { t, language } = useI18n();
  const [busy, setBusy] = useState(false);
  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      onNotify(ipcErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  if (!view) return null;
  const connected = view.paired.filter((item) => item.connected);
  const status = !view.enabled
    ? t('已关闭')
    : !view.listening
      ? t('本机端口被占用，插件暂时无法连接')
      : connected.length
        ? t('已连接 {name}', { name: connected.map(browserLabel).join('、') })
        : view.paired.length
          ? t('插件未连接：打开浏览器后会自动连接')
          : t('还没有连接浏览器');
  const guide = () => void window.aelion.openExternalUrl(extensionGuideUrl(language)).catch(() => {});
  return (
    <>
      <SettingsSection title={t('浏览器')}>
        <div className="settings-card">
          <div className="settings-switch-row">
            <div className="settings-row-copy">
              <span>{t('让 Bot 操作你的浏览器')}</span>
              <small className={connected.length && view.enabled ? 'browser-status is-online' : 'browser-status'}>
                {status}
              </small>
            </div>
            <button
              role="switch"
              aria-label={t('让 Bot 操作你的浏览器')}
              aria-checked={view.enabled}
              className={view.enabled ? 'learning-switch enabled' : 'learning-switch'}
              disabled={busy}
              onClick={() => act(() => window.aelion.setBrowserControlEnabled(!view.enabled))}
            >
              <i />
            </button>
          </div>
        </div>
        {view.enabled && !view.paired.length && !view.pairing && (
          <div className="settings-card browser-install">
            <Icon name="globe" size={22} />
            <div>
              <strong>{t('安装浏览器插件')}</strong>
              <p>
                {t(
                  '在 Chrome、Edge 等浏览器里装好插件后，Bot 就能在你允许的网站上帮你浏览和操作网页，用到你已经登录的账号。',
                )}
              </p>
            </div>
            <button type="button" className="primary-button" onClick={guide}>
              {t('查看安装说明')}
            </button>
          </div>
        )}
        {view.pairing && (
          <div className="settings-card browser-pairing">
            <BrowserPairingRequest
              pairing={view.pairing}
              busy={busy}
              onDecide={(allow) => act(() => window.aelion.decideBrowserPairing({ allow }))}
            />
          </div>
        )}
        <p className="browser-note">
          {t(
            'Bot 第一次在某个网站上操作时，会按当前的权限模式确认：每次询问时由你决定，自动审批时由审核模型判断，完全访问时直接进行。Bot 操作的网页上会显示提示，你可以随时点“停止”。',
          )}
        </p>
      </SettingsSection>
      {view.enabled && (
        <SettingsSection
          title={t('已连接的浏览器')}
          aside={
            view.paired.length ? (
              <button type="button" className="text-button" onClick={guide}>
                {t('安装说明与插件下载')}
              </button>
            ) : undefined
          }
        >
          {view.paired.length ? (
            <div className="settings-card">
              {view.paired.map((browser) => (
                <div className="settings-switch-row browser-device" key={browser.id}>
                  <Icon name="globe" size={18} />
                  <div className="settings-row-copy">
                    <span>{browserLabel(browser)}</span>
                    <small>
                      {browser.connected
                        ? t('已连接 · 插件 {version}', { version: browser.extensionVersion || '' })
                        : browser.lastSeenAt
                          ? t('最后连接 {time}', { time: new Date(browser.lastSeenAt).toLocaleString() })
                          : t('未连接')}
                    </small>
                    {browser.outdated && (
                      <small className="browser-outdated">
                        {t('插件比 AelionBot 旧，部分功能用不了，请按说明更新插件。')}
                      </small>
                    )}
                  </div>
                  {browser.outdated && (
                    <button type="button" className="text-button" onClick={guide}>
                      {t('更新插件')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => act(() => window.aelion.removeBrowser(browser.id))}
                  >
                    {t('移除')}
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <SettingsEmpty icon="globe" title={t('还没有连接浏览器')} />
          )}
        </SettingsSection>
      )}
    </>
  );
}
