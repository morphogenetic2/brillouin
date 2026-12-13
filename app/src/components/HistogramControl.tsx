import React, { useRef, useState } from 'react';
import type { ObjectPolarity, ThresholdSource } from '../core/types';

interface HistogramControlProps {
  bins: Uint32Array | null;
  otsuThreshold: number | null;
  currentThreshold: number | null;
  range: { min: number; max: number } | null;
  source: ThresholdSource;
  objectPolarity: ObjectPolarity;
  disabled: boolean;
  onPreviewThreshold: (t: number) => void;
  onCommitThreshold: (t: number) => void;
  onCancelThresholdDrag?: () => void;
}

function formatThresholdValue(val: number, source: ThresholdSource): string {
  if (source === 'brightfield') return String(Math.round(val));
  if (source === 'shift' || source === 'fwhm') return `${val.toFixed(3)} GHz`;
  return Math.abs(val) >= 100 ? val.toFixed(0) : val.toFixed(2);
}

export const HistogramControl: React.FC<HistogramControlProps> = ({
  bins,
  otsuThreshold,
  currentThreshold,
  range,
  source,
  objectPolarity,
  disabled,
  onPreviewThreshold,
  onCommitThreshold,
  onCancelThresholdDrag,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const width = 264;
  const height = 84;

  const isByte = source === 'brightfield';
  const minVal = isByte ? 0 : (range?.min ?? 0);
  const maxVal = isByte ? 255 : (range?.max ?? 1);
  const span = maxVal - minVal;

  const clientXToThresh = (clientX: number): number => {
    const svg = svgRef.current;
    if (!svg) return isByte ? 128 : minVal + span / 2;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return isByte ? 128 : minVal + span / 2;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    if (isByte) return Math.round(frac * 255);
    return minVal + frac * span;
  };

  const valToX = (val: number): number => {
    if (span <= 0) return width / 2;
    const frac = Math.max(0, Math.min(1, (val - minVal) / span));
    return frac * width;
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (disabled || !bins) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    onPreviewThreshold(clientXToThresh(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging || disabled) return;
    onPreviewThreshold(clientXToThresh(e.clientX));
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging) return;
    setDragging(false);
    onCommitThreshold(clientXToThresh(e.clientX));
  };

  const handlePointerCancel = () => {
    if (!dragging) return;
    setDragging(false);
    onCancelThresholdDrag?.();
  };

  let maxBin = 1;
  if (bins) {
    for (let i = 0; i < 256; i++) {
      if (bins[i]! > maxBin) maxBin = bins[i]!;
    }
  }

  const activeT = currentThreshold ?? otsuThreshold ?? (isByte ? 128 : minVal + span / 2);
  const activeX = valToX(activeT);
  const otsuX = otsuThreshold !== null ? valToX(otsuThreshold) : null;

  return (
    <div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        style={{
          width: '100%',
          height: 84,
          background: '#0b1220',
          border: '1px solid var(--border)',
          borderRadius: 5,
          cursor: disabled ? 'default' : 'ew-resize',
          display: 'block',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        {/* Shaded selected region */}
        {currentThreshold !== null && (
          <rect
            x={objectPolarity === 'dark' ? 0 : activeX}
            y={0}
            width={objectPolarity === 'dark' ? activeX : width - activeX}
            height={height}
            fill="rgba(34, 197, 94, 0.14)"
          />
        )}

        {/* Histogram bars */}
        {bins &&
          Array.from({ length: 128 }, (_, i) => {
            const v = (bins[i * 2]! + bins[i * 2 + 1]!) / 2;
            const barH = (Math.log1p(v) / Math.log1p(maxBin)) * (height - 8);
            const x = (i / 128) * width;
            return (
              <rect
                key={i}
                x={x}
                y={height - barH}
                width={width / 128 + 0.3}
                height={barH}
                fill="#475569"
              />
            );
          })}

        {/* Otsu marker */}
        {otsuX !== null && (
          <line
            x1={otsuX}
            y1={0}
            x2={otsuX}
            y2={height}
            stroke="#38bdf8"
            strokeWidth={1.5}
            strokeDasharray="3 2"
          />
        )}

        {/* Current threshold marker */}
        {currentThreshold !== null && (
          <g>
            <line x1={activeX} y1={0} x2={activeX} y2={height} stroke="#22c55e" strokeWidth={2} />
            <circle cx={activeX} cy={8} r={4} fill="#22c55e" />
          </g>
        )}
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginTop: 4,
          fontSize: 11,
          color: 'var(--text-secondary)',
        }}
        className="mono"
      >
        <span>Otsu: {otsuThreshold !== null ? formatThresholdValue(otsuThreshold, source) : '—'}</span>
        <span>
          Thresh: {currentThreshold !== null ? formatThresholdValue(currentThreshold, source) : 'none'}
        </span>
      </div>
    </div>
  );
};
