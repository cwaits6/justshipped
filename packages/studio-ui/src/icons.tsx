// SPDX-License-Identifier: Apache-2.0
// Simple line icons, drawn inline. Each is decorative: the control beside it carries the words.
import type { ReactNode } from "react";

function Icon({ size = 16, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export const CopyIcon = () => (
  <Icon size={15}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" />
  </Icon>
);

export const DownloadIcon = ({ size = 15 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M12 4v11m0 0-4-4m4 4 4-4M5 19h14" />
  </Icon>
);

export const ShareIcon = () => (
  <Icon>
    <path d="M12 15V4m0 0L8 8m4-4 4 4M6 13v5a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-5" />
  </Icon>
);

export const RefineIcon = () => (
  <Icon size={15}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </Icon>
);

export const CheckIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M20 6 9 17l-5-5" />
  </Icon>
);

export const AlertIcon = () => (
  <Icon size={15}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5M12 16.5v.01" />
  </Icon>
);

export const BackIcon = () => (
  <Icon size={15}>
    <path d="M19 12H5m0 0 6-6m-6 6 6 6" />
  </Icon>
);

export const PaletteIcon = () => (
  <Icon size={17}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="8.5" cy="10" r="1.3" />
    <circle cx="12" cy="7.5" r="1.3" />
    <circle cx="15.5" cy="10" r="1.3" />
    <path d="M12 21a3 3 0 0 1 0-6h2" />
  </Icon>
);

export const SettingsIcon = () => (
  <Icon size={17}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </Icon>
);

export const MoonIcon = () => (
  <Icon size={17}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </Icon>
);

export const SunIcon = () => (
  <Icon size={17}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Icon>
);

export const SparkIcon = () => (
  <Icon size={16}>
    <path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
  </Icon>
);

export const ChevronIcon = () => (
  <Icon size={15}>
    <path d="m9 6 6 6-6 6" />
  </Icon>
);

export const LockIcon = () => (
  <Icon size={14}>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Icon>
);

/** The mark for each kind of piece in the kit. */
export function PieceIcon({ kind, channel }: { kind: string; channel?: string }) {
  if (kind === "social") {
    const name = channel?.toLowerCase();
    if (name === "linkedin") return <span className="pico-text">in</span>;
    if (name === "x") return <span className="pico-text">X</span>;
    if (name === "instagram") {
      return (
        <Icon>
          <rect x="4" y="4" width="16" height="16" rx="4.5" />
          <circle cx="12" cy="12" r="3.6" />
          <circle cx="16.8" cy="7.2" r="0.6" />
        </Icon>
      );
    }
    if (name === "bluesky") {
      return (
        <Icon>
          <path d="M12 11c-1.5-3-5-6.5-7-6.5S3 7 4 9.5s3.5 3 5.5 2.5c-3 1-4 3.5-1.5 5s4-1.5 4-3.5c0 2 1.5 5 4 3.5s1.5-4-1.5-5c2 .5 4.5 0 5.5-2.5s1-5-1-5-5.5 3.5-7 6.5z" />
        </Icon>
      );
    }
    return (
      <Icon>
        <path d="M4 5h16v11H9l-5 4z" />
      </Icon>
    );
  }
  if (kind === "post") {
    return (
      <Icon>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5M9 13h6M9 17h4" />
      </Icon>
    );
  }
  if (kind === "email") {
    return (
      <Icon>
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m3.5 7 8.5 6 8.5-6" />
      </Icon>
    );
  }
  if (kind === "chat") {
    if (channel === "slack") return <span className="pico-text">#</span>;
    return (
      <Icon>
        <path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4 4v-4.2A2.5 2.5 0 0 1 5 12.5z" />
        <path d="M9 9.5h6" />
      </Icon>
    );
  }
  if (kind === "launch") {
    return (
      <Icon>
        <path d="M12 3c3 2 5 5.5 5 9.5V16H7v-3.5C7 8.5 9 5 12 3z" />
        <path d="M9.5 16 8 20.5M14.5 16l1.5 4.5M12 9.5v.01" />
      </Icon>
    );
  }
  if (kind === "store") {
    return (
      <Icon>
        <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
        <path d="M10.5 18.5h3" />
      </Icon>
    );
  }
  if (kind === "video") {
    return (
      <Icon>
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <path d="m10 9.5 4.5 2.5-4.5 2.5z" />
      </Icon>
    );
  }
  if (kind === "support") {
    return (
      <Icon>
        <circle cx="9" cy="8" r="3" />
        <path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 5.5a3 3 0 0 1 0 5M17.5 14a5 5 0 0 1 3 5" />
      </Icon>
    );
  }
  if (kind === "developer") {
    return (
      <Icon>
        <path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" />
      </Icon>
    );
  }
  if (kind === "feed") {
    return (
      <Icon>
        <path d="M5 11a8 8 0 0 1 8 8M5 5a14 14 0 0 1 14 14" />
        <circle cx="6" cy="18" r="1.2" />
      </Icon>
    );
  }
  return (
    <Icon>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" />
      <circle cx="4.5" cy="12" r="1" />
      <circle cx="4.5" cy="18" r="1" />
    </Icon>
  );
}
