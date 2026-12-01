// What the popup shows, as the service worker reports it.

export interface PopupStatus {
  /** searching: the app is not running or not reachable. pairing: waiting for the user to allow it in the app. */
  connection: 'searching' | 'pairing' | 'connected' | 'refused';
  refusal?: { reason: 'denied' | 'revoked' | 'outdated' | 'disabled'; update?: 'extension' | 'app' };
  appVersion?: string;
  /** Tabs a Bot is working on right now. */
  working: Array<{ tabId: number; title: string; bot: string }>;
}
