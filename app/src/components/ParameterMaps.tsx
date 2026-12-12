import React, { useEffect, useRef, useState } from 'react';
import {
  COLORMAP_OPTIONS,
  colormapCssGradient,
  getColormapOverlayStyle,
  sampleColormap,
} from '../core/colormaps';
import { RegionCode, type ColormapName, type GridGeometry, type ParameterKey } from '../core/types';
import { HelpTip } from './HelpTip';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;
function packRgba(r: number, g: number, b: number, a: number): number {
  return (
    IS_LITTLE_ENDIAN
      ? ((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)
      : ((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)
  ) >>> 0;
}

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
  mapOnly: boolean;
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
  mapOnly,
  onMaximize,
  onContextMenuCell,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);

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

  const cols = geom ? (mapOnly ? geom.nx : geom.N) : 0;
  const rows = geom ? (mapOnly ? geom.ny : geom.N) : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data || !geom || cols <= 0 || rows <= 0) return;

    const maxDim = Math.max(cols, rows);
    const minCell = maxDim <= 250 ? 2 : 1;
    const cellPx = Math.max(
      minCell,
      Math.min(24, Math.floor(Math.max(240, mapSizePx) / Math.max(1, maxDim))),
    );
    const widthPx = cols * cellPx;
    const heightPx = rows * cellPx;
    if (canvas.width !== widthPx || canvas.height !== heightPx) {
      canvas.width = widthPx;
      canvas.height = heightPx;
    }

    // Write all cols x rows cell colors + excluded tint into a single ImageData (fast even for 200x200+)
    let off = offscreenRef.current;
    if (!off || off.width !== cols || off.height !== rows) {
      off = document.createElement('canvas');
      off.width = cols;
      off.height = rows;
      offscreenRef.current = off;
    }
    const offCtx = off.getContext('2d')!;
    const imgData = offCtx.createImageData(cols, rows);
    const u32 = new Uint32Array(imgData.data.buffer);
    const noDataPacked = packRgba(30, 41, 59, 255);
    const span = hasRange && maxVal > minVal ? maxVal - minVal : 1;

    for (let j = 0; j < rows; j++) {
      const mapRow = j * geom.N;
      const dstRow = j * cols;
      for (let i = 0; i < cols; i++) {
        const idx = mapRow + i;
        const v = data[idx]!;
        const reg = regions ? regions[idx] : RegionCode.Background;
        if (reg === RegionCode.NoData || !Number.isFinite(v)) {
          u32[dstRow + i] = noDataPacked;
        } else {
          const t = hasRange ? (v - minVal) / span : 0.5;
          let [r, g, b] = sampleColormap(colormap, t);
          if (reg === RegionCode.Excluded) {
            if (colormap === 'gray') {
              r = Math.round(r * 0.55 + 245 * 0.45);
              g = Math.round(g * 0.55 + 158 * 0.45);
              b = Math.round(b * 0.55 + 11 * 0.45);
            } else {
              r = Math.round(r * 0.38 + 15 * 0.62);
              g = Math.round(g * 0.38 + 23 * 0.62);
              b = Math.round(b * 0.38 + 42 * 0.62);
            }
          }
          u32[dstRow + i] = packRgba(r, g, b, 255);
        }
      }
    }
    offCtx.putImageData(imgData, 0, 0);

    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, widthPx, heightPx);

    // Batched NaN & Excluded diagonal hatches (only when cells are >= 4 px wide so hatches stay crisp)
    if (cellPx >= 4) {
      ctx.beginPath();
      let hasNan = false;
      for (let j = 0; j < rows; j++) {
        const mapRow = j * geom.N;
        const y = j * cellPx;
        for (let i = 0; i < cols; i++) {
          const idx = mapRow + i;
          const reg = regions ? regions[idx] : RegionCode.Background;
          if (reg === RegionCode.NoData || !Number.isFinite(data[idx]!)) {
            const x = i * cellPx;
            ctx.moveTo(x, y + cellPx);
            ctx.lineTo(x + cellPx, y);
            hasNan = true;
          }
        }
      }
      if (hasNan) {
        ctx.strokeStyle = '#64748b';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      if (regions && colormap !== 'gray') {
        ctx.beginPath();
        let hasEx = false;
        for (let j = 0; j < rows; j++) {
          const mapRow = j * geom.N;
          const y = j * cellPx;
          for (let i = 0; i < cols; i++) {
            const idx = mapRow + i;
            if (regions[idx] === RegionCode.Excluded && Number.isFinite(data[idx]!)) {
              const x = i * cellPx;
              ctx.moveTo(x, y);
              ctx.lineTo(x + cellPx, y + cellPx);
              hasEx = true;
            }
          }
        }
        if (hasEx) {
          ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }

    // Colormap-aware borders: green/blue on grayscale; white BG + haloed magenta FG on Viridis/Cividis/Turbo
    if (regions) {
      const overlay = getColormapOverlayStyle(colormap);
      const drawBorder = (targetCode: number, stroke: string, widthPxBorder: number) => {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = widthPxBorder;
        ctx.beginPath();
        for (let j = 0; j < rows; j++) {
          const mapRow = j * geom.N;
          const y = j * cellPx;
          for (let i = 0; i < cols; i++) {
            if (regions[mapRow + i] !== targetCode) continue;
            const x = i * cellPx;
            if (i === 0 || regions[mapRow + (i - 1)] !== targetCode) {
              ctx.moveTo(x, y);
              ctx.lineTo(x, y + cellPx);
            }
            if (i === cols - 1 || regions[mapRow + (i + 1)] !== targetCode) {
              ctx.moveTo(x + cellPx, y);
              ctx.lineTo(x + cellPx, y + cellPx);
            }
            if (j === 0 || regions[(j - 1) * geom.N + i] !== targetCode) {
              ctx.moveTo(x, y);
              ctx.lineTo(x + cellPx, y);
            }
            if (j === rows - 1 || regions[(j + 1) * geom.N + i] !== targetCode) {
              ctx.moveTo(x, y + cellPx);
              ctx.lineTo(x + cellPx, y + cellPx);
            }
          }
        }
        ctx.stroke();
      };
      const baseW = Math.max(1.5, cellPx * 0.14);
      if (maxDim <= 80) {
        drawBorder(RegionCode.Background, overlay.bgBorderRgba, baseW * 0.85);
      }
      drawBorder(RegionCode.Foreground, 'rgba(0, 0, 0, 0.9)', baseW * 1.9);
      drawBorder(RegionCode.Foreground, overlay.fgHex, baseW);
    }
  }, [data, geom, regions, colormap, hasRange, minVal, maxVal, mapSizePx, cols, rows]);

  const widthStyle = { maxWidth: mapSizePx };
  const canvasStyle: React.CSSProperties =
    cols > 0 && rows > 0 ? { ...widthStyle, aspectRatio: `${cols} / ${rows}` } : widthStyle;

  const eventToCell = (e: React.MouseEvent<HTMLCanvasElement>): { i: number; j: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas || !geom || cols <= 0 || rows <= 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const i = Math.floor(((e.clientX - rect.left) / rect.width) * cols);
    const j = Math.floor(((e.clientY - rect.top) / rect.height) * rows);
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
        style={canvasStyle}
        title={
          canMaximize
            ? isMaximized
              ? mapOnly
                ? `${title} map shown in main viewer • Right-click for options`
                : 'Click to return to Brightfield • Right-click for options'
              : `Click to show ${title} map in main viewer • Right-click for options`
            : 'Right-click for options'
        }
        onClick={() => {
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
  mapOnly?: boolean;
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
  mapOnly = false,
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
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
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

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      resizeCleanupRef.current = null;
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
      cleanup();
    };

    const onCancel = () => {
      setIsResizing(false);
      cleanup();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    resizeCleanupRef.current = cleanup;
  };

  return (
    <div className="panel param-maps-panel">
      <div className="panel-title">
        <span>Parameter Maps</span>
        <div className="btn-row">
          {hasMultipleSlices && (
            <span className="check-row-with-help">
              <label
                className="toggle-switch"
                title={
                  lockStackScale
                    ? 'Stack scale: colormap min/max locked across all slices'
                    : 'Slice scale: colormap min/max auto-stretched per slice'
                }
              >
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="Colormap scale mode"
                  checked={lockStackScale}
                  onChange={onToggleLockStackScale}
                />
                <span className="toggle-track" aria-hidden="true">
                  <span className="toggle-thumb" />
                </span>
                <span className="toggle-label">{lockStackScale ? 'Stack' : 'Slice'}</span>
              </label>
              <HelpTip title="Slice vs. Stack Scale">
                <strong>Stack</strong> fixes each parameter&apos;s colormap min/max to the global
                range across all loaded Z-slices so colors stay directly comparable as you step
                through Z. <strong>Slice</strong> auto-stretches each slice individually.
              </HelpTip>
            </span>
          )}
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
          mapOnly={mapOnly}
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
          mapOnly={mapOnly}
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
          mapOnly={mapOnly}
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
