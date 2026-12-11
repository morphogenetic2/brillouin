import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getColormapOverlayStyle, sampleColormap } from '../core/colormaps';
import type { InputFileItem } from '../core/parsers';
import { IconFit, IconFolder } from './Icons';
import {
  RegionCode,
  regionCodeToName,
  type ColormapName,
  type FrameRect,
  type GridGeometry,
  type MaskTarget,
  type ParameterKey,
  type Point,
  type RegionCodeValue,
} from '../core/types';

export type ViewerTool = 'pan' | 'brush' | 'eraser' | 'polygon' | 'lasso';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;
function packRgba(r: number, g: number, b: number, a: number): number {
  return (
    IS_LITTLE_ENDIAN
      ? ((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)
      : ((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)
  ) >>> 0;
}

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}

interface FileSystemFileEntryLike extends FileSystemEntryLike {
  file: (success: (file: File) => void, error?: (err: unknown) => void) => void;
}

interface FileSystemDirectoryReaderLike {
  readEntries: (
    success: (entries: FileSystemEntryLike[]) => void,
    error?: (err: unknown) => void,
  ) => void;
}

interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  createReader: () => FileSystemDirectoryReaderLike;
}

async function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntryLike,
): Promise<FileSystemEntryLike[]> {
  const reader = dirEntry.createReader();
  const all: FileSystemEntryLike[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

async function collectDroppedEntry(
  entry: FileSystemEntryLike,
  parentPath: string,
  out: InputFileItem[],
): Promise<void> {
  const relPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
  if (entry.isDirectory) {
    const children = await readAllDirectoryEntries(entry as FileSystemDirectoryEntryLike);
    for (const child of children) {
      await collectDroppedEntry(child, relPath, out);
    }
  } else if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntryLike).file(resolve, reject);
    });
    out.push({ file, relativePath: relPath });
  }
}

async function extractDroppedFiles(dataTransfer: DataTransfer): Promise<InputFileItem[]> {
  const out: InputFileItem[] = [];
  const items = Array.from(dataTransfer.items ?? []);
  const entries: FileSystemEntryLike[] = [];

  for (const item of items) {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntryLike | null }
    ).webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }

  if (entries.length > 0) {
    for (const entry of entries) {
      await collectDroppedEntry(entry, '', out);
    }
    return out;
  }

  return Array.from(dataTransfer.files ?? []);
}

interface BFViewerProps {
  bfRgba: Uint8ClampedArray | null;
  width: number;
  height: number;
  maskWidth: number;
  maskHeight: number;
  frame: FrameRect | null;
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  maps: Record<ParameterKey, Float64Array> | null;
  foregroundMask: Uint8Array | null;
  excludeMask: Uint8Array | null;
  tool: ViewerTool;
  maskTarget: MaskTarget;
  eraseMode: boolean;
  brushRadius: number;
  cropToScan: boolean;
  dismissBf: boolean;
  canShowBf?: boolean;
  dismissBfHighlightKey?: number;
  showMask: boolean;
  showRegions: boolean;
  showCentres: boolean;
  viewerHeight: number;
  activeParamMap: ParameterKey | null;
  activeParamData: Float64Array | null;
  activeParamRange: { min: number; max: number } | null;
  colormap: ColormapName;
  regionOpacity: number; // 0..1
  isBusy: boolean;
  isLoading?: boolean;
  loadProgress?: { done: number; total: number } | null;
  isModalOpen?: boolean;
  onChangeRegionOpacity: (v: number) => void;
  onSelectParamMap: (p: ParameterKey) => void;
  onCloseParamMap: () => void;
  onViewerContextMenu: (e: React.MouseEvent, cell: { i: number; j: number } | null) => void;
  onRequestOpenFolder: () => void;
  onDropFiles: (items: InputFileItem[]) => void;
  onToggleCropToScan: () => void;
  onToggleDismissBf: () => void;
  onToggleShowMask: () => void;
  onToggleShowRegions: () => void;
  onToggleShowCentres: () => void;
  onCommitStroke: (points: Point[], radius: number, value: 0 | 1, target: MaskTarget) => void;
  onCommitPolygon: (points: Point[], value: 0 | 1, target: MaskTarget) => void;
  onCommitLasso: (points: Point[], value: 0 | 1, target: MaskTarget) => void;
}

export const BFViewer: React.FC<BFViewerProps> = ({
  bfRgba,
  width,
  height,
  maskWidth,
  maskHeight,
  frame,
  geom,
  regions,
  maps,
  foregroundMask,
  excludeMask,
  tool,
  maskTarget,
  eraseMode,
  brushRadius,
  cropToScan,
  dismissBf,
  canShowBf = true,
  dismissBfHighlightKey = 0,
  showMask,
  showRegions,
  showCentres,
  viewerHeight,
  activeParamMap,
  activeParamData,
  activeParamRange,
  colormap,
  regionOpacity,
  isBusy,
  isLoading = false,
  loadProgress = null,
  isModalOpen = false,
  onChangeRegionOpacity,
  onSelectParamMap,
  onCloseParamMap,
  onViewerContextMenu,
  onRequestOpenFolder,
  onDropFiles,
  onToggleCropToScan,
  onToggleDismissBf,
  onToggleShowMask,
  onToggleShowRegions,
  onToggleShowCentres,
  onCommitStroke,
  onCommitPolygon,
  onCommitLasso,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const statusTextRef = useRef<HTMLSpanElement | null>(null);
  const dismissBfLabelRef = useRef<HTMLLabelElement | null>(null);

  useEffect(() => {
    if (!dismissBfHighlightKey) return;
    const el = dismissBfLabelRef.current;
    if (!el) return;
    el.classList.remove('dismiss-bf-highlight');
    // Force reflow so rapid consecutive triggers cleanly restart the 2-pulse highlight
    void el.offsetWidth;
    el.classList.add('dismiss-bf-highlight');
    const onEnd = () => el.classList.remove('dismiss-bf-highlight');
    el.addEventListener('animationend', onEnd, { once: true });
    const timer = window.setTimeout(onEnd, 2000);
    return () => {
      el.removeEventListener('animationend', onEnd);
      window.clearTimeout(timer);
    };
  }, [dismissBfHighlightKey]);

  // Cached offscreen bitmaps so interactive pointermove/zoom/pan/brush never loop over N*N cells
  const bfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const paramMapCanvasRef = useRef<{ canvas: HTMLCanvasElement; cols: number; rows: number } | null>(
    null,
  );
  const regionCacheRef = useRef<{
    canvas: HTMLCanvasElement;
    cols: number;
    rows: number;
    fgContour: Path2D | null;
    nanHatch: Path2D | null;
    exHatch: Path2D | null;
  } | null>(null);

  // View transform & interactive drawing live in refs -> zero React re-renders during mousemove/brush/pan/zoom
  const viewRef = useRef({ scale: 1, offsetX: 0, offsetY: 0 });
  const cursorImgRef = useRef<Point | null>(null);
  const panStartRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const draftStrokeRef = useRef<Point[] | null>(null);
  const activeDrawRef = useRef<{ value: 0 | 1; target: MaskTarget; tool: ViewerTool }>({
    value: 1,
    target: 'foreground',
    tool: 'brush',
  });
  const rafIdRef = useRef<number | null>(null);
  const renderNowRef = useRef<() => void>(() => {});

  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isScanningDrop, setIsScanningDrop] = useState(false);
  const dragDepthRef = useRef(0);
  const [draftPolygon, setDraftPolygon] = useState<Point[]>([]);
  const lastPolygonCloseMsRef = useRef(0);

  const POLYGON_CLOSE_SNAP_PX = 12;
  const isNearPolygonStart = (pt: Point, poly: readonly Point[], scale: number): boolean => {
    if (poly.length < 3) return false;
    const first = poly[0]!;
    return Math.hypot(pt.x - first.x, pt.y - first.y) * scale <= POLYGON_CLOSE_SNAP_PX;
  };

  const scheduleRender = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      renderNowRef.current();
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  // Re-render canvas cleanly whenever the viewer container is resized
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      scheduleRender();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [scheduleRender]);

  // Clear in-progress drawing when switching slices
  useEffect(() => {
    draftStrokeRef.current = null;
    panStartRef.current = null;
    setIsPanning(false);
    setDraftPolygon([]);
    scheduleRender();
  }, [bfRgba, scheduleRender]);

  // Offscreen BF image cache
  useEffect(() => {
    if (!bfRgba || width <= 0 || height <= 0) {
      bfCanvasRef.current = null;
      scheduleRender();
      return;
    }
    let c = bfCanvasRef.current;
    if (!c || c.width !== width || c.height !== height) {
      c = document.createElement('canvas');
      c.width = width;
      c.height = height;
    }
    const ctx = c.getContext('2d')!;
    const imgData = new ImageData(new Uint8ClampedArray(bfRgba), width, height);
    ctx.putImageData(imgData, 0, 0);
    bfCanvasRef.current = c;
    scheduleRender();
  }, [bfRgba, width, height, scheduleRender]);

  // Offscreen parameter-map bitmap cache (cols x rows -> 1 drawImage call per frame!)
  useEffect(() => {
    if (!activeParamMap || !activeParamData || !geom) {
      paramMapCanvasRef.current = null;
      scheduleRender();
      return;
    }
    const cols = dismissBf ? geom.nx : geom.N;
    const rows = dismissBf ? geom.ny : geom.N;
    if (cols <= 0 || rows <= 0) {
      paramMapCanvasRef.current = null;
      scheduleRender();
      return;
    }

    let minVal = activeParamRange ? activeParamRange.min : Number.POSITIVE_INFINITY;
    let maxVal = activeParamRange ? activeParamRange.max : Number.NEGATIVE_INFINITY;
    if (!activeParamRange) {
      for (let j = 0; j < geom.ny; j++) {
        const rowOff = j * geom.N;
        for (let i = 0; i < geom.nx; i++) {
          const v = activeParamData[rowOff + i]!;
          if (Number.isFinite(v)) {
            if (v < minVal) minVal = v;
            if (v > maxVal) maxVal = v;
          }
        }
      }
    }
    const hasRange = Number.isFinite(minVal) && Number.isFinite(maxVal);
    const span = hasRange && maxVal > minVal ? maxVal - minVal : 1;

    let c = paramMapCanvasRef.current?.canvas;
    if (!c || c.width !== cols || c.height !== rows) {
      c = document.createElement('canvas');
      c.width = cols;
      c.height = rows;
    }
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(cols, rows);
    const u32 = new Uint32Array(imgData.data.buffer);
    const noDataCol = packRgba(30, 41, 59, 255);

    for (let j = 0; j < rows; j++) {
      const mapRow = j * geom.N;
      const dstRow = j * cols;
      for (let i = 0; i < cols; i++) {
        if (i >= geom.nx || j >= geom.ny) {
          u32[dstRow + i] = noDataCol;
          continue;
        }
        const v = activeParamData[mapRow + i]!;
        if (!Number.isFinite(v)) {
          u32[dstRow + i] = noDataCol;
        } else {
          const t = hasRange ? (v - minVal) / span : 0.5;
          const [r, g, b] = sampleColormap(colormap, t);
          u32[dstRow + i] = packRgba(r, g, b, 255);
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    paramMapCanvasRef.current = { canvas: c, cols, rows };
    scheduleRender();
  }, [activeParamMap, activeParamData, activeParamRange, geom, colormap, dismissBf, scheduleRender]);

  // Offscreen region fill bitmap + cached Path2D contours/hatches (rebuilt ONLY when regions/geom/colormap change)
  useEffect(() => {
    if (!showRegions || !geom || !regions) {
      regionCacheRef.current = null;
      scheduleRender();
      return;
    }
    const cols = dismissBf ? geom.nx : geom.N;
    const rows = dismissBf ? geom.ny : geom.N;
    if (cols <= 0 || rows <= 0) {
      regionCacheRef.current = null;
      scheduleRender();
      return;
    }

    const isColorMap = activeParamMap !== null || dismissBf;
    const mapOverlay = getColormapOverlayStyle(colormap);
    const [fgR, fgG, fgB] = mapOverlay.fgRgb;

    const fgFill = isColorMap
      ? packRgba(fgR, fgG, fgB, Math.round(0.28 * 255))
      : packRgba(34, 197, 94, Math.round(0.42 * 255));
    const bgFill = isColorMap
      ? mapOverlay.useGreenBlue
        ? packRgba(56, 189, 248, Math.round(0.18 * 255))
        : 0
      : packRgba(59, 130, 246, Math.round(0.30 * 255));
    const exFill = isColorMap
      ? colormap === 'gray'
        ? packRgba(245, 158, 11, Math.round(0.55 * 255))
        : packRgba(15, 23, 42, Math.round(0.82 * 255))
      : packRgba(245, 158, 11, Math.round(0.55 * 255));
    const ndFill = isColorMap
      ? packRgba(15, 23, 42, Math.round(0.80 * 255))
      : packRgba(100, 116, 139, Math.round(0.50 * 255));

    let c = regionCacheRef.current?.canvas;
    if (!c || c.width !== cols || c.height !== rows) {
      c = document.createElement('canvas');
      c.width = cols;
      c.height = rows;
    }
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(cols, rows);
    const u32 = new Uint32Array(imgData.data.buffer);

    const hasPath2D = typeof Path2D !== 'undefined';
    const fgContour = isColorMap && hasPath2D ? new Path2D() : null;
    const nanHatch = hasPath2D ? new Path2D() : null;
    const exHatch = isColorMap && colormap !== 'gray' && hasPath2D ? new Path2D() : null;
    let hasNanSegments = false;
    let hasExSegments = false;
    let hasFgSegments = false;

    const shiftMap = maps?.shift ?? null;
    const step = geom.cellStep;
    const ox = geom.interiorLeft;
    const oy = geom.interiorTop;

    for (let j = 0; j < rows; j++) {
      const mapRow = j * geom.N;
      const dstRow = j * cols;
      const y0 = oy + j * step;
      for (let i = 0; i < cols; i++) {
        const idx = mapRow + i;
        const code = regions[idx]!;
        if (code === RegionCode.Foreground) {
          u32[dstRow + i] = fgFill;
          if (fgContour) {
            const x0 = ox + i * step;
            if (i === 0 || regions[mapRow + i - 1] !== RegionCode.Foreground) {
              fgContour.moveTo(x0, y0);
              fgContour.lineTo(x0, y0 + step);
              hasFgSegments = true;
            }
            if (i === cols - 1 || regions[mapRow + i + 1] !== RegionCode.Foreground) {
              fgContour.moveTo(x0 + step, y0);
              fgContour.lineTo(x0 + step, y0 + step);
              hasFgSegments = true;
            }
            if (j === 0 || regions[(j - 1) * geom.N + i] !== RegionCode.Foreground) {
              fgContour.moveTo(x0, y0);
              fgContour.lineTo(x0 + step, y0);
              hasFgSegments = true;
            }
            if (j === rows - 1 || regions[(j + 1) * geom.N + i] !== RegionCode.Foreground) {
              fgContour.moveTo(x0, y0 + step);
              fgContour.lineTo(x0 + step, y0 + step);
              hasFgSegments = true;
            }
          }
        } else if (code === RegionCode.Background) {
          u32[dstRow + i] = bgFill;
        } else if (code === RegionCode.Excluded) {
          u32[dstRow + i] = exFill;
          if (exHatch) {
            const x0 = ox + i * step;
            exHatch.moveTo(x0, y0);
            exHatch.lineTo(x0 + step, y0 + step);
            hasExSegments = true;
          }
        } else {
          u32[dstRow + i] = ndFill;
        }

        if (nanHatch && (code === RegionCode.NoData || (shiftMap && !Number.isFinite(shiftMap[idx]!)))) {
          const x0 = ox + i * step;
          nanHatch.moveTo(x0, y0 + step);
          nanHatch.lineTo(x0 + step, y0);
          hasNanSegments = true;
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    regionCacheRef.current = {
      canvas: c,
      cols,
      rows,
      fgContour: hasFgSegments ? fgContour : null,
      nanHatch: hasNanSegments ? nanHatch : null,
      exHatch: hasExSegments ? exHatch : null,
    };
    scheduleRender();
  }, [showRegions, geom, regions, maps, colormap, activeParamMap, dismissBf, scheduleRender]);

  // Offscreen mask overlay cache — skipped completely when showMask is false!
  useEffect(() => {
    const mw = maskWidth;
    const mh = maskHeight;
    const total = mw * mh;
    if (!showMask || (!foregroundMask && !excludeMask) || mw <= 0 || mh <= 0) {
      maskCanvasRef.current = null;
      scheduleRender();
      return;
    }
    if (
      (foregroundMask && foregroundMask.length !== total) ||
      (excludeMask && excludeMask.length !== total)
    ) {
      maskCanvasRef.current = null;
      scheduleRender();
      return;
    }
    let c = maskCanvasRef.current;
    if (!c || c.width !== mw || c.height !== mh) {
      c = document.createElement('canvas');
      c.width = mw;
      c.height = mh;
    }
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(mw, mh);
    const u32 = new Uint32Array(imgData.data.buffer);
    const isColorMap = activeParamMap !== null || dismissBf;
    const overlay = getColormapOverlayStyle(colormap);
    const [fgR, fgG, fgB] = isColorMap ? overlay.fgRgb : [34, 197, 94];

    const fgPacked = packRgba(fgR, fgG, fgB, 115);
    const exPacked =
      isColorMap && colormap !== 'gray'
        ? packRgba(15, 23, 42, 175)
        : packRgba(245, 158, 11, 135);

    if (excludeMask && foregroundMask) {
      for (let i = 0; i < total; i++) {
        if (excludeMask[i] === 1) u32[i] = exPacked;
        else if (foregroundMask[i] === 1) u32[i] = fgPacked;
      }
    } else if (foregroundMask) {
      for (let i = 0; i < total; i++) {
        if (foregroundMask[i] === 1) u32[i] = fgPacked;
      }
    } else if (excludeMask) {
      for (let i = 0; i < total; i++) {
        if (excludeMask[i] === 1) u32[i] = exPacked;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    maskCanvasRef.current = c;
    scheduleRender();
  }, [
    showMask,
    foregroundMask,
    excludeMask,
    maskWidth,
    maskHeight,
    activeParamMap,
    dismissBf,
    colormap,
    scheduleRender,
  ]);

  const hasSliceContent = dismissBf ? Boolean(geom && activeParamData) : Boolean(bfRgba);
  const hasContentRef = useRef(hasSliceContent);
  hasContentRef.current = hasSliceContent;

  const updateStatusBar = useCallback(() => {
    const el = statusTextRef.current;
    if (!el) return;
    const { scale } = viewRef.current;
    const cursorImg = cursorImgRef.current;
    let text = `Zoom: ${Math.round(scale * 100)}%`;
    if (cursorImg && hasContentRef.current) {
      if (!dismissBf) {
        text += ` | px: (${Math.floor(cursorImg.x)}, ${Math.floor(cursorImg.y)})`;
      }
      if (geom && maps) {
        const ci = Math.floor((cursorImg.x - geom.interiorLeft) / geom.cellStep);
        const cj = Math.floor((cursorImg.y - geom.interiorTop) / geom.cellStep);
        if (ci >= 0 && ci < geom.nx && cj >= 0 && cj < geom.ny) {
          const idx = cj * geom.N + ci;
          const sh = maps.shift[idx]!;
          const fw = maps.fwhm[idx]!;
          const am = maps.amplitude[idx]!;
          const regName = regions ? regionCodeToName((regions[idx] ?? 3) as RegionCodeValue) : '';
          const fmtV = (v: number, d: number) => (Number.isFinite(v) ? v.toFixed(d) : 'NaN');
          text += ` | Cell (${ci},${cj}) Shift:${fmtV(sh, 3)} FWHM:${fmtV(fw, 3)} Ampl:${fmtV(am, 0)}${regName ? ` [${regName}]` : ''}`;
        }
      }
    }
    el.textContent = text;
  }, [dismissBf, geom, maps, regions]);

  const updateStatusBarRef = useRef(updateStatusBar);
  updateStatusBarRef.current = updateStatusBar;

  // Keep status bar readout fresh when regions/maps update without touching zoom/pan
  useEffect(() => {
    updateStatusBar();
  }, [updateStatusBar]);

  const cropX = dismissBf && geom ? geom.measuredLeft : cropToScan && geom ? geom.cropRect.x : 0;
  const cropY = dismissBf && geom ? geom.measuredTop : cropToScan && geom ? geom.cropRect.y : 0;
  const cropW =
    dismissBf && geom ? geom.measuredWidth : cropToScan && geom ? geom.cropRect.width : width;
  const cropH =
    dismissBf && geom ? geom.measuredHeight : cropToScan && geom ? geom.cropRect.height : height;

  const fitView = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || cropW <= 0 || cropH <= 0) return;
    if (!dismissBf && (width <= 0 || height <= 0)) return;
    const cw = wrap.clientWidth || 640;
    const ch = wrap.clientHeight || 520;

    const s = Math.min((cw - 16) / cropW, (ch - 16) / cropH);
    viewRef.current = {
      scale: s,
      offsetX: (cw - cropW * s) / 2 - cropX * s,
      offsetY: (ch - cropH * s) / 2 - cropY * s,
    };
    updateStatusBarRef.current();
    scheduleRender();
  }, [dismissBf, width, height, cropX, cropY, cropW, cropH, scheduleRender]);

  // Auto-fit only when image dimensions, map-only toggle, or crop rectangle values actually change
  useEffect(() => {
    fitView();
  }, [fitView]);

  // Keyboard shortcuts: Space for pan, Enter/Esc for polygon
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceHeld(true);
      } else if (e.key === 'Escape' && draftPolygon.length > 0) {
        setDraftPolygon([]);
      } else if (e.key === 'Enter' && draftPolygon.length >= 3) {
        onCommitPolygon(draftPolygon, activeDrawRef.current.value, activeDrawRef.current.target);
        setDraftPolygon([]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    const onBlur = () => {
      setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [isModalOpen, draftPolygon, onCommitPolygon]);

  const screenToImage = (clientX: number, clientY: number): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const { scale, offsetX, offsetY } = viewRef.current;
    return {
      x: (clientX - rect.left - offsetX) / scale,
      y: (clientY - rect.top - offsetY) / scale,
    };
  };

  // Synchronous canvas render function (blits cached bitmaps + Path2D + live stroke/cursor in < 1 ms)
  const renderNow = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const cw = wrap.clientWidth || 640;
    const ch = wrap.clientHeight || 520;
    const targetW = Math.round(cw * dpr);
    const targetH = Math.round(ch * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, cw, ch);

    const canRender = dismissBf
      ? Boolean(geom && paramMapCanvasRef.current)
      : Boolean(bfCanvasRef.current);
    if (!canRender) return;

    const { scale, offsetX, offsetY } = viewRef.current;
    const cursorImg = cursorImgRef.current;
    const draftStroke = draftStrokeRef.current;
    const { value: activeDrawValue, target: activeDrawTarget, tool: activeDrawTool } =
      activeDrawRef.current;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    if (!dismissBf) {
      if (cropToScan && geom) {
        ctx.beginPath();
        ctx.rect(geom.cropRect.x, geom.cropRect.y, geom.cropRect.width, geom.cropRect.height);
        ctx.clip();
      }

      if (bfCanvasRef.current) {
        ctx.imageSmoothingEnabled = scale < 2;
        ctx.drawImage(bfCanvasRef.current, 0, 0);
      }
    }

    // Blit cached parameter-map bitmap in a single GPU draw call
    const paramCache = paramMapCanvasRef.current;
    if (paramCache && geom) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        paramCache.canvas,
        geom.interiorLeft,
        geom.interiorTop,
        paramCache.cols * geom.cellStep,
        paramCache.rows * geom.cellStep,
      );
    }

    // Blit cached mask overlay bitmap
    if (showMask && maskCanvasRef.current && regionOpacity > 0) {
      ctx.save();
      ctx.globalAlpha = regionOpacity;
      ctx.imageSmoothingEnabled = scale < 2;
      ctx.drawImage(maskCanvasRef.current, 0, 0);
      ctx.restore();
    }

    // Region grid overlay (cached bitmap + viewport-culled batched gridlines + cached Path2D contours)
    const mapOverlay = getColormapOverlayStyle(colormap);
    const regionCache = regionCacheRef.current;
    if (geom && regions && showRegions && regionCache) {
      const isColorMap = activeParamMap !== null || dismissBf;
      const op = Math.max(0, Math.min(1, regionOpacity));
      const screenCellPx = geom.cellStep * scale;

      // 1) Blit region fill tint in 1 drawImage call
      if (op > 0) {
        ctx.save();
        ctx.globalAlpha = op;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          regionCache.canvas,
          geom.interiorLeft,
          geom.interiorTop,
          regionCache.cols * geom.cellStep,
          regionCache.rows * geom.cellStep,
        );
        ctx.restore();
      }

      // 2) Batched viewport-culled gridlines only when cells are >= 6 screen px wide
      if (screenCellPx >= 6 && op > 0) {
        const viewLeft = -offsetX / scale;
        const viewTop = -offsetY / scale;
        const viewRight = (cw - offsetX) / scale;
        const viewBottom = (ch - offsetY) / scale;
        const i0 = Math.max(0, Math.floor((viewLeft - geom.interiorLeft) / geom.cellStep));
        const i1 = Math.min(
          regionCache.cols,
          Math.ceil((viewRight - geom.interiorLeft) / geom.cellStep),
        );
        const j0 = Math.max(0, Math.floor((viewTop - geom.interiorTop) / geom.cellStep));
        const j1 = Math.min(
          regionCache.rows,
          Math.ceil((viewBottom - geom.interiorTop) / geom.cellStep),
        );

        if (i0 <= i1 && j0 <= j1) {
          const xStart = geom.interiorLeft + i0 * geom.cellStep;
          const xEnd = geom.interiorLeft + i1 * geom.cellStep;
          const yStart = geom.interiorTop + j0 * geom.cellStep;
          const yEnd = geom.interiorTop + j1 * geom.cellStep;
          ctx.beginPath();
          for (let i = i0; i <= i1; i++) {
            const x = geom.interiorLeft + i * geom.cellStep;
            ctx.moveTo(x, yStart);
            ctx.lineTo(x, yEnd);
          }
          for (let j = j0; j <= j1; j++) {
            const y = geom.interiorTop + j * geom.cellStep;
            ctx.moveTo(xStart, y);
            ctx.lineTo(xEnd, y);
          }
          ctx.strokeStyle = isColorMap
            ? mapOverlay.useGreenBlue
              ? `rgba(56, 189, 248, ${(0.22 + 0.35 * op).toFixed(3)})`
              : `rgba(255, 255, 255, ${(0.28 * op).toFixed(3)})`
            : `rgba(148, 163, 184, ${(0.18 + 0.35 * op).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.5 / scale, 0.35);
          ctx.stroke();
        }
      }

      // 3) Cached excluded & NaN hatches (only when cells are large enough to resolve diagonals)
      if (screenCellPx >= 4) {
        if (regionCache.exHatch) {
          ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
          ctx.lineWidth = Math.max(1 / scale, 0.5);
          ctx.stroke(regionCache.exHatch);
        }
        if (regionCache.nanHatch) {
          ctx.strokeStyle = 'rgba(226, 232, 240, 0.65)';
          ctx.lineWidth = Math.max(0.75 / scale, 0.45);
          ctx.stroke(regionCache.nanHatch);
        }
      }

      // 4) Viewport-culled cell centres (only when cells >= 5 screen px)
      if (showCentres && screenCellPx >= 5) {
        const viewLeft = -offsetX / scale;
        const viewTop = -offsetY / scale;
        const viewRight = (cw - offsetX) / scale;
        const viewBottom = (ch - offsetY) / scale;
        const i0 = Math.max(0, Math.floor((viewLeft - geom.interiorLeft) / geom.cellStep));
        const i1 = Math.min(
          regionCache.cols - 1,
          Math.ceil((viewRight - geom.interiorLeft) / geom.cellStep),
        );
        const j0 = Math.max(0, Math.floor((viewTop - geom.interiorTop) / geom.cellStep));
        const j1 = Math.min(
          regionCache.rows - 1,
          Math.ceil((viewBottom - geom.interiorTop) / geom.cellStep),
        );
        const rad = Math.max(1.4 / scale, 0.6);
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        for (let j = j0; j <= j1; j++) {
          const rowOff = j * geom.N;
          const cy = geom.interiorTop + (j + 0.5) * geom.cellStep;
          for (let i = i0; i <= i1; i++) {
            if (regions[rowOff + i] === RegionCode.NoData) continue;
            const cx = geom.interiorLeft + (i + 0.5) * geom.cellStep;
            ctx.moveTo(cx + rad, cy);
            ctx.arc(cx, cy, rad, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }

      // 5) Crisp haloed Foreground outer contour (2 cached Path2D strokes)
      if (regionCache.fgContour) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = Math.max(3.8 / scale, 2.0);
        ctx.stroke(regionCache.fgContour);
        ctx.strokeStyle = mapOverlay.fgHex;
        ctx.lineWidth = Math.max(2.0 / scale, 1.0);
        ctx.stroke(regionCache.fgContour);
      }
    }

    // Yellow frame outline (when not cropping inside it and BF image is shown)
    if (frame && !cropToScan && !dismissBf) {
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
      ctx.lineWidth = Math.max(1.5 / scale, 1);
      ctx.strokeRect(
        frame.left + 0.5,
        frame.top + 0.5,
        frame.right - frame.left,
        frame.bottom - frame.top,
      );
    }

    // Live stroke / lasso draft preview
    if (draftStroke && draftStroke.length > 0) {
      const isColorMap = activeParamMap !== null || dismissBf;
      const [fgR, fgG, fgB] = mapOverlay.fgRgb;
      const strokeColor =
        activeDrawValue === 0
          ? isColorMap
            ? 'rgba(255, 255, 255, 0.9)'
            : 'rgba(239, 68, 68, 0.85)'
          : activeDrawTarget === 'excluded'
            ? isColorMap && colormap !== 'gray'
              ? 'rgba(15, 23, 42, 0.85)'
              : 'rgba(245, 158, 11, 0.85)'
            : isColorMap
              ? `rgba(${fgR}, ${fgG}, ${fgB}, 0.95)`
              : 'rgba(34, 197, 94, 0.85)';

      ctx.strokeStyle = strokeColor;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = activeDrawTool === 'lasso' ? Math.max(2 / scale, 1) : brushRadius * 2;
      ctx.beginPath();
      ctx.moveTo(draftStroke[0]!.x, draftStroke[0]!.y);
      for (let i = 1; i < draftStroke.length; i++) {
        ctx.lineTo(draftStroke[i]!.x, draftStroke[i]!.y);
      }
      if (activeDrawTool === 'lasso') {
        ctx.closePath();
        ctx.fillStyle =
          activeDrawValue === 0
            ? 'rgba(255, 255, 255, 0.22)'
            : activeDrawTarget === 'excluded'
              ? isColorMap && colormap !== 'gray'
                ? 'rgba(15, 23, 42, 0.45)'
                : 'rgba(245, 158, 11, 0.25)'
              : isColorMap
                ? `rgba(${fgR}, ${fgG}, ${fgB}, 0.28)`
                : 'rgba(34, 197, 94, 0.25)';
        ctx.fill();
      }
      ctx.stroke();
    }

    // Live polygon draft preview
    if (draftPolygon.length > 0) {
      const snapClose = Boolean(cursorImg && isNearPolygonStart(cursorImg, draftPolygon, scale));
      const isColorMap = activeParamMap !== null || dismissBf;
      const polyColor =
        activeDrawValue === 0
          ? isColorMap
            ? '#ffffff'
            : '#ef4444'
          : activeDrawTarget === 'excluded'
            ? isColorMap && colormap !== 'gray'
              ? '#e2e8f0'
              : '#f59e0b'
            : isColorMap
              ? mapOverlay.fgHex
              : '#22c55e';
      ctx.strokeStyle = polyColor;
      ctx.lineWidth = Math.max(1.5 / scale, 1);
      ctx.beginPath();
      ctx.moveTo(draftPolygon[0]!.x, draftPolygon[0]!.y);
      for (let i = 1; i < draftPolygon.length; i++) {
        ctx.lineTo(draftPolygon[i]!.x, draftPolygon[i]!.y);
      }
      if (snapClose) {
        ctx.closePath();
        ctx.fillStyle =
          activeDrawValue === 0
            ? 'rgba(239, 68, 68, 0.16)'
            : activeDrawTarget === 'excluded'
              ? 'rgba(245, 158, 11, 0.18)'
              : 'rgba(34, 197, 94, 0.18)';
        ctx.fill();
      } else if (cursorImg) {
        ctx.lineTo(cursorImg.x, cursorImg.y);
      }
      ctx.stroke();

      ctx.fillStyle = polyColor;
      for (let i = 0; i < draftPolygon.length; i++) {
        const p = draftPolygon[i]!;
        const isSnapStart = i === 0 && snapClose;
        const r = isSnapStart ? Math.max(5.5 / scale, 2.5) : Math.max(3 / scale, 1.5);
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        if (isSnapStart) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = Math.max(1.8 / scale, 1);
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(9 / scale, 4), 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = polyColor;
        }
      }
    }

    // Brush cursor circle (haloed on colormaps for high visibility)
    if (cursorImg && (tool === 'brush' || tool === 'eraser') && !spaceHeld && !panStartRef.current) {
      const isColorMap = activeParamMap !== null || dismissBf;
      if (isColorMap) {
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.lineWidth = Math.max(2.6 / scale, 1.8);
        ctx.beginPath();
        ctx.arc(cursorImg.x, cursorImg.y, brushRadius, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.strokeStyle =
        tool === 'eraser' || eraseMode
          ? isColorMap
            ? '#ffffff'
            : '#f87171'
          : maskTarget === 'excluded'
            ? isColorMap && colormap !== 'gray'
              ? '#e2e8f0'
              : '#fbbf24'
            : isColorMap
              ? mapOverlay.fgHex
              : '#4ade80';
      ctx.lineWidth = Math.max(1.3 / scale, 0.9);
      ctx.beginPath();
      ctx.arc(cursorImg.x, cursorImg.y, brushRadius, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
  }, [
    frame,
    geom,
    regions,
    cropToScan,
    dismissBf,
    showMask,
    showRegions,
    showCentres,
    draftPolygon,
    tool,
    maskTarget,
    eraseMode,
    brushRadius,
    spaceHeld,
    activeParamMap,
    colormap,
    regionOpacity,
  ]);

  renderNowRef.current = renderNow;

  // Trigger a redraw when any non-pointer React prop/state changes
  useEffect(() => {
    updateStatusBar();
    scheduleRender();
  }, [renderNow, viewerHeight, updateStatusBar, scheduleRender]);

  // Native non-passive wheel listener so e.preventDefault() stops page scrolling while zooming
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (!hasContentRef.current) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const { scale: curScale, offsetX: curOx, offsetY: curOy } = viewRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextScale = Math.max(0.1, Math.min(40, curScale * factor));
      const ratio = nextScale / curScale;
      viewRef.current = {
        scale: nextScale,
        offsetX: sx - (sx - curOx) * ratio,
        offsetY: sy - (sy - curOy) * ratio,
      };
      updateStatusBar();
      scheduleRender();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [updateStatusBar, scheduleRender]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!hasContentRef.current) return;
    const isPan = e.button === 1 || spaceHeld || tool === 'pan';
    if (isPan) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const { offsetX, offsetY } = viewRef.current;
      panStartRef.current = { sx: e.clientX, sy: e.clientY, ox: offsetX, oy: offsetY };
      setIsPanning(true);
      return;
    }

    if (isBusy || e.button !== 0) return;

    const pt = screenToImage(e.clientX, e.clientY);
    const value: 0 | 1 = tool === 'eraser' || eraseMode || e.altKey ? 0 : 1;
    const target: MaskTarget = maskTarget;
    activeDrawRef.current = { value, target, tool };

    if (tool === 'brush' || tool === 'eraser' || tool === 'lasso') {
      e.currentTarget.setPointerCapture(e.pointerId);
      draftStrokeRef.current = [pt];
      scheduleRender();
    } else if (tool === 'polygon') {
      if (draftPolygon.length === 0 && performance.now() - lastPolygonCloseMsRef.current < 350) {
        return;
      }
      if (isNearPolygonStart(pt, draftPolygon, viewRef.current.scale)) {
        lastPolygonCloseMsRef.current = performance.now();
        onCommitPolygon(draftPolygon, value, target);
        setDraftPolygon([]);
      } else {
        setDraftPolygon((prev) => [...prev, pt]);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = screenToImage(e.clientX, e.clientY);
    cursorImgRef.current = pt;

    const panStart = panStartRef.current;
    if (panStart) {
      viewRef.current = {
        scale: viewRef.current.scale,
        offsetX: panStart.ox + (e.clientX - panStart.sx),
        offsetY: panStart.oy + (e.clientY - panStart.sy),
      };
      scheduleRender();
      return;
    }

    const stroke = draftStrokeRef.current;
    if (stroke) {
      const last = stroke[stroke.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.35) {
        stroke.push(pt);
      }
      scheduleRender();
      return;
    }

    updateStatusBar();
    if (tool === 'brush' || tool === 'eraser' || draftPolygon.length > 0) {
      scheduleRender();
    }
  };

  const handlePointerUp = () => {
    if (panStartRef.current) {
      panStartRef.current = null;
      setIsPanning(false);
      updateStatusBar();
      scheduleRender();
      return;
    }

    const stroke = draftStrokeRef.current;
    if (stroke) {
      draftStrokeRef.current = null;
      const { value, target, tool: drawTool } = activeDrawRef.current;
      if (drawTool === 'lasso') {
        if (stroke.length >= 3) {
          onCommitLasso(stroke, value, target);
        }
      } else {
        onCommitStroke(stroke, brushRadius, value, target);
      }
      scheduleRender();
    }
  };

  const handlePointerCancel = () => {
    if (panStartRef.current) {
      panStartRef.current = null;
      setIsPanning(false);
    }
    draftStrokeRef.current = null;
    scheduleRender();
  };

  const handleDoubleClick = () => {
    if (tool === 'polygon' && draftPolygon.length >= 3) {
      lastPolygonCloseMsRef.current = performance.now();
      onCommitPolygon(draftPolygon, activeDrawRef.current.value, activeDrawRef.current.target);
      setDraftPolygon([]);
    }
  };

  const cursorStyle =
    isPanning || spaceHeld || tool === 'pan'
      ? 'grab'
      : tool === 'polygon' || tool === 'lasso'
        ? 'crosshair'
        : 'none';

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (isBusy) return;
    dragDepthRef.current++;
    setIsDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isBusy) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragOver(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    if (isBusy || isScanningDrop) return;
    setIsScanningDrop(true);
    try {
      const dropped = await extractDroppedFiles(e.dataTransfer);
      if (dropped.length > 0) {
        onDropFiles(dropped);
      }
    } finally {
      setIsScanningDrop(false);
    }
  };

  const showLoadingOverlay = isLoading || isScanningDrop;

  return (
    <div className="panel">
      <div className="viewer-toolbar">
        <button type="button" className="small" onClick={fitView} disabled={!hasSliceContent}>
          <IconFit size={13} /> Fit
        </button>
        <label
          ref={dismissBfLabelRef}
          className="check-row dismiss-bf-toggle"
          style={{ opacity: canShowBf ? 1 : 0.5 }}
          title={
            canShowBf
              ? 'Show the brightfield reference image (uncheck for full-resolution map-only mode)'
              : 'No suitable brightfield image available for this slice (map-only mode active)'
          }
        >
          <input
            type="checkbox"
            checked={!dismissBf && canShowBf}
            disabled={!canShowBf}
            onChange={onToggleDismissBf}
          />
          Show BF image
        </label>
        <label
          className="check-row"
          style={{ opacity: dismissBf ? 0.5 : 1 }}
          title={
            dismissBf
              ? 'Not needed in map-only mode — full map is always shown uncropped'
              : 'Crop brightfield view to the scan region'
          }
        >
          <input
            type="checkbox"
            checked={cropToScan}
            disabled={dismissBf}
            onChange={onToggleCropToScan}
          />
          Crop to scan area
        </label>
        <label className="check-row">
          <input type="checkbox" checked={showCentres} onChange={onToggleShowCentres} />
          Show cell centres
        </label>
        <label className="check-row">
          <input type="checkbox" checked={showMask} onChange={onToggleShowMask} />
          Mask
        </label>
        <label className="check-row">
          <input type="checkbox" checked={showRegions} onChange={onToggleShowRegions} />
          Regions
        </label>
      </div>

      <div className="viewer-stage">
        <div
          ref={wrapRef}
          className="viewer-canvas-wrap"
          style={{ height: viewerHeight }}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <canvas
            ref={canvasRef}
            style={{ cursor: hasSliceContent ? cursorStyle : 'default' }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (!hasSliceContent) return;
              const pt = screenToImage(e.clientX, e.clientY);
              let cell: { i: number; j: number } | null = null;
              if (geom) {
                const ci = Math.floor((pt.x - geom.interiorLeft) / geom.cellStep);
                const cj = Math.floor((pt.y - geom.interiorTop) / geom.cellStep);
                if (ci >= 0 && ci < geom.nx && cj >= 0 && cj < geom.ny) {
                  cell = { i: ci, j: cj };
                }
              }
              onViewerContextMenu(e, cell);
            }}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onPointerLeave={() => {
              cursorImgRef.current = null;
              updateStatusBar();
              scheduleRender();
            }}
            onDoubleClick={handleDoubleClick}
          />
          {hasSliceContent && activeParamMap && (
            <div className="viewer-map-banner">
              {dismissBf ? (
                <>
                  <span className="muted" style={{ fontSize: 10, textTransform: 'uppercase' }}>
                    Map-only
                  </span>
                  {(
                    [
                      ['shift', 'Shift'],
                      ['fwhm', 'FWHM'],
                      ['amplitude', 'Amplitude'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`viewer-map-pill${activeParamMap === key ? ' active' : ''}`}
                      onClick={() => onSelectParamMap(key)}
                    >
                      {label}
                    </button>
                  ))}
                </>
              ) : (
                <>
                  <span>
                    {activeParamMap === 'shift'
                      ? 'Shift (GHz)'
                      : activeParamMap === 'fwhm'
                        ? 'FWHM (GHz)'
                        : 'Amplitude (a.u.)'}
                  </span>
                  <button
                    type="button"
                    className="viewer-map-close"
                    aria-label="Close parameter map view"
                    title="Return to Brightfield image"
                    onClick={onCloseParamMap}
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          )}
          {!hasSliceContent && !isDragOver && !showLoadingOverlay && (
            <div className="viewer-empty">
              <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
                No acquisition loaded
              </div>
              <div className="muted">
                Drag &amp; drop an acquisition or z-stack folder here, or browse from disk
              </div>
              <button
                type="button"
                className="primary"
                disabled={isBusy}
                onClick={onRequestOpenFolder}
                style={{ marginTop: 4, padding: '7px 14px', fontSize: 13 }}
              >
                <IconFolder /> Open folder…
              </button>
            </div>
          )}
          {showLoadingOverlay && (
            <div className="viewer-loading-overlay" role="status" aria-live="polite">
              <div className="viewer-spinner" aria-hidden="true" />
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                Loading, it may take a few seconds…
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {loadProgress && loadProgress.total > 0
                  ? `Processing slice ${Math.min(loadProgress.done + 1, loadProgress.total)} of ${loadProgress.total}`
                  : 'Scanning dataset files…'}
              </div>
              {loadProgress && loadProgress.total > 0 && (
                <div className="progress-track" style={{ width: 220, marginTop: 2 }}>
                  <div
                    className="progress-fill"
                    style={{
                      width: `${(loadProgress.done / Math.max(1, loadProgress.total)) * 100}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}
          {isDragOver && !showLoadingOverlay && (
            <div className="viewer-drop-overlay">
              <div>Drop acquisition or z-stack folder here</div>
              <div className="muted">Supports single scan folders or parent z-stack folders</div>
            </div>
          )}
        </div>

        <div className="opacity-rail" style={{ height: viewerHeight }} title="Region & mask overlay opacity">
          <span className="opacity-rail-val">{Math.round(regionOpacity * 100)}%</span>
          <input
            type="range"
            aria-label="Region opacity"
            min={0}
            max={100}
            value={Math.round(regionOpacity * 100)}
            className="opacity-rail-slider"
            onChange={(e) => onChangeRegionOpacity(Number(e.target.value) / 100)}
          />
          <span className="opacity-rail-label">Region opacity</span>
        </div>
      </div>

      <div className="viewer-status-bar">
        <span ref={statusTextRef}>Zoom: 100%</span>
        <span>
          {draftPolygon.length > 0
            ? `Polygon: ${draftPolygon.length} pts (Click start point / Double-click / Enter to close, Esc to cancel)`
            : 'Keys: ↑/↓ slice | B/L/P/E/H tools | [/] radius | M/R overlays'}
        </span>
      </div>
    </div>
  );
};
