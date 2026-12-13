import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  buildSpectrumExportSvg,
  type FwhmLineCoords,
  type SpectrumExportFormat,
  type SpectrumExportTheme,
} from '../core/imageEncoders';
import {
  computeAxisDragZoomRange,
  computePlotSvgTransform,
  fitBrillouinDoublet,
  generateNiceTicks,
  parseSpectrumCsv,
  sampleLorentzianPoints,
  shiftGHzToWavelength,
  type LorentzianPeakFit,
  type RawSpectrum,
  type SpectrumZoomRange,
} from '../core/spectrum';
import type { RegionName } from '../core/types';
import { exportSpectrumGraphic } from '../utils/canvasExports';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { IconCloseWin, IconDownload, IconMaximizeWin, IconReset, IconRestoreWin } from './Icons';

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
  const [showFwhm, setShowFwhm] = useState(false);
  const [zoomToBrillouinY, setZoomToBrillouinY] = useState(true);

  // Modal resize & fullscreen state
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);
  const [isResizingModal, setIsResizingModal] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);

  // Spectrum zoom, pan, export & context menu state
  const [zoomRange, setZoomRange] = useState<SpectrumZoomRange | null>(null);
  const [hoveredAxis, setHoveredAxis] = useState<'x' | 'y' | null>(null);
  const [activeInteraction, setActiveInteraction] = useState<
    { kind: 'axis'; axis: 'x' | 'y'; pan: boolean } | { kind: 'pan' } | null
  >(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportFormat, setExportFormat] = useState<SpectrumExportFormat>('png');
  const [exportTheme, setExportTheme] = useState<SpectrumExportTheme>('light');
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);
  const TICK_POOL_SIZE = 20;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const curvesGroupRef = useRef<SVGGElement | null>(null);
  const markersGroupRef = useRef<SVGGElement | null>(null);
  const xTickGroupRefs = useRef<(SVGGElement | null)[]>([]);
  const xTickLineRefs = useRef<(SVGLineElement | null)[]>([]);
  const xTickTextRefs = useRef<(SVGTextElement | null)[]>([]);
  const yTickGroupRefs = useRef<(SVGGElement | null)[]>([]);
  const yTickLineRefs = useRef<(SVGLineElement | null)[]>([]);
  const yTickTextRefs = useRef<(SVGTextElement | null)[]>([]);
  const crosshairGroupRef = useRef<SVGGElement | null>(null);
  const crosshairVRef = useRef<SVGLineElement | null>(null);
  const crosshairHRef = useRef<SVGLineElement | null>(null);
  const crosshairBgRef = useRef<SVGRectElement | null>(null);
  const crosshairTextRef = useRef<SVGTextElement | null>(null);
  const lastPointerSvgRef = useRef<{ x: number; y: number } | null>(null);
  const dragInteractionRef = useRef<
    | {
        kind: 'axis';
        axis: 'x' | 'y';
        pan: boolean;
        startSvgX: number;
        startSvgY: number;
        anchorFrac: number;
        baseRange: SpectrumZoomRange;
        startRange: SpectrumZoomRange;
        liveRange: SpectrumZoomRange;
        minSpan: number;
        maxSpan: number;
        moved: boolean;
      }
    | {
        kind: 'pan';
        startSvgX: number;
        startSvgY: number;
        baseRange: SpectrumZoomRange;
        startRange: SpectrumZoomRange;
        liveRange: SpectrumZoomRange;
        moved: boolean;
      }
    | null
  >(null);
  const liveWheelRef = useRef<{
    baseRange: SpectrumZoomRange;
    liveRange: SpectrumZoomRange;
  } | null>(null);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const axisRafRef = useRef<number | null>(null);

  // Reset zoom when switching X-axis units (GHz vs nm)
  useEffect(() => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    liveWheelRef.current = null;
    setZoomRange(null);
  }, [xAxisMode]);

  const flushPendingWheelZoom = () => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    const lw = liveWheelRef.current;
    if (lw) {
      liveWheelRef.current = null;
      setZoomRange(lw.liveRange);
    }
  };

  const resetSpectrumZoom = () => {
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    if (axisRafRef.current !== null) {
      window.cancelAnimationFrame(axisRafRef.current);
      axisRafRef.current = null;
    }
    if (liveWheelRef.current) {
      liveWheelRef.current = null;
      curvesGroupRef.current?.removeAttribute('transform');
      markersGroupRef.current?.removeAttribute('transform');
      if (plotRef.current) {
        const p = plotRef.current;
        updateGridAndTicksDom({ x0: p.xMin, x1: p.xMax, y0: p.yLo, y1: p.yHi }, p.xAnchor);
      }
    }
    setZoomRange(null);
  };

  const handleStepCell = (di: number, dj: number) => {
    flushPendingWheelZoom();
    onStep(di, dj);
  };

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

  // Keyboard navigation: Esc closes export modal / context menu first, then modal; arrow keys step cells
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (showExportModal) {
          setShowExportModal(false);
        } else if (ctxMenu) {
          setCtxMenu(null);
        } else {
          onClose();
        }
        return;
      }

      if (showExportModal) return;

      if (e.key === 'ArrowLeft' && canStep.left) {
        e.preventDefault();
        flushPendingWheelZoom();
        onStep(-1, 0);
      } else if (e.key === 'ArrowRight' && canStep.right) {
        e.preventDefault();
        flushPendingWheelZoom();
        onStep(1, 0);
      } else if (e.key === 'ArrowUp' && canStep.up) {
        e.preventDefault();
        flushPendingWheelZoom();
        onStep(0, -1);
      } else if (e.key === 'ArrowDown' && canStep.down) {
        e.preventDefault();
        flushPendingWheelZoom();
        onStep(0, 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onStep, canStep, ctxMenu, showExportModal]);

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

    const buildFwhmLine = (peak: LorentzianPeakFit): FwhmLineCoords | null => {
      if (!peak.valid || !(peak.fwhmGHz > 0)) return null;
      const halfGHz = peak.fwhmGHz / 2;
      const xLeftVal =
        xAxisMode === 'ghz'
          ? peak.centerGHz - halfGHz
          : shiftGHzToWavelength(peak.centerGHz - halfGHz, fit.rayleighNm);
      const xRightVal =
        xAxisMode === 'ghz'
          ? peak.centerGHz + halfGHz
          : shiftGHzToWavelength(peak.centerGHz + halfGHz, fit.rayleighNm);
      const yHalfVal = peak.baseline + peak.amplitude / 2;
      return {
        x1: xPx(xLeftVal),
        x2: xPx(xRightVal),
        y: yPx(yHalfVal),
      };
    };

    const buildSampledPath = (pts: { xs: Float64Array; ys: Float64Array }) => {
      if (pts.xs.length < 2) return '';
      let d = '';
      for (let i = 0; i < pts.xs.length; i++) {
        const px = xPx(pts.xs[i]!).toFixed(1);
        const py = yPx(pts.ys[i]!).toFixed(1);
        d += `${i === 0 ? 'M' : 'L'} ${px} ${py} `;
      }
      return d;
    };

    const antiPts = sampleLorentzianPoints(
      fit.antiStokes,
      'antiStokes',
      xAxisMode,
      fit.rayleighNm,
      viewXMin,
      viewXMax,
      xMin,
      xMax,
      480,
    );
    const stokesPts = sampleLorentzianPoints(
      fit.stokes,
      'stokes',
      xAxisMode,
      fit.rayleighNm,
      viewXMin,
      viewXMax,
      xMin,
      xMax,
      480,
    );

    const xAnchor = xAxisMode === 'ghz' ? 0 : Math.round(fit.rayleighNm);

    return {
      xs,
      ys,
      baseXSpan: Math.max(1e-9, xMax - xMin),
      baseYSpan: Math.max(10, yMaxAll - Math.min(0, yMin)),
      xAnchor,
      xMin: viewXMin,
      xMax: viewXMax,
      yLo: viewYLo,
      yHi: viewYHi,
      xPx,
      yPx,
      rawPath: buildPath(ys),
      antiStokesPath: buildSampledPath(antiPts),
      stokesPath: buildSampledPath(stokesPts),
      antiFwhmLine: buildFwhmLine(fit.antiStokes),
      stokesFwhmLine: buildFwhmLine(fit.stokes),
      rayleighX: xPx(xAxisMode === 'ghz' ? 0 : fit.rayleighNm),
      antiCenterX: fit.antiStokes.valid
        ? xPx(xAxisMode === 'ghz' ? fit.antiStokes.centerGHz : fit.antiStokes.centerNm)
        : null,
      stokesCenterX: fit.stokes.valid
        ? xPx(xAxisMode === 'ghz' ? fit.stokes.centerGHz : fit.stokes.centerNm)
        : null,
    };
  }, [rawSpectrum, fit, xAxisMode, zoomToBrillouinY, zoomRange]);

  const plotRef = useRef(plot);
  plotRef.current = plot;
  const xAxisModeRef = useRef(xAxisMode);
  xAxisModeRef.current = xAxisMode;

  const updateGridAndTicksDom = (live: SpectrumZoomRange, xAnchor: number) => {
    const xTicks = generateNiceTicks(live.x0, live.x1, 6, xAnchor);
    const xSpan = Math.max(1e-9, live.x1 - live.x0);
    for (let i = 0; i < TICK_POOL_SIZE; i++) {
      const grp = xTickGroupRefs.current[i];
      if (!grp) continue;
      if (i < xTicks.values.length) {
        const val = xTicks.values[i]!;
        const x = padL + ((val - live.x0) / xSpan) * pw;
        const xStr = x.toFixed(2);
        grp.style.display = '';
        const line = xTickLineRefs.current[i];
        if (line) {
          line.setAttribute('x1', xStr);
          line.setAttribute('x2', xStr);
        }
        const txt = xTickTextRefs.current[i];
        if (txt) {
          txt.setAttribute('x', xStr);
          txt.textContent = val.toFixed(xTicks.decimals);
        }
      } else {
        grp.style.display = 'none';
      }
    }

    const yTicks = generateNiceTicks(live.y0, live.y1, 5, 0);
    const ySpan = Math.max(1e-9, live.y1 - live.y0);
    for (let i = 0; i < TICK_POOL_SIZE; i++) {
      const grp = yTickGroupRefs.current[i];
      if (!grp) continue;
      if (i < yTicks.values.length) {
        const val = yTicks.values[i]!;
        const y = padT + ((live.y1 - val) / ySpan) * ph;
        const yStr = y.toFixed(2);
        grp.style.display = '';
        const line = yTickLineRefs.current[i];
        if (line) {
          line.setAttribute('y1', yStr);
          line.setAttribute('y2', yStr);
        }
        const txt = yTickTextRefs.current[i];
        if (txt) {
          txt.setAttribute('y', (y + 3).toFixed(2));
          txt.textContent = val.toFixed(yTicks.decimals);
        }
      } else {
        grp.style.display = 'none';
      }
    }
  };

  const hideCrosshairDom = () => {
    if (crosshairGroupRef.current) {
      crosshairGroupRef.current.style.display = 'none';
    }
  };

  const updateCrosshairDom = (sx: number, sy: number, rangeOverride?: SpectrumZoomRange) => {
    const grp = crosshairGroupRef.current;
    const curPlot = plotRef.current;
    if (!grp || !curPlot || dragInteractionRef.current) {
      hideCrosshairDom();
      return;
    }
    if (sx < padL || sx > w - padR || sy < padT || sy > h - padB) {
      hideCrosshairDom();
      return;
    }

    const activeRange: SpectrumZoomRange = rangeOverride ??
      liveWheelRef.current?.liveRange ?? {
        x0: curPlot.xMin,
        x1: curPlot.xMax,
        y0: curPlot.yLo,
        y1: curPlot.yHi,
      };

    const dataX = activeRange.x0 + ((sx - padL) / pw) * (activeRange.x1 - activeRange.x0);
    const dataY = activeRange.y1 - ((sy - padT) / ph) * (activeRange.y1 - activeRange.y0);

    const sxStr = sx.toFixed(1);
    const syStr = sy.toFixed(1);
    if (crosshairVRef.current) {
      crosshairVRef.current.setAttribute('x1', sxStr);
      crosshairVRef.current.setAttribute('x2', sxStr);
    }
    if (crosshairHRef.current) {
      crosshairHRef.current.setAttribute('y1', syStr);
      crosshairHRef.current.setAttribute('y2', syStr);
    }
    grp.style.display = '';

    const txt = crosshairTextRef.current;
    if (txt) {
      const label =
        xAxisModeRef.current === 'ghz'
          ? `Shift: ${dataX >= 0 ? '+' : ''}${dataX.toFixed(3)} GHz  |  Int: ${dataY.toFixed(1)} a.u.`
          : `λ: ${dataX.toFixed(5)} nm  |  Int: ${dataY.toFixed(1)} a.u.`;
      txt.textContent = label;
      if (crosshairBgRef.current) {
        const textLen = txt.getComputedTextLength?.() ?? label.length * 6.6;
        crosshairBgRef.current.setAttribute('width', (textLen + 16).toFixed(1));
      }
    }
  };

  // Clear temporary realtime SVG transform & sync dynamic grid/ticks on the exact paint frame new paths commit
  useLayoutEffect(() => {
    curvesGroupRef.current?.removeAttribute('transform');
    markersGroupRef.current?.removeAttribute('transform');
    liveWheelRef.current = null;
    if (plot) {
      updateGridAndTicksDom(
        { x0: plot.xMin, x1: plot.xMax, y0: plot.yLo, y1: plot.yHi },
        plot.xAnchor,
      );
      if (lastPointerSvgRef.current) {
        updateCrosshairDom(lastPointerSvgRef.current.x, lastPointerSvgRef.current.y);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plot]);

  useEffect(() => {
    return () => {
      if (axisRafRef.current !== null) {
        window.cancelAnimationFrame(axisRafRef.current);
        axisRafRef.current = null;
      }
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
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
    // Slide data-anchored grid lines and tick labels smoothly with the spectrum
    const xAnchor = plotRef.current?.xAnchor ?? 0;
    updateGridAndTicksDom(live, xAnchor);
    if (lastPointerSvgRef.current && !dragInteractionRef.current) {
      updateCrosshairDom(lastPointerSvgRef.current.x, lastPointerSvgRef.current.y, live);
    }
  };

  // Non-passive mouse-wheel zoom on spectrum SVG (plot = X+Y zoom at cursor; axis strip = that axis only)
  const hasPlot = Boolean(plot);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !hasPlot) return;

    const onWheel = (e: WheelEvent) => {
      const curPlot = plotRef.current;
      if (!curPlot || e.deltaY === 0) return;
      e.preventDefault();

      // If a drag is in progress, ignore wheel
      if (dragInteractionRef.current) return;

      const baseRange: SpectrumZoomRange = liveWheelRef.current?.baseRange ?? {
        x0: curPlot.xMin,
        x1: curPlot.xMax,
        y0: curPlot.yLo,
        y1: curPlot.yHi,
      };
      const currentRange: SpectrumZoomRange = liveWheelRef.current?.liveRange ?? baseRange;

      const raw = clientToSvgRaw(e.clientX, e.clientY);
      const axis = detectAxisZone(raw.x, raw.y);
      const factor = e.deltaY < 0 ? 1 / 1.18 : 1.18;

      const minSpanX = curPlot.baseXSpan * 1e-4;
      const maxSpanX = curPlot.baseXSpan * 20;
      const minSpanY = Math.max(1e-2, curPlot.baseYSpan * 1e-4);
      const maxSpanY = Math.max(200, curPlot.baseYSpan * 20);

      let nextX0 = currentRange.x0;
      let nextX1 = currentRange.x1;
      let nextY0 = currentRange.y0;
      let nextY1 = currentRange.y1;

      if (axis === 'x' || axis === null) {
        const fracX = Math.max(0, Math.min(1, (raw.x - padL) / pw));
        const spanX = Math.max(1e-9, currentRange.x1 - currentRange.x0);
        const newSpanX = Math.max(minSpanX, Math.min(maxSpanX, spanX * factor));
        const anchorX = currentRange.x0 + fracX * spanX;
        nextX0 = anchorX - fracX * newSpanX;
        nextX1 = anchorX + (1 - fracX) * newSpanX;
      }

      if (axis === 'y' || axis === null) {
        const fracY = Math.max(0, Math.min(1, (raw.y - padT) / ph));
        const spanY = Math.max(1e-9, currentRange.y1 - currentRange.y0);
        const newSpanY = Math.max(minSpanY, Math.min(maxSpanY, spanY * factor));
        const anchorY = currentRange.y1 - fracY * spanY;
        nextY1 = anchorY + fracY * newSpanY;
        nextY0 = anchorY - (1 - fracY) * newSpanY;
      }

      const nextRange: SpectrumZoomRange = {
        x0: nextX0,
        x1: nextX1,
        y0: nextY0,
        y1: nextY1,
      };
      liveWheelRef.current = { baseRange, liveRange: nextRange };

      if (axisRafRef.current === null) {
        axisRafRef.current = window.requestAnimationFrame(() => {
          axisRafRef.current = null;
          const lw = liveWheelRef.current;
          if (lw) applyLiveAxisTransform(lw.baseRange, lw.liveRange);
        });
      }

      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
      }
      wheelCommitTimerRef.current = window.setTimeout(() => {
        wheelCommitTimerRef.current = null;
        const lw = liveWheelRef.current;
        if (lw) {
          setZoomRange(lw.liveRange);
        }
      }, 140);
    };

    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      svg.removeEventListener('wheel', onWheel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPlot]);

  const handlePlotPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!plot) return;

    // Cancel pending debounced wheel commit and inherit its live range seamlessly
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    const baseRange: SpectrumZoomRange = liveWheelRef.current?.baseRange ?? {
      x0: plot.xMin,
      x1: plot.xMax,
      y0: plot.yLo,
      y1: plot.yHi,
    };
    const startRange: SpectrumZoomRange = liveWheelRef.current?.liveRange ?? baseRange;
    const raw = clientToSvgRaw(e.clientX, e.clientY);

    // Middle mouse button drags (pans) the spectrum smoothly in X & Y
    if (e.button === 1) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      hideCrosshairDom();
      dragInteractionRef.current = {
        kind: 'pan',
        startSvgX: raw.x,
        startSvgY: raw.y,
        baseRange,
        startRange,
        liveRange: startRange,
        moved: false,
      };
      setActiveInteraction({ kind: 'pan' });
      return;
    }

    if (e.button !== 0) return;
    const axis = detectAxisZone(raw.x, raw.y);
    if (!axis) return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    hideCrosshairDom();
    const anchorFrac =
      axis === 'x'
        ? Math.max(0, Math.min(1, (raw.x - padL) / pw))
        : Math.max(0, Math.min(1, (raw.y - padT) / ph));
    const minSpan =
      axis === 'x' ? plot.baseXSpan * 1e-4 : Math.max(1e-2, plot.baseYSpan * 1e-4);
    const maxSpan =
      axis === 'x' ? plot.baseXSpan * 20 : Math.max(200, plot.baseYSpan * 20);
    dragInteractionRef.current = {
      kind: 'axis',
      axis,
      pan: e.shiftKey,
      startSvgX: raw.x,
      startSvgY: raw.y,
      anchorFrac,
      baseRange,
      startRange,
      liveRange: startRange,
      minSpan,
      maxSpan,
      moved: false,
    };
    setActiveInteraction({ kind: 'axis', axis, pan: e.shiftKey });
  };

  const handlePlotPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragInteractionRef.current;
    if (drag) {
      const raw = clientToSvgRaw(e.clientX, e.clientY);
      if (drag.kind === 'pan') {
        const dx = raw.x - drag.startSvgX;
        const dy = raw.y - drag.startSvgY;
        if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) drag.moved = true;
        const spanX = Math.max(1e-9, drag.startRange.x1 - drag.startRange.x0);
        const spanY = Math.max(1e-9, drag.startRange.y1 - drag.startRange.y0);
        const shiftX = -(dx / pw) * spanX;
        const shiftY = (dy / ph) * spanY;
        drag.liveRange = {
          x0: drag.startRange.x0 + shiftX,
          x1: drag.startRange.x1 + shiftX,
          y0: drag.startRange.y0 + shiftY,
          y1: drag.startRange.y1 + shiftY,
        };
      } else {
        const deltaPx = drag.axis === 'x' ? raw.x - drag.startSvgX : raw.y - drag.startSvgY;
        if (Math.abs(deltaPx) > 1.5) drag.moved = true;
        drag.liveRange = computeAxisDragZoomRange(
          drag.startRange,
          drag.axis,
          deltaPx,
          drag.anchorFrac,
          {
            pan: drag.pan,
            axisLengthPx: drag.axis === 'x' ? pw : ph,
            minSpan: drag.minSpan,
            maxSpan: drag.maxSpan,
          },
        );
      }

      if (axisRafRef.current === null) {
        axisRafRef.current = window.requestAnimationFrame(() => {
          axisRafRef.current = null;
          const cur = dragInteractionRef.current;
          if (cur) {
            applyLiveAxisTransform(cur.baseRange, cur.liveRange);
          }
        });
      }
      return;
    }

    const raw = clientToSvgRaw(e.clientX, e.clientY);
    lastPointerSvgRef.current = raw;
    const nextAxis = detectAxisZone(raw.x, raw.y);
    setHoveredAxis((prev) => (prev === nextAxis ? prev : nextAxis));
    if (nextAxis) {
      hideCrosshairDom();
    } else {
      updateCrosshairDom(raw.x, raw.y);
    }
  };

  const handlePlotPointerUp = () => {
    const drag = dragInteractionRef.current;
    if (!drag) return;
    dragInteractionRef.current = null;
    if (axisRafRef.current !== null) {
      window.cancelAnimationFrame(axisRafRef.current);
      axisRafRef.current = null;
    }
    setActiveInteraction(null);
    if (drag.moved || liveWheelRef.current) {
      // Commit crisp recalculated SVG paths at full precision on release
      setZoomRange(drag.liveRange);
    } else {
      curvesGroupRef.current?.removeAttribute('transform');
      markersGroupRef.current?.removeAttribute('transform');
    }
  };

  const openExportModal = () => {
    flushPendingWheelZoom();
    setExportError(null);
    setShowExportModal(true);
  };

  const exportSvgMarkup = useMemo(() => {
    if (!showExportModal || !plot) return '';
    return buildSpectrumExportSvg({
      width: w,
      height: h,
      padL,
      padR,
      padT,
      padB,
      xMin: plot.xMin,
      xMax: plot.xMax,
      yLo: plot.yLo,
      yHi: plot.yHi,
      xAnchor: plot.xAnchor,
      xAxisMode,
      showRaw,
      showFit,
      showFwhm,
      rawPath: plot.rawPath,
      antiStokesPath: plot.antiStokesPath,
      stokesPath: plot.stokesPath,
      antiFwhmLine: plot.antiFwhmLine,
      stokesFwhmLine: plot.stokesFwhmLine,
      rayleighX: plot.rayleighX,
      antiCenterX: plot.antiCenterX,
      stokesCenterX: plot.stokesCenterX,
      theme: exportTheme,
      title: `${point.sliceId} | Cell (${point.cellI}, ${point.cellJ}) | ID #${point.pointId}`,
    });
  }, [
    showExportModal,
    plot,
    xAxisMode,
    showRaw,
    showFit,
    showFwhm,
    exportTheme,
    point.sliceId,
    point.cellI,
    point.cellJ,
    point.pointId,
  ]);

  const exportPreviewUrl = useMemo(() => {
    if (!exportSvgMarkup) return '';
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(exportSvgMarkup)}`;
  }, [exportSvgMarkup]);

  const handleConfirmExport = async () => {
    if (!exportSvgMarkup || isExporting) return;
    setIsExporting(true);
    setExportError(null);
    try {
      const baseName = `spectrum_${point.sliceId}_c${point.cellI}_${point.cellJ}_${exportTheme}`;
      await exportSpectrumGraphic(exportSvgMarkup, w, h, exportFormat, baseName);
      setShowExportModal(false);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="btn-row">
              <button
                type="button"
                className="small"
                disabled={!canStep.left}
                title="Previous column (←)"
                onClick={() => handleStepCell(-1, 0)}
              >
                ←
              </button>
              <button
                type="button"
                className="small"
                disabled={!canStep.up}
                title="Previous row (↑)"
                onClick={() => handleStepCell(0, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="small"
                disabled={!canStep.down}
                title="Next row (↓)"
                onClick={() => handleStepCell(0, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="small"
                disabled={!canStep.right}
                title="Next column (→)"
                onClick={() => handleStepCell(1, 0)}
              >
                →
              </button>
            </div>
            <div className="modal-win-controls">
              <button
                type="button"
                className={`modal-win-btn${isFullscreen ? ' active' : ''}`}
                aria-label={isFullscreen ? 'Restore window size' : 'Maximize window'}
                title={isFullscreen ? 'Restore' : 'Maximize'}
                onClick={() => {
                  setIsFullscreen((v) => !v);
                  setModalSize(null);
                }}
              >
                {isFullscreen ? <IconRestoreWin /> : <IconMaximizeWin />}
              </button>
              <button
                type="button"
                className="modal-win-btn modal-win-close"
                aria-label="Close Spectrum Explorer"
                title="Close (Esc)"
                onClick={onClose}
              >
                <IconCloseWin />
              </button>
            </div>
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
                    cursor: activeInteraction
                      ? activeInteraction.kind === 'pan' || activeInteraction.pan
                        ? 'grabbing'
                        : activeInteraction.axis === 'x'
                          ? 'ew-resize'
                          : 'ns-resize'
                      : hoveredAxis === 'x'
                        ? 'ew-resize'
                        : hoveredAxis === 'y'
                          ? 'ns-resize'
                          : 'default',
                    userSelect: 'none',
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onPointerDown={handlePlotPointerDown}
                  onPointerMove={handlePlotPointerMove}
                  onPointerUp={handlePlotPointerUp}
                  onPointerCancel={handlePlotPointerUp}
                  onPointerLeave={() => {
                    lastPointerSvgRef.current = null;
                    hideCrosshairDom();
                    if (!dragInteractionRef.current) setHoveredAxis(null);
                  }}
                  onDoubleClick={resetSpectrumZoom}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const isZoomed = zoomRange !== null || liveWheelRef.current !== null;
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: [
                        {
                          label: 'Reset zoom',
                          disabled: !isZoomed,
                          onClick: resetSpectrumZoom,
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
                            resetSpectrumZoom();
                            setZoomToBrillouinY((v) => !v);
                          },
                        },
                        {
                          label: showRaw ? 'Hide raw spectrum' : 'Show raw spectrum',
                          dividerBefore: true,
                          onClick: () => setShowRaw((v) => !v),
                        },
                        {
                          label: showFit ? 'Hide Lorentzian fits' : 'Show Lorentzian fits',
                          onClick: () => setShowFit((v) => !v),
                        },
                        {
                          label: showFwhm ? 'Hide FWHM lines' : 'Show FWHM lines',
                          onClick: () => setShowFwhm((v) => !v),
                        },
                        {
                          label: 'Export spectrum…',
                          dividerBefore: true,
                          onClick: openExportModal,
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
                  {(hoveredAxis === 'y' ||
                    (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'y')) && (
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
                  {(hoveredAxis === 'x' ||
                    (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'x')) && (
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

                  {/* Dynamic data-anchored horizontal grid & Y ticks (slide with graph) */}
                  {Array.from({ length: TICK_POOL_SIZE }, (_, idx) => {
                    const yActive =
                      hoveredAxis === 'y' ||
                      (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'y');
                    return (
                      <g
                        key={`y-${idx}`}
                        ref={(el) => {
                          yTickGroupRefs.current[idx] = el;
                        }}
                        style={{ display: 'none' }}
                      >
                        <line
                          ref={(el) => {
                            yTickLineRefs.current[idx] = el;
                          }}
                          x1={padL}
                          y1={padT}
                          x2={w - padR}
                          y2={padT}
                          stroke="#1a2438"
                        />
                        <text
                          ref={(el) => {
                            yTickTextRefs.current[idx] = el;
                          }}
                          x={padL - 8}
                          y={padT + 3}
                          textAnchor="end"
                          fill={yActive ? '#e0f2fe' : '#94a3b8'}
                          fontSize={11}
                          className="mono"
                        />
                      </g>
                    );
                  })}

                  {/* Dynamic data-anchored vertical grid & X ticks (0 GHz / 660 nm anchored to Rayleigh) */}
                  {Array.from({ length: TICK_POOL_SIZE }, (_, idx) => {
                    const xActive =
                      hoveredAxis === 'x' ||
                      (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'x');
                    return (
                      <g
                        key={`x-${idx}`}
                        ref={(el) => {
                          xTickGroupRefs.current[idx] = el;
                        }}
                        style={{ display: 'none' }}
                      >
                        <line
                          ref={(el) => {
                            xTickLineRefs.current[idx] = el;
                          }}
                          x1={padL}
                          y1={padT}
                          x2={padL}
                          y2={h - padB}
                          stroke="#1a2438"
                        />
                        <text
                          ref={(el) => {
                            xTickTextRefs.current[idx] = el;
                          }}
                          x={padL}
                          y={h - padB + 16}
                          textAnchor="middle"
                          fill={xActive ? '#e0f2fe' : '#94a3b8'}
                          fontSize={11}
                          className="mono"
                        />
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
                      hoveredAxis === 'y' ||
                      (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'y')
                        ? '#38bdf8'
                        : '#475569'
                    }
                    strokeWidth={
                      hoveredAxis === 'y' ||
                      (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'y')
                        ? 2
                        : 1
                    }
                  />
                  <line
                    x1={padL}
                    y1={h - padB}
                    x2={w - padR}
                    y2={h - padB}
                    stroke={
                      hoveredAxis === 'x' ||
                      (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'x')
                        ? '#38bdf8'
                        : '#475569'
                    }
                    strokeWidth={
                      hoveredAxis === 'x' ||
                      (activeInteraction?.kind === 'axis' && activeInteraction.axis === 'x')
                        ? 2
                        : 1
                    }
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

                      {/* Horizontal dotted FWHM lines at half-maximum height */}
                      {showFwhm && plot.antiFwhmLine && (
                        <line
                          x1={plot.antiFwhmLine.x1}
                          y1={plot.antiFwhmLine.y}
                          x2={plot.antiFwhmLine.x2}
                          y2={plot.antiFwhmLine.y}
                          stroke="#22c55e"
                          strokeWidth={2}
                          strokeDasharray="2 3"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                      {showFwhm && plot.stokesFwhmLine && (
                        <line
                          x1={plot.stokesFwhmLine.x1}
                          y1={plot.stokesFwhmLine.y}
                          x2={plot.stokesFwhmLine.x2}
                          y2={plot.stokesFwhmLine.y}
                          stroke="#f59e0b"
                          strokeWidth={2}
                          strokeDasharray="2 3"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      )}
                    </g>

                    {/* Hover crosshair & live coordinate readout (DOM-driven, zero re-renders) */}
                    <g ref={crosshairGroupRef} style={{ display: 'none' }} pointerEvents="none">
                      <line
                        ref={crosshairVRef}
                        x1={padL}
                        y1={padT}
                        x2={padL}
                        y2={h - padB}
                        stroke="rgba(148, 163, 184, 0.45)"
                        strokeWidth={1}
                        strokeDasharray="3 3"
                      />
                      <line
                        ref={crosshairHRef}
                        x1={padL}
                        y1={padT}
                        x2={w - padR}
                        y2={padT}
                        stroke="rgba(148, 163, 184, 0.45)"
                        strokeWidth={1}
                        strokeDasharray="3 3"
                      />
                      <rect
                        ref={crosshairBgRef}
                        x={padL + 8}
                        y={padT + 8}
                        width={230}
                        height={22}
                        rx={4}
                        fill="rgba(9, 14, 24, 0.88)"
                        stroke="rgba(56, 189, 248, 0.45)"
                        strokeWidth={1}
                      />
                      <text
                        ref={crosshairTextRef}
                        x={padL + 16}
                        y={padT + 22.5}
                        fill="#e0f2fe"
                        fontSize={11}
                        className="mono"
                      />
                    </g>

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
                      className="small"
                      disabled={zoomRange === null}
                      onClick={() => setZoomRange(null)}
                    >
                      <IconReset size={13} /> Reset zoom
                    </button>
                  </div>
                  <span className="muted">
                    Wheel: zoom | Middle-drag: pan | Drag X/Y axes: zoom axis | Double-click: reset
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
                    checked={showFwhm}
                    onChange={(e) => setShowFwhm(e.target.checked)}
                  />
                  <span
                    style={{
                      width: 12,
                      borderTop: '2px dotted #22c55e',
                      display: 'inline-block',
                      flexShrink: 0,
                    }}
                  />
                  Show FWHM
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

            <div className="divider" />

            <div>
              <div className="panel-title">Export</div>
              <button
                type="button"
                className="primary"
                style={{ width: '100%' }}
                disabled={!plot}
                onClick={openExportModal}
              >
                <IconDownload size={13} /> Export spectrum
              </button>
            </div>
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

      {showExportModal && plot && (
        <div
          className="modal-backdrop"
          style={{ zIndex: 70 }}
          role="dialog"
          aria-modal="true"
          aria-label="Export Spectrum"
          onClick={() => setShowExportModal(false)}
        >
          <div
            className="panel"
            style={{
              width: 'min(540px, 94vw)',
              padding: 16,
              background: 'var(--bg-card)',
              borderColor: 'var(--border-strong)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>Export Spectrum</div>
              <span className="muted mono" style={{ fontSize: 11 }}>
                Cell ({point.cellI}, {point.cellJ})
              </span>
            </div>

            {/* Live preview of exported spectrum */}
            <div
              style={{
                borderRadius: 6,
                overflow: 'hidden',
                border: '1px solid var(--border-strong)',
                background: exportTheme === 'light' ? '#ffffff' : '#080d17',
              }}
            >
              {exportPreviewUrl && (
                <img
                  src={exportPreviewUrl}
                  alt="Spectrum export preview"
                  style={{ width: '100%', height: 'auto', display: 'block' }}
                />
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span className="muted" style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
                  Theme
                </span>
                <div className="segmented">
                  <button
                    type="button"
                    className={exportTheme === 'light' ? 'active' : ''}
                    onClick={() => setExportTheme('light')}
                  >
                    Clear (Light)
                  </button>
                  <button
                    type="button"
                    className={exportTheme === 'dark' ? 'active' : ''}
                    onClick={() => setExportTheme('dark')}
                  >
                    Dark
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span className="muted" style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
                  Format
                </span>
                <div className="segmented">
                  {(['png', 'svg', 'bmp', 'tiff'] as const).map((fmtOpt) => (
                    <button
                      key={fmtOpt}
                      type="button"
                      className={exportFormat === fmtOpt ? 'active' : ''}
                      onClick={() => setExportFormat(fmtOpt)}
                    >
                      {fmtOpt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="muted" style={{ fontSize: 11 }}>
              {exportFormat === 'svg'
                ? 'Scalable vector graphic (.svg) — preserves current zoom, raw curve, and Lorentzian fits.'
                : `High-DPI raster image (${w * 2} × ${h * 2} px, 300 DPI) — preserves current zoom, raw curve, and Lorentzian fits.`}
            </div>

            {exportError && <div className="error-banner">{exportError}</div>}

            <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setShowExportModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={isExporting}
                onClick={() => void handleConfirmExport()}
              >
                <IconDownload size={13} />{' '}
                {isExporting ? 'Exporting…' : `Export .${exportFormat.toUpperCase()}`}
              </button>
            </div>
          </div>
        </div>
      )}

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
