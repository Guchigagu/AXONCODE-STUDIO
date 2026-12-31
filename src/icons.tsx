import React from "react";

type IconName =
  | "files"
  | "pseudo"
  | "guide"
  | "search"
  | "graph"
  | "settings"
  | "chevron"
  | "close"
  | "chat"
  | "detail"
  | "send"
  | "sparkle"
  | "copy"
  | "note"
  | "folder"
  | "check"
  | "arrowLeft"
  | "plus"
  | "minus"
  | "refresh"
  | "lock"
  | "book"
  | "fit"
  | "trash"
  | "key"
  | "eye"
  | "eyeOff"
  | "code"
  | "external";

const paths: Record<IconName, React.ReactNode> = {
  files: (
    <>
      <path d="M2.5 4.5h4l1.2 1.5h5.8v6.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
      <path d="M2.5 7h11" />
    </>
  ),
  pseudo: (
    <>
      <path d="M5.5 3.5 2.5 8l3 4.5" />
      <path d="M10.5 3.5 13.5 8l-3 4.5" />
      <path d="M9 3 7 13" />
    </>
  ),
  guide: (
    <>
      <circle cx="3.6" cy="12.4" r="1.3" />
      <circle cx="8" cy="8" r="1.3" />
      <circle cx="12.4" cy="3.6" r="1.3" />
      <path d="M4.7 11.3 6.9 9.1M9.1 6.9l2.2-2.2" />
    </>
  ),
  search: (
    <>
      <circle cx="7.2" cy="7.2" r="4.2" />
      <path d="m10.4 10.4 3 3" />
    </>
  ),
  graph: (
    <>
      <circle cx="4" cy="4.2" r="1.6" />
      <circle cx="12" cy="4.8" r="1.6" />
      <circle cx="7.5" cy="12" r="1.6" />
      <path d="M5.2 4.8 10.6 4.6M4.8 5.6l2.1 5M11.2 6.2 8.3 10.9" />
    </>
  ),
  settings: (
    <g transform="scale(0.6667)" strokeWidth={1.8}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </g>
  ),
  chevron: <path d="m5.5 3 4.5 5-4.5 5" />,
  close: <path d="m3.5 3.5 9 9M12.5 3.5l-9 9" />,
  chat: (
    <>
      <path d="M2.5 4.2a1.2 1.2 0 0 1 1.2-1.2h8.6a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H6l-2.8 2.3V10.8a1.2 1.2 0 0 1-.7-1z" />
      <path d="M5 6.2h6M5 8.2h4" />
    </>
  ),
  detail: (
    <>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="5.5" cy="4.5" r="1.1" fill="var(--panel)" />
      <circle cx="10.5" cy="8" r="1.1" fill="var(--panel)" />
      <circle cx="6.5" cy="11.5" r="1.1" fill="var(--panel)" />
    </>
  ),
  send: <path d="M2.5 8 13.5 2.5 10 13.5 7.6 9.4z" />,
  sparkle: (
    <>
      <path d="M8 2.2c.4 2.5 1.3 3.4 3.8 3.8-2.5.4-3.4 1.3-3.8 3.8-.4-2.5-1.3-3.4-3.8-3.8C6.7 5.6 7.6 4.7 8 2.2Z" />
      <path d="M12.2 9.6c.2 1.2.6 1.6 1.8 1.8-1.2.2-1.6.6-1.8 1.8-.2-1.2-.6-1.6-1.8-1.8 1.2-.2 1.6-.6 1.8-1.8Z" />
    </>
  ),
  copy: (
    <>
      <rect x="5.2" y="5.2" width="8" height="8.2" rx="1.2" />
      <path d="M10.8 5.2V3.8a1.2 1.2 0 0 0-1.2-1.2H3.8a1.2 1.2 0 0 0-1.2 1.2v5.8a1.2 1.2 0 0 0 1.2 1.2h1.4" />
    </>
  ),
  note: (
    <>
      <path d="M3.2 2.8h7l2.6 2.6v7.8H3.2z" />
      <path d="M10.2 2.8v2.6h2.6M5.4 8h5M5.4 10.2h3.4" />
    </>
  ),
  folder: <path d="M2.5 4.5h4l1.2 1.5h5.8v6.5h-11z" />,
  check: <path d="m3 8.4 3.2 3.2L13 4.6" />,
  arrowLeft: <path d="M9.5 3 4.5 8l5 5" />,
  plus: <path d="M8 3v10M3 8h10" />,
  minus: <path d="M3 8h10" />,
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13 2.8v2.7h-2.7" />
    </>
  ),
  lock: (
    <>
      <rect x="3.5" y="7.2" width="9" height="6.2" rx="1.2" />
      <path d="M5.4 7.2V5.2a2.6 2.6 0 0 1 5.2 0v2" />
    </>
  ),
  book: (
    <>
      <path d="M2.8 3.4h4.1c.6 0 1.1.5 1.1 1.1v8.2c0-.6-.5-1.1-1.1-1.1H2.8z" />
      <path d="M13.2 3.4H9.1C8.5 3.4 8 3.9 8 4.5v8.2c0-.6.5-1.1 1.1-1.1h4.1z" />
    </>
  ),
  fit: (
    <>
      <path d="M2.8 6V3.4a.6.6 0 0 1 .6-.6H6M10 2.8h2.6a.6.6 0 0 1 .6.6V6M13.2 10v2.6a.6.6 0 0 1-.6.6H10M6 13.2H3.4a.6.6 0 0 1-.6-.6V10" />
    </>
  ),
  trash: (
    <>
      <path d="M3 4.5h10M6 4.5V3h4v1.5M4.3 4.5l.6 8.3h6.2l.6-8.3" />
      <path d="M6.6 7v3.4M9.4 7v3.4" />
    </>
  ),
  key: (
    <>
      <circle cx="5.4" cy="9.6" r="2.7" />
      <path d="m7.4 7.6 5.6-5.6M10.3 4.7l1.6 1.6M11.8 3.2l1.6 1.6" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8Z" />
      <circle cx="8" cy="8" r="1.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M2.4 2.4l11.2 11.2M6.6 4c.5-.1.9-.2 1.4-.2 3.8 0 6.2 4.2 6.2 4.2s-.8 1.4-2.1 2.6M9.9 11.3c-.6.5-1.3.9-1.9.9C4.2 12.2 1.8 8 1.8 8s.9-1.6 2.4-2.8" />
    </>
  ),
  code: (
    <>
      <path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9 3 7 13" />
    </>
  ),
  external: (
    <>
      <path d="M7 3.2H3.4v9.4h9.4V9" />
      <path d="M9.2 2.8h4v4M13 3l-5.4 5.4" />
    </>
  ),
};

export function Icon({ name, className, size }: { name: IconName; className?: string; size?: number }) {
  return (
    <svg
      className={`ic ${className ?? ""}`}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

export type { IconName };
