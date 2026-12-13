import React, { useRef, useState } from 'react';

export interface DualRangeSliderProps {
  label: string;
  value: readonly [number, number];
  accentColor: string;
  onChange: (next: [number, number]) => void;
}

export const DualRangeSlider: React.FC<DualRangeSliderProps> = ({
  label,
  value,
  accentColor,
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<{
    kind: 'min' | 'max' | 'range';
    startPct: number;
    startMin: number;
    startMax: number;
  } | null>(null);
  const [activeThumb, setActiveThumb] = useState<'min' | 'max' | 'range' | null>(null);

  const [minVal, maxVal] = value;
  const lastEmittedRef = useRef<[number, number]>([minVal, maxVal]);
  lastEmittedRef.current = [minVal, maxVal];

  const emitChange = (nextMin: number, nextMax: number) => {
    const [curMin, curMax] = lastEmittedRef.current;
    if (nextMin === curMin && nextMax === curMax) return;
    lastEmittedRef.current = [nextMin, nextMax];
    onChange([nextMin, nextMax]);
  };

  const clientXToPct = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
  };

  const startDrag = (
    e: React.PointerEvent<HTMLElement>,
    kind: 'min' | 'max' | 'range',
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const track = trackRef.current;
    if (!track) return;
    track.setPointerCapture(e.pointerId);
    const startPct = clientXToPct(e.clientX);
    dragModeRef.current = { kind, startPct, startMin: minVal, startMax: maxVal };
    setActiveThumb(kind);
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const track = trackRef.current;
    if (!track) return;
    const pct = clientXToPct(e.clientX);
    // Pick whichever thumb is closer (tie-break toward right if at 0, left if at 100)
    const dMin = Math.abs(pct - minVal);
    const dMax = Math.abs(pct - maxVal);
    const kind: 'min' | 'max' = dMin < dMax || (dMin === dMax && pct < minVal) ? 'min' : 'max';
    track.setPointerCapture(e.pointerId);
    dragModeRef.current = { kind, startPct: pct, startMin: minVal, startMax: maxVal };
    setActiveThumb(kind);
    if (kind === 'min') {
      emitChange(Math.min(pct, maxVal), maxVal);
    } else {
      emitChange(minVal, Math.max(pct, minVal));
    }
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragModeRef.current;
    if (!d) return;
    const pct = clientXToPct(e.clientX);
    if (d.kind === 'min') {
      const nextMin = Math.max(0, Math.min(d.startMax, pct));
      emitChange(nextMin, d.startMax);
    } else if (d.kind === 'max') {
      const nextMax = Math.min(100, Math.max(d.startMin, pct));
      emitChange(d.startMin, nextMax);
    } else {
      const span = d.startMax - d.startMin;
      let nextMin = d.startMin + (pct - d.startPct);
      nextMin = Math.max(0, Math.min(100 - span, Math.round(nextMin)));
      emitChange(nextMin, nextMin + span);
    }
  };

  const endDrag = () => {
    if (!dragModeRef.current) return;
    dragModeRef.current = null;
    setActiveThumb(null);
  };

  const handleThumbKeyDown = (kind: 'min' | 'max') => (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (kind === 'min') emitChange(Math.max(0, minVal - step), maxVal);
      else emitChange(minVal, Math.max(minVal, maxVal - step));
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (kind === 'min') emitChange(Math.min(maxVal, minVal + step), maxVal);
      else emitChange(minVal, Math.min(100, maxVal + step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (kind === 'min') emitChange(0, maxVal);
      else emitChange(minVal, minVal);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (kind === 'min') emitChange(maxVal, maxVal);
      else emitChange(minVal, 100);
    }
  };

  const isClipped = minVal > 0 || maxVal < 100;

  return (
    <div
      ref={trackRef}
      className="dual-range"
      title="Drag left/right handles to clip ends, drag bar to slide slab, double-click to reset"
      onPointerDown={handleTrackPointerDown}
      onPointerMove={handleTrackPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={() => emitChange(0, 100)}
    >
      <div className="dual-range-track" />
      <div
        className={`dual-range-fill${isClipped ? ' slidable' : ''}${activeThumb === 'range' ? ' active' : ''}`}
        style={{
          left: `${minVal}%`,
          width: `${Math.max(0, maxVal - minVal)}%`,
          background: accentColor,
        }}
        onPointerDown={(e) => {
          if (isClipped) startDrag(e, 'range');
        }}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} min`}
        aria-valuemin={0}
        aria-valuemax={maxVal}
        aria-valuenow={minVal}
        className={`dual-range-thumb${activeThumb === 'min' ? ' active' : ''}`}
        style={{
          left: `${minVal}%`,
          borderColor: accentColor,
          zIndex: activeThumb === 'min' || minVal > 95 ? 3 : 2,
        }}
        onPointerDown={(e) => startDrag(e, 'min')}
        onKeyDown={handleThumbKeyDown('min')}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} max`}
        aria-valuemin={minVal}
        aria-valuemax={100}
        aria-valuenow={maxVal}
        className={`dual-range-thumb${activeThumb === 'max' ? ' active' : ''}`}
        style={{
          left: `${maxVal}%`,
          borderColor: accentColor,
          zIndex: activeThumb === 'max' ? 3 : 2,
        }}
        onPointerDown={(e) => startDrag(e, 'max')}
        onKeyDown={handleThumbKeyDown('max')}
      />
    </div>
  );
};
