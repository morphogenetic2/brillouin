import type { CropRect, FrameRect, GridGeometry } from './types';

/**
 * Detects the 1-pixel square yellow frame RGB(255, 255, 0) in a top-down RGBA BF image.
 * Returns null if no valid yellow frame is found.
 */
export function detectYellowFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): FrameRect | null {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let count = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      const p = rowOff + x * 4;
      if (rgba[p] === 255 && rgba[p + 1] === 255 && rgba[p + 2] === 0) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Must have at least a minimal 3x3 frame (8 border pixels)
  if (count < 8 || maxX - minX < 2 || maxY - minY < 2) {
    return null;
  }

  // Verify that the 4 edges actually contain predominantly yellow pixels
  const spanX = maxX - minX + 1;
  const spanY = maxY - minY + 1;
  let topHits = 0;
  let bottomHits = 0;
  for (let x = minX; x <= maxX; x++) {
    const pt = (minY * width + x) * 4;
    if (rgba[pt] === 255 && rgba[pt + 1] === 255 && rgba[pt + 2] === 0) topHits++;
    const pb = (maxY * width + x) * 4;
    if (rgba[pb] === 255 && rgba[pb + 1] === 255 && rgba[pb + 2] === 0) bottomHits++;
  }
  let leftHits = 0;
  let rightHits = 0;
  for (let y = minY; y <= maxY; y++) {
    const pl = (y * width + minX) * 4;
    if (rgba[pl] === 255 && rgba[pl + 1] === 255 && rgba[pl + 2] === 0) leftHits++;
    const pr = (y * width + maxX) * 4;
    if (rgba[pr] === 255 && rgba[pr + 1] === 255 && rgba[pr + 2] === 0) rightHits++;
  }

  const minRatio = 0.7;
  if (
    topHits / spanX < minRatio ||
    bottomHits / spanX < minRatio ||
    leftHits / spanY < minRatio ||
    rightHits / spanY < minRatio
  ) {
    return null;
  }

  return {
    left: minX,
    top: minY,
    right: maxX,
    bottom: maxY,
  };
}

/**
 * Validates frame centre against Scan Fitting Parameters fit centre (2 px tolerance).
 * Returns true if within tolerance, false if centre-mismatch.
 */
export function validateFrameCentre(
  frame: FrameRect,
  fitCenterX: number | null,
  fitCenterY: number | null,
  tolerancePx = 2,
): boolean {
  if (fitCenterX === null || fitCenterY === null) return true;
  const cx = (frame.left + frame.right) / 2;
  const cy = (frame.top + frame.bottom) / 2;
  return Math.abs(cx - fitCenterX) <= tolerancePx && Math.abs(cy - fitCenterY) <= tolerancePx;
}

/**
 * Places a square frame centred on (fitCenterX, fitCenterY) with a given side length.
 */
export function frameAtFitCentre(
  fitCenterX: number,
  fitCenterY: number,
  sidePx: number,
): FrameRect {
  const side = Math.max(2, Math.round(sidePx));
  const left = Math.round(fitCenterX - side / 2);
  const top = Math.round(fitCenterY - side / 2);
  return {
    left,
    top,
    right: left + side,
    bottom: top + side,
  };
}

export interface AutoFrameParams {
  fitCenterX: number | null;
  fitCenterY: number | null;
  effectivePxPerMm: number | null;
  stepMm: number;
  N: number;
  imgWidth: number;
  imgHeight: number;
}

/**
 * Automatically computes a square frame centred on (fitCenterX, fitCenterY)
 * (or the image centre if fit centre is unavailable) when no yellow frame is
 * detected or no brightfield reference image is present.
 */
export function computeAutoFitCentreFrame(params: AutoFrameParams): FrameRect | null {
  const { fitCenterX, fitCenterY, effectivePxPerMm, stepMm, N, imgWidth, imgHeight } = params;
  if (imgWidth < 4 || imgHeight < 4) return null;

  const hasFitCenter =
    fitCenterX !== null &&
    fitCenterY !== null &&
    Number.isFinite(fitCenterX) &&
    Number.isFinite(fitCenterY);
  const cx = hasFitCenter ? fitCenterX : imgWidth / 2;
  const cy = hasFitCenter ? fitCenterY : imgHeight / 2;

  const hasScaleSize =
    effectivePxPerMm !== null &&
    Number.isFinite(effectivePxPerMm) &&
    effectivePxPerMm > 0 &&
    stepMm > 0 &&
    N > 1;

  const maxImgSide = Math.max(2, Math.min(imgWidth, imgHeight) - 2);
  const fallbackSide = Math.min(Math.max(400, N * 8), maxImgSide);
  const rawSide = hasScaleSize ? Math.round(stepMm * (N - 1) * effectivePxPerMm) : fallbackSide;
  const sidePx = Math.max(Math.max(2, N + 1), rawSide);

  return frameAtFitCentre(cx, cy, sidePx);
}

/**
 * Returns true if any edge of `frame` lies outside the [0..imgWidth-1] x [0..imgHeight-1]
 * brightfield image bounds (e.g. when the Brillouin scan is larger than the BF camera FOV).
 */
export function isFrameOutsideImage(
  frame: FrameRect,
  imgWidth: number,
  imgHeight: number,
): boolean {
  return frame.left < 0 || frame.top < 0 || frame.right >= imgWidth || frame.bottom >= imgHeight;
}

export interface MapOnlySpace {
  width: number;
  height: number;
  frame: FrameRect;
  cellPx: number;
}

/**
 * Builds a dedicated, uncropped pixel coordinate space for "map-only" mode
 * (when the brightfield image is dismissed), sized so each of the N×N cells
 * maps to an exact integer cellPx×cellPx block strictly inside the canvas.
 */
export function buildMapOnlySpace(N: number): MapOnlySpace {
  const safeN = Math.max(1, N);
  const cellPx = Math.max(2, Math.min(32, Math.floor(1024 / safeN)));
  const interior = safeN * cellPx;
  return {
    width: interior + 2,
    height: interior + 2,
    frame: {
      left: 0,
      top: 0,
      right: interior + 1,
      bottom: interior + 1,
    },
    cellPx,
  };
}

/**
 * Projects the N×N map grid strictly inside the yellow frame lines:
 * interior = [left + 1, right) × [top + 1, bottom),
 * cellStep = interiorWidth / N (frame treated as square; horizontal extent defines step in both directions).
 */
export function buildGridGeometry(
  frame: FrameRect,
  N: number,
  rawNx: number,
  rawNy: number,
  imgWidth: number,
  imgHeight: number,
): GridGeometry {
  const safeN = Math.max(1, N);
  const nx = Math.max(1, Math.min(safeN, rawNx));
  const ny = Math.max(1, Math.min(safeN, rawNy));

  const interiorLeft = frame.left + 1;
  const interiorTop = frame.top + 1;
  // Pixels strictly inside left..right are left+1 .. right-1 => width = right - (left + 1)
  const interiorSize = Math.max(1, frame.right - frame.left - 1);
  const cellStep = interiorSize / safeN;

  const measuredLeft = interiorLeft;
  const measuredTop = interiorTop;
  const measuredWidth = nx * cellStep;
  const measuredHeight = ny * cellStep;

  const x0 = Math.max(0, Math.min(imgWidth - 1, Math.floor(measuredLeft)));
  const y0 = Math.max(0, Math.min(imgHeight - 1, Math.floor(measuredTop)));
  const x1 = Math.max(x0 + 1, Math.min(imgWidth, Math.ceil(measuredLeft + measuredWidth)));
  const y1 = Math.max(y0 + 1, Math.min(imgHeight, Math.ceil(measuredTop + measuredHeight)));

  const cropRect: CropRect = {
    x: x0,
    y: y0,
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0),
  };

  return {
    frame: {
      left: frame.left,
      top: frame.top,
      right: frame.right,
      bottom: frame.top + (frame.right - frame.left),
    },
    N: safeN,
    nx,
    ny,
    interiorLeft,
    interiorTop,
    interiorSize,
    cellStep,
    measuredLeft,
    measuredTop,
    measuredWidth,
    measuredHeight,
    cropRect,
  };
}

/**
 * Converts RGBA brightfield image to 8-bit grayscale and inpaints away exact yellow RGB(255,255,0)
 * frame pixels using the mean of their non-yellow 8-connected neighbours.
 */
export function buildInpaintedGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array {
  const n = width * height;
  const gray = new Uint8Array(n);
  const isYellow = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const r = rgba[p]!;
    const g = rgba[p + 1]!;
    const b = rgba[p + 2]!;
    if (r === 255 && g === 255 && b === 0) {
      isYellow[i] = 1;
      gray[i] = 0;
    } else {
      gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (isYellow[idx] === 0) continue;

      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = ny * width + nx;
          if (isYellow[nIdx] === 0) {
            sum += gray[nIdx]!;
            count++;
          }
        }
      }
      gray[idx] = count > 0 ? Math.round(sum / count) : 128;
    }
  }

  return gray;
}

export interface DarkBfThresholds {
  /** Maximum mean grayscale intensity (0..255). Default 45. */
  maxMean?: number;
  /** Maximum 95th-percentile grayscale intensity (0..255). Default 55. */
  maxP95?: number;
  /** Maximum 99th-percentile grayscale intensity (0..255). Default 65. */
  maxP99?: number;
}

/**
 * Returns true if an 8-bit grayscale brightfield image is fully black or very dark
 * (e.g. an uncaptured camera frame / closed shutter / dark noise only).
 * Uses mean together with 95th and 99th percentiles so a handful of hot pixels
 * or a small laser spot will not mask an otherwise dark frame, while genuine
 * dim or sparse brightfield images remain untouched.
 */
export function isDarkBrightfieldImage(
  gray: Uint8Array,
  thresholds?: DarkBfThresholds,
): boolean {
  const n = gray.length;
  if (n === 0) return true;

  const maxMean = thresholds?.maxMean ?? 45;
  const maxP95 = thresholds?.maxP95 ?? 55;
  const maxP99 = thresholds?.maxP99 ?? 65;

  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = gray[i]!;
    hist[v] = (hist[v] ?? 0) + 1;
    sum += v;
  }

  const mean = sum / n;
  if (mean > maxMean) return false;

  const target95 = n * 0.95;
  const target99 = n * 0.99;
  let acc = 0;
  let p95 = 255;
  let p99 = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v]!;
    if (p95 === 255 && acc >= target95) {
      p95 = v;
    }
    if (acc >= target99) {
      p99 = v;
      break;
    }
  }

  return p95 <= maxP95 && p99 <= maxP99;
}

/**
 * Creates a copy of RGBA with exact yellow RGB(255,255,0) pixels inpainted from non-yellow neighbours.
 */
export function buildInpaintedRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const n = width * height;
  const isYellow = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (rgba[p] === 255 && rgba[p + 1] === 255 && rgba[p + 2] === 0) {
      isYellow[i] = 1;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (isYellow[idx] === 0) continue;

      let sr = 0;
      let sg = 0;
      let sb = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = ny * width + nx;
          if (isYellow[nIdx] === 0) {
            const np = nIdx * 4;
            sr += rgba[np]!;
            sg += rgba[np + 1]!;
            sb += rgba[np + 2]!;
            count++;
          }
        }
      }
      const p = idx * 4;
      if (count > 0) {
        out[p] = Math.round(sr / count);
        out[p + 1] = Math.round(sg / count);
        out[p + 2] = Math.round(sb / count);
        out[p + 3] = 255;
      }
    }
  }

  return out;
}
