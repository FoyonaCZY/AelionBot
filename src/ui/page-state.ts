import { useLayoutEffect } from 'react';

/**
 * What is open on the page, as attributes of <body> that any style sheet can look at (`body[data-preview='docked']`).
 * Style sheets used to ask the page itself (`body:has(.fp-panel)`), which made the browser work out the style of
 * every element again on each change anywhere, a mouse press included.
 *
 * - preview: the file preview, `docked` beside the chat or `expanded` over the window.
 * - computerCard: a card at the top right of the chat (the work computer, a design, a widget) shows.
 * - platform: process.platform of the app.
 * - requestNotice, peerNotice: a notification for a request, or for a private message between Bots, shows.
 */
type PageState = 'preview' | 'computerCard' | 'platform' | 'requestNotice' | 'peerNotice';

export function usePageState(name: PageState, value: string | undefined | false) {
  useLayoutEffect(() => {
    if (!value) return;
    document.body.dataset[name] = value;
    return () => {
      delete document.body.dataset[name];
    };
  }, [name, value]);
}
