import type {
  CropRect,
  GridGeometry,
  MaskOp,
  BaseRegion,
  MaskTarget,
  ObjectPolarity,
  OpGridSpace,
  PaintTarget,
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
    if (op.type === 'fillUnselected' && op.seed) {
      const src = op.space ?? defaultSrcSpace;
      if (src && dstSpace && src.cellStep > 0 && dstSpace.cellStep > 0) {
        const remappedSeed = remapPointsBetweenSpaces([op.seed], src, dstSpace)[0]!;
        out.push({
          ...op,
          seed: remappedSeed,
          space: { ...dstSpace },
        });
      } else {
        out.push({
          ...op,
          seed: { x: op.seed.x, y: op.seed.y },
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
 * Appends or replaces the last threshold op for the same target (so dragging the histogram marker is one undoable step).
 */
export function upsertThresholdOp(
  ops: readonly MaskOp[],
  threshold: number,
  object: ObjectPolarity,
  target: MaskTarget = 'foreground',
): MaskOp[] {
  const next = ops.slice();
  const clamped = Math.max(0, Math.min(255, Math.round(threshold)));
  const newOp: MaskOp = {
    type: 'threshold',
    threshold: clamped,
    object,
    ...(target !== 'foreground' ? { target } : {}),
  };
  const last = next.length > 0 ? next[next.length - 1]! : null;
  if (last && last.type === 'threshold' && (last.target ?? 'foreground') === target) {
    next[next.length - 1] = newOp;
  } else {
    next.push(newOp);
  }
  return next;
}

/**
 * Appends or replaces the last mapThreshold op for the same parameter and target
 * (so dragging the parameter-map histogram marker is one undoable step).
 */
export function upsertMapThresholdOp(
  ops: readonly MaskOp[],
  param: ParameterKey,
  threshold: number,
  object: ObjectPolarity,
  target: MaskTarget = 'foreground',
): MaskOp[] {
  const next = ops.slice();
  const newOp: MaskOp = {
    type: 'mapThreshold',
    param,
    threshold,
    object,
    ...(target !== 'foreground' ? { target } : {}),
  };
  const last = next.length > 0 ? next[next.length - 1]! : null;
  if (
    last &&
    last.type === 'mapThreshold' &&
    last.param === param &&
    (last.target ?? 'foreground') === target
  ) {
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
 * Returns which image the most recent threshold op was applied to ('brightfield' grey level
 * or a Brillouin map parameter), so exported threshold values can be read with the right unit.
 */
export function getLastThresholdSource(ops: readonly MaskOp[]): ThresholdSource | null {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.type === 'threshold') return 'brightfield';
    if (op.type === 'mapThreshold') return op.param;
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

function hasAnySetBit(mask: Uint8Array): boolean {
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) return true;
  }
  return false;
}

/** Pixel label used by the bucket tool: 0 unselected, 1 FG, 2 BG, 3 excluded. */
type PixelLabel = 0 | 1 | 2 | 3;

/**
 * 4-connected scanline flood fill over the label field (excluded > FG > BG > unselected).
 * Collects the contiguous region sharing the seed pixel's label inside [minX..maxX]x[minY..maxY]
 * and hands every pixel of it to `assign`. Returns the seed label, or null if the seed is outside.
 */
function floodRegion(
  labelAt: (idx: number) => PixelLabel,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  assign: (idx: number) => void,
): PixelLabel | null {
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < minX || sx > maxX || sy < minY || sy > maxY) return null;
  if (width <= 0 || height <= 0) return null;

  const seedLabel = labelAt(sy * width + sx);
  const visited = new Uint8Array(width * height);
  const matches = (idx: number) => visited[idx] === 0 && labelAt(idx) === seedLabel;
  const region: number[] = [];

  const stack: number[] = [sx, sy];
  while (stack.length > 0) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    const rowOff = y * width;
    if (!matches(rowOff + x)) continue;

    let xL = x;
    while (xL > minX && matches(rowOff + xL - 1)) xL--;
    let xR = x;
    while (xR < maxX && matches(rowOff + xR + 1)) xR++;

    let aboveInRun = false;
    let belowInRun = false;
    for (let cx = xL; cx <= xR; cx++) {
      const idx = rowOff + cx;
      visited[idx] = 1;
      region.push(idx);
      if (y > minY) {
        const m = matches(idx - width);
        if (m && !aboveInRun) stack.push(cx, y - 1);
        aboveInRun = m;
      }
      if (y < maxY) {
        const m = matches(idx + width);
        if (m && !belowInRun) stack.push(cx, y + 1);
        belowInRun = m;
      }
    }
  }

  for (const idx of region) assign(idx);
  return seedLabel;
}

export interface ReplayedMasks {
  foregroundMask: Uint8Array;
  backgroundMask: Uint8Array;
  hasBackgroundMask: boolean;
}

/** Base region of an op log: the last reset op wins; logs without one start as Background. */
export function getBaseRegion(ops: readonly MaskOp[]): BaseRegion {
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]!;
    if (op.type === 'reset') return op.base;
  }
  return 'background';
}

/**
 * Deterministically replays an ordered MaskOp log on a grayscale BF image, producing mutually
 * exclusive foreground and background binary masks (pixels in neither are unselected).
 *
 * Model:
 * - Every pixel starts as Background (or unselected after a `reset` to 'unselected', the manual
 *   FG/BG mode). Thresholds assign Foreground and return the rest to Background.
 * - Paint ops assign FG / BG; erasing (value 0) returns pixels to the base.
 * - Exclude is a separate, persistent layer applied last: thresholds never touch it, painting
 *   FG / BG or erasing over it removes it, and erasing with the Exclude target only un-excludes.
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
  const bgMask = new Uint8Array(total).fill(1);
  const exMask = new Uint8Array(total);
  let base: BaseRegion = 'background';
  let hasBackgroundMask = true;
  let hasExclusion = false;
  const baseBg = (): 0 | 1 => (base === 'background' ? 1 : 0);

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

  /** Applies one paint op through `draw(mask, value)`, which rasterizes the op's shape. */
  const paint = (
    draw: (mask: Uint8Array, value: 0 | 1) => void,
    value: 0 | 1,
    target: PaintTarget,
  ) => {
    if (target === 'exclude') {
      draw(exMask, value);
      if (value === 1) hasExclusion = true;
      return;
    }
    if (hasExclusion) draw(exMask, 0);
    if (value === 0) {
      draw(fgMask, 0);
      draw(bgMask, baseBg());
    } else if (target === 'background') {
      draw(bgMask, 1);
      draw(fgMask, 0);
      hasBackgroundMask = true;
    } else {
      draw(fgMask, 1);
      draw(bgMask, 0);
    }
  };

  for (const op of ops) {
    switch (op.type) {
      case 'reset': {
        base = op.base;
        fgMask.fill(0);
        bgMask.fill(baseBg());
        exMask.fill(0);
        hasExclusion = false;
        hasBackgroundMask = base === 'background';
        break;
      }
      case 'threshold': {
        const t = op.threshold;
        const isBg = op.target === 'background';
        const dstMask = isBg ? bgMask : fgMask;
        const otherMask = isBg ? fgMask : bgMask;
        // Once the opposite class has already been assigned (always, on a Background base), keep
        // it synced to the complement of the threshold so old pixels don't stay stuck.
        const fillOther = hasAnySetBit(otherMask);
        if (isBg || fillOther) hasBackgroundMask = true;
        if (targetMapOnly) {
          dstMask.fill(0);
          if (fillOther) otherMask.fill(0);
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
                const gv = bf.gray[bfRow + bx]!;
                const hit = op.object === 'dark' ? gv <= t : gv >= t;
                if (hit) {
                  dstMask[dstIdx] = 1;
                  otherMask[dstIdx] = 0;
                } else {
                  dstMask[dstIdx] = 0;
                  if (fillOther) otherMask[dstIdx] = 1;
                }
              }
            }
          }
          break;
        }
        if (op.object === 'dark') {
          for (let i = 0; i < total; i++) {
            if (gray[i]! <= t) {
              dstMask[i] = 1;
              otherMask[i] = 0;
            } else {
              dstMask[i] = 0;
              if (fillOther) otherMask[i] = 1;
            }
          }
        } else {
          for (let i = 0; i < total; i++) {
            if (gray[i]! >= t) {
              dstMask[i] = 1;
              otherMask[i] = 0;
            } else {
              dstMask[i] = 0;
              if (fillOther) otherMask[i] = 1;
            }
          }
        }
        break;
      }
      case 'mapThreshold': {
        const isBg = op.target === 'background';
        const dstMask = isBg ? bgMask : fgMask;
        const otherMask = isBg ? fgMask : bgMask;
        const fillOther = hasAnySetBit(otherMask);
        if (isBg || fillOther) hasBackgroundMask = true;
        dstMask.fill(0);
        if (fillOther) otherMask.fill(0);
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
              if (!match && !fillOther) continue;
              const x0 = interiorLeft + i * cellStep;
              const x1 = x0 + cellStep;
              const ix0 = Math.max(0, Math.ceil(x0 - 0.5));
              const ix1 = Math.min(width - 1, Math.floor(x1 - 0.5));
              for (let y = iy0; y <= iy1; y++) {
                const rowOff = y * width;
                for (let x = ix0; x <= ix1; x++) {
                  if (match) {
                    dstMask[rowOff + x] = 1;
                    otherMask[rowOff + x] = 0;
                  } else {
                    otherMask[rowOff + x] = 1;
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
        paint(
          (mask, value) => applyStroke(mask, width, height, pts, rad, value),
          op.value,
          op.target ?? 'foreground',
        );
        break;
      }
      case 'polygon':
      case 'lasso': {
        const remap = resolveOpGeometry(op.space);
        const pts = remap ? remapPointsBetweenSpaces(op.points, remap.src, remap.dst) : op.points;
        paint(
          (mask, value) => applyPolygon(mask, width, height, pts, value),
          op.value,
          op.target ?? 'foreground',
        );
        break;
      }
      case 'invert': {
        // Swap Foreground <-> Background labels on assigned pixels, leaving unselected untouched
        for (let i = 0; i < total; i++) {
          const prevFg = fgMask[i]!;
          fgMask[i] = bgMask[i]!;
          bgMask[i] = prevFg;
        }
        hasBackgroundMask = true;
        break;
      }
      case 'fillHoles': {
        const isBg = op.target === 'background';
        const dstMask = isBg ? bgMask : fgMask;
        const otherMask = isBg ? fgMask : bgMask;
        const before = dstMask.slice();
        applyFillHoles(dstMask, width, height);
        // On a Background base, filled Foreground holes take over the (default) Background there;
        // otherwise explicitly assigned pixels of the other class are kept.
        const takeOver = !isBg && base === 'background';
        for (let i = 0; i < total; i++) {
          if (before[i] === 1 || dstMask[i] === 0) continue;
          if (takeOver) otherMask[i] = 0;
          else if (otherMask[i] === 1) dstMask[i] = 0;
        }
        break;
      }
      case 'fillUnselected': {
        // Bucket targets and "erase" with the Exclude target relabel only the clicked region
        const target: PaintTarget = op.target ?? 'foreground';
        if (op.seed) {
          const remap = resolveOpGeometry(op.space);
          const seed = remap
            ? remapPointsBetweenSpaces([op.seed], remap.src, remap.dst)[0]!
            : op.seed;

          // In synthetic map-only / compact scan mask spaces, the outer 1px border is a hidden
          // frame margin around the visible scan area; keep flood fill watertight inside [1..w-2].
          const hasSyntheticBorder =
            Boolean(mapCtx) &&
            mapCtx!.geom.interiorLeft === 1 &&
            mapCtx!.geom.interiorTop === 1 &&
            width === Math.round(mapCtx!.geom.interiorSize) + 2 &&
            height === Math.round(mapCtx!.geom.interiorSize) + 2;
          const minX = hasSyntheticBorder ? 1 : 0;
          const minY = hasSyntheticBorder ? 1 : 0;
          const maxX = hasSyntheticBorder ? width - 2 : width - 1;
          const maxY = hasSyntheticBorder ? height - 2 : height - 1;

          const labelAt = (idx: number): PixelLabel =>
            exMask[idx] === 1 ? 3 : fgMask[idx] === 1 ? 1 : bgMask[idx] === 1 ? 2 : 0;
          const erase = op.value === 0;
          // Label the region will end up with (null = un-exclude, keeping what lies underneath)
          const resultLabel: PixelLabel | null = erase
            ? target === 'exclude'
              ? null
              : base === 'background'
                ? 2
                : 0
            : target === 'exclude'
              ? 3
              : target === 'background'
                ? 2
                : 1;
          const seedIdx = Math.floor(seed.y) * width + Math.floor(seed.x);
          const inBounds =
            seed.x >= minX && seed.x < maxX + 1 && seed.y >= minY && seed.y < maxY + 1;
          if (!inBounds) break;
          const seedLabel = labelAt(seedIdx);
          if (resultLabel === null ? seedLabel !== 3 : seedLabel === resultLabel) break;

          floodRegion(labelAt, width, height, seed.x, seed.y, minX, minY, maxX, maxY, (idx) => {
            if (resultLabel === null) {
              exMask[idx] = 0;
              return;
            }
            if (resultLabel === 3) {
              exMask[idx] = 1;
              return;
            }
            exMask[idx] = 0;
            fgMask[idx] = resultLabel === 1 ? 1 : 0;
            bgMask[idx] = resultLabel === 2 ? 1 : 0;
          });
          if (resultLabel === 3) hasExclusion = true;
          if (resultLabel === 2) hasBackgroundMask = true;
          break;
        }
        // Global fill of every unselected pixel (manual mode "Fill rest", Batch / 3D apply)
        if (target === 'exclude') break;
        const isBg = target === 'background';
        const dstMask = isBg ? bgMask : fgMask;
        const otherMask = isBg ? fgMask : bgMask;
        if (isBg) hasBackgroundMask = true;
        for (let i = 0; i < total; i++) {
          if (otherMask[i] === 0 && dstMask[i] === 0 && exMask[i] === 0) {
            dstMask[i] = 1;
          }
        }
        break;
      }
      case 'removeSmall': {
        if (pxPerMm !== null && pxPerMm > 0 && op.minAreaUm2 > 0) {
          const pxPerUm = pxPerMm / 1000;
          const minPixels = op.minAreaUm2 * pxPerUm * pxPerUm;
          const isBg = op.target === 'background';
          const dstMask = isBg ? bgMask : fgMask;
          const before = isBg ? null : fgMask.slice();
          applyRemoveSmall(dstMask, width, height, minPixels);
          // Removed Foreground specks return to the base (Background by default)
          if (before && base === 'background') {
            for (let i = 0; i < total; i++) {
              if (before[i] === 1 && fgMask[i] === 0) bgMask[i] = 1;
            }
          }
        }
        break;
      }
    }
  }

  if (hasExclusion) {
    for (let i = 0; i < total; i++) {
      if (exMask[i] === 1) {
        fgMask[i] = 0;
        bgMask[i] = 0;
      }
    }
  }

  // Re-check if backgroundMask still has any 1s after erasures / overwrites / exclusions
  if (hasBackgroundMask) hasBackgroundMask = hasAnySetBit(bgMask);

  return { foregroundMask: fgMask, backgroundMask: bgMask, hasBackgroundMask };
}
