// How the AelionBot browser extension and the app talk. The extension's service worker opens a WebSocket to the app on
// the loopback interface, says who it is, and then serves the app's requests on the user's tabs. One JSON message per
// WebSocket message. Shared by the extension (browser-extension/) and the app (electron/core/browser/).

/** Raised whenever a message changes shape; both sides refuse a peer on another version and say which to update. */
export const BROWSER_PROTOCOL = 1;
/** The app listens on the first free one; the extension tries them in order. Clear of the webhook ports (47811+). */
export const BROWSER_BRIDGE_PORTS = [47831, 47832, 47833, 47834, 47835] as const;
export const BROWSER_BRIDGE_PATH = '/aelion-browser';
/**
 * The extension's ID, fixed by the public key in its manifest so that an unpacked install has the same ID on every
 * computer. The app only accepts connections whose Origin is one of these.
 */
export const BROWSER_EXTENSION_IDS: readonly string[] = ['fhmonaknoldjlmmlnmkcmdhfijppmfic'];
/** Where the website explains how to install it. */
export const BROWSER_EXTENSION_PAGE = 'https://aelion.chat/browser-extension/';

export interface BrowserInfo {
  /** Chrome, Edge, Brave… as the browser reports itself. */
  name: string;
  version: string;
  /** mac, win, linux, cros. */
  platform: string;
}

/** The first message on a connection. */
export interface ExtensionHello {
  type: 'hello';
  protocol: number;
  /** The extension's own version, from its manifest. */
  version: string;
  /** Random, made when the extension is installed; tells two browsers or profiles apart. */
  installId: string;
  /** Given by the app when the user allowed this browser; absent until then. */
  token?: string;
  browser: BrowserInfo;
}

/** The app's answer to `hello`. */
export type AppHello =
  /** Paired: requests may follow. */
  | { type: 'welcome'; version: string }
  /** Not paired yet: the app is asking the user, and answers again with `paired` or `refused`. */
  | { type: 'pairing'; version: string }
  /** The user allowed this browser. The extension keeps the token and connects with it from now on. */
  | { type: 'paired'; token: string; version: string }
  | {
      type: 'refused';
      /**
       * denied: the user said no. revoked: the token is no longer valid, so the extension forgets it. outdated: the
       * two sides speak different protocol versions; `update` says which one to update. disabled: browser control is
       * off in the app's settings.
       */
      reason: 'denied' | 'revoked' | 'outdated' | 'disabled';
      update?: 'extension' | 'app';
    };

/** A Bot's tabs sit together in a tab group named after it. */
export interface BrowserGroup {
  key: string;
  title: string;
}

export interface BrowserTab {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  active: boolean;
  /** In a Bot's tab group: the Bot opened it. */
  grouped: boolean;
  loading: boolean;
}

/** Something on the page a Bot can act on, numbered for this snapshot. */
export interface BrowserElement {
  ref: number;
  /** link, button, textbox, checkbox, combobox… */
  role: string;
  name: string;
  /** Current text of a field; a password field reports only whether it is filled. */
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  /** Inside the visible part of the page. */
  inView: boolean;
  /** Its box in CSS pixels, relative to the visible part of the page. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserViewport {
  /** The visible part of the page, in CSS pixels. */
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  pageWidth: number;
  pageHeight: number;
}

export interface BrowserSnapshot {
  tab: BrowserTab;
  viewport: BrowserViewport;
  /** In-view elements first, then the rest of the page in document order. */
  elements: BrowserElement[];
  /** Elements left out to keep the list short. */
  omitted: number;
  /** The start of the page's text. */
  text: string;
  /** The length of all of it; read_text pages through the rest. */
  textLength: number;
  /** A JPEG of the visible part of the page, base64. Its pixels map to `viewport` by width and height. */
  screenshot?: { data: string; width: number; height: number };
}

/** One step of `act`. A ref is from the tab's latest snapshot; x and y are CSS pixels in the visible page. */
export type BrowserStep =
  | {
      kind: 'click';
      ref?: number;
      x?: number;
      y?: number;
      button?: 'left' | 'right' | 'middle';
      double?: boolean;
    }
  | { kind: 'hover'; ref?: number; x?: number; y?: number }
  /** Types into the element (clicking it first) or into whatever has focus. */
  | { kind: 'type'; ref?: number; text: string; clear?: boolean; submit?: boolean }
  /** A key or a combination such as Enter, Escape, Control+A, Meta+Shift+K. Mod is Meta on a Mac, Control elsewhere. */
  | { kind: 'press'; keys: string }
  | { kind: 'scroll'; ref?: number; direction: 'up' | 'down' | 'left' | 'right'; amount?: number }
  /** Picks an option of a <select> by its value or visible label. */
  | { kind: 'select'; ref: number; option: string }
  | { kind: 'wait'; ms?: number; text?: string }
  /**
   * Gives files on this computer to the page's file picker: the one a click just opened, or the one the ref opens when
   * clicked. The browser never shows its own file dialog while a Bot acts; the page asks for files instead.
   */
  | { kind: 'upload'; files: string[]; ref?: number };

/** What the app may ask, with what it sends and gets back. */
export interface BrowserRequests {
  listTabs: { params: Record<string, never>; result: { tabs: BrowserTab[] } };
  openTab: { params: { url: string; group: BrowserGroup }; result: { tab: BrowserTab } };
  navigate: {
    params: { tabId: number; group: BrowserGroup; url?: string; history?: 'back' | 'forward' | 'reload' };
    result: { tab: BrowserTab };
  };
  snapshot: {
    params: { tabId: number; group: BrowserGroup; screenshot?: boolean; maxElements: number; maxText: number };
    result: BrowserSnapshot;
  };
  readText: { params: { tabId: number; group: BrowserGroup }; result: { tab: BrowserTab; text: string } };
  act: {
    params: { tabId: number; group: BrowserGroup; steps: BrowserStep[] };
    /** `completed` steps ran; the rest were skipped because the page navigated away under them. */
    /** `fileChooser`: a step opened the page's file picker, which waits for an `upload` step. */
    result: { tab: BrowserTab; navigated: boolean; completed: number; fileChooser?: { multiple: boolean } };
  };
  /** Only tabs in a Bot's group: the user's own tabs are theirs to close. */
  closeTab: { params: { tabId: number }; result: { closed: true } };
  /** The task is over: stop showing that a Bot is at work on these tabs and let go of them. */
  release: { params: { tabIds: number[] }; result: { released: true } };
}
export type BrowserMethod = keyof BrowserRequests;

/** Why a request failed, as the extension reports it. */
export type BrowserErrorCode =
  | 'browser.tab_missing'
  /** chrome://, the extension store and other pages no extension may operate. */
  | 'browser.restricted_page'
  /** The ref is not from the tab's latest snapshot, or the element has gone. */
  | 'browser.stale_ref'
  /** Something else is in front of the element, such as a dialog or a cookie banner. */
  | 'browser.covered'
  /** DevTools or another debugger is attached to the tab. */
  | 'browser.debugger_busy'
  /** The user stopped the Bot from the page or the extension. */
  | 'browser.stopped'
  | 'browser.timeout'
  | 'browser.not_grouped'
  /** An upload step found no file picker open, and its ref did not open one. */
  | 'browser.no_file_chooser'
  | 'browser.invalid';

export type AppMessage =
  AppHello | { type: 'request'; id: number; method: BrowserMethod; params: unknown } | { type: 'ping' };

export type ExtensionMessage =
  | ExtensionHello
  | { type: 'response'; id: number; result?: unknown; error?: { code: BrowserErrorCode; message: string } }
  /** The user stopped the Bot on a tab, or on all of them. */
  | { type: 'event'; event: 'stopped'; tabId?: number }
  | { type: 'pong' };
