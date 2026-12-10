import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  computeAxisDragZoomRange,
  computePlotSvgTransform,
  fitBrillouinDoublet,
  parseSpectrumCsv,
  type RawSpectrum,
  type SpectrumZoomRange,
} from '../core/spectrum';
import type { RegionName } from '../core/types';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { IconMarqueeZoom, IconReset, IconXRangeZoom } from './Icons';

export interface SpectrumPointContext {
  sliceId: string;
  cellI: number;
  cellJ: number;
  pointId: number;
  nx: number;
  ny: number;
  xUm: number;
  yUm: number;
  zUm: number | null;
  regionName: RegionName;
  mapShift: number;
  mapFwhm: number;
  mapAmplitude: number;
  laserWavelengthNm: number | null;
  file: File;
}

interface SpectrumModalProps {
  point: SpectrumPointContext;
  canStep: { left: boolean; right: boolean; up: boolean; down: boolean };
  onStep: (di: number, dj: number) => void;
  onClose: () => void;
}

export const SpectrumModal: React.FC<SpectrumModalProps> = ({
  point,
  canStep,
  onStep,
  onClose,
}) => {
  const [rawSpectrum, setRawSpectrum] = useState<RawSpectrum | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [xAxisMode, setXAxisMode] = useState<'ghz' | 'nm'>('ghz');
  const [showRaw, setShowRaw] = useState(true);
  const [showFit, setShowFit] = useState(true);
  const [zoomToBrillouinY, setZoomToBrillouinY] = useState(true);

  // Modal resize & fullscreen state
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);
  const [isResizingModal, setIsResizingModal] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);

  // Spectrum zoom & context menu state
  const [zoomMode, setZoomMode] = useState<'marquee' | 'xrange'>('marquee');
  const [zoomRange, setZoomRange] = useState<SpectrumZoomRange | null>(null);
  const [dragBox, setDragBox] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [hoveredAxis, setHoveredAxis] = useState<'x' | 'y' | null>(null);
  const [activeAxisDrag, setActiveAxisDrag] = useState<{ axis: 'x' | 'y'; pan: boolean } | null>(
    null,
  );
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const curvesGroupRef = useRef<SVGGElement | null>(null);
  const markersGroupRef = useRef<SVGGElement | null>(null);
  const xTickRefs = useRef<(SVGTextElement | null)[]>([]);
  const yTickRefs = useRef<(SVGTextElement | null)[]>([]);
  const axisDragRef = useRef<{
    axis: 'x' | 'y';
    pan: boolean;
    startSvgX: number;
    startSvgY: number;
    anchorFrac: number;
    baseRange: SpectrumZoomRange;
    liveRange: SpectrumZoomRange;
    minSpan: number;
    maxSpan: number;
    moved: boolean;
  } | null>(null);
  const axisRafRef = useRef<number | null>(null);

  // Reset zoom when switching X-axis units (GHz vs nm)
  useEffect(() => {
    setZoomRange(null);
  }, [xAxisMode]);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    point.file
      .text()
      .then((txt) => {
        if (cancelled) return;
        setRawSpectrum(parseSpectrumCsv(txt));
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [point.file]);

  // Keyboard navigation: Esc closes context menu first, then modal; arrow keys step to neighboring cells
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (ctxMenu) {
          setCtxMenu(null);
        } else {
          onClose();
        }
      } else if (e.key === 'ArrowLeft' && canStep.left) {
        e.preventDefault();
        onStep(-1, 0);
      } else if (e.key === 'ArrowRight' && canStep.right) {
        e.preventDefault();
        onStep(1, 0);
      } else if (e.key === 'ArrowUp' && canStep.up) {
        e.preventDefault();
        onStep(0, -1);
      } else if (e.key === 'ArrowDown' && canStep.down) {
        e.preventDefault();
        onStep(0, 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onStep, canStep, ctxMenu]);

  const fit = useMemo(() => {
    if (!rawSpectrum || rawSpectrum.wavelengthNm.length === 0) return null;
    return fitBrillouinDoublet(rawSpectrum, point.laserWavelengthNm);
  }, [rawSpectrum, point.laserWavelengthNm]);

  // Build SVG coordinates
  const w = 920;
  const h = 520;
  const padL = 66;
  const padR = 24;
  const padT = 20;
  const padB = 46;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const plot = useMemo(() => {
    if (!rawSpectrum || !fit || rawSpectrum.wavelengthNm.length === 0) return null;
    const xs = xAxisMode === 'ghz' ? fit.shiftGHz : rawSpectrum.wavelengthNm;
    const ys = rawSpectrum.amplitude;
    const n = xs.length;

    let xMin = xs[0]!;
    let xMax = xs[0]!;
    let yMin = ys[0]!;
    let yMaxAll = ys[0]!;
    let yMaxBrillouin = 0;

    for (let i = 0; i < n; i++) {
      const xv = xs[i]!;
      const yv = ys[i]!;
      if (xv < xMin) xMin = xv;
      if (xv > xMax) xMax = xv;
      if (yv < yMin) yMin = yv;
      if (yv > yMaxAll) yMaxAll = yv;
      if (Math.abs(fit.shiftGHz[i]!) >= 2.0 && yv > yMaxBrillouin) {
        yMaxBrillouin = yv;
      }
    }

    const yMaxTarget =
      zoomToBrillouinY && yMaxBrillouin > 0 ? yMaxBrillouin * 1.25 : yMaxAll * 1.05;
    const baseYLo = Math.min(0, yMin) - Math.max(5, yMaxTarget * 0.04);
    const baseYHi = Math.max(baseYLo + 10, yMaxTarget);

    const viewXMin = zoomRange ? zoomRange.x0 : xMin;
    const viewXMax = zoomRange ? zoomRange.x1 : xMax;
    const viewYLo = zoomRange ? zoomRange.y0 : baseYLo;
    const viewYHi = zoomRange ? zoomRange.y1 : baseYHi;

    const xPx = (v: number) => padL + ((v - viewXMin) / Math.max(1e-9, viewXMax - viewXMin)) * pw;
    const yPx = (v: number) => padT + ((viewYHi - v) / Math.max(1e-9, viewYHi - viewYLo)) * ph;

    const buildPath = (arr: Float64Array, onlyRange?: (shift: number) => boolean) => {
      let d = '';
      let penUp = true;
      for (let i = 0; i < n; i++) {
        const yv = arr[i]!;
        if (!Number.isFinite(yv) || (onlyRange && !onlyRange(fit.shiftGHz[i]!))) {
          penUp = true;
          continue;
        }
        const px = xPx(xs[i]!).toFixed(1);
        const py = yPx(yv).toFixed(1);
        d += `${penUp ? 'M' : 'L'} ${px} ${py} `;
        penUp = false;
      }
      return d;
    };

    return {
      xs,
      ys,
      baseXSpan: Math.max(1e-9, xMax - xMin),
      baseYSpan: Math.max(10, yMaxAll - Math.min(0, yMin)),
      xMin: viewXMin,
      xMax: viewXMax,
      yLo: viewYLo,
      yHi: viewYHi,
      xPx,
      yPx,
      rawPath: buildPath(ys),
      antiStokesPath: fit.antiStokes.valid
        ? buildPath(fit.antiStokesCurve, (s) => s <= -1.6)
        : '',
      stokesPath: fit.stokes.valid ? buildPath(fit.stokesCurve, (s) => s >= 1.6) : '',
      rayleighX: xPx(xAxisMode === 'ghz' ? 0 : fit.rayleighNm),
      antiCenterX: fit.antiStokes.valid
        ? xPx(xAxisMode === 'ghz' ? fit.antiStokes.centerGHz : fit.antiStokes.centerNm)
        : null,
      stokesCenterX: fit.stokes.valid
        ? xPx(xAxisMode === 'ghz' ? fit.stokes.centerGHz : fit.stokes.centerNm)
        : null,
    };
  }, [rawSpectrum, fit, xAxisMode, zoomToBrillouinY, zoomRange]);

  // Clear temporary realtime SVG transform on the exact paint frame new paths commit
  useLayoutEffect(() => {
    curvesGroupRef.current?.removeAttribute('transform');
    markersGroupRef.current?.removeAttribute('transform');
  }, [plot]);

  useEffect(() => {
    return () => {
      if (axisRafRef.current !== null) {
        window.cancelAnimationFrame(axisRafRef.current);
        axisRafRef.current = null;
      }
    };
  }, []);

  const clientToSvgRaw = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: padL, y: padT };
    const ctm = svg.getScreenCTM();
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const local = pt.matrixTransform(ctm.inverse());
      return { x: local.x, y: local.y };
    }
    const rect = svg.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / Math.max(1, rect.width)) * w,
      y: ((clientY - rect.top) / Math.max(1, rect.height)) * h,
    };
  };

  const clientToSvg = (clientX: number, clientY: number) => {
    const raw = clientToSvgRaw(clientX, clientY);
    return {
      x: Math.max(padL, Math.min(w - padR, raw.x)),
      y: Math.max(padT, Math.min(h - padB, raw.y)),
    };
  };

  const detectAxisZone = (sx: number, sy: number): 'x' | 'y' | null => {
    // Bottom X-axis strip (axis line + ticks + title)
    if (sx >= padL && sx <= w - padR && sy >= h - padB - 6 && sy <= h) {
      return 'x';
    }
    // Left Y-axis strip (axis line + ticks + title)
    if (sx >= 0 && sx <= padL + 6 && sy >= padT && sy <= h - padB) {
      return 'y';
    }
    return null;
  };

  const applyLiveAxisTransform = (base: SpectrumZoomRange, live: SpectrumZoomRange) => {
    const { sx, sy, tx, ty } = computePlotSvgTransform(base, live, padL, padT, pw, ph);
    if (curvesGroupRef.current) {
      curvesGroupRef.current.setAttribute(
        'transform',
        `translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${sx.toFixed(6)} ${sy.toFixed(6)})`,
      );
    }
    if (markersGroupRef.current) {
      markersGroupRef.current.setAttribute(
        'transform',
        `translate(${tx.toFixed(3)} 0) scale(${sx.toFixed(6)} 1)`,
      );
    }
    // Update axis tick labels live in DOM (zero React re-renders)
    const xDecimals = xAxisMode === 'ghz' ? 2 : 4;
    const xFracs = [0, 0.2, 0.4, 0.6, 0.8, 1];
    for (let i = 0; i < xFracs.length; i++) {
      const el = xTickRefs.current[i];
      if (el) {
        const val = live.x0 + xFracs[i]! * (live.x1 - live.x0);
        el.textContent = val.toFixed(xDecimals);
      }
    }
    const yFracs = [0, 0.25, 0.5, 0.75, 1];
    for (let i = 0; i < yFracs.length; i++) {
      const el = yTickRefs.current[i];
      if (el) {
        const val = live.y1 - yFracs[i]! * (live.y1 - live.y0);
        el.textContent = val.toFixed(0);
      }
    }
  };

  const handlePlotPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || !plot) return;
    const raw = clientToSvgRaw(e.clientX, e.clientY);
    const axis = detectAxisZone(raw.x, raw.y);

    if (axis) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const baseRange: SpectrumZoomRange = {
        x0: plot.xMin,
        x1: plot.xMax,
        y0: plot.yLo,
        y1: plot.yHi,
      };
      const anchorFrac =
        axis === 'x'
          ? Math.max(0, Math.min(1, (raw.x - padL) / pw))
          : Math.max(0, Math.min(1, (raw.y - padT) / ph));
      const minSpan =
        axis === 'x' ? plot.baseXSpan * 1e-4 : Math.max(1e-2, plot.baseYSpan * 1e-4);
      const maxSpan =
        axis === 'x' ? plot.baseXSpan * 20 : Math.max(200, plot.baseYSpan * 20);
      axisDragRef.current = {
        axis,
        pan: e.shiftKey,
        startSvgX: raw.x,
        startSvgY: raw.y,
        anchorFrac,
        baseRange,
        liveRange: baseRange,
        minSpan,
        maxSpan,
        moved: false,
      };
      setActiveAxisDrag({ axis, pan: e.shiftKey });
      return;
    }

    // Only start marquee / X-range zoom when pointer is inside the plot area
    if (raw.x < padL || raw.x > w - padR || raw.y < padT || raw.y > h - padB) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = clientToSvg(e.clientX, e.clientY);
    setDragBox({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
  };

  const handlePlotPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const axisDrag = axisDragRef.current;
    if (axisDrag) {
      const raw = clientToSvgRaw(e.clientX, e.clientY);
      const deltaPx =
        axisDrag.axis === 'x' ? raw.x - axisDrag.startSvgX : raw.y - axisDrag.startSvgY;
      if (Math.abs(deltaPx) > 1.5) axisDrag.moved = true;
      axisDrag.liveRange = computeAxisDragZoomRange(
        axisDrag.baseRange,
        axisDrag.axis,
        deltaPx,
        axisDrag.anchorFrac,
        {
          pan: axisDrag.pan,
          axisLengthPx: axisDrag.axis === 'x' ? pw : ph,
          minSpan: axisDrag.minSpan,
          maxSpan: axisDrag.maxSpan,
        },
      );
      if (axisRafRef.current === null) {
        axisRafRef.current = window.requestAnimationFrame(() => {
          axisRafRef.current = null;
          const cur = axisDragRef.current;
          if (cur) {
            applyLiveAxisTransform(cur.baseRange, cur.liveRange);
          }
        });
      }
      return;
    }

    if (dragBox) {
      const pt = clientToSvg(e.clientX, e.clientY);
      setDragBox((prev) => (prev ? { ...prev, x1: pt.x, y1: pt.y } : null));
      return;
    }

    const raw = clientToSvgRaw(e.clientX, e.clientY);
    const nextAxis = detectAxisZone(raw.x, raw.y);
    setHoveredAxis((prev) => (prev === nextAxis ? prev : nextAxis));
  };

  const handlePlotPointerUp = () => {
    const axisDrag = axisDragRef.current;
    if (axisDrag) {
      axisDragRef.current = null;
      if (axisRafRef.current !== null) {
        window.cancelAnimationFrame(axisRafRef.current);
        axisRafRef.current = null;
      }
      setActiveAxisDrag(null);
      if (axisDrag.moved) {
        // Commit crisp recalculated SVG paths at full precision on release
        setZoomRange(axisDrag.liveRange);
      } else {
        curvesGroupRef.current?.removeAttribute('transform');
        markersGroupRef.current?.removeAttribute('transform');
      }
      return;
    }

    if (!dragBox || !plot) {
      setDragBox(null);
      return;
    }
    const px0 = Math.min(dragBox.x0, dragBox.x1);
    const px1 = Math.max(dragBox.x0, dragBox.x1);
    const py0 = Math.min(dragBox.y0, dragBox.y1);
    const py1 = Math.max(dragBox.y0, dragBox.y1);
    setDragBox(null);

    if (px1 - px0 < 6) return;

    const dataX0 = plot.xMin + ((px0 - padL) / pw) * (plot.xMax - plot.xMin);
    const dataX1 = plot.xMin + ((px1 - padL) / pw) * (plot.xMax - plot.xMin);

    if (zoomMode === 'marquee') {
      if (py1 - py0 < 6) return;
      const dataYHi = plot.yHi - ((py0 - padT) / ph) * (plot.yHi - plot.yLo);
      const dataYLo = plot.yHi - ((py1 - padT) / ph) * (plot.yHi - plot.yLo);
      setZoomRange({ x0: dataX0, x1: dataX1, y0: dataYLo, y1: dataYHi });
    } else {
      // Vertical-band X-range zoom: auto-fit Y to data inside [dataX0, dataX1]
      let loY = Number.POSITIVE_INFINITY;
      let hiY = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < plot.xs.length; i++) {
        const xv = plot.xs[i]!;
        if (xv >= dataX0 && xv <= dataX1) {
          const yv = plot.ys[i]!;
          if (yv < loY) loY = yv;
          if (yv > hiY) hiY = yv;
        }
      }
      if (Number.isFinite(loY) && Number.isFinite(hiY)) {
        const pad = Math.max(5, (hiY - loY) * 0.08);
        setZoomRange({ x0: dataX0, x1: dataX1, y0: loY - pad, y1: hiY + pad });
      } else {
        setZoomRange({ x0: dataX0, x1: dataX1, y0: plot.yLo, y1: plot.yHi });
      }
    }
  };

  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const handleModalResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizeCleanupRef.current?.();
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = rect.width;
    const startH = rect.height;
    setIsFullscreen(false);
    setIsResizingModal(true);

    const calcSize = (ev: PointerEvent) => {
      const maxW = Math.max(760, window.innerWidth - 16);
      const maxH = Math.max(520, window.innerHeight - 16);
      return {
        w: Math.max(760, Math.min(maxW, Math.round(startW + (ev.clientX - startX) * 2))),
        h: Math.max(520, Math.min(maxH, Math.round(startH + (ev.clientY - startY) * 2))),
      };
    };

    const onMove = (ev: PointerEvent) => setModalSize(calcSize(ev));
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      resizeCleanupRef.current = null;
    };
    const onUp = (ev: PointerEvent) => {
      setModalSize(calcSize(ev));
      setIsResizingModal(false);
      cleanup();
    };
    const onCancel = () => {
      setIsResizingModal(false);
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    resizeCleanupRef.current = cleanup;
  };

  const shellStyle: React.CSSProperties | undefined = isFullscreen
    ? { width: '98vw', height: '96vh' }
    : modalSize
      ? { width: modalSize.w, height: modalSize.h }
      : undefined;

  const fmt = (v: number | undefined, d: number) =>
    v !== undefined && Number.isFinite(v) ? v.toFixed(d) : '—';

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Spectrum Explorer">
      <div ref={shellRef} className="modal-shell" style={shellStyle}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 15 }}>Spectrum Explorer</h2>
            <span className="muted mono">
              {point.sliceId} | Cell ({point.cellI}, {point.cellJ}) | ID #{point.pointId}
            </span>
          </div>
          <div className="btn-row">
            <button
              type="button"
              className="small"
              disabled={!canStep.left}
              title="Previous column (←)"
              onClick={() => onStep(-1, 0)}
            >
              ←
            </button>
            <button
              type="button"
              className="small"
              disabled={!canStep.up}
              title="Previous row (↑)"
              onClick={() => onStep(0, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="small"
              disabled={!canStep.down}
              title="Next row (↓)"
              onClick={() => onStep(0, 1)}
            >
              ↓
            </button>
            <button
              type="button"
              className="small"
              disabled={!canStep.right}
              title="Next column (→)"
              onClick={() => onStep(1, 0)}
            >
              →
            </button>
            <button
              type="button"
              className={`small${isFullscreen ? ' active' : ''}`}
              title={isFullscreen ? 'Restore default modal size' : 'Expand to full window'}
              onClick={() => {
                setIsFullscreen((v) => !v);
                setModalSize(null);
              }}
            >
              {isFullscreen ? 'Restore' : 'Full screen'}
            </button>
            <button
              type="button"
              className="danger small"
              aria-label="Close Spectrum Explorer"
              onClick={onClose}
            >
              × Close
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ gridTemplateColumns: '1fr 310px' }}>
          <div
            className="modal-canvas-wrap"
            style={{ display: 'flex', flexDirection: 'column', padding: 12, gap: 8 }}
          >
            {loadError ? (
              <div className="error-banner">{loadError}</div>
            ) : !plot ? (
              <div className="viewer-empty">Loading spectrum…</div>
            ) : (
              <>
                <svg
                  ref={svgRef}
                  viewBox={`0 0 ${w} ${h}`}
                  style={{
                    width: '100%',
                    flex: 1,
                    minHeight: 0,
                    background: '#080d17',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    cursor: activeAxisDrag
                      ? activeAxisDrag.pan
                        ? 'grabbing'
                        : activeAxisDrag.axis === 'x'
                          ? 'ew-resize'
                          : 'ns-resize'
                      : hoveredAxis === 'x'
                        ? 'ew-resize'
                        : hoveredAxis === 'y'
                          ? 'ns-resize'
                          : zoomMode === 'marquee'
                            ? 'crosshair'
                            : 'ew-resize',
                    userSelect: 'none',
                  }}
                  onPointerDown={handlePlotPointerDown}
                  onPointerMove={handlePlotPointerMove}
                  onPointerUp={handlePlotPointerUp}
                  onPointerCancel={handlePlotPointerUp}
                  onPointerLeave={() => {
                    if (!axisDragRef.current) setHoveredAxis(null);
                  }}
                  onDoubleClick={() => setZoomRange(null)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: [
                        {
                          label: 'Reset zoom',
                          disabled: zoomRange === null,
                          onClick: () => setZoomRange(null),
                        },
                        {
                          label: 'Marquee zoom (box)',
                          dividerBefore: true,
                          onClick: () => setZoomMode('marquee'),
                        },
                        {
                          label: 'Vertical zoom (X range)',
                          onClick: () => setZoomMode('xrange'),
                        },
                        {
                          label:
                            xAxisMode === 'ghz'
                              ? 'Switch X-axis to Wavelength (nm)'
                              : 'Switch X-axis to Shift (GHz)',
                          dividerBefore: true,
                          onClick: () => setXAxisMode((m) => (m === 'ghz' ? 'nm' : 'ghz')),
                        },
                        {
                          label: zoomToBrillouinY
                            ? 'Show full Y scale (include Rayleigh)'
                            : 'Zoom Y to Brillouin peaks',
                          onClick: () => {
                            setZoomRange(null);
                            setZoomToBrillouinY((v) => !v);
                          },
                        },
                      ],
                    });
                  }}
                >
                  <defs>
                    <clipPath id="spectrum-plot-clip">
                      <rect x={padL} y={padT} width={pw} height={ph} />
                    </clipPath>
                  </defs>

                  {/* Interactive axis hover highlights */}
                  {(hoveredAxis === 'y' || activeAxisDrag?.axis === 'y') && (
                    <rect
                      x={2}
                      y={padT}
                      width={padL - 2}
                      height={ph}
                      rx={4}
                      fill="rgba(56, 189, 248, 0.1)"
                      pointerEvents="none"
                    />
                  )}
                  {(hoveredAxis === 'x' || activeAxisDrag?.axis === 'x') && (
                    <rect
                      x={padL}
                      y={h - padB}
                      width={pw}
                      height={padB - 2}
                      rx={4}
                      fill="rgba(56, 189, 248, 0.1)"
                      pointerEvents="none"
                    />
                  )}

                  {/* Horizontal grid & Y ticks */}
                  {[0, 0.25, 0.5, 0.75, 1].map((f, idx) => {
                    const y = padT + f * ph;
                    const val = plot.yHi - f * (plot.yHi - plot.yLo);
                    return (
                      <g key={`y-${idx}`}>
                        <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1a2438" />
                        <text
                          ref={(el) => {
                            yTickRefs.current[idx] = el;
                          }}
                          x={padL - 8}
                          y={y + 3}
                          textAnchor="end"
                          fill={
                            hoveredAxis === 'y' || activeAxisDrag?.axis === 'y'
                              ? '#e0f2fe'
                              : '#94a3b8'
                          }
                          fontSize={11}
                          className="mono"
                        >
                          {val.toFixed(0)}
                        </text>
                      </g>
                    );
                  })}

                  {/* Vertical grid & X ticks */}
                  {[0, 0.2, 0.4, 0.6, 0.8, 1].map((f, idx) => {
                    const x = padL + f * pw;
                    const val = plot.xMin + f * (plot.xMax - plot.xMin);
                    return (
                      <g key={`x-${idx}`}>
                        <line x1={x} y1={padT} x2={x} y2={h - padB} stroke="#1a2438" />
                        <text
                          ref={(el) => {
                            xTickRefs.current[idx] = el;
                          }}
                          x={x}
                          y={h - padB + 16}
                          textAnchor="middle"
                          fill={
                            hoveredAxis === 'x' || activeAxisDrag?.axis === 'x'
                              ? '#e0f2fe'
                              : '#94a3b8'
                          }
                          fontSize={11}
                          className="mono"
                        >
                          {val.toFixed(xAxisMode === 'ghz' ? 2 : 4)}
                        </text>
                      </g>
                    );
                  })}

                  {/* Axes */}
                  <line
                    x1={padL}
                    y1={padT}
                    x2={padL}
                    y2={h - padB}
                    stroke={
                      hoveredAxis === 'y' || activeAxisDrag?.axis === 'y' ? '#38bdf8' : '#475569'
                    }
                    strokeWidth={hoveredAxis === 'y' || activeAxisDrag?.axis === 'y' ? 2 : 1}
                  />
                  <line
                    x1={padL}
                    y1={h - padB}
                    x2={w - padR}
                    y2={h - padB}
                    stroke={
                      hoveredAxis === 'x' || activeAxisDrag?.axis === 'x' ? '#38bdf8' : '#475569'
                    }
                    strokeWidth={hoveredAxis === 'x' || activeAxisDrag?.axis === 'x' ? 2 : 1}
                  />

                  {/* Axis titles */}
                  <text
                    x={padL + pw / 2}
                    y={h - 10}
                    textAnchor="middle"
                    fill="#cbd5e1"
                    fontSize={12}
                    fontWeight={600}
                  >
                    {xAxisMode === 'ghz' ? 'Brillouin Frequency Shift (GHz)' : 'Wavelength (nm)'}
                  </text>
                  <text
                    x={18}
                    y={padT + ph / 2}
                    textAnchor="middle"
                    fill="#cbd5e1"
                    fontSize={12}
                    fontWeight={600}
                    transform={`rotate(-90 18 ${padT + ph / 2})`}
                  >
                    Intensity (a.u.)
                  </text>

                  {/* Clipped data & markers */}
                  <g clipPath="url(#spectrum-plot-clip)">
                    {/* Vertical markers (X-only realtime transform so they always span full plot height) */}
                    <g ref={markersGroupRef}>
                      {/* Rayleigh center marker */}
                      <line
                        x1={plot.rayleighX}
                        y1={padT}
                        x2={plot.rayleighX}
                        y2={h - padB}
                        stroke="rgba(148, 163, 184, 0.5)"
                        strokeDasharray="4 4"
                        vectorEffect="non-scaling-stroke"
                      />

                      {/* Fitted peak center lines */}
                      {showFit && plot.antiCenterX !== null && (
                        <line
                          x1={plot.antiCenterX}
                          y1={padT}
                          x2={plot.antiCenterX}
                          y2={h - padB}
                          stroke="rgba(74, 222, 128, 0.65)"
                          strokeDasharray="3 3"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {showFit && plot.stokesCenterX !== null && (
                        <line
                          x1={plot.stokesCenterX}
                          y1={padT}
                          x2={plot.stokesCenterX}
                          y2={h - padB}
                          stroke="rgba(251, 191, 36, 0.65)"
                          strokeDasharray="3 3"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </g>

                    {/* Curves (GPU-composited SVG transform with non-scaling strokes during axis drag) */}
                    <g ref={curvesGroupRef}>
                      {/* Raw spectrum */}
                      {showRaw && (
                        <path
                          d={plot.rawPath}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth={1.6}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}

                      {/* Lorentzian fits */}
                      {showFit && plot.antiStokesPath && (
                        <path
                          d={plot.antiStokesPath}
                          fill="none"
                          stroke="#22c55e"
                          strokeWidth={2.2}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {showFit && plot.stokesPath && (
                        <path
                          d={plot.stokesPath}
                          fill="none"
                          stroke="#f59e0b"
                          strokeWidth={2.2}
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </g>

                    {/* Interactive zoom selection preview */}
                    {dragBox && (
                      <rect
                        x={Math.min(dragBox.x0, dragBox.x1)}
                        y={zoomMode === 'marquee' ? Math.min(dragBox.y0, dragBox.y1) : padT}
                        width={Math.abs(dragBox.x1 - dragBox.x0)}
                        height={
                          zoomMode === 'marquee' ? Math.abs(dragBox.y1 - dragBox.y0) : ph
                        }
                        fill="rgba(56, 189, 248, 0.18)"
                        stroke="#38bdf8"
                        strokeWidth={1.2}
                        strokeDasharray="4 2"
                      />
                    )}
                  </g>
                </svg>

                {/* Bottom zoom controls bar */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <div className="btn-row">
                    <button
                      type="button"
                      className={`small${zoomMode === 'marquee' ? ' active' : ''}`}
                      title="Drag a box on the spectrum to zoom X and Y"
                      onClick={() => setZoomMode('marquee')}
                    >
                      <IconMarqueeZoom size={13} /> Marquee zoom
                    </button>
                    <button
                      type="button"
                      className={`small${zoomMode === 'xrange' ? ' active' : ''}`}
                      title="Drag horizontally across an X-axis range to zoom in"
                      onClick={() => setZoomMode('xrange')}
                    >
                      <IconXRangeZoom size={13} /> Vertical zoom (X range)
                    </button>
                    <button
                      type="button"
                      className="small"
                      disabled={zoomRange === null}
                      onClick={() => setZoomRange(null)}
                    >
                      <IconReset size={13} /> Reset zoom
                    </button>
                  </div>
                  <span className="muted">
                    Drag plot or X/Y axes to zoom (Shift+drag axis to pan) | Double-click → Reset zoom
                  </span>
                </div>
              </>
            )}
          </div>

          <aside className="modal-controls">
            <div>
              <div className="panel-title">Display Options</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="segmented">
                  <button
                    type="button"
                    className={xAxisMode === 'ghz' ? 'active' : ''}
                    onClick={() => setXAxisMode('ghz')}
                  >
                    Shift (GHz)
                  </button>
                  <button
                    type="button"
                    className={xAxisMode === 'nm' ? 'active' : ''}
                    onClick={() => setXAxisMode('nm')}
                  >
                    Wavelength (nm)
                  </button>
                </div>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showRaw}
                    onChange={(e) => setShowRaw(e.target.checked)}
                  />
                  <span className="legend-dot" style={{ background: '#38bdf8' }} />
                  Show raw spectrum
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={showFit}
                    onChange={(e) => setShowFit(e.target.checked)}
                  />
                  <span className="legend-dot" style={{ background: '#22c55e' }} />
                  Show Lorentzian fits
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={zoomToBrillouinY}
                    onChange={(e) => setZoomToBrillouinY(e.target.checked)}
                  />
                  Zoom Y to Brillouin peaks
                </label>
              </div>
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">Point Metadata</div>
              <div className="muted mono">File: {point.file.name}</div>
              <div className="muted mono">
                Grid: ({point.cellI}, {point.cellJ}) of {point.nx}×{point.ny}
              </div>
              <div className="muted mono">
                X: {point.xUm.toFixed(1)} µm | Y: {point.yUm.toFixed(1)} µm
                {point.zUm !== null ? ` | Z: ${point.zUm.toFixed(1)} µm` : ''}
              </div>
              <div className="muted mono">
                Region:{' '}
                <span style={{ color: 'var(--text-primary)', textTransform: 'capitalize' }}>
                  {point.regionName}
                </span>
              </div>
              {fit && (
                <div className="muted mono">Rayleigh λ₀: {fit.rayleighNm.toFixed(6)} nm</div>
              )}
            </div>

            <div className="divider" />

            <div>
              <div className="panel-title">Spectrometer Map vs. Lorentzian Fit</div>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Metric</th>
                    <th>Map</th>
                    <th>Fit</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Shift (GHz)</td>
                    <td className="mono">{fmt(point.mapShift, 3)}</td>
                    <td className="mono">{fmt(fit?.meanShiftGHz, 3)}</td>
                  </tr>
                  <tr>
                    <td>FWHM (GHz)</td>
                    <td className="mono">{fmt(point.mapFwhm, 3)}</td>
                    <td className="mono">{fmt(fit?.meanFwhmGHz, 3)}</td>
                  </tr>
                  <tr>
                    <td>Ampl (a.u.)</td>
                    <td className="mono">{fmt(point.mapAmplitude, 1)}</td>
                    <td className="mono">{fmt(fit?.meanAmplitude, 1)}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            {fit && (
              <>
                <div className="divider" />
                <div>
                  <div className="panel-title">Individual Peaks</div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Peak</th>
                        <th>ν (GHz)</th>
                        <th>FWHM</th>
                        <th>R²</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td style={{ color: '#22c55e', fontWeight: 600 }}>Anti-Stokes</td>
                        <td className="mono">{fmt(fit.antiStokes.centerGHz, 3)}</td>
                        <td className="mono">{fmt(fit.antiStokes.fwhmGHz, 3)}</td>
                        <td className="mono">{fmt(fit.antiStokes.r2, 3)}</td>
                      </tr>
                      <tr>
                        <td style={{ color: '#f59e0b', fontWeight: 600 }}>Stokes</td>
                        <td className="mono">{fmt(fit.stokes.centerGHz, 3)}</td>
                        <td className="mono">{fmt(fit.stokes.fwhmGHz, 3)}</td>
                        <td className="mono">{fmt(fit.stokes.r2, 3)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </aside>
        </div>

        <div
          role="separator"
          aria-label="Resize Spectrum Explorer modal"
          title="Drag corner to resize Spectrum Explorer (double-click to reset)"
          className={`corner-resize-handle${isResizingModal ? ' dragging' : ''}`}
          onPointerDown={handleModalResizePointerDown}
          onDoubleClick={() => {
            setIsFullscreen(false);
            setModalSize(null);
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

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
};
