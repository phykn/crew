import type { CSSProperties } from 'react';
import { COLORS } from '../crew';

// Kit icons drawn on a 20px grid; every tile shares one color, so a new skill needs only its shape
const ICONS: Record<string, React.ReactNode> = {
  list: <path d="M6 6h9M6 10h9M6 14h9M3.5 6h.5M3.5 10h.5M3.5 14h.5" />,
  sparkle: <path d="M10 3l1.6 4.4L16 9l-4.4 1.6L10 15l-1.6-4.4L4 9l4.4-1.6z" fill="currentColor" />,
  code: <path d="M7.5 6L4 10l3.5 4M12.5 6L16 10l-3.5 4" />,
  clipboard: <path d="M7.5 3.5h5v3h-5zM7.5 5H5v11.5h10V5h-2.5M7.5 11l2 2 3.5-3.5" />,
  ruler: <path d="M3 13L13 3l4 4L7 17zM6 10l1.5 1.5M8.5 7.5L10 9M11 5l1.5 1.5" />,
  eye: (
    <>
      <path d="M2.5 10s3-5 7.5-5 7.5 5 7.5 5-3 5-7.5 5-7.5-5-7.5-5z" />
      <circle cx="10" cy="10" r="2" fill="currentColor" />
    </>
  ),
  check: <path d="M4.5 10.5l3.5 3.5 7.5-8" />,
  bug: (
    <>
      <ellipse cx="10" cy="11" rx="3.5" ry="4.5" fill="currentColor" />
      <path d="M10 6.5V4M6.5 9H3.5M16.5 9h-3M6.5 13H3.5M16.5 13h-3M7.5 5l1 1.5M12.5 5l-1 1.5" />
    </>
  ),
  palette: (
    <>
      <path d="M10 3a7 7 0 1 0 0 14c1 0 1.5-.7 1.2-1.6-.4-1 .3-1.9 1.3-1.9H15a2 2 0 0 0 2-2A7 7 0 0 0 10 3z" />
      <circle cx="6.5" cy="9" r="1" fill="currentColor" />
      <circle cx="9.5" cy="6.2" r="1" fill="currentColor" />
      <circle cx="13" cy="7.5" r="1" fill="currentColor" />
    </>
  ),
  book: <path d="M3.5 4.5h4.5a2 2 0 0 1 2 2V16a2 2 0 0 0-2-2H3.5zM16.5 4.5H12a2 2 0 0 0-2 2V16a2 2 0 0 1 2-2h4.5z" />,
  image: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="1.5" />
      <path d="M3.5 14l4-4 3 3 2-2 4 3.5" />
      <circle cx="13" cy="7.5" r="1.2" fill="currentColor" />
    </>
  ),
  puzzle: <path d="M4 7h3.2a2 2 0 1 1 3.6 0H14v3.2a2 2 0 1 1 0 3.6V17H4z" />,
  scroll: <path d="M6 4h9v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1h9v1a2 2 0 0 0 2 2M6 4a2 2 0 0 0-2 2v7M9 8h3M9 11h3" />,
  browser: (
    <>
      <rect x="3" y="4" width="14" height="12" rx="1.5" />
      <path d="M3 7.5h14M5.5 5.8h.5M7.5 5.8h.5" />
    </>
  ),
};

// The panel's tabs, drawn like the kit icons
const TAB_ICONS: Record<string, React.ReactNode> = {
  chat: (
    <path d="M4 4.5h12a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM7 9h.5M10 9h.5M13 9h.5" />
  ),
  log: ICONS.list,
  memory: ICONS.book,
  crew: (
    <path d="M10 2.5c.8 2.6 4 4.2 4 7.5a4 4 0 0 1-8 0c0-1.8.9-2.7 1.8-3.6 0 1.8.9 2.4 1.6 2.6C8.6 6.8 9.4 4.7 10 2.5zM4 17l12-2.4M4 14.6L16 17" />
  ),
  workflow: (
    <>
      <rect x="7" y="2.5" width="6" height="4" rx="1" />
      <rect x="2.5" y="13.5" width="6" height="4" rx="1" />
      <rect x="11.5" y="13.5" width="6" height="4" rx="1" />
      <path d="M10 6.5V10M5.5 13.5V10h9v3.5" />
    </>
  ),
  connect: <path d="M7.5 2.5v4M12.5 2.5v4M5 6.5h10v3a5 5 0 0 1-10 0zM10 14.5v3" />,
};

function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

// Always beside its name, so a screen reader skips it
export function KitIcon({ icon }: { icon: string }) {
  return (
    <span className="kit-icon" aria-hidden="true">
      <Glyph>{ICONS[icon] ?? ICONS.puzzle}</Glyph>
    </span>
  );
}

// What became of a log line: done, failed, waiting or sent back, at work, or only said
const MARKS: Record<string, React.ReactNode> = {
  ok: ICONS.check,
  bad: <path d="M6 6l8 8M14 6l-8 8" />,
  wait: <path d="M10 5v6M10 14.5v.5" />,
  work: <path d="M7.5 5.5l6 4.5-6 4.5z" fill="currentColor" />,
  info: <circle cx="10" cy="10" r="2" fill="currentColor" />,
};

export function MarkIcon({ state }: { state: string }) {
  return <Glyph>{MARKS[state]}</Glyph>;
}

export function TabIcon({ tab }: { tab: string }) {
  return (
    <span className="tab-icon">
      <Glyph>{TAB_ICONS[tab]}</Glyph>
    </span>
  );
}

// A member's color in the camp, beside their name
export function MemberDot({ base }: { base: string }) {
  const color = COLORS[base];
  return <span className="hired-dot" style={color ? ({ '--tag': color } as CSSProperties) : undefined} />;
}

export function Chevron() {
  return (
    <svg viewBox="0 0 20 20" className="icon chevron" aria-hidden="true">
      <path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function FolderIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path
        d="M2 5.5A1.5 1.5 0 0 1 3.5 4h4l2 2h7A1.5 1.5 0 0 1 18 7.5v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 2 14.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10M9 9v4M11 9v4" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function DownIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M10 4v11M5 10.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function UpIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M10 16V5M5 9.5l5-5 5 5" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M16 10H5M9.5 5l-5 5 5 5" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M6 6l8 8M14 6l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function PencilIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M4 16l1-4 8-8 3 3-8 8zM11 6l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function ExplorerIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path
        d="M3 3h5v4H3zM11 9h6v3.5h-6zM11 14.5h6V18h-6zM5.5 7v9h5.5M5.5 10.75h5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function FitIcon() {
  return (
    <svg viewBox="0 0 20 20" className="icon" aria-hidden="true">
      <path d="M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4" fill="none" stroke="currentColor" strokeWidth="2.5" />
    </svg>
  );
}
