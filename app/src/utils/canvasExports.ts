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
 * Exports binary BF mask at full image resolution (mask_<id>.png).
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
  for (let i = 0; i < width * height; i++) {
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
 * Exports classified region map PNG (foreground / background / excluded / no-data).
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

  for (let j = 0; j < geom.N; j++) {
    for (let i = 0; i < geom.N; i++) {
      const code = regions[j * geom.N + i];
      if (code === RegionCode.Foreground) ctx.fillStyle = '#22c55e';
      else if (code === RegionCode.Background) ctx.fillStyle = '#3b82f6';
      else if (code === RegionCode.Excluded) ctx.fillStyle = '#f59e0b';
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
 */
export async function exportOverlayPng(
  bfRgba: Uint8ClampedArray,
  width: number,
  height: number,
  geom: GridGeometry | null,
  regions: Uint8Array | null,
  foregroundMask: Uint8Array | null,
  excludeMask: Uint8Array | null,
  options: {
    cropToScan: boolean;
    dismissBf?: boolean;
    paramData?: Float64Array | null;
    paramRange?: { min: number; max: number } | null;
    colormap?: ColormapName;
    showMask: boolean;
    showRegions: boolean;
    showCentres: boolean;
  },
  sliceId: string,
): Promise<void> {
  const sx = options.cropToScan && geom ? geom.cropRect.x : 0;
  const sy = options.cropToScan && geom ? geom.cropRect.y : 0;
  const sw = options.cropToScan && geom ? geom.cropRect.width : width;
  const sh = options.cropToScan && geom ? geom.cropRect.height : height;

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d')!;

  if (options.dismissBf && geom && options.paramData) {
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, sw, sh);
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
    for (let j = 0; j < geom.ny; j++) {
      for (let i = 0; i < geom.nx; i++) {
        const v = options.paramData[j * geom.N + i]!;
        const x0 = geom.interiorLeft + i * geom.cellStep - sx;
        const y0 = geom.interiorTop + j * geom.cellStep - sy;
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
    if (options.showMask && (foregroundMask || excludeMask)) {
      const baseImg = ctx.getImageData(0, 0, sw, sh);
      const d = baseImg.data;
      const expectedLen = width * height;
      const fgValid = foregroundMask && foregroundMask.length === expectedLen;
      const exValid = excludeMask && excludeMask.length === expectedLen;
      for (let row = 0; row < sh; row++) {
        const srcRow = (sy + row) * width + sx;
        const dstRow = row * sw;
        for (let col = 0; col < sw; col++) {
          const sIdx = srcRow + col;
          const p = (dstRow + col) * 4;
          if (exValid && excludeMask[sIdx] === 1) {
            d[p] = Math.round(d[p]! * 0.55 + 245 * 0.45);
            d[p + 1] = Math.round(d[p + 1]! * 0.55 + 158 * 0.45);
            d[p + 2] = Math.round(d[p + 2]! * 0.55 + 11 * 0.45);
          } else if (fgValid && foregroundMask[sIdx] === 1) {
            d[p] = Math.round(d[p]! * 0.55 + 34 * 0.45);
            d[p + 1] = Math.round(d[p + 1]! * 0.55 + 197 * 0.45);
            d[p + 2] = Math.round(d[p + 2]! * 0.55 + 94 * 0.45);
          }
        }
      }
      ctx.putImageData(baseImg, 0, 0);
    }
  } else {
    const baseImg = ctx.createImageData(sw, sh);
    for (let row = 0; row < sh; row++) {
      const srcStart = ((sy + row) * width + sx) * 4;
      const dstStart = row * sw * 4;
      baseImg.data.set(bfRgba.subarray(srcStart, srcStart + sw * 4), dstStart);
    }
    if (options.showMask && (foregroundMask || excludeMask)) {
      const d = baseImg.data;
      for (let row = 0; row < sh; row++) {
        const srcRow = (sy + row) * width + sx;
        const dstRow = row * sw;
        for (let col = 0; col < sw; col++) {
          const sIdx = srcRow + col;
          const p = (dstRow + col) * 4;
          if (excludeMask && excludeMask[sIdx] === 1) {
            d[p] = Math.round(d[p]! * 0.55 + 245 * 0.45);
            d[p + 1] = Math.round(d[p + 1]! * 0.55 + 158 * 0.45);
            d[p + 2] = Math.round(d[p + 2]! * 0.55 + 11 * 0.45);
          } else if (foregroundMask && foregroundMask[sIdx] === 1) {
            d[p] = Math.round(d[p]! * 0.55 + 34 * 0.45);
            d[p + 1] = Math.round(d[p + 1]! * 0.55 + 197 * 0.45);
            d[p + 2] = Math.round(d[p + 2]! * 0.55 + 94 * 0.45);
          }
        }
      }
    }
    ctx.putImageData(baseImg, 0, 0);
  }

  if (geom && regions && options.showRegions) {
    for (let j = 0; j < geom.N; j++) {
      for (let i = 0; i < geom.N; i++) {
        const x0 = geom.interiorLeft + i * geom.cellStep - sx;
        const y0 = geom.interiorTop + j * geom.cellStep - sy;
        const code = regions[j * geom.N + i];
        if (code === RegionCode.Foreground) {
          ctx.fillStyle = 'rgba(34, 197, 94, 0.28)';
          ctx.strokeStyle = 'rgba(74, 222, 128, 0.75)';
        } else if (code === RegionCode.Background) {
          ctx.fillStyle = 'rgba(59, 130, 246, 0.20)';
          ctx.strokeStyle = 'rgba(96, 165, 250, 0.65)';
        } else if (code === RegionCode.Excluded) {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.32)';
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
        } else {
          ctx.fillStyle = 'rgba(100, 116, 139, 0.35)';
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
        }
        ctx.fillRect(x0, y0, geom.cellStep, geom.cellStep);
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, y0, geom.cellStep, geom.cellStep);

        if (options.showCentres) {
          ctx.fillStyle = '#f8fafc';
          ctx.beginPath();
          ctx.arc(x0 + geom.cellStep / 2, y0 + geom.cellStep / 2, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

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
