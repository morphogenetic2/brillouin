import { RegionCode, type GridGeometry, type SliceSettings } from './types';

/**
 * Builds a (width + 1) x (height + 1) summed-area table (integral image) of a binary mask.
 * integral[y * (width + 1) + x] = sum of mask[r][c] for 0 <= r < y, 0 <= c < x.
 */
export function buildIntegralImage(mask: Uint8Array, width: number, height: number): Float64Array {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const maskRow = y * width;
    const prevRow = y * stride;
    const currRow = (y + 1) * stride;
    for (let x = 0; x < width; x++) {
      rowSum += mask[maskRow + x]!;
      integral[currRow + x + 1] = integral[prevRow + x + 1]! + rowSum;
    }
  }

  return integral;
}

/**
 * Evaluates the integral image at continuous coordinate (x, y) using bilinear interpolation,
 * clamping (x, y) to [0, width] x [0, height] so area outside the image contributes 0.
 */
function sampleIntegral(
  integral: Float64Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const cx = Math.max(0, Math.min(width, x));
  const cy = Math.max(0, Math.min(height, y));

  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width, x0 + 1);
  const y1 = Math.min(height, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;

  const stride = width + 1;
  const v00 = integral[y0 * stride + x0]!;
  const v10 = integral[y0 * stride + x1]!;
  const v01 = integral[y1 * stride + x0]!;
  const v11 = integral[y1 * stride + x1]!;

  const top = v00 + fx * (v10 - v00);
  const bot = v01 + fx * (v11 - v01);
  return top + fy * (bot - top);
}

/**
 * Computes exact coverage fraction in [0, 1] for each cell of the N x N grid
 * using bilinear sampling of an integral image built over only the frame's clamped
 * bounding ROI (identically exact to full-image integral, ~15-20x faster on 2048x2048).
 * Area outside the image counts as 0.
 */
export function computeCellCoverage(
  mask: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  geom: GridGeometry,
): Float32Array {
  const { N, interiorLeft, interiorTop, cellStep } = geom;
  const coverage = new Float32Array(N * N);
  const cellArea = cellStep * cellStep;
  if (cellArea <= 0) return coverage;

  const gridX0 = interiorLeft;
  const gridY0 = interiorTop;
  const gridX1 = interiorLeft + N * cellStep;
  const gridY1 = interiorTop + N * cellStep;

  const roiX0 = Math.max(0, Math.min(imgWidth, Math.floor(gridX0)));
  const roiY0 = Math.max(0, Math.min(imgHeight, Math.floor(gridY0)));
  const roiX1 = Math.max(roiX0, Math.min(imgWidth, Math.ceil(gridX1)));
  const roiY1 = Math.max(roiY0, Math.min(imgHeight, Math.ceil(gridY1)));
  const roiW = roiX1 - roiX0;
  const roiH = roiY1 - roiY0;
  if (roiW <= 0 || roiH <= 0) return coverage;

  // Build summed-area table only for the ROI [roiX0..roiX1) x [roiY0..roiY1)
  const stride = roiW + 1;
  const integral = new Float64Array(stride * (roiH + 1));
  for (let y = 0; y < roiH; y++) {
    let rowSum = 0;
    const srcRow = (roiY0 + y) * imgWidth + roiX0;
    const prevRow = y * stride;
    const currRow = (y + 1) * stride;
    for (let x = 0; x < roiW; x++) {
      rowSum += mask[srcRow + x]!;
      integral[currRow + x + 1] = integral[prevRow + x + 1]! + rowSum;
    }
  }

  for (let j = 0; j < N; j++) {
    const y0 = interiorTop + j * cellStep - roiY0;
    const y1 = y0 + cellStep;
    const rowOff = j * N;
    for (let i = 0; i < N; i++) {
      const x0 = interiorLeft + i * cellStep - roiX0;
      const x1 = x0 + cellStep;
      const sum =
        sampleIntegral(integral, roiW, roiH, x1, y1) -
        sampleIntegral(integral, roiW, roiH, x0, y1) -
        sampleIntegral(integral, roiW, roiH, x1, y0) +
        sampleIntegral(integral, roiW, roiH, x0, y0);
      const frac = sum / cellArea;
      coverage[rowOff + i] = Math.max(0, Math.min(1, frac));
    }
  }

  return coverage;
}

/**
 * Downsamples a full-resolution binary mask (0 or 1) inside the yellow frame interior
 * ([interiorLeft, interiorLeft + interiorSize) x [interiorTop, interiorTop + interiorSize))
 * to an N x N 8-bit image (0..255) matching Fiji / ImageJ's bilinear downsizing
 * (`Image -> Adjust -> Size...` with Interpolation = Bilinear and Average when downsizing,
 * i.e. separable 1D tent kernel `1 - |x|` per `ij.process.DownsizeTable`).
 *
 * Source pixels outside image bounds are treated as 0.
 * When `interiorSize <= N` (1:1 or upsampling), falls back to standard 2x2 bilinear sampling.
 */
export function computeBilinearDownsampledMask(
  mask: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  geom: GridGeometry,
): Uint8Array {
  const { N, interiorLeft, interiorTop, interiorSize } = geom;
  const out = new Uint8Array(N * N);
  const srcSize = Math.max(1, Math.round(interiorSize));
  const originX = Math.round(interiorLeft);
  const originY = Math.round(interiorTop);

  if (N <= 0 || imgWidth <= 0 || imgHeight <= 0) return out;

  const sampleSrc = (sx: number, sy: number): number => {
    const x = originX + sx;
    const y = originY + sy;
    if (x < 0 || x >= imgWidth || y < 0 || y >= imgHeight) return 0;
    return mask[y * imgWidth + x] ? 1 : 0;
  };

  if (srcSize <= N) {
    // 1:1 or upsampling: standard 2x2 bilinear interpolation at pixel centres
    for (let dy = 0; dy < N; dy++) {
      const sy = Math.max(0, Math.min(srcSize - 1, ((dy + 0.5) * srcSize) / N - 0.5));
      const y0 = Math.floor(sy);
      const y1 = Math.min(srcSize - 1, y0 + 1);
      const fy = sy - y0;
      const rowOff = dy * N;

      for (let dx = 0; dx < N; dx++) {
        const sx = Math.max(0, Math.min(srcSize - 1, ((dx + 0.5) * srcSize) / N - 0.5));
        const x0 = Math.floor(sx);
        const x1 = Math.min(srcSize - 1, x0 + 1);
        const fx = sx - x0;

        const v00 = sampleSrc(x0, y0);
        const v10 = sampleSrc(x1, y0);
        const v01 = sampleSrc(x0, y1);
        const v11 = sampleSrc(x1, y1);
        const top = v00 + fx * (v10 - v00);
        const bot = v01 + fx * (v11 - v01);
        const val = top + fy * (bot - top);
        out[rowOff + dx] = Math.max(0, Math.min(255, Math.round(val * 255)));
      }
    }
    return out;
  }

  // Downsizing (srcSize > N): ImageJ DownsizeTable with BILINEAR tent kernel `1 - |x|`
  // Precompute 1D mapping table (shared for X and Y because interior is square and grid is N x N)
  const idx0 = new Int32Array(srcSize);
  const idx1 = new Int32Array(srcSize);
  const w0 = new Float64Array(srcSize);
  const w1 = new Float64Array(srcSize);
  const weightSum = new Float64Array(N);

  for (let s = 0; s < srcSize; s++) {
    const d = ((s + 0.5) * N) / srcSize - 0.5;
    const i0 = Math.floor(d);
    const i1 = i0 + 1;
    const f1 = d - i0;
    const f0 = 1 - f1;
    idx0[s] = i0;
    idx1[s] = i1;
    w0[s] = f0;
    w1[s] = f1;
    if (i0 >= 0 && i0 < N) weightSum[i0]! += f0;
    if (i1 >= 0 && i1 < N) weightSum[i1]! += f1;
  }

  // Pass 1: horizontal downsize (srcSize x srcSize -> N x srcSize)
  const horiz = new Float64Array(srcSize * N);
  const rowAccum = new Float64Array(N);

  for (let sy = 0; sy < srcSize; sy++) {
    const imgY = originY + sy;
    if (imgY < 0 || imgY >= imgHeight) continue;
    rowAccum.fill(0);
    const maskRowOff = imgY * imgWidth;

    for (let sx = 0; sx < srcSize; sx++) {
      const imgX = originX + sx;
      if (imgX < 0 || imgX >= imgWidth) continue;
      if (mask[maskRowOff + imgX] === 0) continue;
      const i0 = idx0[sx]!;
      const i1 = idx1[sx]!;
      if (i0 >= 0 && i0 < N) rowAccum[i0]! += w0[sx]!;
      if (i1 >= 0 && i1 < N) rowAccum[i1]! += w1[sx]!;
    }

    const hOff = sy * N;
    for (let dx = 0; dx < N; dx++) {
      const ws = weightSum[dx]!;
      horiz[hOff + dx] = ws > 0 ? rowAccum[dx]! / ws : 0;
    }
  }

  // Pass 2: vertical downsize (N x srcSize -> N x N)
  const outFloat = new Float64Array(N * N);
  for (let sy = 0; sy < srcSize; sy++) {
    const i0 = idx0[sy]!;
    const i1 = idx1[sy]!;
    const f0 = w0[sy]!;
    const f1 = w1[sy]!;
    const hOff = sy * N;

    if (i0 >= 0 && i0 < N) {
      const oOff = i0 * N;
      for (let dx = 0; dx < N; dx++) {
        outFloat[oOff + dx]! += horiz[hOff + dx]! * f0;
      }
    }
    if (i1 >= 0 && i1 < N) {
      const oOff = i1 * N;
      for (let dx = 0; dx < N; dx++) {
        outFloat[oOff + dx]! += horiz[hOff + dx]! * f1;
      }
    }
  }

  for (let dy = 0; dy < N; dy++) {
    const ws = weightSum[dy]!;
    const oOff = dy * N;
    for (let dx = 0; dx < N; dx++) {
      const val = ws > 0 ? outFloat[oOff + dx]! / ws : 0;
      out[oOff + dx] = Math.max(0, Math.min(255, Math.round(val * 255)));
    }
  }

  return out;
}

/**
 * Unselects Background cells within `gap` cells (Chebyshev) of any Foreground cell, in place.
 * Mixed cells on the object edge would otherwise pull Background statistics toward Foreground.
 */
function applyEdgeGap(regions: Uint8Array, geom: GridGeometry, gap: number): void {
  const { N, nx, ny } = geom;
  const stride = nx + 1;
  const fgIntegral = new Int32Array(stride * (ny + 1));
  let anyFg = false;
  for (let j = 0; j < ny; j++) {
    let rowSum = 0;
    for (let i = 0; i < nx; i++) {
      if (regions[j * N + i] === RegionCode.Foreground) {
        rowSum++;
        anyFg = true;
      }
      fgIntegral[(j + 1) * stride + i + 1] = fgIntegral[j * stride + i + 1]! + rowSum;
    }
  }
  if (!anyFg) return;
  for (let j = 0; j < ny; j++) {
    const y0 = Math.max(0, j - gap);
    const y1 = Math.min(ny - 1, j + gap);
    for (let i = 0; i < nx; i++) {
      const idx = j * N + i;
      if (regions[idx] !== RegionCode.Background) continue;
      const x0 = Math.max(0, i - gap);
      const x1 = Math.min(nx - 1, i + gap);
      const count =
        fgIntegral[(y1 + 1) * stride + (x1 + 1)]! -
        fgIntegral[y0 * stride + (x1 + 1)]! -
        fgIntegral[(y1 + 1) * stride + x0]! +
        fgIntegral[y0 * stride + x0]!;
      if (count > 0) regions[idx] = RegionCode.Unselected;
    }
  }
}

/**
 * Regions of a slice with no segmentation ops: every scanned cell is Background (cells outside
 * the nx x ny scan are NoData), with the optional outer-border exclusion applied.
 */
export function buildBaseRegions(geom: GridGeometry, settings: SliceSettings): Uint8Array {
  const { N, nx, ny } = geom;
  const initial = new Uint8Array(N * N).fill(RegionCode.NoData);
  for (let j = 0; j < ny; j++) {
    initial.fill(RegionCode.Background, j * N, j * N + nx);
  }
  return applyBandsAndOuterRing(initial, geom, settings);
}

/**
 * Applies independent, non-cascading Chebyshev expansion bands (dilating FG and BG
 * into unselected cells) and optional outer-ring clearing.
 */
function applyBandsAndOuterRing(
  initial: Uint8Array,
  geom: GridGeometry,
  settings: SliceSettings,
  edgeGapCells = 0,
): Uint8Array {
  const { N, nx, ny } = geom;
  const out = new Uint8Array(initial);
  const bandFg = Math.max(0, Math.floor(settings.bandFgCells));
  const bandBg = Math.max(0, Math.floor(settings.bandBgCells));

  // Independent, non-cascading Chebyshev expansion bands read from `initial`, write to `out`.
  // Uses O(nx * ny) summed-area tables so performance is independent of band radius.
  if (bandFg > 0 || bandBg > 0) {
    const stride = nx + 1;
    const fgIntegral = bandFg > 0 ? new Int32Array(stride * (ny + 1)) : null;
    const bgIntegral = bandBg > 0 ? new Int32Array(stride * (ny + 1)) : null;

    for (let j = 0; j < ny; j++) {
      let fgRowSum = 0;
      let bgRowSum = 0;
      const srcRow = j * N;
      const prevRow = j * stride;
      const currRow = (j + 1) * stride;
      for (let i = 0; i < nx; i++) {
        const code = initial[srcRow + i];
        if (fgIntegral) {
          if (code === RegionCode.Foreground) fgRowSum++;
          fgIntegral[currRow + i + 1] = fgIntegral[prevRow + i + 1]! + fgRowSum;
        }
        if (bgIntegral) {
          if (code === RegionCode.Background) bgRowSum++;
          bgIntegral[currRow + i + 1] = bgIntegral[prevRow + i + 1]! + bgRowSum;
        }
      }
    }

    const queryCount = (
      integral: Int32Array,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): number =>
      integral[(y1 + 1) * stride + (x1 + 1)]! -
      integral[y0 * stride + (x1 + 1)]! -
      integral[(y1 + 1) * stride + x0]! +
      integral[y0 * stride + x0]!;

    const netFgOverBg = bandFg - bandBg;

    for (let j = 0; j < ny; j++) {
      const rowOff = j * N;
      for (let i = 0; i < nx; i++) {
        const idx = rowOff + i;
        const code = initial[idx]!;

        if (code === RegionCode.Unselected) {
          let inFgBand = false;
          if (fgIntegral) {
            const x0 = Math.max(0, i - bandFg);
            const y0 = Math.max(0, j - bandFg);
            const x1 = Math.min(nx - 1, i + bandFg);
            const y1 = Math.min(ny - 1, j + bandFg);
            inFgBand = queryCount(fgIntegral, x0, y0, x1, y1) > 0;
          }

          let inBgBand = false;
          if (bgIntegral) {
            const x0 = Math.max(0, i - bandBg);
            const y0 = Math.max(0, j - bandBg);
            const x1 = Math.min(nx - 1, i + bandBg);
            const y1 = Math.min(ny - 1, j + bandBg);
            inBgBand = queryCount(bgIntegral, x0, y0, x1, y1) > 0;
          }

          if (inFgBand && !inBgBand) {
            out[idx] = RegionCode.Foreground;
          } else if (inBgBand && !inFgBand) {
            out[idx] = RegionCode.Background;
          }
        } else if (code === RegionCode.Background && netFgOverBg > 0 && fgIntegral) {
          const x0 = Math.max(0, i - netFgOverBg);
          const y0 = Math.max(0, j - netFgOverBg);
          const x1 = Math.min(nx - 1, i + netFgOverBg);
          const y1 = Math.min(ny - 1, j + netFgOverBg);
          if (queryCount(fgIntegral, x0, y0, x1, y1) > 0) {
            out[idx] = RegionCode.Foreground;
          }
        } else if (code === RegionCode.Foreground && netFgOverBg < 0 && bgIntegral) {
          const r = -netFgOverBg;
          const x0 = Math.max(0, i - r);
          const y0 = Math.max(0, j - r);
          const x1 = Math.min(nx - 1, i + r);
          const y1 = Math.min(ny - 1, j + r);
          if (queryCount(bgIntegral, x0, y0, x1, y1) > 0) {
            out[idx] = RegionCode.Background;
          }
        }
      }
    }
  }

  if (edgeGapCells > 0) applyEdgeGap(out, geom, edgeGapCells);

  if (settings.excludeOuterRing) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (i === 0 || i === nx - 1 || j === 0 || j === ny - 1) {
          out[j * N + i] = RegionCode.Unselected;
        }
      }
    }
  }

  return out;
}

/**
 * Classifies N x N cells from 8-bit bilinearly downsampled FG / BG masks (0..255):
 * 1. Cells outside nx x ny data region -> NoData
 * 2. Foreground downsampled value === 255 -> Foreground
 * 3. Background downsampled value === 255 -> Background
 * 4. Unselected or aliased edge values (0..254) -> Unselected
 * 5. Optional FG/BG expansion bands and outer-border exclusion
 */
export function classifyCellsBilinear(
  fgDownsampled: Uint8Array,
  geom: GridGeometry,
  settings: SliceSettings,
  bgDownsampled?: Uint8Array | null,
): Uint8Array {
  const { N, nx, ny } = geom;
  const initial = new Uint8Array(N * N);

  for (let j = 0; j < N; j++) {
    const rowOff = j * N;
    for (let i = 0; i < N; i++) {
      const idx = rowOff + i;
      if (i >= nx || j >= ny) {
        initial[idx] = RegionCode.NoData;
        continue;
      }

      const fgV = fgDownsampled[idx]!;
      const bgV = bgDownsampled ? bgDownsampled[idx]! : 0;
      if (fgV === 255) {
        initial[idx] = RegionCode.Foreground;
      } else if (bgV === 255) {
        initial[idx] = RegionCode.Background;
      } else {
        initial[idx] = RegionCode.Unselected;
      }
    }
  }

  return applyBandsAndOuterRing(initial, geom, settings);
}

/**
 * Classifies N x N cells into RegionCode (Unselected, Foreground, Background, NoData):
 * 1. Cells outside nx x ny data region -> NoData
 * 2. Foreground coverage >= feather cutoff -> Foreground
 * 3. Background coverage >= feather cutoff -> Background
 *    (If both exceed cutoff in the same cell, higher coverage wins)
 * 4. Otherwise -> Unselected
 * 5. Independent, non-cascading Chebyshev expansion bands:
 *    - bandFgCells: expands Foreground into Unselected cells within bandFgCells
 *    - bandBgCells: expands Background into Unselected cells within bandBgCells
 * 6. Optional excludeOuterRing: clears the 1-cell data-region perimeter to Unselected
 */
export function classifyCells(
  fgCoverage: Float32Array,
  geom: GridGeometry,
  settings: SliceSettings,
  bgCoverage?: Float32Array | null,
): Uint8Array {
  const { N, nx, ny } = geom;
  const cutoff = Math.max(0, Math.min(1, settings.cutoff));
  const initial = new Uint8Array(N * N);

  for (let j = 0; j < N; j++) {
    const rowOff = j * N;
    for (let i = 0; i < N; i++) {
      const idx = rowOff + i;
      if (i >= nx || j >= ny) {
        initial[idx] = RegionCode.NoData;
        continue;
      }

      const fgCov = fgCoverage[idx]!;
      const bgCov = bgCoverage ? bgCoverage[idx]! : 0;
      // When cutoff === 0, require cov > 0 so an all-zero mask stays unselected
      const isFg = cutoff === 0 ? fgCov > 0 : fgCov >= cutoff;
      const isBg = cutoff === 0 ? bgCov > 0 : bgCov >= cutoff;

      if (isFg && !isBg) {
        initial[idx] = RegionCode.Foreground;
      } else if (isBg && !isFg) {
        initial[idx] = RegionCode.Background;
      } else if (isFg && isBg) {
        initial[idx] = fgCov >= bgCov ? RegionCode.Foreground : RegionCode.Background;
      } else {
        initial[idx] = RegionCode.Unselected;
      }
    }
  }

  // Bilinear mode already leaves mixed edge cells unselected; the gap applies here only
  const gap = Math.max(0, Math.floor(settings.edgeGapCells ?? 0));
  return applyBandsAndOuterRing(initial, geom, settings, gap);
}
