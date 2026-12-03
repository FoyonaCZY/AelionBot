// Glyphs only the studio draws, on the same 24 grid and 1.6 stroke as the app's icons (src/ui/Icon.tsx).

const PATHS = {
  ripple: 'M9 6H4.5v12H9M15 6h4.5v12H15M15 12H9m0 0 2.5-2.5M9 12l2.5 2.5',
  text: 'M6 6.5h12M12 6.5V19',
  image:
    'M5.5 5h13A2.5 2.5 0 0 1 21 7.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9A2.5 2.5 0 0 1 5.5 5ZM3.5 16 8 11.5l4 4 3-3 5.5 5.5',
  music: 'M9 17.5V6l10-2v11.5M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM19 15.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  blend: 'M14.5 12a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM20.5 12a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Z',
  pointer: 'M6 4.5 18 12l-5.5 1.2L15.6 19l-2.3 1-3.1-5.8L6 17.5V4.5Z',
  blade: 'M12 3v4M12 11v10M8 11h8M7.5 7h9l-1.5 4h-6L7.5 7Z',
  trim: 'M8 5v14M16 5v14M4.5 9 8 12l-3.5 3M19.5 9 16 12l3.5 3',
  magnet: 'M6 4.5h3.5v7a2.5 2.5 0 0 0 5 0v-7H18v7a6 6 0 0 1-12 0v-7ZM6 8h3.5M14.5 8H18',
  marker: 'M7 4.5h10v9.5l-5 4.5-5-4.5V4.5Z',
  inPoint: 'M10 5H6.5v14H10M13 12h6M16 9l3 3-3 3',
  outPoint: 'M14 5h3.5v14H14M11 12H5M8 9l-3 3 3 3',
  loop: 'M17 8.5H8a3.5 3.5 0 0 0 0 7h1M7 15.5h9a3.5 3.5 0 0 0 0-7h-1M15 6l2 2.5L15 11M9 13l-2 2.5L9 18',
  link: 'M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1',
  unlink:
    'M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1M4 4l16 16',
  keyframe: 'M12 4.5 19.5 12 12 19.5 4.5 12 12 4.5Z',
  prev: 'm14.5 7-5 5 5 5',
  next: 'm9.5 7 5 5-5 5',
  fit: 'M4.5 9V4.5H9M15 4.5h4.5V9M19.5 15v4.5H15M9 19.5H4.5V15',
  grid: 'M4.5 4.5h15v15h-15zM9.5 4.5v15M14.5 4.5v15M4.5 9.5h15M4.5 14.5h15',
  safe: 'M4.5 6.5h15v11h-15zM7.5 9h9v6h-9z',
  speed: 'M5 16a7 7 0 1 1 14 0M12 16l3.5-4.5M8 16h.01M16 16h.01',
  reverse: 'M9 7 4.5 11.5 9 16M4.5 11.5H14a5 5 0 0 1 0 10h-1',
  freeze: 'M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9',
  fx: 'M6 18.5 8.5 5.5h6M7 11.5h5.5M13.5 11l5 7.5M18.5 11l-5 7.5',
  wand: 'M5 19 15.5 8.5M14 5.5V3.5M18.5 9.5h2M17.5 6.5 19 5M12 9.5l2.5 2.5',
  shape: 'M4.5 13.5h8v6h-8zM16 4.5a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z',
  gear: 'M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8',
  keyboard:
    'M4.5 6.5h15a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 16V8a1.5 1.5 0 0 1 1.5-1.5ZM7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M8 14h8',
  handle: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  panelLeft: 'M4.5 5h15v14h-15zM9.5 5v14',
  panelRight: 'M4.5 5h15v14h-15zM14.5 5v14',
  addTrack: 'M4.5 7h10M4.5 12h10M4.5 17h6M17.5 14v6M14.5 17h6',
  caption: 'M4.5 6.5h15v11h-15zM7.5 11h4M7.5 14h9',
} as const;

export type StudioGlyphName = keyof typeof PATHS;

export function Glyph({ name, size = 16, filled = false }: { name: StudioGlyphName; size?: number; filled?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
