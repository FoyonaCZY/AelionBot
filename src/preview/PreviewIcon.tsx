import type React from 'react';

export function PreviewIcon({ name }: { name: string }) {
  const paths: Record<string, React.ReactNode> = {
    rect: <rect x="4" y="4" width="16" height="16" rx="2" strokeDasharray="3 3" />,
    arrow: <path d="M5 19 19 5M8 5h11v11" />,
    text: <path d="M4 5h16M12 5v15M8 20h8" />,
    comment: <path d="M4 4h16v13H9l-5 4V4m4 5h8m-8 4h5" />,
    compare: <path d="M3 5h7v14H3zm11 0h7v14h-7zM12 3v18" />,
    edit: (
      <>
        <path d="m15 4 5 5M4 20l5-1L20 8a3.5 3.5 0 0 0-5-5L4 14z" />
      </>
    ),
    desktop: (
      <>
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8m-4-4v4" />
      </>
    ),
    tablet: (
      <>
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="M12 17h.01" />
      </>
    ),
    phone: (
      <>
        <rect x="7" y="2" width="10" height="20" rx="2" />
        <path d="M12 18h.01" />
      </>
    ),
    code: (
      <>
        <path d="m8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18" />
      </>
    ),
    eye: (
      <>
        <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
    refresh: (
      <>
        <path d="M20 7v5h-5M4 17v-5h5" />
        <path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1" />
      </>
    ),
    external: (
      <>
        <path d="M14 3h7v7m0-7L10 14M10 3H4a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6" />
      </>
    ),
    fit: (
      <>
        <rect x="6" y="7" width="12" height="10" rx="1" />
        <path d="M7 3H3v4m14-4h4v4M3 17v4h4m10 0h4v-4" />
      </>
    ),
    close: <path d="m6 6 12 12M18 6 6 18" />,
    expand: <path d="M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6" />,
    dock: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M14 4v16" />
      </>
    ),
    plus: <path d="M5 12h14M12 5v14" />,
    minus: <path d="M5 12h14" />,
    up: <path d="m6 15 6-6 6 6" />,
    down: <path d="m6 9 6 6 6-6" />,
    undo: <path d="M8 5 4 9l4 4M4 9h10a5.5 5.5 0 0 1 0 11h-4" />,
    redo: <path d="m16 5 4 4-4 4m4-4H10a5.5 5.5 0 0 0 0 11h4" />,
    more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.6" />,
    search: <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 4.5 4.5" />,
    filter: <path d="M4 6h16M7 12h10M10 18h4" />,
    outline: <path d="M4 6h16M8 12h12M8 18h9M4 12h.01M4 18h.01" />,
    folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
    copy: <path d="M9 9h11v11H9zM15 9V4H4v11h5" />,
    collapse: <path d="M4 4h16v16H4zM15 4v16m-7-11 3 3-3 3" />,
    left: <path d="m14 6-6 6 6 6" />,
    right: <path d="m10 6 6 6-6 6" />,
    save: (
      <>
        <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" />
      </>
    ),
    image: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="8" cy="8" r="1" />
        <path d="m3 17 6-6 4 4 3-3 5 5" />
      </>
    ),
    pages: (
      <>
        <rect x="3" y="4" width="5" height="16" rx="1" />
        <rect x="12" y="4" width="9" height="16" rx="1" />
      </>
    ),
  };
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name] || paths.image}
    </svg>
  );
}
