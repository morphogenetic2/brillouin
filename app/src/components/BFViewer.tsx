import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getColormapOverlayStyle, getColormapPackedLut } from '../core/colormaps';
import { isFrameOutsideImage } from '../core/geometry';
import type { InputFileItem } from '../core/parsers';
import { focusedElementOwnsKey, spaceActivatesTarget } from '../utils/keyboardTargets';
import { IconFit, IconFolder } from './Icons';
import {
  RegionCode,
  regionCodeToName,
  type ColormapName,
  type FrameRect,
  type GridGeometry,
  type PaintTarget,
  type ParameterKey,
  type Point,
  type RegionCodeValue,
} from '../core/types';

export type ViewerTool = 'brush' | 'eraser' | 'marquee' | 'polygon' | 'lasso' | 'bucket';
export type OverlayStyle = 'clean' | 'classic';

function makeBucketCursor(dropHex: string): string {
  return `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22">' +
      '<g fill="none" stroke="#0f172a" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M4.5 11.2 10.6 5.1a1.4 1.4 0 0 1 2 0l4.3 4.3a1.4 1.4 0 0 1 0 2l-5 5a2 2 0 0 1-2.8 0L4.5 12.8a1.2 1.2 0 0 1 0-1.6Z"/>' +
      '<path d="M7.5 8.2 3.8 4.5"/>' +
      '</g>' +
      '<g fill="none" stroke="#f8fafc" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
      `<path d="M4.5 11.2 10.6 5.1a1.4 1.4 0 0 1 2 0l4.3 4.3a1.4 1.4 0 0 1 0 2l-5 5a2 2 0 0 1-2.8 0L4.5 12.8a1.2 1.2 0 0 1 0-1.6Z" fill="${dropHex}" fill-opacity="0.4"/>` +
      '<path d="M7.5 8.2 3.8 4.5"/>' +
      '</g>' +
      `<path d="M18 14.2c1.1 1.5 1.6 2.5 1.6 3.3a1.6 1.6 0 1 1-3.2 0c0-.8.5-1.8 1.6-3.3Z" fill="${dropHex}" stroke="#0f172a" stroke-width="1"/>` +
      '</svg>',
  )}") 18 18, crosshair`;
}

const BUCKET_CURSOR_FG = makeBucketCursor('#22c55e');
const BUCKET_CURSOR_BG = makeBucketCursor('#3b82f6');
const BUCKET_CURSOR_EX = makeBucketCursor('#f59e0b');
/** Exclude paint (neither FG nor BG): amber, matching --ex-color. */
const EXCLUDE_HEX = '#f59e0b';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;
function packRgba(r: number, g: number, b: number, a: number): number {
  return (
    IS_LITTLE_ENDIAN
      ? ((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)
      : ((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)
  ) >>> 0;
}

/**
 * Builds an outer-contour Path2D for `targetCode` with contiguous horizontal/vertical runs merged,
 * reducing segment counts by 5-20x on large (e.g. 200x200) grids with identical visual output.
 */
function buildMergedContourPath(
  regions: Uint8Array,
  stride: number,
  cols: number,
  rows: number,
  targetCode: number,
  ox: number,
  oy: number,
  step: number,
): Path2D | null {
  if (typeof Path2D === 'undefined' || cols <= 0 || rows <= 0) return null;
  const path = new Path2D();
  let hasSegments = false;

  for (let j = 0; j < rows; j++) {
    const rowOff = j * stride;
    const prevRowOff = (j - 1) * stride;
    const nextRowOff = (j + 1) * stride;
    const yTop = oy + j * step;
    const yBot = yTop + step;

    let runStart = -1;
    for (let i = 0; i <= cols; i++) {
      const hasTop =
        i < cols &&
        regions[rowOff + i] === targetCode &&
        (j === 0 || regions[prevRowOff + i] !== targetCode);
      if (hasTop) {
        if (runStart < 0) runStart = i;
      } else if (runStart >= 0) {
        path.moveTo(ox + runStart * step, yTop);
        path.lineTo(ox + i * step, yTop);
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
        path.moveTo(ox + runStart * step, yBot);
        path.lineTo(ox + i * step, yBot);
        hasSegments = true;
        runStart = -1;
      }
    }
  }

  for (let i = 0; i < cols; i++) {
    const xLeft = ox + i * step;
    const xRight = xLeft + step;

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
        path.moveTo(xLeft, oy + runStart * step);
        path.lineTo(xLeft, oy + j * step);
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
        path.moveTo(xRight, oy + runStart * step);
        path.lineTo(xRight, oy + j * step);
        hasSegments = true;
        runStart = -1;
      }
    }
  }

  return hasSegments ? path : null;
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
  maskAlignedToScan?: boolean;
  roiNotFound?: boolean;
  scalePxPerMm?: number | null;
  frame: FrameRect | null;
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  maps: Record<ParameterKey, Float64Array> | null;
  foregroundMask: Uint8Array | null;
  backgroundMask: Uint8Array | null;
  tool: ViewerTool;
  maskTarget: PaintTarget;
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
  /** 'clean': Background unmarked, Foreground as marching ants, excluded cells dimmed. */
  overlayStyle: OverlayStyle;
  onChangeOverlayStyle: (s: OverlayStyle) => void;
  mapOpacity?: number; // 0..1 (overlay alpha of parameter map over BF image)
  isBusy: boolean;
  isLoading?: boolean;
  loadProgress?: { done: number; total: number } | null;
  isModalOpen?: boolean;
  onChangeRegionOpacity: (v: number) => void;
  onChangeMapOpacity?: (v: number) => void;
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
  onCommitStroke: (points: Point[], radius: number, value: 0 | 1, target: PaintTarget) => void;
  onCommitPolygon: (points: Point[], value: 0 | 1, target: PaintTarget) => void;
  onCommitLasso: (points: Point[], value: 0 | 1, target: PaintTarget) => void;
  onBucketFill: (seed: Point, value: 0 | 1, target: PaintTarget) => void;
}

export const BFViewer: React.FC<BFViewerProps> = ({
  bfRgba,
  width,
  height,
  maskWidth,
  maskHeight,
  maskAlignedToScan = false,
  roiNotFound = false,
  scalePxPerMm = null,
  frame,
  geom,
  regions,
  maps,
  foregroundMask,
  backgroundMask,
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
  overlayStyle,
  onChangeOverlayStyle,
  mapOpacity = 1,
  isBusy,
  isLoading = false,
  loadProgress = null,
  isModalOpen = false,
  onChangeRegionOpacity,
  onChangeMapOpacity,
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
  onBucketFill,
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
    bgAlphaCanvas: HTMLCanvasElement | null;
    cols: number;
    rows: number;
    hasBgCells: boolean;
    hasNanCells: boolean;
    fgContour: Path2D | null;
    bgContour: Path2D | null;
    /** Cells to hatch: Background (classic) or excluded / unselected (clean). */
    hatchRgb: readonly [number, number, number];
    hatchAlpha: number;
  } | null>(null);
  // Cached composited static viewport: during Lasso/Brush/Marquee/Polygon/hover, renderNow() blits this
  // in 1 GPU drawImage instead of re-stroking contours/hatches/BF every frame.
  const sceneCacheRef = useRef<{ canvas: HTMLCanvasElement | null; key: string }>({
    canvas: null,
    key: '',
  });
  const sceneVersionRef = useRef(0);
  const bgHatchScratchRef = useRef<HTMLCanvasElement | null>(null);
  const bgHatchPatternRef = useRef<{ key: string; pattern: CanvasPattern | null }>({
    key: '',
    pattern: null,
  });

  // View transform & interactive drawing live in refs -> zero React re-renders during mousemove/brush/pan/zoom
  const viewRef = useRef({ scale: 1, offsetX: 0, offsetY: 0 });
  const fitScaleRef = useRef(1);
  const cursorImgRef = useRef<Point | null>(null);
  const panStartRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const draftStrokeRef = useRef<Point[] | null>(null);
  const draftMarqueeRef = useRef<{ start: Point; end: Point } | null>(null);
  const activeDrawRef = useRef<{ value: 0 | 1; target: PaintTarget; tool: ViewerTool }>({
    value: 1,
    target: 'foreground',
    tool: 'brush',
  });
  const rafIdRef = useRef<number | null>(null);
  const renderNowRef = useRef<() => void>(() => {});
  // Hold-to-peek (` key): hides all overlays without a React re-render of the canvas path
  const peekRef = useRef(false);
  const [peeking, setPeeking] = useState(false);
  // Marching-ants phase only advances while the animation interval runs (off for reduced motion)
  const antsAnimatedRef = useRef(false);

  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isScanningDrop, setIsScanningDrop] = useState(false);
  const [dismissedRoiWarning, setDismissedRoiWarning] = useState(false);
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

  // Clear in-progress drawing when switching slices or between BF and map-only space
  // (draft points are in the old coordinate space and must not be committed in the new one)
  useEffect(() => {
    draftStrokeRef.current = null;
    draftMarqueeRef.current = null;
    panStartRef.current = null;
    setIsPanning(false);
    setDraftPolygon([]);
    setDismissedRoiWarning(false);
    scheduleRender();
  }, [bfRgba, dismissBf, scheduleRender]);

  // Clear in-progress polygon when switching away from the polygon tool
  useEffect(() => {
    if (tool !== 'polygon') {
      setDraftPolygon((prev) => (prev.length > 0 ? [] : prev));
    }
  }, [tool]);

  // Offscreen BF image cache
  useEffect(() => {
    if (!bfRgba || width <= 0 || height <= 0) {
      bfCanvasRef.current = null;
      sceneVersionRef.current++;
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
    const rgbaView =
      bfRgba.buffer instanceof ArrayBuffer
        ? new Uint8ClampedArray(bfRgba.buffer, bfRgba.byteOffset, bfRgba.byteLength)
        : new Uint8ClampedArray(bfRgba);
    const imgData = new ImageData(rgbaView, width, height);
    ctx.putImageData(imgData, 0, 0);
    bfCanvasRef.current = c;
    sceneVersionRef.current++;
    scheduleRender();
  }, [bfRgba, width, height, scheduleRender]);

  // Offscreen parameter-map bitmap cache (cols x rows -> 1 drawImage call per frame!)
  useEffect(() => {
    if (!activeParamMap || !activeParamData || !geom) {
      paramMapCanvasRef.current = null;
      sceneVersionRef.current++;
      scheduleRender();
      return;
    }
    const cols = dismissBf ? geom.nx : geom.N;
    const rows = dismissBf ? geom.ny : geom.N;
    if (cols <= 0 || rows <= 0) {
      paramMapCanvasRef.current = null;
      sceneVersionRef.current++;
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
    const cmapLut = getColormapPackedLut(colormap);
    const invSpan = hasRange && maxVal > minVal ? 1 / span : 0;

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
          let t = hasRange && invSpan > 0 ? (v - minVal) * invSpan : 0.5;
          if (t < 0) t = 0;
          else if (t > 1) t = 1;
          u32[dstRow + i] = cmapLut[(t * 255 + 0.5) | 0]!;
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    paramMapCanvasRef.current = { canvas: c, cols, rows };
    sceneVersionRef.current++;
    scheduleRender();
  }, [activeParamMap, activeParamData, activeParamRange, geom, colormap, dismissBf, scheduleRender]);

  // Offscreen region fill bitmap + BG alpha mask + run-merged Path2D contours (rebuilt ONLY when regions/geom/colormap change)
  useEffect(() => {
    if (!showRegions || !geom || !regions) {
      regionCacheRef.current = null;
      sceneVersionRef.current++;
      scheduleRender();
      return;
    }
    const cols = dismissBf ? geom.nx : geom.N;
    const rows = dismissBf ? geom.ny : geom.N;
    if (cols <= 0 || rows <= 0) {
      regionCacheRef.current = null;
      sceneVersionRef.current++;
      scheduleRender();
      return;
    }

    const isColorMap = activeParamMap !== null || dismissBf;
    const mapOverlay = getColormapOverlayStyle(colormap);
    const [fgR, fgG, fgB] = mapOverlay.fgRgb;
    const [bgR, bgG, bgB] = mapOverlay.bgRgb;
    const clean = overlayStyle === 'clean';

    // Clean style: Background (the default region) stays untouched so map values read true;
    // cells left out of the statistics (excluded, edge gap, unpainted in manual mode) are dimmed.
    const exFill = packRgba(2, 6, 23, Math.round(0.62 * 255));

    // Subtle interior fills so underlying Brillouin values stay clean and legible;
    // BG gets an additional GPU-tiled 45-deg diagonal hatch and both get crisp haloed borders.
    const fgFill = isColorMap
      ? packRgba(fgR, fgG, fgB, Math.round(0.18 * 255))
      : packRgba(34, 197, 94, Math.round(0.30 * 255));
    const bgFill = isColorMap
      ? packRgba(bgR, bgG, bgB, Math.round(0.14 * 255))
      : packRgba(59, 130, 246, Math.round(0.22 * 255));
    const ndFill = isColorMap
      ? packRgba(15, 23, 42, Math.round(0.80 * 255))
      : packRgba(100, 116, 139, Math.round(0.50 * 255));
    const solidWhite = packRgba(255, 255, 255, 255);

    let c = regionCacheRef.current?.canvas;
    if (!c || c.width !== cols || c.height !== rows) {
      c = document.createElement('canvas');
      c.width = cols;
      c.height = rows;
    }
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(cols, rows);
    const u32 = new Uint32Array(imgData.data.buffer);

    let bgAlphaCanvas = regionCacheRef.current?.bgAlphaCanvas ?? null;
    if (!bgAlphaCanvas || bgAlphaCanvas.width !== cols || bgAlphaCanvas.height !== rows) {
      bgAlphaCanvas = document.createElement('canvas');
      bgAlphaCanvas.width = cols;
      bgAlphaCanvas.height = rows;
    }
    const bgAlphaCtx = bgAlphaCanvas.getContext('2d')!;
    const bgImgData = bgAlphaCtx.createImageData(cols, rows);
    const bgU32 = new Uint32Array(bgImgData.data.buffer);

    const shiftMap = maps?.shift ?? null;
    let hasFgCells = false;
    let hasBgCells = false;
    let hasHatchCells = false;
    let hasNanCells = false;

    for (let j = 0; j < rows; j++) {
      const mapRow = j * geom.N;
      const dstRow = j * cols;
      for (let i = 0; i < cols; i++) {
        const idx = mapRow + i;
        const code = regions[idx]!;
        if (code === RegionCode.Foreground) {
          if (!clean) u32[dstRow + i] = fgFill;
          hasFgCells = true;
        } else if (code === RegionCode.Background) {
          if (!clean) {
            u32[dstRow + i] = bgFill;
            bgU32[dstRow + i] = solidWhite;
            hasHatchCells = true;
          }
          hasBgCells = true;
        } else if (code === RegionCode.Unselected) {
          if (clean) {
            u32[dstRow + i] = exFill;
            bgU32[dstRow + i] = solidWhite;
            hasHatchCells = true;
          }
        } else if (code === RegionCode.NoData) {
          u32[dstRow + i] = ndFill;
          hasNanCells = true;
        }
        if (!hasNanCells && shiftMap && !Number.isFinite(shiftMap[idx]!)) {
          hasNanCells = true;
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
    if (hasHatchCells) {
      bgAlphaCtx.putImageData(bgImgData, 0, 0);
    }

    const fgContour = hasFgCells
      ? buildMergedContourPath(
          regions,
          geom.N,
          cols,
          rows,
          RegionCode.Foreground,
          geom.interiorLeft,
          geom.interiorTop,
          geom.cellStep,
        )
      : null;
    const bgContour = hasBgCells && !clean
      ? buildMergedContourPath(
          regions,
          geom.N,
          cols,
          rows,
          RegionCode.Background,
          geom.interiorLeft,
          geom.interiorTop,
          geom.cellStep,
        )
      : null;

    regionCacheRef.current = {
      canvas: c,
      bgAlphaCanvas: hasHatchCells ? bgAlphaCanvas : null,
      cols,
      rows,
      hasBgCells: hasHatchCells,
      hasNanCells,
      fgContour,
      bgContour,
      hatchRgb: clean ? [148, 163, 184] : isColorMap ? mapOverlay.bgRgb : [59, 130, 246],
      hatchAlpha: clean ? 0.42 : 0.46,
    };
    sceneVersionRef.current++;
    scheduleRender();
  }, [
    showRegions,
    geom,
    regions,
    maps,
    colormap,
    activeParamMap,
    dismissBf,
    overlayStyle,
    scheduleRender,
  ]);

  // Marching ants: re-blit the cached scene + contour ~25x/s; paused for reduced motion and hidden tabs
  useEffect(() => {
    antsAnimatedRef.current = false;
    if (overlayStyle !== 'clean' || !showRegions || !regions) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    antsAnimatedRef.current = true;
    const id = window.setInterval(() => {
      if (document.hidden || peekRef.current) return;
      if (regionCacheRef.current?.fgContour) scheduleRender();
    }, 40);
    return () => {
      window.clearInterval(id);
      antsAnimatedRef.current = false;
    };
  }, [overlayStyle, showRegions, regions, scheduleRender]);

  // Offscreen mask overlay cache — skipped completely when showMask is false!
  useEffect(() => {
    const mw = maskWidth;
    const mh = maskHeight;
    const total = mw * mh;
    if (!showMask || (!foregroundMask && !backgroundMask) || mw <= 0 || mh <= 0) {
      maskCanvasRef.current = null;
      sceneVersionRef.current++;
      scheduleRender();
      return;
    }
    if (
      (foregroundMask && foregroundMask.length !== total) ||
      (backgroundMask && backgroundMask.length !== total)
    ) {
      maskCanvasRef.current = null;
      sceneVersionRef.current++;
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
    const [bgR, bgG, bgB] = isColorMap ? overlay.bgRgb : [59, 130, 246];

    const fgPacked = packRgba(fgR, fgG, fgB, 115);
    const bgPacked = packRgba(bgR, bgG, bgB, 115);

    if (backgroundMask && foregroundMask) {
      for (let i = 0; i < total; i++) {
        if (foregroundMask[i] === 1) u32[i] = fgPacked;
        else if (backgroundMask[i] === 1) u32[i] = bgPacked;
      }
    } else if (foregroundMask) {
      for (let i = 0; i < total; i++) {
        if (foregroundMask[i] === 1) u32[i] = fgPacked;
      }
    } else if (backgroundMask) {
      for (let i = 0; i < total; i++) {
        if (backgroundMask[i] === 1) u32[i] = bgPacked;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    maskCanvasRef.current = c;
    sceneVersionRef.current++;
    scheduleRender();
  }, [
    showMask,
    foregroundMask,
    backgroundMask,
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
    const zoomPct = scale * 100;
    const zoomStr = zoomPct < 10 ? zoomPct.toFixed(1) : String(Math.round(zoomPct));
    let text = `Zoom: ${zoomStr}%`;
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

  let cropX = 0;
  let cropY = 0;
  let cropW = width;
  let cropH = height;
  if (geom) {
    if (dismissBf || cropToScan) {
      cropX = geom.measuredLeft;
      cropY = geom.measuredTop;
      cropW = geom.measuredWidth;
      cropH = geom.measuredHeight;
    } else {
      // Uncropped view fits the full union of the BF image and the real-scale Brillouin scan area
      const minX = Math.min(0, geom.measuredLeft);
      const minY = Math.min(0, geom.measuredTop);
      const maxX = Math.max(width, geom.measuredLeft + geom.measuredWidth);
      const maxY = Math.max(height, geom.measuredTop + geom.measuredHeight);
      cropX = minX;
      cropY = minY;
      cropW = maxX - minX;
      cropH = maxY - minY;
    }
  }

  const fitView = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || cropW <= 0 || cropH <= 0) return;
    if (!dismissBf && (width <= 0 || height <= 0)) return;
    const cw = wrap.clientWidth || 640;
    const ch = wrap.clientHeight || 520;

    const s = Math.min((cw - 16) / cropW, (ch - 16) / cropH);
    fitScaleRef.current = s;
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
      if (isModalOpen || focusedElementOwnsKey(e)) return;
      // Space / Enter on a focused button, checkbox or link must keep activating that control
      if ((e.code === 'Space' || e.key === 'Enter') && spaceActivatesTarget(e.target)) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceHeld(true);
      } else if (e.code === 'Backquote' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (!e.repeat && !peekRef.current) {
          peekRef.current = true;
          setPeeking(true);
          scheduleRender();
        }
      } else if (e.key === 'Escape') {
        if (draftPolygon.length > 0) {
          setDraftPolygon([]);
        }
        if (draftMarqueeRef.current || draftStrokeRef.current) {
          draftMarqueeRef.current = null;
          draftStrokeRef.current = null;
          scheduleRender();
        }
      } else if (e.key === 'Enter' && draftPolygon.length >= 3) {
        onCommitPolygon(draftPolygon, activeDrawRef.current.value, activeDrawRef.current.target);
        setDraftPolygon([]);
      }
    };
    const endPeek = () => {
      if (!peekRef.current) return;
      peekRef.current = false;
      setPeeking(false);
      scheduleRender();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
      if (e.code === 'Backquote') endPeek();
    };
    const onBlur = () => {
      setSpaceHeld(false);
      endPeek();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [isModalOpen, draftPolygon, onCommitPolygon, scheduleRender]);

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

  // Synchronous canvas render function: caches the static composited scene so Lasso/Brush/Marquee/Polygon/hover
  // only do 1 GPU drawImage + the tiny live overlay (< 0.5 ms/frame even on 200x200+ maps).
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
    const canRender = dismissBf
      ? Boolean(geom && paramMapCanvasRef.current)
      : Boolean(bfCanvasRef.current);
    if (!canRender) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#05080f';
      ctx.fillRect(0, 0, cw, ch);
      return;
    }

    const { scale, offsetX, offsetY } = viewRef.current;
    const cursorImg = cursorImgRef.current;
    const draftStroke = draftStrokeRef.current;
    const { value: activeDrawValue, target: activeDrawTarget, tool: activeDrawTool } =
      activeDrawRef.current;
    const mapOverlay = getColormapOverlayStyle(colormap);
    const peek = peekRef.current;
    const showMaskNow = showMask && !peek;
    const showRegionsNow = showRegions && !peek;

    const sceneKey =
      `${targetW}|${targetH}|${dpr}|${scale}|${offsetX}|${offsetY}|${sceneVersionRef.current}|` +
      `${overlayStyle}|${showMaskNow ? 1 : 0}|${showRegionsNow ? 1 : 0}|${showCentres ? 1 : 0}|${cropToScan ? 1 : 0}|` +
      `${dismissBf ? 1 : 0}|${roiNotFound ? 1 : 0}|${dismissedRoiWarning ? 1 : 0}|` +
      `${maskAlignedToScan ? 1 : 0}|${regionOpacity}|${mapOpacity}|${colormap}|` +
      `${activeParamMap ?? ''}|${width}x${height}|` +
      `${frame ? `${frame.left},${frame.top},${frame.right},${frame.bottom}` : ''}`;

    let sceneCanvas = sceneCacheRef.current.canvas;
    if (!sceneCanvas || sceneCanvas.width !== targetW || sceneCanvas.height !== targetH) {
      sceneCanvas = document.createElement('canvas');
      sceneCanvas.width = targetW;
      sceneCanvas.height = targetH;
      sceneCacheRef.current.canvas = sceneCanvas;
      sceneCacheRef.current.key = '';
    }

    if (sceneCacheRef.current.key !== sceneKey) {
      const sctx = sceneCanvas.getContext('2d')!;
      sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sctx.fillStyle = '#05080f';
      sctx.fillRect(0, 0, cw, ch);

      sctx.save();
      sctx.translate(offsetX, offsetY);
      sctx.scale(scale, scale);

      if (!dismissBf) {
        if (cropToScan && geom) {
          sctx.beginPath();
          sctx.rect(geom.measuredLeft, geom.measuredTop, geom.measuredWidth, geom.measuredHeight);
          sctx.clip();
        }

        if (bfCanvasRef.current) {
          sctx.imageSmoothingEnabled = scale < 2;
          sctx.drawImage(bfCanvasRef.current, 0, 0);
        }
      }

      // Blit cached parameter-map bitmap in a single GPU draw call (with optional alpha blending over BF)
      const paramCache = paramMapCanvasRef.current;
      const effectiveMapAlpha = dismissBf ? 1 : Math.max(0, Math.min(1, mapOpacity));
      if (paramCache && geom && effectiveMapAlpha > 0) {
        sctx.save();
        if (effectiveMapAlpha < 1) {
          sctx.globalAlpha = effectiveMapAlpha;
        }
        sctx.imageSmoothingEnabled = false;
        sctx.drawImage(
          paramCache.canvas,
          geom.interiorLeft,
          geom.interiorTop,
          paramCache.cols * geom.cellStep,
          paramCache.rows * geom.cellStep,
        );
        sctx.restore();
      }

      // Blit cached mask overlay bitmap
      if (showMaskNow && maskCanvasRef.current && regionOpacity > 0) {
        sctx.save();
        sctx.globalAlpha = regionOpacity;
        sctx.imageSmoothingEnabled = scale < 2;
        if (maskAlignedToScan && geom) {
          const mc = maskCanvasRef.current;
          sctx.drawImage(
            mc,
            1,
            1,
            Math.max(1, mc.width - 2),
            Math.max(1, mc.height - 2),
            geom.interiorLeft,
            geom.interiorTop,
            geom.interiorSize,
            geom.interiorSize,
          );
        } else {
          sctx.drawImage(maskCanvasRef.current, 0, 0);
        }
        sctx.restore();
      }

      // Region grid overlay (cached bitmap + GPU-tiled BG hatch + viewport-culled gridlines/NaN/centres + run-merged contours)
      const regionCache = regionCacheRef.current;
      if (geom && regions && showRegionsNow && regionCache) {
        const isColorMap = activeParamMap !== null || dismissBf;
        const op = Math.max(0, Math.min(1, regionOpacity));
        const screenCellPx = geom.cellStep * scale;

        // 1) Blit region fill tint in 1 drawImage call
        if (op > 0) {
          sctx.save();
          sctx.globalAlpha = op;
          sctx.imageSmoothingEnabled = false;
          sctx.drawImage(
            regionCache.canvas,
            geom.interiorLeft,
            geom.interiorTop,
            regionCache.cols * geom.cellStep,
            regionCache.rows * geom.cellStep,
          );
          sctx.restore();
        }

        // 1b) Subtle seamless diagonal hatch on Background cells via GPU-tiled CanvasPattern + source-in mask
        // (O(1) draw calls regardless of grid size — replaces 100k+ Path2D segments on 200x200 maps)
        if (op > 0 && screenCellPx >= 5 && regionCache.hasBgCells && regionCache.bgAlphaCanvas) {
          const [bgR, bgG, bgB] = regionCache.hatchRgb;
          const hatchAlpha = (regionCache.hatchAlpha * op).toFixed(3);
          const tilePx = Math.max(8, Math.round(9 * dpr));
          const patKey = `${bgR},${bgG},${bgB},${hatchAlpha},${tilePx}`;

          let scratch = bgHatchScratchRef.current;
          if (!scratch || scratch.width !== targetW || scratch.height !== targetH) {
            scratch = document.createElement('canvas');
            scratch.width = targetW;
            scratch.height = targetH;
            bgHatchScratchRef.current = scratch;
          }
          const hctx = scratch.getContext('2d')!;

          if (bgHatchPatternRef.current.key !== patKey) {
            const tile = document.createElement('canvas');
            tile.width = tilePx;
            tile.height = tilePx;
            const tctx = tile.getContext('2d')!;
            tctx.strokeStyle = `rgba(${bgR}, ${bgG}, ${bgB}, ${hatchAlpha})`;
            tctx.lineWidth = Math.max(1, dpr * 1.05);
            tctx.beginPath();
            tctx.moveTo(0, 0);
            tctx.lineTo(tilePx, tilePx);
            tctx.moveTo(0, -tilePx);
            tctx.lineTo(tilePx, 0);
            tctx.moveTo(-tilePx, 0);
            tctx.lineTo(0, tilePx);
            tctx.stroke();
            bgHatchPatternRef.current = { key: patKey, pattern: hctx.createPattern(tile, 'repeat') };
          }

          const pattern = bgHatchPatternRef.current.pattern;
          if (pattern) {
            hctx.setTransform(1, 0, 0, 1, 0, 0);
            hctx.globalCompositeOperation = 'source-over';
            hctx.clearRect(0, 0, targetW, targetH);
            hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            hctx.translate(offsetX, offsetY);
            hctx.scale(scale, scale);
            hctx.imageSmoothingEnabled = false;
            hctx.drawImage(
              regionCache.bgAlphaCanvas,
              geom.interiorLeft,
              geom.interiorTop,
              regionCache.cols * geom.cellStep,
              regionCache.rows * geom.cellStep,
            );
            hctx.setTransform(1, 0, 0, 1, 0, 0);
            hctx.globalCompositeOperation = 'source-in';
            hctx.fillStyle = pattern;
            hctx.fillRect(0, 0, targetW, targetH);
            hctx.globalCompositeOperation = 'source-over';

            sctx.save();
            sctx.setTransform(1, 0, 0, 1, 0, 0);
            sctx.drawImage(scratch, 0, 0);
            sctx.restore();
          }
        }

        const viewLeft = -offsetX / scale;
        const viewTop = -offsetY / scale;
        const viewRight = (cw - offsetX) / scale;
        const viewBottom = (ch - offsetY) / scale;

        // 2) Batched viewport-culled gridlines only when cells are >= 6 screen px wide
        if (screenCellPx >= 6 && op > 0) {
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
            sctx.beginPath();
            for (let i = i0; i <= i1; i++) {
              const x = geom.interiorLeft + i * geom.cellStep;
              sctx.moveTo(x, yStart);
              sctx.lineTo(x, yEnd);
            }
            for (let j = j0; j <= j1; j++) {
              const y = geom.interiorTop + j * geom.cellStep;
              sctx.moveTo(xStart, y);
              sctx.lineTo(xEnd, y);
            }
            sctx.strokeStyle = isColorMap
              ? mapOverlay.useGreenBlue
                ? `rgba(56, 189, 248, ${(0.22 + 0.35 * op).toFixed(3)})`
                : `rgba(255, 255, 255, ${(0.28 * op).toFixed(3)})`
              : `rgba(148, 163, 184, ${(0.18 + 0.35 * op).toFixed(3)})`;
            sctx.lineWidth = Math.max(0.5 / scale, 0.35);
            sctx.stroke();
          }
        }

        // 3) Viewport-culled NaN hatches (only when cells are >= 4 screen px wide and map has NaN/NoData)
        if (screenCellPx >= 4 && regionCache.hasNanCells) {
          const shiftMap = maps?.shift ?? null;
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
          if (i0 <= i1 && j0 <= j1) {
            const step = geom.cellStep;
            let hasVisibleNan = false;
            sctx.beginPath();
            for (let j = j0; j <= j1; j++) {
              const rowOff = j * geom.N;
              const y0 = geom.interiorTop + j * step;
              for (let i = i0; i <= i1; i++) {
                const idx = rowOff + i;
                if (
                  regions[idx] === RegionCode.NoData ||
                  (shiftMap && !Number.isFinite(shiftMap[idx]!))
                ) {
                  const x0 = geom.interiorLeft + i * step;
                  sctx.moveTo(x0, y0 + step);
                  sctx.lineTo(x0 + step, y0);
                  hasVisibleNan = true;
                }
              }
            }
            if (hasVisibleNan) {
              sctx.strokeStyle = 'rgba(226, 232, 240, 0.65)';
              sctx.lineWidth = Math.max(0.75 / scale, 0.45);
              sctx.stroke();
            }
          }
        }

        // 4) Viewport-culled cell centres (only when cells >= 5 screen px)
        if (showCentres && screenCellPx >= 5) {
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
          sctx.fillStyle = '#f8fafc';
          sctx.beginPath();
          for (let j = j0; j <= j1; j++) {
            const rowOff = j * geom.N;
            const cy = geom.interiorTop + (j + 0.5) * geom.cellStep;
            for (let i = i0; i <= i1; i++) {
              if (regions[rowOff + i] === RegionCode.NoData) continue;
              const cx = geom.interiorLeft + (i + 0.5) * geom.cellStep;
              sctx.moveTo(cx + rad, cy);
              sctx.arc(cx, cy, rad, 0, Math.PI * 2);
            }
          }
          sctx.fill();
        }

        // 5) Crisp haloed Background & Foreground outer contours (stay bright even at low fill opacity; hidden at 0%)
        // Clean style draws the Foreground as animated marching ants in the live layer instead.
        if (op > 0 && overlayStyle === 'classic') {
          const fgStrokeHex = isColorMap ? mapOverlay.fgHex : '#22c55e';
          const bgStrokeHex = isColorMap ? mapOverlay.bgHex : '#3b82f6';
          if (regionCache.bgContour) {
            sctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
            sctx.lineWidth = Math.max(3.6 / scale, 1.9);
            sctx.stroke(regionCache.bgContour);
            sctx.strokeStyle = bgStrokeHex;
            sctx.lineWidth = Math.max(1.9 / scale, 1.0);
            sctx.stroke(regionCache.bgContour);
          }
          if (regionCache.fgContour) {
            sctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
            sctx.lineWidth = Math.max(3.8 / scale, 2.0);
            sctx.stroke(regionCache.fgContour);
            sctx.strokeStyle = fgStrokeHex;
            sctx.lineWidth = Math.max(2.0 / scale, 1.0);
            sctx.stroke(regionCache.fgContour);
          }
        }
      }

      // Scan frame outline (solid yellow if detected; dashed amber if estimated without yellow ROI until dismissed)
      if (frame && !dismissBf && (roiNotFound ? !dismissedRoiWarning : !cropToScan)) {
        sctx.save();
        if (roiNotFound) {
          sctx.setLineDash([Math.max(6 / scale, 3), Math.max(4 / scale, 2)]);
          sctx.strokeStyle = 'rgba(245, 158, 11, 0.9)';
        } else {
          sctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
        }
        sctx.lineWidth = Math.max(1.5 / scale, 1);
        sctx.strokeRect(
          frame.left + 0.5,
          frame.top + 0.5,
          frame.right - frame.left,
          frame.bottom - frame.top,
        );
        sctx.restore();
      }

      // When a Brillouin map extends beyond the BF camera FOV, show a subtle dashed outline of the BF image footprint
      // (hidden once the "Scan ROI not found" warning is dismissed)
      if (
        !dismissBf &&
        !(roiNotFound && dismissedRoiWarning) &&
        activeParamMap !== null &&
        frame &&
        width > 0 &&
        height > 0 &&
        isFrameOutsideImage(frame, width, height)
      ) {
        sctx.save();
        sctx.setLineDash([Math.max(5 / scale, 2), Math.max(4 / scale, 2)]);
        sctx.strokeStyle = 'rgba(248, 250, 252, 0.72)';
        sctx.lineWidth = Math.max(1.4 / scale, 1);
        sctx.strokeRect(0.5, 0.5, width - 1, height - 1);
        sctx.restore();
      }

      sctx.restore();
      sceneCacheRef.current.key = sceneKey;
    }

    // 1:1 GPU blit of cached static viewport scene, then draw ONLY the live interactive tool preview on top
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(sceneCanvas, 0, 0);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    // Marching-ants Foreground outline (clean style): dark solid halo + bright dashes on top, so the
    // edge reads on any colormap while the cells inside keep their true colours.
    const antsPath = regionCacheRef.current?.fgContour ?? null;
    if (overlayStyle === 'clean' && showRegionsNow && antsPath && regionOpacity > 0) {
      const isColorMap = activeParamMap !== null || dismissBf;
      const dash = 6;
      const gap = 5;
      const phase = antsAnimatedRef.current ? ((performance.now() / 1000) * 14) % (dash + gap) : 0;
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.lineWidth = 3.6 / scale;
      ctx.stroke(antsPath);
      ctx.setLineDash([dash / scale, gap / scale]);
      ctx.lineDashOffset = -phase / scale;
      ctx.strokeStyle = isColorMap ? mapOverlay.fgHex : '#4ade80';
      ctx.lineWidth = 2 / scale;
      ctx.stroke(antsPath);
      ctx.restore();
    }

    // Live stroke / lasso draft preview
    if (draftStroke && draftStroke.length > 0) {
      const isColorMap = activeParamMap !== null || dismissBf;
      const [fgR, fgG, fgB] = mapOverlay.fgRgb;
      const [bgR, bgG, bgB] = mapOverlay.bgRgb;
      const strokeColor =
        activeDrawValue === 0
          ? isColorMap
            ? 'rgba(255, 255, 255, 0.9)'
            : 'rgba(239, 68, 68, 0.85)'
          : activeDrawTarget === 'exclude'
            ? EXCLUDE_HEX
            : activeDrawTarget === 'background'
              ? isColorMap
                ? `rgba(${bgR}, ${bgG}, ${bgB}, 0.95)`
                : 'rgba(59, 130, 246, 0.85)'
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
            : activeDrawTarget === 'exclude'
              ? EXCLUDE_HEX
              : activeDrawTarget === 'background'
                ? isColorMap
                  ? `rgba(${bgR}, ${bgG}, ${bgB}, 0.26)`
                  : 'rgba(59, 130, 246, 0.25)'
                : isColorMap
                  ? `rgba(${fgR}, ${fgG}, ${fgB}, 0.28)`
                  : 'rgba(34, 197, 94, 0.25)';
        ctx.fill();
      }
      ctx.stroke();
    }

    // Live marquee rectangle draft preview
    const draftMarquee = draftMarqueeRef.current;
    if (draftMarquee) {
      const isColorMap = activeParamMap !== null || dismissBf;
      const [fgR, fgG, fgB] = mapOverlay.fgRgb;
      const [bgR, bgG, bgB] = mapOverlay.bgRgb;
      const rx = Math.min(draftMarquee.start.x, draftMarquee.end.x);
      const ry = Math.min(draftMarquee.start.y, draftMarquee.end.y);
      const rw = Math.abs(draftMarquee.end.x - draftMarquee.start.x);
      const rh = Math.abs(draftMarquee.end.y - draftMarquee.start.y);

      ctx.fillStyle =
        activeDrawValue === 0
          ? 'rgba(255, 255, 255, 0.20)'
          : activeDrawTarget === 'exclude'
            ? EXCLUDE_HEX
            : activeDrawTarget === 'background'
              ? isColorMap
                ? `rgba(${bgR}, ${bgG}, ${bgB}, 0.24)`
                : 'rgba(59, 130, 246, 0.24)'
              : isColorMap
                ? `rgba(${fgR}, ${fgG}, ${fgB}, 0.26)`
                : 'rgba(34, 197, 94, 0.24)';
      ctx.fillRect(rx, ry, rw, rh);

      ctx.save();
      ctx.setLineDash([Math.max(5 / scale, 2), Math.max(3 / scale, 1.5)]);
      ctx.strokeStyle =
        activeDrawValue === 0
          ? isColorMap
            ? '#ffffff'
            : '#ef4444'
          : activeDrawTarget === 'exclude'
            ? EXCLUDE_HEX
            : activeDrawTarget === 'background'
              ? isColorMap
                ? mapOverlay.bgHex
                : '#3b82f6'
              : isColorMap
                ? mapOverlay.fgHex
                : '#22c55e';
      ctx.lineWidth = Math.max(1.8 / scale, 1);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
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
          : activeDrawTarget === 'exclude'
            ? EXCLUDE_HEX
            : activeDrawTarget === 'background'
              ? isColorMap
                ? mapOverlay.bgHex
                : '#3b82f6'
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
            : activeDrawTarget === 'exclude'
              ? EXCLUDE_HEX
              : activeDrawTarget === 'background'
                ? 'rgba(59, 130, 246, 0.18)'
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
          : maskTarget === 'exclude'
            ? '#fbbf24'
            : maskTarget === 'background'
              ? isColorMap
                ? mapOverlay.bgHex
                : '#60a5fa'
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
    maps,
    regions,
    width,
    height,
    maskAlignedToScan,
    roiNotFound,
    dismissedRoiWarning,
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
    mapOpacity,
    overlayStyle,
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
      const minScale = Math.min(0.1, Math.max(1e-4, fitScaleRef.current * 0.2));
      const nextScale = Math.max(minScale, Math.min(40, curScale * factor));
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
    const isPan = e.button === 1 || spaceHeld;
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
    const target: PaintTarget = maskTarget;
    activeDrawRef.current = { value, target, tool };

    if (tool === 'bucket') {
      onBucketFill(pt, value, target);
      return;
    }

    if (tool === 'brush' || tool === 'eraser' || tool === 'lasso') {
      e.currentTarget.setPointerCapture(e.pointerId);
      draftStrokeRef.current = [pt];
      scheduleRender();
    } else if (tool === 'marquee') {
      e.currentTarget.setPointerCapture(e.pointerId);
      draftMarqueeRef.current = { start: pt, end: pt };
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

    const marquee = draftMarqueeRef.current;
    if (marquee) {
      marquee.end = pt;
      scheduleRender();
      return;
    }

    const stroke = draftStrokeRef.current;
    if (stroke) {
      const last = stroke[stroke.length - 1];
      const minStep = Math.max(0.35, 1.5 / Math.max(0.05, viewRef.current.scale));
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= minStep) {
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

    const marquee = draftMarqueeRef.current;
    if (marquee) {
      draftMarqueeRef.current = null;
      const { value, target } = activeDrawRef.current;
      const x0 = Math.min(marquee.start.x, marquee.end.x);
      const x1 = Math.max(marquee.start.x, marquee.end.x);
      const y0 = Math.min(marquee.start.y, marquee.end.y);
      const y1 = Math.max(marquee.start.y, marquee.end.y);
      if (x1 - x0 >= 0.5 && y1 - y0 >= 0.5) {
        onCommitPolygon(
          [
            { x: x0, y: y0 },
            { x: x1, y: y0 },
            { x: x1, y: y1 },
            { x: x0, y: y1 },
          ],
          value,
          target,
        );
      }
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
    draftMarqueeRef.current = null;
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
    isPanning || spaceHeld
      ? 'grab'
      : tool === 'bucket'
        ? maskTarget === 'exclude'
          ? BUCKET_CURSOR_EX
          : maskTarget === 'background'
            ? BUCKET_CURSOR_BG
            : BUCKET_CURSOR_FG
        : tool === 'polygon' || tool === 'lasso' || tool === 'marquee'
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
        <label
          className="check-row"
          title="Previous overlay style: tinted Foreground and hatched Background. Hold ` to hide all overlays."
        >
          <input
            type="checkbox"
            checked={overlayStyle === 'classic'}
            disabled={!showRegions}
            onChange={() => onChangeOverlayStyle(overlayStyle === 'classic' ? 'clean' : 'classic')}
          />
          Classic style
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
          {peeking && <div className="viewer-peek-badge">Overlays hidden</div>}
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
          {hasSliceContent &&
            (activeParamMap || (!dismissBf && roiNotFound && !dismissedRoiWarning)) && (
              <div className="viewer-top-right-stack">
                {activeParamMap && (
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
                        {onChangeMapOpacity && (
                          <div
                            className="viewer-map-alpha"
                            title="Map opacity over brightfield image (drag, scroll wheel, or double-click to reset to 100%)"
                            onPointerDown={(e) => e.stopPropagation()}
                            onWheel={(e) => {
                              e.stopPropagation();
                              const step = e.deltaY < 0 ? 0.05 : -0.05;
                              const next = Math.max(0, Math.min(1, Math.round((mapOpacity + step) * 20) / 20));
                              onChangeMapOpacity(next);
                            }}
                            onDoubleClick={() => onChangeMapOpacity(1)}
                          >
                            <span className="viewer-map-alpha-sep" aria-hidden="true" />
                            <input
                              type="range"
                              aria-label="Map opacity"
                              className="viewer-map-alpha-slider"
                              min={0}
                              max={100}
                              value={Math.round(mapOpacity * 100)}
                              onChange={(e) => onChangeMapOpacity(Number(e.target.value) / 100)}
                            />
                            <span className="viewer-map-alpha-val mono">
                              {Math.round(mapOpacity * 100)}%
                            </span>
                          </div>
                        )}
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
                {!dismissBf && roiNotFound && !dismissedRoiWarning && (
                  <div
                    className="viewer-roi-warning"
                    role="status"
                    title={
                      scalePxPerMm !== null && scalePxPerMm > 0
                        ? `No yellow scan ROI found in brightfield image — scaled from physical map size and ${scalePxPerMm.toFixed(1)} px/mm calibration. Adjust in Image Setup if needed.`
                        : 'No yellow scan ROI found in brightfield image — estimated from fit centre. Set px/mm or frame edges in Image Setup.'
                    }
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M8 2.2 14.2 13.2H1.8L8 2.2Z" />
                      <path d="M8 6.4v3.2" />
                      <circle cx="8" cy="11.5" r="0.6" fill="currentColor" stroke="none" />
                    </svg>
                    <span>Scan ROI not found</span>
                    <button
                      type="button"
                      className="viewer-roi-warning-close"
                      aria-label="Dismiss Scan ROI warning"
                      title="Dismiss warning"
                      onClick={() => setDismissedRoiWarning(true)}
                    >
                      ×
                    </button>
                  </div>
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
            : 'Keys: ↑/↓ slice | L/P/S/G/B/E tools | [/] radius | M/R overlays | hold ` peek'}
        </span>
      </div>
    </div>
  );
};
