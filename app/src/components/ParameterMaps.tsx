import React, { useEffect, useRef, useState } from 'react';
import {
  COLORMAP_OPTIONS,
  colormapCssGradient,
  getColormapOverlayStyle,
  sampleColormap,
} from '../core/colormaps';
import { RegionCode, type ColormapName, type GridGeometry, type ParameterKey } from '../core/types';
import { HelpTip } from './HelpTip';

interface SingleMapProps {
  paramKey: ParameterKey;
  title: string;
  unit: string;
  data: Float64Array | null;
  fixedRange: { min: number; max: number } | null;
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  colormap: ColormapName;
  mapSizePx: number;
  isMaximized: boolean;
  onMaximize: (param: ParameterKey) => void;
  onContextMenuCell: (e: React.MouseEvent, param: ParameterKey, i: number, j: number) => void;
}

const SingleParameterMap: React.FC<SingleMapProps> = ({
  paramKey,
  title,
  unit,
  data,
  fixedRange,
  geom,
  regions,
  colormap,
  mapSizePx,
  isMaximized,
  onMaximize,
  onContextMenuCell,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  let minVal = fixedRange ? fixedRange.min : Number.POSITIVE_INFINITY;
  let maxVal = fixedRange ? fixedRange.max : Number.NEGATIVE_INFINITY;

  if (!fixedRange && data && geom) {
    for (let j = 0; j < geom.ny; j++) {
      for (let i = 0; i < geom.nx; i++) {
        const v = data[j * geom.N + i]!;
        if (Number.isFinite(v)) {
          if (v < minVal) minVal = v;
          if (v > maxVal) maxVal = v;
        }
      }
    }
  }

  const hasRange = Number.isFinite(minVal) && Number.isFinite(maxVal);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data || !geom) return;

    const cellPx = Math.max(6, Math.min(24, Math.floor(Math.max(240, mapSizePx) / Math.max(1, geom.N))));
    const size = geom.N * cellPx;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, size, size);

    const span = hasRange && maxVal > minVal ? maxVal - minVal : 1;

    for (let j = 0; j < geom.N; j++) {
      for (let i = 0; i < geom.N; i++) {
        const idx = j * geom.N + i;
        const v = data[idx]!;
        const reg = regions ? regions[idx] : RegionCode.Background;
        const x = i * cellPx;
        const y = j * cellPx;

        if (reg === RegionCode.NoData || !Number.isFinite(v)) {
          ctx.fillStyle = '#1e293b';
          ctx.fillRect(x, y, cellPx, cellPx);
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, y + cellPx);
          ctx.lineTo(x + cellPx, y);
          ctx.stroke();
        } else {
          const t = hasRange ? (v - minVal) / span : 0.5;
          const [r, g, b] = sampleColormap(colormap, t);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(x, y, cellPx, cellPx);

          if (reg === RegionCode.Excluded) {
            if (colormap === 'gray') {
              ctx.fillStyle = 'rgba(245, 158, 11, 0.45)';
              ctx.fillRect(x, y, cellPx, cellPx);
            } else {
              ctx.fillStyle = 'rgba(15, 23, 42, 0.62)';
              ctx.fillRect(x, y, cellPx, cellPx);
              ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(x, y);
              ctx.lineTo(x + cellPx, y + cellPx);
              ctx.stroke();
            }
          }
        }
      }
    }

    // Colormap-aware borders: green/blue on warm & grayscale maps; white BG + haloed magenta FG on Viridis/Turbo/Cividis
    if (regions) {
      const overlay = getColormapOverlayStyle(colormap);
      const drawBorder = (targetCode: number, stroke: string, widthPx: number) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = widthPx;
        ctx.beginPath();
        for (let j = 0; j < geom.N; j++) {
          for (let i = 0; i < geom.N; i++) {
            if (regions[j * geom.N + i] !== targetCode) continue;
            const x = i * cellPx;
            const y = j * cellPx;
            if (i === 0 || regions[j * geom.N + (i - 1)] !== targetCode) {
              ctx.moveTo(x, y);
              ctx.lineTo(x, y + cellPx);
            }
            if (i === geom.N - 1 || regions[j * geom.N + (i + 1)] !== targetCode) {
              ctx.moveTo(x + cellPx, y);
              ctx.lineTo(x + cellPx, y + cellPx);
            }
            if (j === 0 || regions[(j - 1) * geom.N + i] !== targetCode) {
              ctx.moveTo(x, y);
              ctx.lineTo(x + cellPx, y);
            }
            if (j === geom.N - 1 || regions[(j + 1) * geom.N + i] !== targetCode) {
              ctx.moveTo(x, y + cellPx);
              ctx.lineTo(x + cellPx, y + cellPx);
            }
          }
        }
        ctx.stroke();
      };
      const baseW = Math.max(1.5, cellPx * 0.14);
      drawBorder(RegionCode.Background, overlay.bgBorderRgba, baseW * 0.85);
      drawBorder(RegionCode.Foreground, 'rgba(0, 0, 0, 0.9)', baseW * 1.9);
      drawBorder(RegionCode.Foreground, overlay.fgHex, baseW);
    }
  }, [data, geom, regions, colormap, hasRange, minVal, maxVal, mapSizePx]);

  const widthStyle = { maxWidth: mapSizePx };

  const eventToCell = (e: React.MouseEvent<HTMLCanvasElement>): { i: number; j: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas || !geom) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const i = Math.floor(((e.clientX - rect.left) / rect.width) * geom.N);
    const j = Math.floor(((e.clientY - rect.top) / rect.height) * geom.N);
    if (i < 0 || i >= geom.nx || j < 0 || j >= geom.ny) return null;
    return { i, j };
  };

  const canMaximize = Boolean(data && geom);

  return (
    <div className={`param-map-card${isMaximized ? ' maximized' : ''}`}>
      <div className="param-map-header">
        <div style={{ fontWeight: 600, fontSize: 12 }}>
          {title} {unit && <span className="muted">({unit})</span>}
        </div>
        <button
          type="button"
          className={`icon-btn${isMaximized ? ' active' : ''}`}
          aria-label={`Maximize ${title} map`}
          title={isMaximized ? `Return to Brightfield` : `Show ${title} map in main viewer`}
          disabled={!canMaximize}
          onClick={() => onMaximize(paramKey)}
        >
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 6V2.5H6M10 2.5H13.5V6M13.5 10V13.5H10M6 13.5H2.5V10"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      <canvas
        ref={canvasRef}
        className={`param-map-canvas${canMaximize ? ' clickable' : ''}`}
        style={widthStyle}
        title={
          canMaximize
            ? isMaximized
              ? 'Double-click to return to Brightfield • Right-click for options'
              : `Double-click to show ${title} map in main viewer • Right-click for options`
            : 'Right-click for options'
        }
        onDoubleClick={() => {
          if (canMaximize) onMaximize(paramKey);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          const cell = eventToCell(e);
          if (cell) onContextMenuCell(e, paramKey, cell.i, cell.j);
        }}
      />
      <div
        className="colorbar"
        style={{ ...widthStyle, background: colormapCssGradient(colormap) }}
      />
      <div className="colorbar-labels" style={widthStyle}>
        <span>{hasRange ? minVal.toFixed(3) : '—'}</span>
        <span>{hasRange ? maxVal.toFixed(3) : '—'}</span>
      </div>
    </div>
  );
};

interface ParameterMapsProps {
  maps: Record<ParameterKey, Float64Array> | null;
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  colormap: ColormapName;
  maximizedParam: ParameterKey | null;
  hasMultipleSlices: boolean;
  lockStackScale: boolean;
  stackRanges: Record<ParameterKey, { min: number; max: number } | null>;
  onToggleLockStackScale: () => void;
  onChangeColormap: (c: ColormapName) => void;
  onMaximizeParam: (param: ParameterKey) => void;
  onContextMenuCell: (e: React.MouseEvent, param: ParameterKey, i: number, j: number) => void;
}

const DEFAULT_MAP_SIZE = 220;

export const ParameterMaps: React.FC<ParameterMapsProps> = ({
  maps,
  geom,
  regions,
  colormap,
  maximizedParam,
  hasMultipleSlices,
  lockStackScale,
  stackRanges,
  onToggleLockStackScale,
  onChangeColormap,
  onMaximizeParam,
  onContextMenuCell,
}) => {
  const [mapSizePx, setMapSizePx] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('bma_param_map_size'));
      if (Number.isFinite(saved) && saved >= 120 && saved <= 480) return saved;
    } catch {
      // ignore
    }
    return DEFAULT_MAP_SIZE;
  });
  const [isResizing, setIsResizing] = useState(false);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startX = e.clientX;
    const startSize = mapSizePx;
    setIsResizing(true);

    const calcNext = (ev: PointerEvent) => {
      const delta = Math.abs(ev.clientY - startY) >= Math.abs(ev.clientX - startX)
        ? ev.clientY - startY
        : ev.clientX - startX;
      return Math.max(120, Math.min(480, Math.round(startSize + delta)));
    };

    const onMove = (ev: PointerEvent) => {
      setMapSizePx(calcNext(ev));
    };

    const onUp = (ev: PointerEvent) => {
      const finalSize = calcNext(ev);
      setMapSizePx(finalSize);
      setIsResizing(false);
      try {
        localStorage.setItem('bma_param_map_size', String(finalSize));
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <div className="panel param-maps-panel">
      <div className="panel-title">
        <span>Parameter Maps</span>
        <div className="btn-row">
          {hasMultipleSlices && (
            <span className="check-row-with-help">
              <label className="check-row" style={{ fontSize: 11, textTransform: 'none' }}>
                <input
                  type="checkbox"
                  checked={lockStackScale}
                  onChange={onToggleLockStackScale}
                />
                Lock scale across stack
              </label>
              <HelpTip title="Lock Scale Across Stack">
                Fixes each parameter&apos;s colormap min/max to the global range across all loaded
                Z-slices so colors stay directly comparable as you step through Z. Uncheck to
                auto-stretch each slice individually.
              </HelpTip>
            </span>
          )}
          <span className="muted mono">{mapSizePx} px</span>
          <span className="muted">Colormap:</span>
          <select
            aria-label="Colormap"
            value={colormap}
            onChange={(e) => onChangeColormap(e.target.value as ColormapName)}
          >
            {COLORMAP_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="param-maps-grid">
        <SingleParameterMap
          paramKey="shift"
          title="Shift"
          unit="GHz"
          data={maps?.shift ?? null}
          fixedRange={lockStackScale ? stackRanges.shift : null}
          geom={geom}
          regions={regions}
          colormap={colormap}
          mapSizePx={mapSizePx}
          isMaximized={maximizedParam === 'shift'}
          onMaximize={onMaximizeParam}
          onContextMenuCell={onContextMenuCell}
        />
        <SingleParameterMap
          paramKey="fwhm"
          title="FWHM"
          unit="GHz"
          data={maps?.fwhm ?? null}
          fixedRange={lockStackScale ? stackRanges.fwhm : null}
          geom={geom}
          regions={regions}
          colormap={colormap}
          mapSizePx={mapSizePx}
          isMaximized={maximizedParam === 'fwhm'}
          onMaximize={onMaximizeParam}
          onContextMenuCell={onContextMenuCell}
        />
        <SingleParameterMap
          paramKey="amplitude"
          title="Amplitude"
          unit="a.u."
          data={maps?.amplitude ?? null}
          fixedRange={lockStackScale ? stackRanges.amplitude : null}
          geom={geom}
          regions={regions}
          colormap={colormap}
          mapSizePx={mapSizePx}
          isMaximized={maximizedParam === 'amplitude'}
          onMaximize={onMaximizeParam}
          onContextMenuCell={onContextMenuCell}
        />
      </div>

      <div
        role="separator"
        aria-label="Resize parameter maps"
        title="Drag corner to resize maps (double-click to reset)"
        className={`corner-resize-handle${isResizing ? ' dragging' : ''}`}
        onPointerDown={handleResizePointerDown}
        onDoubleClick={() => {
          setMapSizePx(DEFAULT_MAP_SIZE);
          try {
            localStorage.setItem('bma_param_map_size', String(DEFAULT_MAP_SIZE));
          } catch {
            // ignore
          }
        }}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path
            d="M12 3L3 12M12 7L7 12M12 11L11 12"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
};
