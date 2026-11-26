import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

interface HelpTipProps {
  title: string;
  children: React.ReactNode;
  ariaLabel?: string;
}

const POPOVER_WIDTH = 276;
const VIEWPORT_PAD = 10;

export const HelpTip: React.FC<HelpTipProps> = ({ title, children, ariaLabel }) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const reposition = useCallback(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popH = popRef.current?.offsetHeight ?? 130;
    const popW = popRef.current?.offsetWidth ?? POPOVER_WIDTH;

    let left = rect.left + rect.width / 2 - popW / 2;
    left = Math.max(VIEWPORT_PAD, Math.min(window.innerWidth - popW - VIEWPORT_PAD, left));

    // Prefer opening below; flip above if near bottom edge
    let top = rect.bottom + 8;
    if (top + popH > window.innerHeight - VIEWPORT_PAD) {
      top = Math.max(VIEWPORT_PAD, rect.top - popH - 8);
    }

    setCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        btnRef.current?.contains(target) ||
        popRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScrollOrResize = () => reposition();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, reposition]);

  return (
    <span className="helptip-anchor">
      <button
        ref={btnRef}
        type="button"
        className={`helptip-btn${open ? ' open' : ''}`}
        aria-label={ariaLabel ?? `Help: ${title}`}
        aria-expanded={open}
        title={`Info: ${title}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        ?
      </button>
      {open && (
        <div
          ref={popRef}
          role="dialog"
          aria-label={title}
          className="helptip-popover"
          style={
            coords
              ? { top: coords.top, left: coords.left, width: POPOVER_WIDTH }
              : { visibility: 'hidden', width: POPOVER_WIDTH }
          }
          onClick={(e) => e.stopPropagation()}
        >
          <div className="helptip-popover-header">
            <span className="helptip-popover-title">{title}</span>
            <button
              type="button"
              className="helptip-close"
              aria-label="Close help tip"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }}
            >
              ×
            </button>
          </div>
          <div className="helptip-popover-body">{children}</div>
        </div>
      )}
    </span>
  );
};
