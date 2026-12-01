import { useEffect, useState } from 'react';
import type { BrowserControlView } from '../../shared/types/browser-types';
import { BrowserPairingRequest } from '../settings/BrowserSettings';
import { Icon } from '../ui/Icon';
import { useI18n } from '../i18n';
import { ipcErrorText } from '../ui/ipc-error';

/**
 * A browser's extension asking to connect, wherever the user is in the app: they have just installed it and switched
 * back here to allow it. Closing it leaves the request waiting in Settings → 浏览器.
 */
export function BrowserPairingDialog({
  pairing,
  onNotify,
}: {
  pairing: NonNullable<BrowserControlView['pairing']>;
  onNotify: (message: string) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false),
    [closed, setClosed] = useState<string>();
  useEffect(() => {
    const key = (event: KeyboardEvent) => event.key === 'Escape' && setClosed(pairing.id);
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [pairing.id]);
  if (closed === pairing.id) return null;
  const decide = async (allow: boolean) => {
    setBusy(true);
    try {
      await window.aelion.decideBrowserPairing({ allow });
      if (allow) onNotify(t('浏览器已连接，Bot 现在可以在你允许的网站上操作了'));
    } catch (error) {
      onNotify(ipcErrorText(error));
    } finally {
      setBusy(false);
    }
  };
  const title = t('连接浏览器');
  return (
    <div className="modal-backdrop">
      <section className="modal browser-pairing-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header>
          <div>
            <h2>{title}</h2>
          </div>
          <div className="modal-header-actions">
            <button className="icon-button" aria-label={t('关闭对话框')} onClick={() => setClosed(pairing.id)}>
              <Icon name="close" />
            </button>
          </div>
        </header>
        <div className="dialog-body">
          <BrowserPairingRequest pairing={pairing} busy={busy} onDecide={(allow) => void decide(allow)} />
        </div>
      </section>
    </div>
  );
}
