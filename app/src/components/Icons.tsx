import React from 'react';

interface IconProps {
  size?: number;
}

const Svg: React.FC<{ size?: number; children: React.ReactNode }> = ({ size = 14, children }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ flexShrink: 0 }}
  >
    {children}
  </svg>
);

export const IconFolder: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3l1.4 1.5H13a1.2 1.2 0 0 1 1.2 1.2v6.1A1.2 1.2 0 0 1 13 13H3a1.2 1.2 0 0 1-1.2-1.2V4.2Z" />
  </Svg>
);

export const IconSave: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M3 2.5h8.2L13.5 4.8V13a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1Z" />
    <path d="M5 2.5v3.5h5.5V2.5M5 14V9.5h6V14" />
  </Svg>
);

export const IconCube3D: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5L8 1.8Z" />
    <path d="M8 14.2V8m0 0 5.5-3M8 8 2.5 5" />
  </Svg>
);

export const IconBucket: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M3.2 8.2 7.8 3.6a1.1 1.1 0 0 1 1.6 0l3.2 3.2a1.1 1.1 0 0 1 0 1.6l-3.8 3.8a1.6 1.6 0 0 1-2.3 0L3.2 9.5a1 1 0 0 1 0-1.3Z" />
    <path d="M5.4 6 2.8 3.4" />
    <path d="M13.2 10.6c.8 1.1 1.1 1.8 1.1 2.4a1.2 1.2 0 1 1-2.4 0c0-.6.4-1.3 1.3-2.4Z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconBrush: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M12.8 2.2a1.7 1.7 0 0 1 0 2.4l-5.6 5.6-2.4-2.4 5.6-5.6a1.7 1.7 0 0 1 2.4 0Z" />
    <path d="M4.8 7.8C3.2 8.4 2.5 9.8 2.2 12.8c2.6-.3 4.3-1 5-2.6" />
  </Svg>
);

export const IconEraser: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="m7.2 13.5-4.3-4.3a1.4 1.4 0 0 1 0-2L8 2.1a1.4 1.4 0 0 1 2 0l3.9 3.9a1.4 1.4 0 0 1 0 2l-4.7 5.5H7.2Z" />
    <path d="M5.5 6.5 9.8 10.8M7.2 13.5h6.3" />
  </Svg>
);

export const IconPolygon: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M3 4.5 9.5 2.5 13.5 7 11 13 3.5 11.5 3 4.5Z" />
    <circle cx="3" cy="4.5" r="1" fill="currentColor" />
    <circle cx="9.5" cy="2.5" r="1" fill="currentColor" />
    <circle cx="13.5" cy="7" r="1" fill="currentColor" />
    <circle cx="11" cy="13" r="1" fill="currentColor" />
    <circle cx="3.5" cy="11.5" r="1" fill="currentColor" />
  </Svg>
);

export const IconLasso: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <ellipse cx="8" cy="6.8" rx="5.5" ry="4" />
    <circle cx="5.2" cy="10.2" r="1.2" />
    <path d="M5.2 11.4c0 1.4 1.2 2.4 3 2.4" />
  </Svg>
);

export const IconMarquee: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <rect x="2.5" y="3" width="11" height="10" rx="0.8" strokeDasharray="2.4 1.8" />
  </Svg>
);

export const IconUndo: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M4.5 6H10a3.5 3.5 0 1 1 0 7H7" />
    <path d="M6.8 3.5 4.2 6l2.6 2.5" />
  </Svg>
);

export const IconRedo: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M11.5 6H6a3.5 3.5 0 1 0 0 7h3" />
    <path d="M9.2 3.5 11.8 6 9.2 8.5" />
  </Svg>
);

export const IconWand: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="m2.5 13.5 7.2-7.2M9.5 3.2V1.8M12.8 6.5h1.4M11.8 4.2l1-1M7.2 4.2l-1-1M11.8 8.8l1 1" />
  </Svg>
);

export const IconTrash: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M2.8 4.5h10.4M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5" />
  </Svg>
);

export const IconCopy: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
    <path d="M10.5 5.5V3.7A1.2 1.2 0 0 0 9.3 2.5H3.7A1.2 1.2 0 0 0 2.5 3.7v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8" />
  </Svg>
);

export const IconInvert: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 2.5a5.5 5.5 0 0 1 0 11V2.5Z" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconFillHoles: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
    <rect x="5.5" y="5.5" width="5" height="5" rx="0.8" fill="currentColor" />
  </Svg>
);

export const IconFilterSmall: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M2.5 3h11L9.5 8v4.5l-3 1.2V8L2.5 3Z" />
  </Svg>
);

export const IconFit: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
  </Svg>
);

export const IconMaps: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <rect x="2.2" y="2.2" width="4.8" height="4.8" rx="0.8" />
    <rect x="9" y="2.2" width="4.8" height="4.8" rx="0.8" />
    <rect x="2.2" y="9" width="4.8" height="4.8" rx="0.8" />
    <rect x="9" y="9" width="4.8" height="4.8" rx="0.8" />
  </Svg>
);

export const IconStats: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M2.5 13.5h11M4.5 13.5V8.5M8 13.5V4.5M11.5 13.5V6.5" strokeWidth="1.8" />
  </Svg>
);

export const IconSliders: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    <circle cx="5.5" cy="4.5" r="1.4" fill="var(--bg-panel)" />
    <circle cx="10.5" cy="8" r="1.4" fill="var(--bg-panel)" />
    <circle cx="6.5" cy="11.5" r="1.4" fill="var(--bg-panel)" />
  </Svg>
);

export const IconDownload: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M8 2.5v7.5M5.2 7.5 8 10.3l2.8-2.8M2.5 13h11" />
  </Svg>
);

export const IconMarqueeZoom: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <rect x="2.5" y="2.5" width="9" height="9" rx="1" strokeDasharray="2.5 2" />
    <path d="m10.5 10.5 3 3" />
  </Svg>
);

export const IconXRangeZoom: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M3 2.5v11M13 2.5v11M5.5 8h5M7.2 6.2 5.4 8l1.8 1.8M8.8 6.2 10.6 8 8.8 9.8" />
  </Svg>
);

export const IconReset: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6L13 6M13 2.8V6H9.8" />
  </Svg>
);

export const IconHelp: React.FC<IconProps> = ({ size }) => (
  <Svg size={size}>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.2 6.2a1.9 1.9 0 0 1 3.6.7c0 1.2-1.8 1.4-1.8 2.5" />
    <circle cx="8" cy="11.6" r="0.6" fill="currentColor" stroke="none" />
  </Svg>
);

export const IconMaximizeWin: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
    <rect x="2" y="2" width="8" height="8" rx="0.8" />
  </svg>
);

export const IconRestoreWin: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
    <rect x="1.8" y="3.6" width="6.6" height="6.6" rx="0.7" />
    <path d="M3.6 3.6V2.2C3.6 1.9 3.9 1.6 4.2 1.6H9.8C10.1 1.6 10.4 1.9 10.4 2.2V7.8C10.4 8.1 10.1 8.4 9.8 8.4H8.4" />
  </svg>
);

export const IconCloseWin: React.FC = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" />
  </svg>
);
