import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  COLORMAP_OPTIONS,
  colormapCssGradient,
  getColormapOverlayStyle,
  getColormapPackedLut,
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

/**
 * Builds run-merged unit-cell (0..cols, 0..rows) outer contour Path2D for `targetCode`,
 * shared across Shift / FWHM / Amplitude cards so contours are scanned once instead of 12x.
 */
function buildUnitCellContour(
  regions: Uint8Array,
  stride: number,
  cols: number,
  rows: number,
  targetCode: number,
): Path2D | null {
  if (typeof Path2D === 'undefined' || cols <= 0 || rows <= 0) return null;
  const path = new Path2D();
  let hasSegments = false;

  for (let j = 0; j < rows; j++) {
    const rowOff = j * stride;
    const prevRowOff = (j - 1) * stride;
    const nextRowOff = (j + 1) * stride;

    let runStart = -1;
    for (let i = 0; i <= cols; i++) {
      const hasTop =
        i < cols &&
        regions[rowOff + i] === targetCode &&
        (j === 0 || regions[prevRowOff + i] !== targetCode);
      if (hasTop) {
        if (runStart < 0) runStart = i;
      } else if (runStart >= 0) {
        path.moveTo(runStart, j);
        path.lineTo(i, j);
        hasSegments = true;
        runStart = -1;
      }
    }

    runStart = -1;
    for (let i = 0; i <= cols; i++) {
      const hasBot =
        i < cols &&
        regions[rowOff + i] === targetCode &&
        (j === rows - 1 || regions[nextRowOff + i] !== targetCode);
      if (hasBot) {
        if (runStart < 0) runStart = i;
      } else if (runStart >= 0) {
        path.moveTo(runStart, j + 1);
        path.lineTo(i, j + 1);
        hasSegments = true;
        runStart = -1;
      }
    }
  }

  for (let i = 0; i < cols; i++) {
    let runStart = -1;
    for (let j = 0; j <= rows; j++) {
      const rowOff = j * stride;
      const hasLeft =
        j < rows &&
        regions[rowOff + i] === targetCode &&
        (i === 0 || regions[rowOff + i - 1] !== targetCode);
      if (hasLeft) {
        if (runStart < 0) runStart = j;
      } else if (runStart >= 0) {
        path.moveTo(i, runStart);
        path.lineTo(i, j);
        hasSegments = true;
        runStart = -1;
      }
    }

    runStart = -1;
    for (let j = 0; j <= rows; j++) {
      const rowOff = j * stride;
      const hasRight =
        j < rows &&
        regions[rowOff + i] === targetCode &&
        (i === cols - 1 || regions[rowOff + i + 1] !== targetCode);
      if (hasRight) {
        if (runStart < 0) runStart = j;
      } else if (runStart >= 0) {
        path.moveTo(i + 1, runStart);
        path.lineTo(i + 1, j);
        hasSegments = true;
        runStart = -1;
      }
    }
  }

  return hasSegments ? path : null;
}

interface SingleMapProps {
  paramKey: ParameterKey;
  title: string;
  unit: string;
  data: Float64Array | null;
  fixedRange: { min: number; max: number } | null;
  geom: GridGeometry | null;
  fgContour: Path2D | null;
  bgContour: Path2D | null;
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
  fgContour,
  bgContour,
  colormap,
  mapSizePx,
  isMaximized,
  mapOnly,
  onMaximize,
  onContextMenuCell,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenReadyRef = useRef(false);

  const { minVal, maxVal, hasRange } = useMemo(() => {
    if (fixedRange) {
      return {
        minVal: fixedRange.min,
        maxVal: fixedRange.max,
        hasRange: Number.isFinite(fixedRange.min) && Number.isFinite(fixedRange.max),
      };
    }
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    if (data && geom) {
      for (let j = 0; j < geom.ny; j++) {
        const rowOff = j * geom.N;
        for (let i = 0; i < geom.nx; i++) {
          const v = data[rowOff + i]!;
          if (Number.isFinite(v)) {
            if (v < min) min = v;
            if (v > max) max = v;
          }
        }
      }
    }
    return {
      minVal: min,
      maxVal: max,
      hasRange: Number.isFinite(min) && Number.isFinite(max),
    };
  }, [fixedRange, data, geom]);

  const cols = geom ? (mapOnly ? geom.nx : geom.N) : 0;
  const rows = geom ? (mapOnly ? geom.ny : geom.N) : 0;

  // 1) Rebuild the cols x rows colormap bitmap ONLY when data / range / colormap change (never on mask edits)
  useEffect(() => {
    if (!data || !geom || cols <= 0 || rows <= 0) {
      offscreenReadyRef.current = false;
      return;
    }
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
    const cmapLut = getColormapPackedLut(colormap);
    const invSpan = hasRange && maxVal > minVal ? 1 / (maxVal - minVal) : 0;

    for (let j = 0; j < rows; j++) {
      const mapRow = j * geom.N;
      const dstRow = j * cols;
      for (let i = 0; i < cols; i++) {
        if (i >= geom.nx || j >= geom.ny) {
          u32[dstRow + i] = noDataPacked;
          continue;
        }
        const v = data[mapRow + i]!;
        if (!Number.isFinite(v)) {
          u32[dstRow + i] = noDataPacked;
        } else {
          let t = hasRange && invSpan > 0 ? (v - minVal) * invSpan : 0.5;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          u32[dstRow + i] = cmapLut[(t * 255 + 0.5) | 0]!;
        }
      }
    }
    offCtx.putImageData(imgData, 0, 0);
    offscreenReadyRef.current = true;
  }, [data, geom, colormap, hasRange, minVal, maxVal, cols, rows]);

  // 2) Composite cached colormap bitmap + NaN hatches + shared run-merged FG/BG contours
  useEffect(() => {
    const canvas = canvasRef.current;
    const off = offscreenRef.current;
    if (!canvas || !off || !offscreenReadyRef.current || !data || !geom || cols <= 0 || rows <= 0) {
      return;
    }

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

    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, widthPx, heightPx);

    // Batched NaN diagonal hatches (only when cells are >= 4 px wide so hatches stay crisp)
    if (cellPx >= 4) {
      ctx.beginPath();
      let hasNan = false;
      for (let j = 0; j < rows; j++) {
        const mapRow = j * geom.N;
        const y = j * cellPx;
        for (let i = 0; i < cols; i++) {
          if (i >= geom.nx || j >= geom.ny || !Number.isFinite(data[mapRow + i]!)) {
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
    }

    // Shared run-merged haloed FG/BG contours (4 stroke calls total, zero per-cell loops)
    if (fgContour || bgContour) {
      const overlay = getColormapOverlayStyle(colormap);
      const baseW = Math.max(1.5, cellPx * 0.14);
      ctx.save();
      ctx.scale(cellPx, cellPx);
      if (bgContour) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.lineWidth = (baseW * 1.7) / cellPx;
        ctx.stroke(bgContour);
        ctx.strokeStyle = overlay.bgHex;
        ctx.lineWidth = (baseW * 0.95) / cellPx;
        ctx.stroke(bgContour);
      }
      if (fgContour) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = (baseW * 1.9) / cellPx;
        ctx.stroke(fgContour);
        ctx.strokeStyle = overlay.fgHex;
        ctx.lineWidth = baseW / cellPx;
        ctx.stroke(fgContour);
      }
      ctx.restore();
    }
  }, [data, geom, fgContour, bgContour, colormap, hasRange, minVal, maxVal, mapSizePx, cols, rows]);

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

  // Compute run-merged FG/BG contours ONCE and share across Shift, FWHM, and Amplitude cards
  const sharedContours = useMemo(() => {
    if (!regions || !geom) return { fgContour: null, bgContour: null };
    const cols = mapOnly ? geom.nx : geom.N;
    const rows = mapOnly ? geom.ny : geom.N;
    if (cols <= 0 || rows <= 0) return { fgContour: null, bgContour: null };
    return {
      fgContour: buildUnitCellContour(regions, geom.N, cols, rows, RegionCode.Foreground),
      bgContour: buildUnitCellContour(regions, geom.N, cols, rows, RegionCode.Background),
    };
  }, [regions, geom, mapOnly]);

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
          fgContour={sharedContours.fgContour}
          bgContour={sharedContours.bgContour}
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
          fgContour={sharedContours.fgContour}
          bgContour={sharedContours.bgContour}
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
          fgContour={sharedContours.fgContour}
          bgContour={sharedContours.bgContour}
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
