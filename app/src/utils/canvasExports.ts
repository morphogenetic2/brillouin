import { sampleColormap } from '../core/colormaps';
import { buildInpaintedRgba } from '../core/geometry';
import {
  encodeBmp24,
  encodeTiff24,
  type SpectrumExportFormat,
} from '../core/imageEncoders';
import { RegionCode, type ColormapName, type GridGeometry } from '../core/types';

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadTextFile(text: string, filename: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  triggerBlobDownload(blob, filename);
}

function canvasToPngDownload(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode PNG'));
        return;
      }
      triggerBlobDownload(blob, filename);
      resolve();
    }, 'image/png');
  });
}

export function sanitizeFilename(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]+/g, '_');
}

/**
 * Exports pure binary mask PNG at full resolution (mask_<id>.png):
 * Foreground = 255 (white), all non-foreground pixels = 0 (black / background).
 */
export async function exportMaskPng(
  foregroundMask: Uint8Array,
  width: number,
  height: number,
  sliceId: string,
): Promise<void> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.createImageData(width, height);
  const d = imgData.data;
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const v = foregroundMask[i] === 1 ? 255 : 0;
    const p = i * 4;
    d[p] = v;
    d[p + 1] = v;
    d[p + 2] = v;
    d[p + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  await canvasToPngDownload(canvas, `mask_${sanitizeFilename(sliceId)}.png`);
}

/**
 * Exports classified region map PNG (foreground / background / no-data).
 * When only Foreground is selected (no explicit Background), non-foreground data cells
 * are exported as Background so exported region masks are complete FG-vs-BG maps.
 */
export async function exportRegionMapPng(
  regions: Uint8Array,
  geom: GridGeometry,
  sliceId: string,
): Promise<void> {
  const cellPx = Math.max(8, Math.min(24, Math.round(540 / Math.max(1, geom.N))));
  const size = geom.N * cellPx;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  let hasFg = false;
  let hasBg = false;
  for (let k = 0; k < regions.length; k++) {
    if (regions[k] === RegionCode.Foreground) hasFg = true;
    else if (regions[k] === RegionCode.Background) hasBg = true;
  }
  const treatUnselectedAsBg = hasFg && !hasBg;

  for (let j = 0; j < geom.N; j++) {
    for (let i = 0; i < geom.N; i++) {
      const code = regions[j * geom.N + i];
      if (code === RegionCode.Foreground) ctx.fillStyle = '#22c55e';
      else if (code === RegionCode.Background || (treatUnselectedAsBg && code === RegionCode.Unselected)) {
        ctx.fillStyle = '#3b82f6';
      } else if (code === RegionCode.Unselected) ctx.fillStyle = '#1e293b';
      else ctx.fillStyle = '#334155';
      ctx.fillRect(i * cellPx, j * cellPx, cellPx, cellPx);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(i * cellPx + 0.5, j * cellPx + 0.5, cellPx - 1, cellPx - 1);
    }
  }
  await canvasToPngDownload(canvas, `regions_${sanitizeFilename(sliceId)}.png`);
}

/**
 * Exports inpainted BF image cropped to the scan crop rectangle (<id>_cropped.png).
 */
export async function exportCroppedBfPng(
  bfRgba: Uint8ClampedArray,
  width: number,
  height: number,
  geom: GridGeometry,
  sliceId: string,
): Promise<void> {
  const inpainted = buildInpaintedRgba(bfRgba, width, height);
  const { x, y, width: cw, height: ch } = geom.cropRect;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.createImageData(cw, ch);
  for (let row = 0; row < ch; row++) {
    const srcStart = ((y + row) * width + x) * 4;
    const dstStart = row * cw * 4;
    imgData.data.set(inpainted.subarray(srcStart, srcStart + cw * 4), dstStart);
  }
  ctx.putImageData(imgData, 0, 0);
  await canvasToPngDownload(canvas, `${sanitizeFilename(sliceId)}_cropped.png`);
}

/**
 * Exports Overlay PNG: BF image with grid, mask, and regions as seen in the viewer.
 * Handles scans that extend beyond the BF camera FOV by exporting the full physical
 * scan/BF union (scaled cleanly to at most 2048 px on the longest side).
 */
export async function exportOverlayPng(
  bfRgba: Uint8ClampedArray,
  width: number,
  height: number,
  geom: GridGeometry | null,
  regions: Uint8Array | null,
  foregroundMask: Uint8Array | null,
  backgroundMask: Uint8Array | null,
  options: {
    cropToScan: boolean;
    dismissBf?: boolean;
    maskWidth?: number;
    maskHeight?: number;
    maskAlignedToScan?: boolean;
    paramData?: Float64Array | null;
    paramRange?: { min: number; max: number } | null;
    colormap?: ColormapName;
    mapOpacity?: number;
    showMask: boolean;
    showRegions: boolean;
    showCentres: boolean;
  },
  sliceId: string,
): Promise<void> {
  let sx = 0;
  let sy = 0;
  let sw = width;
  let sh = height;
  if (geom) {
    if (options.dismissBf || options.cropToScan) {
      sx = geom.measuredLeft;
      sy = geom.measuredTop;
      sw = geom.measuredWidth;
      sh = geom.measuredHeight;
    } else {
      const minX = Math.min(0, geom.measuredLeft);
      const minY = Math.min(0, geom.measuredTop);
      const maxX = Math.max(width, geom.measuredLeft + geom.measuredWidth);
      const maxY = Math.max(height, geom.measuredTop + geom.measuredHeight);
      sx = minX;
      sy = minY;
      sw = maxX - minX;
      sh = maxY - minY;
    }
  }

  const MAX_EXPORT_DIM = 2048;
  const maxSide = Math.max(1, sw, sh);
  const scale = maxSide > MAX_EXPORT_DIM ? MAX_EXPORT_DIM / maxSide : 1;
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, outW, outH);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-sx, -sy);

  if (!options.dismissBf && width > 0 && height > 0 && bfRgba.length === width * height * 4) {
    const bfCanvas = document.createElement('canvas');
    bfCanvas.width = width;
    bfCanvas.height = height;
    const bfCtx = bfCanvas.getContext('2d')!;
    const rgbaView =
      bfRgba.buffer instanceof ArrayBuffer
        ? new Uint8ClampedArray(bfRgba.buffer, bfRgba.byteOffset, bfRgba.byteLength)
        : new Uint8ClampedArray(bfRgba);
    bfCtx.putImageData(new ImageData(rgbaView, width, height), 0, 0);
    ctx.drawImage(bfCanvas, 0, 0);
  }

  const effectiveMapAlpha = options.dismissBf
    ? 1
    : Math.max(0, Math.min(1, options.mapOpacity ?? 1));
  if (geom && options.paramData && effectiveMapAlpha > 0) {
    let minVal = options.paramRange ? options.paramRange.min : Number.POSITIVE_INFINITY;
    let maxVal = options.paramRange ? options.paramRange.max : Number.NEGATIVE_INFINITY;
    if (!options.paramRange) {
      for (let j = 0; j < geom.ny; j++) {
        for (let i = 0; i < geom.nx; i++) {
          const v = options.paramData[j * geom.N + i]!;
          if (Number.isFinite(v)) {
            if (v < minVal) minVal = v;
            if (v > maxVal) maxVal = v;
          }
        }
      }
    }
    const hasRange = Number.isFinite(minVal) && Number.isFinite(maxVal);
    const span = hasRange && maxVal > minVal ? maxVal - minVal : 1;
    const cmap = options.colormap ?? 'viridis';
    ctx.save();
    if (effectiveMapAlpha < 1) ctx.globalAlpha = effectiveMapAlpha;
    for (let j = 0; j < geom.ny; j++) {
      for (let i = 0; i < geom.nx; i++) {
        const v = options.paramData[j * geom.N + i]!;
        const x0 = geom.interiorLeft + i * geom.cellStep;
        const y0 = geom.interiorTop + j * geom.cellStep;
        if (!Number.isFinite(v)) {
          ctx.fillStyle = '#1e293b';
        } else {
          const t = hasRange ? (v - minVal) / span : 0.5;
          const [r, g, b] = sampleColormap(cmap, t);
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        }
        ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
      }
    }
    ctx.restore();
  }

  if (options.showMask && (foregroundMask || backgroundMask)) {
    const mw = options.maskWidth ?? width;
    const mh = options.maskHeight ?? height;
    const expectedLen = mw * mh;
    const fgValid = Boolean(foregroundMask && foregroundMask.length === expectedLen);
    const bgValid = Boolean(backgroundMask && backgroundMask.length === expectedLen);
    if ((fgValid || bgValid) && mw > 0 && mh > 0) {
      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = mw;
      maskCanvas.height = mh;
      const mCtx = maskCanvas.getContext('2d')!;
      const mImg = mCtx.createImageData(mw, mh);
      const md = mImg.data;
      for (let i = 0; i < expectedLen; i++) {
        const p = i * 4;
        if (fgValid && foregroundMask![i] === 1) {
          md[p] = 34;
          md[p + 1] = 197;
          md[p + 2] = 94;
          md[p + 3] = 115;
        } else if (bgValid && backgroundMask![i] === 1) {
          md[p] = 59;
          md[p + 1] = 130;
          md[p + 2] = 246;
          md[p + 3] = 115;
        }
      }
      mCtx.putImageData(mImg, 0, 0);
      if (options.maskAlignedToScan && geom) {
        ctx.drawImage(
          maskCanvas,
          1,
          1,
          Math.max(1, mw - 2),
          Math.max(1, mh - 2),
          geom.interiorLeft,
          geom.interiorTop,
          geom.interiorSize,
          geom.interiorSize,
        );
      } else {
        ctx.drawImage(maskCanvas, 0, 0);
      }
    }
  }

  if (geom && regions && options.showRegions) {
    const lineW = Math.max(1 / scale, 0.75);
    const centreR = Math.max(1.5 / scale, 1);
    for (let j = 0; j < geom.ny; j++) {
      for (let i = 0; i < geom.nx; i++) {
        const x0 = geom.interiorLeft + i * geom.cellStep;
        const y0 = geom.interiorTop + j * geom.cellStep;
        const code = regions[j * geom.N + i];
        if (code === RegionCode.Foreground) {
          ctx.fillStyle = 'rgba(34, 197, 94, 0.28)';
          ctx.strokeStyle = 'rgba(74, 222, 128, 0.75)';
          ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
        } else if (code === RegionCode.Background) {
          ctx.fillStyle = 'rgba(59, 130, 246, 0.24)';
          ctx.strokeStyle = 'rgba(96, 165, 250, 0.75)';
          ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
        } else if (code === RegionCode.Unselected) {
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
        } else {
          ctx.fillStyle = 'rgba(100, 116, 139, 0.35)';
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
          ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
        }
        ctx.lineWidth = lineW;
        ctx.strokeRect(x0, y0, geom.cellStep, geom.cellStep);

        if (options.showCentres && code !== RegionCode.NoData) {
          ctx.fillStyle = '#f8fafc';
          ctx.beginPath();
          ctx.arc(x0 + geom.cellStep / 2, y0 + geom.cellStep / 2, centreR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  ctx.restore();
  await canvasToPngDownload(canvas, `overlay_${sanitizeFilename(sliceId)}.png`);
}

function rasterizeSvgToCanvas(
  svgMarkup: string,
  width: number,
  height: number,
  scale = 2,
): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D context unavailable'));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to render spectrum SVG for export'));
    };
    img.src = url;
  });
}

/**
 * Exports a standalone spectrum SVG in the user-chosen format (SVG, PNG, BMP, or TIFF).
 * Raster formats are rendered at 2x resolution for crisp publication output.
 */
export async function exportSpectrumGraphic(
  svgMarkup: string,
  width: number,
  height: number,
  format: SpectrumExportFormat,
  baseFilename: string,
): Promise<void> {
  const safeName = sanitizeFilename(baseFilename);
  if (format === 'svg') {
    downloadTextFile(svgMarkup, `${safeName}.svg`, 'image/svg+xml;charset=utf-8');
    return;
  }

  const canvas = await rasterizeSvgToCanvas(svgMarkup, width, height, 2);
  if (format === 'png') {
    await canvasToPngDownload(canvas, `${safeName}.png`);
    return;
  }

  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (format === 'bmp') {
    const bmpBytes = encodeBmp24(imgData.data, canvas.width, canvas.height);
    triggerBlobDownload(new Blob([bmpBytes.slice()], { type: 'image/bmp' }), `${safeName}.bmp`);
    return;
  }

  const tiffBytes = encodeTiff24(imgData.data, canvas.width, canvas.height);
  triggerBlobDownload(new Blob([tiffBytes.slice()], { type: 'image/tiff' }), `${safeName}.tiff`);
}
