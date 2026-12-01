import type { ReactNode } from 'react';

export type IconName = 'arrow' | 'down' | 'up' | 'plus' | 'close' | 'menu' | 'check' | 'windows' | 'mac';

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, ReactNode> = {
    arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
    down: <path d="M12 4v15m-6-6 6 6 6-6" />,
    up: <path d="M12 20V5m-6 6 6-6 6 6" />,
    plus: <path d="M5 12h14M12 5v14" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    menu: <path d="M4 8h16M4 16h16" />,
    check: <path d="m5 12 4 4L19 6" />,
    windows: <path d="m3 5 8-1v7H3zm10-1 8-1v8h-8zM3 13h8v7l-8-1zm10 0h8v8l-8-1z" fill="currentColor" stroke="none" />,
    mac: (
      <>
        <path d="M6 5h12a1 1 0 0 1 1 1v8H5V6a1 1 0 0 1 1-1z" />
        <path d="M3 17h18" />
      </>
    ),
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
    >
      {paths[name]}
    </svg>
  );
}
