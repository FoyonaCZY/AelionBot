// The toolbar popup: whether the extension is connected to AelionBot, which tabs a Bot is using, and a stop button.

import { BROWSER_EXTENSION_PAGE } from '../../shared/browser/protocol';
import type { PopupStatus } from './status';

const message = (name: string, substitutions?: string[]) => chrome.i18n.getMessage(name, substitutions);
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

for (const element of document.querySelectorAll<HTMLElement>('[data-i18n]'))
  element.textContent = message(element.dataset.i18n!);

const language = chrome.i18n.getUILanguage().toLowerCase();
byId<HTMLAnchorElement>('help').href =
  `${BROWSER_EXTENSION_PAGE}?lang=${language.startsWith('zh') ? (/tw|hk|hant/.test(language) ? 'zh-TW' : 'zh-CN') : 'en'}`;

function render(status: PopupStatus) {
  const key =
    status.connection === 'searching'
      ? 'Searching'
      : status.connection === 'pairing'
        ? 'Pairing'
        : status.connection === 'connected'
          ? 'Connected'
          : status.refusal?.reason === 'outdated'
            ? status.refusal.update === 'app'
              ? 'OutdatedApp'
              : 'OutdatedExtension'
            : status.refusal?.reason === 'revoked'
              ? 'Revoked'
              : status.refusal?.reason === 'disabled'
                ? 'Disabled'
                : 'Denied';
  byId('status').dataset.state = status.connection;
  byId('status-title').textContent = message('popupStatus' + key);
  byId('status-hint').textContent = message('popupHint' + key);
  const version = byId('version');
  version.hidden = !status.appVersion || status.connection !== 'connected';
  version.textContent = status.appVersion ? message('popupVersion', [status.appVersion]) : '';
  byId('reconnect').hidden = !(
    status.connection === 'refused' && ['denied', 'revoked'].includes(status.refusal?.reason ?? '')
  );
  const list = byId('tabs');
  list.replaceChildren(
    ...status.working.map((tab) => {
      const item = document.createElement('li');
      const bot = document.createElement('b');
      bot.textContent = tab.bot;
      item.append(bot, ` · ${tab.title}`);
      item.title = `${tab.bot} · ${tab.title}`;
      return item;
    }),
  );
  byId('working').hidden = status.working.length === 0;
}

chrome.runtime.onMessage.addListener((value: { type?: string; status?: PopupStatus }) => {
  if (value?.type === 'aelion-status' && value.status) render(value.status);
});
byId('stop').addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'aelion-stop-all' }));
byId('reconnect').addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'aelion-reconnect' }));
void chrome.runtime.sendMessage({ type: 'aelion-get-status' }).then((status: PopupStatus | undefined) => {
  if (status) render(status);
});
