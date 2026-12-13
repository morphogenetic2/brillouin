import {
  RegionCode,
  type BoxPlotStats,
  type ParameterKey,
  type RegionStats,
  type SliceBoxPlots,
  type SliceFlag,
  type SliceStats,
} from './types';

/**
 * Computes N, mean, and two-pass sample SD (ddof = 1; NaN for N <= 1) over finite values.
 */
export function computeRegionParamStats(
  values: Float64Array,
  regions: Uint8Array,
  targetRegion: number,
): { stats: RegionStats; finiteValues: number[] } {
  const finiteValues: number[] = [];
  let nExcluded = 0;

  const len = Math.min(values.length, regions.length);
  for (let i = 0; i < len; i++) {
    if (regions[i] !== targetRegion) continue;
    const v = values[i]!;
    if (Number.isFinite(v)) {
      finiteValues.push(v);
    } else {
      nExcluded++;
    }
  }

  const n = finiteValues.length;
  if (n === 0) {
    return {
      stats: { n: 0, nExcluded, mean: Number.NaN, sd: Number.NaN },
      finiteValues,
    };
  }

  // Pass 1: mean
  let sum = 0;
  for (let i = 0; i < n; i++) sum += finiteValues[i]!;
  const mean = sum / n;

  // Pass 2: sample SD (ddof = 1)
  let sd = Number.NaN;
  if (n > 1) {
    let sqSum = 0;
    for (let i = 0; i < n; i++) {
      const d = finiteValues[i]! - mean;
      sqSum += d * d;
    }
    sd = Math.sqrt(sqSum / (n - 1));
  }

  return {
    stats: { n, nExcluded, mean, sd },
    finiteValues,
  };
}

function linearQuantile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0]!;
  const idx = p * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!);
}

/**
 * Computes box plot statistics (Q1, median, Q3 with linear interpolation,
 * whiskers = most extreme values within 1.5 * IQR, outliers).
 */
export function computeBoxPlotStats(values: readonly number[]): BoxPlotStats {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      min: Number.NaN,
      q1: Number.NaN,
      median: Number.NaN,
      q3: Number.NaN,
      max: Number.NaN,
      whiskerLow: Number.NaN,
      whiskerHigh: Number.NaN,
      outliers: [],
    };
  }

  // Float64Array.prototype.sort() uses a native numeric sort (~5-10x faster than JS comparator sort)
  const sorted = Float64Array.from(values).sort();
  const min = sorted[0]!;
  const max = sorted[n - 1]!;
  const q1 = linearQuantile(sorted, 0.25);
  const median = linearQuantile(sorted, 0.5);
  const q3 = linearQuantile(sorted, 0.75);
  const iqr = q3 - q1;
  const lowFence = q1 - 1.5 * iqr;
  const highFence = q3 + 1.5 * iqr;

  let whiskerLow = max;
  let whiskerHigh = min;
  const outliers: number[] = [];

  for (let i = 0; i < n; i++) {
    const v = sorted[i]!;
    if (v < lowFence || v > highFence) {
      outliers.push(v);
    } else {
      if (v < whiskerLow) whiskerLow = v;
      if (v > whiskerHigh) whiskerHigh = v;
    }
  }

  if (whiskerLow > whiskerHigh) {
    whiskerLow = q1;
    whiskerHigh = q3;
  }

  return { n, min, q1, median, q3, max, whiskerLow, whiskerHigh, outliers };
}

/**
 * Probability of superiority P(A > B) (ties count half), the common-language effect size; equal
 * to the Mann-Whitney U / (nA * nB) and to (Cliff's delta + 1) / 2. O((nA + nB) log) via sorting.
 */
export function probabilityOfSuperiority(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || b.length === 0) return Number.NaN;
  const sa = Float64Array.from(a).sort();
  const sb = Float64Array.from(b).sort();
  let below = 0; // b values strictly below the current a value
  let equalEnd = 0; // b values <= the current a value
  let wins = 0;
  for (let i = 0; i < sa.length; i++) {
    const v = sa[i]!;
    while (below < sb.length && sb[below]! < v) below++;
    if (equalEnd < below) equalEnd = below;
    while (equalEnd < sb.length && sb[equalEnd]! === v) equalEnd++;
    wins += below + 0.5 * (equalEnd - below);
  }
  return wins / (sa.length * sb.length);
}

function makeEmptyRegionResult(): { stats: RegionStats; finiteValues: number[] } {
  return {
    stats: { n: 0, nExcluded: 0, mean: Number.NaN, sd: Number.NaN },
    finiteValues: [],
  };
}

export function computeSliceStatsAndBoxPlots(
  maps: Record<ParameterKey, Float64Array>,
  regions: Uint8Array,
): { stats: SliceStats; boxPlots: SliceBoxPlots } {
  let fgCount = 0;
  let bgCount = 0;
  let unselectedCount = 0;
  let ndCount = 0;

  for (let i = 0; i < regions.length; i++) {
    switch (regions[i]) {
      case RegionCode.Foreground:
        fgCount++;
        break;
      case RegionCode.Background:
        bgCount++;
        break;
      case RegionCode.Unselected:
        unselectedCount++;
        break;
      default:
        ndCount++;
        break;
    }
  }

  const fgShift =
    fgCount > 0 ? computeRegionParamStats(maps.shift, regions, RegionCode.Foreground) : makeEmptyRegionResult();
  const fgFwhm =
    fgCount > 0 ? computeRegionParamStats(maps.fwhm, regions, RegionCode.Foreground) : makeEmptyRegionResult();
  const fgAmp =
    fgCount > 0 ? computeRegionParamStats(maps.amplitude, regions, RegionCode.Foreground) : makeEmptyRegionResult();

  const bgShift =
    bgCount > 0 ? computeRegionParamStats(maps.shift, regions, RegionCode.Background) : makeEmptyRegionResult();
  const bgFwhm =
    bgCount > 0 ? computeRegionParamStats(maps.fwhm, regions, RegionCode.Background) : makeEmptyRegionResult();
  const bgAmp =
    bgCount > 0 ? computeRegionParamStats(maps.amplitude, regions, RegionCode.Background) : makeEmptyRegionResult();

  return {
    stats: {
      foreground: {
        shift: fgShift.stats,
        fwhm: fgFwhm.stats,
        amplitude: fgAmp.stats,
      },
      background: {
        shift: bgShift.stats,
        fwhm: bgFwhm.stats,
        amplitude: bgAmp.stats,
      },
      counts: {
        foreground: fgCount,
        background: bgCount,
        unselected: unselectedCount,
        nodata: ndCount,
      },
      superiority: {
        shift: probabilityOfSuperiority(fgShift.finiteValues, bgShift.finiteValues),
        fwhm: probabilityOfSuperiority(fgFwhm.finiteValues, bgFwhm.finiteValues),
        amplitude: probabilityOfSuperiority(fgAmp.finiteValues, bgAmp.finiteValues),
      },
    },
    boxPlots: {
      shift: {
        foreground: computeBoxPlotStats(fgShift.finiteValues),
        background: computeBoxPlotStats(bgShift.finiteValues),
      },
      fwhm: {
        foreground: computeBoxPlotStats(fgFwhm.finiteValues),
        background: computeBoxPlotStats(bgFwhm.finiteValues),
      },
      amplitude: {
        foreground: computeBoxPlotStats(fgAmp.finiteValues),
        background: computeBoxPlotStats(bgAmp.finiteValues),
      },
    },
  };
}

export interface FlagInputs {
  hasFrame: boolean;
  centreOk: boolean;
  hasFrontPanel: boolean;
  scaleSource: 'panel' | 'manual' | 'fallback' | 'missing';
  scaleMismatch: boolean;
  isAllBackgroundMode: boolean; // true when no segmentation ops exist
  stats: SliceStats | null;
  hasError: boolean;
}

/**
 * Computes the deterministic set of review flags for a slice per Section 8.1.
 */
export function computeSliceFlags(input: FlagInputs): SliceFlag[] {
  const flags: SliceFlag[] = [];

  if (input.hasError) flags.push('error');
  if (!input.hasFrame) flags.push('no-frame');
  if (input.hasFrame && !input.centreOk) flags.push('centre-mismatch');
  if (!input.hasFrontPanel) flags.push('no-front-panel');

  if (input.scaleSource === 'missing') {
    flags.push('scale-missing');
  } else if (input.scaleSource === 'fallback') {
    flags.push('scale-fallback');
  }
  if (input.scaleMismatch) {
    flags.push('scale-mismatch');
  }

  if (input.stats && !input.isAllBackgroundMode) {
    const fgN = input.stats.foreground.shift.n;
    const bgN = input.stats.background.shift.n;

    if (fgN === 0 || bgN === 0) {
      flags.push('empty-region');
    }

    const fgLow = fgN >= 1 && fgN <= 4;
    const bgLow = bgN >= 1 && bgN <= 4;
    if (fgLow || bgLow) {
      flags.push('low-n');
    }
  }

  return flags;
}
