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
  onChangeRegionOpacity: (v: number) => void;
  onCloseParamMap: () => void;
  onViewerContextMenu: (e: React.MouseEvent, cell: { i: number; j: number } | null) => void;
  onRequestOpenFolder: () => void;
  onDropFiles: (items: InputFileItem[]) => void;
  onToggleCropToScan: () => void;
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
  onChangeRegionOpacity,
  onCloseParamMap,
  onViewerContextMenu,
  onRequestOpenFolder,
  onDropFiles,
  onToggleCropToScan,
  onToggleShowMask,
  onToggleShowRegions,
  onToggleShowCentres,
  onCommitStroke,
  onCommitPolygon,
  onCommitLasso,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // View transform: screenX = offsetX + imgX * scale
  const [scale, setScale] = useState(1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const viewRef = useRef({ scale: 1, offsetX: 0, offsetY: 0 });
  viewRef.current = { scale, offsetX, offsetY };
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [cursorImg, setCursorImg] = useState<Point | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const [viewportTick, setViewportTick] = useState(0);

  // Re-render canvas cleanly whenever the viewer container is resized
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setViewportTick((t) => t + 1);
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  // Active drawing state
  const [panStart, setPanStart] = useState<{ sx: number; sy: number; ox: number; oy: number } | null>(
    null,
  );
  const [draftStroke, setDraftStroke] = useState<Point[] | null>(null);
  const [draftPolygon, setDraftPolygon] = useState<Point[]>([]);
  const [activeDrawValue, setActiveDrawValue] = useState<0 | 1>(1);
  const [activeDrawTarget, setActiveDrawTarget] = useState<MaskTarget>('foreground');

  // Offscreen BF image cache
  useEffect(() => {
    if (!bfRgba || width <= 0 || height <= 0) {
      bfCanvasRef.current = null;
      return;
    }
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d')!;
    const imgData = new ImageData(new Uint8ClampedArray(bfRgba), width, height);
    ctx.putImageData(imgData, 0, 0);
    bfCanvasRef.current = c;
  }, [bfRgba, width, height]);

  // Offscreen mask overlay cache (colormap-aware high-contrast FG/Excluded colors)
  useEffect(() => {
    if ((!foregroundMask && !excludeMask) || width <= 0 || height <= 0) {
      maskCanvasRef.current = null;
      return;
    }
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d')!;
    const imgData = ctx.createImageData(width, height);
    const d = imgData.data;
    const total = width * height;
    const isColorMap = activeParamMap !== null;
    const overlay = getColormapOverlayStyle(colormap);
    const [fgR, fgG, fgB] = isColorMap ? overlay.fgRgb : [34, 197, 94];

    for (let i = 0; i < total; i++) {
      const p = i * 4;
      if (excludeMask && excludeMask[i] === 1) {
        if (isColorMap && colormap !== 'gray') {
          d[p] = 15;
          d[p + 1] = 23;
          d[p + 2] = 42;
          d[p + 3] = 175;
        } else {
          d[p] = 245;
          d[p + 1] = 158;
          d[p + 2] = 11;
          d[p + 3] = 135;
        }
      } else if (foregroundMask && foregroundMask[i] === 1) {
        d[p] = fgR;
        d[p + 1] = fgG;
        d[p + 2] = fgB;
        d[p + 3] = 115;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    maskCanvasRef.current = c;
  }, [foregroundMask, excludeMask, width, height, activeParamMap, colormap]);

  const cropX = cropToScan && geom ? geom.cropRect.x : 0;
  const cropY = cropToScan && geom ? geom.cropRect.y : 0;
  const cropW = cropToScan && geom ? geom.cropRect.width : width;
  const cropH = cropToScan && geom ? geom.cropRect.height : height;

  const fitView = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap || width <= 0 || height <= 0 || cropW <= 0 || cropH <= 0) return;
    const cw = wrap.clientWidth || 640;
    const ch = wrap.clientHeight || 520;

    const s = Math.min((cw - 16) / cropW, (ch - 16) / cropH);
    setScale(s);
    setOffsetX((cw - cropW * s) / 2 - cropX * s);
    setOffsetY((ch - cropH * s) / 2 - cropY * s);
  }, [width, height, cropX, cropY, cropW, cropH]);

  // Auto-fit only when image dimensions, crop toggle, or crop rectangle values actually change
  useEffect(() => {
    fitView();
  }, [fitView]);

  // Keyboard shortcuts: Space for pan, Enter/Esc for polygon
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceHeld(true);
      } else if (e.key === 'Escape' && draftPolygon.length > 0) {
        setDraftPolygon([]);
      } else if (e.key === 'Enter' && draftPolygon.length >= 3) {
        onCommitPolygon(draftPolygon, activeDrawValue, activeDrawTarget);
        setDraftPolygon([]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [draftPolygon, activeDrawValue, activeDrawTarget, onCommitPolygon]);

  const screenToImage = (clientX: number, clientY: number): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - offsetX) / scale,
      y: (clientY - rect.top - offsetY) / scale,
    };
  };

  // Main canvas render
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const dpr = window.devicePixelRatio || 1;
    const cw = wrap.clientWidth || 640;
    const ch = wrap.clientHeight || 520;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }

    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, cw, ch);

    if (!bfCanvasRef.current) return;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    if (cropToScan && geom) {
      ctx.beginPath();
      ctx.rect(geom.cropRect.x, geom.cropRect.y, geom.cropRect.width, geom.cropRect.height);
      ctx.clip();
    }

    ctx.imageSmoothingEnabled = scale < 2;
    ctx.drawImage(bfCanvasRef.current, 0, 0);

    // If a parameter map is maximized into the main viewer, draw it over the scan grid
    if (activeParamMap && activeParamData && geom) {
      let minVal = activeParamRange ? activeParamRange.min : Number.POSITIVE_INFINITY;
      let maxVal = activeParamRange ? activeParamRange.max : Number.NEGATIVE_INFINITY;
      if (!activeParamRange) {
        for (let j = 0; j < geom.ny; j++) {
          for (let i = 0; i < geom.nx; i++) {
            const v = activeParamData[j * geom.N + i]!;
            if (Number.isFinite(v)) {
              if (v < minVal) minVal = v;
              if (v > maxVal) maxVal = v;
            }
          }
        }
      }
      const hasRange = Number.isFinite(minVal) && Number.isFinite(maxVal);
      const span = hasRange && maxVal > minVal ? maxVal - minVal : 1;

      for (let j = 0; j < geom.N; j++) {
        for (let i = 0; i < geom.N; i++) {
          const idx = j * geom.N + i;
          const x0 = geom.interiorLeft + i * geom.cellStep;
          const y0 = geom.interiorTop + j * geom.cellStep;
          const v = activeParamData[idx]!;
          const outOfData = i >= geom.nx || j >= geom.ny;

          if (outOfData || !Number.isFinite(v)) {
            ctx.fillStyle = '#1e293b';
            ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
          } else {
            const t = hasRange ? (v - minVal) / span : 0.5;
            const [r, g, b] = sampleColormap(colormap, t);
            ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
            ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
          }
        }
      }
    }

    if (showMask && maskCanvasRef.current && regionOpacity > 0) {
      ctx.save();
      ctx.globalAlpha = regionOpacity;
      ctx.drawImage(maskCanvasRef.current, 0, 0);
      ctx.restore();
    }

    // Region grid overlay
    const mapOverlay = getColormapOverlayStyle(colormap);
    if (geom && regions && showRegions) {
      const isColorMap = activeParamMap !== null;
      const op = Math.max(0, Math.min(1, regionOpacity));
      const [fgR, fgG, fgB] = mapOverlay.fgRgb;

      for (let j = 0; j < geom.N; j++) {
        for (let i = 0; i < geom.N; i++) {
          const idx = j * geom.N + i;
          const code = regions[idx];
          const x0 = geom.interiorLeft + i * geom.cellStep;
          const y0 = geom.interiorTop + j * geom.cellStep;
          const isNan = maps ? !Number.isFinite(maps.shift[idx]!) : false;

          if (isColorMap) {
            if (code === RegionCode.Foreground) {
              ctx.fillStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${(0.28 * op).toFixed(3)})`;
              ctx.strokeStyle = `rgba(${fgR}, ${fgG}, ${fgB}, ${(0.3 + 0.7 * op).toFixed(3)})`;
            } else if (code === RegionCode.Background) {
              ctx.fillStyle = mapOverlay.useGreenBlue
                ? `rgba(56, 189, 248, ${(0.18 * op).toFixed(3)})`
                : 'rgba(0, 0, 0, 0)';
              ctx.strokeStyle = mapOverlay.useGreenBlue
                ? `rgba(56, 189, 248, ${(0.25 + 0.55 * op).toFixed(3)})`
                : `rgba(255, 255, 255, ${(0.45 * op).toFixed(3)})`;
            } else if (code === RegionCode.Excluded) {
              ctx.fillStyle =
                colormap === 'gray'
                  ? `rgba(245, 158, 11, ${(0.55 * op).toFixed(3)})`
                  : `rgba(15, 23, 42, ${(0.82 * op).toFixed(3)})`;
              ctx.strokeStyle =
                colormap === 'gray'
                  ? `rgba(251, 191, 36, ${(0.2 + 0.7 * op).toFixed(3)})`
                  : `rgba(248, 250, 252, ${(0.25 + 0.65 * op).toFixed(3)})`;
            } else {
              ctx.fillStyle = `rgba(15, 23, 42, ${(0.8 * op).toFixed(3)})`;
              ctx.strokeStyle = `rgba(148, 163, 184, ${(0.55 * op).toFixed(3)})`;
            }
          } else {
            if (code === RegionCode.Foreground) {
              ctx.fillStyle = `rgba(34, 197, 94, ${(0.42 * op).toFixed(3)})`;
              ctx.strokeStyle = `rgba(74, 222, 128, ${(0.2 + 0.7 * op).toFixed(3)})`;
            } else if (code === RegionCode.Background) {
              ctx.fillStyle = `rgba(59, 130, 246, ${(0.30 * op).toFixed(3)})`;
              ctx.strokeStyle = `rgba(96, 165, 250, ${(0.15 + 0.55 * op).toFixed(3)})`;
            } else if (code === RegionCode.Excluded) {
              ctx.fillStyle = `rgba(245, 158, 11, ${(0.55 * op).toFixed(3)})`;
              ctx.strokeStyle = `rgba(251, 191, 36, ${(0.2 + 0.7 * op).toFixed(3)})`;
            } else {
              ctx.fillStyle = `rgba(100, 116, 139, ${(0.50 * op).toFixed(3)})`;
              ctx.strokeStyle = `rgba(148, 163, 184, ${(0.55 * op).toFixed(3)})`;
            }
          }

          ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
          ctx.lineWidth = Math.max(0.5 / scale, 0.4);
          ctx.strokeRect(x0, y0, geom.cellStep, geom.cellStep);

          // High-contrast diagonal hatch on Excluded cells over colormaps
          if (isColorMap && colormap !== 'gray' && code === RegionCode.Excluded) {
            ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
            ctx.lineWidth = Math.max(1 / scale, 0.6);
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x0 + geom.cellStep, y0 + geom.cellStep);
            ctx.stroke();
          }

          // Hatch NaN / NoData cells
          if (code === RegionCode.NoData || isNan) {
            ctx.strokeStyle = 'rgba(226, 232, 240, 0.65)';
            ctx.lineWidth = Math.max(0.75 / scale, 0.5);
            ctx.beginPath();
            ctx.moveTo(x0, y0 + geom.cellStep);
            ctx.lineTo(x0 + geom.cellStep, y0);
            ctx.stroke();
          }

          if (showCentres && code !== RegionCode.NoData) {
            ctx.fillStyle = '#f8fafc';
            ctx.beginPath();
            ctx.arc(
              x0 + geom.cellStep / 2,
              y0 + geom.cellStep / 2,
              Math.max(1.4 / scale, 0.8),
              0,
              Math.PI * 2,
            );
            ctx.fill();
          }
        }
      }

      // Draw crisp haloed Foreground outer contour over colormaps so boundary pops everywhere
      if (isColorMap) {
        const traceFgEdges = () => {
          ctx.beginPath();
          for (let j = 0; j < geom.N; j++) {
            for (let i = 0; i < geom.N; i++) {
              if (regions[j * geom.N + i] !== RegionCode.Foreground) continue;
              const x0 = geom.interiorLeft + i * geom.cellStep;
              const y0 = geom.interiorTop + j * geom.cellStep;
              if (i === 0 || regions[j * geom.N + (i - 1)] !== RegionCode.Foreground) {
                ctx.moveTo(x0, y0);
                ctx.lineTo(x0, y0 + geom.cellStep);
              }
              if (i === geom.N - 1 || regions[j * geom.N + (i + 1)] !== RegionCode.Foreground) {
                ctx.moveTo(x0 + geom.cellStep, y0);
                ctx.lineTo(x0 + geom.cellStep, y0 + geom.cellStep);
              }
              if (j === 0 || regions[(j - 1) * geom.N + i] !== RegionCode.Foreground) {
                ctx.moveTo(x0, y0);
                ctx.lineTo(x0 + geom.cellStep, y0);
              }
              if (j === geom.N - 1 || regions[(j + 1) * geom.N + i] !== RegionCode.Foreground) {
                ctx.moveTo(x0, y0 + geom.cellStep);
                ctx.lineTo(x0 + geom.cellStep, y0 + geom.cellStep);
              }
            }
          }
          ctx.stroke();
        };
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
        ctx.lineWidth = Math.max(3.8 / scale, 2.4);
        traceFgEdges();
        ctx.strokeStyle = mapOverlay.fgHex;
        ctx.lineWidth = Math.max(2.0 / scale, 1.2);
        traceFgEdges();
      }
    }

    // Yellow frame outline (when not cropping inside it)
    if (frame && !cropToScan) {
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
      const isColorMap = activeParamMap !== null;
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
      ctx.lineWidth = tool === 'lasso' ? Math.max(2 / scale, 1) : brushRadius * 2;
      ctx.beginPath();
      ctx.moveTo(draftStroke[0]!.x, draftStroke[0]!.y);
      for (let i = 1; i < draftStroke.length; i++) {
        ctx.lineTo(draftStroke[i]!.x, draftStroke[i]!.y);
      }
      if (tool === 'lasso') {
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
      const isColorMap = activeParamMap !== null;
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
      if (cursorImg) ctx.lineTo(cursorImg.x, cursorImg.y);
      ctx.stroke();

      ctx.fillStyle = polyColor;
      for (const p of draftPolygon) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(3 / scale, 1.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Brush cursor circle (haloed on colormaps for high visibility)
    if (cursorImg && (tool === 'brush' || tool === 'eraser') && !spaceHeld && !panStart) {
      const isColorMap = activeParamMap !== null;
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
    bfRgba,
    width,
    height,
    scale,
    offsetX,
    offsetY,
    frame,
    geom,
    regions,
    maps,
    foregroundMask,
    excludeMask,
    cropToScan,
    showMask,
    showRegions,
    showCentres,
    draftStroke,
    draftPolygon,
    activeDrawValue,
    activeDrawTarget,
    cursorImg,
    tool,
    maskTarget,
    eraseMode,
    brushRadius,
    spaceHeld,
    panStart,
    viewerHeight,
    viewportTick,
    activeParamMap,
    activeParamData,
    activeParamRange,
    colormap,
    regionOpacity,
  ]);

  // Native non-passive wheel listener so e.preventDefault() stops page scrolling while zooming
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (!bfCanvasRef.current) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const { scale: curScale, offsetX: curOx, offsetY: curOy } = viewRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextScale = Math.max(0.1, Math.min(40, curScale * factor));
      const ratio = nextScale / curScale;
      setOffsetX(sx - (sx - curOx) * ratio);
      setOffsetY(sy - (sy - curOy) * ratio);
      setScale(nextScale);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!bfCanvasRef.current) return;
    const isPan = e.button === 1 || spaceHeld || tool === 'pan';
    if (isPan) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setPanStart({ sx: e.clientX, sy: e.clientY, ox: offsetX, oy: offsetY });
      return;
    }

    if (e.button !== 0) return;

    const pt = screenToImage(e.clientX, e.clientY);
    const value: 0 | 1 = tool === 'eraser' || eraseMode || e.altKey ? 0 : 1;
    const target: MaskTarget = maskTarget;
    setActiveDrawValue(value);
    setActiveDrawTarget(target);

    if (tool === 'brush' || tool === 'eraser' || tool === 'lasso') {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDraftStroke([pt]);
    } else if (tool === 'polygon') {
      setDraftPolygon((prev) => [...prev, pt]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = screenToImage(e.clientX, e.clientY);
    setCursorImg(pt);

    if (panStart) {
      setOffsetX(panStart.ox + (e.clientX - panStart.sx));
      setOffsetY(panStart.oy + (e.clientY - panStart.sy));
      return;
    }

    if (draftStroke) {
      setDraftStroke((prev) => (prev ? [...prev, pt] : [pt]));
    }
  };

  const handlePointerUp = () => {
    if (panStart) {
      setPanStart(null);
      return;
    }

    if (draftStroke) {
      if (tool === 'lasso') {
        if (draftStroke.length >= 3) {
          onCommitLasso(draftStroke, activeDrawValue, activeDrawTarget);
        }
      } else {
        onCommitStroke(draftStroke, brushRadius, activeDrawValue, activeDrawTarget);
      }
      setDraftStroke(null);
    }
  };

  const handleDoubleClick = () => {
    if (tool === 'polygon' && draftPolygon.length >= 3) {
      onCommitPolygon(draftPolygon, activeDrawValue, activeDrawTarget);
      setDraftPolygon([]);
    }
  };

  const cursorStyle =
    panStart || spaceHeld || tool === 'pan'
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
    if (isBusy) return;
    const dropped = await extractDroppedFiles(e.dataTransfer);
    if (dropped.length > 0) {
      onDropFiles(dropped);
    }
  };

  // Live hovered Brillouin cell readout
  let hoverReadout = '';
  if (cursorImg && bfRgba && geom && maps) {
    const ci = Math.floor((cursorImg.x - geom.interiorLeft) / geom.cellStep);
    const cj = Math.floor((cursorImg.y - geom.interiorTop) / geom.cellStep);
    if (ci >= 0 && ci < geom.nx && cj >= 0 && cj < geom.ny) {
      const idx = cj * geom.N + ci;
      const sh = maps.shift[idx]!;
      const fw = maps.fwhm[idx]!;
      const am = maps.amplitude[idx]!;
      const regName = regions ? regionCodeToName((regions[idx] ?? 3) as RegionCodeValue) : '';
      const fmtV = (v: number, d: number) => (Number.isFinite(v) ? v.toFixed(d) : 'NaN');
      hoverReadout = ` | Cell (${ci},${cj}) Shift:${fmtV(sh, 3)} FWHM:${fmtV(fw, 3)} Ampl:${fmtV(am, 0)}${regName ? ` [${regName}]` : ''}`;
    }
  }

  return (
    <div className="panel">
      <div className="viewer-toolbar">
        <button type="button" className="small" onClick={fitView} disabled={!bfRgba}>
          <IconFit size={13} /> Fit
        </button>
        <label className="check-row">
          <input type="checkbox" checked={cropToScan} onChange={onToggleCropToScan} />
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
            style={{ cursor: bfRgba ? cursorStyle : 'default' }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (!bfRgba) return;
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
            onPointerLeave={() => setCursorImg(null)}
            onDoubleClick={handleDoubleClick}
          />
          {bfRgba && activeParamMap && (
            <div className="viewer-map-banner">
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
            </div>
          )}
          {!bfRgba && !isDragOver && (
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
          {isDragOver && (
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
        <span>
          Zoom: {Math.round(scale * 100)}%
          {cursorImg && bfRgba
            ? ` | px: (${Math.floor(cursorImg.x)}, ${Math.floor(cursorImg.y)})`
            : ''}
          {hoverReadout}
        </span>
        <span>
          {draftPolygon.length > 0
            ? `Polygon: ${draftPolygon.length} pts (Double-click / Enter to close, Esc to cancel)`
            : 'Keys: ↑/↓ slice | B/L/P/E/H tools | [/] radius | M/R overlays'}
        </span>
      </div>
    </div>
  );
};
