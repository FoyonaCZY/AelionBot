// Functions that run inside a page, in this extension's isolated world, through chrome.scripting.executeScript. Each is
// serialised on its own, so it must not use anything from outside its body: helpers are declared inside. What they
// keep between calls (the numbered elements of the latest snapshot, the overlay) lives on the isolated world's
// globalThis, which page scripts cannot see and which a navigation clears.

import type { BrowserElement, BrowserViewport } from '../../shared/browser/protocol';

export interface PageSnapshot {
  title: string;
  url: string;
  viewport: BrowserViewport;
  elements: BrowserElement[];
  omitted: number;
  text: string;
  textLength: number;
}

/** Numbers the page's interactive elements, in-view ones first, and reads the text on screen. */
export function pageSnapshot(maxElements: number, maxText: number): PageSnapshot {
  type State = { refs: Map<number, Element> };
  const world = globalThis as unknown as { __aelionBot?: State };
  const state = (world.__aelionBot ??= { refs: new Map() });
  state.refs = new Map();
  const OVERLAY = 'aelion-bot-overlay';
  const vw = window.innerWidth,
    vh = window.innerHeight;
  const ROLES = new Set([
    'button',
    'link',
    'checkbox',
    'radio',
    'switch',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'option',
    'textbox',
    'searchbox',
    'combobox',
    'slider',
    'spinbutton',
    'treeitem',
  ]);
  const clean = (text: string | null | undefined, limit = 100) => {
    const value = (text || '').replace(/\s+/g, ' ').trim();
    return value.length > limit ? value.slice(0, limit - 1) + '…' : value;
  };
  const inputRole = (input: HTMLInputElement) =>
    (
      ({
        checkbox: 'checkbox',
        radio: 'radio',
        button: 'button',
        submit: 'button',
        reset: 'button',
        image: 'button',
        file: 'button',
        color: 'button',
        range: 'slider',
        number: 'spinbutton',
        search: 'searchbox',
      }) as Record<string, string>
    )[input.type] || 'textbox';
  const roleOf = (el: Element): string | undefined => {
    const explicit = el.getAttribute('role')?.split(/\s+/)[0];
    if (explicit && ROLES.has(explicit)) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : undefined;
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input')
      return (el as HTMLInputElement).type === 'hidden' ? undefined : inputRole(el as HTMLInputElement);
    if ((el as HTMLElement).isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
    return undefined;
  };
  // Something with its own click behaviour that has no role: a div with an onclick or a pointer cursor.
  const clickable = (el: Element, style: CSSStyleDeclaration) => {
    if (el.hasAttribute('onclick')) return true;
    const tabindex = el.getAttribute('tabindex');
    if (tabindex !== null && Number(tabindex) >= 0) return true;
    if (style.cursor !== 'pointer') return false;
    const parent = el.parentElement;
    return !parent || getComputedStyle(parent).cursor !== 'pointer';
  };
  const labelText = (el: Element) => {
    const doc = el.ownerDocument;
    const aria = el.getAttribute('aria-label');
    if (aria?.trim()) return clean(aria);
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const text = by
        .split(/\s+/)
        .map((id) => doc.getElementById(id)?.textContent || '')
        .join(' ');
      if (text.trim()) return clean(text);
    }
    const labels = (el as HTMLInputElement).labels;
    if (labels?.length)
      return clean(
        Array.from(labels)
          .map((label) => label.innerText)
          .join(' '),
      );
    const placeholder = el.getAttribute('placeholder');
    const tag = el.tagName.toLowerCase();
    const own =
      tag === 'input' || tag === 'textarea' || tag === 'select'
        ? ''
        : clean((el as HTMLElement).innerText || el.textContent);
    if (own) return own;
    if (placeholder?.trim()) return clean(placeholder);
    const title = el.getAttribute('title');
    if (title?.trim()) return clean(title);
    const alt = el.getAttribute('alt') || el.querySelector('img[alt]')?.getAttribute('alt');
    if (alt?.trim()) return clean(alt);
    if (tag === 'input' && ['button', 'submit', 'reset'].includes((el as HTMLInputElement).type))
      return clean((el as HTMLInputElement).value);
    return clean(el.getAttribute('name') || el.id || '');
  };
  const valueOf = (el: Element, role: string) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'select') {
      const select = el as HTMLSelectElement;
      return clean(select.selectedOptions[0]?.text || '', 200);
    }
    if (tag === 'input') {
      const input = el as HTMLInputElement;
      if (input.type === 'password') return input.value ? '••••' : '';
      if (['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'color'].includes(input.type))
        return undefined;
      return clean(input.value, 200);
    }
    if (tag === 'textarea') return clean((el as HTMLTextAreaElement).value, 200);
    if (role === 'textbox' && (el as HTMLElement).isContentEditable) return clean((el as HTMLElement).innerText, 200);
    return undefined;
  };
  type Found = { el: Element; element: Omit<BrowserElement, 'ref'> };
  const found: Found[] = [];
  const visit = (root: Document | ShadowRoot | Element, dx: number, dy: number, inside: boolean) => {
    for (const el of Array.from(root.children)) {
      if (el.tagName.toLowerCase() === OVERLAY) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none') continue;
      let role = roleOf(el);
      // A link or button inside another one adds nothing; form controls inside a clickable row still count.
      const control = ['input', 'select', 'textarea'].includes(el.tagName.toLowerCase());
      // Clickable by its looks only: listed when it has a name, or it is just noise.
      const guessed = !role && !inside && clickable(el, style);
      if (guessed) role = 'button';
      if (role && (!inside || control)) {
        const rect = el.getBoundingClientRect();
        if (
          rect.width >= 1 &&
          rect.height >= 1 &&
          style.visibility !== 'hidden' &&
          Number(style.opacity) > 0.05 &&
          style.pointerEvents !== 'none'
        ) {
          const x = rect.left + dx,
            y = rect.top + dy;
          const element: Omit<BrowserElement, 'ref'> = {
            role,
            name: labelText(el),
            inView: x + rect.width > 0 && y + rect.height > 0 && x < vw && y < vh,
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
          const value = valueOf(el, role);
          if (value !== undefined) element.value = value;
          const checkedAttr = el.getAttribute('aria-checked');
          if (role === 'checkbox' || role === 'radio' || role === 'switch')
            element.checked = (el as HTMLInputElement).checked ?? checkedAttr === 'true';
          else if (checkedAttr) element.checked = checkedAttr === 'true';
          if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')
            element.disabled = true;
          const expanded = el.getAttribute('aria-expanded');
          if (expanded) element.expanded = expanded === 'true';
          if (!guessed || element.name) found.push({ el, element });
        }
      }
      const nested = inside || Boolean(role && !control);
      const shadow = (el as HTMLElement).shadowRoot;
      if (shadow) visit(shadow, dx, dy, nested);
      if (el.tagName.toLowerCase() === 'iframe') {
        try {
          const doc = (el as HTMLIFrameElement).contentDocument;
          if (doc?.documentElement) {
            const rect = el.getBoundingClientRect();
            visit(doc, dx + rect.left + el.clientLeft, dy + rect.top + el.clientTop, false);
          }
        } catch {
          // A cross-origin frame: its contents are out of reach from here.
        }
      }
      visit(el, dx, dy, nested);
    }
  };
  visit(document, 0, 0, false);
  const ordered = [...found.filter((item) => item.element.inView), ...found.filter((item) => !item.element.inView)];
  const kept = ordered.slice(0, maxElements);
  const elements = kept.map((item, index) => {
    state.refs.set(index + 1, item.el);
    return { ref: index + 1, ...item.element };
  });
  // The text on screen, roughly in reading order: a new line wherever the next piece starts lower down.
  const pieces: string[] = [];
  let length = 0,
    lastBottom = -Infinity;
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node && length < maxText; node = walker.nextNode()) {
    const text = node.nodeValue?.replace(/\s+/g, ' ');
    if (!text?.trim()) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest(OVERLAY) || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(parent.tagName))
      continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw)
      continue;
    const style = getComputedStyle(parent);
    if (style.visibility === 'hidden' || Number(style.opacity) <= 0.05) continue;
    const piece = (rect.top > lastBottom - 2 && pieces.length ? '\n' : pieces.length ? ' ' : '') + text.trim();
    lastBottom = Math.max(lastBottom, rect.bottom);
    pieces.push(piece);
    length += piece.length;
  }
  const visible = pieces.join('').replace(/\n{3,}/g, '\n\n');
  const all = document.body?.innerText || '';
  const scroller = document.scrollingElement || document.documentElement;
  return {
    title: document.title,
    url: location.href,
    viewport: {
      width: vw,
      height: vh,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      pageWidth: scroller.scrollWidth,
      pageHeight: scroller.scrollHeight,
    },
    elements,
    omitted: ordered.length - kept.length,
    text: visible.length > maxText ? visible.slice(0, maxText) + '…' : visible,
    textLength: all.length,
  };
}

export type Located = { x: number; y: number } | { error: 'stale' } | { error: 'covered'; cover: string };

/** Brings a numbered element into view and gives the point to click, unless something else covers it. */
export function pageLocate(ref: number): Located {
  const world = globalThis as unknown as { __aelionBot?: { refs: Map<number, Element> } };
  const el = world.__aelionBot?.refs.get(ref);
  if (!el || !el.isConnected) return { error: 'stale' };
  // The element's offset from the top window, through same-origin frames.
  const offset = () => {
    let dx = 0,
      dy = 0;
    for (let view: Window | null = el.ownerDocument.defaultView; view && view !== window; view = view.parent) {
      const frame = view.frameElement;
      if (!frame) break;
      const rect = frame.getBoundingClientRect();
      dx += rect.left + frame.clientLeft;
      dy += rect.top + frame.clientTop;
    }
    return { dx, dy };
  };
  let rect = el.getBoundingClientRect(),
    { dx, dy } = offset();
  const vw = window.innerWidth,
    vh = window.innerHeight;
  if (rect.top + dy < 0 || rect.left + dx < 0 || rect.bottom + dy > vh || rect.right + dx > vw) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    rect = el.getBoundingClientRect();
    ({ dx, dy } = offset());
  }
  const x = Math.round(Math.min(Math.max(rect.left + dx + rect.width / 2, 1), vw - 1)),
    y = Math.round(Math.min(Math.max(rect.top + dy + rect.height / 2, 1), vh - 1));
  // What a click at that point would reach, through open shadow roots and same-origin frames.
  let hit: Element | null = document.elementFromPoint(x, y),
    px = x,
    py = y;
  for (let depth = 0; hit && depth < 20; depth++) {
    const shadow = (hit as HTMLElement).shadowRoot;
    if (shadow) {
      const inner = shadow.elementFromPoint(px, py);
      if (inner && inner !== hit) {
        hit = inner;
        continue;
      }
    }
    if (hit.tagName.toLowerCase() === 'iframe') {
      try {
        const doc = (hit as HTMLIFrameElement).contentDocument;
        const frame = hit.getBoundingClientRect();
        px -= frame.left + hit.clientLeft;
        py -= frame.top + hit.clientTop;
        const inner = doc?.elementFromPoint(px, py);
        if (inner) {
          hit = inner;
          continue;
        }
      } catch {
        // Cross-origin: the frame itself is what is hit.
      }
    }
    break;
  }
  const labels = (el as HTMLInputElement).labels;
  const reaches =
    !hit ||
    hit === el ||
    el.contains(hit) ||
    hit.contains(el) ||
    Boolean(labels && Array.from(labels).some((label) => label === hit || label.contains(hit)));
  if (!reaches && hit) {
    const name = (hit.getAttribute('aria-label') || (hit as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
    return { error: 'covered', cover: `<${hit.tagName.toLowerCase()}>${name ? ' ' + name.slice(0, 60) : ''}` };
  }
  return { x, y };
}

/** Focuses a numbered field and selects what is in it, so that typed text replaces it. */
export function pageSelectContents(ref: number): boolean {
  const world = globalThis as unknown as { __aelionBot?: { refs: Map<number, Element> } };
  const el = world.__aelionBot?.refs.get(ref);
  if (!el || !el.isConnected) return false;
  (el as HTMLElement).focus();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    try {
      el.select();
    } catch {
      el.setSelectionRange?.(0, el.value.length);
    }
    return true;
  }
  if ((el as HTMLElement).isContentEditable) {
    const selection = el.ownerDocument.getSelection();
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  return true;
}

/** Picks an option of a numbered <select> by value or label; lists the options when none matches. */
export function pageChooseOption(ref: number, option: string): { ok: true } | { error: string; options?: string[] } {
  const world = globalThis as unknown as { __aelionBot?: { refs: Map<number, Element> } };
  const el = world.__aelionBot?.refs.get(ref);
  if (!el || !el.isConnected) return { error: 'stale' };
  if (!(el instanceof HTMLSelectElement)) return { error: 'not_select' };
  const wanted = option.trim().toLowerCase();
  const match = Array.from(el.options).find(
    (item) => item.value.toLowerCase() === wanted || item.text.trim().toLowerCase() === wanted,
  );
  if (!match) return { error: 'no_option', options: Array.from(el.options, (item) => item.text.trim()).slice(0, 50) };
  el.focus();
  el.value = match.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
}

/** All of the page's text, for reading it in parts. */
export function pageText(): { title: string; url: string; text: string } {
  const text = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n');
  return { title: document.title, url: location.href, text: text.slice(0, 2_000_000) };
}

export function pageHasText(text: string): boolean {
  return (document.body?.innerText || '').includes(text);
}

/**
 * Shows, updates or removes the cue that a Bot is working on this page: a glow around the page and a bar at the bottom
 * with a stop button. `busy` hides it while the Bot clicks or takes a picture, so the cue is never in the way.
 */
export function pageOverlay(mode: 'show' | 'busy' | 'hide', label: string, stop: string): void {
  type Overlay = { host: HTMLElement; frame: HTMLElement; text: HTMLElement; button: HTMLElement };
  const world = globalThis as unknown as { __aelionBotOverlay?: Overlay };
  let overlay = world.__aelionBotOverlay;
  if (mode === 'hide') {
    overlay?.host.remove();
    world.__aelionBotOverlay = undefined;
    return;
  }
  if (!overlay || !overlay.host.isConnected) {
    const host = document.createElement('aelion-bot-overlay');
    host.style.cssText =
      'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:block;contain:strict';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .glow{position:fixed;inset:0;pointer-events:none;border-radius:0;
        box-shadow:inset 0 0 0 2px rgba(124,92,255,.85),inset 0 0 28px 6px rgba(124,92,255,.28);
        animation:breathe 2.4s ease-in-out infinite;transition:opacity .15s ease}
      @keyframes breathe{50%{box-shadow:inset 0 0 0 2px rgba(124,92,255,.6),inset 0 0 18px 3px rgba(124,92,255,.18)}}
      .bar{position:fixed;left:50%;bottom:18px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;
        padding:7px 7px 7px 14px;border-radius:999px;background:rgba(22,20,34,.92);color:#f4f2ff;
        font:500 13px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
        box-shadow:0 8px 28px rgba(0,0,0,.28),0 0 0 1px rgba(255,255,255,.08);pointer-events:auto;
        transition:opacity .15s ease;max-width:calc(100vw - 32px)}
      .dot{width:8px;height:8px;border-radius:50%;background:#8f7bff;box-shadow:0 0 0 0 rgba(143,123,255,.7);
        animation:pulse 1.6s ease-out infinite;flex:none}
      @keyframes pulse{70%{box-shadow:0 0 0 7px rgba(143,123,255,0)}100%{box-shadow:0 0 0 0 rgba(143,123,255,0)}}
      .text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      button{all:unset;cursor:pointer;padding:6px 12px;border-radius:999px;background:#fff;color:#1b1830;
        font:600 12px/1 inherit;flex:none}
      button:hover{background:#ece9ff}
      button:focus-visible{outline:2px solid #8f7bff;outline-offset:2px}
      .busy .bar,.busy .glow{opacity:0;pointer-events:none}`;
    const frame = document.createElement('div');
    const glow = document.createElement('div');
    glow.className = 'glow';
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.setAttribute('role', 'status');
    const dot = document.createElement('span');
    dot.className = 'dot';
    const text = document.createElement('span');
    text.className = 'text';
    const button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      void chrome.runtime.sendMessage({ type: 'aelion-stop' });
    });
    bar.append(dot, text, button);
    frame.append(glow, bar);
    root.append(style, frame);
    document.documentElement.append(host);
    overlay = world.__aelionBotOverlay = { host, frame, text, button };
  }
  overlay.text.textContent = label;
  overlay.button.textContent = stop;
  overlay.frame.classList.toggle('busy', mode === 'busy');
}
