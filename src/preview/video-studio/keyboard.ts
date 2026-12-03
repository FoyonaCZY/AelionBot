// The studio's keyboard map, close to what Premiere, Final Cut and DaVinci people already know. One table drives
// both the handler and the shortcuts help, so they never disagree.

export type StudioCommand =
  | 'play-toggle'
  | 'shuttle-back'
  | 'shuttle-stop'
  | 'shuttle-forward'
  | 'frame-back'
  | 'frame-forward'
  | 'frame-back-10'
  | 'frame-forward-10'
  | 'go-start'
  | 'go-end'
  | 'prev-edit'
  | 'next-edit'
  | 'nudge-back'
  | 'nudge-forward'
  | 'nudge-back-10'
  | 'nudge-forward-10'
  | 'tool-select'
  | 'tool-blade'
  | 'tool-trim'
  | 'split'
  | 'split-all'
  | 'delete'
  | 'ripple-delete'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'select-all'
  | 'deselect'
  | 'undo'
  | 'redo'
  | 'snap-toggle'
  | 'marker-add'
  | 'mark-in'
  | 'mark-out'
  | 'clear-in-out'
  | 'go-in'
  | 'go-out'
  | 'play-range'
  | 'loop-toggle'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-fit'
  | 'enable-toggle'
  | 'export'
  | 'help';

export interface KeyPress {
  readonly key: string;
  readonly code?: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

/** One binding: the physical key (KeyboardEvent.code, so it works under any layout or input method) or a key name. */
interface Binding {
  readonly command: StudioCommand;
  readonly code?: string;
  readonly key?: string;
  /** ⌘ on macOS, Ctrl elsewhere. */
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
}

const BINDINGS: readonly Binding[] = [
  { command: 'play-toggle', code: 'Space' },
  { command: 'shuttle-back', code: 'KeyJ' },
  { command: 'shuttle-stop', code: 'KeyK' },
  { command: 'shuttle-forward', code: 'KeyL' },
  { command: 'frame-back', key: 'ArrowLeft' },
  { command: 'frame-forward', key: 'ArrowRight' },
  { command: 'frame-back-10', key: 'ArrowLeft', shift: true },
  { command: 'frame-forward-10', key: 'ArrowRight', shift: true },
  { command: 'go-start', key: 'Home' },
  { command: 'go-end', key: 'End' },
  { command: 'go-start', key: 'ArrowLeft', mod: true },
  { command: 'go-end', key: 'ArrowRight', mod: true },
  { command: 'prev-edit', key: 'ArrowUp' },
  { command: 'next-edit', key: 'ArrowDown' },
  { command: 'nudge-back', code: 'Comma' },
  { command: 'nudge-forward', code: 'Period' },
  { command: 'nudge-back-10', code: 'Comma', shift: true },
  { command: 'nudge-forward-10', code: 'Period', shift: true },
  { command: 'tool-select', code: 'KeyV' },
  { command: 'tool-blade', code: 'KeyB' },
  { command: 'tool-trim', code: 'KeyT' },
  { command: 'split', code: 'KeyB', mod: true },
  { command: 'split', code: 'KeyS' },
  { command: 'split-all', code: 'KeyB', mod: true, shift: true },
  { command: 'split-all', code: 'KeyS', shift: true },
  { command: 'delete', key: 'Delete' },
  { command: 'delete', key: 'Backspace' },
  { command: 'ripple-delete', key: 'Delete', shift: true },
  { command: 'ripple-delete', key: 'Backspace', shift: true },
  { command: 'copy', code: 'KeyC', mod: true },
  { command: 'paste', code: 'KeyV', mod: true },
  { command: 'duplicate', code: 'KeyD', mod: true },
  { command: 'select-all', code: 'KeyA', mod: true },
  { command: 'deselect', code: 'KeyA', mod: true, shift: true },
  { command: 'undo', code: 'KeyZ', mod: true },
  { command: 'redo', code: 'KeyZ', mod: true, shift: true },
  { command: 'redo', code: 'KeyY', mod: true },
  { command: 'snap-toggle', code: 'KeyN' },
  { command: 'marker-add', code: 'KeyM' },
  { command: 'mark-in', code: 'KeyI' },
  { command: 'mark-out', code: 'KeyO' },
  { command: 'clear-in-out', code: 'KeyX', alt: true },
  { command: 'go-in', code: 'KeyI', shift: true },
  { command: 'go-out', code: 'KeyO', shift: true },
  { command: 'play-range', code: 'Slash' },
  { command: 'loop-toggle', code: 'KeyL', mod: true },
  { command: 'zoom-in', code: 'Equal', mod: true },
  { command: 'zoom-in', code: 'Equal' },
  { command: 'zoom-out', code: 'Minus', mod: true },
  { command: 'zoom-out', code: 'Minus' },
  { command: 'zoom-fit', code: 'KeyZ', shift: true },
  { command: 'enable-toggle', code: 'KeyE', shift: true },
  { command: 'export', code: 'KeyE', mod: true },
  { command: 'help', key: '?', shift: true },
  { command: 'help', code: 'Slash', shift: true },
];

/** The command a key press asks for, or undefined. `mac` decides whether ⌘ or Ctrl is the modifier. */
export function studioCommand(press: KeyPress, mac: boolean): StudioCommand | undefined {
  const mod = mac ? Boolean(press.metaKey) : Boolean(press.ctrlKey);
  // The other platform's modifier is never ours: Ctrl+letter on a Mac belongs to the system.
  if (mac ? press.ctrlKey : press.metaKey) return undefined;
  for (const binding of BINDINGS) {
    if (Boolean(binding.mod) !== mod || Boolean(binding.alt) !== Boolean(press.altKey)) continue;
    if (Boolean(binding.shift) !== Boolean(press.shiftKey)) continue;
    if (binding.code ? binding.code !== press.code : binding.key !== press.key) continue;
    return binding.command;
  }
  return undefined;
}

/** Commands that act on the selected clips: only while the timeline is shown. */
export const TIMELINE_COMMANDS: ReadonlySet<StudioCommand> = new Set<StudioCommand>([
  'tool-select',
  'tool-blade',
  'tool-trim',
  'split',
  'split-all',
  'delete',
  'ripple-delete',
  'copy',
  'paste',
  'duplicate',
  'select-all',
  'deselect',
  'snap-toggle',
  'nudge-back',
  'nudge-forward',
  'nudge-back-10',
  'nudge-forward-10',
  'zoom-in',
  'zoom-out',
  'zoom-fit',
  'enable-toggle',
  'prev-edit',
  'next-edit',
]);

/** The shortcuts help, in groups; labels are zh-CN i18n keys, each key a key cap. */
export const SHORTCUT_GROUPS: ReadonlyArray<{
  readonly title: string;
  readonly items: ReadonlyArray<{ readonly keys: readonly string[]; readonly label: string }>;
}> = [
  {
    title: '播放',
    items: [
      { keys: ['Space'], label: '播放 / 暂停' },
      { keys: ['J', 'K', 'L'], label: '倒放 · 停止 · 快放（多按加速）' },
      { keys: ['←', '→'], label: '上一帧 / 下一帧' },
      { keys: ['⇧←', '⇧→'], label: '后退 / 前进 10 帧' },
      { keys: ['↑', '↓'], label: '上一个 / 下一个剪辑点' },
      { keys: ['Home', 'End'], label: '到开头 / 到结尾' },
      { keys: ['I', 'O'], label: '设入点 / 出点' },
      { keys: ['⇧I', '⇧O'], label: '跳到入点 / 出点' },
      { keys: ['⌥X'], label: '清除入出点' },
      { keys: ['/'], label: '播放入点到出点' },
      { keys: ['⌘L'], label: '循环播放' },
    ],
  },
  {
    title: '剪辑',
    items: [
      { keys: ['V'], label: '选择工具' },
      { keys: ['B'], label: '切割工具' },
      { keys: ['T'], label: '修剪工具（滑动、滑移）' },
      { keys: ['S', '⌘B'], label: '在播放头分割' },
      { keys: ['⇧S', '⇧⌘B'], label: '分割所有轨道' },
      { keys: ['Delete'], label: '删除' },
      { keys: ['⇧Delete'], label: '波纹删除' },
      { keys: ['⌘C', '⌘V'], label: '复制 / 粘贴到播放头' },
      { keys: ['⌘D'], label: '创建副本' },
      { keys: [',', '.'], label: '左移 / 右移一帧（⇧ 十帧）' },
      { keys: ['⇧E'], label: '启用 / 停用片段' },
      { keys: ['M'], label: '添加标记' },
      { keys: ['⌘Z', '⇧⌘Z'], label: '撤销 / 重做' },
    ],
  },
  {
    title: '时间轴',
    items: [
      { keys: ['N'], label: '吸附开关' },
      { keys: ['⌘+', '⌘−'], label: '放大 / 缩小' },
      { keys: ['⇧Z'], label: '缩放到适合' },
      { keys: ['⌘A'], label: '全选' },
      { keys: ['⌥'], label: '点击片段：只选画面或声音' },
      { keys: ['⇧'], label: '拖动片段边缘：波纹修剪' },
      { keys: ['⌥'], label: '拖动片段边缘：卷动编辑' },
      { keys: ['⌘E'], label: '导出' },
      { keys: ['?'], label: '快捷键' },
    ],
  },
];
