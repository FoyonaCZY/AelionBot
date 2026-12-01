// The user's own browser, reached through the AelionBot browser extension (shared/browser/protocol.ts).

/** A browser (or browser profile) the user allowed to connect. */
interface PairedBrowser {
  /** The extension's install ID: one per browser profile. */
  id: string;
  /** Chrome, Edge… */
  browser: string;
  /** mac, win, linux. */
  platform: string;
  createdAt: string;
  lastSeenAt?: string;
}

export interface StoredBrowserControl {
  /** Off: connections are refused and Bots are not offered the browser. On unless the user turned it off. */
  enabled?: boolean;
  /** Only a hash of each browser's token is kept. */
  paired?: Array<PairedBrowser & { tokenHash: string }>;
}

export interface BrowserControlView {
  enabled: boolean;
  /** False when no port was free; the extension cannot connect. */
  listening: boolean;
  /** `outdated`: connected with an extension older than the app, which may lack what the app asks of it. */
  paired: Array<PairedBrowser & { connected: boolean; extensionVersion?: string; outdated?: boolean }>;
  /** A browser waiting for the user to allow it. */
  pairing?: { id: string; browser: string; platform: string };
}
