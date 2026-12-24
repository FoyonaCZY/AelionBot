import type React from 'react';
export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const shapes: Record<string, React.ReactNode> = {
    mic: (
      <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>
    ),
    micOff: (
      <>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 12.2 4.7M12 18v3M3 3l18 18" />
      </>
    ),
    record: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
      </>
    ),
    speaker: (
      <>
        <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5Z" />
        <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
      </>
    ),
    stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2" />,
    phone: (
      <>
        <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
        <path d="M10.5 18.5h3" />
      </>
    ),
    plugin: (
      <path d="M9 3H5a2 2 0 0 0-2 2v4h2a3 3 0 0 1 0 6H3v4a2 2 0 0 0 2 2h4v-2a3 3 0 0 1 6 0v2h4a2 2 0 0 0 2-2v-4h-2a3 3 0 0 1 0-6h2V5a2 2 0 0 0-2-2h-4v2a3 3 0 0 1-6 0V3Z" />
    ),
    user: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5" />
      </>
    ),
    sliders: (
      <>
        <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10" />
        <circle cx="9" cy="6" r="2" />
        <circle cx="15" cy="12" r="2" />
        <circle cx="9" cy="18" r="2" />
      </>
    ),
    appearance: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 3v18M12 6h5m-5 4h8m-8 4h8m-8 4h5" />
      </>
    ),
    chart: (
      <>
        <path d="M4 4v16h16M8 16v-5m5 5V6m5 10V9" />
      </>
    ),
    bell: (
      <>
        <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2Z" />
        <path d="M10 21h4" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    shield: (
      <>
        <path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z" />
        <path d="m8 12 3 3 5-6" />
      </>
    ),
    message: (
      <>
        <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2V11.5A8.5 8.5 0 0 1 10.5 3h2a8.5 8.5 0 0 1 8.5 8.5Z" />
        <path d="M7 9h9M7 13h6" />
      </>
    ),
    back: <path d="m14 5-7 7 7 7" />,
    code: <path d="m8 7-5 5 5 5m8-10 5 5-5 5M13.5 4l-3 16" />,
    slides: (
      <>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M12 16v4m-4 0h8M7.5 12.5l3-3 2.5 2.5 3.5-3.5" />
      </>
    ),
    table: (
      <>
        <rect x="3.5" y="4" width="17" height="16" rx="2" />
        <path d="M3.5 9.5h17m-17 5h17M9.5 4v16" />
      </>
    ),
    pdf: (
      <>
        <path d="M6 3h8.5L19 7.5V21H6z" />
        <path d="M14 3v5h5M9 17.5c2-1 4-4.6 3.6-6.6-.3-1.4-1.8-.4-.9 1.5.9 1.8 2.5 3.5 3.8 3.7" />
      </>
    ),
    cloud: <path d="M7 19a4.5 4.5 0 0 1-.5-9 6 6 0 0 1 11.5 1.5A3.8 3.8 0 0 1 17.5 19z" />,
    more: (
      <>
        <circle cx="6" cy="12" r=".8" />
        <circle cx="12" cy="12" r=".8" />
        <circle cx="18" cy="12" r=".8" />
      </>
    ),
    info: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v6M12 7h.01" />
      </>
    ),
    memory: (
      <>
        <rect x="5" y="5" width="14" height="14" rx="3" />
        <path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3M9 9h6v6H9z" />
      </>
    ),
    bot: (
      <>
        <rect x="4" y="7" width="16" height="13" rx="4" />
        <path d="M12 3v4M8 12v2M16 12v2M9 17h6M1 11v5M23 11v5" />
      </>
    ),
    edit: (
      <>
        <path d="m14 5 5 5M4 20l5-1L20 8a3.5 3.5 0 0 0-5-5L4 14z" />
      </>
    ),
    trash: (
      <>
        <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    search: (
      <>
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m16 16 4 4" />
      </>
    ),
    settings: (
      <>
        <path d="m9 3-.5 3-2 1-3-.5-1.5 3 2.5 2v2l-2.5 2 1.5 3 3-.5 2 1 .5 3h4l.5-3 2-1 3 .5 1.5-3-2.5-2v-2l2.5-2-1.5-3-3 .5-2-1-.5-3z" />
        <circle cx="11" cy="12" r="3" />
      </>
    ),
    computer: (
      <>
        <rect x="3" y="4" width="18" height="13" rx="2" />
        <path d="M8 21h8M12 17v4" />
      </>
    ),
    send: <path d="m5 12 7-7 7 7M12 5v15" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    minus: <path d="M5 12h14" />,
    check: <path d="m5 12 4 4L19 6" />,
    alert: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v6M12 17h.01" />
      </>
    ),
    pause: (
      <>
        <path d="M8 6v12M16 6v12" />
      </>
    ),
    copy: (
      <>
        <rect x="8" y="8" width="12" height="13" rx="2" />
        <path d="M16 8V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4" />
      </>
    ),
    file: (
      <>
        <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6" />
        <path d="M8 13h8M8 17h5" />
      </>
    ),
    terminal: (
      <>
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <path d="m6 9 3 3-3 3M12 15h5" />
      </>
    ),
    restart: <path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5" />,
    download: (
      <>
        <path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" />
      </>
    ),
    folder: <path d="M3 5h7l2 3h9v12H3z" />,
    fork: (
      <>
        <circle cx="6" cy="5" r="2" />
        <circle cx="18" cy="5" r="2" />
        <circle cx="12" cy="19" r="2" />
        <path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5" />
      </>
    ),
    archive: (
      <>
        <rect x="3" y="4" width="18" height="5" rx="1" />
        <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
      </>
    ),
    arrow: <path d="m8 5 7 7-7 7" />,
    down: <path d="m6 9 6 6 6-6" />,
    globe: (
      <>
        <circle cx="12" cy="12" r="9" />
        <ellipse cx="12" cy="12" rx="4" ry="9" />
        <path d="M3 12h18" />
      </>
    ),
    expand: <path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5" />,
    shrink: <path d="M9 4v5H4m11-5v5h5M9 20v-5H4m11 5v-5h5" />,
    book: (
      <>
        <path d="M3 4h7l2 2 2-2h7v16h-7l-2 2-2-2H3zM12 6v16" />
      </>
    ),
    bookmark: <path d="M17.5 20.5 12 16.6l-5.5 3.9V5a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 17.5 5Z" />,
    pin: (
      <>
        <path d="M12 17v5" />
        <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6a1 1 0 0 1 1-1h.5a1.5 1.5 0 0 0 0-3h-9a1.5 1.5 0 0 0 0 3H8a1 1 0 0 1 1 1Z" />
      </>
    ),
    sparkle: (
      <path d="M12 3c.5 4.4 2.6 6.5 7 7-4.4.5-6.5 2.6-7 7-.5-4.4-2.6-6.5-7-7 4.4-.5 6.5-2.6 7-7ZM18.5 15.5c.2 1.8 1 2.6 2.5 2.8-1.5.2-2.3 1-2.5 2.7-.2-1.7-1-2.5-2.5-2.7 1.5-.2 2.3-1 2.5-2.8Z" />
    ),
    chevron: <path d="m9 6 6 6-6 6" />,
    palette: (
      <>
        <path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.7-.8 1.7-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-3.9-4-7.2-9-7.2Z" />
        <circle cx="7.5" cy="11" r="1" />
        <circle cx="10" cy="7" r="1" />
        <circle cx="15" cy="7.5" r="1" />
      </>
    ),
    canvas: (
      <>
        <rect x="3" y="4" width="18" height="14" rx="2" />
        <path d="M3 8h18M7 12h5M7 15h8M16 12h1" />
      </>
    ),
    key: (
      <>
        <circle cx="8" cy="15.5" r="4.5" />
        <path d="m11.2 12.3 8.3-8.3M16.5 7l2.5 2.5M13.5 10l2 2" />
      </>
    ),
    card: (
      <>
        <rect x="2.5" y="5" width="19" height="14" rx="3" />
        <path d="M2.5 9.700h19M6.5 14.800h4" />
      </>
    ),
    contact: (
      <>
        <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
        <circle cx="8.7" cy="10.3" r="2.2" />
        <path d="M5.3 16a3.5 3.5 0 0 1 6.8 0M15 9.500h3.500M15 13.500h3.5" />
      </>
    ),
    lock: (
      <>
        <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
        <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
      </>
    ),
    eye: (
      <>
        <path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z" />
        <circle cx="12" cy="12" r="2.8" />
      </>
    ),
    eyeOff: (
      <>
        <path d="M3 3l18 18" />
        <path d="M10.6 5.7A11.4 11.4 0 0 1 12 5.5c6.2 0 10 6.5 10 6.5a18 18 0 0 1-3.3 4.1" />
        <path d="M6.6 6.6A17.7 17.7 0 0 0 2 12s3.8 6.5 10 6.5c1.7 0 3.2-.4 4.5-1" />
        <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      </>
    ),
    film: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M7 4v16M17 4v16M3 8h4M3 12h18M3 16h4M17 8h4M17 16h4" />
      </>
    ),
    video: (
      <>
        <rect x="3" y="5.5" width="13" height="13" rx="2.5" />
        <path d="m16 10 5-3v10l-5-3" />
      </>
    ),
    play: <path d="M7.5 5.5v13l11-6.5-11-6.5Z" fill="currentColor" stroke="none" />,
    scissors: (
      <>
        <circle cx="6.5" cy="7" r="2.5" />
        <circle cx="6.5" cy="17" r="2.5" />
        <path d="M8.6 8.6 20 17.5M8.6 15.4 20 6.5" />
      </>
    ),
    speakerOff: (
      <>
        <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5Z" />
        <path d="m16 9.5 5 5m0-5-5 5" />
      </>
    ),
    camera: (
      <>
        <path d="M4 8.5A2 2 0 0 1 6 6.5h2.2l1.4-2h4.8l1.4 2H18a2 2 0 0 1 2 2V17.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z" />
        <circle cx="12" cy="13" r="3.2" />
      </>
    ),
    timeline: (
      <>
        <path d="M3 6h18M3 12h18M3 18h18" />
        <rect x="5" y="4.5" width="7" height="3" rx="1" fill="currentColor" stroke="none" />
        <rect x="10" y="10.5" width="9" height="3" rx="1" fill="currentColor" stroke="none" />
        <rect x="7" y="16.5" width="6" height="3" rx="1" fill="currentColor" stroke="none" />
      </>
    ),
    captions: (
      <>
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <path d="M7 13h4M13 13h4M7 16h7" />
      </>
    ),
    stepBack: (
      <>
        <path d="M6 6v12" />
        <path d="M17.5 6.5 9.5 12l8 5.5v-11Z" />
      </>
    ),
    stepForward: (
      <>
        <path d="M18 6v12" />
        <path d="M6.5 6.5 14.5 12l-8 5.5v-11Z" />
      </>
    ),
    repeat: (
      <>
        <path d="M17 3.5 20 6.5 17 9.5" />
        <path d="M4 11V9.5a3 3 0 0 1 3-3h13" />
        <path d="M7 20.5 4 17.5 7 14.5" />
        <path d="M20 13v1.5a3 3 0 0 1-3 3H4" />
      </>
    ),
    undo: (
      <>
        <path d="M8 7H4v4" />
        <path d="M4 11a7.5 7.5 0 1 1 2.2 5.3" />
      </>
    ),
    redo: (
      <>
        <path d="M16 7h4v4" />
        <path d="M20 11a7.5 7.5 0 1 0-2.2 5.3" />
      </>
    ),
    waveform: <path d="M4 12v0M7.5 8v8M11 5v14M14.5 9v6M18 6.5v11M21 11v2" />,
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon={name}
    >
      {shapes[name] || shapes.file}
    </svg>
  );
}
