import type {
  CropRect,
  GridGeometry,
  MaskOp,
  ObjectPolarity,
  OpGridSpace,
  ParameterKey,
  Point,
  ThresholdSource,
} from './types';

export interface HistogramResult {
  bins: Uint32Array; // 256 bins
  total: number;
  otsuThreshold: number;
  minVal: number;
  maxVal: number;
}

export interface BfReplayFallback {
  gray: Uint8Array;
  width: number;
  height: number;
  geom: GridGeometry;
}

export interface MapReplayContext {
  geom: GridGeometry;
  maps: Record<ParameterKey, Float64Array>;
  mapOnly?: boolean;
  bfFallback?: BfReplayFallback | null;
}

export function gridSpaceFromGeom(geom: GridGeometry, mapOnly: boolean): OpGridSpace {
  return {
    originX: geom.interiorLeft,
    originY: geom.interiorTop,
    cellStep: geom.cellStep,
    mapOnly,
  };
}

function remapPointsBetweenSpaces(
  points: readonly Point[],
  src: OpGridSpace,
  dst: OpGridSpace,
): Point[] {
  if (!(src.cellStep > 0) || !(dst.cellStep > 0)) return points.slice();
  const scale = dst.cellStep / src.cellStep;
  if (
    Math.abs(scale - 1) < 1e-9 &&
    Math.abs(src.originX - dst.originX) < 1e-9 &&
    Math.abs(src.originY - dst.originY) < 1e-9
  ) {
    return points.map((p) => ({ x: p.x, y: p.y }));
  }
  return points.map((p) => ({
    x: dst.originX + (p.x - src.originX) * scale,
    y: dst.originY + (p.y - src.originY) * scale,
  }));
}

/**
 * Remaps spatial MaskOps (stroke, polygon, lasso) from a source slice's grid space
 * into a destination slice's grid space (e.g. when copying a mask across slices or
 * across BF <-> map-only slices in a mixed stack).
 */
export function remapMaskOpsToSpace(
  ops: readonly MaskOp[],
  defaultSrcSpace: OpGridSpace | null,
  dstSpace: OpGridSpace | null,
  dstHasUsableBf = true,
): { ops: MaskOp[]; droppedBfThreshold: boolean } {
  let droppedBfThreshold = false;
  const out: MaskOp[] = [];

  for (const op of ops) {
    if (op.type === 'threshold' && !dstHasUsableBf) {
      droppedBfThreshold = true;
      continue;
    }
    if (op.type === 'stroke') {
      const src = op.space ?? defaultSrcSpace;
      if (src && dstSpace && src.cellStep > 0 && dstSpace.cellStep > 0) {
        const scale = dstSpace.cellStep / src.cellStep;
        out.push({
          ...op,
          points: remapPointsBetweenSpaces(op.points, src, dstSpace),
          radius: Math.max(0.5, op.radius * scale),
          space: { ...dstSpace },
        });
      } else {
        out.push({
          ...op,
          points: op.points.map((p) => ({ x: p.x, y: p.y })),
          ...(op.space ? { space: { ...op.space } } : {}),
        });
      }
      continue;
    }
    if (op.type === 'polygon' || op.type === 'lasso') {
      const src = op.space ?? defaultSrcSpace;
      if (src && dstSpace && src.cellStep > 0 && dstSpace.cellStep > 0) {
        out.push({
          ...op,
          points: remapPointsBetweenSpaces(op.points, src, dstSpace),
          space: { ...dstSpace },
        });
      } else {
        out.push({
          ...op,
          points: op.points.map((p) => ({ x: p.x, y: p.y })),
          ...(op.space ? { space: { ...op.space } } : {}),
        });
      }
      continue;
    }
    out.push({ ...op });
  }

  return { ops: out, droppedBfThreshold };
}

/**
 * Computes a 256-bin histogram and Otsu threshold over either the whole grayscale image
 * or only the pixels inside cropRect.
 */
export function computeHistogramAndOtsu(
  gray: Uint8Array,
  width: number,
  height: number,
  cropRect?: CropRect | null,
): HistogramResult {
  const bins = new Uint32Array(256);
  const x0 = cropRect ? Math.max(0, cropRect.x) : 0;
  const y0 = cropRect ? Math.max(0, cropRect.y) : 0;
  const x1 = cropRect ? Math.min(width, cropRect.x + cropRect.width) : width;
  const y1 = cropRect ? Math.min(height, cropRect.y + cropRect.height) : height;

  let total = 0;
  for (let y = y0; y < y1; y++) {
    const rowOff = y * width;
    for (let x = x0; x < x1; x++) {
      bins[gray[rowOff + x]!]!++;
      total++;
    }
  }

  if (total === 0) {
    return { bins, total: 0, otsuThreshold: 128, minVal: 0, maxVal: 255 };
  }

  let sumAll = 0;
  for (let i = 0; i < 256; i++) {
    sumAll += i * bins[i]!;
  }

  let sumBg = 0;
  let wBg = 0;
  let maxBetween = -1;
  let bestThreshold = 0;
  let firstNonEmptyBin = 0;

  for (let t = 0; t < 256; t++) {
    if (bins[t]! > 0 && wBg === 0) {
      firstNonEmptyBin = t;
    }
    wBg += bins[t]!;
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;

    sumBg += t * bins[t]!;
    const meanBg = sumBg / wBg;
    const meanFg = (sumAll - sumBg) / wFg;
    const diff = meanBg - meanFg;
    const between = wBg * wFg * diff * diff;

    if (between > maxBetween) {
      maxBetween = between;
      bestThreshold = t;
    }
  }

  return {
    bins,
    total,
    otsuThreshold: maxBetween < 0 ? firstNonEmptyBin : bestThreshold,
    minVal: 0,
    maxVal: 255,
  };
}

/**
 * Computes a 256-bin histogram and Otsu threshold over finite values inside
 * the nx x ny data region of a floating-point Brillouin parameter map.
 * When multiple bins tie for maximum between-class variance (flat valley),
 * returns the physical midpoint of that plateau.
 */
export function computeMapHistogramAndOtsu(
  mapData: Float64Array,
  N: number,
  nx: number,
  ny: number,
): HistogramResult {
  const bins = new Uint32Array(256);
  let minVal = Number.POSITIVE_INFINITY;
  let maxVal = Number.NEGATIVE_INFINITY;
  let total = 0;

  for (let j = 0; j < ny; j++) {
    const rowOff = j * N;
    for (let i = 0; i < nx; i++) {
      const v = mapData[rowOff + i]!;
      if (!Number.isFinite(v)) continue;
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
      total++;
    }
  }

  if (total === 0) {
    return { bins, total: 0, otsuThreshold: 0, minVal: 0, maxVal: 1 };
  }

  const span = maxVal - minVal;
  if (span <= 0) {
    bins[128] = total;
    return { bins, total, otsuThreshold: minVal, minVal, maxVal };
  }

  for (let j = 0; j < ny; j++) {
    const rowOff = j * N;
    for (let i = 0; i < nx; i++) {
      const v = mapData[rowOff + i]!;
      if (!Number.isFinite(v)) continue;
      const b = Math.max(0, Math.min(255, Math.floor(((v - minVal) / span) * 256)));
      bins[b]!++;
    }
  }

  let sumAll = 0;
  for (let i = 0; i < 256; i++) {
    sumAll += i * bins[i]!;
  }

  let sumBg = 0;
  let wBg = 0;
  let maxBetween = -1;
  let firstBest = 0;
  let lastBest = 0;

  for (let t = 0; t < 256; t++) {
    wBg += bins[t]!;
    if (wBg === 0) continue;
    const wFg = total - wBg;
    if (wFg === 0) break;

    sumBg += t * bins[t]!;
    const meanBg = sumBg / wBg;
    const meanFg = (sumAll - sumBg) / wFg;
    const diff = meanBg - meanFg;
    const between = wBg * wFg * diff * diff;

    if (between > maxBetween + 1e-9) {
      maxBetween = between;
      firstBest = t;
      lastBest = t;
    } else if (Math.abs(between - maxBetween) <= 1e-9) {
      lastBest = t;
    }
  }

  const midBin = (firstBest + lastBest) / 2;
  const otsuThreshold = minVal + ((midBin + 1) / 256) * span;
  return { bins, total, otsuThreshold, minVal, maxVal };
}

/**
 * Appends or replaces the last threshold op (so dragging the histogram marker is one undoable step).
 */
export function upsertThresholdOp(
  ops: readonly MaskOp[],
  threshold: number,
  object: ObjectPolarity,
): MaskOp[] {
  const next = ops.slice();
  const clamped = Math.max(0, Math.min(255, Math.round(threshold)));
  const newOp: MaskOp = { type: 'threshold', threshold: clamped, object };
  if (next.length > 0 && next[next.length - 1]!.type === 'threshold') {
    next[next.length - 1] = newOp;
  } else {
    next.push(newOp);
  }
  return next;
}

/**
 * Appends or replaces the last mapThreshold op for the same parameter
 * (so dragging the parameter-map histogram marker is one undoable step).
 */
export function upsertMapThresholdOp(
  ops: readonly MaskOp[],
  param: ParameterKey,
  threshold: number,
  object: ObjectPolarity,
): MaskOp[] {
  const next = ops.slice();
  const newOp: MaskOp = { type: 'mapThreshold', param, threshold, object };
  const last = next.length > 0 ? next[next.length - 1]! : null;
  if (last && last.type === 'mapThreshold' && last.param === param) {
    next[next.length - 1] = newOp;
  } else {
    next.push(newOp);
  }
  return next;
}

/**
 * Returns the most recent threshold value in the operation log (brightfield or map), if any.
 */
export function getLastThreshold(ops: readonly MaskOp[]): number | null {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.type === 'threshold' || op.type === 'mapThreshold') return op.threshold;
  }
  return null;
}

/**
 * Returns the most recent threshold value matching a specific ThresholdSource,
 * stopping if a different threshold source overwrote it more recently.
 */
export function getLastThresholdForSource(
  ops: readonly MaskOp[],
  source: ThresholdSource,
): number | null {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.type === 'threshold') {
      return source === 'brightfield' ? op.threshold : null;
    }
    if (op.type === 'mapThreshold') {
      return source === op.param ? op.threshold : null;
    }
  }
  return null;
}

/**
 * Updates the polarity of the most recent threshold op matching `source` in-place
 * (preserving any subsequent manual strokes/polygons/lassos). Returns null if no
 * matching threshold op is active for `source`.
 */
export function updateLastThresholdPolarity(
  ops: readonly MaskOp[],
  source: ThresholdSource,
  object: ObjectPolarity,
): MaskOp[] | null {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.type === 'threshold') {
      if (source !== 'brightfield') return null;
      const next = ops.slice();
      next[i] = { ...op, object };
      return next;
    }
    if (op.type === 'mapThreshold') {
      if (source !== op.param) return null;
      const next = ops.slice();
      next[i] = { ...op, object };
      return next;
    }
  }
  return null;
}

function paintCircle(
  mask: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  value: 0 | 1,
): void {
  const r = Math.max(0.5, radius);
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(height - 1, Math.ceil(cy + r));

  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const dy2 = dy * dy;
    const rowOff = y * width;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      if (dx * dx + dy2 <= r2) {
        mask[rowOff + x] = value;
      }
    }
  }
}

function applyStroke(
  mask: Uint8Array,
  width: number,
  height: number,
  points: readonly Point[],
  radius: number,
  value: 0 | 1,
): void {
  if (points.length === 0) return;
  const r = Math.max(0.5, radius);

  if (points.length === 1) {
    paintCircle(mask, width, height, points[0]!.x, points[0]!.y, r, value);
    return;
  }

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const dist = Math.hypot(dx, dy);
    const step = Math.max(0.5, r * 0.35);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      paintCircle(mask, width, height, p0.x + dx * t, p0.y + dy * t, r, value);
    }
  }
}

/**
 * Rasterizes a polygon using the even-odd rule and pixel-centre sampling (x + 0.5, y + 0.5).
 */
function applyPolygon(
  mask: Uint8Array,
  width: number,
  height: number,
  points: readonly Point[],
  value: 0 | 1,
): void {
  const n = points.length;
  if (n < 3) return;

  let minY = height;
  let maxY = -1;
  for (let i = 0; i < n; i++) {
    const py = points[i]!.y;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(height - 1, Math.ceil(maxY));
  const intersections: number[] = [];

  for (let y = yStart; y <= yEnd; y++) {
    const py = y + 0.5;
    intersections.length = 0;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const p1 = points[i]!;
      const p2 = points[j]!;
      if ((p1.y > py) !== (p2.y > py)) {
        const ix = p1.x + ((py - p1.y) * (p2.x - p1.x)) / (p2.y - p1.y);
        intersections.push(ix);
      }
    }

    if (intersections.length < 2) continue;
    intersections.sort((a, b) => a - b);

    const rowOff = y * width;
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      const xLeft = intersections[k]!;
      const xRight = intersections[k + 1]!;
      // Pixel centre x + 0.5 is inside [xLeft, xRight) iff x >= xLeft - 0.5 and x < xRight - 0.5
      const ix0 = Math.max(0, Math.ceil(xLeft - 0.5));
      const ix1 = Math.min(width - 1, Math.floor(xRight - 0.5));
      for (let x = ix0; x <= ix1; x++) {
        mask[rowOff + x] = value;
      }
    }
  }
}

/**
 * Fills background regions (0) that are completely enclosed by foreground (1)
 * using 4-connected flood fill from image borders.
 */
function applyFillHoles(mask: Uint8Array, width: number, height: number): void {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueue = (idx: number) => {
    if (mask[idx] === 0 && visited[idx] === 0) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(y * width);
    enqueue(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++]!;
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0) enqueue(idx - 1);
    if (x + 1 < width) enqueue(idx + 1);
    if (y > 0) enqueue(idx - width);
    if (y + 1 < height) enqueue(idx + width);
  }

  for (let i = 0; i < total; i++) {
    if (mask[i] === 0 && visited[i] === 0) {
      mask[i] = 1;
    }
  }
}

/**
 * Removes 4-connected foreground components whose area in pixels is smaller than minPixels.
 */
function applyRemoveSmall(mask: Uint8Array, width: number, height: number, minPixels: number): void {
  if (minPixels <= 1) return;
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  for (let i = 0; i < total; i++) {
    if (mask[i] !== 1 || visited[i] === 1) continue;

    let head = 0;
    let tail = 0;
    visited[i] = 1;
    queue[tail++] = i;

    while (head < tail) {
      const idx = queue[head++]!;
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0) {
        const n = idx - 1;
        if (mask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (x + 1 < width) {
        const n = idx + 1;
        if (mask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - width;
        if (mask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y + 1 < height) {
        const n = idx + width;
        if (mask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    if (tail < minPixels) {
      for (let k = 0; k < tail; k++) {
        mask[queue[k]!] = 0;
      }
    }
  }
}

export interface ReplayedMasks {
  foregroundMask: Uint8Array;
  excludeMask: Uint8Array;
  hasManualExclude: boolean;
}

/**
 * Deterministically replays an ordered MaskOp log on a grayscale BF image,
 * producing both the foreground mask and any manual-exclude mask.
 */
export function replayMaskOps(
  gray: Uint8Array,
  width: number,
  height: number,
  ops: readonly MaskOp[],
  pxPerMm: number | null,
  mapCtx?: MapReplayContext | null,
): ReplayedMasks {
  const total = width * height;
  const fgMask = new Uint8Array(total);
  const exMask = new Uint8Array(total);
  let hasManualExclude = false;

  const targetMapOnly = Boolean(mapCtx?.mapOnly);
  const dstSpace: OpGridSpace | null = mapCtx
    ? gridSpaceFromGeom(mapCtx.geom, targetMapOnly)
    : null;

  const resolveOpGeometry = (opSpace?: OpGridSpace) => {
    if (!opSpace || !dstSpace || Boolean(opSpace.mapOnly) === targetMapOnly) {
      return null;
    }
    // When replaying a BF-drawn op in map-only mode, prefer the slice's live BF grid
    // geometry (so any post-draw frame nudges are respected) before falling back to opSpace.
    const src: OpGridSpace =
      !opSpace.mapOnly && targetMapOnly && mapCtx?.bfFallback
        ? gridSpaceFromGeom(mapCtx.bfFallback.geom, false)
        : opSpace;
    if (!(src.cellStep > 0) || !(dstSpace.cellStep > 0)) return null;
    return { src, dst: dstSpace, scale: dstSpace.cellStep / src.cellStep };
  };

  for (const op of ops) {
    switch (op.type) {
      case 'threshold': {
        const t = op.threshold;
        if (targetMapOnly) {
          fgMask.fill(0);
          const bf = mapCtx?.bfFallback;
          if (bf && mapCtx && mapCtx.geom.cellStep > 0 && bf.geom.cellStep > 0) {
            const scale = bf.geom.cellStep / mapCtx.geom.cellStep;
            for (let y = 0; y < height; y++) {
              const by = Math.round(
                bf.geom.interiorTop + (y + 0.5 - mapCtx.geom.interiorTop) * scale - 0.5,
              );
              if (by < 0 || by >= bf.height) continue;
              const bfRow = by * bf.width;
              const dstRow = y * width;
              for (let x = 0; x < width; x++) {
                const bx = Math.round(
                  bf.geom.interiorLeft + (x + 0.5 - mapCtx.geom.interiorLeft) * scale - 0.5,
                );
                if (bx < 0 || bx >= bf.width) continue;
                const dstIdx = dstRow + x;
                if (hasManualExclude && exMask[dstIdx] === 1) continue;
                const gv = bf.gray[bfRow + bx]!;
                fgMask[dstIdx] = (op.object === 'dark' ? gv <= t : gv >= t) ? 1 : 0;
              }
            }
          }
          break;
        }
        if (op.object === 'dark') {
          for (let i = 0; i < total; i++) {
            fgMask[i] = (!hasManualExclude || exMask[i] === 0) && gray[i]! <= t ? 1 : 0;
          }
        } else {
          for (let i = 0; i < total; i++) {
            fgMask[i] = (!hasManualExclude || exMask[i] === 0) && gray[i]! >= t ? 1 : 0;
          }
        }
        break;
      }
      case 'mapThreshold': {
        fgMask.fill(0);
        if (mapCtx) {
          const { geom, maps } = mapCtx;
          const data = maps[op.param];
          const { N, nx, ny, interiorLeft, interiorTop, cellStep } = geom;
          for (let j = 0; j < ny; j++) {
            const y0 = interiorTop + j * cellStep;
            const y1 = y0 + cellStep;
            const iy0 = Math.max(0, Math.ceil(y0 - 0.5));
            const iy1 = Math.min(height - 1, Math.floor(y1 - 0.5));
            if (iy0 > iy1) continue;
            const mapRow = j * N;
            for (let i = 0; i < nx; i++) {
              const v = data[mapRow + i]!;
              if (!Number.isFinite(v)) continue;
              const match = op.object === 'dark' ? v <= op.threshold : v >= op.threshold;
              if (!match) continue;
              const x0 = interiorLeft + i * cellStep;
              const x1 = x0 + cellStep;
              const ix0 = Math.max(0, Math.ceil(x0 - 0.5));
              const ix1 = Math.min(width - 1, Math.floor(x1 - 0.5));
              for (let y = iy0; y <= iy1; y++) {
                const rowOff = y * width;
                for (let x = ix0; x <= ix1; x++) {
                  if (!hasManualExclude || exMask[rowOff + x] === 0) {
                    fgMask[rowOff + x] = 1;
                  }
                }
              }
            }
          }
        }
        break;
      }
      case 'stroke': {
        const remap = resolveOpGeometry(op.space);
        const pts = remap ? remapPointsBetweenSpaces(op.points, remap.src, remap.dst) : op.points;
        const rad = remap ? Math.max(0.5, op.radius * remap.scale) : op.radius;
        if (op.target === 'excluded') {
          if (op.value === 1) {
            hasManualExclude = true;
            applyStroke(exMask, width, height, pts, rad, 1);
            applyStroke(fgMask, width, height, pts, rad, 0);
          } else {
            applyStroke(exMask, width, height, pts, rad, 0);
          }
        } else {
          // Painting or erasing foreground also clears any excluded pixels underneath
          applyStroke(fgMask, width, height, pts, rad, op.value);
          if (hasManualExclude) {
            applyStroke(exMask, width, height, pts, rad, 0);
          }
        }
        break;
      }
      case 'polygon':
      case 'lasso': {
        const remap = resolveOpGeometry(op.space);
        const pts = remap ? remapPointsBetweenSpaces(op.points, remap.src, remap.dst) : op.points;
        if (op.target === 'excluded') {
          if (op.value === 1) {
            hasManualExclude = true;
            applyPolygon(exMask, width, height, pts, 1);
            applyPolygon(fgMask, width, height, pts, 0);
          } else {
            applyPolygon(exMask, width, height, pts, 0);
          }
        } else {
          // Painting or erasing foreground also clears any excluded pixels underneath
          applyPolygon(fgMask, width, height, pts, op.value);
          if (hasManualExclude) {
            applyPolygon(exMask, width, height, pts, 0);
          }
        }
        break;
      }
      case 'invert': {
        for (let i = 0; i < total; i++) {
          if (hasManualExclude && exMask[i] === 1) {
            fgMask[i] = 0;
          } else {
            fgMask[i] = fgMask[i] === 1 ? 0 : 1;
          }
        }
        break;
      }
      case 'fillHoles': {
        applyFillHoles(fgMask, width, height);
        if (hasManualExclude) {
          for (let i = 0; i < total; i++) {
            if (exMask[i] === 1) fgMask[i] = 0;
          }
        }
        break;
      }
      case 'removeSmall': {
        if (pxPerMm !== null && pxPerMm > 0 && op.minAreaUm2 > 0) {
          const pxPerUm = pxPerMm / 1000;
          const minPixels = op.minAreaUm2 * pxPerUm * pxPerUm;
          applyRemoveSmall(fgMask, width, height, minPixels);
        }
        break;
      }
    }
  }

  // Re-check if excludeMask still has any 1s after erasures
  if (hasManualExclude) {
    hasManualExclude = false;
    for (let i = 0; i < total; i++) {
      if (exMask[i] === 1) {
        hasManualExclude = true;
        break;
      }
    }
  }

  return { foregroundMask: fgMask, excludeMask: exMask, hasManualExclude };
}
